/**
 * Prepares the canary's two accounts (ops/monitor/second-watcher/README.md, "Canary accounts").
 * The canary itself (cli/canary.ts) creates nothing: both accounts must exist, hold a USDC
 * trustline to the issuer the sponsor's /health names, and one of them must hold the cent.
 *
 *   canary-setup --network testnet --dir DIR
 *       makes the two key files if they are missing, funds each new account from friendbot, adds
 *       the USDC trustline, and asks the testnet sponsor's /faucet for one test dollar when neither
 *       account holds the cent. Then it reports.
 *   canary-setup --network mainnet --dir DIR
 *       makes the two key files if they are missing and reports what each account still needs.
 *       Nothing is signed: fund each account with about 2 XLM from a wallet you control first.
 *   canary-setup --network mainnet --dir DIR --trustline
 *       also signs and submits a USDC trustline from each account that exists and lacks one.
 *       Real network, real fee (a fraction of a cent); the only mainnet write this tool makes.
 *
 *   Key files: DIR/canary-<network>-a.secret and DIR/canary-<network>-b.secret, created 0600 with
 *   O_EXCL and never overwritten: the same files the canary units read. Only public keys are printed.
 *   FLAGS: --sponsor URL --horizon URL (defaults: lib/canary.ts CANARY_NETWORKS),
 *          --friendbot URL (testnet, default https://friendbot.stellar.org).
 *   EXIT: 0 both accounts are ready for a canary run, 1 not ready (the report says why), 2 usage.
 */
import { chmod, mkdir, open, stat } from "node:fs/promises";
import { join, resolve as resolvePath } from "node:path";
import { Asset, Horizon, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { CANARY_AMOUNT, CANARY_NETWORKS, CANARY_STROOPS, stroopsToUsdc, usdcToStroops, type CanaryNetworkId } from "../lib/canary.js";
import { flag, has, readKeyFile, UsageError } from "./watcher-common.js";

const REQUEST_TIMEOUT_MS = 30_000;

interface AccountView {
  exists: boolean;
  xlm: string | null;
  /** null: no trustline to the sponsor's USDC issuer. */
  usdc: bigint | null;
}

const say = (m: string) => console.log(`[canary-setup] ${m}`);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Creates a key file with a fresh secret unless one is already there. Returns true when it made one. */
async function ensureKeyFile(path: string): Promise<boolean> {
  try {
    await stat(path);
    return false;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const kp = Keypair.random();
  const fh = await open(path, "wx", 0o600);
  try {
    await fh.writeFile(`${kp.secret()}\n`);
  } finally {
    await fh.close();
  }
  await chmod(path, 0o600);
  return true;
}

async function getJson(url: string, init?: RequestInit): Promise<{ status: number; body: unknown }> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text.slice(0, 300);
  }
  return { status: res.status, body };
}

async function readAccount(horizonUrl: string, account: string, code: string, issuer: string): Promise<AccountView> {
  const r = await getJson(`${horizonUrl}/accounts/${account}`);
  if (r.status === 404) return { exists: false, xlm: null, usdc: null };
  if (r.status !== 200) throw new Error(`Horizon answered ${r.status} for ${account}`);
  const balances = ((r.body as { balances?: { asset_type?: string; asset_code?: string; asset_issuer?: string; balance?: string }[] }).balances ?? []);
  const native = balances.find((b) => b.asset_type === "native");
  const line = balances.find((b) => b.asset_code === code && b.asset_issuer === issuer);
  return { exists: true, xlm: native?.balance ?? null, usdc: line?.balance ? usdcToStroops(line.balance) : null };
}

async function addTrustline(server: Horizon.Server, kp: Keypair, passphrase: string, asset: Asset): Promise<string> {
  const account = await server.loadAccount(kp.publicKey());
  const fee = String(Math.max(Number(await server.fetchBaseFee()), 100) * 2);
  const tx = new TransactionBuilder(account, { fee, networkPassphrase: passphrase })
    .addOperation(Operation.changeTrust({ asset }))
    .setTimeout(120)
    .build();
  tx.sign(kp);
  const res = await server.submitTransaction(tx);
  return res.hash;
}

function describe(name: string, pk: string, v: AccountView, code: string): string {
  if (!v.exists) return `${name} ${pk}: does not exist yet`;
  return `${name} ${pk}: XLM ${v.xlm ?? "?"}, ${v.usdc === null ? `no ${code} trustline` : `${code} ${stroopsToUsdc(v.usdc)}`}`;
}

async function main(argv: string[]): Promise<number> {
  const netId = flag(argv, "network") as CanaryNetworkId;
  if (netId !== "testnet" && netId !== "mainnet") throw new UsageError("--network must be testnet or mainnet");
  const dir = resolvePath(flag(argv, "dir"));
  const base = CANARY_NETWORKS[netId];
  const sponsorUrl = flag(argv, "sponsor", base.sponsorUrl).replace(/\/$/, "");
  const horizonUrl = flag(argv, "horizon", base.horizonUrl).replace(/\/$/, "");
  const friendbot = flag(argv, "friendbot", "https://friendbot.stellar.org").replace(/\/$/, "");
  const trustOnMainnet = has(argv, "trustline");
  if (trustOnMainnet && netId !== "mainnet") throw new UsageError("--trustline is for mainnet; on testnet the trustline is always added");

  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const paths = { A: join(dir, `canary-${netId}-a.secret`), B: join(dir, `canary-${netId}-b.secret`) };
  for (const [name, p] of Object.entries(paths)) {
    if (await ensureKeyFile(p)) say(`made a new key file for ${name}: ${p} (0600)`);
  }
  const keys = { A: await readKeyFile(paths.A), B: await readKeyFile(paths.B) };
  if (keys.A.publicKey() === keys.B.publicKey()) throw new UsageError("the two key files hold the same account");

  const health = await getJson(`${sponsorUrl}/health`);
  if (health.status !== 200 || typeof health.body !== "object" || health.body === null) throw new Error(`GET ${sponsorUrl}/health answered ${health.status}`);
  const h = health.body as { network?: unknown; usdcCode?: unknown; usdcIssuer?: unknown };
  if (h.network !== netId) throw new Error(`${sponsorUrl} says it is on ${String(h.network)}, not ${netId}`);
  const code = String(h.usdcCode ?? "");
  const issuer = String(h.usdcIssuer ?? "");
  if (!code || !/^G[A-Z2-7]{55}$/.test(issuer)) throw new Error(`/health did not name a USDC asset (code ${code}, issuer ${issuer})`);
  const asset = new Asset(code, issuer);
  const server = new Horizon.Server(horizonUrl);
  say(`${netId}: sponsor ${sponsorUrl}, USDC ${code}:${issuer}`);

  for (const name of ["A", "B"] as const) {
    const kp = keys[name];
    let v = await readAccount(horizonUrl, kp.publicKey(), code, issuer);
    if (!v.exists && netId === "testnet") {
      const r = await getJson(`${friendbot}/?addr=${encodeURIComponent(kp.publicKey())}`);
      if (r.status !== 200) throw new Error(`friendbot answered ${r.status} for ${name}`);
      say(`${name}: funded from friendbot`);
      v = await readAccount(horizonUrl, kp.publicKey(), code, issuer);
    }
    if (v.exists && v.usdc === null && (netId === "testnet" || trustOnMainnet)) {
      try {
        const hash = await addTrustline(server, kp, base.passphrase, asset);
        say(`${name}: ${code} trustline added (${hash})`);
      } catch (e) {
        say(`${name}: the trustline transaction failed: ${errText(e)}`);
      }
    }
  }

  let a = await readAccount(horizonUrl, keys.A.publicKey(), code, issuer);
  let b = await readAccount(horizonUrl, keys.B.publicKey(), code, issuer);
  const holdsCent = (v: AccountView) => v.usdc !== null && v.usdc >= CANARY_STROOPS;
  if (netId === "testnet" && a.usdc !== null && b.usdc !== null && !holdsCent(a) && !holdsCent(b)) {
    const r = await getJson(`${sponsorUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ recipientPublicKey: keys.A.publicKey() }),
    });
    const f = r.body as { hash?: string; amount?: string; error?: string };
    if (r.status === 200 && f?.hash) say(`A: ${f.amount ?? "?"} test ${code} from the sponsor's faucet (${f.hash})`);
    else say(`A: the faucet answered ${r.status}${f?.error ? `: ${f.error}` : ""}`);
    a = await readAccount(horizonUrl, keys.A.publicKey(), code, issuer);
    b = await readAccount(horizonUrl, keys.B.publicKey(), code, issuer);
  }

  say(describe("A", keys.A.publicKey(), a, code));
  say(describe("B", keys.B.publicKey(), b, code));
  const missing: string[] = [];
  for (const [name, v] of [["A", a], ["B", b]] as const) {
    if (!v.exists) missing.push(`${name} does not exist: send it about 2 XLM (base reserve, one trustline, fees)`);
    else if (v.usdc === null) missing.push(`${name} has no ${code} trustline to ${issuer}${netId === "mainnet" ? " (run again with --trustline)" : ""}`);
  }
  if (missing.length === 0 && !holdsCent(a) && !holdsCent(b)) missing.push(`neither account holds ${CANARY_AMOUNT} ${code}: send ${CANARY_AMOUNT} or more to A`);
  if (missing.length > 0) {
    for (const m of missing) say(`not ready: ${m}`);
    return 1;
  }
  say(`ready: both accounts hold a ${code} trustline and ${holdsCent(a) ? "A" : "B"} holds the cent`);
  if (netId === "mainnet") {
    say(`owner steps before enabling lumenia-canary-mainnet.timer: approve both on the pilot allowlist, and add ${keys.A.publicKey()},${keys.B.publicKey()} to the mainnet Worker's CANARY_ACCOUNTS`);
  }
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    console.error(`[canary-setup] ${e instanceof UsageError ? "usage: " : ""}${errText(e)}`);
    process.exit(e instanceof UsageError ? 2 : 1);
  },
);
