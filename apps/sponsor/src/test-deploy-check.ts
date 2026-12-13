/** The post-deploy checks (lib/deploy-check.ts), offline. */
import { allPassed, checkHealth, formatChecks, onlyWaiting, waitForDeploy, type HealthSnapshot } from "./lib/deploy-check.js";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (ok) pass += 1;
  else fail += 1;
}

const DEPLOY = Date.UTC(2026, 11, 11, 19, 30, 0);
const after = (min: number) => new Date(DEPLOY + min * 60_000).toISOString();

function healthy(over: Partial<HealthSnapshot> = {}): HealthSnapshot {
  return {
    ok: true,
    network: "mainnet",
    version: { id: "v-new", timestamp: after(0) },
    account: "GACC",
    contract: "CESC",
    pilotMode: true,
    signer: { kind: "env", publicKey: "GACC", available: true },
    halt: { halted: false, source: null, reason: null },
    watchdog: { lastRun: after(15), lastFullRun: after(15) },
    alerting: { configured: true, missing: [] },
    returns: { waiting: 0 },
    ...over,
  };
}

const failed = (h: HealthSnapshot | null, e = { network: "mainnet" as const, since: DEPLOY }) =>
  checkHealth(h, e).filter((l) => !l.ok).map((l) => l.name);

async function main(): Promise<void> {
  console.log("[1] one reading");
  const good = checkHealth(healthy(), { network: "mainnet", since: DEPLOY, versionId: "v-new", account: "GACC", contract: "CESC", signerKind: "env" });
  check("a healthy hardened mainnet deploy passes every check", allPassed(good), good.filter((l) => !l.ok).map((l) => l.name).join(", "));
  check("no answer is one failed check", JSON.stringify(failed(null)) === JSON.stringify(["/health answers"]));
  check("a wrong network fails", failed(healthy({ network: "testnet" })).includes("on the expected network"));
  check("another version id fails when one is expected", checkHealth(healthy(), { network: "mainnet", since: DEPLOY, versionId: "v-other" }).some((l) => !l.ok && l.name === "runs the deployed version"));
  check("without an id, a version uploaded before the deploy fails", failed(healthy({ version: { id: "v-old", timestamp: after(-60) } })).includes("runs a version uploaded after the deploy started"));
  check("a minute of clock skew is tolerated", !failed(healthy({ version: { id: "v", timestamp: after(-0.5) } })).includes("runs a version uploaded after the deploy started"));
  check("a halted sponsor fails", failed(healthy({ halt: { halted: true, source: "store", reason: "drill" } })).includes("not halted"));
  check("an unavailable signer fails", failed(healthy({ signer: { kind: "kms", available: false } })).includes("the signer is available"));
  check("the wrong signer kind fails when one is expected", checkHealth(healthy(), { network: "mainnet", since: DEPLOY, signerKind: "kms" }).some((l) => !l.ok && l.name === "the signer is kms"));
  check("the wrong account fails when one is expected", checkHealth(healthy(), { network: "mainnet", since: DEPLOY, account: "GOTHER" }).some((l) => !l.ok && l.name === "the expected sponsor account"));
  check("mainnet out of pilot mode fails", failed(healthy({ pilotMode: false })).includes("mainnet is in pilot mode"));
  check("testnet is not held to pilot mode", !checkHealth(healthy({ network: "testnet", pilotMode: false }), { network: "testnet", since: DEPLOY }).some((l) => l.name === "mainnet is in pilot mode"));
  const noMail = checkHealth(healthy({ alerting: { configured: false, missing: ["ALERT_NOTIFY_TO"] } }), { network: "mainnet", since: DEPLOY });
  check("unconfigured alerting fails and names what is missing", noMail.some((l) => !l.ok && l.name === "alerting is configured" && /ALERT_NOTIFY_TO/.test(l.detail)));
  check("an older build (no returns field) fails", failed(healthy({ returns: undefined })).includes("the hardened build (return index reported)"));
  const early = checkHealth(healthy({ watchdog: { lastRun: after(-5), lastFullRun: after(-5) } }), { network: "mainnet", since: DEPLOY });
  check("a full run from before the deploy is not enough", early.some((l) => !l.ok && l.name === "one full watchdog run after the deploy"));
  check("and that check is the waitable one", onlyWaiting(early));
  check("a partial run (lastRun only) does not count", failed(healthy({ watchdog: { lastRun: after(15), lastFullRun: after(-5) } })).includes("one full watchdog run after the deploy"));
  check("a halt is not something to wait for", !onlyWaiting(checkHealth(healthy({ halt: { halted: true }, watchdog: { lastFullRun: after(-5) } }), { network: "mainnet", since: DEPLOY })));

  console.log("[2] waiting for the watchdog");
  let clock = DEPLOY + 60_000;
  let reads = 0;
  const seq = (full: string) => healthy({ watchdog: { lastRun: full, lastFullRun: full } });
  const r1 = await waitForDeploy(
    {
      read: async () => (++reads < 3 ? seq(after(-5)) : seq(after(15))),
      now: () => clock,
      sleep: async (ms) => void (clock += ms),
    },
    { network: "mainnet", since: DEPLOY },
    { timeoutMs: 20 * 60_000, pollMs: 30_000 },
  );
  check("it waits until the full run arrives, then passes", r1.passed && reads === 3 && r1.waitedMs === 60_000);
  let reads2 = 0;
  clock = DEPLOY;
  const r2 = await waitForDeploy(
    { read: async () => (reads2++, seq(after(-5))), now: () => clock, sleep: async (ms) => void (clock += ms) },
    { network: "mainnet", since: DEPLOY },
    { timeoutMs: 5 * 60_000, pollMs: 60_000 },
  );
  check("it gives up at the timeout", !r2.passed && r2.waitedMs >= 5 * 60_000 && reads2 === 6);
  let reads3 = 0;
  const r3 = await waitForDeploy(
    { read: async () => (reads3++, healthy({ halt: { halted: true } })), now: () => clock, sleep: async (ms) => void (clock += ms) },
    { network: "mainnet", since: DEPLOY },
  );
  check("a hard failure stops at once, no waiting", !r3.passed && reads3 === 1);

  console.log("[3] the evidence table");
  const t = formatChecks(checkHealth(healthy({ halt: { halted: true, reason: "a|b" } }), { network: "mainnet", since: DEPLOY }));
  check("a markdown table with a header", t.startsWith("| Check | Result | Detail |\n|---|---|---|"));
  check("pipes in details are escaped", t.includes("a\\|b"));
  check("failures read FAIL", /\| not halted \| FAIL \|/.test(t));

  console.log(fail === 0 ? `\n DEPLOY CHECK TESTS PASS (${pass}/${pass})` : `\n DEPLOY CHECK TESTS: ${fail} FAILED (${pass} passed)`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
