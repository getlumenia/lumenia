/**
 * COUNTS THAT CAN ALWAYS BE GIVEN BACK (lib/reservation.ts), and the per-day counts that are made of
 * them (lib/day-count.ts): offline, on a store in memory whose requests can be lost on the way there or
 * on the way back.
 *
 * RUN: pnpm --filter @lumenia/sponsor test:reservation
 */
import { answerEval, type Reply } from "./cli/fenced-script.js";
import { __resetDayCountsForTests, countToday, dayCountKey, type DayLimits } from "./lib/day-count.js";
import { reserve } from "./lib/reservation.js";
import { STORE_TIMEOUT_MS } from "./lib/store-fetch.js";

let pass = 0,
  fail = 0;
const check = (n: string, ok: boolean, d = "") => {
  console.log(`  ${ok ? "✔" : "✗"} ${n}${d ? `  (${d})` : ""}`);
  ok ? pass++ : fail++;
};

type Fate = "answered" | "never arrives" | "answer lost" | "stalls";

/** The store in memory. `fates` says what becomes of each request, in order; the rest are answered. */
function installStore(...fates: Fate[]) {
  const values = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  const setAt = (key: string) => sets.get(key) ?? sets.set(key, new Set()).get(key)!;
  const expiries = new Map<string, number>();
  const requests: string[][][] = [];
  /** What was carried out, each script's own commands included: "INCRBY day". */
  const ran: string[] = [];
  const get = (key: string) => values.get(key) ?? null;
  let odd: ((cmd: string[], carryOut: () => Reply) => Reply | undefined) | undefined;
  const run = (cmd: string[]): Reply => odd?.(cmd, () => carryOut(cmd)) ?? carryOut(cmd);
  const carryOut = (cmd: string[]): Reply => {
    const [op, key = "", value = "", ...flags] = cmd;
    if (op === "EVAL") return answerEval(cmd.slice(1), { get, run });
    ran.push(`${op} ${key.split(":")[0] === "receipt" ? "receipt" : key}`);
    if (op === "INCRBY") {
      const held = get(key) ?? "0";
      if (!/^-?\d+$/.test(held)) return { error: "ERR value is not an integer or out of range" };
      values.set(key, String(BigInt(held) + BigInt(value)));
      return { result: Number(values.get(key)) };
    }
    if (op === "SET") {
      values.set(key, value);
      if (flags[0] === "EX") expiries.set(key, Number(flags[1]));
      return { result: "OK" };
    }
    if (op === "DEL") return { result: values.delete(key) ? 1 : 0 };
    if (op === "EXPIRE") {
      expiries.set(key, Number(value));
      return { result: values.has(key) || sets.has(key) ? 1 : 0 };
    }
    if (op === "SADD") return { result: setAt(key).has(value) ? 0 : (setAt(key).add(value), 1) };
    if (op === "SREM") return { result: setAt(key).delete(value) ? 1 : 0 };
    if (op === "SCARD") return { result: setAt(key).size };
    return { error: `UNSUPPORTED ${op}` };
  };
  globalThis.fetch = (async (_url: string | URL, init?: { body?: string; signal?: AbortSignal }) => {
    const commands = JSON.parse(String(init?.body)) as string[][];
    requests.push(commands);
    const fate = fates.shift() ?? "answered";
    if (fate === "never arrives") return new Response("down", { status: 500 });
    const rows = commands.map(run);
    // Carried out, and then nothing until the caller's own deadline.
    if (fate === "stalls") return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
    return fate === "answer lost" ? new Response("lost", { status: 500 }) : new Response(JSON.stringify(rows));
  }) as typeof fetch;
  return {
    values,
    sets,
    expiries,
    requests,
    ran,
    receipts: () => [...values.keys()].filter((k) => k.startsWith("receipt:")),
    /** Answer some commands in another way, carried out or not; undefined leaves the command to the store. */
    answerWith: (how: typeof odd) => void (odd = how),
  };
}

const kv = { url: "https://store.test", token: "t" };
const DAY = { store: "test store", keepSeconds: 172_800 };
const thrown = async (run: () => Promise<unknown>): Promise<string> => run().then(() => "", (e: Error) => e.message);

async function main(): Promise<void> {
  console.warn = () => {};

  console.log("[1] a reservation and its give-back");
  {
    const s = installStore();
    s.values.set("day", "40");
    const r = await reserve(kv, ["day", "day:sender"], 5n, DAY);
    check("both counters move in one request, and the totals come back in the order asked", s.requests.length === 1 && r.totals.join() === "45,5", r.totals.join());
    check("each counter is given its expiry", s.expiries.get("day") === 172_800 && s.expiries.get("day:sender") === 172_800);
    check("the request is one command, so the store takes all of it or none", s.requests[0]!.length === 1 && s.requests[0]![0]![0] === "EVAL");
    check("which writes the receipt before it counts anything", s.ran.join() === "SET receipt,INCRBY day,EXPIRE day,INCRBY day:sender,EXPIRE day:sender", s.ran.join());
    check("and it does not stay for ever", s.expiries.get(s.receipts()[0]!) === 600);
    await r.giveBack();
    check("the give-back moves both counters back and takes the receipt with it", s.values.get("day") === "40" && s.values.get("day:sender") === "0" && s.receipts().length === 0);
    await r.giveBack();
    check("asked again, it gives nothing more back", s.values.get("day") === "40" && s.values.get("day:sender") === "0");
  }
  {
    const s = installStore();
    const [a, b] = await Promise.all([reserve(kv, ["places"], 1n, { store: "test store" }), reserve(kv, ["places"], 1n, { store: "test store" })]);
    await a!.giveBack();
    await a!.giveBack();
    check("two reservations never give back each other's count", s.values.get("places") === "1" && s.receipts().length === 1);
    await b!.giveBack();
    check("a counter with no expiry is left without one", s.values.get("places") === "0" && !s.expiries.has("places"));
  }

  console.log("[2] an answer that never came");
  {
    const s = installStore("answer lost");
    const why = await thrown(() => reserve(kv, ["places"], 1n, { store: "test store" }));
    check("a count whose answer was lost is refused, and nothing stays counted", why === "test store returned 500" && s.values.get("places") === "0" && s.receipts().length === 0, `${why}; ${s.values.get("places")} held`);
  }
  {
    const s = installStore("never arrives");
    s.values.set("places", "2");
    const why = await thrown(() => reserve(kv, ["places"], 1n, { store: "test store" }));
    check("a count that never reached the store is refused, and nothing is given back for it", why !== "" && s.values.get("places") === "2", `${s.values.get("places")} held`);
  }
  {
    const s = installStore("answer lost", "answer lost");
    await thrown(() => reserve(kv, ["places"], 1n, { store: "test store" }));
    check("a give-back whose own answer was lost is sent again, and counts once", s.requests.length === 3 && s.values.get("places") === "0", `${s.requests.length} requests, ${s.values.get("places")} held`);
  }
  {
    const s = installStore("answer lost", "never arrives");
    await thrown(() => reserve(kv, ["places"], 1n, { store: "test store" }));
    check("one that never arrived is sent again too", s.requests.length === 3 && s.values.get("places") === "0");
  }
  {
    const s = installStore("answer lost", "never arrives", "never arrives");
    const why = await thrown(() => reserve(kv, ["places"], 1n, { store: "test store" }));
    check("with a store that is gone for good, the count stays and the caller is still refused", why !== "" && s.requests.length === 3 && s.values.get("places") === "1");
  }
  {
    const s = installStore("stalls", "stalls", "stalls");
    const keepAlive = setTimeout(() => {}, 10_000); // Node's deadline timer does not hold the event loop open
    const t0 = Date.now();
    const why = await thrown(() => reserve(kv, ["places"], 1n, { store: "test store" }));
    const took = Date.now() - t0;
    clearTimeout(keepAlive);
    check("a store that stalls is given two deadlines in all, not three", /did not answer within/.test(why) && s.requests.length === 2 && took < 2 * STORE_TIMEOUT_MS + 1_000, `${s.requests.length} requests, ${took} ms`);
    check("and what it carried out without answering is given back", s.values.get("places") === "0" && s.receipts().length === 0, `${s.values.get("places")} held`);
  }
  {
    const s = installStore("answered", "answer lost");
    const r = await reserve(kv, ["day", "day:sender"], 7n, DAY);
    await r.giveBack();
    check("the same for a give-back later on", s.values.get("day") === "0" && s.values.get("day:sender") === "0" && s.requests.length === 3);
  }

  console.log("[3] a store that refuses");
  for (const [when, refuses] of [
    ["the whole command", (cmd: string[]) => cmd[0] === "EVAL"],
    ["the script's first write, as a replica does", (cmd: string[]) => cmd[0] === "SET"],
  ] as const) {
    const s = installStore();
    s.values.set("places", "4");
    let left = 1; // refused once, and in order again by the time the give-back comes
    s.answerWith((cmd) => (refuses(cmd) && left-- > 0 ? { error: "READONLY You can't write against a read only replica." } : undefined));
    const why = await thrown(() => reserve(kv, ["places"], 1n, { store: "test store" }));
    check(`${when}: the caller is told`, /^test store error: READONLY/.test(why), why);
    check("nothing was counted, and nothing is given back for it", s.values.get("places") === "4" && s.receipts().length === 0, `${s.values.get("places")} held`);
  }
  for (const [broken, moved] of [["day", "day:sender"], ["day:sender", "day"]] as const) {
    const s = installStore();
    s.values.set(broken, "not a number");
    s.values.set(moved, "40");
    const why = await thrown(() => reserve(kv, ["day", "day:sender"], 5n, DAY));
    check(`${broken} holds no number: refused`, /^test store error: ERR value is not an integer/.test(why), why);
    check("and the other counter stands where it stood", s.values.get(moved) === "40" && s.receipts().length === 0, `${s.values.get(moved)} held`);
  }

  console.log("[4] an answer that is no count");
  for (const [how, answer] of [
    ["no result at all", {} as Reply],
    ["null", { result: null }],
    ["a number on its own", { result: 1 }],
    ["an empty list", { result: [] }],
    ["a word", { result: ["many"] }],
    ["a fraction", { result: [1.5] }],
  ] as const) {
    const s = installStore();
    s.answerWith((cmd, carryOut) => (cmd[0] === "EVAL" && s.requests.length === 1 ? (carryOut(), answer) : undefined));
    const why = await thrown(() => reserve(kv, ["places"], 1n, { store: "test store" }));
    check(`${how}: refused, and given back`, /without a count/.test(why) && s.ran.includes("INCRBY places") && s.values.get("places") === "0", `${why}; ${s.values.get("places")} held`);
  }
  {
    const s = installStore();
    s.answerWith((cmd) => {
      if (cmd[0] !== "INCRBY") return undefined;
      s.values.set(cmd[1]!, String(BigInt(s.values.get(cmd[1]!) ?? "0") + BigInt(cmd[2]!)));
      return { result: s.values.get(cmd[1]!) };
    });
    s.values.set("wei", "50000000000000001");
    const r = await reserve(kv, ["wei"], 1n, DAY);
    check("digits in a string are a count, to the last one", r.totals[0] === 50000000000000002n, String(r.totals[0]));
  }

  console.log("[5] the per-day counts");
  {
    const noon = Date.UTC(2020, 11, 20, 12);
    const [mine, all] = [dayCountKey("things", noon, "of:me"), dayCountKey("things", noon)];
    const limits: DayLimits = [
      { key: mine, max: 2, refusal: "you are at your two" },
      { key: all, max: 3, refusal: "the day is full" },
    ];
    const closed = { counter: "the day's counter of things", failClosed: "nothing is made", now: noon };
    process.env.KV_REST_API_URL = kv.url;
    process.env.KV_REST_API_TOKEN = kv.token;
    const s = installStore("answer lost");
    const standing = () => `${s.values.get(mine) ?? "0"} of mine, ${s.values.get(all) ?? "0"} in all`;

    const lost = await countToday(limits, closed);
    check("a count whose answer was lost is refused by a budget that fails closed, and keeps no place", !lost.ok && /unavailable, so nothing is made \(fail-closed\): day count store returned 500/.test(lost.reason ?? "") && standing() === "0 of mine, 0 in all", `${lost.reason}; ${standing()}`);
    const two = [await countToday(limits, closed), await countToday(limits, closed)];
    const third = await countToday(limits, closed);
    check("two fit, the third is told whose limit it is and takes no place", two.every((v) => v.ok) && third.reason === "you are at your two" && standing() === "2 of mine, 2 in all", `${third.reason}; ${standing()}`);
    check("both counters expire", s.expiries.get(mine) === 172_800 && s.expiries.get(all) === 172_800);
    await two[0]!.release!();
    await two[0]!.release!();
    check("a place given back twice comes back once", standing() === "1 of mine, 1 in all", standing());

    const exit = (name: string) => countToday([{ key: "exits", max: 2, refusal: "both used" }], { counter: "the day's exits", name, now: noon });
    const first = await exit("a");
    const [again, second, over] = [await exit("a"), await exit("b"), await exit("c")];
    check("a named thing counts once, however often it is asked for", first.ok && again.ok && second.ok && over.reason === "both used" && [...s.sets.get("exits")!].join() === "a,b", [...s.sets.get("exits")!].join());
    await again.release!();
    check("and only the call that added it can take it out", [...s.sets.get("exits")!].join() === "a,b");
    await first.release!();
    check("which it does", [...s.sets.get("exits")!].join() === "b");

    const open = (now: number) => countToday([{ key: dayCountKey("open", now), max: 1, refusal: "one a day" }], { counter: "the day's counter that fails open", now });
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    __resetDayCountsForTests();
    const yesterday = await open(noon);
    const today = await open(noon + 86_400_000);
    await yesterday.release!();
    check("with no store at all this isolate counts, and a place of yesterday's is not given back to today", yesterday.ok && today.ok && (await open(noon + 86_400_000)).reason === "one a day");
    await today.release!();
    await today.release!();
    check("a place of today's is, and only once", (await open(noon + 86_400_000)).ok && !(await open(noon + 86_400_000)).ok);
    __resetDayCountsForTests();
  }

  console.log(fail === 0 ? `\n✅ RESERVATION TESTS ${pass}/${pass}` : `\n❌ ${fail} FAILURES (${pass} passed)`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error("💥", e);
  process.exit(1);
});
