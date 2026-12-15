/**
 * A request that works once, asked again (lib/same-answer.ts), offline, through worker.fetch over the
 * project's own stand-in for the store (cli/fake-kv.ts).
 *
 * [1] a name taken, a name given up, a backup stored, a request to join: the very same request again is
 *     given the answer the first one was given, and nothing runs twice.
 * [2] who is NOT given it: another request, however close, and one that only carries a six-digit code.
 * [3] what is kept, for how long, and what the look costs.
 *
 * RUN: pnpm --filter @lumenia/sponsor test:same-answer
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Keypair } from "@stellar/stellar-sdk";
import { handleProofMessage, proofNonce } from "./lib/handles.js";
import { idForEmail } from "./lib/recovery-otp.js";
import { answerBefore, keepAnswer, keepsAnswers, mayHideAnswer } from "./lib/same-answer.js";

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
  const looks = () => asked.filter((c) => c[0] === "GET" && c[1]!.startsWith("answered:")).length;
  const kept = () => asked.filter((c) => c[0] === "SET" && c[1]!.startsWith("answered:"));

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
    check("a backup nobody signed for is not remembered: its only proof was the code", first.status === 200 && second.status === 401 && kept().length === 0, [first.status, second.status]);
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
    check("a refusal is not an answer to keep", refused.status === 409 && kept().length === 0, refused);
    await post("/handle-release", { name: "mehmet", ...prove(bob, "release", "mehmet") });
    const [set] = kept();
    check("a 200 is kept ten minutes, under a digest: neither the key nor the value carries the proof", set?.at(-2) === "EX" && set.at(-1) === "600" && /^answered:testnet:[0-9a-f]{64}$/.test(set[1]!) && JSON.parse(set[2]!).name === "mehmet" && !set[2]!.includes("proof"), set);

    asked = [];
    for (let i = 0; i < 60; i++) await post("/handle-claim", { name: "mehmet", pubkey: bob.publicKey(), ts: 1, nonce: "x", proof: "A".repeat(88) }, "203.0.113.5");
    check("sixty refused requests from one address are looked up thirty times a minute at most", looks() === 30, looks());
    down = true;
    const blind = await post("/handle-claim", claim);
    down = false;
    check("a store that does not answer changes nothing: the refusal goes out", blind.status >= 400 && !same(blind, took), blind);

    for (const [path, body, seconds] of [
      ["/near/practice-link", { publicKey: "ed25519:x", amountUsdc: "0.5" }, "600"],
      ["/near/relay", { signedDelegate: "AAAA" }, "600"],
      ["/cctp-relay", { burnTxHash: `0x${"ab".repeat(32)}`, sourceDomain: 6 }, "604800"],
    ] as const) {
      asked = [];
      await keepAnswer("testnet", path, body, { hash: "h" });
      const was = kept()[0];
      check(`${path}: its answer names a transaction anybody can read, and is kept ${seconds} seconds`, mayHideAnswer(path, 429) && (await answerBefore("testnet", path, body))?.hash === "h" && was?.at(-1) === seconds, was);
      check("  ...for that request, on that network", (await answerBefore("testnet", path, { ...body, memo: "x" })) === null && (await answerBefore("mainnet", path, body)) === null);
    }
    check("the money routes have their own way (lib/posted-once.ts, lib/claim-lock.ts) and are not in this one", ["/feebump", "/send-link", "/payout", "/sweep", "/v2-deposit", "/v2-reclaim", "/v2-claim", "/cctp-burn", "/recovery-fetch", "/recovery-otp"].every((p) => !keepsAnswers(p) && ![400, 401, 409, 429, 503].some((s) => mayHideAnswer(p, s))));
    check("a request of the wrong shape costs no look, except where 'already minted' is a 400 too", !mayHideAnswer("/handle-claim", 400) && !mayHideAnswer("/near/practice-link", 400) && mayHideAnswer("/cctp-relay", 400));
  }

  console.log(fail === 0 ? `\n✅ SAME ANSWER TESTS ${pass}/${pass}` : `\n❌ ${fail} FAILURES (${pass} passed)`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error("💥", e);
  process.exit(1);
});
