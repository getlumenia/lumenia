/**
 * SEP-55 contract build verification, the reading side: from the wasm hash a contract runs to the
 * public workflow run and the commit that built it.
 *
 * The steps are SEP-55's "Attestation Verification Flow"
 * (https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0055.md):
 *   1. the sha256 of the wasm the contract runs (its instance's executable),
 *   2-4. the wasm's `contractmetav0` custom section and its `source_repo=github:<owner>/<repo>`,
 *   5. GET https://api.github.com/repos/<owner>/<repo>/attestations/sha256:<hash>,
 *   6. the first attestation's DSSE payload, an in-toto Statement v1,
 *   7. whose subject digest must be that hash,
 *   8. whose first resolved dependency must be that repository,
 *   9. and which names the commit it was built at.
 *
 * What this does NOT do is check the attestation's signature. That is the Sigstore check
 * `gh attestation verify <wasm> --repo <owner>/<repo>` performs (the release notes of
 * .github/workflows/contract-release.yml name it); SEP-55's own flow stops at the claims, and so
 * does this. A wasm that carries no `source_repo` (LumenDrop before 0.4.0) can still be looked
 * up by hash in a repository the caller already knows (`lookupAttestation` takes the repo).
 */

export interface MetaEntry {
  key: string;
  val: string;
}

export interface SourceRepo {
  owner: string;
  repo: string;
}

export interface BuildProvenance {
  /** The attested wasm sha256 (lower-case hex). */
  sha256: string;
  /** "owner/repo" the build came from. */
  repository: string;
  /** The git commit the workflow built (40 hex). */
  commit: string;
  /** The git ref the workflow ran on, e.g. "refs/tags/lumen-drop-v0.4.0", when it says. */
  ref: string | null;
  /** The workflow file, e.g. ".github/workflows/contract-release.yml", when it says. */
  workflow: string | null;
  /** The workflow run, e.g. "https://github.com/o/r/actions/runs/1/attempts/1", when it says. */
  run: string | null;
}

export type AttestationLookup =
  | { status: "attested"; provenance: BuildProvenance }
  | { status: "none" }
  | { status: "invalid"; reason: string }
  | { status: "unreachable"; reason: string };

const HEX64 = /^[0-9a-f]{64}$/;

/* ------------------------------- the wasm side ------------------------------- */

/** One unsigned LEB128 (u32) at `at`; returns the value and the offset after it. */
function leb128(bytes: Uint8Array, at: number): [number, number] {
  let value = 0;
  let shift = 0;
  for (let i = at; i < bytes.length && shift < 35; i += 1) {
    const b = bytes[i];
    value += (b & 0x7f) * 2 ** shift;
    if ((b & 0x80) === 0) return [value, i + 1];
    shift += 7;
  }
  throw new Error("wasm: a truncated or overlong LEB128 length");
}

/** Every custom section (id 0) of a wasm module, in order, with its name and content. */
export function customSections(wasm: Uint8Array): Array<{ name: string; content: Uint8Array }> {
  const magic = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  if (wasm.length < 8 || magic.some((b, i) => wasm[i] !== b)) throw new Error("wasm: not a version-1 wasm module");
  const out: Array<{ name: string; content: Uint8Array }> = [];
  let at = 8;
  while (at < wasm.length) {
    const id = wasm[at];
    const [size, body] = leb128(wasm, at + 1);
    const end = body + size;
    if (end > wasm.length) throw new Error(`wasm: section ${id} runs past the end of the module`);
    if (id === 0) {
      const [nameLen, nameAt] = leb128(wasm, body);
      if (nameAt + nameLen > end) throw new Error("wasm: a custom section's name runs past the section");
      const name = new TextDecoder("utf-8", { fatal: true }).decode(wasm.subarray(nameAt, nameAt + nameLen));
      out.push({ name, content: wasm.subarray(nameAt + nameLen, end) });
    }
    at = end;
  }
  return out;
}

/** XDR `string<>` at `at`: a big-endian u32 length, the bytes, zero padding to 4. */
function xdrString(bytes: Uint8Array, at: number): [string, number] {
  if (at + 4 > bytes.length) throw new Error("contractmetav0: truncated string length");
  const len = new DataView(bytes.buffer, bytes.byteOffset + at, 4).getUint32(0);
  const start = at + 4;
  const end = start + len;
  if (end > bytes.length) throw new Error("contractmetav0: truncated string");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(start, end));
  return [text, end + ((4 - (len % 4)) % 4)];
}

/**
 * The contract metadata a Soroban wasm carries: every `contractmetav0` section, read as the
 * stream of `SCMetaEntry` XDR values it is (kind SC_META_V0 = 0, then key and val strings).
 */
export function contractMeta(wasm: Uint8Array): MetaEntry[] {
  const out: MetaEntry[] = [];
  for (const s of customSections(wasm)) {
    if (s.name !== "contractmetav0") continue;
    let at = 0;
    while (at < s.content.length) {
      if (at + 4 > s.content.length) throw new Error("contractmetav0: truncated entry kind");
      const kind = new DataView(s.content.buffer, s.content.byteOffset + at, 4).getUint32(0);
      if (kind !== 0) throw new Error(`contractmetav0: unknown entry kind ${kind}`);
      const [key, afterKey] = xdrString(s.content, at + 4);
      const [val, next] = xdrString(s.content, afterKey);
      out.push({ key, val });
      at = next;
    }
  }
  return out;
}

/** The repository a wasm names in `source_repo` (SEP-55 allows only the `github:` form today). */
export function sourceRepo(meta: MetaEntry[]): SourceRepo | null {
  const v = meta.find((m) => m.key === "source_repo")?.val;
  const m = v ? /^github:([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/.exec(v) : null;
  return m ? { owner: m[1], repo: m[2] } : null;
}

/* ---------------------------- the attestation side ---------------------------- */

export function attestationUrl(repo: SourceRepo, sha256: string): string {
  return `https://api.github.com/repos/${repo.owner}/${repo.repo}/attestations/sha256:${sha256}`;
}

const obj = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

/** The in-toto statement inside one attestation's DSSE envelope, or a reason it is not there. */
export function statementOf(attestation: unknown): Record<string, unknown> | string {
  const payload = str(obj(obj(obj(attestation)?.bundle)?.dsseEnvelope)?.payload);
  if (!payload) return "the attestation carries no DSSE payload";
  try {
    const parsed = obj(JSON.parse(Buffer.from(payload, "base64").toString("utf8")));
    return parsed ?? "the DSSE payload is not a JSON object";
  } catch {
    return "the DSSE payload is not base64 JSON";
  }
}

/**
 * SEP-55 steps 7-9 on one in-toto statement: the subject is `sha256`, the first resolved
 * dependency is `repo`, and it names a commit. Returns the provenance or why it fails.
 */
export function checkStatement(statement: Record<string, unknown>, sha256: string, repo: SourceRepo): BuildProvenance | string {
  const want = sha256.toLowerCase();
  if (!HEX64.test(want)) return "the hash to check is not 64 hex characters";
  const subjects = Array.isArray(statement.subject) ? statement.subject : [];
  const digest = str(obj(obj(subjects[0])?.digest)?.sha256)?.toLowerCase();
  if (digest !== want) return `the attested subject is ${digest ?? "missing"}, not ${want}`;
  const build = obj(obj(statement.predicate)?.buildDefinition);
  const deps = Array.isArray(build?.resolvedDependencies) ? build.resolvedDependencies : [];
  const uri = str(obj(deps[0])?.uri);
  const repoUri = `git+https://github.com/${repo.owner}/${repo.repo}`;
  if (!uri || !(uri === repoUri || uri.startsWith(`${repoUri}@`)) ) {
    return `the build's source is ${uri ?? "missing"}, not ${repoUri}`;
  }
  const commit = str(obj(obj(deps[0])?.digest)?.gitCommit);
  if (!commit || !/^[0-9a-f]{40}$/.test(commit)) return "the attestation names no git commit";
  const wf = obj(obj(build?.externalParameters)?.workflow);
  const run = str(obj(obj(obj(statement.predicate)?.runDetails)?.metadata)?.invocationId);
  return {
    sha256: want,
    repository: `${repo.owner}/${repo.repo}`,
    commit,
    ref: str(wf?.ref),
    workflow: str(wf?.path),
    run,
  };
}

/** What a fetch looks like to `lookupAttestation` (the global fetch fits). */
export type FetchLike = (url: string, init?: { headers?: Record<string, string> }) => Promise<{
  status: number;
  json(): Promise<unknown>;
}>;

/**
 * SEP-55 steps 5-9 against the GitHub API: `attested` with the provenance, `none` when GitHub has
 * no attestation for the hash (404 or an empty list), `invalid` when it has one that fails a
 * check, `unreachable` when the API could not be asked (rate limit, outage). An attestation whose
 * bundle the list omits is fetched from its `bundle_url`. Pass a token to raise the rate limit.
 */
export async function lookupAttestation(
  fetchFn: FetchLike,
  repo: SourceRepo,
  sha256: string,
  token?: string,
): Promise<AttestationLookup> {
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  let body: unknown;
  try {
    const res = await fetchFn(attestationUrl(repo, sha256), { headers });
    if (res.status === 404) return { status: "none" };
    if (res.status !== 200) return { status: "unreachable", reason: `GitHub answered ${res.status}` };
    body = await res.json();
  } catch (e) {
    return { status: "unreachable", reason: (e as Error).message };
  }
  const list = obj(body)?.attestations;
  if (!Array.isArray(list) || list.length === 0) return { status: "none" };
  let first: unknown = list[0];
  if (!obj(obj(first)?.bundle)) {
    const url = str(obj(first)?.bundle_url);
    if (!url) return { status: "invalid", reason: "the attestation has neither a bundle nor a bundle_url" };
    try {
      // The token is for api.github.com only: a bundle_url comes from the API's answer and may
      // point anywhere, so it is fetched without it.
      const { authorization: _token, ...plain } = headers;
      const res = await fetchFn(url, { headers: url.startsWith("https://api.github.com/") ? headers : plain });
      if (res.status !== 200) return { status: "unreachable", reason: `the bundle URL answered ${res.status}` };
      first = { bundle: await res.json() };
    } catch (e) {
      return { status: "unreachable", reason: (e as Error).message };
    }
  }
  const statement = statementOf(first);
  if (typeof statement === "string") return { status: "invalid", reason: statement };
  const checked = checkStatement(statement, sha256, repo);
  return typeof checked === "string" ? { status: "invalid", reason: checked } : { status: "attested", provenance: checked };
}

/**
 * contracts/lumen-drop/release-pins.txt, parsed: version -> sha256 (and back). Lines are
 * `version sha256 note...`; `#` starts a comment.
 */
export function parsePins(text: string): Array<{ version: string; sha256: string }> {
  const out: Array<{ version: string; sha256: string }> = [];
  for (const raw of text.split("\n")) {
    const line = raw.replace(/#.*/, "").trim();
    if (!line) continue;
    const [version, sha256] = line.split(/\s+/);
    if (version && sha256 && HEX64.test(sha256)) out.push({ version, sha256 });
  }
  return out;
}
