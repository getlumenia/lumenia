/**
 * Trust: section 6, "Where is my money, exactly?". The escrow model as four iconed cards instead of a
 * wall of text, then the questions. il-trust anchors the heading.
 *
 * The questions are plain <details> sharing one name, so the browser opens one at a time by itself,
 * finds the answers with its own "find in page", and works before any script arrives. It used to be a
 * scripted accordion that left every closed answer out of the page: a reader, a search engine and a
 * slow phone all saw sixteen questions without a single answer.
 */
import type { ReactNode } from "react";
import { IntentLink as Link } from "../IntentLink";
import { Reveal } from "../Reveal";

/**
 * Four trust facts; the FAQ carries the depth.
 *
 * "Can only go to", not "can only move it": since LumenDrop 0.4.0 anybody may ask the escrow to send
 * an expired link home, and it goes to its sender and nowhere else.
 *
 * "Us included" is about the rules a link waits under: they name two people and no function of the
 * contract moves held money anywhere else. It is not the whole answer while the contract has an
 * owner who can install new code, so that is said in the same breath, with the page that reads live
 * who that is (P1-6, P1-44 in security/REMEDIATION_LOG.md; lib/safety/safety.selftest.ts holds it).
 */
const TRUST_POINTS: { icon: string; lead: string; body: ReactNode }[] = [
  { icon: "/brand-kit-assets/icon-shield.webp", lead: "Not with us.", body: "Your money moves into escrow the moment you send. We never hold it, so we can't lend it or lose it." },
  { icon: "/brand-kit-assets/icon-key.webp", lead: "It can only go to two people.", body: (
      <>
        Your recipient can claim it. If they don&apos;t within 7 days, it comes back to you by itself. The rules it waits
        under give nobody else a way in, us included. Those rules can still be changed, and the{" "}
        <Link href="/safety">safety page</Link> shows who can do that and how much notice it takes.
      </>
    ) },
  { icon: "/brand-kit-assets/icon-check.webp", lead: "Every claim is checkable.", body: "Each transfer is a public record. Don't believe this page? Open it and check for yourself." },
  { icon: "/brand-kit-assets/icon-hand.webp", lead: "Not a bank.", body: "No accounts, no balance we control, nothing with our name on it. We move money from you to someone you love, then step out of the way." },
];

const FAQ = [
  { q: "What if I lose the link, or send it to the wrong chat?", a: "Treat a money link like cash in an envelope: whoever holds it can claim it, so send it in a private message to the person it's for. If it goes to the wrong chat, don't panic. If nobody claims it, the link stops working 7 days after you sent it, and the money comes back to you by itself. Until then, whoever holds the link can claim it. Once someone claims it, it's gone, exactly like handing over cash. If that worries you, add a password when you send and the link stops being enough on its own." },
  { q: "Where can I send money from, and where to?", a: "Anywhere with a phone signal, in both directions. There's no country list, because there are no bank rails involved in the handover: you send a link, they open it. We're building for the Europe-to-Turkey route first, so that's where the local detail is sharpest, but a link from Berlin lands the same as a link from anywhere else. The country only starts to matter at the very end, when someone wants local cash in a bank account, and that part depends on which licensed exchange operates where they live." },
  { q: "How do I make a link only the right person can claim?", a: "Add a password when you send it. The money won't move until someone types it, and we can't wave it through: the password is part of the key, not a box we tick on a server. One rule decides whether it actually helps. Send the password some other way, on a call or in a different app. Put it in the same chat as the link and anyone reading that chat has both, which is the exact mistake that catches people out. Choose something a stranger wouldn't guess, because whoever holds the link can sit there and keep trying. Forget it yourself and nothing is lost: if nobody claims it in 7 days, the money comes back to you by itself." },
  { q: "I sent a link to the wrong person. Can I cancel it?", a: "Not instantly, and we'd rather say that than pretend. If nobody claims it, the link stops working 7 days after you sent it, and the money comes back to you by itself. Until then, whoever holds the link can claim it. If they already claimed it, it's theirs, the same as if you'd handed over cash to the wrong person in the street. That's the trade a link makes: nothing to install for them, no undo button for you. The password is how you avoid needing one." },
  { q: "Is this a bank?", a: "No, and that's deliberate. Banks hold your money; we never do. When you send with Lumenia, the money sits in escrow until your recipient claims it. There's no deposit insurance because there's no deposit, and nothing for us to hold. We're a way to move money, not a place to keep it." },
  { q: "What does it cost?", a: "Receiving is always free. Your recipient never pays to accept money, and we cover the small network cost behind the scenes. When we introduce a sending fee, it will be a single number shown to you before you confirm, never taken out of what your recipient gets. One thing that isn't ours to waive: if your recipient later turns the dollars into local money, the exchange doing that takes its own cut. We don't see a penny of it, and we can't discount it either." },
  { q: "What does my recipient actually need?", a: "A phone with a browser. That's the whole list. No app, no account beforehand, no ID upload to see the money. They tap the link and the money is theirs. Afterwards they choose a password (or their face) to lock it to their phone, so nobody who picks up that phone can spend it. That's their own lock on their own money, and it has nothing to do with the optional password you can put on a link when you send it. Yours guards the link on its way to them; theirs guards the money once it has arrived." },
  { q: "The money is \"held in dollars\". What does that mean?", a: "It means the amount doesn't wobble with crypto markets or shrink in a volatile currency while it waits. Your recipient can hold it as dollars and send it onward whenever they like. It is not a savings product: it earns nothing, and we'd be suspicious of anyone who told you otherwise." },
  { q: "Can my recipient turn it into lira in their bank account?", a: "Yes, but not inside Lumenia, and it isn't one tap yet. Lumenia moves the dollars out for them in a single screen, with the deposit details checked before anything leaves. The lira part happens at a licensed exchange, because turning dollars into lira and paying them to a Turkish bank is regulated work and we deliberately never touch it. Today that route takes two Binance accounts, since the Turkish one doesn't yet accept these dollars on the network they travel on. Our cash-out guide walks through it, states the waiting periods, and names the mistake that loses money. Plenty of people skip all of it and simply hold dollars, which is a reasonable thing to do when lira keeps losing value." },
  { q: "What happens if Lumenia disappears tomorrow?", a: "The money stays where it is, because we never had it: it sits on a public ledger, under your recipient's key once they claim it, or locked there while a link is still open. Money nobody claims comes back by itself because our service asks for it. Without us someone else would have to ask: anyone can, and it can only go back to you. What would go is this website, and today this website is how you reach your key. There is no way yet to carry the key into another app. We'd rather you read that here than find it out." },
  { q: "I don't have a wallet. Where is my money, and my key? Is it safe?", a: "You don't download a wallet, because Lumenia never holds your money for you. The key to it lives on your own phone. The only copy our servers ever see is the sealed one you make as a backup, and we can't open it. So we can't move your money, and there is no pot of customer money here for anyone to break into. Two things keep it safe on your side. Lock it with a password (or your face) so a stranger holding your phone can't spend it, and set up a backup so a lost phone isn't a lost balance." },
  { q: "If I lose my phone, can I get my money back?", a: "Yes, if you set up a backup first, so do it right after you claim. With your email (and your face, if your phone offers it) you can bring your money back on a new phone. The backup is an encrypted copy of your key: we store the locked box, never the key itself, so even then we can't see your money. If you skip the backup and then lose the phone, reaching that money becomes very hard, which is exactly why we nudge you to back up the moment it arrives. Two things a backup does not bring back: the list of links you sent, and the list of people you paid, with what the app learned about their accounts, which it uses to spot an account made to look like one of theirs. Both live in the browser you used, so a new phone starts with no one to compare with. The money on your links doesn't need the list: what nobody claims in 7 days comes back to your account by itself, on whichever phone you open it." },
  { q: "What if I forget my password?", a: "There is no password reset, and we would rather say that plainly than pretend. Your password is the master key to your money, and Face ID is only a shortcut on top of it, not a replacement. Nobody, us included, can unlock it for you, because we built it so we never can. That is what keeps it yours alone. So set up the backup (your email, and your face if you can) as your safety net, and pick a password you won't lose. One thing to keep separate: forgetting the password on a link you SEND loses nothing. If nobody claims it in 7 days, the money comes back to you by itself. This is about the password on your own account." },
  { q: "How do I know a Lumenia link or page is real, and not a scam?", a: "Lumenia lives at one address, getlumenia.com. We will never send you a different-looking link, and we will never ask for your password on any other site. If a page does, it isn't us. A real money link opens your money straight away; it never asks you to \"verify\" by typing your password into a strange site first. When in doubt, type getlumenia.com yourself instead of tapping a link someone forwarded. A request to pay is different: it opens on our real address, but anyone can write one, with any name and any account in it. The app refuses an account made to look like one this phone paid, and says when this phone has not paid an account before. If you weren't expecting the request, check with the person before you pay." },
  { q: "Can my dollars be frozen?", a: "Honestly, yes, but not by us, and it is rare. The dollars are a regulated digital dollar (USDC, issued by Circle), and like any regulated dollar, a balance flagged for sanctions or fraud can be frozen by the issuer. We can't freeze your money and we can't unfreeze it: we don't control the dollar itself, we only move it. For everyday transfers to family this practically never comes up. We mention it because we would rather you hear it from us than be surprised." },
  { q: "Is any of this actually real?", a: "Yes. The technology is live, and every claim in this page's proof is backed by real, publicly verifiable transfers. You can try the whole thing yourself, start to finish, so you don't have to take our word for any of it." },
];

function Chevron() {
  return (
    <svg className="faq-acc-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

export function Trust() {
  return (
    <section className="trust">
      <div className="trust-inner">
        <div className="trust-head">
          <Reveal className="trust-headcopy" amount={0.6}>
            <p className="trust-eyebrow"><span className="trust-dot" />The honest answer</p>
            <h2 className="trust-h">Where is my money, exactly?</h2>
            <p className="trust-intro">Fair question. Four facts, then anything else you want to ask.</p>
            <p className="trust-badge">
              <span className="trust-badge-star" aria-hidden="true" />
              Publicly verifiable
            </p>
          </Reveal>
          <Reveal as="figure" className="trust-il" y={0} scale={0.92} rotate={-3} duration={0.7}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/brand-kit-assets/il-trust.webp" width={1200} height={896} loading="lazy" decoding="async" alt="A shield of soft periwinkle light around a calm centre, your money held safe in escrow" />
          </Reveal>
        </div>

        <div className="trust-cards">
          {TRUST_POINTS.map((p, i) => (
            <Reveal key={p.lead} y={24} amount={0.4} duration={0.5} delay={i * 0.08}>
              <div className="trust-card">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img className="trust-card-icon" src={p.icon} width={164} height={164} loading="lazy" decoding="async" alt="" aria-hidden="true" />
                <h3 className="trust-card-lead">{p.lead}</h3>
                <p className="trust-card-body">{p.body}</p>
              </div>
            </Reveal>
          ))}
        </div>

        <Reveal className="faq" amount={0.1} duration={0.5}>
          <h3 className="faq-h">Questions</h3>
          <div className="faq-acc">
            {FAQ.map((f) => (
              <details key={f.q} name="faq" className="faq-acc-item">
                <summary className="faq-acc-trigger">
                  <h4>{f.q}</h4>
                  <Chevron />
                </summary>
                <p className="faq-acc-content">{f.a}</p>
              </details>
            ))}
          </div>
        </Reveal>
      </div>
    </section>
  );
}
