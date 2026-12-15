/**
 * Recovery OTP — proves control of the email that keys a recovery box before the box
 * can be stored or fetched (RECOVERY_ARCHITECTURE §12 step 3). A 6-digit code is emailed
 * (Resend REST, same path as feedback) and stored HASHED with a short TTL, tied to the
 * box id (= SHA-256 of the normalized email, computed identically on the client). The
 * code is single-use (consumed on a correct verify) and attempt-limited. No raw email is
 * persisted — it is used only to send the code, then discarded; the store holds only
 * { codeHash, exp, tries, by }, keyed by the (non-reversible-in-practice) box id.
 *
 * OWNER GATE: Resend's shared onboarding sender only delivers to the Resend account
 * owner's own address until a DOMAIN is verified. So OTP email to REAL users needs
 * getlumenia.com verified in Resend (Cloudflare Email Routing already exists). Until then
 * this path works end-to-end only for the owner's own address (and logs the code when no
 * RESEND_API_KEY is set, for local/dev).
 */
import { ipBucket, kvConfigFromEnv } from "./rate-limit.js";
import { PublicRefusal } from "./caps.js";
import { postResend, REPLY_TO, takeMailSlot } from "./mail-budget.js";
import { storeFetch } from "./store-fetch.js";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ID_RE = /^[0-9a-f]{64}$/;
const TTL_SEC = 600; // 10 minutes
const MAX_TRIES = 5;

/* PER-ID VERIFY BUDGET (F3). `tries` inside the record is not a limit an attacker has to respect:
 * it was a read-modify-write, so N concurrent verifies all read tries=0 and all wrote back tries=1
 * — the 5-try cap simply did not exist under parallelism. It also reset to 0 on every new code, so
 * requesting a fresh code bought another 5 guesses. Both holes close the same way: a SEPARATE
 * counter, incremented ATOMICALLY (one Redis INCR, no read-modify-write), living on its OWN rolling
 * window so re-requesting a code cannot reset it. 6 digits stays (bank-standard, and 8 would hurt
 * the one flow a scared user runs); what makes 6 safe is that the budget below is hard.
 *
 * Each email has two kinds of allowance, because with one, anybody who knew the email could spend it
 * on twelve wrong guesses and lock its owner out for the hour. Whoever asked for the live code (the
 * record keeps a hash of their address) spends an allowance of their own; everybody else, and every
 * guess made while no code is live, shares the other. The price: one mailed code can be guessed at
 * most 12 + 12 = 24 times instead of 12, a chance of 24 in 1,000,000. Asking for the next code from a
 * new address brings a new allowance, so the ten codes one hour allows (below) can take 10 x 12 + 12
 * = 132 guesses where one allowance gave 12. The mail is what bounds the day: 20 codes to one inbox
 * (lib/mail-budget.ts) x 24 = 480 guesses, twice the 20 x 12 = 240 there were. */
const MAX_VERIFY_PER_WINDOW = 12;
const VERIFY_WINDOW_SEC = 3600;

interface OtpRecord {
  codeHash: string;
  exp: number;
  tries: number;
  /** Who asked for this code (`callerHash`). Absent when the caller's address was not given. */
  by?: string;
}
const mem = new Map<string, OtpRecord>(); // local/test fallback (no KV)
const tryMem = new Map<string, { n: number; exp: number }>(); // ditto, for the verify budget, by its store key

/**
 * What a person is told when either per-email budget is spent: the request cap below, or the verify
 * budget. Both used to look like something else (a request that "worked" and mailed nothing, a right
 * code answered as a wrong one), so a person locked out for the hour kept asking for codes that could
 * not help. The answer says nothing about any account: the counters are per email whether or not a
 * backup exists, and whoever spent them already knows they did.
 */
export const OTP_BUDGET_ERROR = "Too many tries for this email in the last hour. Wait, then ask for a new code.";
export const OTP_BUDGET_BODY = { error: OTP_BUDGET_ERROR, code: "otp-budget" } as const;

/** Thrown by `requestOtp` over the per-email request cap. The routes answer it with 429 OTP_BUDGET_BODY. */
export class OtpBudgetExceeded extends Error {
  readonly isOtpBudgetExceeded = true;
  constructor() {
    super(OTP_BUDGET_ERROR);
    this.name = "OtpBudgetExceeded";
  }
}

export function isOtpBudgetExceeded(e: unknown): boolean {
  return e instanceof OtpBudgetExceeded || (e as { isOtpBudgetExceeded?: boolean })?.isOtpBudgetExceeded === true;
}

/**
 * The verify budget could not be read, so the code was not compared (the budget fails CLOSED). Not
 * a spent budget and not a wrong code: telling the person to wait an hour, or that their right code
 * is wrong, would both be untrue. A PublicRefusal, so its sentence reaches the screen on any host.
 */
export const OTP_UNAVAILABLE_ERROR = "We couldn't check the code just now. Try again in a minute.";
export class OtpCheckUnavailable extends PublicRefusal {
  constructor() {
    super(OTP_UNAVAILABLE_ERROR, "otp-unavailable");
    this.name = "OtpCheckUnavailable";
  }
}

/** Why a code was mailed. Only the wording of the mail changes; the code itself is the same kind. */
export type OtpPurpose = "recovery" | "pilot";

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Compare two hex digests without an early exit, so response time carries no information. */
function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** The box id for an email — SHA-256(normalized email). The client computes the identical value. */
export async function idForEmail(email: string): Promise<string> {
  return sha256Hex(email.trim().toLowerCase());
}

/** The caller's address as this email's records keep it: the limiter's unit (`ipBucket`), hashed with the box id. */
async function callerHash(id: string, ip: string): Promise<string> {
  return sha256Hex(`${id}:from:${ipBucket(ip)}`);
}

function sixDigit(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000;
  return n.toString().padStart(6, "0");
}

/* ---- Upstash REST helpers (a keyed value with TTL; in-memory fallback elsewhere) ---- */
type Kv = { url: string; token: string };
function otpKey(id: string): string {
  return `lumenia:recovery-otp:${id}`;
}
async function kvSetJson(kv: Kv, key: string, val: unknown, ttlSec: number): Promise<void> {
  const res = await storeFetch(`${kv.url}/set/${key}?EX=${ttlSec}`, {
    method: "POST",
    headers: { authorization: `Bearer ${kv.token}` },
    body: JSON.stringify(val),
  });
  if (!res.ok) throw new Error(`otp store returned ${res.status}`);
}
/** The stored record as its bytes, so a later write can name exactly what it read. */
async function kvGet(kv: Kv, key: string): Promise<string | null> {
  const res = await storeFetch(`${kv.url}/get/${key}`, { headers: { authorization: `Bearer ${kv.token}` } });
  if (!res.ok) throw new Error(`otp store returned ${res.status}`);
  const data = (await res.json()) as { result?: string | null };
  return data.result || null;
}

/* Between reading a record and writing it back another guess, or a new code, may have changed it. Both
 * scripts act only while the key still holds the bytes this guess was compared with: of two right
 * guesses at once one takes the code out and the other finds it gone, and a miss is never written over
 * a code that was just used or just replaced (a plain SET put a used code back). */
const TAKE_CODE = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
const COUNT_MISS =
  "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('set', KEYS[1], ARGV[2]); redis.call('expire', KEYS[1], ARGV[3]); return 1 else return 0 end";

/** Run one of the two. True when it acted. Throws OtpCheckUnavailable when the store did not answer. */
async function fenced(kv: Kv, script: string, key: string, args: string[]): Promise<boolean> {
  try {
    const res = await storeFetch(`${kv.url}/pipeline`, {
      method: "POST",
      headers: { authorization: `Bearer ${kv.token}`, "content-type": "application/json" },
      body: JSON.stringify([["EVAL", script, "1", key, ...args]]),
    });
    const [row] = res.ok ? ((await res.json()) as Array<{ result?: unknown; error?: string }>) : [];
    if (!row || row.error) throw new Error(row?.error ?? `HTTP ${res.status}`);
    return Number(row.result) === 1;
  } catch {
    throw new OtpCheckUnavailable();
  }
}

/**
 * The lines of the code mail. A backup code ends with what a stranger's request means for this
 * person, because a code nobody asked for is the one sign they get that somebody is trying their
 * email on our restore page; a real-money code does not open anything and keeps the plain line.
 */
export function codeEmailLines(purpose: OtpPurpose): { first: string; expiry: string } {
  if (purpose === "pilot") {
    return {
      first: "Your code to ask for real money:",
      expiry: "It expires in 10 minutes. If you didn't ask for this, ignore this email.",
    };
  }
  return {
    first: "Your code to secure or restore your money:",
    expiry:
      "It expires in 10 minutes. If you didn't ask for this, someone may be trying to open your Lumenia backup. It stays locked by your password.",
  };
}

async function sendCodeEmail(email: string, code: string, purpose: OtpPurpose): Promise<void> {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    // "Never in prod" was a comment, not a control: a Worker deployed or rotated without the
    // mailer secret printed every recovery code into the log stream while still storing a valid
    // one, so anyone with log access could open any box. Now a deployed environment refuses
    // outright, and only an explicitly-flagged local run prints anything.
    if (process.env.RECOVERY_ALLOW_MEMORY_STORE !== "1") {
      throw new Error("recovery email is not configured");
    }
    console.log(`[recovery:otp] (local, no RESEND_API_KEY) code for ${email.slice(0, 3)}…: ${code}`);
    return;
  }
  const lines = codeEmailLines(purpose);
  // A real-money code can come from the mainnet Worker, where "a test network" would be untrue.
  const footer = purpose === "pilot" ? "Real money on Lumenia is an early pilot." : "Lumenia is in pilot on a test network.";
  const html = `<!doctype html><html><body style="margin:0;background:#F5F3EF;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F5F3EF;padding:32px 16px;"><tr><td align="center">
<table role="presentation" width="480" cellpadding="0" cellspacing="0" style="max-width:480px;width:100%;background:#FBFAF8;border:1px solid #E5DFE8;border-radius:16px;overflow:hidden;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<tr><td style="background:#6E5FCE;padding:18px 28px;"><span style="font-size:18px;font-weight:700;color:#F6F4FD;">Lumenia</span></td></tr>
<tr><td style="padding:26px 28px 6px;font-size:15px;color:#1E1B22;">${lines.first}</td></tr>
<tr><td style="padding:8px 28px 6px;"><div style="font-size:34px;font-weight:700;letter-spacing:8px;color:#4E40A8;font-family:ui-monospace,Menlo,Consolas,monospace;">${code}</div></td></tr>
<tr><td style="padding:6px 28px 24px;font-size:13px;color:#67626E;">${lines.expiry}</td></tr>
<tr><td style="border-top:1px solid #E5DFE8;padding:14px 28px;font-size:11.5px;color:#67626E;">${footer}</td></tr>
</table></td></tr></table></body></html>`;
  /* A refusal from Resend THROWS (MailNotSent, lib/mail-budget.ts) and the route answers 503. It used
   * to be swallowed here with a log line and the route answered 200: a person whose code never left
   * sat waiting for it, and the hour's verify budget ticked for a code they could not have. */
  await postResend(
    key,
    {
      from: process.env.RESEND_FROM ?? "Lumenia <onboarding@resend.dev>",
      to: [email],
      reply_to: REPLY_TO,
      subject: `Your Lumenia code: ${code}`,
      html,
      text: `${lines.first} ${code}\n\n${lines.expiry}\n`,
    },
    "recovery:otp",
  );
}

/* PER-ID request cap (DEFERRED.md F3). The IP limiter alone does not stop the griefing shape that
 * matters: one attacker spread across addresses can hammer a SINGLE victim's email, both as an
 * inbox flood and as a way to keep invalidating the code the victim is trying to use. Counted per
 * box id over a rolling window, so a normal user (a couple of tries, maybe a resend) never notices
 * and a flood stops at the eleventh.
 *
 * Over the cap the caller is TOLD (429, OTP_BUDGET_BODY) and no email is sent. It used to answer
 * the ordinary 200 so as not to "confirm the address exists", but the counter is per email whether
 * or not any backup exists, so a 429 confirms nothing beyond the requests the caller made itself,
 * while the silent 200 left the real owner waiting for a code that was never coming. */
const MAX_OTP_PER_WINDOW = 10;
const OTP_WINDOW_SEC = 3600;
const reqMem = new Map<string, { n: number; exp: number }>();

async function overRequestCap(id: string): Promise<boolean> {
  const kv = kvConfigFromEnv();
  const key = `lumenia:recovery-otpreq:${id}`;
  if (!kv) {
    const now = Date.now();
    const rec = reqMem.get(id);
    if (!rec || now > rec.exp) {
      reqMem.set(id, { n: 1, exp: now + OTP_WINDOW_SEC * 1000 });
      return false;
    }
    rec.n += 1;
    return rec.n > MAX_OTP_PER_WINDOW;
  }
  try {
    const res = await storeFetch(`${kv.url}/pipeline`, {
      method: "POST",
      headers: { authorization: `Bearer ${kv.token}`, "content-type": "application/json" },
      body: JSON.stringify([
        ["INCR", key],
        ["EXPIRE", key, String(OTP_WINDOW_SEC), "NX"],
      ]),
    });
    if (!res.ok) return false; // the store is the limiter's problem, never the user's
    const [first] = (await res.json()) as Array<{ result?: unknown }>;
    return Number(first?.result ?? 0) > MAX_OTP_PER_WINDOW;
  } catch {
    return false;
  }
}

/**
 * Email a fresh single-use code for `email` and store it hashed under its box id. `purpose` changes
 * the wording of the mail only ("pilot": the code that confirms an email when asking to join real
 * money, worker.ts /pilot-request). `ip` is the caller's address: guesses from there spend their own
 * allowance (see MAX_VERIFY_PER_WINDOW). Throws OtpBudgetExceeded over the per-email request cap.
 */
export async function requestOtp(rawEmail: unknown, purpose: OtpPurpose = "recovery", ip?: string): Promise<{ ok: true }> {
  const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";
  if (email.length > 200 || !EMAIL_RE.test(email)) throw new Error("invalid email");
  const id = await idForEmail(email);
  if (await overRequestCap(id)) {
    console.log(`[recovery:otp] per-id cap hit for ${id.slice(0, 8)}...: no email sent`);
    throw new OtpBudgetExceeded();
  }
  /* The day's mail budget (lib/mail-budget.ts): this route's share, this inbox's share and the day's
   * total, on top of the hourly per-id cap above. Spent, it throws MailBudgetExceeded (429, no mail,
   * no code stored); the slot is taken BEFORE the code exists so a refusal leaves nothing behind. */
  await takeMailSlot("recovery-otp", email);
  const code = sixDigit();
  const rec: OtpRecord = {
    codeHash: await sha256Hex(`${id}:${code}`),
    exp: Date.now() + TTL_SEC * 1000,
    tries: 0,
    ...(ip !== undefined ? { by: await callerHash(id, ip) } : {}),
  };
  const kv = kvConfigFromEnv();
  if (!kv) mem.set(id, rec);
  else await kvSetJson(kv, otpKey(id), rec, TTL_SEC);
  await sendCodeEmail(email, code, purpose === "pilot" ? "pilot" : "recovery");
  return { ok: true };
}

/**
 * Spend one unit of a verify allowance, ATOMICALLY, and report whether it is now blown: `by`'s own
 * when the live code's requester is guessing, the email's shared one otherwise. Counted BEFORE the
 * code is compared, so a wrong guess and a right guess cost the same: an attacker cannot buy attempts
 * by racing, and cannot reset the counter by requesting a new code (this key has its own window and
 * `requestOtp` never touches it).
 */
async function overVerifyBudget(id: string, by?: string): Promise<boolean> {
  const kv = kvConfigFromEnv();
  const key = `lumenia:recovery-otptry:${id}${by ? `:${by}` : ""}`;
  if (!kv) {
    const now = Date.now();
    const rec = tryMem.get(key);
    if (!rec || now > rec.exp) {
      tryMem.set(key, { n: 1, exp: now + VERIFY_WINDOW_SEC * 1000 });
      return false;
    }
    rec.n += 1;
    return rec.n > MAX_VERIFY_PER_WINDOW;
  }
  try {
    const res = await storeFetch(`${kv.url}/pipeline`, {
      method: "POST",
      headers: { authorization: `Bearer ${kv.token}`, "content-type": "application/json" },
      body: JSON.stringify([
        ["INCR", key],
        ["EXPIRE", key, String(VERIFY_WINDOW_SEC), "NX"],
      ]),
    });
    // A store outage must not open the door: this counter IS the brute-force defence, so it fails
    // CLOSED. The cost is that an outage pauses recovery; the alternative is unlimited guessing.
    if (!res.ok) throw new OtpCheckUnavailable();
    const [first] = (await res.json()) as Array<{ result?: unknown }>;
    return Number(first?.result ?? 0) > MAX_VERIFY_PER_WINDOW;
  } catch {
    throw new OtpCheckUnavailable();
  }
}

/**
 * Verify AND consume the code for `id`: "ok" only for a correct, unexpired, unused code; "budget"
 * when the caller's allowance for this email is spent for the hour (the code was not even compared);
 * "wrong" for everything else, a malformed id or code included. `ip` is the caller's address, as
 * `requestOtp` got it. The routes answer "budget" with 429 OTP_BUDGET_BODY, so a person locked out for
 * the hour is told so instead of "wrong code". Throws OtpCheckUnavailable when the store cannot be
 * read (nothing is compared), or does not say that the code was taken out of it (nothing is opened).
 */
export async function verifyOtpDetailed(rawId: unknown, rawCode: unknown, ip?: string): Promise<"ok" | "wrong" | "budget"> {
  const id = typeof rawId === "string" && ID_RE.test(rawId) ? rawId : "";
  const code = typeof rawCode === "string" ? rawCode.trim() : "";
  if (!id || !/^\d{6}$/.test(code)) return "wrong";
  const kv = kvConfigFromEnv();
  const key = otpKey(id);
  // The record is read first only to learn whose allowance this guess spends. The hard cap still comes
  // before the code is compared, so a flood costs a unit whatever else happens.
  let raw: string | null = null;
  let rec: OtpRecord | null;
  try {
    if (kv) raw = await kvGet(kv, key);
    rec = kv ? (raw ? (JSON.parse(raw) as OtpRecord) : null) : (mem.get(id) ?? null);
  } catch {
    throw new OtpCheckUnavailable();
  }
  /** Take the code out of the store. False when it is no longer the one this guess was compared with. */
  const take = async (): Promise<boolean> => (kv ? fenced(kv, TAKE_CODE, key, [raw!]) : mem.get(id) === rec && mem.delete(id));
  const own = rec?.by !== undefined && ip !== undefined && rec.by === (await callerHash(id, ip));
  if (await overVerifyBudget(id, own ? rec!.by : undefined)) return "budget";
  if (!rec) return "wrong";
  if (Date.now() > rec.exp) {
    if (!kv) await take(); // the store drops it by itself
    return "wrong";
  }
  // Worn out. Kept until it expires, because it still says whose allowance the next guess spends.
  if (rec.tries >= MAX_TRIES) return "wrong";
  if (!timingSafeEqualHex(await sha256Hex(`${id}:${code}`), rec.codeHash)) {
    // Only its requester's misses wear a code out. A stranger's are bounded by the shared allowance.
    if (!own && rec.by !== undefined) return "wrong";
    const missed: OtpRecord = { ...rec, tries: rec.tries + 1 };
    if (kv) await fenced(kv, COUNT_MISS, key, [raw!, JSON.stringify(missed), String(Math.max(1, Math.ceil((rec.exp - Date.now()) / 1000)))]);
    else if (mem.get(id) === rec) mem.set(id, missed);
    return "wrong";
  }
  // Correct, and single use: only the guess that takes it out of the store opens anything.
  return (await take()) ? "ok" : "wrong";
}

/**
 * Verify AND consume the code for `id`. True only on a correct, unexpired, unused code. The boolean
 * API the identity routes use: an unreadable budget is false here, as it always was.
 */
export async function verifyOtp(rawId: unknown, rawCode: unknown, ip?: string): Promise<boolean> {
  try {
    return (await verifyOtpDetailed(rawId, rawCode, ip)) === "ok";
  } catch (e) {
    if (e instanceof OtpCheckUnavailable) return false;
    throw e;
  }
}
