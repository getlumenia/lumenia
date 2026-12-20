"use client";

/**
 * The code that reads the ledger and the code that signs, fetched when they are first needed instead
 * of before the first picture.
 *
 * WHY. Both need @stellar/stellar-sdk, about 100 KB compressed. Every app screen used to wait for all
 * of it before it could draw anything, including the screens that only ask for a name. A screen now
 * imports the names below; each one is the function of the same name in the module it comes from,
 * with the same arguments and the same answer, and the only difference is WHEN that module arrives.
 *
 * THE RULE, checked by lib/app-weight.selftest.ts: a screen, and anything a screen imports, takes
 * these from here. Importing the original module directly puts the library back in front of the
 * first picture. Modules that are themselves only reached through here import the originals.
 *
 * WHEN A FETCH FAILS the caller sees an ordinary error in plain words, as it would for a ledger that
 * could not be reached, and nothing has been signed or sent. It is not remembered: the browser's
 * loader tries a lost file twice by itself, and the next press starts over.
 */

/** What a person reads when a part of the page could not be fetched. Nothing has been signed or sent. */
export const NOT_LOADED = "We couldn't finish loading this page. Check your connection and try again.";

async function fetched<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch {
    throw new Error(NOT_LOADED);
  }
}

/** The function `pick` finds, as if it were already here: same arguments, same answer. */
function later<F extends (...args: never[]) => Promise<unknown>>(pick: () => Promise<F>): F {
  return (async (...args: Parameters<F>) => (await fetched(pick))(...args)) as unknown as F;
}

/* ------------------------------------ reading the ledger ------------------------------------ */

export const loadBalance = later(async () => (await import("./horizon")).loadBalance);
export const loadTotalUsd = later(async () => (await import("./horizon")).loadTotalUsd);
export const holdDollarsAnywhere = later(async () => (await import("./horizon")).holdDollarsAnywhere);
export const loadXlmBalance = later(async () => (await import("./horizon")).loadXlmBalance);
export const loadActivity = later(async () => (await import("./horizon")).loadActivity);
export const loadActivityForAccounts = later(async () => (await import("./horizon")).loadActivityForAccounts);
export const loadIncomingClaims = later(async () => (await import("./horizon")).loadIncomingClaims);
export const loadReclaimableSends = later(async () => (await import("./horizon")).loadReclaimableSends);
export const loadLinkStatus = later(async () => (await import("./horizon")).loadLinkStatus);
export const loadSubmitOutcome = later(async () => (await import("./horizon")).loadSubmitOutcome);
export const loadTransfer = later(async () => (await import("./horizon")).loadTransfer);
export const loadAccountOpenedAt = later(async () => (await import("./horizon")).loadAccountOpenedAt);

/* ------------------------------------ the escrow's links ------------------------------------ */

export const createV2Link = later(async () => (await import("./lumendrop")).createV2Link);
export const createV2GroupLink = later(async () => (await import("./lumendrop")).createV2GroupLink);
export const v2DepositLanded = later(async () => (await import("./lumendrop")).v2DepositLanded);
export const reclaimV2 = later(async () => (await import("./lumendrop")).reclaimV2);
export const loadPool = later(async () => (await import("./lumendrop")).loadPool);
export const loadDrop = later(async () => (await import("./lumendrop")).loadDrop);
export const loadV2LinkState = later(async () => (await import("./lumendrop")).loadV2LinkState);
export const escrowSendsLinksHome = later(async () => (await import("./lumendrop")).escrowSendsLinksHome);
export const loadReclaimableV2 = later(async () => (await import("./lumendrop")).loadReclaimableV2);

/* ------------------------------------- moving the money ------------------------------------- */

export const payToAddress = later(async () => (await import("./send")).payToAddress);
export const collectIncoming = later(async () => (await import("./claim")).collectIncoming);
export const sweepIntoHome = later(async () => (await import("./sweep")).sweepIntoHome);
export const settlePendingSweep = later(async () => (await import("./sweep")).settlePendingSweep);
export const prepareAccount = later(async () => (await import("./sponsor")).prepareAccount);
export const boxOpensTo = later(async () => (await import("./account-add")).boxOpensTo);

/* ------------------------------------- the wallet's keys ------------------------------------ */

/**
 * The half of the wallet that signs (lib/wallet-keys.ts), for lib/wallet.tsx.
 *
 * ORDER MATTERS TO THE CALLER. Everything that opens a key asks for this FIRST and decrypts the seed
 * after, so a phone that loses its signal in between never holds an open seed with nothing to do
 * with it. The one exception is a passkey prompt, which a browser only shows straight after a tap:
 * there the fetch is started before the prompt and waited for after it.
 */
export function loadWalletKeys(): Promise<typeof import("./wallet-keys")> {
  return fetched(() => import("./wallet-keys"));
}

/* ------------------------------------------ warming ----------------------------------------- */

/**
 * For a screen whose first job is to read the ledger (/home, /send, /activity): start that fetch as
 * the screen's own code runs, so the figure is not later for having been left out of the first load.
 * The two public checking tools call it when somebody focuses their box.
 */
export function warmLedger(): void {
  if (typeof window !== "undefined") void import("./horizon").catch(() => {});
}

/**
 * For every screen: fetch the signing half without waiting for it, once the first picture is up. By
 * the time somebody has read a screen and pressed its button, it is here.
 */
export function warmWalletKeys(): () => void {
  if (typeof window === "undefined") return () => {};
  let timer = 0;
  // Two frames: the first paints what React just put on the page, the second comes after that paint.
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      timer = window.setTimeout(() => void loadWalletKeys().catch(() => {}), 0);
    });
  });
  return () => {
    cancelAnimationFrame(frame);
    window.clearTimeout(timer);
  };
}
