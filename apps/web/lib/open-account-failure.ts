/**
 * Why an account could not be opened, in words the person can act on.
 *
 * Four screens open accounts (/start, /welcome, /send and the accounts card) and each had an answer
 * of its own: /start said "check your connection" for everything, and the other three printed the
 * server's reply as it came, path and status code included. The commonest reason in a full room is
 * neither of those: the sponsor opens a limited number of accounts a day for one connection
 * (apps/sponsor/src/lib/caps.ts), and the way round that is another connection, not a better one.
 *
 * The cause is read by lib/claim-error.ts, as on both claim screens; only the words are chosen here.
 * It runs inside a catch block, so like that module it never throws, and it needs no library, so a
 * screen may import it before its first picture (lib/app-weight.selftest.ts).
 */
import { classifyClaimError } from "./claim-error";
import { copy } from "./copy";
import { NOT_LOADED } from "./on-demand";

export function openAccountFailure(e: unknown): string {
  const message = e instanceof Error ? e.message : "";
  // Two refusals this phone makes by itself, already in plain words.
  if (message === NOT_LOADED || /accounts on this phone/i.test(message)) return message;
  const words = copy.openAccount;
  switch (classifyClaimError(e).kind) {
    case "connection-limit":
      return words.connectionLimit;
    case "day-limit":
      return words.dayLimit;
    case "busy":
      return words.busy;
    case "network-busy":
      return words.networkBusy;
    case "paused":
      return words.paused;
    case "refused":
      return words.refused;
    case "offline":
      return words.offline;
    default:
      return words.unknown;
  }
}
