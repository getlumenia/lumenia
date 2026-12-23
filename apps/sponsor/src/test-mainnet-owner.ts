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
 * for curl, for the clipboard and for the ledger behind them. An "envelope" there is the text `XDR ` and
 * then the JSON the real `stellar tx decode` prints, so a file without that mark is one copied in the
 * wrong format. The keys and the signatures are real ones, made for the run.
 *
 * Needs bash, git and python3. No network.
 *
 * RUN: pnpm --filter @lumenia/sponsor test:mainnet-owner
 */
import { createHash, createPrivateKey, sign as signBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";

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
const { createHash, createPrivateKey, sign } = require("node:crypto");
const fs = require("node:fs");
const argv = process.argv.slice(2);
const ledger = process.env.LEDGER;
const stdin = () => fs.readFileSync(0, "utf8");
const open = (text) => {
  if (!text.startsWith("XDR ")) { process.stderr.write("error: failed to decode XDR\\n"); process.exit(1); }
  return JSON.parse(text.slice(4));
};
// The public RPC is several nodes. LATE names an answer that comes from the ledger before the last transaction, LOST
// one that does not come: "limits:2" is the second time that this run asks for the limits.
let from = ledger;
const asked = (name) => {
  const count = ledger + "/count-" + name;
  const n = (fs.existsSync(count) ? Number(fs.readFileSync(count, "utf8")) : 0) + 1;
  fs.writeFileSync(count, String(n));
  const named = (list) => (list || "").split(" ").some((one) => one === name + ":" + n || one === name + ":always");
  if (named(process.env.LOST)) { process.stderr.write("A local config was found at \\"/somebody/.stellar\\" but is no longer read.\\n     Run stellar config migrate to move it\\nerror: HTTP error: status code 429\\n"); process.exit(1); }
  if (named(process.env.LATE) && fs.existsSync(ledger + "/before")) from = ledger + "/before";
};
const remember = () => {
  fs.rmSync(ledger + "/before", { recursive: true, force: true });
  fs.mkdirSync(ledger + "/before");
  for (const f of ["installed", "pending", "limits"]) if (fs.existsSync(ledger + "/" + f)) fs.copyFileSync(ledger + "/" + f, ledger + "/before/" + f);
};
const now = () => (fs.existsSync(from + "/installed") ? fs.readFileSync(from + "/installed", "utf8") : ${JSON.stringify(OLD)});
const digest = (data) => createHash("sha256").update(data).digest("hex");
const codes = Object.fromEntries(${JSON.stringify([OLD, V3, V4])}.map((text) => [digest(text), text]));
const flag = (name) => argv[argv.indexOf(name) + 1];
const account = JSON.parse(fs.readFileSync(process.env.ACCOUNT, "utf8"));
const kept = (name) => (fs.existsSync(from + "/" + name) ? JSON.parse(fs.readFileSync(from + "/" + name, "utf8")) : null);
const pending = () => kept("pending");
const runsLimits = () => digest(now()) === digest(${JSON.stringify(V4)});
const callOf = (envelope) => envelope.tx.tx.operations[0].body.invoke_host_function.host_function.invoke_contract;
/** What the contract itself says no to: a second proposal, another code than the proposed one, an install too early, a link over the limit. */
const refusal = (call) => {
  if (!call || digest(now()) === digest(${JSON.stringify(OLD)})) return null;
  const waiting = pending();
  const limits = kept("limits");
  if (call.function_name === "deposit" && !limits) return 13; // the token's own: whoever asks holds no USDC
  if (call.function_name === "deposit" && !process.env.TAKES_ALL && Number(call.args[2].i128) > Number(limits.per_link)) return 17;
  if (call.function_name === "propose_upgrade" && waiting) return 13;
  if (call.function_name !== "upgrade") return null;
  if (!waiting) return 14;
  if (waiting.wasm_hash !== call.args[0].bytes) return 16;
  return Date.now() / 1000 < waiting.not_before ? 15 : null;
};
const [a, b] = argv;
if (process.env.RPC === "down" && (a === "contract" || b === "simulate")) { process.stderr.write("error: networking\\n"); process.exit(1); }
if (a === "ledger" && b === "latest") {
  if (process.env.RPC === "down") process.exit(1);
  process.stdout.write(JSON.stringify({ id: "00", protocolVersion: 30, sequence: 66200000 }) + "\\n");
  process.exit(0);
}
if (a === "keys" && b === "address") {
  if (argv[2] !== process.env.PAYER_IS) { process.stderr.write("error: invalid signing key or identity name\\n"); process.exit(1); }
  process.stdout.write("GPAYER\\n");
  process.exit(0);
}
if (a === "contract" && b === "fetch") {
  if (argv.includes("--id")) asked("code");
  if (argv.includes("--wasm-hash") && !fs.existsSync(ledger + "/code-" + flag("--wasm-hash"))) { process.stderr.write("error: Contract Code not found\\n"); process.exit(1); }
  fs.writeFileSync(flag("--out-file"), argv.includes("--wasm-hash") ? codes[flag("--wasm-hash")] : now());
  process.exit(0);
}
if (a === "contract" && b === "upload") {
  const file = fs.readFileSync(flag("--wasm"));
  const fee = digest(file) === digest(${JSON.stringify(V3)}) ? 277448487 : 366183354;
  if (argv.includes("--build-only")) { process.stdout.write("XDR " + JSON.stringify({ tx: { tx: { fee, operations: [{ body: { invoke_host_function: { host_function: { upload_contract_wasm: "" } } } }] }, signatures: [] } }) + "\\n"); process.exit(0); }
  fs.writeFileSync(ledger + "/code-" + digest(file), "");
  fs.appendFileSync(ledger + "/sent", "upload by " + flag("--source-account") + "\\n");
  process.stdout.write(digest(file) + "\\n");
  process.exit(0);
}
if (a === "contract" && b === "invoke") {
  const call = argv.slice(argv.indexOf("--", 2) + 1);
  const args = [];
  const kinds = { "--new_wasm_hash": "bytes", "--link": "bytes", "--per_link": "i128", "--total": "i128", "--amount": "i128", "--expiry": "u64" };
  for (let i = 1; i < call.length; i += 2) args.push({ [kinds[call[i]] || "address"]: call[i + 1] });
  if (!argv.includes("--build-only")) {
    asked(call[0]);
    if (call[0] === "pending_upgrade" && digest(now()) === digest(${JSON.stringify(OLD)})) process.exit(1);
    if (call[0] === "limits" && !runsLimits()) process.exit(1);
    process.stdout.write(JSON.stringify(call[0] === "pending_upgrade" || call[0] === "limits" ? kept(call[0].replace("_upgrade", "")) : call[0] === "get_owner" ? process.env.OWNER_IS || "GBHB3NAY2ADZ3XAGJNO6UN6GWT2D3PC4DXEQ2SVBGPIX6N6RS4PRBUK2" : null) + "\\n");
    process.exit(0);
  }
  if (process.env.BUILD === "fails") { process.stderr.write("error: account not found\\n"); process.exit(1); }
  asked("build-" + call[0]);
  if (from !== ledger) account.sequence = String(Number(account.sequence) - 1);
  process.stdout.write("XDR " + JSON.stringify({ tx: { tx: { seq_num: String(Number(account.sequence) + 1), operations: [{ body: { invoke_host_function: { host_function: { invoke_contract: { contract_address: "C", function_name: call[0], args } } } } }] }, signatures: [] } }) + "\\n");
  process.exit(0);
}
if (a === "tx" && b === "simulate") {
  const text = stdin();
  if (process.env.SIMULATE === "fails") { process.stderr.write("error: HostError: Error(Storage, MissingValue)\\n"); process.exit(1); }
  asked("simulate-" + (callOf(open(text)) || { function_name: "upload" }).function_name);
  const no = refusal(callOf(open(text)));
  if (no) { process.stderr.write("error: transaction simulation failed: HostError: Error(Contract, #" + no + ")\\n"); process.exit(1); }
  // The rent in the fee falls with every ledger that closes, and with it the hash is another one.
  const rent = fs.existsSync(ledger + "/rent") ? Number(fs.readFileSync(ledger + "/rent", "utf8")) : 0;
  if (rent) fs.writeFileSync(ledger + "/rent", String(rent - 1));
  if (rent) { const envelope = open(text); envelope.tx.tx.fee = rent; process.stdout.write("XDR " + JSON.stringify(envelope) + "\\n"); process.exit(0); }
  process.stdout.write(text);
  process.exit(0);
}
if (a === "tx" && b === "hash") { process.stdout.write(createHash("sha256").update(JSON.stringify(open(stdin()).tx.tx)).digest("hex") + "\\n"); process.exit(0); }
if (a === "tx" && b === "sign") {
  const key = JSON.parse(fs.readFileSync(process.env.KEYS, "utf8"))[argv[argv.indexOf("--sign-with-key") + 1]];
  if (!key) { process.stderr.write("error: no such identity\\n"); process.exit(1); }
  const envelope = open(stdin());
  const body = createHash("sha256").update(JSON.stringify(envelope.tx.tx)).digest();
  const der = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(key.seed, "hex")]);
  envelope.tx.signatures.push({ hint: key.hint, signature: sign(null, body, createPrivateKey({ key: der, format: "der", type: "pkcs8" })).toString("hex") });
  process.stdout.write("XDR " + JSON.stringify(envelope) + "\\n");
  process.exit(0);
}
if (a === "tx" && b === "encode") { process.stdout.write("XDR " + JSON.stringify(JSON.parse(stdin())) + "\\n"); process.exit(0); }
if (a === "tx" && b === "decode") { process.stdout.write(JSON.stringify(open(stdin())) + "\\n"); process.exit(0); }
if (a === "tx" && b === "send") {
  const envelope = open(stdin());
  const answer = () => { process.stderr.write("A local config was found at \\"/somebody/.stellar\\" but is no longer read.\\n     Run stellar config migrate to move it\\nerror: " + process.env.SEND + "\\n"); process.exit(1); };
  if (process.env.SEND && !process.env.LANDS) answer();
  const call = callOf(envelope);
  remember();
  fs.appendFileSync(ledger + "/landed", digest(JSON.stringify(envelope.tx.tx)) + "\\n");
  fs.appendFileSync(ledger + "/sent", call.function_name + "\\n");
  if (call.function_name === "upgrade") {
    fs.writeFileSync(ledger + "/installed", codes[call.args[0].bytes]);
    fs.rmSync(ledger + "/pending", { force: true });
  }
  if (call.function_name === "lower_limits") fs.writeFileSync(ledger + "/limits", JSON.stringify({ per_link: call.args[0].i128, total: call.args[1].i128 }));
  if (call.function_name === "propose_upgrade") fs.writeFileSync(ledger + "/pending", JSON.stringify({ not_before: Math.floor(Date.now() / 1000) + 604800, proposed_at: 1, wasm_hash: call.args[0].bytes }));
  account.sequence = envelope.tx.tx.seq_num;
  fs.writeFileSync(process.env.ACCOUNT, JSON.stringify(account));
  if (process.env.SEND) answer();
  process.exit(0);
}
process.stderr.write("the stand-in does not know: " + argv.join(" ") + "\\n");
process.exit(64);
`,
);
/** The owner account's three keys, and one that is not its own. */
const KEYS = { first: Keypair.random(), second: Keypair.random(), third: Keypair.random(), foreign: Keypair.random() };
type Who = keyof typeof KEYS;
const hintOf = (who: Who): string => KEYS[who].signatureHint().toString("hex");
const nameOf = (who: Who): string => `${KEYS[who].publicKey().slice(0, 6)}...${KEYS[who].publicKey().slice(-4)}`;
writeFileSync(join(home, "keys.json"), JSON.stringify({ "lumenia-owner": { seed: KEYS.first.rawSecretKey().toString("hex"), hint: hintOf("first") }, mallory: { seed: KEYS.foreign.rawSecretKey().toString("hex"), hint: hintOf("foreign") } }));
/** What Horizon says of the owner account: its keys, and the sequence number it is at. */
function account(sequence: string): void {
  writeFileSync(join(home, "account.json"), JSON.stringify({ sequence, thresholds: { low_threshold: 2, med_threshold: 2, high_threshold: 2 }, signers: (["second", "third", "first"] as const).map((who) => ({ key: KEYS[who].publicKey(), weight: 1 })) }));
}
account("7");
writeFileSync(
  join(bin, "curl"),
  `#!/usr/bin/env bash
case "$*" in
  *horizon.stellar.org/accounts/GPAYER*) if [ "\${PAYER_XLM}" = none ]; then echo '{"status":404}'; else printf '{"balances":[{"asset_type":"native","balance":"%s"}]}' "\${PAYER_XLM}"; fi ;;
  *horizon.stellar.org/accounts/*)
    n=$(cat "${join(home, "asked")}" 2>/dev/null || echo 0); echo $((n + 1)) >"${join(home, "asked")}"
    [ "\${HORIZON_AWAY_AT:-}" != $((n + 1)) ] || exit 22
    case "\${HORIZON_IS:-up}" in up) cat "${join(home, "account.json")}" ;; html) echo "<html>busy</html>" ;; *) exit 22 ;; esac ;;
  *horizon.stellar.org/transactions/*) last="\${*: -1}"; grep -q -x "\${last##*/}" "${join(ledger, "landed")}" 2>/dev/null || exit 22; printf '{"successful":true}' ;;
  *lumenia-sponsor-mainnet*/health) [ "\${HEALTH:-up}" = up ] || exit 22; printf '{"halt":{"halted":%s},"version":{"tag":"%s"}}' "\${HALTED:-false}" "\${TAG}" ;;
  *) exit 22 ;;
esac
`,
);
// The clipboard: what is copied is kept, and what is read back is what Laboratory would have put there: the
// things named in LAB, one after another, the last one again and again. `signs` is the copied text with the
// second key's signature added, `alone` the same with that signature only, `sends` the first with the page's own
// "Submit transaction" pressed after it, anything else a file.
writeFileSync(join(bin, "pbcopy"), `#!/usr/bin/env bash\ncat >"${join(home, "copied")}"\n`);
writeFileSync(join(home, "lab.cjs"), `const { createHash, createPrivateKey, sign } = require("node:crypto");
const envelope = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(join(home, "copied"))}, "utf8").slice(4));
const key = createPrivateKey({ key: Buffer.from("302e020100300506032b657004220420${KEYS.second.rawSecretKey().toString("hex")}", "hex"), format: "der", type: "pkcs8" });
if (process.argv[2] === "alone") envelope.tx.signatures = [];
envelope.tx.signatures.push({ hint: "${hintOf("second")}", signature: sign(null, createHash("sha256").update(JSON.stringify(envelope.tx.tx)).digest(), key).toString("hex") });
if (process.argv[2] === "sends") require("node:child_process").spawnSync(process.env.STELLAR, ["tx", "send"], { input: "XDR " + JSON.stringify(envelope) });
process.stdout.write("XDR " + JSON.stringify(envelope));
`);
// A pause is a moment here, whatever was asked for: what waits for a time has to read the clock again. After
// five seconds or more every node of the RPC has seen the last transaction, unless STAYS_BEHIND says otherwise.
writeFileSync(join(bin, "sleep"), `#!/bin/sh\n[ "$1" -lt 5 ] || [ -n "$STAYS_BEHIND" ] || rm -rf "${ledger}/before"\nexec /bin/sleep 0.05\n`);
writeFileSync(join(bin, "caffeinate"), `#!/bin/sh\necho "$*" >>"${join(home, "awake")}"\n`);
// `pnpm ... return-backfill`: what it prints, in its own columns, and where it was asked to write.
writeFileSync(join(bin, "pnpm"), `#!/usr/bin/env bash
echo "$*" >>"${join(home, "pnpm")}"
[ "\${BACKFILL:-}" != fails ] || { echo "return-backfill: fetch failed" >&2; exit 1; }
cat <<ROWS
return-backfill APPLY: mainnet, escrow C
  320 transactions read, 16 deposits into this escrow found
    \${BACKFILL:-listed}          3
    settled         13

  link (kind)                 expiry (UTC)          action           tx
  41a30aa8...70804c (drop)  2026-08-02 11:35      \${BACKFILL:-listed}           541c16ce75e1...
  a0086ff6...5d0f4c (drop)  2026-08-02 11:38      already-listed   63ffe0fa8af5...
  c01067e1...38fc40 (drop)  2026-08-02 11:38      \${BACKFILL:-listed}           a26279cd032a...
ROWS
`);
writeFileSync(join(bin, "pbpaste"), `#!/usr/bin/env bash
n=$(cat "${join(home, "reads")}" 2>/dev/null || echo 0); echo $((n + 1)) >"${join(home, "reads")}"
read -r -a things <<<"\${LAB}"
[ "$n" -lt "\${#things[@]}" ] || n=$((\${#things[@]} - 1))
case "\${things[$n]}" in signs | alone | sends) exec node "${join(home, "lab.cjs")}" "\${things[$n]}" ;; *) cat "\${things[$n]}" ;; esac
`);
for (const f of ["stellar", "curl", "pbcopy", "pbpaste", "sleep", "caffeinate", "pnpm"]) chmodSync(join(bin, f), 0o755);

/* ------------------------------ running it ------------------------------ */

function run(args: string[], env: Record<string, string> = {}, typed = ""): { code: number | null; out: string } {
  for (const f of ["reads", "asked"]) rmSync(join(home, f), { force: true });
  for (const f of readdirSync(ledger)) if (f.startsWith("count-")) rmSync(join(ledger, f));
  const r = spawnSync("bash", [join(repo, "ops/mainnet-owner.sh"), ...args], {
    cwd: home,
    encoding: "utf8",
    input: typed,
    env: { PATH: `${bin}:${process.env.PATH ?? ""}`, HOME: home, TMPDIR: process.env.TMPDIR ?? "/tmp", STELLAR: join(bin, "stellar"), LEDGER: ledger, KEYS: join(home, "keys.json"), ACCOUNT: join(home, "account.json"), TAG: TOLD, RUNS_020: sha(OLD), PAYER_IS: "lumenia-payer", PAYER_XLM: "75.0000000", LAB: "signs", ...env },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
const OUT = join(repo, "evidence/sow3/mainnet-owner");
const unsigned = (stage: string): string => join(OUT, `${stage}.unsigned.xdr`);
const INSTALL = "install_0.3.0__one_step__over_0.2.0_";
const digestOf = (envelope: { tx: { tx: unknown } }): Buffer => createHash("sha256").update(JSON.stringify(envelope.tx.tx)).digest();
const signatureOf = (who: Who, digest: Buffer): string =>
  signBytes(null, digest, createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), KEYS[who].rawSecretKey()]), format: "der", type: "pkcs8" })).toString("hex");
/** The envelope of a stage with these keys' signatures, as a file. `over` signs something else than this transaction on this network. */
function signed(stage: string, who: Who[], over?: Buffer): string {
  const envelope = JSON.parse(readFileSync(unsigned(stage), "utf8").slice(4)) as { tx: { tx: unknown; signatures: unknown[] } };
  envelope.tx.signatures = who.map((w) => ({ hint: hintOf(w), signature: signatureOf(w, over ?? digestOf(envelope)) }));
  const file = join(home, `signed-${who.join("-") || "nobody"}${over ? "-elsewhere" : ""}.xdr`);
  writeFileSync(file, `XDR ${JSON.stringify(envelope)}`);
  return file;
}
const sent = (): string => (existsSync(join(ledger, "sent")) ? readFileSync(join(ledger, "sent"), "utf8") : "");

try {
  console.log("building what is to be signed");
  let r = run(["install-030"], { SIMULATE: "fails" });
  check("a refused simulation ends the stage", r.code === 1 && r.out.includes("nothing to sign"), r.out);
  check("...and leaves no file that looks like an envelope", !readdirSync(OUT).some((f) => f.includes("unsigned")), readdirSync(OUT).join(" "));
  r = run(["sign"]);
  check("signing before anything was built says so", r.code === 1 && r.out.includes("there is nothing to sign"), r.out);
  r = run(["install-030"], { BUILD: "fails" });
  check("a call that cannot be built ends the stage too", r.code === 1 && !readdirSync(OUT).some((f) => f.includes("unsigned")), r.out);
  r = run(["install-030"]);
  check("a good one is written down with its hash", r.code === 0 && statSync(unsigned(INSTALL)).size > 0 && statSync(`${unsigned(INSTALL)}.hash`).size === 65, r.out);

  console.log("\nwho signed it");
  r = run(["check", unsigned(INSTALL)]);
  check("nobody", r.code === 1 && r.out.includes("nobody has signed it yet"), r.out);
  r = run(["check", signed(INSTALL, ["first"])]);
  check("one key only, which Laboratory calls complete", r.code === 1 && r.out.includes(`signed by ${nameOf("first")} only`), r.out);
  r = run(["check", signed(INSTALL, ["first", "first"])]);
  check("the same key twice (the phone holds the first key as well)", r.code === 1 && r.out.includes(`signed twice with the same key, ${nameOf("first")}`), r.out);
  r = run(["check", signed(INSTALL, ["first", "foreign"])]);
  check("a key that is not the owner's", r.code === 1 && r.out.includes("not one of the owner account") && r.out.includes(hintOf("foreign")), r.out);
  r = run(["check", signed(INSTALL, ["first", "second", "third"])]);
  check("three keys, one more than the network takes", r.code === 1 && r.out.includes("Two are enough"), r.out);
  for (const other of ["second", "third"] as const) {
    r = run(["check", signed(INSTALL, ["first", other])]);
    check(`the first key and the ${other}`, r.code === 0 && r.out.includes("ready:") && r.out.includes("upgrade"), r.out);
  }
  r = run(["check", signed(INSTALL, ["third", "second"])]);
  check("any two of the three will do", r.code === 0, r.out);
  r = run(["check", signed(INSTALL, ["first", "second"], createHash("sha256").update("the same transaction on testnet").digest())]);
  check("two keys that signed for another network: the hints are right and the signatures are not", r.code === 1 && r.out.includes("not valid on mainnet"), r.out);
  account("8");
  r = run(["check", signed(INSTALL, ["first", "second"])]);
  check("an envelope whose sequence number is used: sent already, or overtaken", r.code === 1 && r.out.includes("its sequence number is used"), r.out);
  account("6");
  r = run(["check", signed(INSTALL, ["first", "second"])]);
  check("Horizon one transaction behind: not ready, and the file is not blamed", r.code === 1 && r.out.includes("has not seen the last transaction") && r.out.includes("Nothing is wrong with the file"), r.out);
  account("7");
  for (const state of ["down", "html"]) {
    r = run(["check", signed(INSTALL, ["first", "second"])], { HORIZON_IS: state });
    check(`Horizon ${state === "down" ? "is down" : "answers with a page"}: not ready, and the file is not blamed`, r.code === 1 && r.out.includes("Nothing is wrong with the file") && !r.out.includes("Traceback"), r.out);
  }

  console.log("\nwhat kind of file it is");
  const json = join(home, "from-the-json-box.txt");
  writeFileSync(json, readFileSync(signed(INSTALL, ["first", "second"]), "utf8").slice(4));
  r = run(["check", json]);
  check("JSON copied from Laboratory instead of XDR", r.code === 1 && r.out.includes("from JSON to XDR"), r.out);
  writeFileSync(json, "pbpaste > iki.xdr    # the next command of the list");
  r = run(["check", json]);
  check("a command that was copied over the signature: shown, so the mistake is seen", r.code === 1 && r.out.includes("It starts with:") && r.out.includes("pbpaste > iki.xdr"), r.out);
  writeFileSync(json, "");
  r = run(["check", json]);
  check("an empty file", r.code === 1 && r.out.includes("not a transaction envelope"), r.out);
  const other = signed(INSTALL, ["first", "second"]);
  writeFileSync(other, readFileSync(other, "utf8").replace('"seq_num":"8"', '"seq_num":"9"'));
  r = run(["check", other]);
  check("a transaction this script did not build", r.code === 1 && r.out.includes("not built by this script"), r.out);

  console.log("\nis the Worker ready for new code");
  const two = signed(INSTALL, ["first", "second"]);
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
  r = run(["send", signed(INSTALL, ["first"])], {}, "MAINNET\n");
  check("an envelope that is not ready is not sent, whatever is typed", r.code === 1 && sent() === "", r.out);
  r = run(["send", two], { TAG: UNTOLD }, "MAINNET\n");
  check("an install the Worker was not told about is not sent", r.code === 1 && sent() === "", r.out);
  r = run(["send", two], {}, "yes\n");
  check("without the word nothing is sent", r.code === 1 && sent() === "", r.out);
  r = run(["send", two], {}, "q\n");
  check("q stops it", r.code === 1 && r.out.includes("stopped; nothing was sent") && sent() === "", r.out);
  r = run(["send", two], { SEND: "transaction submission timeout" }, "MAINNET\n");
  check("an answer that did not come says what to read first, and how to go on", r.code === 1 && r.out.includes("status' says so") && r.out.includes("next' again") && r.out.includes(`send ${two}'`) && r.out.includes("TxBadSeq"), r.out);
  r = run(["send", two], {}, "MAINNET\n");
  check("a good one is sent once, and the code is read back", r.code === 0 && sent() === "upgrade\n" && r.out.includes(`the escrow runs ${sha(V3).slice(0, 12)}`) && r.out.includes("for the mainnet Worker's next deploy: LUMENDROP_WASM_HASH"), r.out);
  const log = readFileSync(join(repo, "evidence/sow3/mainnet-owner.md"), "utf8");
  check("the log has the failure and the success, each with its transaction", /FAILED: transaction submission timeout/.test(log) && !log.includes("/somebody/") && /\| signed elsewhere \| `[0-9a-f]{64}` \| ok \|/.test(log), log);
  check("...and each was written down before it left, so an interrupted wait leaves a trace", (log.match(/sent, waiting for the ledger/g) ?? []).length === 2, log);
  check("...and after the install the escrow's own answers are written down: nothing pending, the owner unchanged", /\| read back after the install \| none \(read\) \| `ledger 66200000, no transaction` \| runs [0-9a-f]{12}\.\.\., pending_upgrade null, get_owner GBHB3NAY2ADZ3XAGJNO6UN6GWT2D3PC4DXEQ2SVBGPIX6N6RS4PRBUK2: nothing pending, the owner unchanged \|/.test(log) && r.out.includes("read back: pending_upgrade null"), log);

  console.log("\nthe proposal after it");
  r = run(["propose", "0.4.0"]);
  check("is built", r.code === 0 && existsSync(unsigned("propose_0.4.0")), r.out);
  r = run(["check", signed("propose_0.4.0", ["first", "third"])], { HEALTH: "down" });
  check("needs two keys and no word from the Worker: it changes no code yet", r.code === 0 && r.out.includes("propose_upgrade") && r.out.includes(sha(V4).slice(0, 12)), r.out);
  r = run(["check", two]);
  check("the install's own envelope is still known by its name", r.out.includes(INSTALL), r.out);

  console.log("\nboth signatures in one go");
  r = run(["sign", join(OUT, `${INSTALL}.unsigned.xdr`)]);
  check("an envelope that was sent already is refused before anybody goes to the browser", r.code === 1 && r.out.includes("its sequence number is used") && !r.out.includes("lab.stellar.org") && !r.out.includes("the first signature") && !existsSync(join(OUT, `${INSTALL}.one.xdr`)), r.out);
  writeFileSync(join(home, "a-command"), "ops/mainnet-owner.sh check iki.xdr");
  const halves = signed("propose_0.4.0", ["first"]);
  r = run(["sign"], { LAB: `${join(home, "a-command")} ${halves} ${two} signs` }, "\n\n\n\n\n\nMAINNET\n");
  check("it signs, waits, refuses what is not the signature, waits again, and sends, whatever Enter is pressed in between", r.code === 0 && sent() === "upgrade\npropose_upgrade\n" && r.out.split("not ready. The text with the first signature is on the clipboard again").length === 4, r.out);
  check("...a tab that still holds the last transaction is called that", r.out.includes(`that is ${INSTALL}, and this is about propose_0.4.0: the tab still holds the last transaction`), r.out);
  const copied = JSON.parse(readFileSync(join(home, "copied"), "utf8").slice(4)) as { tx: { signatures: Array<{ hint: string }> } };
  check("what it put on the clipboard is the newest envelope with the first key's signature", copied.tx.signatures.length === 1 && copied.tx.signatures[0]!.hint === hintOf("first"));
  check("it says what the page must show, who signs there, and not to press the page's own button", r.out.includes(`It must show\n          propose_upgrade and ${sha(V4).slice(0, 8)}\n`) && r.out.includes(`has to be\n          ${nameOf("second")} or ${nameOf("third")}\n`) && r.out.includes('Do NOT press "Submit transaction"') && r.out.includes("in a NEW tab"), r.out);
  run(["pause"]);
  rmSync(join(home, "copied"));
  r = run(["sign"], { OWNER_KEY: "mallory" });
  check("a first key that is not the owner's is found out here, not in the browser", r.code === 1 && r.out.includes("not one of the owner account") && !r.out.includes("lab.stellar.org") && !existsSync(join(home, "copied")), r.out);
  r = run(["sign"], { HORIZON_IS: "down" });
  check("a Horizon that stays away ends it, with nothing on the clipboard", r.code === 1 && r.out.includes("Nothing is wrong with the file") && !existsSync(join(home, "copied")), r.out);
  r = run(["sign"], {}, "q\n");
  check("q stops it, with nothing sent", r.code === 1 && r.out.includes("stopped; nothing was sent") && sent() === "upgrade\npropose_upgrade\n", r.out);
  const secret = KEYS.third.secret();
  writeFileSync(join(home, "a-secret"), `${secret}\n`);
  writeFileSync(join(home, "a-phrase"), "illness spike retreat truth genius clock brain pass fit cave bargain toe");
  r = run(["sign"], { LAB: `${join(home, "a-secret")} ${join(home, "a-phrase")}` }, "\n\nq\n");
  const kept = readdirSync(OUT).filter((f) => f.includes(".xdr")).map((f) => readFileSync(join(OUT, f), "utf8")).join(" ");
  check("a secret key or a seed phrase on the clipboard is not shown, not kept, and gone from there", r.code === 1 && r.out.split("SECRET KEY or a seed phrase").length === 3 && !r.out.includes(secret.slice(0, 12)) && !r.out.includes("illness") && !kept.includes(secret) && !kept.includes("illness") && readFileSync(join(home, "copied"), "utf8").startsWith("XDR "), r.out);
  r = run(["sign"], { HORIZON_AWAY_AT: "3" }, "\n\nq\n");
  check("a Horizon that is away for a moment sends nobody back to Laboratory", r.out.includes("nothing to do in Laboratory: press Enter again in a minute") && !r.out.includes("not ready.") && r.out.includes("About to: send the signed envelope"), r.out);
  check("...and q at the last question keeps both signatures, and says how to send them", r.code === 1 && r.out.includes("Both signatures are kept; to send it later:") && existsSync(join(OUT, "pause.signed.xdr")) && sent() === "upgrade\npropose_upgrade\n", r.out);
  r = run(["sign"], { SEND: "TxBadAuth" }, "MAINNET\n");
  check("run again it needs no browser, and a signature the network refuses is not kept", r.code === 1 && r.out.includes("are here from before") && !r.out.includes("lab.stellar.org") && !existsSync(join(OUT, "pause.signed.xdr")), r.out);
  r = run(["sign"], { LAB: "alone", SEND: "timeout" }, "\nMAİNNET\n");
  check("a wallet that hands back its own signature alone: the first one is put beside it", r.code === 1 && r.out.includes(`signed by ${nameOf("first")} and ${nameOf("second")}`) && r.out.includes("FAILED"), r.out);
  r = run(["sign"], {}, "mainnet\n");
  check("after an answer that was lost, the same two signatures are sent again", r.code === 0 && !r.out.includes("lab.stellar.org") && sent() === "upgrade\npropose_upgrade\npause\n", r.out);
  run(["unpause"]);
  r = run(["sign"], { OWNER_KEY: "nobody" });
  check("a first key that is not on this machine ends it", r.code === 1 && r.out.includes("nobody could not sign it"), r.out);
  r = run(["pause"], { OWNER_KEYS: "lumenia-owner lumenia-owner" }, "MAINNET\n");
  check("two names for one key sign nothing that goes out", r.code === 1 && r.out.includes("signed twice with the same key") && sent() === "upgrade\npropose_upgrade\npause\n", r.out);

  console.log("\nwhat `status` says");
  r = run(["status"]);
  check("the owner, the code and the proposal", r.code === 0 && r.out.includes(`installed code ${sha(V3)}`) && r.out.includes(`"wasm_hash":"${sha(V4)}"`) && r.out.includes("owner thresholds"), r.out);
  r = run(["status"], { HORIZON_IS: "html" });
  check("a Horizon that is away hides only what Horizon knows", r.code === 0 && r.out.includes("Horizon does not answer just now") && r.out.includes(`installed code ${sha(V3)}`) && !r.out.includes("Traceback"), r.out);
  r = run(["status"], { RPC: "down" });
  check("an RPC that is away is never read as 0.2.0", r.code === 1 && r.out.includes("says nothing about it") && !r.out.includes("0.2.0"), r.out);
  r = run(["refusals"], { RPC: "down" });
  check("nor as nothing being proposed", r.code === 1 && !r.out.includes("nothing is pending"), r.out);

  console.log("\nthe next step, whatever it is");
  const fresh = (): void => {
    for (const f of readdirSync(ledger)) rmSync(join(ledger, f), { recursive: true });
    for (const f of readdirSync(OUT)) if (f.includes(".xdr")) rmSync(join(OUT, f));
    rmSync(join(home, "copied"), { force: true });
    account("7");
  };
  fresh();
  r = run(["next"], { TAG: UNTOLD }, "MAINNET\n");
  check("a Worker that was not told stops it before anything is paid for", r.code === 1 && r.out.includes("would halt the sponsor") && sent() === "", r.out);
  r = run(["next"], { PAYER_IS: "somebody-else" });
  check("no payer yet: the two lines that make one", r.code === 1 && r.out.includes("stellar keys generate lumenia-payer --network mainnet") && r.out.includes("75 XLM") && sent() === "", r.out);
  r = run(["next"], { PAYER_XLM: "none" });
  check("a payer nobody has sent anything to", r.code === 1 && r.out.includes("holds 0 XLM and this needs 65.3") && sent() === "", r.out);
  r = run(["next"], { PAYER_XLM: "65.0" });
  check("a payer with too little, with the sum by simulation", r.code === 1 && r.out.includes("holds 65.0 XLM and this needs 65.3") && r.out.includes("GPAYER") && sent() === "", r.out);
  r = run(["next"], {}, "no\n");
  check("without the word nothing is uploaded", r.code === 1 && sent() === "", r.out);
  r = run(["next"], { RPC: "down" });
  check("an RPC that is away is not read as 'nothing installed'", r.code === 1 && r.out.includes("run this again in a minute") && sent() === "", r.out);
  r = run(["next"], {}, "MAINNET\nq\n");
  check("stopped at the first signature: both files are on the ledger and nothing is installed", r.code === 1 && sent() === "upload by lumenia-payer\nupload by lumenia-payer\n" && r.out.includes("stopped; nothing was sent"), r.out);
  const mark = readFileSync(join(repo, "evidence/sow3/mainnet-owner.md"), "utf8").length;
  r = run(["next"], { PAYER_XLM: "1.0" }, "\nMAINNET\n\nMAINNET\n");
  const evening = "upload by lumenia-payer\nupload by lumenia-payer\nupgrade\npropose_upgrade\n";
  check("run again it pays for nothing twice, installs 0.3.0 and proposes 0.4.0, with two signatures each", r.code === 0 && sent() === evening && existsSync(join(ledger, "pending")), r.out);
  check("...shows the three refusals, and says when to come back", ["#15", "#16", "#13"].every((n) => r.out.includes(n)) && !r.out.includes("UNEXPECTED") && r.out.includes("It can be installed from 20"), r.out);
  const told = readFileSync(join(repo, "evidence/sow3/mainnet-owner.md"), "utf8");
  check("...with every step in the log, each written down before it left", (told.match(/\| none \(simulated\) \| `ledger 66200000, no transaction` \| refused, as it must be/g) ?? []).length === 3 && /\| upload 0\.3\.0 \| lumenia-payer \(payer\) \| `wasm [0-9a-f]{64}` \| sent, waiting for the ledger \|/.test(told) && /\| lumenia-owner here, the second key in Laboratory \| `[0-9a-f]{64}` \| ok \|/.test(told) && /\| upload 0\.4\.0 \| lumenia-payer \(payer\) \|/.test(told), told);
  check("...and the 0.3.0 install is read back before the proposal: nothing pending, the owner unchanged", (told.slice(mark).match(/\| read back after the install \| none \(read\) \| `ledger 66200000, no transaction` \| runs [0-9a-f]{12}\.\.\., pending_upgrade null, get_owner GBHB3NAY[A-Z2-7]{48}: nothing pending, the owner unchanged \|/g) ?? []).length === 1 && told.slice(mark).indexOf("read back after the install") < told.slice(mark).lastIndexOf("propose"), told);
  r = run(["next"]);
  check("before the notice has run there is nothing to do, and it says so", r.code === 0 && r.out.includes("Nothing to do until then") && sent() === evening, r.out);
  const waiting = JSON.parse(readFileSync(join(ledger, "pending"), "utf8")) as { not_before: number; wasm_hash: string };
  writeFileSync(join(ledger, "pending"), JSON.stringify({ ...waiting, not_before: 1 }));
  r = run(["next"], {}, "\nMAINNET\n");
  check("after it, a Worker that does not expect 0.4.0 stops it before anybody signs", r.code === 1 && r.out.includes("would halt the sponsor") && !r.out.includes("the first signature") && sent() === evening, r.out);
  settings(sha(V4));
  const V4_TOLD = { TAG: git("rev-parse", "--short", "HEAD") };
  const RECORD = join(repo, "evidence/sow3/mainnet-owner.md");
  const logged = (): string => (existsSync(RECORD) ? readFileSync(RECORD, "utf8") : "");
  writeFileSync(join(ledger, "pending"), JSON.stringify({ ...waiting, not_before: Math.floor(Date.now() / 1000) + 3600 }));
  r = run(["next"], V4_TOLD);
  check("an hour before the notice has run it does not wait", r.code === 0 && r.out.includes("Nothing to do until then") && sent() === evening, r.out);
  const open = Math.floor(Date.now() / 1000) + 6;
  writeFileSync(join(ledger, "pending"), JSON.stringify({ ...waiting, not_before: open - 15 }));
  rmSync(join(home, "awake"), { force: true });
  r = run(["next"], { ...V4_TOLD, OWNER_IS: "GSOMEBODYELSE" }, "\nMAINNET\n\nq\n");
  check("it waits by the clock on the wall, however short its pauses turn out, and keeps the computer awake", Date.now() / 1000 >= open && /^-di -w \d+\n$/.test(readFileSync(join(home, "awake"), "utf8")), r.out);
  check("in the last minutes it does, for the ledger's clock too; then a Worker that expects 0.4.0 lets it be installed", r.out.includes("Waiting for that; leave this open") && r.out.includes("press nothing, and keep the lid open") && sent() === `${evening}upgrade\n` && r.out.includes("== The escrow runs 0.4.0. Next, and last: its first limits, 5 USDC for one link and 50 USDC in the whole escrow"), r.out);
  check("...and an owner that is not the one it was written for is said and written down, not passed over", r.out.includes("get_owner GSOMEBODYELSE (NOT as expected") && logged().includes("get_owner GSOMEBODYELSE: NOT as expected"), r.out);

  console.log("\nthe first limits, in the same run");
  check("they are signed by two keys like everything else, and q leaves them unsent", r.code === 1 && r.out.includes("It must show\n          lower_limits, 50000000 (5 USDC) and 500000000 (50 USDC)\n") && r.out.includes("call:       lower_limits 50000000 (5 USDC) and 500000000 (50 USDC)\n") && r.out.includes("stopped; nothing was sent. Both signatures are kept") && !existsSync(join(ledger, "limits")), r.out);
  r = run(["limits-refusal"], V4_TOLD);
  check("before they are in force there is no refusal to write down", r.code === 1 && r.out.includes("no limits in force") && !logged().includes("a link of"), r.out);
  for (const [wrong, why] of [["five 50", "not an amount: five"], ["5", "both in USDC"], ["5 50 1", "not an amount: 50 1"], ["50 5", "50 for one link is more than 5 in the whole escrow"]] as const) {
    r = run(["next"], { ...V4_TOLD, LIMITS: wrong }, "\nMAINNET\n");
    check(`"${wrong}" are not two amounts in the right order, and nothing is built with them`, r.code !== 0 && r.out.includes(why) && sent() === `${evening}upgrade\n`, r.out);
  }
  r = run(["next"], { ...V4_TOLD, LIMITS: "2.5 40" }, "\nq\n");
  const others = JSON.parse(readFileSync(unsigned("limits-lower_2.5_per_link__40_in_escrow"), "utf8").slice(4)) as { tx: { tx: { operations: Array<{ body: { invoke_host_function: { host_function: { invoke_contract: { args: unknown[] } } } } }> } } };
  check("other numbers are taken when they are given", JSON.stringify(others.tx.tx.operations[0]!.body.invoke_host_function.host_function.invoke_contract.args.slice(0, 2)) === '[{"i128":"25000000"},{"i128":"400000000"}]' && r.out.includes("2.5 USDC for one link and 40 USDC in the whole escrow"), r.out);
  r = run(["next"], { ...V4_TOLD, TAKES_ALL: "1" }, "MAINNET\n");
  const whole = `${evening}upgrade\nlower_limits\n`;
  check("run again, the kept signatures are sent; an escrow that takes a link over its limit is not called done", r.code === 1 && r.out.includes("are here from before") && sent() === whole && r.out.includes("UNEXPECTED: ACCEPTED") && !r.out.includes("== Done"), r.out);
  r = run(["next"], { ...V4_TOLD, RPC: "down" });
  check("nor is one that does not answer", r.code === 1 && r.out.includes("run this again in a minute") && !r.out.includes("== Done"), r.out);
  const LISTED = "| list the links older than the sponsor's list |";
  r = run(["next"], { ...V4_TOLD, BACKFILL: "fails" });
  check("the next run writes down the limits and the refusal, and is done", r.code === 0 && sent() === whole && r.out.includes("== Done. Nothing is left to sign") && /\| read back the limits \| none \(read\) \| `ledger 66200000, no transaction` \| 5 USDC for one link \(50000000 units\), 50 USDC in the whole escrow \(500000000 units\) \|/.test(logged()) && /\| refusal: a link of 50000001 units, one over the limit of 50000000 \(7 decimals\) \| none \(simulated\) \| `ledger 66200000, no transaction` \| refused, as it must be: Error\(Contract, #17\) \|/.test(logged()), r.out);
  check("...also when the links from before the sponsor's list could not be put on it, which it says", r.out.includes("fetch failed") && r.out.includes("not on the list yet. Nothing is lost") && r.out.includes("next' once more in a few minutes, for the old links") && !logged().includes(LISTED), r.out);
  r = run(["next"], { ...V4_TOLD, BACKFILL: "unread" });
  check("a link the escrow did not answer for is not passed over", r.code === 0 && r.out.includes("could not be read from the escrow") && !logged().includes(LISTED), r.out);
  r = run(["next"], V4_TOLD);
  const asked = readFileSync(join(home, "pnpm"), "utf8").trim().split("\n");
  check("the next run lists them, in the store of both Workers, and writes down which are on it", r.code === 0 && asked.length === 3 && /^--silent -C \S+\/repo\/apps\/sponsor return-backfill --network mainnet --store \.dev\.vars --apply$/.test(asked[2]!) && logged().includes(`${LISTED} none (the sponsor's store) | \`no transaction\` | on it now: 41a30aa8...70804c, a0086ff6...5d0f4c, c01067e1...38fc40 |`), `${r.out}\n${asked.join("\n")}`);
  const finished = logged();
  r = run(["next"], V4_TOLD);
  check("and after that it has nothing to do and writes nothing", r.code === 0 && r.out.includes("== Done") && logged() === finished && sent() === whole && readFileSync(join(home, "pnpm"), "utf8").trim().split("\n").length === 3, r.out);
  r = run(["next"], { ...V4_TOLD, LIMITS: "2 20" });
  check("other limits, asked for when there are some already, are not passed over in silence", r.code === 0 && r.out.includes("has its limits: 5 USDC for one link, 50 USDC in the whole escrow") && r.out.includes("NOT the 2 and 20 of this run") && r.out.includes("limits-lower PER_LINK TOTAL'") && logged() === finished && sent() === whole, r.out);
  r = run(["limits-refusal"], V4_TOLD);
  check("the refusal can still be asked for by itself", r.code === 0 && r.out.includes("Error(Contract, #17)") && logged().length > finished.length, r.out);
  fresh();
  rmSync(join(repo, "evidence/sow3/mainnet-owner.md"));
  writeFileSync(join(ledger, "installed"), V3);
  writeFileSync(join(ledger, "pending"), JSON.stringify({ not_before: 1, proposed_at: 1, wasm_hash: sha(V4) }));
  r = run(["next"], V4_TOLD, "\nMAINNET\n\nMAINNET\n");
  check("the whole of that night in one go: two rounds of two signatures, and every line of the record", r.code === 0 && sent() === "upgrade\nlower_limits\n" && r.out.includes("== Done") && ["install_0.4.0", "read back after the install", "limits-lower_5_per_link__50_in_escrow", "read back the limits", "refusal: a link of", "list the links older than the sponsor's list"].every((stage) => logged().includes(`| ${stage}`)) && !logged().includes("UNEXPECTED") && !logged().includes("FAILED"), `${r.out}\n${logged()}`);
  check("its last lines name every mail of the night, so that none of them looks like an alarm", ["upgraded", "limits_lowered", "re-pin the Worker", "overdue"].every((mail) => r.out.slice(r.out.indexOf("== Done")).includes(mail)), r.out);

  console.log("\nan answer that comes late, or not at all, on that night");
  const night = (env: Record<string, string>): string[] => {
    fresh();
    rmSync(join(repo, "evidence/sow3/mainnet-owner.md"), { force: true });
    writeFileSync(join(ledger, "installed"), V3);
    writeFileSync(join(ledger, "pending"), JSON.stringify({ not_before: 1, proposed_at: 1, wasm_hash: sha(V4) }));
    r = run(["next"], { ...V4_TOLD, ...env }, "\nMAINNET\n\nMAINNET\n\nMAINNET\n");
    return logged().split("\n").filter((row) => /UNEXPECTED|NOT as expected|no answer/.test(row));
  };
  for (const [what, env] of [
    ["the proposal, asked for right after the install", { LATE: "pending_upgrade:2" }],
    ["the limits, asked for right after the install", { LATE: "limits:1" }],
    ["the owner's sequence number, right after the install", { LATE: "build-lower_limits:1" }],
    ["the limits, asked for right after they were set", { LATE: "limits:2" }],
    ["the link over the limit, right after they were set", { LATE: "limits:2 limits:3 limits:4 simulate-deposit:1" }],
  ] as const) {
    const wrong = night(env);
    check(`late, ${what}: two rounds of signatures, and nothing wrong in the record`, r.code === 0 && r.out.includes("== Done") && sent() === "upgrade\nlower_limits\n" && wrong.length === 0, `${wrong.join("\n")}\n${r.out}`);
  }
  night({});
  const times = (name: string): number => Number(readFileSync(join(ledger, `count-${name}`), "utf8"));
  const single = ["code", "limits", "simulate-deposit"].flatMap((name) => Array.from({ length: times(name) }, (_, i) => `${name}:${i + 1}`));
  const misled = single.filter((one) => {
    const wrong = night({ LATE: one, STAYS_BEHIND: "1" });
    return r.code !== 0 || !r.out.includes("== Done") || sent() !== "upgrade\nlower_limits\n" || wrong.length > 0;
  });
  check(`any one of the ${single.length} answers about the code, the limits and the refusal from a node that stays behind: no third round, no wrong row`, single.length > 6 && misled.length === 0, misled.join(" "));
  for (const [what, env] of [
    ["the first two questions of the night", { LOST: "code:1 pending_upgrade:1" }],
    ["the read-back", { LOST: "pending_upgrade:2 get_owner:1" }],
    ["the limits before they are built", { LOST: "limits:1 build-lower_limits:1" }],
    ["the link over the limit", { LOST: "build-deposit:1 simulate-deposit:1" }],
  ] as const) {
    const wrong = night(env);
    check(`lost, ${what}: asked again, and nothing wrong in the record`, r.code === 0 && r.out.includes("== Done") && sent() === "upgrade\nlower_limits\n" && wrong.length === 0, `${wrong.join("\n")}\n${r.out}`);
  }
  const silent = night({ LOST: "simulate-deposit:always" });
  check("an answer that never comes is written down as that, without the CLI's note about a private folder", r.code === 1 && silent.length === 1 && silent[0]!.includes("UNEXPECTED: no answer: status code 429") && !logged().includes("/somebody/") && !r.out.includes("/somebody/"), `${silent.join("\n")}\n${r.out}`);
  r = run(["next"], V4_TOLD);
  check("...and the next run writes the refusal down", r.code === 0 && r.out.includes("== Done") && /refusal: a link of .*refused, as it must be/.test(logged()), r.out);
  check("between the two rounds it says what the mail about the install is", (night({}), r.out.indexOf("It was: do nothing") > 0 && r.out.indexOf("It was: do nothing") < r.out.indexOf("Next, and last: its first limits")), r.out);

  console.log("\na night that is cut off, or goes another way");
  const LATER = (stage: string): RegExp => new RegExp(`\\| ${stage.replace(/\./g, "\\.")} \\| two of the owner's keys \\| \`[0-9a-f]{64}\` \\| ok, read from the ledger by a later run \\|`, "g");
  const BACK = /\| read back after the install \| none \(read\) \| `ledger 66200000, no transaction` \| runs [0-9a-f]{12}\.\.\., pending_upgrade null, get_owner GBHB3NAY[A-Z2-7]{48}: nothing pending, the owner unchanged \|/g;
  const byPage = (stage: string): RegExp => new RegExp(`\\| ${stage.replace(/\./g, "\\.")} \\| lumenia-owner here, the second key in Laboratory \\| \`[0-9a-f]{64}\` \\| ok, submitted in Laboratory \\|`, "g");
  fresh();
  rmSync(RECORD, { force: true });
  writeFileSync(join(ledger, "installed"), V3);
  writeFileSync(join(ledger, "pending"), JSON.stringify({ not_before: 1, proposed_at: 1, wasm_hash: sha(V4) }));
  r = run(["next"], { ...V4_TOLD, LAB: "sends" }, "\n\n");
  check("the page's own Submit button, pressed after signing, in both rounds: nothing is asked for twice, and it is done", r.code === 0 && r.out.includes("== Done") && sent() === "upgrade\nlower_limits\n" && !r.out.includes("not ready.") && !r.out.includes("Type MAINNET"), r.out);
  check("...with both in the record, and the escrow read back", ["install_0.4.0", "limits-lower_5_per_link__50_in_escrow"].every((stage) => (logged().match(byPage(stage)) ?? []).length === 1) && (logged().match(BACK) ?? []).length === 1 && !/FAILED|UNEXPECTED|NOT as expected/.test(logged()), logged());
  night({ SEND: "transaction submission failed: Some(TransactionResult { fee_charged: 0, result: TxBadSeq, ext: V0 })", LANDS: "1" });
  check("pressed after the text was copied: the network calls the number wrong here", r.code === 1 && sent() === "upgrade\n" && /\| install_0\.4\.0 \|.*FAILED: .*TxBadSeq/.test(logged()), logged());
  r = run(["next"], V4_TOLD, "\nMAINNET\n");
  check("...and the next run writes the install down and goes on with the limits", r.code === 0 && r.out.includes("== Done") && sent() === "upgrade\nlower_limits\n" && (logged().match(LATER("install_0.4.0")) ?? []).length === 1 && (logged().match(BACK) ?? []).length === 1, `${logged()}\n${r.out}`);
  r = run(["status"], V4_TOLD);
  check("`status` says which limits are in force", r.code === 0 && r.out.includes('limits {"per_link":"50000000","total":"500000000"}'), r.out);
  night({ SEND: "transaction submission timeout", LANDS: "1" });
  check("it landed and the answer was lost: the record says that it failed", r.code === 1 && sent() === "upgrade\n" && /\| install_0\.4\.0 \|.*FAILED: transaction submission timeout/.test(logged()), logged());
  r = run(["next"], V4_TOLD, "\nMAINNET\n");
  check("...until the next run, which asks the ledger and writes down what it says", r.code === 0 && sent() === "upgrade\nlower_limits\n" && (logged().match(LATER("install_0.4.0")) ?? []).length === 1 && (logged().match(BACK) ?? []).length === 1, `${logged()}\n${r.out}`);
  const settled = logged();
  r = run(["next"], V4_TOLD);
  check("...once", r.code === 0 && logged() === settled, logged());
  const halfway = (env: Record<string, string>): void => {
    fresh();
    rmSync(join(repo, "evidence/sow3/mainnet-owner.md"), { force: true });
    writeFileSync(join(ledger, "installed"), V4);
    writeFileSync(join(ledger, "rent"), "58823");
    r = run(["next"], { ...V4_TOLD, ...env }, "\nMAINNET\n");
  };
  halfway({ SEND: "transaction submission timeout" });
  const pairOf = join(OUT, "limits-lower_5_per_link__50_in_escrow.signed.xdr");
  check("a send without an answer that did not land keeps both signatures", r.code === 1 && sent() === "" && existsSync(pairOf), r.out);
  r = run(["next"], { ...V4_TOLD, HORIZON_AWAY_AT: "1" }, "MAINNET\n");
  check("...and the next run sends that pair, although the rent and with it the hash would be another one today", r.code === 0 && sent() === "lower_limits\n" && r.out.includes("are here from before") && !r.out.includes("lab.stellar.org") && Number(readFileSync(join(ledger, "rent"), "utf8")) === 58822, `${readFileSync(join(ledger, "rent"), "utf8")} ${r.out}`);
  halfway({ SEND: "transaction submission timeout" });
  r = run(["next"], { ...V4_TOLD, HORIZON_IS: "down" }, "MAINNET\n");
  check("...a Horizon that stays away does not cost the pair", r.code === 1 && sent() === "" && existsSync(pairOf) && r.out.includes("both signatures of this are kept") && !r.out.includes("lab.stellar.org"), r.out);
  for (const [what, result] of [["a bid that was too low for that minute", "TxInsufficientFee"], ["a node that is behind and calls the number wrong", "TxBadSeq"]] as const) {
    halfway({ SEND: `transaction submission failed: Some(TransactionResult { fee_charged: 0, result: ${result}, ext: V0 })` });
    check(`${what} keeps them too`, r.code === 1 && existsSync(pairOf), r.out);
  }
  halfway({ SEND: "transaction submission failed: Some(TransactionResult { fee_charged: 0, result: TxSorobanInvalid, ext: V0 })" });
  check("what the network itself refuses is not kept: it would be refused again", r.code === 1 && !existsSync(pairOf), r.out);
  r = run(["next"], V4_TOLD, "\nMAINNET\n");
  check("...and the next run asks for new signatures", r.code === 0 && r.out.includes("lab.stellar.org") && sent() === "lower_limits\n" && r.out.includes("== Done"), r.out);

  fresh();
  writeFileSync(join(ledger, "installed"), V3);
  writeFileSync(join(ledger, "pending"), JSON.stringify({ not_before: 1, proposed_at: 1, wasm_hash: sha("somebody's code") }));
  r = run(["next"]);
  check("somebody else's proposal is not walked past", r.code === 1 && r.out.includes("something else is proposed") && r.out.includes("cancel") && sent() === "", r.out);
  writeFileSync(join(ledger, "installed"), "somebody's code");
  r = run(["next"]);
  check("nor is code that nobody here knows", r.code === 1 && r.out.includes("does not know") && sent() === "", r.out);
} finally {
  rmSync(home, { recursive: true, force: true });
}

console.log(`\n${fail === 0 ? "PASS" : "FAIL"}: ${pass}/${pass + fail} checks passed`);
process.exit(fail === 0 ? 0 : 1);
