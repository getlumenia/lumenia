/**
 * /waitlist — the notify-me lists: an address, and the fact that it asked to hear about something.
 * Kept in an ISOLATED store, keyed by list name, NEVER joined to a pubkey or any
 * money data. Reuses the Upstash REST pair (if configured) as a set; falls back to
 * a structured log otherwise.
 *
 * This store holds no join, but it is not the whole picture: the mainnet pilot keeps an applicant's
 * address beside the wallet it applied with, because the approve/decline mail has nowhere else to
 * go. That is the service's one email↔address join, it carries a retention TTL and an erase path,
 * and lib/pilot.ts says so where it is written. This file used to claim to be the only PII in the
 * repo, which made the pilot's exception look like an oversight instead of a decision.
 *
 * Three lists, kept SEPARATE on purpose rather than merged into one "interested" bucket:
 *   "waitlist" — tell me when real money goes live (the landing's capture)
 *   "cashout"  — tell me when turning dollars into local cash is real
 *   "pilot"    — asked for a real-money invite from onboarding, with no account yet to approve
 * They are separate because each is a different question, and because the first one's count is
 * quoted as evidence in a funding document — folding a different intent into it would quietly
 * change a number somebody else is relying on.
 */
import { countToday, dayCountKey, type DayCountVerdict } from "./day-count.js";
import { postResend } from "./mail-budget.js";
import { ipBucket, kvConfigFromEnv } from "./rate-limit.js";
import { storeCommand } from "./store-command.js";

const LISTS = new Set<string>(["waitlist", "cashout", "pilot"]);
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/**
 * The most addresses one list keeps. Far above the people who have ever asked, and small for the
 * store it shares with the rate limits and the budgets: anybody can post here, so without a bound
 * the lists grow for as long as somebody keeps inventing addresses.
 */
export const MAX_PER_LIST = 5_000;

/**
 * The most NEW addresses one connection may add in a day, on all lists together: more than a room
 * full of people on one network, and fifty days of work to fill a list. Both Workers keep one set
 * of lists, so they share this count too. IPv6 is counted by the /48, the widest block a provider
 * is advised to give one customer: by the /64, one home line with a /56 could fill a list in a day.
 */
export const NEW_PER_CONNECTION = 100;

/** After the owner's mail about a full list was refused, how long until it is tried again. */
const FULL_RETRY_SECONDS = 900;

/**
 * `added`: the address was NEW to the list. `ok: false`: it was not kept; `reason` may be shown and
 * `status` is what the route answers. `full`: the list itself has no room left (tell the owner).
 * `undecided`: it was written and the store fell silent before saying so, so it may be on the list. The
 * person asks again, and is then told that they are on it: whoever waits for news of them has to hear
 * it now, because the second time it is none.
 */
export type SavedContact = { ok: true; added: boolean } | { ok: false; status: 429 | 503; reason: string; full?: true; undecided?: true };

/**
 * Put an address on a list. The caller uses `added` to decide whether anyone needs telling: a set
 * makes a repeat sign-up a no-op, and a repeat should not become a repeat notification. An address
 * the store did not take is never answered as kept (it used to be, with only a log line left).
 *
 * The address goes in LAST, when nothing can refuse it any more, so it is never on a list for a
 * moment and then off it: somebody who signs up again in that moment would be told that they are on
 * it. Two people can take the last place at once; a list that is one too long harms nobody.
 */
export async function saveContact(list: string, email: string, connection = ""): Promise<SavedContact> {
  if (!LISTS.has(list)) throw new Error("unknown list");
  const clean = email.trim().toLowerCase();
  if (clean.length > 200 || !EMAIL_RE.test(clean)) throw new Error("invalid email");

  const kv = kvConfigFromEnv();
  if (!kv) {
    // No store configured — log it (isolated: list + email only, never a pubkey).
    console.log(`[contact:${list}] ${clean}`);
    return { ok: true, added: true };
  }
  const key = `lumenia:${list}`;
  /** One command whose answer has to be a number: an answer that is none must not read as "room". */
  const ask = async (...command: string[]): Promise<number> => {
    const n = Number((await storeCommand(kv, command, "contact store")) ?? Number.NaN);
    if (!Number.isFinite(n)) throw new Error("contact store answered no number");
    return n;
  };
  const isOn = async () => (await ask("SISMEMBER", key, clean)) === 1;

  let today: DayCountVerdict | undefined;
  let undecided = false;
  try {
    if (await isOn()) return { ok: true, added: false };
    if ((await ask("SCARD", key)) >= MAX_PER_LIST) {
      console.error(`[contact:${list}] the list is full at ${MAX_PER_LIST} addresses: nothing was added`);
      return { ok: false, status: 503, reason: "This list is full right now.", full: true };
    }
    today = await countToday(
      [
        {
          key: dayCountKey("contacts", Date.now(), `src:${ipBucket(connection.trim() || "unknown", 48)}`, "all"),
          max: NEW_PER_CONNECTION,
          refusal: "Too many addresses came from this connection today. Try again tomorrow.",
        },
      ],
      { counter: "the day's counter of new contacts" },
    );
    if (!today.ok) return { ok: false, status: 429, reason: today.reason! };
    const added = await ask("SADD", key, clean).catch(async (e: unknown) => {
      // The address may be in and only the answer lost: look, before saying that it was not kept.
      undecided = true;
      const there = await isOn();
      undecided = false;
      if (!there) throw e;
      return 1;
    });
    // 0: the same address came in by another request meanwhile. It is on the list, and no news.
    if (added !== 1) await today.release?.();
    return { ok: true, added: added === 1 };
  } catch (e) {
    if (!undecided) await today?.release?.();
    console.error(`[contact:${list}] ${e instanceof Error ? e.message : String(e)}`);
    return { ok: false, status: 503, reason: "This could not be saved. Try again in a minute.", ...(undecided ? { undecided } : {}) };
  }
}

/**
 * Tell the owner that a list takes nobody else, once a day. Best effort: the refusal was answered
 * already. The day starts when the mail was ACCEPTED. After one that was refused, the next person
 * who is turned away a quarter of an hour later sets off another try.
 */
export async function notifyListFull(list: string): Promise<void> {
  const to = process.env.OWNER_EMAIL;
  const key = process.env.RESEND_API_KEY;
  const kv = kvConfigFromEnv();
  if (!to || !key || !kv) return;
  const told = `lumenia:${list}:full`;
  if ((await storeCommand(kv, ["SET", told, "1", "NX", "EX", FULL_RETRY_SECONDS], "contact store")) !== "OK") return;
  await postResend(
    key,
    {
      from: process.env.RESEND_FROM ?? "Lumenia <onboarding@resend.dev>",
      to: [to],
      subject: `The ${list} list is full (${process.env.STELLAR_NETWORK ?? "testnet"})`,
      text:
        `The "${list}" list holds ${MAX_PER_LIST} addresses and takes nobody else until it is shorter.\n\n` +
        `Read it with the owner CLI ("pilot waitlist" prints the pilot one). It is the set lumenia:${list} ` +
        `in the Upstash store: remove what does not belong there, or save it elsewhere and delete the set.\n`,
    },
    "contact:full",
    { owner: true },
  );
  await storeCommand(kv, ["SET", told, "1", "EX", 86_400], "contact store");
}

/**
 * Owner CLI only (`pilot waitlist`): every address on one list, sorted. The "pilot" list is the
 * people who asked for real money before they had an account, so there is no wallet to approve and
 * the owner answers them by hand. Printed to the owner's terminal; no route exposes it. Throws
 * without a store, and on a store error.
 */
export async function listContacts(list: string): Promise<string[]> {
  if (!LISTS.has(list)) throw new Error("unknown list");
  const kv = kvConfigFromEnv();
  if (!kv) throw new Error("contact store not configured (KV_REST_API_URL / KV_REST_API_TOKEN)");
  const members = await storeCommand(kv, ["SMEMBERS", `lumenia:${list}`], "contact store");
  return Array.isArray(members) ? members.map(String).sort() : [];
}
