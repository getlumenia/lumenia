/**
 * The halt drill (SOW 3 D1): "halt the sponsor, time it from the decision to a 503 on every value
 * route, and resume." One run, against a live Worker:
 *
 *   1. refuse to start if the sponsor is already halted (a halt somebody else set is theirs to end);
 *   2. the decision: write the per-network halt key (lib/kill-switch.ts setHalt, never the legacy
 *      global key, so a testnet drill can never stop mainnet);
 *   3. probe every value route and grant route until each answers the halt's own 503, recording
 *      how long after the decision each one did;
 *   4. read /health until it reports the halt, from the store, with the drill's reason. /health keeps
 *      the store's answer for up to 5 s per isolate (lib/kill-switch.ts), so it may report the halt
 *      a few seconds after the routes do: a single read right after them failed the mainnet drill of
 *      2026-12-20 while every route had halted in 3.1 s;
 *   5. resume (clearHalt) and probe again until no route answers the halt, timing that too, then
 *      read /health until it reports no halt.
 *
 * The probes are GETs. The Worker checks the halt before it looks at the method or the body
 * (worker.ts: "Method-agnostic on purpose"), so a GET proves the halt exactly as a POST would, and
 * while the sponsor is NOT halted a GET reaches no handler that moves anything: the value routes
 * answer only POST. The resume step runs in a `finally`: a drill that fails halfway never leaves
 * the sponsor halted behind it.
 *
 * Pure apart from the injected dependencies, so test-halt-drill.ts drives it with a fake Worker.
 */

/** Every route the halt must stop, as worker.ts lists them (VALUE_ROUTES + GRANT_ROUTES). */
export const HALT_VALUE_ROUTES = [
  "/create-account",
  "/feebump",
  "/send-link",
  "/payout",
  "/sweep",
  "/v2-claim",
  "/v2-deposit",
  "/v2-reclaim",
  "/v2-return",
  "/faucet",
  "/demo-link",
  "/cctp-relay",
  "/cctp-burn",
  "/near/relay",
  "/near/practice-link",
] as const;
export const HALT_GRANT_ROUTES = ["/pilot-approve", "/pilot-reject"] as const;

/** The JSON error a halted value route answers, and the page a halted grant route answers. */
export const HALT_JSON_ERROR = "sponsor temporarily halted";
export const HALT_HTML_MARK = "Approvals are paused";

export interface ProbeAnswer {
  status: number;
  body: string;
}

export interface HealthHalt {
  halted: boolean;
  source: string | null;
  reason: string | null;
}

export interface DrillDeps {
  probe(route: string): Promise<ProbeAnswer>;
  health(): Promise<HealthHalt | null>;
  setHalt(reason: string): Promise<void>;
  clearHalt(): Promise<void>;
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface DrillOptions {
  routes?: readonly string[];
  reason: string;
  /** How long each phase may take before the drill calls it failed. */
  timeoutMs?: number;
  pollMs?: number;
  /** How long /health may take to report the halt, and its end, after the routes did. */
  healthWaitMs?: number;
}

/** /health keeps the store's halt verdict for up to 5 s per isolate (lib/kill-switch.ts): three times that. */
export const HEALTH_WAIT_MS = 15_000;

export interface RouteTiming {
  route: string;
  /** Milliseconds from the decision to this route's first halt answer; null if it never answered one. */
  haltedAfterMs: number | null;
  /** Milliseconds from the resume to this route's first non-halt answer; null if it never did. */
  resumedAfterMs: number | null;
  /** The status the route answered once resumed (404/405/400 are expected: the probe is a GET). */
  resumedStatus: number | null;
}

export interface DrillResult {
  ok: boolean;
  startedAt: string;
  /** Decision to the halt key written (the store round trip). */
  writeMs: number | null;
  /** Decision to EVERY route answering the halt: the number the SOW asks for. */
  allHaltedAfterMs: number | null;
  healthDuringHalt: HealthHalt | null;
  /** Decision to /health reporting the halt; null if it never did within the wait. */
  healthHaltedAfterMs: number | null;
  /** Resume decision to every route answering normally again. */
  allResumedAfterMs: number | null;
  healthAfterResume: HealthHalt | null;
  /** Resume decision to /health reporting no halt; null if it never did within the wait. */
  healthResumedAfterMs: number | null;
  routes: RouteTiming[];
  notes: string[];
}

export function isHaltAnswer(route: string, answer: ProbeAnswer): boolean {
  if (answer.status !== 503) return false;
  if ((HALT_GRANT_ROUTES as readonly string[]).includes(route)) return answer.body.includes(HALT_HTML_MARK);
  try {
    return (JSON.parse(answer.body) as { error?: unknown }).error === HALT_JSON_ERROR;
  } catch {
    return false;
  }
}

const ALL_ROUTES: readonly string[] = [...HALT_VALUE_ROUTES, ...HALT_GRANT_ROUTES];

/** Probe until every route in `pending` answers as `wanted` says, or the deadline passes. */
async function until(
  deps: DrillDeps,
  routes: readonly string[],
  since: number,
  deadline: number,
  pollMs: number,
  wanted: (route: string, a: ProbeAnswer) => boolean,
  record: (route: string, afterMs: number, a: ProbeAnswer) => void,
): Promise<boolean> {
  const pending = new Set(routes);
  while (pending.size > 0) {
    // One round asks every pending route at once, so a route's time is not inflated by the others.
    await Promise.all(
      [...pending].map(async (route) => {
        let a: ProbeAnswer;
        try {
          a = await deps.probe(route);
        } catch {
          return; // a lost probe proves nothing either way: ask again next round
        }
        if (wanted(route, a)) {
          record(route, deps.now() - since, a);
          pending.delete(route);
        }
      }),
    );
    if (pending.size === 0) break;
    if (deps.now() >= deadline) return false;
    await deps.sleep(pollMs);
  }
  return true;
}

/** Read /health until it says what `wanted` asks, or the deadline passes. The last answer is kept either way. */
async function healthUntil(
  deps: DrillDeps,
  since: number,
  deadline: number,
  pollMs: number,
  wanted: (h: HealthHalt) => boolean,
): Promise<{ health: HealthHalt | null; afterMs: number | null }> {
  let last: HealthHalt | null = null;
  for (;;) {
    const h = await deps.health().catch(() => null);
    if (h) last = h;
    if (h && wanted(h)) return { health: h, afterMs: deps.now() - since };
    if (deps.now() >= deadline) return { health: last, afterMs: null };
    await deps.sleep(pollMs);
  }
}

export async function runHaltDrill(deps: DrillDeps, options: DrillOptions): Promise<DrillResult> {
  const routes = options.routes ?? ALL_ROUTES;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const pollMs = options.pollMs ?? 250;
  const healthWaitMs = options.healthWaitMs ?? HEALTH_WAIT_MS;
  const healthPollMs = Math.max(pollMs, 500);
  const timings = new Map<string, RouteTiming>(routes.map((r) => [r, { route: r, haltedAfterMs: null, resumedAfterMs: null, resumedStatus: null }]));
  const result: DrillResult = {
    ok: false,
    startedAt: new Date(deps.now()).toISOString(),
    writeMs: null,
    allHaltedAfterMs: null,
    healthDuringHalt: null,
    healthHaltedAfterMs: null,
    allResumedAfterMs: null,
    healthAfterResume: null,
    healthResumedAfterMs: null,
    routes: [...timings.values()],
    notes: [],
  };

  // 1. Never take over a halt somebody else set: it is theirs to end.
  const before = await deps.health();
  if (!before) {
    result.notes.push("/health did not answer: the drill did not start");
    return result;
  }
  if (before.halted) {
    result.notes.push(`the sponsor is already halted (${before.source ?? "?"}: ${before.reason ?? "no reason"}): the drill did not start and changed nothing`);
    return result;
  }
  for (const route of routes) {
    const a = await deps.probe(route).catch(() => null);
    if (a && isHaltAnswer(route, a)) {
      result.notes.push(`${route} already answers the halt while /health says it is not halted: the drill did not start`);
      return result;
    }
  }

  let haltWritten = false;
  try {
    // 2. The decision.
    const decision = deps.now();
    // Counted as written BEFORE the write returns: a store that took the key and then lost its
    // answer would otherwise leave the sponsor halted behind a drill that threw.
    haltWritten = true;
    await deps.setHalt(options.reason);
    result.writeMs = deps.now() - decision;

    // 3. Every route answers the halt.
    const halted = await until(deps, routes, decision, decision + timeoutMs, pollMs, isHaltAnswer, (route, ms) => {
      timings.get(route)!.haltedAfterMs = ms;
    });
    if (halted) result.allHaltedAfterMs = Math.max(...routes.map((r) => timings.get(r)!.haltedAfterMs ?? 0));
    else result.notes.push(`not every route answered the halt within ${timeoutMs / 1000} s`);

    // 4. /health says so, with the drill's reason, once its own cache has caught up.
    const seen = await healthUntil(deps, decision, deps.now() + healthWaitMs, healthPollMs, (h) => h.halted);
    result.healthDuringHalt = seen.health;
    result.healthHaltedAfterMs = seen.afterMs;
    if (!result.healthDuringHalt?.halted) result.notes.push(`/health did not report the halt within ${healthWaitMs / 1000} s of the routes`);
    else if (!(result.healthDuringHalt.reason ?? "").includes(options.reason)) result.notes.push("/health reported a halt without the drill's reason");
  } finally {
    // 5. Resume, whatever happened above.
    if (haltWritten) {
      const resume = deps.now();
      await deps.clearHalt();
      const resumed = await until(
        deps,
        routes,
        resume,
        resume + timeoutMs,
        pollMs,
        (route, a) => !isHaltAnswer(route, a),
        (route, ms, a) => {
          const t = timings.get(route)!;
          t.resumedAfterMs = ms;
          t.resumedStatus = a.status;
        },
      );
      if (resumed) result.allResumedAfterMs = Math.max(...routes.map((r) => timings.get(r)!.resumedAfterMs ?? 0));
      else result.notes.push(`not every route stopped answering the halt within ${timeoutMs / 1000} s of the resume`);
      const back = await healthUntil(deps, resume, deps.now() + healthWaitMs, healthPollMs, (h) => !h.halted);
      result.healthAfterResume = back.health;
      result.healthResumedAfterMs = back.afterMs;
      if (result.healthAfterResume?.halted) result.notes.push(`/health still reported a halt ${healthWaitMs / 1000} s after the routes resumed`);
    }
  }

  result.routes = [...timings.values()];
  result.ok =
    result.allHaltedAfterMs !== null &&
    result.allResumedAfterMs !== null &&
    result.healthDuringHalt?.halted === true &&
    result.healthAfterResume?.halted === false &&
    result.notes.length === 0;
  return result;
}

const sec = (ms: number | null) => (ms === null ? "never" : `${(ms / 1000).toFixed(2)} s`);

/** The evidence row set, as markdown. */
export function formatDrill(network: string, sponsorUrl: string, version: string | null, r: DrillResult): string {
  const lines = [
    `## Halt drill, ${network}, ${r.startedAt.slice(0, 16).replace("T", " ")} UTC`,
    "",
    `Sponsor ${sponsorUrl}${version ? ` (version ${version})` : ""}. Result: **${r.ok ? "PASS" : "FAIL"}**.`,
    "",
    `- decision to the halt key written: ${sec(r.writeMs)}`,
    `- decision to a halt answer on every value and grant route: **${sec(r.allHaltedAfterMs)}**`,
    `- decision to /health reporting the halt: ${sec(r.healthHaltedAfterMs)} (/health keeps the store's answer for up to 5 s per isolate)`,
    `- /health during the halt: ${r.healthDuringHalt ? `halted=${r.healthDuringHalt.halted}, source=${r.healthDuringHalt.source}, reason="${r.healthDuringHalt.reason ?? ""}"` : "no answer"}`,
    `- resume to every route answering normally again: **${sec(r.allResumedAfterMs)}**`,
    `- resume to /health reporting no halt: ${sec(r.healthResumedAfterMs)}`,
    `- /health after the resume: ${r.healthAfterResume ? `halted=${r.healthAfterResume.halted}` : "no answer"}`,
    "",
    "| Route | Halt answer after | Normal answer after resume | Status after resume |",
    "|---|---|---|---|",
    ...r.routes.map((t) => `| \`${t.route}\` | ${sec(t.haltedAfterMs)} | ${sec(t.resumedAfterMs)} | ${t.resumedStatus ?? "-"} |`),
  ];
  if (r.notes.length > 0) lines.push("", ...r.notes.map((n) => `- NOTE: ${n}`));
  return `${lines.join("\n")}\n`;
}
