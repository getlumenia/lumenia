/**
 * The shapes of the send flow the shell keeps while the popup is open: what the person has typed,
 * and which of the four home views (the form, a send in progress, a link ready, a problem) shows.
 */
import { unconfirmedSend } from "../lib/links";
import type { LinkRecord, NetId } from "../lib/types";
import type { Problem } from "./problems";

/** What is in the form. A name that is `null` was not touched. */
export interface Draft {
  amount: string;
  from: string | null;
  /** the link-password switch as the person set it, kept apart for each money (linkPasswordOn) */
  lock: Partial<Record<NetId, boolean>>;
  password: string;
}

export const EMPTY_DRAFT: Draft = { amount: "", from: null, lock: {}, password: "" };

/**
 * Does the next link ask for a password? On real money it does until the person switches it off
 * there; what they chose on practice money says nothing about real money, and the other way round.
 */
export function linkPasswordOn(d: Draft, net: NetId): boolean {
  return d.lock[net] ?? net === "public";
}

/**
 * The From field's text. Untouched, it is empty: a link carries a name only when the sender types
 * one for it, so nothing (an earlier send, a saved default, the account's name) fills it in.
 */
export function draftName(d: Draft): string {
  return d.from ?? "";
}

/**
 * The form once a link is made: the amount, the password and the name go, so the next link starts
 * with an empty From. Whether the link password is switched on stays as the person left it.
 */
export function draftAfterLink(d: Draft): Draft {
  return { ...d, amount: "", password: "", from: null };
}

/** A refusal that belongs under one field, not in a panel. */
export interface FormError {
  field: "amount" | "password";
  text: string;
}

export type Flow =
  | { kind: "form" }
  | { kind: "sending"; amount: string | null; startedAt: number }
  | { kind: "ready"; record: LinkRecord; link: string | null; inserted: boolean }
  | { kind: "problem"; problem: Problem };

/** How long after making a link the popup still opens straight onto it. */
export const READY_WINDOW_MS = 10 * 60_000;

/**
 * The newest link on the money in use, when it was made a moment ago, is confirmed and still waits:
 * the one to show again on reopen. A link on the other money never shows under this one's header.
 */
export function recentReady(records: LinkRecord[], now: number, net: NetId): LinkRecord | null {
  const newest = records.find((r) => r.net === net);
  if (!newest) return null;
  if (newest.phase !== "confirmed" || newest.status !== "pending") return null;
  if (now - newest.createdAt > READY_WINDOW_MS || now >= newest.expiry * 1000) return null;
  return newest;
}

/**
 * A send on this network that is posted but not settled: the Send form asks before a second one is
 * made, with the same rule the worker enforces (lib/links.ts unconfirmedSend).
 */
export function openRecord(records: LinkRecord[], now: number, net: NetId): LinkRecord | null {
  return unconfirmedSend(records, net, now);
}
