/**
 * /safety/data.json: the reads the /safety page is drawn from, as one JSON document (SOW 3, D3:
 * "the risk page URL and the JSON behind each value").
 *
 * The page turns each read into a sentence with the exact value underneath. This module hands out
 * the same reads untouched, so that a script can check a value without parsing HTML and a reviewer
 * can keep a dated copy next to the page. Nothing is computed here: a field is the read the page
 * used, a read that failed keeps its reason, and a network that could not be read at all is listed
 * with no values, never left out.
 *
 * Pure: no network and no Next. The route (app/(site)/safety/data.json/route.ts) does the reading.
 */
import type { NetworkSafety, SafetyNet } from "./read";

/** Bumped when a field changes meaning or goes away; a new field does not bump it. */
export const SAFETY_JSON_SCHEMA = "lumenia.safety/1";

export const SAFETY_JSON_ABOUT =
  "The reads the page at `page` is drawn from: the escrow contract and its owner account from the Stellar ledger, and the fee service from its own /health. " +
  "Under `values`, a read is { ok: true, value } or { ok: false, reason }, and a contract view is { state: \"value\", value }, { state: \"absent\" } " +
  "(this version of the contract has no such function) or { state: \"error\", reason }. A key that is null was not asked for, for the reason the page gives " +
  "(for example no proposal is pending, or the running code names no source repository). Nothing is filled in when a read fails. " +
  "This document is kept and read again when somebody asks for it, at most once a minute, so after a quiet time the first answer is the last copy: " +
  "`generatedAt` says when it was read, and an answer asked for a few seconds later is new.";

/** Why a network carries no values. */
export const SAFETY_JSON_UNREAD = "this network could not be read this time";

export interface SafetyJsonNetwork {
  id: string;
  label: string;
  mainnet: boolean;
  /** The escrow contract every value below is about. */
  contract: string;
  /** The section of the page these values are shown in. */
  section: string;
  /** The hosts that were asked. Hosts only: see hostOf. */
  readFrom: { rpc: string | null; horizon: string | null; health: string | null };
  /** When the values were read (ISO-8601); null when the network could not be read. */
  readAt: string | null;
  /** Every field of the page's own record for this network, or null with `unread` saying why. */
  values: Record<string, unknown> | null;
  unread?: string;
}

export interface SafetyJson {
  schema: typeof SAFETY_JSON_SCHEMA;
  page: string;
  /** When this document was put together. The values keep their own `readAt`. */
  generatedAt: string;
  about: string;
  networks: SafetyJsonNetwork[];
}

/**
 * The host of a URL, or null when it is not one. Only the host is ever published: an endpoint
 * configured with a key in its path or its query must not leak through this document.
 */
export function hostOf(url: string): string | null {
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
}

/**
 * A value as plain JSON can carry it without loss: a bigint as its decimal string (JSON has no
 * integer that wide), bytes as lowercase hex, a date as ISO-8601. A number that is not finite is
 * null. In an object, a key whose value is undefined or a function is left out, as JSON.stringify
 * would; in an array it becomes null, so the positions of the others hold.
 *
 * Anything else that is not plain data (a Map, an SDK object) throws: turned into `{}` it would
 * read as "there was nothing", which is a statement this document must never make by accident.
 */
export function jsonSafe(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function" || typeof value === "symbol") return null;
  if (value instanceof Uint8Array) return Array.from(value, (b) => b.toString(16).padStart(2, "0")).join("");
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (Array.isArray(value)) return value.map((v) => jsonSafe(v));
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError(`not plain data: ${(value as object).constructor?.name ?? "an object without a constructor"}`);
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === undefined || typeof v === "function" || typeof v === "symbol") continue;
    out[k] = jsonSafe(v);
  }
  return out;
}

/**
 * The document. `reads[i]` belongs to `nets[i]`; a null read is a network that could not be read,
 * and it stays in the list so that a reader sees it was asked.
 */
export function safetyJson(args: { pageUrl: string; generatedAt: string; nets: SafetyNet[]; reads: Array<NetworkSafety | null> }): SafetyJson {
  const networks = args.nets.map((net, i): SafetyJsonNetwork => {
    const base = {
      id: net.id,
      label: net.mainnet ? "Real money" : "Practice money",
      mainnet: net.mainnet,
      contract: net.contract,
      section: `${args.pageUrl}#${net.anchor}`,
      readFrom: { rpc: hostOf(net.rpcUrl), horizon: hostOf(net.horizonUrl), health: hostOf(net.sponsorUrl) },
    };
    const read = args.reads[i] ?? null;
    if (!read) return { ...base, readAt: null, values: null, unread: SAFETY_JSON_UNREAD };
    // `net` holds the endpoints as configured (full URLs): it is described by `base`, never copied.
    const { net: _net, readAt, ...values } = read;
    return { ...base, readAt, values: jsonSafe(values) as Record<string, unknown> };
  });
  return { schema: SAFETY_JSON_SCHEMA, page: args.pageUrl, generatedAt: args.generatedAt, about: SAFETY_JSON_ABOUT, networks };
}
