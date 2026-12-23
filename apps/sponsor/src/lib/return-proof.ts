/**
 * THE RETURN PROOF (SOW 3 D2): one link nobody opened, and the transaction that sent it back, read
 * from the ledger and checked.
 *
 * "the mainnet link that nobody opened and its return transaction, whose signer is not the sender"
 *
 * The link's life is put together from what anybody can read: the record the escrow keeps for it
 * (who funded it, how much, until when), the events the escrow published about it, and the return
 * transaction itself on Horizon. Then each thing the sentence above claims is checked on its own:
 *
 *   - the transaction makes ONE call, the escrow's `return_drop` / `return_pool`, for this link;
 *   - it closed after the expiry the escrow stored;
 *   - it made one payment, from the escrow to the stored sender: all of a one-to-one link (so nobody
 *     had claimed it), or what nobody took of a group link;
 *   - every signature on it is by a key of the account that paid the fee or of the one that sourced
 *     the call (its own key, or one its signer list names: a sponsor on AWS KMS signs with such a
 *     key), none is by a key of the sender, and no authorization was attached for anybody.
 *
 * Nothing here holds a key, signs or sends. All I/O is injected, so test-return-proof.ts plays the
 * escrow, the RPC and Horizon; src/cli/return-proof.ts wires the real ones.
 */
import { Address, FeeBumpTransaction, Keypair, Networks, TransactionBuilder, scValToNative, xdr } from "@stellar/stellar-sdk";
import type { StellarNetwork } from "./config.js";
import type { ReturnKind } from "./return-index.js";
import { RETURN_METHODS } from "./v2-return.js";

/** What the escrow keeps for a link, settled or not. */
export interface LinkRecord {
  sender: string;
  /**
   * A one-to-one link's amount, or a group link's shares together, in the token's seven decimals.
   * (A pot that does not divide holds a few units more; they go back with the rest.)
   */
  amount: bigint;
  /** Unix seconds. */
  expiry: number;
  /** Nothing of it is left in the escrow. */
  settled: boolean;
  /**
   * Group links only. How many shares were taken is not here: a return closes the pot by marking
   * every share taken, so that number is read from what came back and from the escrow's events.
   */
  shares?: { of: number; each: bigint };
}

/** One event the escrow published about a link. */
export interface LinkEvent {
  /** The contract's own name for it: deposit, newpool, claim, share, reclaim, repool, returned, pool_returned. */
  name: string;
  hash: string;
  ledger: number;
  /** ISO-8601, the ledger's close. */
  at: string;
  sender?: string;
  payout?: string;
  amount?: bigint;
}

/** The fields of Horizon's transaction this proof reads. */
export interface HorizonTransaction {
  successful: boolean;
  source_account: string;
  fee_account: string;
  fee_charged: string | number;
  created_at: string;
  ledger: number;
  envelope_xdr: string;
}

/** The fields of Horizon's operation this proof reads. */
export interface HorizonOperation {
  type: string;
  parameters?: { value: string }[] | null;
  asset_balance_changes?: { type: string; from?: string; to?: string; amount: string; asset_code?: string; asset_issuer?: string }[] | null;
}

export interface ReturnProofInput {
  network: StellarNetwork;
  contract: string;
  link: { linkHex: string; kind: ReturnKind };
  /** The account the deployment pays relayed fees from: named in the block when it sent the return. */
  sponsorAccount?: string;
  usdcIssuer?: string;
  /** The return's transaction, when the caller knows it. Otherwise it is looked for. */
  hash?: string;
  /** The deposit's transaction, when the caller knows it. */
  depositHash?: string;
}

export interface ReturnProofDeps {
  /** `get_drop` / `get_pool`, or null when the escrow has no record of the link. */
  record(): Promise<LinkRecord | null>;
  /** What the escrow published about the link, oldest first, as far back as the RPC keeps events (about seven days). */
  events(): Promise<LinkEvent[]>;
  /**
   * The return the sponsor keeps a receipt of. Asked only once the escrow holds nothing for the
   * link, because the same question about a link that is due makes the sponsor send it home.
   */
  receipt(): Promise<string | null>;
  /** The deposit, looked for in older history; called only when the events do not reach back to it. */
  olderDeposit?(record: LinkRecord): Promise<{ hash: string; at: string } | null>;
  transaction(hash: string): Promise<HorizonTransaction | null>;
  operations(hash: string): Promise<HorizonOperation[]>;
  /** The keys an account's signer list lets sign for it. Its own key needs no list. */
  signers?(account: string): Promise<string[]>;
}

export interface ProofCheck {
  what: string;
  ok: boolean;
  /** What was found, when it is not simply what the check says. */
  found?: string;
}

export interface ReturnProof {
  network: StellarNetwork;
  contract: string;
  linkHex: string;
  kind: ReturnKind;
  record: LinkRecord;
  deposit: { hash: string; at: string } | null;
  /** Group links: how many shares people took before the rest came back, and the claims the events still show. */
  taken: number;
  shares: { hash: string; at: string; payout?: string }[];
  returned: {
    hash: string;
    ledger: number;
    at: string;
    /** Seconds between the stored expiry and the return. */
    after: number;
    amount: bigint;
    to: string;
    source: string;
    payer: string;
    feeStroops: string;
    signatures: number;
    /** Whose they are, the fee payer's first: null for a key that neither account lists. */
    signers: (string | null)[];
    /** The stored sender is the source, the fee payer or among the signatures. Never, in a return. */
    senderSigned: boolean;
    /** The deployment's own account paid: its sweep, or an ask through /v2-return. */
    bySponsor: boolean;
  };
  checks: ProofCheck[];
  pass: boolean;
}

/** The link's life does not show a return that can be checked. The message says which part is missing. */
export class ReturnProofError extends Error {}

const passphraseOf = (network: StellarNetwork): string => (network === "mainnet" ? Networks.PUBLIC : Networks.TESTNET);

/** "0.3000000" as the token's smallest unit, or null. */
export function unitsOf(amount: string): bigint | null {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(amount);
  return m ? BigInt(m[1]!) * 10_000_000n + BigInt((m[2] ?? "").padEnd(7, "0")) : null;
}

/**
 * How many shares of a group link were taken, from what came back: the pot is `of` shares plus, when
 * it did not divide, fewer than `of` units more. Null when the amount is not such a remainder.
 */
export function sharesTaken(shares: { of: number; each: bigint }, paid: bigint): number | null {
  if (shares.each <= 0n || paid <= 0n) return null;
  const left = paid / shares.each;
  const rest = paid % shares.each;
  return left >= 1n && left <= BigInt(shares.of) && rest < BigInt(shares.of) ? shares.of - Number(left) : null;
}

/** The smallest unit as dollars, two decimals at least and no trailing zeros beyond them. */
export function usdOf(units: bigint): string {
  const whole = units / 10_000_000n;
  const part = (units % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  return `${whole}.${part.padEnd(2, "0")}`;
}

/** Who signed an envelope: for each signature, the account among `known` it verifies against, or null. */
export function signersOf(envelopeXdr: string, passphrase: string, known: readonly string[]): (string | null)[] {
  const outer = TransactionBuilder.fromXDR(envelopeXdr, passphrase);
  const layers = outer instanceof FeeBumpTransaction ? [outer, outer.innerTransaction] : [outer];
  return layers.flatMap((layer) =>
    layer.signatures.map((s) => known.find((a) => Keypair.fromPublicKey(a).verify(layer.hash(), s.signature())) ?? null),
  );
}

/** How many authorization entries the envelope's calls carry: somebody's permission, were there any. */
export function authEntriesIn(envelopeXdr: string, passphrase: string): number {
  const outer = TransactionBuilder.fromXDR(envelopeXdr, passphrase);
  const inner = outer instanceof FeeBumpTransaction ? outer.innerTransaction : outer;
  return inner.operations.reduce((n, op) => n + (op.type === "invokeHostFunction" ? (op.auth?.length ?? 0) : 0), 0);
}

interface Call {
  contract: string;
  fn: string;
  args: unknown[];
}

/** The contract call a Horizon operation made, or null when it is not one or does not decode. */
function callOf(op: HorizonOperation): Call | null {
  if (op.type !== "invoke_host_function" || !op.parameters || op.parameters.length < 2) return null;
  try {
    const [contract, fn, ...args] = op.parameters.map((p) => scValToNative(xdr.ScVal.fromXDR(p.value, "base64")) as unknown);
    return typeof contract === "string" && typeof fn === "string" ? { contract, fn, args } : null;
  } catch {
    return null;
  }
}

const RETURN_EVENT: Readonly<Record<ReturnKind, string>> = { drop: "returned", pool: "pool_returned" };
const DEPOSIT_EVENT: Readonly<Record<ReturnKind, string>> = { drop: "deposit", pool: "newpool" };
/** What else can have emptied a link, by the event the escrow published for it. */
const OTHER_ENDS: Readonly<Record<string, string>> = {
  claim: "it was claimed",
  reclaim: "its sender took it back",
  repool: "its sender took the rest back",
};

/**
 * Read one link's life and check its return. Throws `ReturnProofError` when there is no return to
 * check (unknown link, money still on it, claimed, no transaction to be found); a return that fails
 * a check comes back with `pass: false`, with the check that failed.
 */
export async function readReturnProof(input: ReturnProofInput, deps: ReturnProofDeps): Promise<ReturnProof> {
  const linkHex = input.link.linkHex.toLowerCase();
  const { kind } = input.link;
  const record = await deps.record();
  if (!record) throw new ReturnProofError(`the escrow ${input.contract} has no record of this link${kind === "drop" ? " (a group link needs --group)" : ""}`);

  const events = await deps.events();
  const seen = events.find((e) => e.name === RETURN_EVENT[kind]);
  let hash = input.hash?.toLowerCase() ?? seen?.hash;
  if (!hash && !record.settled) {
    throw new ReturnProofError(`there is still ${usdOf(record.amount)} on this link; its expiry is ${new Date(record.expiry * 1000).toISOString()}`);
  }
  if (!hash) {
    const other = events.find((e) => e.name in OTHER_ENDS);
    if (other) throw new ReturnProofError(`this link did not come back by itself: ${OTHER_ENDS[other.name]} (${other.hash})`);
    hash = (await deps.receipt()) ?? undefined;
  }
  if (!hash) throw new ReturnProofError("the escrow holds nothing for this link, and neither its events nor the sponsor's receipts name a return; pass --tx HASH if you know it");

  const tx = await deps.transaction(hash);
  if (!tx) throw new ReturnProofError(`Horizon does not know the transaction ${hash}`);
  const ops = await deps.operations(hash);
  const checks: ProofCheck[] = [];
  const check = (what: string, ok: boolean, found?: string) => checks.push(ok || !found ? { what, ok } : { what, ok, found });

  check("the transaction succeeded", tx.successful === true);
  const call = ops.length === 1 ? callOf(ops[0]!) : null;
  const linkArg = call?.args.length === 1 && call.args[0] instanceof Uint8Array ? Buffer.from(call.args[0]).toString("hex") : null;
  check(
    `it makes one call, ${RETURN_METHODS[kind]} on the escrow, for this link and nothing else`,
    call?.contract === input.contract && call.fn === RETURN_METHODS[kind] && linkArg === linkHex,
    call ? `${call.fn} on ${call.contract}` : `${ops.length} operations`,
  );
  const closed = Math.floor(Date.parse(tx.created_at) / 1000);
  const after = closed - record.expiry;
  check("it closed after the expiry the escrow stored", after >= 0, `${after} s`);

  const moves = ops.flatMap((o) => o.asset_balance_changes ?? []);
  const move = moves.length === 1 ? moves[0]! : null;
  const paid = move ? unitsOf(move.amount) : null;
  check(
    "it made one payment, from the escrow to the sender the escrow stored",
    move?.type === "transfer" && move.from === input.contract && move.to === record.sender && (!input.usdcIssuer || (move.asset_code === "USDC" && move.asset_issuer === input.usdcIssuer)),
    move ? `${move.amount} ${move.asset_code ?? ""} from ${move.from ?? "nobody"} to ${move.to ?? "nobody"}` : `${moves.length} payments`,
  );
  const made = events.find((e) => e.name === DEPOSIT_EVENT[kind]);
  const claims = events.filter((e) => e.name === "share");
  const taken = record.shares ? (paid === null ? null : sharesTaken(record.shares, paid)) : 0;
  if (kind === "drop") {
    check("it paid the whole amount, so nobody had claimed the link", paid !== null && paid === record.amount, paid === null ? "no payment" : `${usdOf(paid)} of ${usdOf(record.amount)}`);
  } else {
    // Where the events reach back to the deposit, the claims they show have to add up to the pot.
    const adds = taken !== null && (!made || (claims.length === taken && made.amount === paid! + BigInt(taken) * record.shares!.each));
    check("it paid everything nobody had taken: the pot less the shares claimed before the expiry", adds, paid === null ? "no payment" : `${usdOf(paid)} of ${usdOf(record.amount)}, ${claims.length} claims seen`);
  }

  const passphrase = passphraseOf(input.network);
  const keysOf = async (account: string): Promise<string[]> => [account, ...((await deps.signers?.(account)) ?? [])];
  const allowed = [...(await keysOf(tx.fee_account)), ...(await keysOf(tx.source_account))];
  const senderKeys = await keysOf(record.sender);
  const known = [...new Set([...allowed, ...senderKeys])];
  let signers: (string | null)[] = [];
  let auths = -1;
  try {
    signers = signersOf(tx.envelope_xdr, passphrase, known);
    auths = authEntriesIn(tx.envelope_xdr, passphrase);
  } catch {
    /* an envelope that does not decode proves nothing: both checks below fail on it */
  }
  check("every signature on it is the fee payer's or the source account's", signers.length > 0 && signers.every((s) => s !== null && allowed.includes(s)), `${signers.filter((s) => s === null).length} of ${signers.length} unaccounted for`);
  const senderSigned = [tx.fee_account, tx.source_account].includes(record.sender) || signers.some((s) => s !== null && senderKeys.includes(s));
  check("the sender signed nothing: not the fee payer, not the source, not among the signatures", signers.length > 0 && !senderSigned, record.sender);
  check("no authorization is attached to the call", auths === 0, auths < 0 ? "the envelope did not decode" : `${auths}`);
  if (seen) {
    check("the escrow's own event says the same: this link, this sender, this amount, in this transaction", seen.hash === hash && seen.sender === record.sender && seen.amount === paid, `${seen.hash} ${seen.amount === undefined ? "" : usdOf(seen.amount)} to ${seen.sender ?? ""}`);
  }

  let deposit: ReturnProof["deposit"] = made ? { hash: made.hash, at: made.at } : null;
  if (!deposit && input.depositHash) {
    const d = await deps.transaction(input.depositHash);
    if (d?.successful) deposit = { hash: input.depositHash.toLowerCase(), at: d.created_at };
  }
  if (!deposit && deps.olderDeposit) deposit = await deps.olderDeposit(record);

  return {
    network: input.network,
    contract: input.contract,
    linkHex,
    kind,
    record,
    deposit,
    taken: taken ?? 0,
    shares: claims.map((e) => ({ hash: e.hash, at: e.at, ...(e.payout ? { payout: e.payout } : {}) })),
    returned: {
      hash,
      ledger: tx.ledger,
      at: tx.created_at,
      after,
      amount: paid ?? 0n,
      to: move?.to ?? "",
      source: tx.source_account,
      payer: tx.fee_account,
      feeStroops: String(tx.fee_charged),
      signatures: signers.length,
      signers,
      senderSigned,
      bySponsor: !!input.sponsorAccount && tx.fee_account === input.sponsorAccount,
    },
    checks,
    pass: checks.every((c) => c.ok),
  };
}

const utc = (iso: string): string => new Date(iso).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");

/** 48 s, 12 min 5 s, 3 h 2 min, 2 d 4 h. */
export function span(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const [d, h, m] = [Math.floor(s / 86_400), Math.floor((s % 86_400) / 3_600), Math.floor((s % 3_600) / 60)];
  if (d > 0) return h > 0 ? `${d} d ${h} h` : `${d} d`;
  if (h > 0) return m > 0 ? `${h} h ${m} min` : `${h} h`;
  if (m > 0) return s % 60 > 0 ? `${m} min ${s % 60} s` : `${m} min`;
  return `${s} s`;
}

/** The evidence block, in Markdown: every figure is one the checks above read. */
export function formatReturnProof(p: ReturnProof, now: Date = new Date()): string {
  const r = p.returned;
  const group = p.record.shares;
  const rows: [string, string][] = [
    ["Link (its public key)", `\`${p.linkHex}\`${group ? `, a group link: ${group.of} shares of ${usdOf(group.each)} USDC, ${p.taken} taken` : ""}`],
    ["Escrow", `\`${p.contract}\``],
    ["Sender the escrow stored", `\`${p.record.sender}\``],
    ["Made", p.deposit ? `${utc(p.deposit.at)}, tx \`${p.deposit.hash}\`` : "its deposit is older than the events the RPC keeps"],
    ...p.shares.map((s): [string, string] => ["Share taken", `${utc(s.at)}, tx \`${s.hash}\``]),
    ["Expired", utc(new Date(p.record.expiry * 1000).toISOString())],
    ["Returned", `${utc(r.at)}, ${span(r.after)} after the expiry, ledger ${r.ledger}, tx \`${r.hash}\``],
    ["Paid back", `${usdOf(r.amount)} USDC to \`${r.to}\``],
    ["Sent by", `source \`${r.source}\`, fee ${usdOf(BigInt(r.feeStroops))} XLM paid by \`${r.payer}\`${r.bySponsor ? " (the sponsor)" : ""}`],
    ["Signatures", `${r.signatures}, ${r.senderSigned ? "THE SENDER'S AMONG THEM" : "none of them the sender's"}: ${r.signers.map((s) => (s ? `\`${s}\`` : "an unknown key")).join(", ") || "none could be read"}`],
  ];
  return [
    `## ${p.network} ${p.pass ? "PASS" : "FAIL"}, link ${p.linkHex.slice(0, 8)}, read ${utc(now.toISOString())}`,
    "",
    "| | |",
    "|---|---|",
    ...rows.map(([k, v]) => `| ${k} | ${v} |`),
    "",
    ...p.checks.map((c) => `- ${c.ok ? "ok" : "FAILED"}: ${c.what}${c.found ? ` (found: ${c.found})` : ""}`),
    "",
  ].join("\n");
}

/** One RPC event as a `LinkEvent`, or null when it is not about a link. */
export function linkEventOf(e: { topic: readonly xdr.ScVal[]; value: xdr.ScVal; txHash: string; ledger: number; ledgerClosedAt: string }, linkHex: string): LinkEvent | null {
  try {
    const [name, link] = e.topic.map((t) => scValToNative(t) as unknown);
    if (typeof name !== "string" || !(link instanceof Uint8Array) || Buffer.from(link).toString("hex") !== linkHex.toLowerCase()) return null;
    const data = scValToNative(e.value) as Record<string, unknown> | null;
    return {
      name,
      hash: e.txHash,
      ledger: e.ledger,
      at: e.ledgerClosedAt,
      ...(typeof data?.sender === "string" ? { sender: data.sender } : {}),
      ...(typeof data?.payout === "string" ? { payout: data.payout } : {}),
      ...(typeof data?.amount === "bigint" ? { amount: data.amount } : {}),
    };
  } catch {
    return null;
  }
}

/** The escrow's `get_drop` / `get_pool` answer, read field by field. Throws on anything that is not one. */
export function recordOf(kind: ReturnKind, native: unknown): LinkRecord | null {
  if (native === null || native === undefined) return null;
  const r = native as Record<string, unknown>;
  const num = (v: unknown): number | null => (typeof v === "bigint" ? Number(v) : typeof v === "number" ? v : null);
  const expiry = num(r.expiry);
  const bad = () => new ReturnProofError(`the escrow's ${kind === "drop" ? "get_drop" : "get_pool"} did not answer a record`);
  if (typeof r.sender !== "string" || !Address.fromString(r.sender) || expiry === null) throw bad();
  if (kind === "drop") {
    if (typeof r.amount !== "bigint" || typeof r.claimed !== "boolean") throw bad();
    return { sender: r.sender, amount: r.amount, expiry, settled: r.claimed };
  }
  const slots = num(r.slots);
  if (typeof r.amount_per !== "bigint" || typeof r.remaining !== "bigint" || slots === null) throw bad();
  return { sender: r.sender, amount: r.amount_per * BigInt(slots), expiry, settled: r.remaining <= 0n, shares: { of: slots, each: r.amount_per } };
}
