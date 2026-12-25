/**
 * test:canary-report: lib/canary-report.ts against made-up logs (offline). Every line has the fields
 * lib/canary.ts writes for that kind of run, and only those.
 *
 * Holds: the heading counts the timer's runs of the last seven finished days; a day is on schedule when
 * both windows passed and nothing else on it failed; a link whose own run failed counts on the day it
 * was funded only when it was claimed that day, and the record says by whom and how much later; a day
 * that has its two links only through a run outside the windows is named; so are a window without a
 * line, a window with two runs, a link no line made and lines that cannot be read; the day that is not
 * over takes no part; every run is listed with its hashes and seconds; the block is ASCII.
 */
import { canaryReport, claimOf, formatCanaryReport, inWindow, type CanaryLine } from "./lib/canary-report.js";

let pass = 0;
let fail = 0;
const ok = (label: string, cond: boolean) => {
  if (cond) pass++;
  else fail++;
  console.log(`  ${cond ? "ok  " : "FAIL"} ${label}`);
};

let serial = 0;
const hex = () => (++serial).toString(16).padStart(64, "a");

const head = (at: string, network: string) => ({ kind: "canary" as const, network, at, sponsorVersion: "abc1234" });
/** A run that passed. */
const passed = (at: string, s = 12, network = "mainnet"): CanaryLine => ({ ...head(at, network), outcome: "ok", direction: "A->B", linkHex: hex(), depositHash: hex(), depositSeconds: 3.5, claimHash: hex(), fundToClaimSeconds: s, ledgerSeconds: 5 });
/** A run whose claim was refused after its deposit had landed. */
const refused = (at: string): CanaryLine => ({ ...head(at, "mainnet"), outcome: "failed", failure: "claim_refused", error: "/v2-claim -> 400: {}; the link stays pending for the next run", direction: "B->A", linkHex: hex(), depositHash: hex(), depositSeconds: 9.6 });
/** The same run, after it first claimed the link another one had left. */
const after = (left: CanaryLine, run: CanaryLine, result = "claimed"): CanaryLine => ({ ...run, recovered: { linkHex: left.linkHex, result, ...(result === "claimed" ? { claimHash: hex() } : {}) } });

/** Two runs a day, one in each window, from `first` for `n` days. */
function days(first: string, n: number): CanaryLine[] {
  const out: CanaryLine[] = [];
  for (let i = 0; i < n; i++) {
    const day = new Date(Date.parse(`${first}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
    out.push(passed(`${day}T06:12:00.000Z`), passed(`${day}T18:31:00.000Z`, 13));
  }
  return out;
}
const MORNING_27 = new Date("2026-12-27T06:30:00Z");
const report = (log: unknown[], readAt = MORNING_27, opts = {}) => {
  const r = canaryReport(log, "mainnet", readAt, opts);
  return { r, md: formatCanaryReport(r, "x"), day: (d: string) => r.days.find((x) => x.day === d) };
};
const row = (md: string, start: string) => md.split("\n").find((l) => l.startsWith(`| ${start}`)) ?? "";

console.log("[1] seven days on schedule");
{
  const log = days("2026-12-19", 8);
  const { r, md } = report(log);
  ok("the heading counts the timer's runs of the last seven finished days", md.startsWith("## mainnet, 2026-12-20 to 2026-12-26: 14 of 14 scheduled runs passed\n") && r.held);
  ok("...and the row is as long as the log", r.onSchedule?.days === 8 && r.onSchedule.from === "2026-12-19" && r.enough?.days === 8);
  ok("every run is listed with both hashes and its seconds", log.every((x) => row(md, x.at.slice(0, 19).replace("T", " ")).includes(`| yes | A->B | ok | \`${x.depositHash}\` | \`${x.claimHash}\` | ${x.fundToClaimSeconds} s | 5 s | abc1234 |`)));
  ok("median and longest funding-to-claim", r.seconds.median === 12.5 && r.seconds.max === 13 && md.includes("median 12.5 s, longest 13 s"));
  ok("nothing is said of runs that did not pass, and it is ASCII", !md.includes("The run of") && !md.includes("The window that opened") && /^[\x20-\x7e\n]*$/.test(md));
  const six = report(days("2026-12-21", 6));
  ok("six days: the heading says six of seven, and nothing is held", six.md.startsWith("## mainnet, 2026-12-21 to 2026-12-26: 12 of 12 scheduled runs passed (6 of 7 days)\n") && !six.r.held);
}

console.log("\n[2] the evening of 2026-12-24");
{
  const failed = refused("2026-12-24T18:51:31.934Z");
  const week = [...days("2026-12-20", 7).filter((x) => !x.at.startsWith("2026-12-24T18")), failed];
  const byHand = after(failed, passed("2026-12-24T20:55:10.000Z"));
  const { r, md, day } = report([...week, byHand]);
  ok("the heading counts it: 13 of 14, and the week is not held", md.startsWith("## mainnet, 2026-12-20 to 2026-12-26: 13 of 14 scheduled runs passed\n") && !r.held);
  ok("on schedule in a row: the four days before it", r.onSchedule?.days === 4 && r.onSchedule.to === "2026-12-23" && day("2026-12-24")?.onSchedule === false);
  ok("three links were funded and claimed that day, one of them by the windows' runs alone", day("2026-12-24")?.links === 3 && day("2026-12-24")?.linksInWindows === 1 && r.enough?.days === 7);
  ok("the failed run is told with its deposit, and with who claimed its link, how and when", md.includes(`The run of 2026-12-24 18:51 UTC failed (claim_refused). It had funded its link (\`${failed.depositHash}\`). That link was claimed 2 h 3 min later (\`${byHand.recovered?.claimHash}\`) by the run of 2026-12-24 20:55 UTC, which started outside the windows.`));
  ok("the day is named as one that needed that run", md.includes("2026-12-24 has 3 links funded and claimed; without its run outside the windows it would have 1.") && (md.match(/outside the windows it would have/g) ?? []).length === 1);
  ok("both measures are printed, and since when there are two", md.includes("was skipped): 4 (2026-12-20 to 2026-12-23).") && md.includes("by whichever run: 7 (2026-12-20 to 2026-12-26).") && md.includes("Until the evening of 2026-12-24 this record knew the first measure alone."));
  ok("its day and its own row show it", row(md, "2026-12-24 |").includes("| 1 of 2 | 1 | 1 | 3 | no |") && row(md, "2026-12-24 18:51:31").includes(`| yes | B->A | failed (claim_refused) | \`${failed.depositHash}\` | \`${byHand.recovered?.claimHash}\` (another run) | n/a | n/a |`) && row(md, "2026-12-24 20:55:10").includes("| no | A->B | ok |"));

  const next = report(week.map((x) => (x.at.startsWith("2026-12-25T06") ? after(failed, x) : x)));
  ok("claimed the next morning instead: the day has one link, and the row of such days breaks there", next.day("2026-12-24")?.links === 1 && next.day("2026-12-25")?.links === 2 && next.r.enough?.days === 4 && next.md.includes(" by the run of 2026-12-25 06:12 UTC.\n"));
  const never = report(week);
  ok("claimed by nobody: the record says that it does not show it", never.day("2026-12-24")?.links === 1 && never.md.includes(`It had funded its link (\`${failed.depositHash}\`). This log does not show that link claimed.`));
  const later = report([...week, byHand, ...days("2026-12-27", 5)], new Date("2027-01-01T00:00:00Z"));
  ok("seven clean days later the heading speaks of those, and the failed run is still told", later.r.held && later.md.startsWith("## mainnet, 2026-12-25 to 2026-12-31: 14 of 14 ") && later.md.includes("The run of 2026-12-24 18:51 UTC failed"));
  const again = report([...week, byHand, ...days("2026-12-27", 2)], new Date("2026-12-29T09:00:00Z"), { to: "2026-12-26" });
  ok("written again later with the last day given: the same seven days, the same count", again.md.startsWith("## mainnet, 2026-12-20 to 2026-12-26: 13 of 14 ") && again.r.days.length === 7);
}

console.log("\n[3] every other way a run can end without passing");
{
  const at = "2026-12-22T18:31:00.000Z";
  const base = days("2026-12-20", 7).filter((x) => x.at !== at);
  const bare = { ...head(at, "mainnet"), outcome: "failed" as const, direction: "A->B" };
  const story = (line: CanaryLine, more: CanaryLine[] = []) => {
    const x = report([...base, line, ...more]);
    return { text: x.md.split("\n").find((l) => l.startsWith("The run of 2026-12-22 18:31 UTC")) ?? "", d: x.day("2026-12-22")! };
  };
  const seen = story({ ...passed(at), outcome: "failed", failure: "balance_not_seen" });
  ok("failed after its own claim had landed: its link counts, its day is not on schedule", seen.text.includes("failed (balance_not_seen). It had funded its link (`") && seen.text.endsWith("; what failed came after that.") && seen.d.links === 2 && !seen.d.onSchedule);
  const none = story({ ...bare, failure: "deposit_refused", linkHex: hex() });
  ok("a refused deposit funded no link", none.text.endsWith("failed (deposit_refused). It funded no link.") && none.d.links === 1);
  ok("...nor did one that did not land", story({ ...bare, failure: "deposit_not_landed", linkHex: hex() }).text.endsWith("It funded no link."));
  const doubt = { ...bare, failure: "deposit_uncertain", linkHex: hex() };
  ok("a deposit nobody could read is not called one or the other", story(doubt).text.endsWith("Whether it funded its link is not known."));
  const found = story(doubt, [after(doubt, passed("2026-12-22T21:00:00.000Z"))]);
  ok("...until a later run claims that link", found.text.includes("It had funded its link (its hash is not in the log). That link was claimed 2 h 29 min later") && found.d.links === 3);
  ok("...or finds that it never landed", story(doubt, [after(doubt, passed("2026-12-22T21:00:00.000Z"), "never-landed")]).text.endsWith("Its deposit never landed, as the run of 2026-12-22 21:00 UTC found."));
  const lost = { ...refused(at), depositHash: undefined };
  ok("a deposit whose answer was lost still funded its link", story(lost).text.endsWith("It had funded its link (its hash is not in the log). This log does not show that link claimed."));
  const gone = story({ ...refused(at), failure: "claim_uncertain", linkHex: doubt.linkHex }, [after(doubt, passed("2026-12-22T21:00:00.000Z"), "already-left")]);
  ok("a link a later run found gone is not counted, and the record says that it cannot show who took it", gone.text.endsWith("The run of 2026-12-22 21:00 UTC found that link gone from the escrow; this log does not show the transaction that took it.") && gone.d.links === 2);
  ok("a run that failed on an older link says so", story({ ...bare, direction: undefined, failure: "claim_refused", error: `finishing the pending link ${hex()}: /v2-claim -> 400` }).text.endsWith("failed (claim_refused), still busy with the link an earlier run had left. It made no link of its own."));
  ok("...and one that stopped before any link says that", story({ ...bare, direction: undefined, failure: "health_unreachable", error: "no answer" }).text.endsWith("failed (health_unreachable). It made no link of its own."));
  const halted = story({ ...head(at, "mainnet"), outcome: "skipped", error: "the sponsor is halted" });
  ok("a run a halted sponsor turned away", halted.text.endsWith("was skipped, because the sponsor was halted. It funded no link.") && halted.d.passed === 1 && !halted.d.onSchedule);
  const own = passed(at);
  ok("a run that passed claimed its own link", claimOf(own, [own])?.by === own);
}

console.log("\n[4] what the log cannot tell");
{
  const week = days("2026-12-20", 7);
  const silent = report(week.filter((x) => x.at !== "2026-12-25T18:31:00.000Z"));
  ok("a window without a line is not passed, and named", silent.md.startsWith("## mainnet, 2026-12-20 to 2026-12-26: 13 of 14 ") && silent.md.includes("The window that opened at 2026-12-25 17:40 UTC has no line in the log: its run did not start, or it was stopped before it wrote one."));
  const extra = report([...week.filter((x) => x.at !== "2026-12-25T18:31:00.000Z"), passed("2026-12-25T21:00:00.000Z")]);
  ok("a run at another time gives the day its links and not its schedule", extra.day("2026-12-25")?.links === 2 && extra.day("2026-12-25")?.onSchedule === false && !extra.r.held);
  ok("two runs at other times are told as two", report([...week.filter((x) => x.at !== "2026-12-25T18:31:00.000Z"), passed("2026-12-25T21:00:00.000Z"), passed("2026-12-25T22:00:00.000Z")]).md.includes("2026-12-25 has 3 links funded and claimed; without its runs outside the windows it would have 1."));
  const odder = report([...week, refused("2026-12-25T21:00:00.000Z")]);
  ok("a failed run at another time takes its day off the schedule, though both windows passed", odder.day("2026-12-25")?.passed === 2 && odder.day("2026-12-25")?.onSchedule === false && odder.md.startsWith("## mainnet, 2026-12-20 to 2026-12-26: 14 of 14 ") && !odder.r.held);
  const empty = report(week.filter((x) => !x.at.startsWith("2026-12-23")));
  ok("a day without any line has its row and breaks both rows of days", row(empty.md, "2026-12-23 |").includes("| 0 of 2 | 0 | 0 | 0 | no |") && empty.r.onSchedule?.days === 3 && empty.r.enough?.days === 3);
  ok("...and of two rows as long the later one is named", empty.r.onSchedule?.from === "2026-12-24" && empty.r.enough?.to === "2026-12-26");
  const two = report([...week.filter((x) => x.at !== "2026-12-25T18:31:00.000Z"), refused("2026-12-25T18:01:00.000Z"), passed("2026-12-25T18:40:00.000Z")]);
  ok("a window with a failed run and a second one has not passed, and is named", two.day("2026-12-25")?.passed === 1 && two.md.includes("The window that opened at 2026-12-25 17:40 UTC holds 2 runs; the log cannot tell which one the timer started."));
  const orphan = hex();
  const killed = report(week.map((x) => (x.at === "2026-12-25T06:12:00.000Z" ? { ...x, recovered: { linkHex: orphan, result: "claimed", claimHash: hex() } } : x)));
  ok("a link that no line made is named", killed.md.includes(`The run of 2026-12-25 06:12 UTC first dealt with a link that no line of this log made (\`${orphan}\`): a run was stopped before it wrote its line.`));
  const odd: unknown[] = [passed("2026-12-23T07:00:00.000Z", 9, "testnet"), { kind: "heartbeat", at: "2026-12-23T07:00:00Z" }, null, { kind: "canary", outcome: "ok", network: "mainnet" }, { kind: "canary", outcome: "odd", network: "mainnet", at: "2026-12-23T07:00:00Z" }];
  const mixed = report([...week, ...odd]);
  ok("another network, another kind, a broken line, no time, an unknown outcome: left out, and the block says how many", mixed.r.runs.length === 14 && mixed.md.includes(" 5 more lines are not a readable run of mainnet and left out.") && !silent.md.includes("left out"));
  ok("one such line is one line", report([...week, null]).md.includes(" 1 more line is not a readable run"));
}
{
  const at = (time: string, network = "mainnet") => inWindow(passed(`2026-12-22T${time}Z`, 9, network));
  ok("the windows: two hours from 05:40 and 17:40 on mainnet, from 03:20 and 15:20 on testnet, and the minute after", at("05:40:00.000") && at("07:41:30.000") && at("19:40:00.000") && at("03:50:57.000", "testnet") && at("17:20:31.000", "testnet"));
  ok("...and no other minute", !at("02:50:47.000") && !at("05:39:59.000") && !at("07:42:00.000") && !at("21:24:03.000") && !at("06:00:00.000", "testnet"));
}

console.log("\n[5] the day that is not over, and the days before the log");
{
  const today = report([...days("2026-12-20", 7), passed("2026-12-27T06:01:00.000Z"), passed("2026-12-27T08:00:00.000Z")], new Date("2026-12-27T09:00:00Z"));
  ok("it is listed as not over, and stands in no count", row(today.md, "2026-12-27 (not over)").includes("| 1 of 1 | 1 | 0 | 2 | not yet |") && today.r.period?.to === "2026-12-26" && today.r.enough?.days === 7);
  const open = report([...days("2026-12-20", 7), passed("2026-12-27T06:01:00.000Z")], new Date("2026-12-27T06:30:00Z"));
  ok("a window that is still open is not asked for", row(open.md, "2026-12-27 (not over)").includes("| 0 of 0 | 0 | 0 | 1 |"));
  const late = report([passed("2026-12-19T21:00:00.000Z"), ...days("2026-12-20", 7)]);
  ok("a first day that began after its windows is not blamed for them", row(late.md, "2026-12-19 |").includes("| 0 of 0 | 1 | 0 | 1 | no |") && !late.md.includes("has no line"));
  const shuffled = days("2026-12-20", 7).reverse();
  ok("the order of the log does not matter", report(shuffled).r.held);
  const nothing = report([]);
  ok("an empty log: no day, nothing held", nothing.md.startsWith("## mainnet: no finished day yet\n") && !nothing.r.held && nothing.r.period === null && nothing.r.seconds.median === null);
  const weird = report([{ ...passed("2026-12-26T06:12:00.000Z"), depositHash: "not a hash", sponsorVersion: "vé" }]);
  ok("a hash that is not one is written n/a, and nothing outside ASCII gets through", row(weird.md, "2026-12-26 06:12:00").includes("| ok | n/a | `") && /^[\x20-\x7e\n]*$/.test(weird.md));
}

console.log(`\n${fail === 0 ? "PASS" : "FAIL"} test-canary-report: ${pass}/${pass + fail}`);
if (fail) process.exit(1);
