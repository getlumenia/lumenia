/**
 * escrow-books: every movement of the escrow's USDC next to the escrow's own event for it
 * (read-only, keyless).
 *
 *   pnpm -C apps/sponsor escrow-books --network testnet
 *   pnpm -C apps/sponsor escrow-books --network testnet --store .dev.vars --write
 *
 * The watchdog compares the escrow's balance with the escrow's events every fifteen minutes
 * (lib/escrow-books.ts). That stands on one fact about the contract: whatever moves the escrow's USDC
 * publishes one event with the amount. This checks the fact itself over the days the RPC keeps (seven
 * on the public nodes), against the other side of each movement: the transfer, mint, burn and clawback
 * events of the USDC contract that name the escrow. It also goes through the same days link by link,
 * for a payment of more than the link held. It is what to run when the watchdog pages either, because
 * it names the transaction.
 *
 *   --store FILE     also print the books the Worker keeps, read with this file's store credentials
 *   --contract C...  another escrow than the one wrangler.toml names for the network
 *   --rpc URL        another Soroban RPC than the network's default
 *   --write          append the result to evidence/sow3/escrow-books.md
 *
 * Nothing is signed or sent. Exit 0 when every movement has its event, every event its movement and no
 * link was paid more than it held; 1 when one of those fails, or when the window could not be read to
 * its end; 2 for a usage error.
 */
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Address, Asset, nativeToScVal, rpc, scValToNative } from "@stellar/stellar-sdk";
import { USDC_ISSUERS, defaultSorobanRpc, passphraseFor } from "../lib/config.js";
import { MONEY_EVENTS, keepLinks, linkOf, moneyMoved, parseBooks, unaccounted, type Movement, type TxAmount } from "../lib/escrow-books.js";
import { sacBalanceKey } from "../lib/escrow-snapshot.js";
import { escrowBooksKey, eventsCursorLedger, sacBalanceOf, usdcOf } from "../lib/watchdog.js";
import { argFail, argValue, networkArg, wranglerVar } from "./deployment.js";
import { loadStoreEnv, storeFileArg, storeFromEnv } from "./store-env.js";

const CLI = "escrow-books";
const LOG = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../evidence/sow3/escrow-books.md");
/** The RPC's window moves on while this reads: start a few minutes inside its oldest ledger. */
const MARGIN = 60;

type Filter = rpc.Api.EventFilter;

/** Every event the filters match in ledgers `from` to `to`, oldest first; throws when the RPC does not reach `to`. */
async function readEvents(server: rpc.Server, filters: Filter[], from: number, to: number): Promise<rpc.Api.EventResponse[]> {
  const out: rpc.Api.EventResponse[] = [];
  let cursor: string | undefined;
  for (let calls = 0; calls < 500; calls++) {
    const page = await server.getEvents(cursor ? { filters, cursor, limit: 200 } : { filters, startLedger: from, limit: 200 });
    out.push(...page.events.filter((e) => e.ledger <= to && e.inSuccessfulContractCall !== false));
    const reached = eventsCursorLedger(page.cursor);
    if (reached === null || page.cursor === cursor) throw new Error("the RPC named no place to read on from");
    if (reached > to || (reached === to && page.events.length < 200)) return out;
    cursor = page.cursor;
  }
  throw new Error("500 reads did not reach the newest ledger");
}

async function main(): Promise<void> {
  const network = networkArg(CLI);
  const contract = argValue("--contract") ?? wranglerVar(network, "LUMENDROP_CONTRACT");
  if (!contract || !/^C[A-Z2-7]{55}$/.test(contract)) argFail(CLI, "no escrow contract in wrangler.toml for this network (pass --contract C...)");
  const issuer = wranglerVar(network, "USDC_ISSUER") ?? USDC_ISSUERS[network];
  const usdc = new Asset("USDC", issuer).contractId(passphraseFor(network));
  const server = new rpc.Server(argValue("--rpc") ?? defaultSorobanRpc(network));

  const health = await server.getHealth();
  const from = health.oldestLedger + MARGIN;
  const balance = await server.getLedgerEntries(sacBalanceKey(usdc, contract));
  const to = balance.latestLedger; // the ledger the balance is from, so the sums end where it stands
  const held = balance.entries[0] ? sacBalanceOf(balance.entries[0].val.toXDR("base64")) : null;

  const name = (s: string) => nativeToScVal(s, { type: "symbol" }).toXDR("base64");
  const escrow = Address.fromString(contract).toScVal().toXDR("base64");
  const [own, asset] = [
    await readEvents(server, [{ type: "contract", contractIds: [contract] }], from, to),
    await readEvents(
      server,
      [
        {
          type: "contract",
          contractIds: [usdc],
          topics: [
            [name("transfer"), escrow, "*", "*"],
            [name("transfer"), "*", escrow, "*"],
            [name("mint"), escrow, "*"],
            [name("burn"), escrow, "*"],
            [name("clawback"), escrow, "*"],
          ],
        },
      ],
      from,
      to,
    ),
  ];

  // What the escrow says it moved, by kind.
  const said: Array<Movement & { tx: string }> = [];
  const kinds = new Map<string, { n: number; sum: bigint }>();
  let unreadable = 0;
  for (const e of own) {
    const kind = e.topic[0] ? String(scValToNative(e.topic[0])) : "";
    const amount = moneyMoved(kind, scValToNative(e.value));
    if (amount === null) continue;
    const link = e.topic[1] ? linkOf(kind, scValToNative(e.topic[1])) : null;
    if (amount === "unreadable" || link === null) {
      unreadable += 1;
      console.log(`  UNREADABLE  "${kind}" in ${e.txHash} carries no ${amount === "unreadable" ? "amount" : "link"} this can read`);
      continue;
    }
    said.push({ tx: e.txHash, amount, link, ledger: e.ledger });
    const k = kinds.get(kind) ?? { n: 0, sum: 0n };
    kinds.set(kind, { n: k.n + 1, sum: k.sum + (amount < 0n ? -amount : amount) });
  }
  // What the USDC contract says it moved for the escrow.
  const moved: TxAmount[] = [];
  let others = 0;
  for (const e of asset) {
    const topics = e.topic.map((t) => String(scValToNative(t)));
    const value: unknown = scValToNative(e.value);
    // A transfer to a muxed destination carries a map with the amount, every other event the amount itself.
    const amount = typeof value === "bigint" ? value : (value as { amount?: unknown } | null)?.amount;
    if (typeof amount !== "bigint") throw new Error(`the USDC contract's "${topics[0]}" in ${e.txHash} carries no amount`);
    if (topics[0] !== "transfer") others += 1;
    const into = topics[0] === "mint" || (topics[0] === "transfer" && topics[2] === contract);
    const out = topics[0] === "burn" || topics[0] === "clawback" || (topics[0] === "transfer" && topics[1] === contract);
    moved.push({ tx: e.txHash, amount: (into ? amount : 0n) - (out ? amount : 0n) });
  }

  const odd = unaccounted(said, moved);
  // Link by link: nothing is known of one made before these ledgers, so its first payment is taken as it is.
  const { after, overpaid } = keepLinks(new Map(), said);
  const links = [...new Set(said.map((m) => m.link))];
  const older = links.filter((l) => said.find((m) => m.link === l)!.amount < 0n).length;
  const open = [...after.values()].filter((left) => left > 0n).length;
  const groups = links.filter((l) => l.startsWith("p:")).length;
  const total = (list: TxAmount[], sign: 1 | -1): bigint => list.reduce((n, m) => (sign > 0 ? m.amount > 0n : m.amount < 0n) ? n + m.amount : n, 0n);
  const net = total(moved, 1) + total(moved, -1);
  const days = (((to - from) * 5) / 86_400).toFixed(1);
  const lines: string[] = [
    `Escrow \`${contract}\`, ledgers ${from} to ${to} (about ${days} days).`,
    "",
    "| The escrow's event | Times | USDC |",
    "|---|---|---|",
    ...[...MONEY_EVENTS].map(([kind, sign]) => `| ${kind} (${sign > 0n ? "in" : "out"}) | ${kinds.get(kind)?.n ?? 0} | ${usdcOf(kinds.get(kind)?.sum ?? 0n)} |`),
    "",
    `- The USDC contract moved the escrow's balance ${moved.length} times: ${usdcOf(total(moved, 1))} in, ${usdcOf(-total(moved, -1))} out${others ? ` (${others} of them a mint, a burn or a clawback)` : ""}.`,
    `- ${odd.length === 0 && unreadable === 0 ? "Every movement has its event with the same amount, and every event its movement." : `${odd.length} transactions do NOT agree and ${unreadable} events could not be read.`}`,
    links.length === 0
      ? "- No link was made or paid in these ledgers."
      : `- ${links.length - groups} links and ${groups} group links: ${overpaid.length === 0 ? "none was paid more than it held" : `${overpaid.length} payments were MORE than their link held`}` +
        `${older ? ` (${older} of them were made before these ledgers, so nothing here says what they held)` : ""}; ${open} still hold money.`,
    `- Held at ledger ${to}: ${held ? `${usdcOf(held.amount)}, so ${usdcOf(held.amount - net)} at ledger ${from - 1}` : "no live balance entry"}.`,
  ];

  const storeFile = storeFileArg();
  if (storeFile) {
    loadStoreEnv(storeFile);
    const store = storeFromEnv();
    if (!store) argFail(CLI, "--store names a file without the store's address and token");
    const res = await fetch(`${store.url}/get/${escrowBooksKey(contract)}`, { headers: { authorization: `Bearer ${store.token}` } });
    if (!res.ok) throw new Error(`the store answered ${res.status}`);
    const books = parseBooks(((await res.json()) as { result?: string | null }).result ?? null);
    lines.push(
      books
        ? `- The Worker's books: last compared at ledger ${books.at} on ${usdcOf(books.held)}, ` +
            `${books.missing > 0n ? `${usdcOf(books.missing)} MISSING (ledgers ${books.missingFrom} to ${books.missingTo})` : "nothing missing"}.`
        : "- The Worker keeps no books for this escrow yet.",
    );
  }

  console.log(`${CLI} (${network})\n${lines.join("\n")}`);
  for (const o of odd) console.log(`  ${o.tx}: the escrow's events say ${usdcOf(o.said)}, the USDC contract moved ${usdcOf(o.moved)}`);
  for (const o of overpaid) console.log(`  ${o.movement.tx}: ${usdcOf(-o.movement.amount)} paid out of ${o.movement.link}, which held ${usdcOf(o.held)}`);
  const ok = odd.length === 0 && unreadable === 0 && overpaid.length === 0;
  if (process.argv.includes("--write")) {
    if (!existsSync(LOG)) {
      writeFileSync(
        LOG,
        "# The escrow's books (SOW 3 D3)\n\nWritten by `pnpm -C apps/sponsor escrow-books --network <net> --write`: every movement of the escrow's USDC " +
          "next to the escrow's own event for it, and each link's payments against what was paid into it. The watchdog keeps the same books every fifteen minutes (`apps/sponsor/src/lib/escrow-books.ts`).\n",
      );
    }
    const at = new Date().toISOString().slice(0, 16).replace("T", " ");
    const list = [
      ...odd.map((o) => `- \`${o.tx}\`: events ${usdcOf(o.said)}, moved ${usdcOf(o.moved)}`),
      ...overpaid.map((o) => `- \`${o.movement.tx}\`: ${usdcOf(-o.movement.amount)} paid out of \`${o.movement.link}\`, which held ${usdcOf(o.held)}`),
    ];
    appendFileSync(LOG, `\n## ${network}, ${at} UTC: ${ok ? "PASS" : "FAIL"}\n\n${[...lines, ...list].join("\n")}\n`);
    console.log(`appended to ${LOG}`);
  }
  if (!ok) process.exit(1);
}

main().catch((e: unknown) => {
  console.error(`${CLI}: ${(e as Error).message}`);
  process.exit(1);
});
