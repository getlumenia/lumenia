/**
 * THE CANARY'S RECORD (SOW 3 D3): what the twice-daily canary did, read from its own log, as the
 * evidence the SOW names: "the mainnet canary has completed on schedule for seven consecutive days",
 * with every run's hashes and durations.
 *
 * Input: the lines `canary.ts` appends to its log, one JSON object per run (lib/canary.ts
 * CanaryResult plus `kind: "canary"`). Nothing in them is secret: a link's id is its public key, and
 * the key that claims it never reaches the log.
 *
 * A day (UTC) is COMPLETE when it has at least `runsPerDay` runs that passed and none that failed or
 * was skipped. The timers start at fixed minutes with up to two hours of random delay, so both runs of
 * a day fall inside it (mainnet 05:40 and 17:40, testnet 03:20 and 15:20). The streak is the longest run
 * of consecutive complete days; the window is its last `days` days, whose runs the report lists.
 * Pure: no I/O.
 */

export interface CanaryLine {
  kind: "canary";
  outcome: "ok" | "failed" | "skipped";
  network: string;
  at: string;
  direction?: string;
  depositHash?: string;
  claimHash?: string;
  fundToClaimSeconds?: number;
  ledgerSeconds?: number;
  failure?: string;
  sponsorVersion?: string | null;
}

export interface CanaryDay {
  day: string;
  ok: number;
  failed: number;
  skipped: number;
  complete: boolean;
}

export interface CanaryReport {
  network: string;
  runsPerDay: number;
  runs: CanaryLine[];
  days: CanaryDay[];
  /** The longest run of consecutive complete days, the latest one when two are as long. */
  streak: { from: string; to: string; days: number } | null;
  /** The last `days` days of the streak, and their runs: the SOW's evidence once it holds `days` days. */
  window: { from: string; to: string; days: number; runs: CanaryLine[] } | null;
  wanted: number;
  seconds: { median: number | null; max: number | null };
  /** Lines that are not a run of this network: other kinds, other networks, no time. */
  ignored: number;
}

const HASH = /^[0-9a-f]{64}$/i;
const dayOf = (iso: string) => iso.slice(0, 10);
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Pure: one canary log, read for one network. */
export function canaryReport(lines: unknown[], network: string, opts: { runsPerDay?: number; days?: number } = {}): CanaryReport {
  const runsPerDay = opts.runsPerDay ?? 2;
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
    const d = byDay.get(dayOf(r.at)) ?? { day: dayOf(r.at), ok: 0, failed: 0, skipped: 0, complete: false };
    d[r.outcome === "ok" ? "ok" : r.outcome] += 1;
    byDay.set(d.day, d);
  }
  const days = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
  for (const d of days) d.complete = d.ok >= runsPerDay && d.failed === 0 && d.skipped === 0;

  // The longest run of consecutive complete days (a missing day breaks it as a failed one does).
  let best: { from: string; to: string; days: number } | null = null;
  let cur: { from: string; to: string; days: number } | null = null;
  for (const d of days) {
    if (!d.complete) {
      cur = null;
      continue;
    }
    cur = cur && nextDay(cur.to) === d.day ? { from: cur.from, to: d.day, days: cur.days + 1 } : { from: d.day, to: d.day, days: 1 };
    if (!best || cur.days >= best.days) best = { ...cur };
  }

  let window: CanaryReport["window"] = null;
  if (best) {
    const n = Math.min(wanted, best.days);
    let from = best.to;
    for (let i = 1; i < n; i++) from = new Date(Date.parse(`${from}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    window = { from, to: best.to, days: n, runs: runs.filter((r) => dayOf(r.at) >= from && dayOf(r.at) <= best!.to) };
  }

  const secs = runs.filter((r) => r.outcome === "ok" && typeof r.fundToClaimSeconds === "number").map((r) => r.fundToClaimSeconds as number).sort((a, b) => a - b);
  const median = secs.length === 0 ? null : secs.length % 2 ? secs[(secs.length - 1) / 2]! : (secs[secs.length / 2 - 1]! + secs[secs.length / 2]!) / 2;
  return { network, runsPerDay, runs, days, streak: best, window, wanted, seconds: { median, max: secs.length ? secs[secs.length - 1]! : null }, ignored };
}

const hashCell = (h: string | undefined) => (h && HASH.test(h) ? `\`${h.toLowerCase()}\`` : "n/a");
const num = (n: number | undefined) => (typeof n === "number" ? `${n} s` : "n/a");

/** The evidence block (markdown, ASCII, no secret). */
export function formatCanaryReport(r: CanaryReport, readAt: string): string {
  const out: string[] = [];
  const held = r.window !== null && r.window.days >= r.wanted;
  out.push(`## ${r.network}: ${held ? `${r.wanted} consecutive days on schedule, ${r.window!.from} to ${r.window!.to}` : `not yet ${r.wanted} consecutive days`}`);
  out.push("");
  out.push(`Read ${readAt} from the canary's own log: ${r.runs.length} runs, ${r.runs.filter((x) => x.outcome === "ok").length} passed, ${r.runs.filter((x) => x.outcome === "failed").length} failed, ${r.runs.filter((x) => x.outcome === "skipped").length} skipped (a skipped run is one a halted sponsor turned away). A day counts when it has ${r.runsPerDay} runs that passed and none that did not.`);
  out.push(`Longest run of such days: ${r.streak ? `${r.streak.days} (${r.streak.from} to ${r.streak.to})` : "none"}. Funding to claim: median ${r.seconds.median ?? "n/a"} s, longest ${r.seconds.max ?? "n/a"} s.`);
  out.push("");
  out.push("| Day (UTC) | Passed | Failed | Skipped | On schedule |");
  out.push("|---|---|---|---|---|");
  for (const d of r.days) out.push(`| ${d.day} | ${d.ok} | ${d.failed} | ${d.skipped} | ${d.complete ? "yes" : "no"} |`);
  if (r.window) {
    out.push("");
    out.push(`The runs of ${r.window.from} to ${r.window.to}:`);
    out.push("");
    out.push("| Started (UTC) | Way | Result | Deposit | Claim | Funding to claim | Ledger to ledger | Sponsor version |");
    out.push("|---|---|---|---|---|---|---|---|");
    for (const x of r.window.runs) {
      out.push(`| ${x.at.slice(0, 19).replace("T", " ")} | ${x.direction ?? "n/a"} | ${x.outcome}${x.failure ? ` (${x.failure})` : ""} | ${hashCell(x.depositHash)} | ${hashCell(x.claimHash)} | ${num(x.fundToClaimSeconds)} | ${num(x.ledgerSeconds)} | ${x.sponsorVersion ?? "n/a"} |`);
    }
  }
  out.push("");
  return out.join("\n").replace(/[^\x20-\x7e\n]/g, "?");
}
