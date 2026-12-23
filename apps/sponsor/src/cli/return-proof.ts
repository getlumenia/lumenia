/**
 * THE RETURN PROOF, one link (SOW 3 D2). See lib/return-proof.ts.
 *
 *   pnpm -C apps/sponsor return-proof --network testnet|mainnet --link LINK [--write]
 *
 *   FLAGS
 *     --network testnet|mainnet  required
 *     --link LINK                the link's id: its 64 hex characters, or its address up to the "#".
 *                                (What follows the "#" is the link's key. It is never read here, and a
 *                                link that has come back is worth nothing, but leave it out anyway.)
 *     --group                    it is a group link (otherwise the escrow is asked which of the two it is)
 *     --tx HASH                  the return, when it is older than the events the RPC keeps and the
 *                                sponsor has no receipt of it
 *     --deposit HASH             the same, for the transaction that made the link
 *     --max-pages N              how far back to look for that deposit: Horizon pages of 200 (default 25)
 *     --contract C...            the escrow (default: the one the deployment's /health names)
 *     --sponsor-url URL          the deployment asked for the defaults
 *     --write                    append the result to evidence/sow3/returns-<network>.md
 *
 *   EXIT: 0 every check passed, 1 a check failed or there is no return to check, 2 usage.
 *
 * Read-only: no key, nothing signed, nothing sent. The sponsor is asked for its receipt only once the
 * escrow holds nothing for the link, so asking can never be what sends it home.
 */
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Account, Contract, Horizon, Keypair, Networks, TransactionBuilder, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { defaultHorizon, defaultSorobanRpc } from "../lib/config.js";
import { depositsInEnvelope } from "../lib/return-backfill.js";
import { isLinkHex, type ReturnKind } from "../lib/return-index.js";
import {
  formatReturnProof,
  linkEventOf,
  readReturnProof,
  recordOf,
  type HorizonOperation,
  type HorizonTransaction,
  type LinkEvent,
  type LinkRecord,
} from "../lib/return-proof.js";
import { argFail, argValue, networkArg, readDeployment, relayedTransactions } from "./deployment.js";

const CLI = "return-proof";
const HASH = /^[0-9a-f]{64}$/i;
/** The longest a link lives in this escrow, and a day around it: how far before its expiry its deposit can be. */
const LONGEST_LINK_MS = (8 * 86_400 + 3_600) * 1000;
/** Ledgers one `getEvents` call is asked to look through; the RPC refuses to scan more than 10,000. */
const EVENT_WINDOW = 9_000;

function hashArg(name: string): string | undefined {
  const v = argValue(name);
  if (v !== undefined && !HASH.test(v)) argFail(CLI, `${name} takes a transaction hash of 64 hex characters`);
  return v?.toLowerCase();
}

async function main(): Promise<void> {
  const network = networkArg(CLI);
  const given = argValue("--link") ?? argFail(CLI, "--link is required");
  // Everything from the "#" on is the link's key: cut before anything else looks at it.
  const linkHex = (/([0-9a-f]{64})\/?(?:\?.*)?$/i.exec(given.split("#")[0]!)?.[1] ?? "").toLowerCase();
  if (!isLinkHex(linkHex)) argFail(CLI, "--link takes the link's 64 hex characters, or its address");
  const hash = hashArg("--tx");
  const depositHash = hashArg("--deposit");
  const maxPages = Number(argValue("--max-pages") ?? "25");
  if (!Number.isSafeInteger(maxPages) || maxPages < 0) argFail(CLI, "--max-pages must be a whole number");

  const dep = await readDeployment(CLI, network, { sponsorUrl: argValue("--sponsor-url"), contract: argValue("--contract") });
  const server = new rpc.Server(defaultSorobanRpc(network));
  const horizonUrl = defaultHorizon(network);
  const passphrase = network === "mainnet" ? Networks.PUBLIC : Networks.TESTNET;

  const read = async (kind: ReturnKind): Promise<LinkRecord | null> => {
    const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), "0"), { fee: "100", networkPassphrase: passphrase })
      .addOperation(new Contract(dep.contract).call(kind === "drop" ? "get_drop" : "get_pool", xdr.ScVal.scvBytes(Buffer.from(linkHex, "hex"))))
      .setTimeout(60)
      .build();
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(`the escrow did not answer: ${sim.error.split("\n")[0]}`);
    return recordOf(kind, sim.result ? scValToNative(sim.result.retval) : null);
  };
  let kind: ReturnKind = "pool";
  let record: LinkRecord | null = null;
  if (!process.argv.includes("--group")) {
    record = await read("drop");
    if (record) kind = "drop";
  }
  record ??= await read("pool");

  /** Every event the escrow published about the link that the RPC still keeps, oldest first. */
  const events = async (): Promise<LinkEvent[]> => {
    const health = await server.getHealth();
    const id = xdr.ScVal.scvBytes(Buffer.from(linkHex, "hex")).toXDR("base64");
    const out: LinkEvent[] = [];
    // A hundred ledgers in from the oldest one: the window moves on while this reads.
    for (let from = health.oldestLedger + 100; from <= health.latestLedger; from += EVENT_WINDOW) {
      const page = await server.getEvents({
        startLedger: from,
        endLedger: Math.min(from + EVENT_WINDOW, health.latestLedger + 1),
        filters: [{ type: "contract", contractIds: [dep.contract], topics: [["*", id]] }],
        limit: 100,
      });
      for (const e of page.events) {
        const seen = linkEventOf(e, linkHex);
        if (seen) out.push(seen);
      }
    }
    return out;
  };

  const horizon = async <T>(path: string): Promise<T | null> => {
    const res = await fetch(`${horizonUrl}${path}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Horizon answered ${res.status} for ${path}`);
    return (await res.json()) as T;
  };

  const proof = await readReturnProof(
    {
      network,
      contract: dep.contract,
      link: { linkHex, kind },
      sponsorAccount: dep.feeAccount,
      ...(dep.usdcIssuer ? { usdcIssuer: dep.usdcIssuer } : {}),
      ...(hash ? { hash } : {}),
      ...(depositHash ? { depositHash } : {}),
    },
    {
      record: async () => record,
      events,
      receipt: async () => {
        const res = await fetch(`${dep.sponsorUrl}/v2-return`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ linkHex, kind }) });
        const body = (await res.json().catch(() => ({}))) as { status?: string; hash?: string };
        return body.status === "returned" && typeof body.hash === "string" && HASH.test(body.hash) ? body.hash.toLowerCase() : null;
      },
      // Every deposit the sponsor relayed is a fee bump it paid for, so its history holds the one that made this link.
      olderDeposit: async (r) => {
        if (maxPages === 0) return null;
        console.log("  its deposit is older than the events the RPC keeps: reading the sponsor's history for it");
        const until = r.expiry * 1000;
        for await (const t of relayedTransactions(new Horizon.Server(horizonUrl), dep.feeAccounts, { sinceMs: until - LONGEST_LINK_MS, maxPages, log: (l) => console.log(l) })) {
          if (!depositsInEnvelope(t.envelopeXdr, dep.contract).some((d) => d.linkHex === linkHex)) continue;
          const tx = await horizon<HorizonTransaction>(`/transactions/${t.hash}`);
          return tx ? { hash: t.hash, at: tx.created_at } : null;
        }
        return null;
      },
      transaction: (h) => horizon<HorizonTransaction>(`/transactions/${h}`),
      operations: async (h) => (await horizon<{ _embedded: { records: HorizonOperation[] } }>(`/transactions/${h}/operations?limit=200`))?._embedded.records ?? [],
      signers: async (account) =>
        ((await horizon<{ signers: { key: string; weight: number; type: string }[] }>(`/accounts/${account}`))?.signers ?? [])
          .filter((s) => s.type === "ed25519_public_key" && s.weight > 0)
          .map((s) => s.key),
    },
  );

  const block = formatReturnProof(proof);
  console.log(`\n${block}`);
  if (process.argv.includes("--write")) {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
    const file = resolve(root, `evidence/sow3/returns-${network}.md`);
    mkdirSync(dirname(file), { recursive: true });
    if (!existsSync(file)) {
      writeFileSync(
        file,
        `# Links that came back by themselves, ${network} (SOW 3 D2)\n\nWritten by \`pnpm -C apps/sponsor return-proof\`, one block per link, newest last. Read-only: anybody can run it\nagain and get the same figures, for as long as the networks keep them (events about seven days, the\ntransactions for good).\n\n`,
      );
    }
    appendFileSync(file, `${block}\n`);
    console.log(`written: ${file}`);
  }
  process.exit(proof.pass ? 0 : 1);
}

main().catch((e) => {
  console.error(`${CLI}: ${(e as Error).message}`);
  process.exit(1);
});
