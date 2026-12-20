/**
 * The halt drill (lib/halt-drill.ts), offline: a fake Worker whose routes see the halt after
 * different delays (isolates with a stale cache), a sponsor halted by somebody else, a store that
 * fails halfway, and the route list kept equal to worker.ts's VALUE_ROUTES + GRANT_ROUTES.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  HALT_GRANT_ROUTES,
  HALT_HTML_MARK,
  HALT_JSON_ERROR,
  HALT_VALUE_ROUTES,
  formatDrill,
  isHaltAnswer,
  runHaltDrill,
  type DrillDeps,
  type HealthHalt,
} from "./lib/halt-drill.js";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (ok) pass += 1;
  else fail += 1;
}

const ALL = [...HALT_VALUE_ROUTES, ...HALT_GRANT_ROUTES] as string[];

/** A fake Worker: each route notices a halt `lag(route)` ms after it is written, and a resume likewise. */
function fakeWorker(opts: { lag?: (route: string) => number; healthLag?: number; healthNeverHalts?: boolean; healthNeverClears?: boolean; preHalted?: HealthHalt; failClearOnce?: boolean; failSet?: boolean; neverHalts?: string } = {}) {
  let clock = 1_000_000;
  let haltAt: number | null = opts.preHalted?.halted ? 0 : null;
  let clearAt: number | null = null;
  let reason: string | null = opts.preHalted?.reason ?? null;
  let sets = 0;
  let clears = 0;
  let clearFailures = opts.failClearOnce ? 1 : 0;
  const lag = opts.lag ?? (() => 0);
  const haltedFor = (route: string) => {
    if (route === opts.neverHalts) return false;
    if (haltAt === null) return false;
    const seenHalt = clock >= haltAt + lag(route);
    const seenClear = clearAt !== null && clock >= clearAt + lag(route);
    return seenHalt && !seenClear;
  };
  const deps: DrillDeps = {
    probe: async (route) => {
      clock += 5;
      if (haltedFor(route)) {
        return (HALT_GRANT_ROUTES as readonly string[]).includes(route)
          ? { status: 503, body: `<h2>Paused</h2><p>${HALT_HTML_MARK} right now.</p>` }
          : { status: 503, body: JSON.stringify({ error: HALT_JSON_ERROR }) };
      }
      return (HALT_GRANT_ROUTES as readonly string[]).includes(route) ? { status: 400, body: "<h2>Invalid wallet address</h2>" } : { status: 404, body: JSON.stringify({ error: "not found" }) };
    },
    // /health keeps the store's verdict for `healthLag` ms, the way an isolate's cache does.
    health: async () => {
      const lagH = opts.healthLag ?? 0;
      const seenHalt = haltAt !== null && clock >= haltAt + (haltAt === 0 ? 0 : lagH) && !opts.healthNeverHalts;
      const seenClear = clearAt !== null && clock >= clearAt + lagH && !opts.healthNeverClears;
      const halted = seenHalt && !seenClear;
      return { halted, source: halted ? "store" : null, reason: halted ? reason : null };
    },
    setHalt: async (why) => {
      sets += 1;
      if (opts.failSet) throw new Error("store down");
      clock += 40;
      haltAt = clock;
      clearAt = null;
      reason = `2026-12-11T19:00:00.000Z ${why}`;
    },
    clearHalt: async () => {
      clears += 1;
      if (clearFailures > 0) {
        clearFailures -= 1;
        throw new Error("store hiccup");
      }
      clock += 40;
      clearAt = clock;
    },
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  };
  return { deps, counts: () => ({ sets, clears }), isHalted: () => haltAt !== null && clearAt === null };
}

async function main(): Promise<void> {
  console.log("[1] what counts as the halt's answer");
  check("the value routes' JSON 503 counts", isHaltAnswer("/feebump", { status: 503, body: JSON.stringify({ error: HALT_JSON_ERROR }) }));
  check("another 503 does not (a route that is merely not configured)", !isHaltAnswer("/cctp-relay", { status: 503, body: JSON.stringify({ error: "CCTP relay is testnet-only" }) }));
  check("a 404 does not", !isHaltAnswer("/feebump", { status: 404, body: "{}" }));
  check("the grant routes' page counts", isHaltAnswer("/pilot-approve", { status: 503, body: `<p>${HALT_HTML_MARK} right now.</p>` }));
  check("a grant route's JSON 503 does not", !isHaltAnswer("/pilot-approve", { status: 503, body: JSON.stringify({ error: HALT_JSON_ERROR }) }));

  console.log("[2] a clean drill, routes noticing the halt at different times");
  {
    const lag = (route: string) => (route.startsWith("/v2") ? 4_000 : route.startsWith("/near") ? 2_000 : 300);
    const w = fakeWorker({ lag });
    const r = await runHaltDrill(w.deps, { reason: "halt drill test", pollMs: 250, timeoutMs: 30_000 });
    check("the drill passes", r.ok, r.notes.join("; "));
    check("every route was seen halted", r.routes.every((t) => t.haltedAfterMs !== null));
    check("the headline is the slowest route", r.allHaltedAfterMs !== null && r.allHaltedAfterMs >= 4_000 && r.allHaltedAfterMs < 6_000, `${r.allHaltedAfterMs} ms`);
    check("/health reported the drill's halt with its reason", r.healthDuringHalt?.halted === true && (r.healthDuringHalt.reason ?? "").includes("halt drill test"));
    check("every route answers normally again", r.routes.every((t) => t.resumedAfterMs !== null && t.resumedStatus !== 503));
    check("/health is clear after the resume", r.healthAfterResume?.halted === false);
    check("exactly one halt and one resume were written", JSON.stringify(w.counts()) === JSON.stringify({ sets: 1, clears: 1 }));
    check("the sponsor is not left halted", !w.isHalted());
    const md = formatDrill("testnet", "https://example.test", "v1", r);
    check("the evidence names every route", ALL.every((route) => md.includes(`\`${route}\``)));
    check("the evidence has no em-dash", !md.includes("—"));
  }

  console.log("[3] a halt somebody else set is theirs");
  {
    const w = fakeWorker({ preHalted: { halted: true, source: "store", reason: "watchdog auto-halt" } });
    const r = await runHaltDrill(w.deps, { reason: "halt drill test" });
    check("the drill does not start", !r.ok && r.notes.some((n) => n.includes("already halted")));
    check("it wrote nothing: no halt, no resume", JSON.stringify(w.counts()) === JSON.stringify({ sets: 0, clears: 0 }));
  }

  console.log("[4] a route that never halts fails the drill, and the sponsor is still resumed");
  {
    const w = fakeWorker({ neverHalts: "/payout" });
    const r = await runHaltDrill(w.deps, { reason: "halt drill test", timeoutMs: 3_000 });
    check("the drill fails", !r.ok);
    check("it names the timeout", r.notes.some((n) => n.includes("not every route answered the halt")));
    check("the route is the one left unhalted", r.routes.find((t) => t.route === "/payout")?.haltedAfterMs === null);
    check("the resume still ran", w.counts().clears === 1 && !w.isHalted());
  }

  console.log("[5] a store that fails the halt write: the drill throws and still resumes");
  {
    const w = fakeWorker({ failSet: true });
    let threw = false;
    try {
      await runHaltDrill(w.deps, { reason: "halt drill test" });
    } catch {
      threw = true;
    }
    check("the drill throws the store's refusal", threw);
    check("a resume is still written (the key may have been taken before the answer was lost)", w.counts().clears === 1 && !w.isHalted());
  }

  console.log("[6b] /health catches up after the routes, as its 5 s cache makes it (mainnet, 2026-12-20)");
  {
    const w = fakeWorker({ lag: () => 1_000, healthLag: 4_500 });
    const r = await runHaltDrill(w.deps, { reason: "halt drill test", pollMs: 250, timeoutMs: 30_000 });
    check("the drill waits for /health and passes", r.ok, r.notes.join("; "));
    check("  ...the routes halted first", r.allHaltedAfterMs !== null && r.allHaltedAfterMs < 2_000, `${r.allHaltedAfterMs} ms`);
    check("  ...and /health reported it later, within its cache time and a poll", r.healthHaltedAfterMs !== null && r.healthHaltedAfterMs >= 4_500 && r.healthHaltedAfterMs < 6_000, `${r.healthHaltedAfterMs} ms`);
    check("  ...with the drill's reason", (r.healthDuringHalt?.reason ?? "").includes("halt drill test"));
    check("after the resume /health catches up the same way", r.healthAfterResume?.halted === false && r.healthResumedAfterMs !== null && r.healthResumedAfterMs >= 4_500, `${r.healthResumedAfterMs} ms`);
    const md = formatDrill("mainnet", "https://example.test", "v1", r);
    check("the evidence gives both /health times", md.includes("decision to /health reporting the halt: 4.") && md.includes("resume to /health reporting no halt: "));
  }

  console.log("[6c] a /health that never reports the halt fails the drill, and the sponsor is still resumed");
  {
    const w = fakeWorker({ healthNeverHalts: true });
    const r = await runHaltDrill(w.deps, { reason: "halt drill test", healthWaitMs: 15_000 });
    check("the drill fails", !r.ok);
    check("  ...naming how long it waited", r.notes.some((n) => n.includes("did not report the halt within 15 s")), r.notes.join("; "));
    check("  ...after waiting that long, not after one read", r.healthHaltedAfterMs === null);
    check("the resume still ran", w.counts().clears === 1 && !w.isHalted());
  }

  console.log("[6d] a /health that keeps reporting the halt after the resume fails the drill");
  {
    const w = fakeWorker({ healthNeverClears: true });
    const r = await runHaltDrill(w.deps, { reason: "halt drill test", healthWaitMs: 15_000 });
    check("the drill fails, naming it", !r.ok && r.notes.some((n) => n.includes("still reported a halt 15 s after the routes resumed")), r.notes.join("; "));
    check("  ...though every route answers normally again", r.routes.every((t) => t.resumedAfterMs !== null));
  }

  console.log("[6] the route list is worker.ts's");
  {
    const here = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(resolve(here, "worker.ts"), "utf8");
    const setOf = (name: string) => {
      const m = new RegExp(`const ${name} = new Set\\(\\[([\\s\\S]*?)\\]\\)`).exec(src);
      return m ? [...m[1].matchAll(/"(\/[^"]+)"/g)].map((x) => x[1]).sort() : [];
    };
    const value = setOf("VALUE_ROUTES");
    const grant = setOf("GRANT_ROUTES");
    check("worker.ts's VALUE_ROUTES was found", value.length > 0, `${value.length} routes`);
    check("the drill probes exactly VALUE_ROUTES", JSON.stringify([...HALT_VALUE_ROUTES].sort()) === JSON.stringify(value), value.filter((r) => !(HALT_VALUE_ROUTES as readonly string[]).includes(r)).join(" ") || "same");
    check("the drill probes exactly GRANT_ROUTES", JSON.stringify([...HALT_GRANT_ROUTES].sort()) === JSON.stringify(grant));
  }

  console.log(fail === 0 ? `\n HALT DRILL TESTS PASS (${pass}/${pass})` : `\n HALT DRILL TESTS: ${fail} FAILED (${pass} passed)`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
