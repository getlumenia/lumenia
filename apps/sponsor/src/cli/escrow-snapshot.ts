/**
 * escrow-snapshot: write a LumenDrop escrow's live state to the file the contract's upgrade
 * rehearsal loads (contracts/lumen-drop/src/rehearsal.rs; SOW 3 D2). Read-only and keyless: Horizon
 * for the links, Soroban RPC `getLedgerEntries` for the entries. Nothing is signed or sent.
 *
 *   pnpm --filter @lumenia/sponsor escrow-snapshot -- --network mainnet
 *   pnpm --filter @lumenia/sponsor escrow-snapshot -- --network testnet --since 2026-09-06
 *
 * Which links: every deposit the sponsor accounts relayed into this escrow (the same scan as the
 * return backfill, lib/return-backfill.ts), every other link id a call in that history names (a
 * group link its sender created with their own fee still shows up in the claims the sponsor
 * relayed; both kinds are asked for), plus any `--link drop:<hex>` / `--link pool:<hex>` given by
 * hand.
 *
 * What it writes (lib/escrow-snapshot.ts has the format): the escrow's instance and code, the code
 * of a proposal that waits out its notice, every link record that still exists, the USDC contract's
 * instance and the escrow's balance in it, each sender's account and USDC trustline, the issuer's
 * account, and the network's state-archival settings, at one ledger.
 *
 *   --out PATH        default contracts/lumen-drop/rehearsal/<network>.snap
 *   --account G...    another history to read in the first round (repeatable)
 *   --since, --max-pages, --contract, --fee-account, --sponsor-url   as in return-backfill
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Asset, Horizon, hash, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { defaultHorizon, defaultSorobanRpc, passphraseFor } from "../lib/config.js";
import {
  accountKey,
  codeKey,
  formatSnapshot,
  instanceKey,
  linkKey,
  readInstance,
  readRecord,
  sacBalanceKey,
  stateArchivalKey,
  trustlineKey,
  type SnapshotEntry,
  type SnapshotLink,
} from "../lib/escrow-snapshot.js";
import { accountsCreatedIn, depositsInEnvelope, linkIdsInEnvelope } from "../lib/return-backfill.js";
import { isLinkHex, memberOf, type IndexedLink } from "../lib/return-index.js";
import { argFail, argValue, feePaidTransactions, historyArgs, networkArg, readDeployment } from "./deployment.js";

const CLI = "escrow-snapshot";
const CHUNK = 100;

/**
 * The accounts that uploaded `wasmHash` in the ledger its code entry was last written (the source
 * and the fee payer). Whoever installed the escrow usually tried it the same day, from an account
 * the sponsor never touched; those deposits are in their history only.
 */
async function installersOf(horizon: Horizon.Server, ledger: number, wasmHash: Buffer): Promise<string[]> {
  const out = new Set<string>();
  let page = await horizon.transactions().forLedger(ledger).limit(200).call();
  while (page.records.length > 0) {
    for (const t of page.records) {
      try {
        const env = xdr.TransactionEnvelope.fromXDR(t.envelope_xdr, "base64");
        const tx = env.switch().name === "envelopeTypeTxFeeBump" ? env.feeBump().tx().innerTx().v1().tx() : env.switch().name === "envelopeTypeTx" ? env.v1().tx() : null;
        const uploads = tx?.operations().some((op) => {
          if (op.body().switch().name !== "invokeHostFunction") return false;
          const fn = op.body().invokeHostFunctionOp().hostFunction();
          return fn.switch().name === "hostFunctionTypeUploadContractWasm" && hash(fn.wasm()).equals(wasmHash);
        });
        if (uploads) {
          out.add(t.source_account);
          if (t.fee_account) out.add(t.fee_account);
        }
      } catch {
        /* a transaction that does not decode uploaded nothing we look for */
      }
    }
    page = await page.next();
  }
  return [...out];
}

/** Every `--account G...` on the command line: more histories to read in the first round. */
function extraAccounts(): string[] {
  const out: string[] = [];
  process.argv.forEach((a, i) => {
    if (a !== "--account") return;
    const g = String(process.argv[i + 1]);
    if (!/^G[A-Z2-7]{55}$/.test(g)) argFail(CLI, `--account takes a G... address, not ${g}`);
    out.push(g);
  });
  return out;
}

/** Every `--link kind:hex` on the command line. */
function extraLinks(): IndexedLink[] {
  const out: IndexedLink[] = [];
  process.argv.forEach((a, i) => {
    if (a !== "--link") return;
    const [kind, linkHex] = String(process.argv[i + 1]).split(":");
    if ((kind !== "drop" && kind !== "pool") || !isLinkHex(linkHex)) argFail(CLI, `--link takes drop:<64 hex> or pool:<64 hex>, not ${String(process.argv[i + 1])}`);
    out.push({ kind, linkHex: linkHex! });
  });
  return out;
}

async function main(): Promise<void> {
  const network = networkArg(CLI);
  const { sinceMs, since, maxPages } = historyArgs(CLI);
  const dep = await readDeployment(CLI, network, { sponsorUrl: argValue("--sponsor-url"), contract: argValue("--contract"), feeAccount: argValue("--fee-account") });
  const out = argValue("--out") ?? fileURLToPath(new URL(`../../../../contracts/lumen-drop/rehearsal/${network}.snap`, import.meta.url));
  const horizon = new Horizon.Server(defaultHorizon(network));
  const server = new rpc.Server(defaultSorobanRpc(network));

  console.log(`${CLI}: ${network}, escrow ${dep.contract}`);
  const entries = new Map<string, SnapshotEntry>();
  let latestLedger = 0;
  const fetchEntries = async (keys: xdr.LedgerKey[]): Promise<Map<string, SnapshotEntry>> => {
    const found = new Map<string, SnapshotEntry>();
    for (let i = 0; i < keys.length; i += CHUNK) {
      const res = await server.getLedgerEntries(...keys.slice(i, i + CHUNK));
      latestLedger = Math.max(latestLedger, res.latestLedger);
      for (const e of res.entries) {
        const row: SnapshotEntry = { key: e.key, data: e.val, lastModified: e.lastModifiedLedgerSeq ?? 0, ...(e.liveUntilLedgerSeq !== undefined ? { liveUntil: e.liveUntilLedgerSeq } : {}) };
        const k = e.key.toXDR("hex");
        found.set(k, row);
        entries.set(k, row);
      }
    }
    return found;
  };

  const inst = (await fetchEntries([instanceKey(dep.contract)])).get(instanceKey(dep.contract).toXDR("hex"));
  if (!inst) argFail(CLI, `the escrow ${dep.contract} has no live instance on ${network}`);
  const { wasmHash, token, pendingUpgrade } = readInstance(inst.data);
  if (!wasmHash || !token) argFail(CLI, "the escrow instance does not read as a LumenDrop (no wasm code or no pinned token)");
  console.log(`  instance: code ${wasmHash.toString("hex")}, token ${token}`);
  const archival = stateArchivalKey();
  const escrowBalanceKey = sacBalanceKey(token, dep.contract);
  const waiting = pendingUpgrade ? [codeKey(pendingUpgrade.wasmHash)] : [];
  const first = await fetchEntries([codeKey(wasmHash), instanceKey(token), escrowBalanceKey, archival, ...waiting]);
  const codeRow = first.get(codeKey(wasmHash).toXDR("hex"));
  if (pendingUpgrade) {
    const code = first.get(codeKey(pendingUpgrade.wasmHash).toXDR("hex"));
    console.log(`  waiting: code ${pendingUpgrade.wasmHash.toString("hex")}, installable from ${new Date(pendingUpgrade.notBefore * 1000).toISOString()}`);
    console.log(`  ${code ? `that code is on the ledger, live until ledger ${code.liveUntil ?? "?"}` : "NOTE: that code is NOT on the ledger, so the install would fail: upload it again"}`);
  }
  const installers = codeRow ? await installersOf(horizon, codeRow.lastModified, wasmHash) : [];
  if (installers.length > 0) console.log(`  the code was installed by ${installers.join(", ")} (their history is read too: deploy-day links live there)`);

  // Discovery, in rounds: the sponsor's history first (with the code's installers and every
  // `--account` given), then the
  // history of every sender found so far and of every account the sponsor created (a channel, or
  // a sender who paid their own fee for a deposit, has it in their own history only). Each round
  // reads the records of the links it found; two rounds past the first is the bound.
  const links = new Map<string, IndexedLink>(); // the deposits seen, kind known
  const named = new Set<string>(); // link ids other calls name, kind unknown
  const records = new Map<string, { link: IndexedLink; sender: string; open: boolean; amount: bigint }>();
  const scannedAccounts = new Set<string>();
  let toScan = [...new Set([...dep.feeAccounts, ...installers, ...extraAccounts()])];
  const created = new Set<string>();
  for (const l of extraLinks()) links.set(memberOf(l), l);
  for (let round = 0; round < 3 && toScan.length > 0; round++) {
    for (const account of toScan) {
      scannedAccounts.add(account);
      let scanned = 0;
      for await (const t of feePaidTransactions(horizon, account, { sinceMs, maxPages, log: (l) => console.log(l) })) {
        scanned += 1;
        for (const d of depositsInEnvelope(t.envelopeXdr, dep.contract)) links.set(memberOf(d), { kind: d.kind, linkHex: d.linkHex });
        for (const id of linkIdsInEnvelope(t.envelopeXdr, dep.contract)) named.add(id);
        if (dep.feeAccounts.includes(account)) for (const a of accountsCreatedIn(t.envelopeXdr)) created.add(a);
      }
      if (round === 0 || scanned > 0) console.log(`  round ${round}: ${scanned} transactions of ${account}`);
    }
    const candidates: IndexedLink[] = [...links.values()];
    const knownIds = new Set(candidates.map((l) => l.linkHex));
    for (const id of named) if (!knownIds.has(id)) candidates.push({ kind: "drop", linkHex: id }, { kind: "pool", linkHex: id });
    const fresh = candidates.filter((l) => !records.has(memberOf(l)));
    const found = await fetchEntries(fresh.map((l) => linkKey(dep.contract, l)));
    for (const l of fresh) {
      const rec = found.get(linkKey(dep.contract, l).toXDR("hex"));
      if (rec) records.set(memberOf(l), { link: l, ...readRecord(l.kind, rec.data) });
    }
    toScan = [...new Set([...records.values()].map((r) => r.sender).concat(round === 0 ? [...created] : []))].filter((a) => a.startsWith("G") && !scannedAccounts.has(a));
  }

  const snapLinks: SnapshotLink[] = [];
  const senders = new Set<string>();
  let openAmount = 0n;
  for (const r of records.values()) {
    senders.add(r.sender);
    if (r.open) openAmount += r.amount;
    snapLinks.push({ ...r.link, state: r.open ? "open" : "settled" });
  }
  for (const l of links.values()) if (!records.has(memberOf(l))) snapLinks.push({ ...l, state: "missing" }); // deposited, not held: it never landed, or another escrow

  const usdc = dep.usdcIssuer ? new Asset("USDC", dep.usdcIssuer) : null;
  const holderKeys: xdr.LedgerKey[] = [];
  for (const s of senders) {
    if (s.startsWith("G")) {
      holderKeys.push(accountKey(s));
      if (usdc) holderKeys.push(trustlineKey(s, usdc));
    } else {
      holderKeys.push(sacBalanceKey(token, s));
    }
  }
  if (dep.usdcIssuer) holderKeys.push(accountKey(dep.usdcIssuer));
  await fetchEntries(holderKeys);

  const escrowHeld = (() => {
    const e = entries.get(escrowBalanceKey.toXDR("hex"));
    return e ? BigInt((scValToNative(e.data.contractData().val()) as { amount: bigint }).amount) : 0n;
  })();
  const settings = entries.get(archival.toXDR("hex"))?.data.configSetting().stateArchivalSettings();
  if (!settings) argFail(CLI, "the network's state-archival settings could not be read");
  entries.delete(archival.toXDR("hex")); // a setting, not state: the test sets it on the ledger info

  let ledger: Horizon.ServerApi.LedgerRecord | null = null;
  for (let i = 0; i < 6 && !ledger; i++) {
    ledger = await horizon
      .ledgers()
      .ledger(latestLedger)
      .call()
      .then((r) => r as unknown as Horizon.ServerApi.LedgerRecord)
      .catch(() => null);
    if (!ledger) await new Promise((r) => setTimeout(r, 2_000));
  }
  if (!ledger) argFail(CLI, `Horizon has no ledger ${latestLedger} yet; run again`);

  const passphrase = passphraseFor(network);
  const text = formatSnapshot(
    {
      network,
      networkIdHex: hash(Buffer.from(passphrase)).toString("hex"),
      protocol: Number(ledger.protocol_version),
      sequence: latestLedger,
      timestamp: Math.floor(Date.parse(ledger.closed_at) / 1000),
      baseReserve: Number(ledger.base_reserve_in_stroops),
      minPersistentTtl: settings.minPersistentTtl(),
      minTempTtl: settings.minTemporaryTtl(),
      maxEntryTtl: settings.maxEntryTtl(),
      escrow: dep.contract,
      token,
    },
    snapLinks,
    [...entries.values()],
  );
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, text, { mode: 0o644 });

  const count = (s: SnapshotLink["state"]) => snapLinks.filter((l) => l.state === s).length;
  console.log(`  ledger ${latestLedger} (${ledger.closed_at}), protocol ${ledger.protocol_version}`);
  console.log(`  records: ${count("open")} open, ${count("settled")} settled, ${count("missing")} not held; ${senders.size} senders`);
  console.log(`  open in the records found: ${openAmount} stroops of USDC; the escrow's USDC balance: ${escrowHeld} stroops`);
  if (escrowHeld !== openAmount) console.log(`  NOTE: ${escrowHeld - openAmount} stroops are held by records this scan did not find (pass them with --link)`);
  console.log(`  ${entries.size} entries written to ${out}`);
}

main().catch((e) => {
  console.error(`${CLI}: ${(e as Error).message}`);
  process.exit(1);
});
