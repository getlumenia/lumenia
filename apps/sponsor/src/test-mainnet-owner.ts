/**
 * The owner's mainnet script (ops/mainnet-owner.sh), offline.
 *
 * It is run by one person, at night, on real money, with one signature made here and one on a web page
 * that does not know the account needs two. So what it says about an envelope has to be right, and it
 * has to refuse what would cost something: an empty file from a failed simulation, an envelope that is
 * not signed by exactly two of the owner's keys, and an install the mainnet Worker was not told about
 * (its watchdog halts the sponsor for a code it does not expect, claims included).
 *
 * The script itself runs, unchanged, in a git repository of its own with a stand-in for the stellar CLI,
 * for curl and for the ledger behind them. An "envelope" there is the text `XDR ` and then the JSON the
 * real `stellar tx decode` prints, so a file without that mark is one copied in the wrong format.
 *
 * Needs bash, git and python3. No network.
 *
 * RUN: pnpm --filter @lumenia/sponsor test:mainnet-owner
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `  (${detail.replace(/\s+/g, " ").slice(0, 400)})`}`);
  if (ok) pass += 1;
  else fail += 1;
}

const REPO = fileURLToPath(new URL("../../..", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "owner-"));
const repo = join(home, "repo");
const bin = join(home, "bin");
const ledger = join(home, "ledger");
for (const d of [bin, ledger, join(repo, "ops"), join(repo, "contracts/lumen-drop"), join(repo, "apps/sponsor"), join(repo, "evidence/sow3/mainnet-owner")]) mkdirSync(d, { recursive: true });
copyFileSync(join(REPO, "ops/mainnet-owner.sh"), join(repo, "ops/mainnet-owner.sh"));

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const OLD = "the code that runs today";
const V3 = "the released 0.3.0";
const V4 = "the released 0.4.0";
writeFileSync(join(repo, "contracts/lumen-drop/release-pins.txt"), `# version  sha256\n0.3.0      ${sha(V3)}  next\n0.4.0      ${sha(V4)}  after it\n`);
writeFileSync(join(repo, "evidence/sow3/mainnet-owner/lumen_drop-0.3.0.wasm"), V3);
writeFileSync(join(repo, "evidence/sow3/mainnet-owner/lumen_drop-0.4.0.wasm"), V4);

const git = (...args: string[]): string => spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).stdout.trim();
/** The Worker's settings as committed, in a file as long as the real one, so a reader that stops early would show. */
function settings(next: string | null): void {
  const padding = Array.from({ length: 900 }, (_, i) => `# a line of explanation, number ${i}, as the real file has hundreds of them`).join("\n");
  writeFileSync(join(repo, "apps/sponsor/wrangler.toml"), `[vars]\nLUMENDROP_WASM_HASH = "${sha("testnet")}"\nLUMENDROP_WASM_NEXT = "${sha(V3)}"\n${padding}\n[env.mainnet]\n[env.mainnet.vars]\nLUMENDROP_WASM_HASH = "${sha(OLD)}"\n${next ? `LUMENDROP_WASM_NEXT = "${next}"\n` : ""}${padding}\n[env.mainnet.triggers]\ncrons = []\n`);
  git("add", "-A");
  git("commit", "-q", "-m", next ? "told" : "not told");
}
git("init", "-q");
settings(null);
const UNTOLD = git("rev-parse", "--short", "HEAD");
settings(sha(V3));
const TOLD = git("rev-parse", "--short", "HEAD");

/* ------------------------------ the stand-ins ------------------------------ */

writeFileSync(
  join(bin, "stellar"),
  `#!/usr/bin/env node
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const argv = process.argv.slice(2);
const ledger = process.env.LEDGER;
const stdin = () => fs.readFileSync(0, "utf8");
const open = (text) => {
  if (!text.startsWith("XDR ")) { process.stderr.write("error: failed to decode XDR\\n"); process.exit(1); }
  return JSON.parse(text.slice(4));
};
const now = () => (fs.existsSync(ledger + "/installed") ? fs.readFileSync(ledger + "/installed", "utf8") : ${JSON.stringify(OLD)});
const [a, b] = argv;
if (a === "contract" && b === "fetch") { fs.writeFileSync(argv[argv.indexOf("--out-file") + 1], now()); process.exit(0); }
if (a === "contract" && b === "invoke") {
  const call = argv.slice(argv.indexOf("--", 2) + 1);
  const args = [];
  for (let i = 1; i < call.length; i += 2) args.push(call[i] === "--new_wasm_hash" ? { bytes: call[i + 1] } : { address: call[i + 1] });
  if (!argv.includes("--build-only")) { process.stdout.write("null\\n"); process.exit(0); }
  if (process.env.BUILD === "fails") { process.stderr.write("error: account not found\\n"); process.exit(1); }
  process.stdout.write("XDR " + JSON.stringify({ tx: { tx: { seq_num: "7", operations: [{ body: { invoke_host_function: { host_function: { invoke_contract: { contract_address: "C", function_name: call[0], args } } } } }] }, signatures: [] } }) + "\\n");
  process.exit(0);
}
if (a === "tx" && b === "simulate") {
  const text = stdin();
  if (process.env.SIMULATE === "fails") { process.stderr.write("error: HostError: Error(Storage, MissingValue)\\n"); process.exit(1); }
  process.stdout.write(text);
  process.exit(0);
}
if (a === "tx" && b === "hash") { process.stdout.write(createHash("sha256").update(JSON.stringify(open(stdin()).tx.tx)).digest("hex") + "\\n"); process.exit(0); }
if (a === "tx" && b === "decode") { process.stdout.write(JSON.stringify(open(stdin())) + "\\n"); process.exit(0); }
if (a === "tx" && b === "send") {
  const envelope = open(stdin());
  if (process.env.SEND === "fails") { process.stderr.write("error: transaction submission timeout\\n"); process.exit(1); }
  const call = envelope.tx.tx.operations[0].body.invoke_host_function.host_function.invoke_contract;
  fs.appendFileSync(ledger + "/sent", call.function_name + "\\n");
  if (call.function_name === "upgrade") fs.writeFileSync(ledger + "/installed", ${JSON.stringify(V3)});
  process.exit(0);
}
process.stderr.write("the stand-in does not know: " + argv.join(" ") + "\\n");
process.exit(64);
`,
);
const SIGNERS = ["GCHWNXKQN5OH4WOOCO6POKKNC4YCHPDFZIKBBO3GL3V457ITWMHSFFUE", "GDIZE6XJ36EDO4G2G674DCHMNRQLHOQN3JH7EZDBIQENOJABPSYL44EQ", "GBHB3NAY2ADZ3XAGJNO6UN6GWT2D3PC4DXEQ2SVBGPIX6N6RS4PRBUK2"];
writeFileSync(join(home, "account.json"), JSON.stringify({ thresholds: { low_threshold: 2, med_threshold: 2, high_threshold: 2 }, signers: SIGNERS.map((key) => ({ key, weight: 1 })) }));
writeFileSync(
  join(bin, "curl"),
  `#!/usr/bin/env bash
case "$*" in
  *horizon.stellar.org/accounts/*) cat "${join(home, "account.json")}" ;;
  *lumenia-sponsor-mainnet*/health) [ "\${HEALTH:-up}" = up ] || exit 22; printf '{"halt":{"halted":%s},"version":{"tag":"%s"}}' "\${HALTED:-false}" "\${TAG}" ;;
  *) exit 22 ;;
esac
`,
);
for (const f of ["stellar", "curl"]) chmodSync(join(bin, f), 0o755);

/* ------------------------------ running it ------------------------------ */

function run(args: string[], env: Record<string, string> = {}, typed = ""): { code: number | null; out: string } {
  const r = spawnSync("bash", [join(repo, "ops/mainnet-owner.sh"), ...args], {
    cwd: home,
    encoding: "utf8",
    input: typed,
    env: { PATH: `${bin}:${process.env.PATH ?? ""}`, HOME: home, TMPDIR: process.env.TMPDIR ?? "/tmp", STELLAR: join(bin, "stellar"), LEDGER: ledger, TAG: TOLD, ...env },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
const OUT = join(repo, "evidence/sow3/mainnet-owner");
const unsigned = (stage: string): string => join(OUT, `${stage}.unsigned.xdr`);
const INSTALL = "install_0.3.0__one_step__over_0.2.0_";
/** The last four bytes of each owner key, as the real CLI prints them; the Freighter account's are not the owner's. */
const FIRST = "d1971f10";
const SECOND = "13b30f22";
const THIRD = "017cb0be";
const FOREIGN = "0a35ed53";
function signed(stage: string, ...hints: string[]): string {
  const envelope = JSON.parse(readFileSync(unsigned(stage), "utf8").slice(4)) as { tx: { signatures: unknown[] } };
  envelope.tx.signatures = hints.map((hint) => ({ hint, signature: "00" }));
  const file = join(home, `signed-${hints.join("-") || "nobody"}.xdr`);
  writeFileSync(file, `XDR ${JSON.stringify(envelope)}`);
  return file;
}
const sent = (): string => (existsSync(join(ledger, "sent")) ? readFileSync(join(ledger, "sent"), "utf8") : "");

try {
  console.log("building what is to be signed");
  let r = run(["install-030"], { SIMULATE: "fails" });
  check("a refused simulation ends the stage", r.code === 1 && r.out.includes("nothing to sign"), r.out);
  check("...and leaves no file that looks like an envelope", !readdirSync(OUT).some((f) => f.includes("unsigned")), readdirSync(OUT).join(" "));
  r = run(["install-030"], { BUILD: "fails" });
  check("a call that cannot be built ends the stage too", r.code === 1 && !readdirSync(OUT).some((f) => f.includes("unsigned")), r.out);
  r = run(["install-030"]);
  check("a good one is written down with its hash", r.code === 0 && statSync(unsigned(INSTALL)).size > 0 && statSync(`${unsigned(INSTALL)}.hash`).size === 65, r.out);

  console.log("\nwho signed it");
  r = run(["check", unsigned(INSTALL)]);
  check("nobody", r.code === 1 && r.out.includes("nobody has signed it yet"), r.out);
  r = run(["check", signed(INSTALL, FIRST)]);
  check("one key only, which Laboratory calls complete", r.code === 1 && r.out.includes("signed by GBHB3N...BUK2 only"), r.out);
  r = run(["check", signed(INSTALL, FIRST, FIRST)]);
  check("the same key twice (the phone holds the first key as well)", r.code === 1 && r.out.includes("signed twice with the same key, GBHB3N...BUK2"), r.out);
  r = run(["check", signed(INSTALL, FIRST, FOREIGN)]);
  check("a key that is not the owner's", r.code === 1 && r.out.includes("not one of the owner account") && r.out.includes(FOREIGN), r.out);
  r = run(["check", signed(INSTALL, FIRST, SECOND, THIRD)]);
  check("three keys, one more than the network takes", r.code === 1 && r.out.includes("Two are enough"), r.out);
  for (const other of [SECOND, THIRD]) {
    r = run(["check", signed(INSTALL, FIRST, other)]);
    check(`the first key and ${other === SECOND ? "the second" : "the third"}`, r.code === 0 && r.out.includes("ready:") && r.out.includes("upgrade"), r.out);
  }
  r = run(["check", signed(INSTALL, THIRD, SECOND)]);
  check("any two of the three will do", r.code === 0, r.out);

  console.log("\nwhat kind of file it is");
  const json = join(home, "from-the-json-box.txt");
  writeFileSync(json, readFileSync(signed(INSTALL, FIRST, SECOND), "utf8").slice(4));
  r = run(["check", json]);
  check("JSON copied from Laboratory instead of XDR", r.code === 1 && r.out.includes("from JSON to XDR"), r.out);
  writeFileSync(json, "");
  r = run(["check", json]);
  check("an empty file", r.code === 1 && r.out.includes("not a transaction envelope"), r.out);
  const other = signed(INSTALL, FIRST, SECOND);
  writeFileSync(other, readFileSync(other, "utf8").replace('"seq_num":"7"', '"seq_num":"8"'));
  r = run(["check", other]);
  check("a transaction this script did not build", r.code === 1 && r.out.includes("not built by this script"), r.out);

  console.log("\nis the Worker ready for new code");
  const two = signed(INSTALL, FIRST, SECOND);
  r = run(["check", two], { TAG: UNTOLD });
  check("a Worker that was not told: refused, with what it would do", r.code === 1 && r.out.includes("would halt the sponsor") && r.out.includes(sha(V3)), r.out);
  r = run(["check", two], { HALTED: "true" });
  check("a halted sponsor: refused", r.code === 1 && r.out.includes("is halted"), r.out);
  r = run(["check", two], { TAG: "1234567" });
  check("a commit this checkout does not have: refused, with the way out", r.code === 1 && r.out.includes("git pull"), r.out);
  r = run(["check", two], { HEALTH: "down" });
  check("a Worker that does not answer: refused", r.code === 1 && r.out.includes("does not say how it is"), r.out);
  r = run(["check", two], { TAG: "" });
  check("a Worker deployed without its commit: refused, with what to do", r.code === 1 && r.out.includes("--tag"), r.out);
  const both = { OWNER_KEYS: "first second" };
  r = run(["install-030"], { ...both, TAG: UNTOLD }, "MAINNET\n");
  check("with both keys on this machine it asks the Worker as well, before it signs", r.code === 1 && r.out.includes("nothing was signed or sent") && sent() === "", r.out);
  const often = Array.from({ length: 12 }, () => run(["check", two]).code);
  check("a Worker that was told: ready, every time it is asked", often.every((c) => c === 0), often.join(" "));

  console.log("\nsending");
  r = run(["send", signed(INSTALL, FIRST)], {}, "MAINNET\n");
  check("an envelope that is not ready is not sent, whatever is typed", r.code === 1 && sent() === "", r.out);
  r = run(["send", two], { TAG: UNTOLD }, "MAINNET\n");
  check("an install the Worker was not told about is not sent", r.code === 1 && sent() === "", r.out);
  r = run(["send", two], {}, "yes\n");
  check("without the word nothing is sent", r.code === 1 && sent() === "", r.out);
  r = run(["send", two], { SEND: "fails" }, "MAINNET\n");
  check("an answer that did not come says what to read first", r.code === 1 && r.out.includes("status' first") && r.out.includes("TxBadSeq"), r.out);
  r = run(["send", two], {}, "MAINNET\n");
  check("a good one is sent once, and the code is read back", r.code === 0 && sent() === "upgrade\n" && r.out.includes(`the escrow runs ${sha(V3).slice(0, 12)}`) && r.out.includes("NEXT: set LUMENDROP_WASM_HASH"), r.out);
  const log = readFileSync(join(repo, "evidence/sow3/mainnet-owner.md"), "utf8");
  check("the log has the failure and the success, each with its transaction", /FAILED: error: transaction submission timeout/.test(log) && /\| signed elsewhere \| `[0-9a-f]{64}` \| ok \|/.test(log), log);

  console.log("\nthe proposal after it");
  r = run(["propose", "0.4.0"]);
  check("is built", r.code === 0 && existsSync(unsigned("propose_0.4.0")), r.out);
  r = run(["check", signed("propose_0.4.0", FIRST, THIRD)], { HEALTH: "down" });
  check("needs two keys and no word from the Worker: it changes no code yet", r.code === 0 && r.out.includes("propose_upgrade") && r.out.includes(sha(V4).slice(0, 12)), r.out);
  r = run(["check", two]);
  check("the install's own envelope is still known by its name", r.out.includes(INSTALL), r.out);
} finally {
  rmSync(home, { recursive: true, force: true });
}

console.log(`\n${fail === 0 ? "PASS" : "FAIL"}: ${pass}/${pass + fail} checks passed`);
process.exit(fail === 0 ? 0 : 1);
