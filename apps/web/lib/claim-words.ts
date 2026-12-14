/**
 * What the v2 claim screen says when the escrow's answer is final (a link already used, closed,
 * expired, empty, or already this phone's). Pure, so lib/claim-ledger.selftest.ts holds each sentence
 * to what the escrow licenses. app/v2/c/[linkHex]/V2ClaimButton.tsx is the only caller.
 *
 * Two things decide the words besides the answer itself: which KIND of link it is (a one-to-one link
 * and a pot settle for different reasons), and whether its escrow sends links home (LumenDrop 0.4.0),
 * because only there does anything go back "by itself".
 */
import { formatUsd } from "./money";
import type { V2ClaimOutcome, V2LinkKind } from "./lumendrop";

/** A settled drop is not a failed claim, so it gets its own words and no way to try again. */
export type SettledKind = Exclude<V2ClaimOutcome["kind"], "claimed">;

export interface SettledAnswer {
  kind: SettledKind;
  /** Which kind of link answered. */
  link: V2LinkKind;
  /** The drop's amount as the escrow reported it, when the screen read it before anyone tapped. */
  amount?: string;
  /** already-yours only: whether this device still holds the key of the account the escrow paid (absent: it does). */
  held?: boolean;
  /** expired only, on a pot: its escrow said it sends what nobody took home. Absent or false: the sender takes it back. */
  comesBack?: boolean;
}

export interface SettledScreen {
  title: string;
  body: string;
  /** Offer the way to this phone's account. */
  home: boolean;
  /** Offer bringing an account back from its backup. */
  restore?: boolean;
}

/**
 * Who sent it, inside a sentence. The header can say "Someone sent you money"; a sentence about where
 * the money goes cannot ("it is going back to Someone"), so a link without a name says "the sender".
 */
export const senderIn = (name: string | null): string => name ?? "the sender";
/** The same at the start of a sentence. */
export const senderFirst = (name: string | null): string => name ?? "The sender";

export function settledCopy(answer: SettledAnswer, name: string | null): SettledScreen {
  const who = senderIn(name);
  switch (answer.kind) {
    case "already-yours":
      if (answer.held === false) {
        /* The escrow's record names an account this device no longer holds a key for ("Leave this
           device" clears the keystore; the latch outlives it, review P0-8). The money is there, and
           only a backup of that account brings it back, so this must not say "on this phone". */
        return {
          title: "You already took your share",
          body: "It went into an account that has since been removed from this phone. If you backed that account up, bring it back to see the money.",
          home: false,
          restore: true,
        };
      }
      /* The ONE settled answer that may say where the money is. The escrow keyed a share to this
         device's own payout address, and no other device has it, so this is not the convenient
         guess, it is the contract's own record of an earlier attempt whose answer was lost. */
      return {
        title: "You already took your share",
        body: "It's in your account on this phone.",
        home: true,
      };
    case "already-claimed":
      if (answer.link === "group") {
        /* A pool, not a used link: nobody "used" it, the shares ran out. The one-to-one wording
           below ("this link has already been used") would tell a whole queue of people that they
           are looking at their own earlier claim. */
        return {
          title: "Every share has been taken",
          body: `All the shares on this link are gone. Ask ${who} to open another one.`,
          home: false,
        };
      }
      /* Deliberately not "it's in your account". The escrow keeps ONE flag and every exit sets it: a
         recipient's claim, the sender's take-back and, on an escrow that sends links home, the return
         leave a drop in the identical state, and `get_drop` returns no payout address to separate
         them. So the words name both outcomes ("went back" is true of a take-back and of a return
         alike) and /home answers which, honestly empty if the money went back. */
      return {
        title: "This link has already been used",
        body: answer.amount
          ? /* Read up front, before anyone tapped: the escrow still holds the record and marks it
               claimed, so the figure is the ledger's own. */
            `The ${formatUsd(answer.amount)} on it is no longer waiting here. It was claimed, or it went back to ${who} after the link expired. If you claimed it on this phone, it's in your account.`
          : `This money is no longer waiting here. It was claimed, or it went back to ${who} after the link expired. If you claimed it on this phone, it's in your account.`,
        home: true,
      };
    case "expired":
      if (answer.link === "group") {
        /* The closing time is the gate that keeps a take-back and a claim from both being paid out
           of the same escrow balance, so a share is refused from the second it passes, seats left or
           not. What nobody took is the sender's: on an escrow that sends links home it goes there by
           itself, on an older one it waits for the sender to take it back. */
        return {
          title: "This link has closed",
          body: answer.comesBack
            ? `Shares stopped at the closing time, and what nobody took goes back to ${who} by itself. Ask them to open another one.`
            : `Shares stopped at the closing time, and whatever was left is ${who}'s to take back. Ask them to open another one.`,
          home: false,
        };
      }
      /* A one-to-one link lands here only on an escrow that sends links home (LumenDrop 0.4.0): it
         refuses the claim from the link's expiry on, and the money goes back to its sender by itself,
         with nobody signing anything. An older escrow keeps a one-to-one link claimable until its
         sender takes it back, and never says "expired" for one, so these words are never shown there. */
      return {
        title: "This link has expired",
        body: `This one can't be claimed any more. The money is going back to ${who} by itself. Ask them to send it again.`,
        home: false,
      };
    case "no-such-drop":
      /* No escrow holds a record for this link. That covers a drop that settled and was later
         cleared AND one that was never funded at all, and nothing on chain says which, so this
         says neither. Naming a claim or a take-back here would be a history the ledger never
         reported. */
      return {
        title: "There's nothing on this link",
        body: `We can't find any money held for this link. It may already have been paid out, or this link may never have carried any. Ask ${who} for a new one.`,
        home: false,
      };
    default:
      /* A settled answer this screen has no words for yet. Say only what every settled answer has
         in common, never the convenient guess about where the money went. */
      return {
        title: "This link isn't paying out",
        body: `Nothing can be claimed from this link. Ask ${who} for a new one.`,
        home: false,
      };
  }
}

/**
 * What the OLDER one-to-one claim page says when its balance is gone (app/c/[id]). Unlike the escrow,
 * the ledger's history names who emptied it, so this can say which of the two happened: the link was
 * used, or the sender took the money back. `by` null: we could not read who, and both are named.
 */
export function goneCopy(by: string | null, linkAccount: string | null, name: string | null): SettledScreen {
  if (by !== null && linkAccount !== null && by !== linkAccount) {
    return {
      title: "This money went back",
      body: `${senderFirst(name)} took it back, so there is nothing left on this link. Ask them to send it again.`,
      home: false,
    };
  }
  return {
    title: "This link has already been used",
    body:
      by !== null && linkAccount !== null
        ? "The money on it was claimed. If you claimed it on this phone, it's in your account."
        : `This money is no longer waiting here. It was claimed, or ${senderIn(name)} took it back. If you claimed it on this phone, it's in your account.`,
    home: true,
  };
}
