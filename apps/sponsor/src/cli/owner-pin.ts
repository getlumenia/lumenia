/**
 * owner-pin: who controls a LumenDrop escrow, as the one line the watchdog pins (read-only, keyless).
 *
 *   pnpm --filter @lumenia/sponsor owner-pin -- --network testnet
 *   pnpm --filter @lumenia/sponsor owner-pin -- --network mainnet --check
 *
 * It reads the escrow's instance (the owner it names) and, when that owner is a classic account,
 * the account's entry (the master key's weight, the low/medium/high thresholds, the signers) from
 * the Soroban RPC, and prints them as `lib/owner-watch.ts` writes them:
 *
 *   v1 owner=G... master=1 thresholds=2/2/2 signers=GA...:1,GB...:1
 *
 * That line is what `LUMENDROP_OWNER_PIN` in wrangler.toml holds for the network. The watchdog
 * reads the same from the ledger on every run and raises a CRITICAL alert when the two differ
 * (lib/watchdog.ts `checkOwner`), so after a PLANNED change of signers the order is: change them,
 * run this, paste the line into wrangler.toml, deploy that Worker.
 *
 *   --check          exit 1 when the ledger's line is not the pin wrangler.toml declares (or it
 *                    declares none), saying in words what differs; exit 0 when they agree
 *   --contract C...  another escrow than the one wrangler.toml names for the network
 *   --rpc URL        another Soroban RPC than the network's default
 *
 * Nothing is signed or sent, and no key is read. Exit 2 is a usage error, 1 a failed read or check.
 */
import { rpc } from "@stellar/stellar-sdk";
import { defaultSorobanRpc } from "../lib/config.js";
import { instanceKey } from "../lib/escrow-snapshot.js";
import {
  accountLedgerKey,
  controlChanges,
  describeActing,
  describeControl,
  isAccountOwner,
  observeOwner,
  ownerOfInstance,
  parseControl,
} from "../lib/owner-watch.js";
import { argFail, argValue, networkArg, wranglerVar } from "./deployment.js";

const CLI = "owner-pin";

async function main(): Promise<void> {
  const network = networkArg(CLI);
  const check = process.argv.includes("--check");
  const contract = argValue("--contract") ?? wranglerVar(network, "LUMENDROP_CONTRACT");
  if (!contract || !/^C[A-Z2-7]{55}$/.test(contract)) argFail(CLI, "no escrow contract in wrangler.toml for this network (pass --contract C...)");
  const server = new rpc.Server(argValue("--rpc") ?? defaultSorobanRpc(network));

  const instance = await server.getLedgerEntries(instanceKey(contract));
  const entry = instance.entries[0];
  if (!entry) {
    console.error(`${CLI}: the RPC holds no live instance entry for ${contract} on ${network} (archived, or the wrong network).`);
    process.exit(1);
  }
  const owner = ownerOfInstance(entry.val.toXDR("base64"));
  let accountXdr: string | undefined;
  if (typeof owner === "string" && isAccountOwner(owner)) {
    accountXdr = (await server.getLedgerEntries(accountLedgerKey(owner))).entries[0]?.val.toXDR("base64");
  }
  const seen = observeOwner(owner, accountXdr);

  console.log(`${CLI} (${network}): escrow ${contract}, read at ledger ${instance.latestLedger}`);
  if (seen.state !== "read") {
    const why =
      seen.state === "owner-unread"
        ? `the instance's ["Owner"] key holds no address this tool can read`
        : seen.state === "account-missing"
          ? `the escrow names ${seen.owner} as its owner and the ledger has no such account`
          : `the RPC answered the account entry of ${seen.owner} with something that is not that account`;
    console.error(`  NOT READ: ${why}. There is no line to pin.`);
    process.exit(1);
  }
  const line = describeControl(seen.control);
  console.log(`  ${describeActing(seen.control)}`);
  console.log(`  line   ${line}`);

  const pin = argValue("--contract") ? undefined : wranglerVar(network, "LUMENDROP_OWNER_PIN");
  if (argValue("--contract")) {
    console.log(`  pin    not compared: --contract names another escrow than wrangler.toml's.`);
    if (check) process.exit(1);
    return;
  }
  if (pin === undefined) {
    console.log(`  pin    wrangler.toml declares no LUMENDROP_OWNER_PIN for ${network}. To pin: LUMENDROP_OWNER_PIN = "${line}"`);
    if (check) process.exit(1);
    return;
  }
  const expected = parseControl(pin);
  if (!expected) {
    console.log(`  pin    wrangler.toml holds "${pin}", which is not a line this tool writes. To pin: LUMENDROP_OWNER_PIN = "${line}"`);
    if (check) process.exit(1);
    return;
  }
  const changes = controlChanges(expected, seen.control);
  if (changes.length === 0) {
    console.log(`  pin    matches wrangler.toml's LUMENDROP_OWNER_PIN for ${network}.`);
    return;
  }
  console.log(`  pin    DIFFERS from wrangler.toml's LUMENDROP_OWNER_PIN for ${network}:`);
  for (const c of changes) console.log(`           - ${c}`);
  console.log(`         pinned: ${describeControl(expected)}`);
  console.log(`         If the change was planned: LUMENDROP_OWNER_PIN = "${line}", then deploy that Worker.`);
  console.log(`         If it was not: ops/RUNBOOK_SPONSOR_KEY.md section 4.`);
  if (check) process.exit(1);
}

main().catch((e) => {
  console.error(`${CLI}: ${(e as Error).message}`);
  process.exit(1);
});
