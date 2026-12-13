/**
 * Which build runs the escrow, read-only: the wasm hash its instance executes, that code's
 * contract metadata, the release it is (contracts/lumen-drop/release-pins.txt) and its SEP-55
 * build attestation, with the commit and the workflow run (lib/build-attestation.ts).
 *
 *   pnpm --filter @lumenia/sponsor build-attestation --network testnet|mainnet
 *        [--contract C...] [--repo owner/repo] [--wasm-hash <hex>] [--require]
 *
 *   --contract   the escrow (default: the one the network's Worker reports on /health)
 *   --repo       where to look a hash up when its wasm names no source_repo (LumenDrop before
 *                0.4.0); default getlumenia/lumenia
 *   --wasm-hash  check this hash instead of the running one (a PROPOSED upgrade, say); the code
 *                must be uploaded to the network
 *   --require    exit 1 unless the code is attested and its attestation checks out
 *
 * GITHUB_TOKEN, when set, raises GitHub's rate limit; it is sent to api.github.com and nowhere else.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { rpc, xdr } from "@stellar/stellar-sdk";
import { contractMeta, lookupAttestation, parsePins, sourceRepo, type SourceRepo } from "../lib/build-attestation.js";
import { codeKey, instanceKey, readInstance } from "../lib/escrow-snapshot.js";
import { defaultSorobanRpc } from "../lib/config.js";
import { argFail, argValue, networkArg, readDeployment } from "./deployment.js";

const CLI = "build-attestation";

async function entryData(server: rpc.Server, key: xdr.LedgerKey, what: string): Promise<xdr.LedgerEntryData> {
  const res = await server.getLedgerEntries(key);
  const e = res.entries[0];
  if (!e) throw new Error(`${what} is not on the ledger (archived or never written)`);
  return e.val;
}

async function main(): Promise<void> {
  const network = networkArg(CLI);
  const require = process.argv.includes("--require");
  const repoArg = argValue("--repo") ?? "getlumenia/lumenia";
  const m = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/.exec(repoArg);
  if (!m) argFail(CLI, `--repo must be owner/repo, not ${repoArg}`);
  const fallback: SourceRepo = { owner: m[1], repo: m[2] };
  const dep = await readDeployment(CLI, network, { contract: argValue("--contract") });
  const server = new rpc.Server(process.env.SOROBAN_RPC_URL ?? defaultSorobanRpc(network));

  let hash = argValue("--wasm-hash")?.toLowerCase();
  if (hash !== undefined && !/^[0-9a-f]{64}$/.test(hash)) argFail(CLI, "--wasm-hash must be 64 hex characters");
  if (!hash) {
    const inst = readInstance(await entryData(server, instanceKey(dep.contract), "the escrow's instance"));
    if (!inst.wasmHash) throw new Error("the escrow runs a built-in executable, not a wasm");
    hash = inst.wasmHash.toString("hex");
  }
  const code = Buffer.from((await entryData(server, codeKey(Buffer.from(hash, "hex")), `the code ${hash.slice(0, 12)}...`)).contractCode().code());
  const actual = createHash("sha256").update(code).digest("hex");
  if (actual !== hash) throw new Error(`the code entry hashes to ${actual}, not ${hash}`);

  const meta = contractMeta(code);
  const metaVal = (k: string) => meta.find((e) => e.key === k)?.val ?? "-";
  const here = dirname(fileURLToPath(import.meta.url));
  const pins = parsePins(readFileSync(join(here, "..", "..", "..", "..", "contracts", "lumen-drop", "release-pins.txt"), "utf8"));
  const pinned = pins.find((p) => p.sha256 === hash);
  const named = sourceRepo(meta);
  const repo = named ?? fallback;

  console.log(`${network} escrow ${dep.contract}`);
  console.log(`  ${argValue("--wasm-hash") ? "checked" : "running"} wasm  ${hash} (${code.length} bytes)`);
  console.log(`  meta          binver ${metaVal("binver")}, cliver ${metaVal("cliver")}, rsver ${metaVal("rsver")}`);
  console.log(`  source_repo   ${named ? `github:${named.owner}/${named.repo}` : `none in the wasm (looked up by hash in ${repo.owner}/${repo.repo})`}`);
  console.log(`  release pin   ${pinned ? `LumenDrop ${pinned.version} (release-pins.txt)` : "not a pinned release"}`);

  const found = await lookupAttestation(fetch as never, repo, hash, process.env.GITHUB_TOKEN);
  switch (found.status) {
    case "attested": {
      const p = found.provenance;
      console.log(`  attestation   built by ${p.workflow ?? "a workflow"} at ${p.ref ?? "an unnamed ref"}`);
      console.log(`                commit ${p.commit} (https://github.com/${p.repository}/commit/${p.commit})`);
      if (p.run) console.log(`                run ${p.run}`);
      console.log(`  signature     not checked here: gh attestation verify <the wasm> --repo ${p.repository}`);
      break;
    }
    case "none":
      console.log(`  attestation   NONE: ${repo.owner}/${repo.repo} has no build attestation for this hash`);
      break;
    case "invalid":
      console.log(`  attestation   INVALID: ${found.reason}`);
      break;
    case "unreachable":
      console.log(`  attestation   NOT CHECKED: ${found.reason}${process.env.GITHUB_TOKEN ? "" : " (set GITHUB_TOKEN to raise the rate limit)"}`);
      break;
  }
  if (require && found.status !== "attested") process.exit(1);
}

main().catch((e) => {
  console.error(`${CLI}: ${(e as Error).message}`);
  process.exit(1);
});
