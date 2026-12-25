/**
 * User-facing copy — English (repo language policy: everything English; a Turkish
 * locale returns as an i18n pass when the TR corridor launches).
 * Vocabulary law (FRONTEND_PLAN §8): product UI shows only money + people —
 * NEVER wallet / crypto / USDC / Stellar / blockchain / gas / on-chain. Approved:
 * money, send, receive, claim, link, held in dollars, "we cover the network cost",
 * "public record" / "publicly verifiable", "take it back" (see `link.takeBack`).
 *
 * "Comes back to you by itself" is approved ONLY where the escrow holding the link says it sends
 * links home (LumenDrop 0.4.0; lib/lumendrop.ts `escrowSendsLinksHome`, a read-only simulation,
 * never a setting): there a link nobody claims goes back to its sender at its expiry with nobody
 * signing anything, and `link.comesBack` / `link.groupComesBack` say so. Both networks take new links
 * on such an escrow (testnet since 2026-12-18, mainnet since @@MAINNET-0.4.0-DATE@@). Until it has answered, after a
 * read that failed and on an older escrow the screens say `link.takeBack` / `link.groupTakeBack`: after
 * 7 days the sender MAY take the money back if it has not come by itself, which is true on every escrow.
 */

/**
 * Where a money link that answers no request goes: to the person, never back into the chat a refused
 * request came from, whose writer chose the account in it (lookalike, pay.notOpen).
 */
const sendItYourself = (name: string) => `Send the link to ${name} yourself, in a chat you already use with them.`;
/** The same, when the account is somebody else's choice: whoever wrote the request may be a forger. */
const sendItYourselfInstead = (name: string) => `${sendItYourself(name)} Whoever chose this account may not be ${name}.`;

/**
 * What a sender is told about a money link they made. One sentence per fact, used everywhere it is
 * said, so the landing page, the send screens and the status pages can never disagree.
 */
const LINK_COPY = {
  /** Next to the "Sent as" field once a name is typed (D3): where a typed name goes. */
  nameNote: "Your name travels inside the link, after the #. Anyone who can read the chat can read it.",
  /** A one-to-one link nobody claimed, when its escrow has not said that it sends links home. */
  takeBack:
    "If nobody claims it in 7 days and it has not come back by itself, you can take it back from the browser or extension you sent it from.",
  /** A group link stops paying out when it closes; what is left waits for its sender. */
  groupTakeBack:
    "Whatever nobody takes is yours to take back after it closes, from the browser you made it in, if it has not come back by itself.",
  /**
   * A one-to-one link on an escrow that sends links home (0.4.0 only, see the note above). `when` is
   * the link's expiry in this device's own words.
   */
  comesBack: (when: string) =>
    `If nobody claims it by ${when}, it comes back to you by itself, and nobody has to sign anything. Until then, whoever holds the link can claim it.`,
  /** The same promise before the link exists, when its expiry is still the default week (lib/lumendrop.ts). */
  comesBackInAWeek:
    "If nobody claims it within 7 days, it comes back to you by itself, and nobody has to sign anything.",
  /** A one-to-one link past its expiry, money still on it, on an escrow that sends links home. */
  onItsWayBack: "Nobody claimed it in time, so it's on its way back to you by itself. Nobody has to sign anything.",
  /** What is left on a closed group link, on an escrow that sends links home. */
  groupOnItsWayBack: "That part is on its way back to you by itself, and nobody has to sign anything.",
  /** A group link on an escrow that sends links home (0.4.0 only). */
  groupComesBack: "Whatever nobody takes comes back to you by itself after it closes, and nobody has to sign anything.",
  /** A payment straight to someone's account: found again from the account, on any device. */
  directTakeBack:
    "If they don't collect it in 7 days, you can take it back. It does not happen by itself: until you take it back, they can still collect it.",
} as const;

export const copy = {
  appName: "Lumenia",
  landing: {
    headline: "Send money, hold dollars.",
    sub: "Send dollars to the people you love with a link, and they receive it in one tap. No app, no setup.",
    cta: "How does it work?",
  },
  claim: {
    youReceived: (name: string) => `${name} sent you money`,
    amountNote: "It's yours to keep.",
    safetyLine: "No app, no sign-up — just tap.",
    claimCta: "Claim my money",
    claiming: "Moving your money to you…",
    slow: "Almost there — your money is safe.",
    doneLabel: "Your money",
    doneSub: "It's in your account.",
    receipt: "See the public record",
    error: (name: string) => `We couldn't finish — your money from ${name} is still safe. Try again.`,
    retry: "Try again",
    /* Failure messages that tell the truth per case. The generic `error` above stays as the
     * fallback for a cause we could not identify — "try again" is safe advice only when we
     * genuinely do not know. See lib/claim-error.ts for why this list exists. */
    errBusyBody: "A lot of people are claiming right now. Wait a moment and tap again.",
    /* Three waits, three sentences (lib/claim-error.ts): they used to share "a short while", which
       was false for two of them. The operator's pause is open-ended; a day limit ends at midnight
       UTC and has no button; a busy network is seconds and has one. */
    errPausedBody:
      "Claiming is paused right now. Your money is untouched and this link keeps working. Please come back later.",
    errNetworkBusyBody: "The network is busy right now. Your money is untouched. Wait a moment and tap again.",
    errDayLimitBody:
      "We've reached today's limit on what we can cover. Your money is untouched and this link keeps working. Please come back tomorrow: the limit resets at midnight UTC.",
    /* The share of one connection, not everybody's limit (lib/claim-error.ts): another one works now. */
    errConnectionLimitBody:
      "Too many new accounts were opened from this connection today. Your money is untouched. Switch to another connection, such as mobile data, and tap again, or come back tomorrow.",
    /* The claim was handed to the network and not yet confirmed. No button: reopening the link
       checks the ledger before it says anything, which a second tap here would not. */
    errUncertainBody:
      "The network hasn't confirmed this yet. Open the link again in a moment and this screen will check before it says anything.",
    errOfflineBody: "We couldn't reach Lumenia. Check your connection and tap again.",
    errLinkBody: "This link is incomplete. Open the original message and tap the link there.",
    /* Shown small under the message. It exists so that someone reporting "it didn't work" can tell
     * us WHICH failure they hit — the first two reports of this bug were unactionable because every
     * cause produced identical words. */
    errDetail: (d: string) => `Details: ${d}`,
    /* Reloading the claim page loses the key, because we strip it from the address on purpose so it
     * is not left sitting in browser history. The old copy said "open your original link", which is
     * where the person already was — a dead end on the one screen that must never have one. */
    reloadedTitle: "Tap the link once more",
    reloadedBody:
      "Refreshing this page cleared the key from the address — we do that on purpose, so it isn't left in your history. Your money is untouched. Open the message again and tap the link.",
    holdHint: "Your dollars stay right here, to spend whenever you like.",
    // post-claim next action (the north-star hand-off)
    ctaSend: "Send money to someone",
    ctaRequest: "Ask someone to pay you",
    soon: "soon",
  },
  lock: {
    title: "Lock this money to you",
    body: "Add a password so only you can spend it. You can do this anytime.",
    cta: "Lock it",
    skip: "Maybe later",
  },
  /** Request money — the ask side (REQUEST_MONEY.md §10). Approved words only. */
  request: {
    title: "Ask for money",
    sub: "Make a link that asks someone to pay you. Share it in any chat.",
    amountLabel: "How much do you need?",
    nameLabel: "Your name",
    namePlaceholder: "So they know it's you",
    cta: "Create my request link",
    // Honest notes about what happens after — different per asker (§5.1).
    noteWithAccount: "When they pay, the money lands here for you to collect.",
    noteWithoutAccount:
      "When they pay, they'll send a money link back in the same chat. Tap it and the money is yours.",
    readyTitle: "Your request is ready",
    shareCta: "Share on WhatsApp",
    recentTitle: "Your recent asks",
    waText: (name: string, amount: string, link: string) =>
      `Hi, it's ${name}. Could you send me ${amount}? You can pay it here: ${link}`,
  },
  /** The payer's side of a request — /r/[id]. */
  pay: {
    asksFor: (name: string) => `${name} is asking for`,
    // No speed claims — the flow is at least two taps (honesty law, same class
    // as "target ~30s" vs "is 30s").
    sub: "Pay it with the money you have here.",
    payCta: (name: string) => `Pay ${name}`,
    noMoneyTitle: "You don't have money here yet",
    noMoneyBody: "Money here arrives as a link. When someone sends you one, you can come back and pay this.",
    // The WhatsApp webview has its own separate storage — a payer whose money
    // lives in their real browser must not be told they have none (webview law).
    browserHint: "Received money here before? This chat window can't see it. Open this page in your usual browser.",
    copyPageLink: "Copy this page's link",
    tryDemo: "Try it out first",
    invalid: "This request link is incomplete. Ask them to send it again.",
    // A request link is a name and an amount in an address: nobody signs it and no server keeps it. So
    // anyone can write a name on one, and two people can pay the same one. Said once, before the tap.
    checkFirstNote: (name: string) =>
      `Anyone can put a name on a request link, and the same one can be paid twice. If you weren't expecting it, check with ${name} first.`,
    // Self-pay: her own request opened on her own device.
    ownRequestTitle: "This is your own request",
    ownRequestBody: "Share the link with the person you're asking. When they pay, the money shows up on your home screen.",
    /* WHERE A DIRECT PAY GOES, said from this phone's own records (lib/lookalike.ts directPayLines).
       The line used to name the account by its last four characters, and four characters at each
       end of an account are free to imitate (measured on mainnet, 2026-12-20). What cannot be
       imitated is the account itself, so the line says whether this phone has paid that very
       account before. "This phone", because nothing else stands behind it: another browser, or the
       same account restored, has no record to read. And a new account is "the account in this
       request", never "{name}'s": the name is whatever the link's writer typed. */
    directKnown: (name: string) => `Goes straight to the same account this phone paid before as ${name}.`,
    // Red, not grey: the account is known, the name is not the one it was paid under (a request can borrow any name).
    directKnownAs: (was: string, name: string) =>
      `This phone paid this account before as ${was}, not as ${name}. Check with ${name} first.`,
    directOwn: "Goes straight to another account of yours on this phone.",
    directSaved: "Goes straight to the address this phone sent money out to before.",
    // The address the saved cash-out address was found to copy, counted in its place: entered, never sent to.
    directEntered: "Goes straight to the exchange address you entered before.",
    /* A request names an account the ledger says is not open. A request comes from someone who has an
       account, so this phone does not pay it directly: a money link pays the person instead, and it
       answers no request, so it goes to them in a chat the payer already has. Nobody who has an account
       names one that is not open, so whoever wrote the request may not be that person. */
    notOpen: (name: string) =>
      `The account in this request is not open, so you pay ${name} with a money link instead. ${sendItYourselfInstead(name)}`,
    // The same, when no request was answered: "Pay again" on /contacts, whose account has closed since.
    notOpenAgain: (name: string) => `That account is not open now, so you pay ${name} with a money link instead. ${sendItYourself(name)}`,
    directNew: (name: string, short: string) =>
      `Goes straight to the account in this request (${short}). This phone has not paid it before. If you were not expecting this, check with ${name} first.`,
    directNamesake: (name: string) =>
      `This phone paid someone called ${name} before, at a different account. Check with ${name} before you pay this one.`,
    // The same account this phone paid under this name, when it also paid another account under it (two
    // people of one first name): which is which, in grey. A red line on every repeat payment would teach
    // people to skip the red line where it matters.
    directNamesakeKnown: (name: string, other: string, here: string) =>
      `This phone also paid another account as ${name} (${other}). This one is ${here}.`,
    paidDirectTitle: "Paid, and on its way",
    // A direct pay is found again from the account itself (the ledger lists it), so unlike a link
    // it can be taken back from any device that holds the account.
    paidDirectBody: (name: string) =>
      `${name} will find it waiting the next time they open Lumenia. ${LINK_COPY.directTakeBack}`,
    sendBackTitle: (name: string) => `Now send this link back to ${name}`,
    sendBackWaText: (link: string) => `Here's the money you asked for 💸 Tap to receive it: ${link}`,
  },
  /**
   * /home on a device that holds claimed money and has no account yet to hold it in
   * (components/brand/ClaimedMoney.tsx). Says where the money is before it says what is missing.
   */
  claimedMoney: {
    opening: "It's here. We're setting up your account, which takes a few seconds.",
    refused: "It's safe on this phone. We couldn't set up your account just now, so you can't send it yet.",
    dayLimit:
      "It's safe on this phone. We've reached today's limit on new accounts, so yours isn't set up yet. Please come back tomorrow: the limit resets at midnight UTC.",
    connectionLimit:
      "It's safe on this phone. Too many new accounts were opened from this connection today, so yours isn't set up yet. Switch to another connection, such as mobile data, and try again.",
    retry: "Try again",
  },
  /** Opening an account that did not work out. lib/open-account-failure.ts picks the sentence. */
  openAccount: {
    connectionLimit:
      "Too many new accounts were opened from this connection today. Switch to another connection, such as mobile data, and try again, or come back tomorrow.",
    dayLimit:
      "We've reached today's limit on new accounts. Please come back tomorrow: the limit resets at midnight UTC.",
    busy: "A lot of people are starting right now. Wait a moment and try again.",
    networkBusy: "The network is busy right now. Wait a moment and try again.",
    paused: "New accounts are paused right now. Please come back later.",
    refused: "We stopped before signing anything: what came back didn't match what this app asked for. Please try again later.",
    offline: "We couldn't reach Lumenia. Check your connection and try again.",
    unknown: "We couldn't open your account just now. Wait a moment and try again.",
  },
  /** /home — money waiting to be collected (a paid request, or any direct transfer). */
  waiting: {
    title: "Money waiting for you",
    collect: "Add to my money",
    collecting: "Adding it…",
    row: (amount: string) => `${amount} is waiting for you`,
  },
  /**
   * Money YOU sent that nobody claimed, past the 7-day window. It has NOT come back: it is the
   * sender's to take back (gasless, no jargon), and until they do it can still be claimed. The row
   * used to say "came back to you" while the link holder could still take it.
   */
  recover: {
    row: (amount: string) => `${amount} you sent has not been claimed`,
    hint: "It's yours to take back. Until you do, it can still be claimed.",
    /** The same for a link whose escrow could not be asked: past its expiry most links pay out no more. */
    linkHint: "It's yours to take back now.",
    take: "Take it back",
    taking: "Taking it back…",
    /** The same money where the escrow sends links home (0.4.0 only, see the note at the top). */
    comesBackHint: "It can't be claimed any more, and it's on its way back to you by itself. You can also take it back now.",
    groupRow: (amount: string) => `${amount} is still on your group link`,
    groupHint: "The link has closed. Whatever nobody took is yours to take back.",
    groupComesBackHint: "The link has closed. What nobody took is on its way back to you by itself. You can also take it back now.",
    /** Money in that this device holds the return of (lib/link-return.ts): licensed by that receipt. */
    returnedLabel: "Came back",
    returnedRow: (amount: string) => `${amount} came back to you`,
    returnedHint: "Nobody claimed it in time.",
    groupReturnedHint: "Nobody took that part in time.",
    seeReturn: "See the return",
  },
  link: LINK_COPY,
  /**
   * Delegated cash-out placeholder (Instawards SOW note): conversion to local
   * currency is handled by a licensed provider, never by Lumenia. UI placeholder
   * only. Lives on /home + /cash-out now — NOT on the claim success screen.
   */
  /**
   * AN ACCOUNT BUILT TO PASS FOR ONE THIS PHONE KNOWS (lib/lookalike.ts). Said the same way wherever
   * money is about to leave: paying a request, paying a person again, sending out to an exchange.
   * It is a refusal, not a warning to tap through: by accident two accounts share their ends about
   * once in 500,000 pairs, and on purpose it costs nothing. Which of the two is the copy is the
   * ledger's to say (the one opened later), so a refusal never rests on which one this phone paid
   * first. Every refusal says what is wrong, why, and a way forward a copy cannot use: a money link
   * needs no account address, and an exchange's own deposit page is where its address comes from.
   * A refusal promises a later answer only when asking again can give one.
   */
  lookalike: {
    title: "This account only looks like one you know",
    ofPaid: (was: string) => `the account this phone paid before as ${was}`,
    ofOwn: "your own account",
    ofSaved: "the address this phone sent money out to before",
    // The address the saved one was found to copy, counted in its place: entered on /send-out, never sent to.
    ofEntered: "the exchange address you entered before",
    // The older account a paid one was found to copy, counted in its place: asked for, never paid.
    ofOriginal: "an account this phone saw before",
    // An account on none of this phone's records that it holds back: said without saying what it is.
    ofHeld: "another account",
    /* How it resembles {of}, true of what the person can compare: "starts and ends like" only when the
       two addresses as written share both ends. A muxed address holds its account in the middle, and a
       match at one end only does not "start and end" alike. */
    like: (of: string, plain: boolean) => (plain ? `starts and ends like ${of}` : `looks like ${of}`),
    // A copy is newer: opened after the one it copies, or not open at all.
    /* The second sentence names the trick that was used: both ends copied, or (a match at one end, or
       the account inside a muxed address) an account made to look like another. */
    body: (like: string, plain: boolean) =>
      `It ${like}, but it is a different account, and a newer one. ${plain ? "Copying the first and last characters of a real account" : "Making an account look like a real one"} is a known way to steal money, so this phone will not send to it.`,
    payByLink: (name: string) => `You can still pay ${name} with a money link: a link needs no account address.`,
    /* A refused request is most often a forged one, and a money link pays whoever opens it first. So
       the link answers no request, and this line says where it goes: never back into the chat the
       request came from, whose writer chose the account in it. */
    linkYourself: sendItYourselfInstead,
    // For an account this phone paid under that very name, which only could not be read just now: it is theirs.
    linkYourselfKnown: sendItYourself,
    payByLinkCta: "Pay with a money link",
    copyAgain: "Copy the address again from the exchange's own deposit page.",
    /* /send-out, when the entered address cannot be told from the saved one, now or ever: which of the
       two came from the exchange is for the person to say, and forgetting the other holds it back for good.
       Said only for an address just copied from the exchange's page: that is what makes it the real one. */
    forgetSaved: "If you copied this one from the exchange's own deposit page just now, forget the saved address, then review the transfer again. From then on this phone will refuse the forgotten one.",
    forgetSavedCta: "Forget the saved address",
    // /send-out, an address held back for good: copying it again gives the same address.
    otherAddress: "Use another deposit address, if the exchange can give you one.",
    ownAccount: "That is one of your own Lumenia accounts. Paste the address the exchange gave you.",
    // The ledger could not be asked which of the two was opened first: nothing is paid until it can.
    unsureTitle: "This account could not be checked yet",
    unsureWhy: (like: string) => `It ${like}, so this phone checks which of the two was opened first.`,
    unsure: "This phone could not check this account just now, so it will not send to it yet. Try again in a minute.",
    // The ledger was asked and cannot order the two (both were opened in the same ledger, or the one on
    // record shows no opening at all): asking again gives the same answer, so nothing here says "try again".
    lastingTitle: "This account looks like another one you know",
    lastingWhy: (like: string) =>
      `It ${like}, and this phone cannot tell which of the two was opened first, so it will not send to it.`,
    /* The account on record itself, once this phone could not order it against a lookalike: it keeps the
       pair, and pays neither of the two directly from then on (lib/lookalike-memory.ts). */
    disputedTitle: "Another account looks like this one",
    disputedWhy: (of: string) =>
      `It is ${of}, but another account looks like it, and this phone cannot tell which of the two was opened first. So it will not send to either of them.`,
    // The same, for one that is on none of this phone's records any more.
    disputedHeldWhy: "Another account looks like this one, and this phone cannot tell which of the two was opened first, so it will not send to it.",
    /* An account this phone found to be a copy of an older one, on a decision about that one: refused
       from then on, on record or not (lib/lookalike-memory.ts keepCopies). {like}: how it resembles it. */
    copiedTitle: "This account may be a copy",
    copiedWhy: (of: string, like: string) =>
      `It is ${of}, but it ${like}, which was opened before it. It may be a copy made to take your money, so this phone will not send to it again.`,
    copiedHeldWhy: (like: string) => `This account ${like}, which was opened before it. It may be a copy made to take your money, so this phone will not send to it.`,
    checkAgain: "Check again",
    // While it asks again, the refusal stays on screen: the account has not passed anything yet.
    checking: "Checking...",
    // /send, while the ledger is asked about an account that resembles one on record; the pay button waits.
    checkingAccount: "Checking this account...",
    // /contacts, on a row that lost its "Pay again".
    listed: (like: string) => `This account ${like}, but it is newer. It may be a copy made to take your money.`,
    listedUnsure: (like: string) => `This account ${like}, and this phone could not check just now which of the two was opened first.`,
    listedLasting: (like: string) => `This account ${like}, and this phone cannot tell which of the two was opened first.`,
    listedDisputed: "Another account looks like this one, and this phone cannot tell which of the two was opened first.",
    listedCopied: (like: string) => `This account ${like}, which was opened before it. It may be a copy made to take your money.`,
    sameName: (short: string) => `Another account here uses this name. This one is ${short}.`,
    // /send-out's saved card, once a check found the saved address to be the newer of two that look alike.
    savedCopy: "This phone found that this address may be a copy made to take your money, so it will not offer it again.",
    // /send-out's saved card, once a check could not order the saved address against a lookalike.
    savedDisputed: "Another account looks like this address, and this phone cannot tell which of the two was opened first, so it will not offer it again.",
    // /send, paying the older account of two when this phone has the newer one on record.
    copyOnRecord: (of: string, short: string) =>
      `Careful: ${of} (${short}) starts and ends like this account, but it was opened later. It may be a copy made to take your money. Do not use it again.`,
  },
  cashOut: {
    title: "Use your money",
    spendCard: "Spend with a card",
    toTry: "Convert to Turkish lira",
    soon: "Coming soon",
    delegatedNote: "Conversion is handled by a licensed provider, coming soon.",
    // ADDITIVE (this file is in the frozen claim route's import graph): the /home
    // info row as ONE written sentence — composing it from the labels above
    // lowercased "Turkish lira" mid-sentence.
    infoRow:
      "Spending with a card and converting to Turkish lira arrive through a licensed partner, coming soon. Until then, your dollars stay yours to send.",
    // ADDITIVE (frozen-route import graph — never edit the keys above). The card on
    // /home stopped being a placeholder once /send-out shipped: the first leg of a
    // cash-out is now a real, tappable step, so the copy says what you can do rather
    // than what is coming. The lira conversion itself is still someone else's job,
    // which is exactly what the second line keeps saying.
    liveRow:
      "You can move your dollars to a licensed exchange from here, and turn them into lira there. We never touch lira ourselves, and the guide walks the whole route.",
    sendOutCta: "Send to an exchange",
    guideCta: "Read the guide",
  },
  /**
   * ADDITIVE (frozen-route import graph). Receiving money INTO your account — /add-money.
   *
   * The whole block exists to correct one belief people arrive with: that they need a memo, tag or
   * reference, because that is what every exchange asks for. They need one to pay INTO an exchange,
   * where thousands of customers share a single account. They need nothing to be paid here, because
   * the account is theirs alone. Said as a reason, so it stays true if the product changes.
   */
  receive: {
    title: "Add money",
    lead: "Money can reach you two ways: someone sends you a link, or someone sends straight to your account.",
    ownAccount: "Your money has its own account. Nobody has to say which one is yours.",
    noMemo:
      "So if a screen asks for a memo, a tag or a reference, leave it blank. That box exists for exchanges, where everyone shares one account. You don't share yours.",
    networkTitle: "Pick the right network",
    networkBody: (network: string) =>
      `Your dollars travel on ${network}. Whoever is sending has to choose that same network. Money sent on another one never arrives, and nobody can bring it back.`,
    reciprocal:
      "One thing worth knowing before you try: an exchange that can't send on this network can't send here either. It's the same road in both directions.",
    minimum:
      "Exchanges charge a fee to send and often refuse small amounts. Check their minimum. The first time, send a couple of dollars, wait for them to land, then send the rest.",
    testTitle: "These are practice dollars",
    testBody:
      "You're on a test network, so no exchange can send real money here yet. Two things do work today: someone sends you a Lumenia link, or someone else using Lumenia sends straight to the address below.",
    testFuture:
      "When Lumenia opens to real money, this is the screen you'll use. The practice dollars don't come with you.",
    addressLabel: "Your account",
    copyCta: "Copy address",
    copied: "Copied",
    qrShow: "Show code",
    qrHide: "Hide code",
    qrSep7: "For a wallet app",
    qrPlain: "Plain address",
    qrNote: "Scanning this fills in the address and the exact dollars. Pasting is safer at an exchange.",
    waiting: "Watching for money to arrive.",
    arrived: (usd: string) => `It's here. ${usd}.`,
    checkAgain: "Check again",
    faucetCta: "Get test money",
  },
  errors: {
    notFound: "This link is invalid or has expired.",
    generic: "Something went wrong. Please try again.",
    // For failed sends/pays: technical reasons (Horizon extras, status codes) must
    // never reach a money surface (vocabulary law). Honest: a rejected inner tx
    // means nothing moved.
    moneySafe: "We couldn't finish. Your money hasn't moved. Try again.",
    // What the escrow itself refused before anything was signed (lib/deposit-refusal.ts). "Try again"
    // is said only where trying again can work.
    linkLimit: "That's more than one link can hold right now. Your money hasn't moved. Try a smaller amount.",
    escrowLimit:
      "All open links together can hold only so much, and this one would go over it. Your money hasn't moved. Try a smaller amount, or try again later.",
    // The escrow's own pause, which never stops a claim. The service's halt stops both: sendRefusals.halted.
    linksPaused: "New links are paused right now. Your money hasn't moved, and links already out keep working. Please try again later.",
    notEnough: "That's more than you have. Your money hasn't moved.",
    // The escrow was asked for a closing time that has passed, or that is further away than it allows.
    clockWrong: "This device's clock is wrong. Your money hasn't moved. Set the date and time to automatic, then try again.",
    linkNotMade: "We couldn't make that link. Your money hasn't moved.",
    // Collect: the waiting money is already GONE (collected earlier, or the sender
    // reclaimed it after 7 days). Terminal, not retryable — the list refreshes so
    // the stale item disappears. Told calmly, never as "try again forever".
    collectGone: "This money is no longer waiting. It may already be in your account, or the sender took it back.",
    // A take-back the network accepted but had not confirmed yet (the sponsor's 202). Asking again is safe.
    takeBackUnconfirmed: "We asked for it back and the network hasn't confirmed it yet. This list updates when it does.",
    // The same for collecting money waiting for you (/feebump's 202). Asking again is safe: it is claimed once.
    collectUnconfirmed: "We asked for it and the network hasn't confirmed it yet. It shows in your balance when it does.",
  },
  /**
   * A send Lumenia's own service refused before anything was submitted (lib/send-refusal.ts). "Try
   * again" is said only where trying again can work, and "tomorrow" names the hour the day turns.
   */
  sendRefusals: {
    offline: "We couldn't reach Lumenia. Your money hasn't moved. Check your connection and try again.",
    tooMany: "Too many tries in a minute. Your money hasn't moved. Wait a moment, then try again.",
    halted: "Lumenia is paused right now. Your money hasn't moved, and nothing on a link is lost. Please try again later.",
    busy: "The network is busy right now. Your money hasn't moved. Try again in a moment.",
    tooLate: "That took too long to reach us. Your money hasn't moved. Check that this device's clock is right, then try again.",
    clockAhead: "This device's clock is ahead. Your money hasn't moved. Set the date and time to automatic, then try again.",
    yourDay: (limit: string) => `That goes over your limit of ${limit} a day. Your money hasn't moved. Try a smaller amount, or try again tomorrow.`,
    yourPayments: (n: number) => `You've made today's ${n} payments. Your money hasn't moved. Try again tomorrow.`,
    ourDay: "Lumenia has reached today's limit on what it can cover. Your money hasn't moved. Try again tomorrow, after midnight UTC.",
    tooSmall: "That amount is smaller than the smallest link we cover. Your money hasn't moved.",
    shareTooSmall: (least: string) => `Each share has to be at least ${least}. Your money hasn't moved.`,
    shares: (least: number, most: number) => `A group link can have ${least} to ${most} shares. Your money hasn't moved.`,
    notNow: "We can't make links right now. Your money hasn't moved. Try again in a few minutes.",
    inviteOnly: (account: string) => `Real money is invite-only for now, and this account (${account}) can't send it yet. Your money hasn't moved.`,
  },
  /**
   * A send we said had not moved, found on the ledger after all (lib/refused-sends.ts). Very rare, so
   * it says plainly that we were wrong, and the one thing that matters: do not pay it again.
   */
  lateSends: {
    title: (usd: string) => `Your ${usd} went through after all`,
    toPerson: (usd: string, name: string) => `Your ${usd} to ${name} went through after all`,
    line: "We said it hadn't moved. It arrived a little later, so don't send it again.",
    see: "See it",
    ok: "OK, got it",
    stopped: (usd: string) => `Your last ${usd} went through after all, so nothing new was sent. Send again only if you want to send more.`,
    unread: "We couldn't check on your last try just now, so nothing has been sent. Try again in a moment.",
  },
  /** Practice money that did not come (lib/send-refusal.ts). Nobody's money was moving, so none of these says it is safe. */
  practiceMoney: {
    today: "You've had all of today's practice money. Try again tomorrow.",
    tooMany: "Too many tries in a minute. Wait a moment, then try again.",
    paused: "Lumenia is paused right now, so there is no practice money to get. Please try again later.",
    later: "We couldn't get practice money just now. Try again in a moment.",
  },
  /**
   * Feedback — the "report a problem" channel (FeedbackDialog → sponsor /feedback,
   * isolated store, contact optional). ADDITIVE-ONLY block: this file is in the
   * frozen claim route's import graph, so existing keys above never change.
   */
  feedback: {
    linkLabel: "Report a problem",
    somethingWrong: "Something wrong? Tell us.",
    title: "Report a problem",
    sub: "Tell us what went wrong. We read every note.",
    categoryLabel: "What is it about?",
    catClaim: "Receiving money",
    catSend: "Sending money",
    catRequest: "Asking for money",
    catMoney: "My money",
    catSite: "The website",
    catOther: "Something else",
    messageLabel: "What happened?",
    messagePlaceholder: "The more detail, the faster we can help.",
    contactLabel: "How can we reach you? (optional)",
    contactPlaceholder: "Email or phone, only if you want a reply",
    submit: "Send it",
    sending: "Sending…",
    cancel: "Cancel",
    close: "Done",
    done: "Thank you, we got it.",
    doneSub: "If you left a way to reach you, we'll follow up.",
    error: "We couldn't send that. Please try again.",
  },
} as const;
