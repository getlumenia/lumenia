/**
 * test:canary-report: lib/canary-report.ts against made-up logs (offline).
 *
 * Holds: a day counts with two links funded and claimed on it and is clean when no run of it failed or
 * was skipped; a link that a later run of the same day claimed is one of the two, on the next day it is
 * not; the heading says "on schedule" for clean days alone and otherwise how many runs did not pass; a
 * missing day breaks the streak; the window is the streak's last seven days and lists their runs with
 * hashes and seconds; other networks, other kinds and broken lines are left out and counted; the block
 * is ASCII and says "not yet" until the days are there.
 */
import { byTimer, canaryReport, formatCanaryReport, type CanaryLine } from "./lib/canary-report.js";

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
  const that = r.days.find((d) => d.day === "2026-12-24");
  ok("a failed run whose link nobody claimed: its day neither counts nor is clean", that?.finished === 1 && that.counts === false && that.clean === false);
  ok("...and the longest streak is the four days after it", r.streak?.days === 4 && r.streak.from === "2026-12-25" && r.cleanStreak?.days === 4);
  const md = formatCanaryReport(r, "x");
  ok("not yet seven days: the block says so, and names the run and its link", md.includes("not yet 7 consecutive days") && md.includes("The run of 2026-12-24 18:31 UTC failed (claim_not_landed). This log does not show its link claimed."));
}
{
  const log = days("2026-12-22", 7).filter((x) => x.at !== "2026-12-23T18:31:00.000Z");
  const r = canaryReport(log, "mainnet");
  ok("a day with one run does not count", r.days.find((d) => d.day === "2026-12-23")?.counts === false && r.streak?.days === 5);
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
  ok("a run skipped because the sponsor was halted does not count either", r.days.find((d) => d.day === "2026-12-23")?.counts === false);
  ok("...and it is named", formatCanaryReport({ ...r, runs: r.runs.map((x) => (x.outcome === "skipped" ? { ...x, depositHash: undefined } : x)) }, "x").includes("The run of 2026-12-23 06:12 UTC was skipped. It funded no link."));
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

console.log("\n[3] a failed run whose link another run claimed: the evening of 2026-12-24");
{
  const [link, late] = [hex("e"), hex("f")];
  /** Seven days from the 20th, the fifth evening's run failed after its deposit, and what claimed its link, if anything. */
  const week = (rescuedAt?: string): CanaryLine[] => {
    const log = days("2026-12-20", 7);
    log[9] = { ...run("2026-12-24T18:51:31.934Z", "failed"), linkHex: link, claimHash: undefined, fundToClaimSeconds: undefined, ledgerSeconds: undefined, failure: "claim_refused" };
    if (rescuedAt) log.push({ ...run(rescuedAt), recovered: { linkHex: link, result: "claimed", claimHash: late } });
    return log;
  };
  const r = canaryReport(week("2026-12-24T21:05:00.000Z"), "mainnet");
  const that = r.days.find((d) => d.day === "2026-12-24");
  ok("claimed the same day: the morning's link, this one and the extra run's own are three, and the day counts", that?.finished === 3 && that.counts === true);
  ok("...but it is not clean, and the clean streak ends the day before", that?.clean === false && r.streak?.days === 7 && r.cleanStreak?.days === 4 && r.cleanStreak.to === "2026-12-23");
  const md = formatCanaryReport(r, "x");
  ok("the heading names the run that did not pass, and does not say 'on schedule'", md.startsWith("## mainnet: 7 consecutive days of at least 2 finished transfers, 2026-12-20 to 2026-12-26, with 1 of 15 runs not passed\n") && !md.includes("on schedule"));
  ok("the failed run is told with what claimed its link, and both streaks stand beside each other", md.includes(`The run of 2026-12-24 18:51 UTC failed (claim_refused). Its link was claimed by the run that started at 2026-12-24 21:05 UTC (\`${late}\`).`) && md.includes("days that count: 7 (2026-12-20 to 2026-12-26). Longest run of clean days: 4 (2026-12-20 to 2026-12-23)"));
  const row = md.split("\n").find((l) => l.startsWith("| 2026-12-24 18:51:31 ")) ?? "";
  ok("...and its row stays failed, with the claim another run made and no seconds", row.includes("| timer | A->B | failed (claim_refused) |") && row.includes(`\`${late}\` (another run) | n/a | n/a |`));
  ok("the run that somebody started is marked so", (md.split("\n").find((l) => l.startsWith("| 2026-12-24 21:05:00 ")) ?? "").includes("| hand | A->B | ok |"));

  const next = canaryReport(week("2026-12-25T06:06:50.000Z"), "mainnet");
  ok("claimed the next day: it is not one of the failed day's two", next.days.find((d) => d.day === "2026-12-24")?.finished === 1 && next.streak?.days === 4 && next.days.find((d) => d.day === "2026-12-25")?.finished === 3);
  const gone = week("2026-12-24T21:05:00.000Z").map((x) => (x.recovered ? { ...x, recovered: { linkHex: link, result: "already-left" } } : x));
  ok("a link that another run found gone is not one it claimed", canaryReport(gone, "mainnet").days.find((d) => d.day === "2026-12-24")?.finished === 2);
  const after = canaryReport([...week("2026-12-24T21:05:00.000Z"), ...days("2026-12-27", 5)], "mainnet");
  ok("seven clean days later on are the window, and are called on schedule", after.window?.clean === true && after.window.from === "2026-12-25" && after.window.to === "2026-12-31" && formatCanaryReport(after, "x").startsWith("## mainnet: 7 consecutive days on schedule, 2026-12-25 to 2026-12-31\n"));
}
{
  const at = (time: string, network = "mainnet") => byTimer(run(`2026-12-22T${time}Z`, "ok", 9, network));
  ok("the timers' windows: two hours from 05:40 and 17:40 on mainnet, from 03:20 and 15:20 on testnet", at("05:40:00.000") && at("07:41:30.000") && at("19:40:00.000") && at("03:50:57.000", "testnet") && at("17:03:31.000", "testnet"));
  ok("...and every other minute is a run started by hand", !at("02:50:47.000") && !at("05:39:59.000") && !at("07:42:00.000") && !at("21:24:03.000") && !at("06:00:00.000", "testnet"));
}

console.log("\n[4] what is left out");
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
  const md = formatCanaryReport(canaryReport([weird], "mainnet", { perDay: 1, days: 1 }), "x");
  ok("a hash that is not one is written n/a, and nothing outside ASCII gets through", md.includes("| n/a |") && /^[\x20-\x7e\n]*$/.test(md));
}

console.log(`\n${fail === 0 ? "PASS" : "FAIL"} test-canary-report: ${pass}/${pass + fail}`);
if (fail) process.exit(1);
