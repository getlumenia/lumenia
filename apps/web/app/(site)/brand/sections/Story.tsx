/** Why it exists: the steps that are taken away, the promise, and the four things we hold ourselves to. */
import type { CSSProperties } from "react";
import Image from "next/image";
import { Reveal } from "../../../../components/site/Reveal";
import { brandFile } from "../files";
import { Section } from "../parts/Section";

const TAKEN_AWAY = ["A wallet", "Twelve secret words", "An app to install", "A fee to receive"];

const HOLD: Array<{ icon: string; title: string; text: string }> = [
  { icon: "people", title: "Start with the person receiving", text: "They did not ask for any of this. If a step only helps us, it goes." },
  { icon: "link", title: "One thing to do", text: "Most screens have one next step, in words a friend would use." },
  { icon: "key", title: "The money is never ours", text: "It waits on a public ledger. The link opens it. If nobody does, it goes back to the sender by itself after seven days." },
  { icon: "arrived", title: "Say what is true today", text: "What works, what is practice, what is not ready yet." },
];

export function Story() {
  return (
    <Section
      id="story"
      title="Nothing to set up."
      lead="Receiving money from far away usually starts with homework. Plenty of people stop there. So we are known by what we take away: every step that puts people off is crossed out, until one is left."
    >
      <div className="br-story">
        <Reveal as="div" className="br-away" amount={0.35} y={0}>
          <p className="br-vh">What we take away:</p>
          <ul>
            {TAKEN_AWAY.map((step, i) => (
              <li key={step} style={{ "--i": i } as CSSProperties}>
                <s>{step}</s>
              </li>
            ))}
          </ul>
          <p className="br-keep">
            Just a link.
            <span className="br-tick" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 6 9 17l-5-5" pathLength="1" />
              </svg>
            </span>
          </p>
        </Reveal>
        <figure className="br-promise">
          <Image src={brandFile("pictures/lumenia-picture-home.jpg").href} alt="An armchair by a window at dusk, a phone glowing on the side table" fill sizes="(max-width: 900px) 92vw, 620px" />
          <blockquote>Your money is never ours. That&apos;s the point.</blockquote>
        </figure>
      </div>
      <ul className="br-hold">
        {HOLD.map((h) => (
          <li key={h.title}>
            <Image src={brandFile(`icons/lumenia-icon-${h.icon}.png`).href} alt="" width={56} height={56} sizes="56px" />
            <h3 className="br-h3">{h.title}</h3>
            <p className="br-p">{h.text}</p>
          </li>
        ))}
      </ul>
    </Section>
  );
}
