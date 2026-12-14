"use client";

/**
 * The half of the wallet that signs: building a signer from a seed, opening a new account, storing a
 * restored one. It needs @stellar/stellar-sdk (about 100 KB compressed), and nothing on a screen
 * needs it before somebody presses a button, so lib/wallet.tsx fetches this file on its own, right
 * after the first picture is on the screen (lib/on-demand.ts), instead of waiting for it.
 *
 * Import it only through loadWalletKeys: a static import anywhere on the way to a screen puts the
 * whole library back in front of the first picture (lib/app-weight.selftest.ts fails when it does).
 */
export { createUserAccount } from "./new-account";
export { localSignerFromSeed } from "./signer";
export { addRestoredAccount } from "./account-add";
