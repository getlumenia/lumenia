/**
 * Footer: the Periwinkle footer closing every page in the (site) group, over the living bg-footer
 * glow. The brand-kit messenger (avatar-heart, bg-removed + watermark cleaned) stands on a soft
 * ground-glow as a warm sign-off. Per the owner logo rule, no text "Lumenia": the link mark stands
 * in its place.
 */
import "./footer.css";
import { AvatarReveal } from "./AvatarReveal";
import { AmbientVideo } from "../AmbientVideo";
import { IntentLink } from "../IntentLink";
import { FeedbackDialog } from "../../FeedbackDialog";
import { copy } from "../../../lib/copy";
import { realMoneyOpen, waitlistCta } from "../../../lib/real-money";

/* The waitlist entry follows the retirement switch (lib/real-money.ts): /start once real money is
   open to everyone, and never a waitlist for something already open. */
const WAITLIST: [string, string] = [realMoneyOpen() ? "Get started" : "Waitlist", waitlistCta().href];

const COLS = [
  { title: "Product", links: [["How it works", "/how-it-works"], ["See it work", "/try"], ["Browser extension", "/extension"], ["Tools", "/tools"], WAITLIST, ["Cash-out", "/cash-out"]] },
  { title: "Company", links: [["About", "/about"], ["Roadmap", "/roadmap"], ["Live numbers", "/stats"], ["Public ledger", "/ledger"], ["Developers", "/developers"], ["Brand", "/brand"]] },
  { title: "Legal", links: [["Privacy", "/privacy"], ["Terms", "/terms"], ["Safety", "/safety"]] },
];

export function Footer() {
  return (
    <footer className="foot">
      {/* Living footer glow, one per theme: bg-footer (dark navy smoke) in dark, bg-soft (light
          lavender drift) in light. Only the showing theme's video is ever fetched. */}
      <AmbientVideo theme="dark" className="foot-bg" poster="/brand-kit-assets/bg-footer.webp"
        sources={["/brand-kit-assets/video/bg-footer.webm", "/brand-kit-assets/video/bg-footer.mp4"]} />
      <AmbientVideo theme="light" className="foot-bg-light" poster="/brand-kit-assets/bg-soft.webp"
        sources={["/brand-kit-assets/video/bg-soft.webm", "/brand-kit-assets/video/bg-soft.mp4"]} />
      <div className="foot-scrim" aria-hidden="true" />

      <div className="foot-inner">
        <div className="foot-brand">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="foot-mark" src="/brand-kit-assets/mark-link-128.webp" width={40} height={40} loading="lazy" decoding="async" alt="Lumenia" />
          <p className="foot-tag">Money home, without the ordeal.</p>
          <AvatarReveal
            src="/brand-kit-assets/avatar-heart-cut-480.webp"
            width={480}
            height={480}
            variant="rise"
            wrapClassName="foot-mascot-wrap"
            glowClassName="foot-mascot-glow"
            className="foot-mascot"
          />
        </div>

        <nav className="foot-nav" aria-label="Footer">
          {COLS.map((c) => (
            <div className="foot-col" key={c.title}>
              <span className="foot-ct">{c.title}</span>
              {c.links.map(([label, href]) => (
                <IntentLink key={href} href={href}>{label}</IntentLink>
              ))}
            </div>
          ))}
          {/* Support — the product's one always-there human channel (sponsor /feedback, isolated store). */}
          <div className="foot-col">
            <span className="foot-ct">Support</span>
            <FeedbackDialog trigger={copy.feedback.linkLabel} />
          </div>
        </nav>
      </div>

      <div className="foot-bottom">
        <span>Your money is never ours. That&apos;s the point.</span>
      </div>
    </footer>
  );
}
