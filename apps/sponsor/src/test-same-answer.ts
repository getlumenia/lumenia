/**
 * A request that works once, asked again (lib/same-answer.ts), offline, through worker.fetch over the
 * project's own stand-in for the store (cli/fake-kv.ts).
 *
 * [1] a name taken, a name given up, a backup stored, a request to join: the very same request again is
 *     given the answer the first one was given, and nothing runs twice.
 * [2] who is NOT given it: another request, however close, and one that only carries a six-digit code.
 * [3] what is kept, for how long, and what the look costs.
 * [4] a copy that comes while the first is still being worked on.
 *
 * RUN: pnpm --filter @lumenia/sponsor test:same-answer
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Keypair } from "@stellar/stellar-sdk";
import { handleProofMessage, proofNonce } from "./lib/handles.js";
import { idForEmail } from "./lib/recovery-otp.js";
import { ANSWER_WAIT, keyOf, toldOnce, worksOnce, type Told } from "./lib/same-answer.js";

let pass = 0;
let fail = 0;
const check = (n: string, ok: boolean, d: unknown = "") => {
  console.log(`  ${ok ? "✔" : "✗"} ${n}${ok || d === "" ? "" : `  (${typeof d === "string" ? d : JSON.stringify(d)})`}`);
  ok ? pass++ : fail++;
};

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((ready) => s.listen(0, "127.0.0.1", ready));
  const { port } = s.address() as AddressInfo;
  await new Promise((closed) => s.close(closed));
  return port;
}

type Answer = { status: number; body: Record<string, unknown> };

async function main(): Promise<void> {
  const port = await freePort();
  process.argv.push("--port", String(port), "--quiet");
  await import("./cli/fake-kv.js");
  const STORE = `http://127.0.0.1:${port}`;
  const ENV = {
    STELLAR_NETWORK: "testnet",
    SPONSOR_SECRET: Keypair.random().secret(),
    USDC_ISSUER: Keypair.random().publicKey(),
    KV_REST_API_URL: STORE,
    KV_REST_API_TOKEN: "local",
    RATE_CAP: "1000",
    ACCOUNT_RATE_CAP: "1000",
    // The emailed codes are read off the local log line: no mailer in this suite.
    RECOVERY_ALLOW_MEMORY_STORE: "1",
  };
  delete process.env.RESEND_API_KEY;
  Object.assign(process.env, ENV);
  const { default: worker } = await import("./worker.js");

  /** What each request asked the store, by command. */
  const realFetch = globalThis.fetch;
  let asked: string[][] = [];
  let down = false;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).startsWith(STORE)) {
      if (down) return new Response("down", { status: 500 });
      if (String(input).endsWith("/pipeline")) asked.push(...(JSON.parse(String(init?.body)) as string[][]));
    }
    return realFetch(input as string, init);
  }) as typeof fetch;
  const under = (op: string) => asked.filter((c) => c[0] === op && c[1]!.startsWith("answered:"));
  const looks = () => under("GET").filter((c) => !c[1]!.endsWith(":at-work")).length;
  const kept = () => under("SET");
  const starts = () => under("INCR");
  /** What the store holds for one request: the answer, and how many are at work on it. */
  const held = async (key: string) => {
    const res = await realFetch(`${STORE}/pipeline`, { method: "POST", headers: { authorization: "Bearer local" }, body: JSON.stringify([["GET", key], ["GET", `${key}:at-work`]]) });
    const [answer, count] = (await res.json()) as { result: string | null }[];
    return { answer: answer!.result === null ? null : (JSON.parse(String(answer!.result)) as Told), atWork: Number(count!.result ?? 0) };
  };

  let callers = 0;
  const post = async (path: string, body: unknown, from = `10.2.0.${++callers}`): Promise<Answer> => {
    const later: Promise<unknown>[] = [];
    const res = await worker.fetch(
      new Request(`https://sponsor.test${path}`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": from }, body: JSON.stringify(body) }),
      ENV,
      { waitUntil: (p: Promise<unknown>) => void later.push(p) },
    );
    const answer = { status: res.status, body: (await res.json()) as Record<string, unknown> };
    await Promise.all(later);
    return answer;
  };
  const same = (a: Answer, b: Answer) => a.status === 200 && JSON.stringify(a) === JSON.stringify(b);
  const prove = (kp: Keypair, action: "claim" | "release" | "links", name: string) => {
    const [ts, nonce] = [Math.floor(Date.now() / 1000), proofNonce()];
    return { pubkey: kp.publicKey(), ts, nonce, proof: kp.sign(Buffer.from(handleProofMessage(action, name, kp.publicKey(), ts, nonce, "testnet"), "utf8")).toString("base64") };
  };
  const codeFor = async (email: string): Promise<string> => {
    const lines: string[] = [];
    const real = console.log;
    console.log = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
    try {
      await post("/recovery-otp", { email });
    } finally {
      console.log = real;
    }
    return lines.map((l) => /code for .*: (\d{6})$/.exec(l)?.[1]).find(Boolean) ?? "";
  };
  const BOX = { formatVersion: 1, copies: [{ kind: "password", iv: "AAAA", ct: "BBBB", salt: "CCCC", argon: { memMiB: 48, time: 2, parallelism: 1 } }] };
  const [alice, bob] = [Keypair.random(), Keypair.random()];
  /** A body the name routes may remember: what counts is that it carries something shaped like a signature. */
  const signed = (name: string) => ({ name, proof: "A".repeat(88) });

  console.log("[1] the same request again is given the same answer");
  const claim = { name: "aysek", ...prove(alice, "claim", "aysek") };
  const took = await post("/handle-claim", claim);
  const tookAgain = await post("/handle-claim", claim);
  check("a name that was given is not called 'already used' to the account it was given to", took.body.ok === true && same(took, tookAgain), tookAgain);
  const release = { name: "aysek", ...prove(alice, "release", "aysek") };
  const gave = await post("/handle-release", release);
  check("nor is giving it up called a name nobody holds", gave.body.ok === true && same(gave, await post("/handle-release", release)), gave);
  {
    const email = "ayse@example.com";
    const id = await idForEmail(email);
    const backup = { id, box: BOX, code: await codeFor(email), owner: prove(alice, "links", id) };
    const stored = await post("/recovery", backup);
    const again = await post("/recovery", backup);
    check("a backup that was stored is not answered with 'invalid or expired code'", stored.body.bound === true && same(stored, again), [stored, again]);
    const letGo = { id, owner: prove(alice, "links", `release:${id}`) };
    const went = await post("/recovery-release", letGo);
    check("nor is an email that was let go", same(went, await post("/recovery-release", letGo)), went);
  }

  console.log("[2] and nobody else is given it");
  {
    const other = await post("/handle-claim", { ...claim, name: "aysek2" });
    check("the same proof under another name is another request, and is refused", other.status === 409, other);
    const bobs = await post("/handle-claim", { name: "mehmet", ...prove(bob, "claim", "mehmet") });
    const thief = await post("/handle-claim", { name: "mehmet", ...prove(alice, "claim", "mehmet") });
    check("a name somebody else holds stays taken", bobs.status === 200 && thief.status === 409 && !("ok" in thief.body), thief);

    const email = "can@example.com";
    const id = await idForEmail(email);
    asked = [];
    const unsigned = { id, box: BOX, code: await codeFor(email) };
    const first = await post("/recovery", unsigned);
    const second = await post("/recovery", unsigned);
    check("a backup nobody signed for is not remembered: its only proof was the code", first.status === 200 && second.status === 401 && kept().length === 0 && starts().length === 0, [first.status, second.status]);
    const fetchBody = { id, code: await codeFor(email) };
    const box = await post("/recovery-fetch", fetchBody);
    const guess = await post("/recovery-fetch", fetchBody);
    check("the stored box is handed out once per code, to the same request too", box.status === 200 && "box" in box.body && guess.status === 401 && looks() === 0 && kept().length === 0, [box.status, guess.status, looks()]);
  }

  console.log("[3] what is kept, for how long, and what the look costs");
  {
    asked = [];
    const name = { name: "zeynep", ...prove(bob, "claim", "zeynep") };
    // bob holds a name already, so this one is refused; a refusal is never kept.
    const refused = await post("/handle-claim", name);
    const key = (await keyOf("testnet", "/handle-claim", name))!;
    check("a refusal is not an answer to keep, and leaves nothing behind", refused.status === 409 && kept().length === 0 && starts().length === 1 && looks() === 1 && (await held(key)).answer === null && (await held(key)).atWork === 0, refused);
    await post("/handle-release", { name: "mehmet", ...prove(bob, "release", "mehmet") });
    const [set] = kept();
    check("a 200 is kept ten minutes, under a digest: neither the key nor the value carries the proof", set?.at(-2) === "EX" && set.at(-1) === "600" && /^answered:testnet:[0-9a-f]{64}$/.test(set[1]!) && JSON.parse(set[2]!).status === 200 && JSON.parse(set[2]!).body.name === "mehmet" && !set[2]!.includes("proof"), set);

    asked = [];
    for (let i = 0; i < 60; i++) await post("/handle-claim", { name: "mehmet", pubkey: bob.publicKey(), ts: 1, nonce: "x", proof: "A".repeat(88) }, "203.0.113.5");
    check("sixty refused requests from one address are followed thirty times a minute at most", starts().length === 30 && looks() <= 30, [starts().length, looks()]);
    asked = [];
    for (let i = 0; i < 40; i++) await post("/handle-claim", {}, "203.0.113.6");
    const real = await post("/handle-claim", claim, "203.0.113.6");
    check("junk uses up nobody's looks: a copy from the same address still gets its answer", starts().length === 1 && same(took, real), [starts().length, real]);
    down = true;
    const blind = await post("/handle-claim", claim);
    down = false;
    check("a store that does not answer changes nothing: the refusal goes out", blind.status >= 400 && !same(blind, took), blind);

    const ok = (body: Record<string, unknown>, status = 200) => async (): Promise<Told> => ({ status, body });
    const told = async (path: string, body: Record<string, unknown>, answer: () => Promise<Told>) => {
      const later: Promise<unknown>[] = [];
      const out = await toldOnce(path, (await keyOf("testnet", path, body))!, answer, (p) => void later.push(p));
      await Promise.all(later);
      return out;
    };
    for (const [path, body, seconds] of [["/cctp-relay", { burnTxHash: `0x${"ab".repeat(32)}`, sourceDomain: 6 }, "604800"]] as const) {
      asked = [];
      await told(path, body, ok({ hash: "h" }));
      const was = kept()[0];
      const again = await told(path, body, ok({ error: "one relay per sender every 10 s" }, 429));
      check(`${path}: its answer names a transaction anybody can read, and is kept ${seconds} seconds`, again.status === 200 && again.body.hash === "h" && was?.at(-1) === seconds, was);
      const other = await told(path, { ...body, memo: "another" }, ok({ error: "no" }, 429));
      check("  ...for that request, on that network", other.status === 429 && (await held((await keyOf("mainnet", path, body))!)).answer === null);
    }
    {
      const burn = { burnTxHash: `0x${"cd".repeat(32)}` };
      asked = [];
      await told("/cctp-relay", burn, ok({ status: "pending" }, 202));
      check("an answer that says 'not yet' is no answer to keep", kept().length === 0);
      await told("/cctp-relay", burn, ok({ status: "minted", hash: "m", confirmed: false }, 202));
      const minted = await told("/cctp-relay", burn, ok({ error: "already minted" }, 400));
      check("one that went out and was not seen to land is: the copy is told that, and not 'already minted'", kept().length === 1 && kept()[0]!.at(-1) === "600" && minted.status === 202 && minted.body.hash === "m", minted);
      const landed = await told("/cctp-relay", burn, ok({ status: "minted", hash: "m", confirmed: true }));
      check("  ...until a later look saw it land", landed.status === 200 && (await held((await keyOf("testnet", "/cctp-relay", burn))!)).answer?.status === 200);
    }
    check("the money routes have their own way (lib/posted-once.ts, lib/claim-lock.ts) and are not in this one", ["/feebump", "/send-link", "/payout", "/sweep", "/v2-deposit", "/v2-reclaim", "/v2-claim", "/cctp-burn", "/recovery-fetch", "/recovery-otp"].every((p) => !worksOnce(p)));
    /* The seven routes of the table that have no `spent400` (lib/same-answer.ts ROUTES), each
       with a body its `may` accepts. Nothing here notices a route that is added to the table: it
       needs a line of its own. An answer is kept for the very request first: without one a 400
       would come back as itself whatever the rule for a 400 is, and the check would hold nothing.
       Then the same request is refused twice. Above 400 it is given the kept answer, at one look.
       At 400 it hears its own refusal, and no look is made: a request of the wrong shape hides
       nothing there. The eighth route says "already minted" with a 400 too, and the checks above
       hold that one. */
    const owned = (id: string) => ({ id, owner: { proof: "A".repeat(88) } });
    const unspent: [string, Record<string, unknown>][] = [
      ["/recovery", owned("shape-recovery")],
      ["/recovery-release", owned("shape-release")],
      ["/pilot-request", owned("shape-pilot")],
      ["/handle-claim", signed("shape-claim")],
      ["/handle-release", signed("shape-give-up")],
      ["/identity-attach", { way: "shape-attach", accountProof: { proof: "A".repeat(88) } }],
      ["/identity-detach-mine", signed("shape-detach")],
    ];
    for (const [path, body] of unspent) {
      const key = await keyOf("testnet", path, body);
      await told(path, body, ok({ ok: true }));
      asked = [];
      const used = await told(path, body, ok({ error: "this request was already used" }, 409));
      check(`${path}: the very same request, refused above 400, is given the answer that was kept, at one look`, key !== null && used.status === 200 && used.body.ok === true && looks() === 1 && kept().length === 0, [key !== null, used, looks()]);
      asked = [];
      const shape = await told(path, body, ok({ error: "shape?" }, 400));
      check(`  ...${path}: and a 400 for it is given as itself, at no look`, shape.status === 400 && shape.body.error === "shape?" && looks() === 0 && kept().length === 0, [shape, looks()]);
    }
  }

  console.log("[4] a copy that comes while the first is still being worked on");
  {
    ANSWER_WAIT.stepMs = 20;
    const carol = Keypair.random();
    const twice = { name: "carol", ...prove(carol, "claim", "carol") };
    const both = await Promise.all([post("/handle-claim", twice), post("/handle-claim", twice)]);
    check("one name asked for twice at once: both are told that it was given", both.every((a) => a.status === 200 && a.body.ok === true), both);
    const email = "carol@example.com";
    const id = await idForEmail(email);
    const backup = { id, box: BOX, code: await codeFor(email), owner: prove(carol, "links", id) };
    const stored = await Promise.all([post("/recovery", backup), post("/recovery", backup), post("/recovery", backup)]);
    check("one backup sent three times at once: nobody hears that the code is wrong", stored.every((a) => a.status === 200 && a.body.bound === true), stored);

    /** Two posts of one request; the second starts while the first is at work. */
    const overlap = async (path: string, body: Record<string, unknown>, first: Told, second: Told) => {
      const key = (await keyOf("testnet", path, body))!;
      let runs = 0;
      let end = () => {};
      const working = new Promise<void>((r) => (end = r));
      const later: Promise<unknown>[] = [];
      const one = toldOnce(path, key, async () => (runs++, await working, first), (p) => void later.push(p));
      while ((await held(key)).atWork !== 1) await new Promise((r) => setTimeout(r, 1));
      const two = toldOnce(path, key, async () => (runs++, second), (p) => void later.push(p));
      setTimeout(end, 60);
      const out = await Promise.all([one, two]);
      await Promise.all(later);
      return { out, runs, left: await held(key) };
    };
    asked = [];
    const released = await overlap("/handle-release", signed("dora"), { status: 200, body: { ok: true } }, { status: 409, body: { error: "this request was already used" } });
    check("refused because the first one is under way: it waits, and is given that one's answer", released.out[1].status === 200 && released.out[1].body.ok === true, released);
    const bridged = await overlap("/cctp-relay", { burnTxHash: `0x${"ef".repeat(32)}` }, { status: 200, body: { hash: "b" } }, { status: 200, body: { hash: "a second mint" } });
    check("a bridged transfer is not minted beside itself: the copy never runs", bridged.runs === 1 && bridged.out[1].body.hash === "b", bridged);
    const no = await overlap("/handle-release", signed("erin"), { status: 403, body: { error: "not allowed" } }, { status: 429, body: { error: "later" } });
    check("the first was refused: the copy hears its own refusal, and nothing is kept", no.out[0].status === 403 && no.out[1].status === 429 && no.left.answer === null && no.left.atWork === 0, no);
    const key = (await keyOf("testnet", "/handle-release", signed("faye")))!;
    void toldOnce("/handle-release", key, () => new Promise<Told>(() => {}), () => {});
    while ((await held(key)).atWork !== 1) await new Promise((r) => setTimeout(r, 1));
    const tired = await toldOnce("/handle-release", key, async () => ({ status: 429, body: { error: "later" } }), () => {}, { stepMs: 1, steps: 3 });
    check("  ...and nobody waits for ever", tired.status === 429, tired);
    check("a request at work is counted for a minute, in case it never ends", under("EXPIRE").length >= starts().length && under("EXPIRE").every((c) => c[2] === "60"), under("EXPIRE")[0]);
  }

  console.log(fail === 0 ? `\n✅ SAME ANSWER TESTS ${pass}/${pass}` : `\n❌ ${fail} FAILURES (${pass} passed)`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error("💥", e);
  process.exit(1);
});
