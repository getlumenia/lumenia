/**
 * test:canary-report: lib/canary-report.ts against made-up logs (offline).
 *
 * Holds: a day counts only with two passed runs and nothing that failed or was skipped; a missing day
 * breaks the streak like a failed one; the window is the streak's last seven days and lists their runs
 * with hashes and seconds; other networks, other kinds and broken lines are left out and counted; the
 * block is ASCII and says "not yet" until the days are there.
 */
import { canaryReport, formatCanaryReport, type CanaryLine } from "./lib/canary-report.js";

let pass = 0;
let fail = 0;
const ok = (label: string, cond: boolean) => {
  if (cond) pass++;
  else fail++;
  console.log(`  ${cond ? "ok  " : "FAIL"} ${label}`);
};

const hex = (c: string) => c.repeat(64);
function run(at: string, outcome: CanaryLine["outcome"] = "ok", s = 12, network = "mainnet"): CanaryLine {
  return { kind: "canary", outcome, network, at, direction: "A->B", depositHash: hex("d"), claimHash: hex("c"), fundToClaimSeconds: s, ledgerSeconds: 5, sponsorVersion: "abc1234", ...(outcome === "failed" ? { failure: "claim_not_landed" } : {}) };
}
/** Two runs a day, morning and evening, from `first` for `n` days. */
function days(first: string, n: number, s = 12): CanaryLine[] {
  const out: CanaryLine[] = [];
  for (let i = 0; i < n; i++) {
    const day = new Date(Date.parse(`${first}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
    out.push(run(`${day}T06:12:00.000Z`, "ok", s), run(`${day}T18:31:00.000Z`, "ok", s + 1));
  }
  return out;
}

console.log("[1] seven days and one more");
{
  const r = canaryReport(days("2026-12-22", 8), "mainnet");
  ok("eight complete days are one streak", r.streak?.days === 8 && r.streak.from === "2026-12-22" && r.streak.to === "2026-12-29");
  ok("the window is the streak's last seven days, with their fourteen runs", r.window?.days === 7 && r.window.from === "2026-12-23" && r.window.to === "2026-12-29" && r.window.runs.length === 14);
  const md = formatCanaryReport(r, "2026-12-30 08:00 UTC");
  ok("the block says so, and lists every run with both hashes and its seconds", md.includes("7 consecutive days on schedule, 2026-12-23 to 2026-12-29") && (md.match(new RegExp(hex("d"), "g")) ?? []).length === 14 && md.includes("| 12 s |") && md.includes("| 13 s |"));
  ok("median and longest funding-to-claim", r.seconds.median === 12.5 && r.seconds.max === 13);
  ok("ASCII only", /^[\x20-\x7e\n]*$/.test(md));
}

console.log("\n[2] what breaks a day, and a streak");
{
  const log = days("2026-12-22", 7);
  log[5] = run("2026-12-24T18:31:00.000Z", "failed");
  const r = canaryReport(log, "mainnet");
  ok("a failed run makes its day not count", r.days.find((d) => d.day === "2026-12-24")?.complete === false);
  ok("...and the longest streak is the four days after it", r.streak?.days === 4 && r.streak.from === "2026-12-25");
  const md = formatCanaryReport(r, "x");
  ok("not yet seven days: the block says so", md.includes("not yet 7 consecutive days") && md.includes("(claim_not_landed)") === false);
}
{
  const log = days("2026-12-22", 7).filter((x) => x.at !== "2026-12-23T18:31:00.000Z");
  const r = canaryReport(log, "mainnet");
  ok("a day with one run does not count", r.days.find((d) => d.day === "2026-12-23")?.complete === false && r.streak?.days === 5);
}
{
  const log = days("2026-12-22", 3).concat(days("2026-12-26", 4));
  const r = canaryReport(log, "mainnet");
  ok("a missing day breaks the streak as a failed one does", r.streak?.days === 4 && r.streak.from === "2026-12-26");
}
{
  const log = days("2026-12-22", 7);
  log[2] = run("2026-12-23T06:12:00.000Z", "skipped");
  const r = canaryReport(log, "mainnet");
  ok("a run skipped because the sponsor was halted does not count either", r.days.find((d) => d.day === "2026-12-23")?.complete === false);
}
{
  const r = canaryReport(days("2026-12-22", 7).concat([run("2026-12-25T11:00:00.000Z", "ok")]), "mainnet");
  ok("a third run on a day is fine", r.streak?.days === 7 && r.window?.runs.length === 15);
}
{
  const log = [...days("2026-12-22", 7)];
  log.push(log.shift()!, log.shift()!);
  ok("the order of the log does not matter", canaryReport(log, "mainnet").streak?.days === 7);
}

console.log("\n[3] what is left out");
{
  const lines: unknown[] = [...days("2026-12-22", 7), run("2026-12-23T07:00:00.000Z", "ok", 9, "testnet"), { kind: "heartbeat", at: "2026-12-23T07:00:00Z" }, null, { kind: "canary", outcome: "ok", network: "mainnet" }, { kind: "canary", outcome: "odd", network: "mainnet", at: "2026-12-23T07:00:00Z" }];
  const r = canaryReport(lines, "mainnet");
  ok("another network, another kind, a broken line, no time, an unknown outcome: five left out", r.ignored === 5 && r.runs.length === 14);
  ok("...and the testnet run is not on a mainnet day", r.days.every((d) => d.ok <= 2));
}
{
  const r = canaryReport([], "mainnet");
  ok("an empty log: no streak, no window, and the block says not yet", r.streak === null && r.window === null && formatCanaryReport(r, "x").includes("not yet 7 consecutive days") && r.seconds.median === null);
}
{
  const weird = run("2026-12-22T06:00:00.000Z");
  weird.depositHash = "not a hash";
  weird.sponsorVersion = "vé";
  const md = formatCanaryReport(canaryReport([weird], "mainnet", { runsPerDay: 1, days: 1 }), "x");
  ok("a hash that is not one is written n/a, and nothing outside ASCII gets through", md.includes("| n/a |") && /^[\x20-\x7e\n]*$/.test(md));
}

console.log(`\n${fail === 0 ? "PASS" : "FAIL"} test-canary-report: ${pass}/${pass + fail}`);
if (fail) process.exit(1);
