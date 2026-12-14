/**
 * BUILD ATTESTATION TESTS (SEP-55, offline): lib/build-attestation.ts, the reading side of the
 * contract release workflow (.github/workflows/contract-release.yml).
 *
 *   [1] the wasm side: custom sections, the contractmetav0 entries, source_repo
 *   [2] one attestation statement: subject digest, source repository, commit (SEP-55 steps 7-9)
 *   [3] the GitHub lookup: 404, an empty list, a good answer, a bundle only by URL, refusals,
 *       an unreachable API
 *   [4] release-pins.txt as the workflow and the CLI read it
 *
 * RUN: pnpm --filter @lumenia/sponsor test:build-attestation   (no network, no keys)
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  checkStatement,
  contractMeta,
  customSections,
  lookupAttestation,
  parsePins,
  sourceRepo,
  type FetchLike,
} from "./lib/build-attestation.js";

let pass = 0;
let fail = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`  ${ok ? "✔" : "✗"} ${name}${detail ? `  (${detail})` : ""}`);
  if (ok) pass++;
  else fail++;
};
const throwsWith = (fn: () => unknown, needle: string): boolean => {
  try {
    fn();
    return false;
  } catch (e) {
    return (e as Error).message.includes(needle);
  }
};

/* ------------------------------ a wasm builder ------------------------------ */

const leb = (n: number): number[] => {
  const out: number[] = [];
  do {
    let b = n & 0x7f;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return out;
};
const xdrString = (s: string): number[] => {
  const b = [...Buffer.from(s, "utf8")];
  const len = [(b.length >>> 24) & 0xff, (b.length >>> 16) & 0xff, (b.length >>> 8) & 0xff, b.length & 0xff];
  return [...len, ...b, ...new Array((4 - (b.length % 4)) % 4).fill(0)];
};
const metaEntry = (key: string, val: string): number[] => [0, 0, 0, 0, ...xdrString(key), ...xdrString(val)];
const section = (id: number, body: number[]): number[] => [id, ...leb(body.length), ...body];
const custom = (name: string, content: number[]): number[] => {
  const n = [...Buffer.from(name, "utf8")];
  return section(0, [...leb(n.length), ...n, ...content]);
};
const wasm = (...sections: number[][]): Uint8Array =>
  Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...sections.flat()]);

/* ------------------------------ a statement builder ------------------------------ */

const SHA = "29828751e4a31fd8f6cd7c3d88ea48e4e26fc3e065e9179e47a4476552c89b06";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const REPO = { owner: "getlumenia", repo: "lumenia" };
const statement = (over: { sha?: string; uri?: string; commit?: string | null } = {}) => ({
  _type: "https://in-toto.io/Statement/v1",
  subject: [{ name: "lumen_drop-0.4.0.wasm", digest: { sha256: over.sha ?? SHA } }],
  predicateType: "https://slsa.dev/provenance/v1",
  predicate: {
    buildDefinition: {
      externalParameters: {
        workflow: { ref: "refs/tags/lumen-drop-v0.4.0", repository: "https://github.com/getlumenia/lumenia", path: ".github/workflows/contract-release.yml" },
      },
      resolvedDependencies: [
        { uri: over.uri ?? "git+https://github.com/getlumenia/lumenia@refs/tags/lumen-drop-v0.4.0", digest: over.commit === null ? {} : { gitCommit: over.commit ?? COMMIT } },
      ],
    },
    runDetails: { metadata: { invocationId: "https://github.com/getlumenia/lumenia/actions/runs/7/attempts/1" } },
  },
});
const bundle = (st: unknown) => ({
  dsseEnvelope: { payload: Buffer.from(JSON.stringify(st)).toString("base64"), payloadType: "application/vnd.in-toto+json", signatures: [] },
});
const fakeFetch = (routes: Record<string, { status: number; body?: unknown } | Error>): { fetch: FetchLike; calls: string[]; auth: Array<string | undefined> } => {
  const calls: string[] = [];
  const auth: Array<string | undefined> = [];
  return {
    calls,
    auth,
    fetch: async (url, init) => {
      calls.push(url);
      auth.push(init?.headers?.authorization);
      const r = routes[url];
      if (!r) return { status: 404, json: async () => ({ message: "Not Found" }) };
      if (r instanceof Error) throw r;
      return { status: r.status, json: async () => r.body };
    },
  };
};
const API = `https://api.github.com/repos/getlumenia/lumenia/attestations/sha256:${SHA}`;

async function main(): Promise<void> {
  console.log("============================================================");
  console.log(" BUILD ATTESTATION TESTS (SEP-55, offline)");
  console.log("============================================================");

  console.log("\n[1] the wasm side");
  {
    const big = "x".repeat(200); // a section over 127 bytes: a two-byte LEB128 size
    const w = wasm(
      section(1, [0x60, 0x00, 0x00]), // a type section, skipped
      custom("contractenvmetav0", [1, 2, 3, 4]),
      custom("contractmetav0", [...metaEntry("binver", "0.4.0"), ...metaEntry("source_repo", "github:getlumenia/lumenia"), ...metaEntry("note", big)]),
      custom("contractmetav0", metaEntry("cliver", "30.0.1#f2a7b741")),
    );
    const names = customSections(w).map((s) => s.name);
    check("custom sections are read in order and other sections skipped", names.join(",") === "contractenvmetav0,contractmetav0,contractmetav0", names.join(","));
    const meta = contractMeta(w);
    check("every contractmetav0 entry is read, across sections, in order",
      meta.map((m) => m.key).join(",") === "binver,source_repo,note,cliver", meta.map((m) => m.key).join(","));
    check("a long value (two-byte section size, padded string) reads back whole", meta.find((m) => m.key === "note")?.val === big);
    const repo = sourceRepo(meta);
    check("source_repo names the repository", repo?.owner === "getlumenia" && repo?.repo === "lumenia");
    check("a wasm without source_repo names none (0.3.0 and earlier)", sourceRepo(contractMeta(wasm(custom("contractmetav0", metaEntry("binver", "0.3.0"))))) === null);
    for (const bad of ["gitlab:getlumenia/lumenia", "github:getlumenia", "github:getlumenia/lumenia/extra", "github:/lumenia", "github:get lumenia/lumenia"]) {
      check(`source_repo "${bad}" is not accepted`, sourceRepo([{ key: "source_repo", val: bad }]) === null);
    }
    check("not a wasm module: refused", throwsWith(() => customSections(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8])), "not a version-1 wasm"));
    const truncated = wasm(custom("contractmetav0", metaEntry("binver", "0.4.0"))).slice(0, 20);
    check("a section running past the end: refused", throwsWith(() => customSections(truncated), "past the end"));
    check("an entry of an unknown kind: refused", throwsWith(() => contractMeta(wasm(custom("contractmetav0", [0, 0, 0, 7, ...xdrString("k"), ...xdrString("v")]))), "unknown entry kind 7"));
    check("a string cut short inside the section: refused", throwsWith(() => contractMeta(wasm(custom("contractmetav0", [0, 0, 0, 0, 0, 0, 0, 9, 65]))), "truncated string"));
  }

  console.log("\n[2] one attestation statement (SEP-55 steps 7-9)");
  {
    const ok = checkStatement(statement(), SHA, REPO);
    check("a matching statement gives the commit, the ref, the workflow and the run",
      typeof ok === "object" && ok.commit === COMMIT && ok.ref === "refs/tags/lumen-drop-v0.4.0" && ok.workflow === ".github/workflows/contract-release.yml" && ok.run?.endsWith("/runs/7/attempts/1") === true);
    check("the hash is compared without regard to case", typeof checkStatement(statement(), SHA.toUpperCase(), REPO) === "object");
    const other = checkStatement(statement({ sha: "00".repeat(32) }), SHA, REPO);
    check("a statement about another file is refused", typeof other === "string" && other.includes("attested subject"), String(other));
    const fork = checkStatement(statement({ uri: "git+https://github.com/someone/lumenia@refs/heads/main" }), SHA, REPO);
    check("a build from another repository is refused", typeof fork === "string" && fork.includes("not git+https://github.com/getlumenia/lumenia"), String(fork));
    const prefix = checkStatement(statement({ uri: "git+https://github.com/getlumenia/lumenia-evil@refs/heads/main" }), SHA, REPO);
    check("a repository that merely starts with the same name is refused", typeof prefix === "string");
    check("a statement with no commit is refused", typeof checkStatement(statement({ commit: null }), SHA, REPO) === "string");
    check("a commit that is not 40 hex is refused", typeof checkStatement(statement({ commit: "main" }), SHA, REPO) === "string");
    check("a hash to check that is not 64 hex is refused", typeof checkStatement(statement(), "abc", REPO) === "string");
  }

  console.log("\n[3] the GitHub lookup (SEP-55 steps 5-9)");
  {
    const none = await lookupAttestation(fakeFetch({}).fetch, REPO, SHA);
    check("404: no attestation", none.status === "none");
    const empty = await lookupAttestation(fakeFetch({ [API]: { status: 200, body: { attestations: [] } } }).fetch, REPO, SHA);
    check("an empty list: no attestation", empty.status === "none");
    const f = fakeFetch({ [API]: { status: 200, body: { attestations: [{ bundle: bundle(statement()), repository_id: 1 }] } } });
    const good = await lookupAttestation(f.fetch, REPO, SHA, "token-123");
    check("a good answer: attested, with the commit", good.status === "attested" && good.provenance.commit === COMMIT);
    check("  ...asked at the SEP-55 URL, once", f.calls.length === 1 && f.calls[0] === API);
    const BUNDLE = "https://example.invalid/bundle/1";
    const byUrl = fakeFetch({
      [API]: { status: 200, body: { attestations: [{ bundle_url: BUNDLE, repository_id: 1 }] } },
      [BUNDLE]: { status: 200, body: bundle(statement()) },
    });
    const viaUrl = await lookupAttestation(byUrl.fetch, REPO, SHA, "token-123");
    check("a list that omits the bundle: it is fetched from bundle_url", viaUrl.status === "attested" && byUrl.calls.length === 2 && byUrl.calls[1] === BUNDLE);
    check("  ...and the token went to api.github.com only, never to the bundle's host",
      byUrl.auth[0] === "Bearer token-123" && byUrl.auth[1] === undefined);
    const wrong = await lookupAttestation(fakeFetch({ [API]: { status: 200, body: { attestations: [{ bundle: bundle(statement({ sha: "11".repeat(32) })) }] } } }).fetch, REPO, SHA);
    check("an attestation about another file: invalid, with the reason", wrong.status === "invalid" && wrong.reason.includes("attested subject"));
    const garbage = await lookupAttestation(fakeFetch({ [API]: { status: 200, body: { attestations: [{ bundle: { dsseEnvelope: { payload: "@@@" } } }] } } }).fetch, REPO, SHA);
    check("a payload that is not base64 JSON: invalid", garbage.status === "invalid");
    const neither = await lookupAttestation(fakeFetch({ [API]: { status: 200, body: { attestations: [{ repository_id: 1 }] } } }).fetch, REPO, SHA);
    check("neither a bundle nor a bundle_url: invalid", neither.status === "invalid");
    const limited = await lookupAttestation(fakeFetch({ [API]: { status: 403, body: { message: "API rate limit exceeded" } } }).fetch, REPO, SHA);
    check("a rate limit (403): unreachable, not 'none'", limited.status === "unreachable" && limited.reason.includes("403"));
    const down = await lookupAttestation(fakeFetch({ [API]: new Error("getaddrinfo ENOTFOUND api.github.com") }).fetch, REPO, SHA);
    check("an API that cannot be reached: unreachable", down.status === "unreachable" && down.reason.includes("ENOTFOUND"));
  }

  console.log("\n[4] release-pins.txt");
  {
    const here = dirname(fileURLToPath(import.meta.url));
    const text = readFileSync(join(here, "..", "..", "..", "contracts", "lumen-drop", "release-pins.txt"), "utf8");
    const pins = parsePins(text);
    check("the pins file parses: every version once, every hash 64 hex",
      pins.length >= 2 && new Set(pins.map((p) => p.version)).size === pins.length && pins.every((p) => /^[0-9a-f]{64}$/.test(p.sha256)));
    // The pins are what the public Linux runner builds (CI's contract-pin job, 2026-12-13). The macOS
    // builds of the same source that testnet runs have other bytes: the file names them, as comments.
    const MAC_BUILDS = ["eaa7113b4ee75b8228caf161b8b5b29a99322d4ab4e29b513b191c7dbd1289e1", "29828751e4a31fd8f6cd7c3d88ea48e4e26fc3e065e9179e47a4476552c89b06"];
    check("0.3.0 is pinned to the public runner's build, and the macOS builds testnet runs are named but never pinned",
      pins.find((p) => p.version === "0.3.0")?.sha256 === "a51afdd3b3111a5597bb1fcb2aa2343b880dc0dab3cecf28627dfa2890981366" &&
        MAC_BUILDS.every((h) => text.includes(h) && !pins.some((p) => p.sha256 === h)));
    check("every pin names the program behind it, so a build from another machine can be compared",
      pins.every((p) => new RegExp(`^# program ${p.version.replaceAll(".", "\\.")}  [0-9a-f]{64}$`, "m").test(text)) && /^# source  0\.3\.0  [0-9a-f]{40}$/m.test(text));
    const cargo = readFileSync(join(here, "..", "..", "..", "contracts", "lumen-drop", "Cargo.toml"), "utf8");
    const version = /^version = "([^"]+)"$/m.exec(cargo)?.[1];
    check("the crate's own version has a pin (the release workflow refuses a version without one)", pins.some((p) => p.version === version), version);
    check("comments and blank lines are ignored, a line without a hash is not a pin",
      parsePins("# c\n\n1.0.0 nothex\n2.0.0 " + "ab".repeat(32) + " note # tail\n").length === 1);
    const wf = readFileSync(join(here, "..", "..", "..", ".github", "workflows", "contract-release.yml"), "utf8");
    const ci = readFileSync(join(here, "..", "..", "..", ".github", "workflows", "ci.yml"), "utf8");
    const pinOf = (y: string, k: string) => new RegExp(`${k}: "([^"]+)"`).exec(y)?.[1];
    check("the release builds with the stellar-cli CI pins (version and tarball sha256)",
      pinOf(wf, "STELLAR_CLI_VERSION") === pinOf(ci, "STELLAR_CLI_VERSION") && pinOf(wf, "STELLAR_CLI_SHA256") === pinOf(ci, "STELLAR_CLI_SHA256"));
    check("the release pins rustc (the version is stamped into the wasm)", pinOf(wf, "RUST_TOOLCHAIN") === "1.96.0");
    // The release workflow runs only on a tag. CI rebuilds with the same compiler on the same runner
    // image on every push and compares with the pin, so a pin that does not reproduce is seen first.
    const pinJob = /\n  contract-pin:\n([\s\S]*?)\n  [a-z-]+:\n/.exec(ci)?.[1] ?? "";
    check("CI rebuilds the escrow with the release's rustc and compares it with release-pins.txt",
      pinOf(ci, "LUMENDROP_RUST_TOOLCHAIN") === pinOf(wf, "RUST_TOOLCHAIN") &&
        pinJob.includes("toolchain: ${{ env.LUMENDROP_RUST_TOOLCHAIN }}") &&
        pinJob.includes("stellar contract build --locked") &&
        pinJob.includes("release-pins.txt") &&
        /if \[ "\$pin" != "\$built" \]; then[\s\S]*?exit 1/.test(pinJob));
    check("the same job holds the public build to the program testnet has, and builds 0.3.0 from its own commit",
      (pinJob.match(/wasm-program\.py --expect/g) ?? []).length === 2 && pinJob.includes('git worktree add --detach "$RUNNER_TEMP/v0.3.0" "$(note source)"'));
    check("on the release's runner image, and as a job the merge gate waits for",
      /runs-on: (\S+)/.exec(pinJob)?.[1] === /runs-on: (\S+)/.exec(wf)?.[1] && /needs: \[[^\]]*\bcontract-pin\b[^\]]*\]/.test(ci));
    check("the release attests before it publishes, and only after the pin check",
      wf.indexOf("reproduces the pinned hash") < wf.indexOf("attest-build-provenance") && wf.indexOf("attest-build-provenance") < wf.indexOf("gh release"));
  }

  console.log("\n============================================================");
  console.log(fail === 0 ? ` ✅ BUILD ATTESTATION TESTS PASS (${pass}/${pass + fail})` : ` ❌ ${fail} FAILURES (${pass} passed)`);
  console.log("============================================================");
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
