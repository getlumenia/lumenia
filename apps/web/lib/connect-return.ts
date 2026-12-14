/**
 * The way back from Google, GitHub or X (components/brand/WaysBackIn.tsx spends what this keeps).
 *
 * The sponsor sends the browser back to /settings with a ticket. Until it is spent, whoever holds it
 * is taken for the person who just signed in over there, so it is handled like the code it stands
 * for:
 *
 *  - It comes after the "#", which no server, request log or Referer ever sees. A sponsor from
 *    before 2026-12-14 still puts it in the query, and that is read too.
 *  - It leaves the address bar the moment this page reads it, so the history, a screenshot and a
 *    copied address carry nothing.
 *  - A locked account cannot spend it yet: connecting takes the account's own signature, and
 *    unlocking is another page. So it waits in sessionStorage: this tab only, gone when the tab
 *    closes, and never longer than the sponsor keeps its side.
 */
import { OAUTH_PROVIDERS, type Provider } from "./identity";

export interface ConnectReturn {
  ticket: string;
  /** Which provider it came from, for the words on the screen. Null when the address did not say. */
  provider: Provider | null;
}

const KEY = "lumenia.connect-return";
/** As long as the sponsor keeps a ticket (TICKET_TTL_SEC in apps/sponsor/src/lib/identity-links.ts). */
export const CONNECT_RETURN_TTL_MS = 5 * 60_000;

/** The ticket an address carries, or null. Anything that is not shaped like one is nothing. */
export function readConnectReturn(href: string): ConnectReturn | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const afterHash = new URLSearchParams(url.hash.slice(1));
  const params = afterHash.has("connected") ? afterHash : url.searchParams;
  const ticket = params.get("connected") ?? "";
  if (!/^[0-9a-f]{32,64}$/.test(ticket)) return null;
  const provider = params.get("provider") as Provider | null;
  return { ticket, provider: provider && OAUTH_PROVIDERS.includes(provider) ? provider : null };
}

/** The ticket waiting for this tab: the one the address just brought, or one kept from before. */
export function takeConnectReturn(now: number = Date.now()): ConnectReturn | null {
  const arrived = readConnectReturn(window.location.href);
  if (arrived) {
    window.history.replaceState(null, "", window.location.pathname);
    try {
      sessionStorage.setItem(KEY, JSON.stringify({ ...arrived, at: now }));
    } catch {
      /* Storage is off: an unlocked account spends it now, a locked one starts again. */
    }
    return arrived;
  }
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as (ConnectReturn & { at: number }) | null;
    if (!kept) return null;
    if (now - kept.at < CONNECT_RETURN_TTL_MS) return { ticket: kept.ticket, provider: kept.provider };
    sessionStorage.removeItem(KEY);
  } catch {
    /* Nothing readable is kept. */
  }
  return null;
}

/** The ticket has been spent, or refused: either way there is nothing left to try again. */
export function dropConnectReturn(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* Storage is off, so nothing was kept. */
  }
}
