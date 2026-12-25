/**
 * THE CANARY'S RECORD (SOW 3 D3): what the twice-daily canary did, read from its own log, as the
 * evidence the SOW names: "the mainnet canary has completed on schedule for seven consecutive days",
 * with every run's hashes and durations.
 *
 * Input: the lines `canary.ts` appends to its log, one JSON object per run (lib/canary.ts
 * CanaryResult plus `kind: "canary"`). Nothing in them is secret: a link's id is its public key, and
 * the key that claims it never reaches the log.
 *
 * The heading is a plain count: how many of the timer's runs of the last seven finished days (UTC)
 * passed. Below it stand two measures, each as days in a row:
 *   - ON SCHEDULE: both of the timer's windows hold a run that passed, and no run of the day failed or
 *     was skipped;
 *   - AT LEAST TWO TRANSFERS: `perDay` links were funded and claimed on it, which is how often the SOW
 *     asks for them. A link whose own run failed is one of them when a run of the same day claimed it.
 * Until 2026-12-24 only the first one was here. That evening the twelfth mainnet run was the first to
 * fail, at its claim, and the second was added beside it. The printed record says so.
 *
 * What the log cannot tell is said too: a window without a line (the run did not start, or was killed
 * before it wrote one), a link that no line made, lines that cannot be read, and who started a run. That
 * is read off the clock: a run outside the windows was started by hand, or late after a restart.
 * Pure: no I/O.
 */

export interface CanaryLine {
  kind: "canary";
  outcome: "ok" | "failed" | "skipped";
  network: string;
  at: string;
  direction?: string;
  linkHex?: string;
  depositHash?: string;
  /** There only once the run's own deposit is known to have landed, with its hash or without. */
  depositSeconds?: number;
  claimHash?: string;
  /** There only once the run's own claim has landed, also on a run that failed after that. */
  fundToClaimSeconds?: number;
  ledgerSeconds?: number;
  failure?: string;
  error?: string;
  sponsorVersion?: string | null;
  /** What this run did first about the link an earlier one had left in the escrow. */
  recovered?: { linkHex?: string; result?: string; claimHash?: string };
}

export interface CanaryDay {
  day: string;
  /** A day that is not over is listed, and takes no part in the counts. */
  over: boolean;
  /** The timer's windows of this day that had closed when the log was read, each with the runs that started in it. */
  windows: Array<{ opens: number; runs: CanaryLine[] }>;
  /** How many of them passed: at least one run, and every run in it. */
  passed: number;
  /** Runs that started outside the windows. */
  others: number;
  /** Runs that failed or were skipped. */
  missed: number;
  /** Links funded on this day and claimed on it, and how many of them needed no run outside the windows. */
  links: number;
  linksInWindows: number;
  onSchedule: boolean;
  enough: boolean;
}

export interface Streak {
  from: string;
  to: string;
  days: number;
}

export interface CanaryReport {
  network: string;
  perDay: number;
  wanted: number;
  runs: CanaryLine[];
  days: CanaryDay[];
  /** The last `wanted` finished days, fewer while the log is shorter, and the timer's runs on them. */
  period: (Streak & { windows: number; passed: number }) | null;
  /** The longest row of days on schedule, and of days with enough links; the latest one when two are as long. */
  onSchedule: Streak | null;
  enough: Streak | null;
  /** The period has `wanted` days and every one of them is on schedule. */
  held: boolean;
  seconds: { median: number | null; max: number | null };
  /** Lines that are not a run of this network: unreadable ones, other kinds, other networks, no time. */
  leftOut: number;
}

const HASH = /^[0-9a-f]{64}$/i;
const MINUTE = 60_000;
const dayOf = (iso: string) => iso.slice(0, 10);
const timeOf = (r: CanaryLine) => Date.parse(r.at);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 1_440 * MINUTE).toISOString().slice(0, 10);

/** When the timers' windows open, in minutes of the UTC day (ops/monitor/second-watcher/*.timer). */
const TIMER_OPENS: Record<string, number[]> = { mainnet: [5 * 60 + 40, 17 * 60 + 40], testnet: [3 * 60 + 20, 15 * 60 + 20] };
/** Two hours of random delay, and the minute systemd may add to it. */
const WINDOW_MS = 122 * MINUTE;

const windowsOf = (network: string, day: string): number[] => (TIMER_OPENS[network] ?? []).map((m) => Date.parse(`${day}T00:00:00Z`) + m * MINUTE);
const startedIn = (run: CanaryLine, opens: number) => timeOf(run) >= opens && timeOf(run) < opens + WINDOW_MS;

/** Whether a run started inside one of its network's two windows. */
export const inWindow = (run: CanaryLine): boolean => windowsOf(run.network, dayOf(run.at)).some((opens) => startedIn(run, opens));

/** The later run that says what became of a run's link, if one does. */
const laterLook = (run: CanaryLine, runs: CanaryLine[]): CanaryLine | undefined =>
  run.linkHex ? runs.find((r) => timeOf(r) > timeOf(run) && r.recovered?.linkHex === run.linkHex) : undefined;

/** The run that claimed a run's link, as far as this log shows: itself, a later one, or nobody. */
export function claimOf(run: CanaryLine, runs: CanaryLine[]): { by: CanaryLine; hash?: string } | null {
  if (run.outcome === "ok" || typeof run.fundToClaimSeconds === "number") return { by: run, hash: run.claimHash };
  const later = laterLook(run, runs);
  return later?.recovered?.result === "claimed" ? { by: later, hash: later.recovered.claimHash } : null;
}

function dayOn(day: string, runs: CanaryLine[], network: string, perDay: number, readAt: number): CanaryDay {
  const own = runs.filter((r) => dayOf(r.at) === day);
  // A window is asked for once it has closed, and not when it closed before the log began.
  const windows = windowsOf(network, day)
    .filter((opens) => opens + WINDOW_MS <= readAt && opens + WINDOW_MS > timeOf(runs[0]!))
    .map((opens) => ({ opens, runs: own.filter((r) => startedIn(r, opens)) }));
  const passed = windows.filter((w) => w.runs.length > 0 && w.runs.every((r) => r.outcome === "ok")).length;
  const missed = own.filter((r) => r.outcome !== "ok").length;
  const claimed = own.map((r) => [r, claimOf(r, runs)?.by] as const).filter(([, by]) => by && dayOf(by.at) === day);
  return {
    day,
    over: Date.parse(`${addDays(day, 1)}T00:00:00Z`) <= readAt,
    windows,
    passed,
    others: own.filter((r) => !inWindow(r)).length,
    missed,
    links: claimed.length,
    linksInWindows: claimed.filter(([made, by]) => inWindow(made) && inWindow(by!)).length,
    onSchedule: passed === windowsOf(network, day).length && passed > 0 && missed === 0,
    enough: claimed.length >= perDay,
  };
}

const oneMore = (s: Streak | null, day: string): Streak => ({ from: s?.from ?? day, to: day, days: (s?.days ?? 0) + 1 });

/** The longest row of finished days of one kind, the latest one when two are as long. */
function longest(days: CanaryDay[], kind: "onSchedule" | "enough"): Streak | null {
  let best: Streak | null = null;
  let cur: Streak | null = null;
  for (const d of days) {
    cur = d.over && d[kind] ? oneMore(cur, d.day) : null;
    if (cur && (!best || cur.days >= best.days)) best = cur;
  }
  return best;
}

/**
 * Pure: one canary log, read for one network at one moment. `to` is the last day to judge, for a record
 * that is written again later; without it that is the last day that was over at `readAt`.
 */
export function canaryReport(lines: unknown[], network: string, readAt: Date, opts: { perDay?: number; days?: number; to?: string } = {}): CanaryReport {
  const perDay = opts.perDay ?? 2;
  const wanted = opts.days ?? 7;
  const isRun = (raw: unknown): raw is CanaryLine => {
    const l = raw as Partial<CanaryLine> | null;
    return !!l && l.kind === "canary" && l.network === network && typeof l.at === "string" && !Number.isNaN(Date.parse(l.at)) && ["ok", "failed", "skipped"].includes(l.outcome ?? "");
  };
  const runs = lines.filter(isRun).sort((a, b) => timeOf(a) - timeOf(b));

  const today = readAt.toISOString().slice(0, 10);
  const yesterday = addDays(today, -1);
  const last = opts.to && opts.to < yesterday ? opts.to : !opts.to && runs.some((r) => dayOf(r.at) === today) ? today : yesterday;
  const days: CanaryDay[] = [];
  if (runs[0]) for (let day = dayOf(runs[0].at); day <= last; day = addDays(day, 1)) days.push(dayOn(day, runs, network, perDay, readAt.getTime()));

  const judged = days.filter((d) => d.over).slice(-wanted);
  const period = judged.length
    ? { from: judged[0]!.day, to: judged[judged.length - 1]!.day, days: judged.length, windows: judged.reduce((n, d) => n + d.windows.length, 0), passed: judged.reduce((n, d) => n + d.passed, 0) }
    : null;

  const secs = runs.filter((r) => r.outcome === "ok" && typeof r.fundToClaimSeconds === "number").map((r) => r.fundToClaimSeconds!).sort((a, b) => a - b);
  const median = secs.length === 0 ? null : secs.length % 2 ? secs[(secs.length - 1) / 2]! : (secs[secs.length / 2 - 1]! + secs[secs.length / 2]!) / 2;
  return {
    network, perDay, wanted, runs, days, period,
    onSchedule: longest(days, "onSchedule"),
    enough: longest(days, "enough"),
    held: judged.length === wanted && judged.every((d) => d.onSchedule),
    seconds: { median, max: secs[secs.length - 1] ?? null },
    leftOut: lines.length - runs.length,
  };
}

const hashCell = (h: string | undefined) => (h && HASH.test(h) ? `\`${h.toLowerCase()}\`` : "n/a");
const hashNote = (h: string | undefined) => (h && HASH.test(h) ? ` (\`${h.toLowerCase()}\`)` : " (its hash is not in the log)");
const num = (n: number | undefined) => (typeof n === "number" ? `${n} s` : "n/a");
const minuteOf = (iso: string) => iso.slice(0, 16).replace("T", " ");
const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const spanOf = (s: Streak | null) => (s ? `${s.days} (${s.from} to ${s.to})` : "none");
const gapOf = (ms: number) => `${Math.floor(ms / (60 * MINUTE))} h ${Math.floor(ms / MINUTE) % 60} min`;

/** What a run that did not pass did, and what became of its link, from its own line and the later ones. */
function storyOf(run: CanaryLine, runs: CanaryLine[]): string {
  if (run.outcome === "skipped") return "was skipped, because the sponsor was halted. It funded no link.";
  const failed = `failed (${run.failure ?? "no reason given"})`;
  if (!run.linkHex) return `${failed}${/pending link [0-9a-f]{64}/i.test(run.error ?? "") ? ", still busy with the link an earlier run had left" : ""}. It made no link of its own.`;
  const funded = `${failed}. It had funded its link${hashNote(run.depositHash)}`;
  const claim = claimOf(run, runs);
  if (claim?.by === run) return `${funded} and claimed it${hashNote(claim.hash)}; what failed came after that.`;
  if (claim) return `${funded}. That link was claimed ${gapOf(timeOf(claim.by) - timeOf(run))} later${hashNote(claim.hash)} by the run of ${minuteOf(claim.by.at)} UTC${inWindow(claim.by) ? "" : ", which started outside the windows"}.`;
  const later = laterLook(run, runs);
  if (later?.recovered?.result === "never-landed") return `${failed}. Its deposit never landed, as the run of ${minuteOf(later.at)} UTC found.`;
  if (later) return `${funded}. The run of ${minuteOf(later.at)} UTC found that link gone from the escrow; this log does not show the transaction that took it.`;
  if (typeof run.depositSeconds === "number") return `${funded}. This log does not show that link claimed.`;
  if (run.failure === "deposit_refused" || run.failure === "deposit_not_landed") return `${failed}. It funded no link.`;
  return `${failed}. Whether it funded its link is not known.`;
}

/** The evidence block (markdown, ASCII, no secret). */
export function formatCanaryReport(r: CanaryReport, readAt: string): string {
  const out: string[] = [];
  const para = (text: string) => out.push(text, "");
  const count = (outcome: CanaryLine["outcome"]) => r.runs.filter((x) => x.outcome === outcome).length;
  const p = r.period;

  para(p ? `## ${r.network}, ${p.from} to ${p.to}: ${p.passed} of ${p.windows} scheduled runs passed${p.days < r.wanted ? ` (${p.days} of ${r.wanted} days)` : ""}` : `## ${r.network}: no finished day yet`);
  para(`Read ${readAt} from the canary's own log: ${r.runs.length} runs, ${count("ok")} passed, ${count("failed")} failed, ${count("skipped")} skipped (a skipped run is one a halted sponsor turned away).${r.leftOut ? ` ${r.leftOut} more ${r.leftOut === 1 ? "line is" : "lines are"} not a readable run of ${r.network} and left out.` : ""}`);
  para(`The timer starts one run in each of two windows a day, ${(TIMER_OPENS[r.network] ?? []).map((m) => `${clock(m)} to ${clock(m + 120)}`).join(" and ")} UTC. The log does not say who started a run, so one inside a window is taken for the timer's; one outside them was started by hand, or late after a restart. A window passes when every run in it passed.`);
  out.push(`- Days on schedule in a row (both windows passed, and no run of the day failed or was skipped): ${spanOf(r.onSchedule)}.`);
  out.push(`- Days in a row with at least ${r.perDay} links funded and claimed on the day, by whichever run: ${spanOf(r.enough)}.`);
  para(`- Funding to claim, over the runs that passed: median ${r.seconds.median ?? "n/a"} s, longest ${r.seconds.max ?? "n/a"} s.`);
  para("Until the evening of 2026-12-24 this record knew the first measure alone. The second was added after that evening's run on mainnet had failed.");

  out.push("| Day (UTC) | Scheduled runs passed | Runs at other times | Failed or skipped | Links funded and claimed that day | On schedule |");
  out.push("|---|---|---|---|---|---|");
  for (const d of r.days) out.push(`| ${d.day}${d.over ? "" : " (not over)"} | ${d.passed} of ${d.windows.length} | ${d.others} | ${d.missed} | ${d.links} | ${!d.over ? "not yet" : d.onSchedule ? "yes" : "no"} |`);
  out.push("");

  for (const run of r.runs.filter((x) => x.outcome !== "ok")) para(`The run of ${minuteOf(run.at)} UTC ${storyOf(run, r.runs)}`);
  for (const d of r.days) {
    if (d.over && d.enough && d.linksInWindows < r.perDay) para(`${d.day} has ${d.links} links funded and claimed; without its ${d.others === 1 ? "run" : "runs"} outside the windows it would have ${d.linksInWindows}.`);
    for (const w of d.windows) {
      const opens = minuteOf(new Date(w.opens).toISOString());
      if (w.runs.length === 0) para(`The window that opened at ${opens} UTC has no line in the log: its run did not start, or it was stopped before it wrote one.`);
      if (w.runs.length > 1) para(`The window that opened at ${opens} UTC holds ${w.runs.length} runs; the log cannot tell which one the timer started.`);
    }
  }
  for (const run of r.runs) {
    const hex = run.recovered?.linkHex;
    if (hex && HASH.test(hex) && !r.runs.some((x) => x.linkHex === hex)) para(`The run of ${minuteOf(run.at)} UTC first dealt with a link that no line of this log made (\`${hex}\`): a run was stopped before it wrote its line.`);
  }

  if (r.runs.length) {
    para("Every run in the log:");
    out.push("| Started (UTC) | In a window | Way | Result | Deposit | Claim | Funding to claim | Ledger to ledger | Sponsor version |");
    out.push("|---|---|---|---|---|---|---|---|---|");
    for (const x of r.runs) {
      const claim = claimOf(x, r.runs);
      out.push(`| ${x.at.slice(0, 19).replace("T", " ")} | ${inWindow(x) ? "yes" : "no"} | ${x.direction ?? "n/a"} | ${x.outcome}${x.failure ? ` (${x.failure})` : ""} | ${hashCell(x.depositHash)} | ${hashCell(claim?.hash)}${claim && claim.by !== x ? " (another run)" : ""} | ${num(x.fundToClaimSeconds)} | ${num(x.ledgerSeconds)} | ${x.sponsorVersion ?? "n/a"} |`);
    }
    out.push("");
  }
  return out.join("\n").replace(/[^\x20-\x7e\n]/g, "?");
}
