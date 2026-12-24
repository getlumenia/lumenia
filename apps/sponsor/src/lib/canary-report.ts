/**
 * THE CANARY'S RECORD (SOW 3 D3): what the twice-daily canary did, read from its own log, as the
 * evidence the SOW names: "the mainnet canary has completed on schedule for seven consecutive days",
 * with every run's hashes and durations.
 *
 * Input: the lines `canary.ts` appends to its log, one JSON object per run (lib/canary.ts
 * CanaryResult plus `kind: "canary"`). Nothing in them is secret: a link's id is its public key, and
 * the key that claims it never reaches the log.
 *
 * TWO MEASURES of a day (UTC), and the record prints both, so that a failed run always shows:
 *   - it COUNTS when at least `perDay` links were funded and claimed on it, which is how often the SOW
 *     asks for the transfer ("at least twice a day"). A link whose own run failed after the deposit is
 *     one of them when another run of the same day claimed it;
 *   - it is CLEAN when it counts and none of its runs failed or was skipped.
 * Until 2026-12-24 only clean days counted here. That evening the twelfth mainnet run was the first to
 * fail, at its claim, and the other measure was added with this one left in place. The heading says "on
 * schedule" for clean days alone; otherwise it says how many runs did not pass.
 *
 * The timers start at fixed minutes with up to two hours of random delay, so both runs of a day fall
 * inside it. A run that started at any other time was started by hand, and is marked so. Pure: no I/O.
 */

export interface CanaryLine {
  kind: "canary";
  outcome: "ok" | "failed" | "skipped";
  network: string;
  at: string;
  direction?: string;
  linkHex?: string;
  depositHash?: string;
  claimHash?: string;
  fundToClaimSeconds?: number;
  ledgerSeconds?: number;
  failure?: string;
  sponsorVersion?: string | null;
  /** What this run did first about the link an earlier one had left in the escrow. */
  recovered?: { linkHex?: string; result?: string; claimHash?: string };
}

export interface CanaryDay {
  day: string;
  ok: number;
  failed: number;
  skipped: number;
  /** Links funded on this day and claimed on it, by the run that made them or by another one. */
  finished: number;
  counts: boolean;
  clean: boolean;
}

export interface Streak {
  from: string;
  to: string;
  days: number;
}

export interface CanaryReport {
  network: string;
  perDay: number;
  runs: CanaryLine[];
  days: CanaryDay[];
  /** The longest run of consecutive days that count, the latest one when two are as long. */
  streak: Streak | null;
  /** The same for clean days. */
  cleanStreak: Streak | null;
  /** The last `wanted` days of the streak, and their runs: the SOW's evidence once it holds that many. */
  window: (Streak & { runs: CanaryLine[]; clean: boolean }) | null;
  wanted: number;
  seconds: { median: number | null; max: number | null };
  /** Lines that are not a run of this network: other kinds, other networks, no time. */
  ignored: number;
}

const HASH = /^[0-9a-f]{64}$/i;
const dayOf = (iso: string) => iso.slice(0, 10);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The later run that claimed the link a failed run had left in the escrow, or null. */
export function finishedBy(failed: CanaryLine, runs: CanaryLine[]): CanaryLine | null {
  if (failed.outcome !== "failed" || !failed.linkHex) return null;
  return runs.find((r) => Date.parse(r.at) > Date.parse(failed.at) && r.recovered?.linkHex === failed.linkHex && r.recovered?.result === "claimed") ?? null;
}

/** When the timers start a run, in minutes of the UTC day, up to two hours later (ops/monitor/second-watcher/*.timer). */
const TIMER_STARTS: Record<string, number[]> = { mainnet: [5 * 60 + 40, 17 * 60 + 40], testnet: [3 * 60 + 20, 15 * 60 + 20] };
const TIMER_SPREAD = 121;

/** Whether a run started inside one of its network's two timer windows. */
export function byTimer(run: CanaryLine): boolean {
  const t = new Date(run.at);
  const minute = t.getUTCHours() * 60 + t.getUTCMinutes();
  return (TIMER_STARTS[run.network] ?? []).some((start) => minute >= start && minute <= start + TIMER_SPREAD);
}

/** The longest run of consecutive days of one kind, the latest one when two are as long. A missing day breaks it. */
function longest(days: CanaryDay[], kind: "counts" | "clean"): Streak | null {
  let best: Streak | null = null;
  let cur: Streak | null = null;
  for (const d of days) {
    if (!d[kind]) {
      cur = null;
      continue;
    }
    cur = cur && addDays(cur.to, 1) === d.day ? { from: cur.from, to: d.day, days: cur.days + 1 } : { from: d.day, to: d.day, days: 1 };
    if (!best || cur.days >= best.days) best = { ...cur };
  }
  return best;
}

/** Pure: one canary log, read for one network. */
export function canaryReport(lines: unknown[], network: string, opts: { perDay?: number; days?: number } = {}): CanaryReport {
  const perDay = opts.perDay ?? 2;
  const wanted = opts.days ?? 7;
  const runs: CanaryLine[] = [];
  let ignored = 0;
  for (const raw of lines) {
    const l = raw as Partial<CanaryLine> | null;
    const ok = !!l && l.kind === "canary" && l.network === network && typeof l.at === "string" && !Number.isNaN(Date.parse(l.at)) &&
      (l.outcome === "ok" || l.outcome === "failed" || l.outcome === "skipped");
    if (ok) runs.push(l as CanaryLine);
    else ignored += 1;
  }
  runs.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  const byDay = new Map<string, CanaryDay>();
  for (const r of runs) {
    const day = dayOf(r.at);
    const d = byDay.get(day) ?? { day, ok: 0, failed: 0, skipped: 0, finished: 0, counts: false, clean: false };
    d[r.outcome] += 1;
    const other = finishedBy(r, runs);
    if (r.outcome === "ok" || (other && dayOf(other.at) === day)) d.finished += 1;
    byDay.set(day, d);
  }
  const days = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
  for (const d of days) {
    d.counts = d.finished >= perDay;
    d.clean = d.counts && d.failed === 0 && d.skipped === 0;
  }

  const streak = longest(days, "counts");
  const cleanStreak = longest(days, "clean");
  // Seven clean days are the better evidence, so they are the window when there are as many as asked.
  const clean = (cleanStreak?.days ?? 0) >= wanted;
  const shown = clean ? cleanStreak : streak;
  let window: CanaryReport["window"] = null;
  if (shown) {
    const n = Math.min(wanted, shown.days);
    const from = addDays(shown.to, 1 - n);
    window = { from, to: shown.to, days: n, clean, runs: runs.filter((r) => dayOf(r.at) >= from && dayOf(r.at) <= shown.to) };
  }

  const secs = runs.filter((r) => r.outcome === "ok" && typeof r.fundToClaimSeconds === "number").map((r) => r.fundToClaimSeconds as number).sort((a, b) => a - b);
  const median = secs.length === 0 ? null : secs.length % 2 ? secs[(secs.length - 1) / 2]! : (secs[secs.length / 2 - 1]! + secs[secs.length / 2]!) / 2;
  return { network, perDay, runs, days, streak, cleanStreak, window, wanted, seconds: { median, max: secs.length ? secs[secs.length - 1]! : null }, ignored };
}

const hashCell = (h: string | undefined) => (h && HASH.test(h) ? `\`${h.toLowerCase()}\`` : "n/a");
const num = (n: number | undefined) => (typeof n === "number" ? `${n} s` : "n/a");
const minuteOf = (iso: string) => iso.slice(0, 16).replace("T", " ");
const spanOf = (s: Streak | null) => (s ? `${s.days} (${s.from} to ${s.to})` : "none");
const runsOf = (runs: CanaryLine[], outcome: CanaryLine["outcome"]) => runs.filter((r) => r.outcome === outcome).length;

/** The evidence block (markdown, ASCII, no secret). */
export function formatCanaryReport(r: CanaryReport, readAt: string): string {
  const out: string[] = [];
  const w = r.window && r.window.days >= r.wanted ? r.window : null;
  const missed = w ? w.runs.length - runsOf(w.runs, "ok") : 0;
  out.push(`## ${r.network}: ${!w ? `not yet ${r.wanted} consecutive days` : w.clean ? `${r.wanted} consecutive days on schedule, ${w.from} to ${w.to}` : `${r.wanted} consecutive days of at least ${r.perDay} finished transfers, ${w.from} to ${w.to}, with ${missed} of ${w.runs.length} runs not passed`}`);
  out.push("");
  out.push(`Read ${readAt} from the canary's own log: ${r.runs.length} runs, ${runsOf(r.runs, "ok")} passed, ${runsOf(r.runs, "failed")} failed, ${runsOf(r.runs, "skipped")} skipped (a skipped run is one a halted sponsor turned away).`);
  out.push("");
  out.push(`A day counts when at least ${r.perDay} one-cent links were funded and claimed on it. A link whose own run failed after its deposit is one of them when another run of the same day claimed it; its run stays in the tables as failed. A clean day is one that counts and on which no run failed or was skipped.`);
  out.push("");
  out.push(`Longest run of days that count: ${spanOf(r.streak)}. Longest run of clean days: ${spanOf(r.cleanStreak)}. Funding to claim, over the runs that passed: median ${r.seconds.median ?? "n/a"} s, longest ${r.seconds.max ?? "n/a"} s.`);
  out.push("");
  out.push("| Day (UTC) | Passed | Failed | Skipped | Funded and claimed | Counts | Clean |");
  out.push("|---|---|---|---|---|---|---|");
  for (const d of r.days) out.push(`| ${d.day} | ${d.ok} | ${d.failed} | ${d.skipped} | ${d.finished} | ${d.counts ? "yes" : "no"} | ${d.clean ? "yes" : "no"} |`);
  for (const f of r.runs.filter((x) => x.outcome !== "ok")) {
    const other = finishedBy(f, r.runs);
    const link = !f.depositHash ? "It funded no link." : other ? `Its link was claimed by the run that started at ${minuteOf(other.at)} UTC (${hashCell(other.recovered?.claimHash)}).` : "This log does not show its link claimed.";
    out.push("");
    out.push(`The run of ${minuteOf(f.at)} UTC ${f.outcome === "failed" ? `failed (${f.failure ?? "no reason given"})` : "was skipped"}. ${link}`);
  }
  if (r.window) {
    out.push("");
    out.push(`The runs of ${r.window.from} to ${r.window.to}. The timer starts one in each of its two windows a day; "by hand" is a run that started outside them.`);
    out.push("");
    out.push("| Started (UTC) | By | Way | Result | Deposit | Claim | Funding to claim | Ledger to ledger | Sponsor version |");
    out.push("|---|---|---|---|---|---|---|---|---|");
    for (const x of r.window.runs) {
      const other = finishedBy(x, r.runs);
      out.push(`| ${x.at.slice(0, 19).replace("T", " ")} | ${byTimer(x) ? "timer" : "hand"} | ${x.direction ?? "n/a"} | ${x.outcome}${x.failure ? ` (${x.failure})` : ""} | ${hashCell(x.depositHash)} | ${other ? `${hashCell(other.recovered?.claimHash)} (another run)` : hashCell(x.claimHash)} | ${num(x.fundToClaimSeconds)} | ${num(x.ledgerSeconds)} | ${x.sponsorVersion ?? "n/a"} |`);
    }
  }
  out.push("");
  return out.join("\n").replace(/[^\x20-\x7e\n]/g, "?");
}
