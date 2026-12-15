/** The character: six poses on a ground you can change, when each one appears, and what is left alone. */
import Image from "next/image";
import { Check, X } from "lucide-react";
import { brandFile } from "../files";
import { Get } from "../parts/Download";
import { Section } from "../parts/Section";
import { Switch } from "../parts/Switch";

const CAST = [
  { file: "messenger", name: "Messenger", when: "Hands over the link. The first hello." },
  { file: "wave", name: "Wave", when: "Welcome, or see you soon." },
  { file: "tap", name: "Tap", when: "The link has just been opened." },
  { file: "celebrate", name: "Celebrate", when: "The money has arrived." },
  { file: "thumbs-up", name: "Thumbs up", when: "Done. Nothing left to do." },
  { file: "heart", name: "Heart", when: "Thank you." },
];

const RULES: Array<[boolean, string, string]> = [
  [true, "At a moment that matters", "A hello, a tap, an arrival, a thank you."],
  [true, "One at a time", "This page is the only place they line up."],
  [true, "As the file is", "The feet fade out on purpose. Don't cut, flip or turn the rest."],
  [false, "No new clothes", "No coins, no hats, no other colours."],
  [false, "Never a pattern", "Not a background, not a border, not a bullet."],
  [false, "Never in bad news", "When something went wrong, words do the work."],
];

export function Messenger() {
  return (
    <Section
      id="messenger"
      title="The messenger."
      lead="A small ceramic character who brings you the link: that is the envelope. The messenger comes out when something has happened to a person, and stays home the rest of the time."
    >
      <Switch
        className="br-cast"
        title="Six poses"
        note="PNG on a transparent background. Press a pose to download it."
        label="The ground behind the messenger"
        options={[["soft", "Soft"], ["paper", "Paper"], ["peri", "Periwinkle"], ["night", "Night"]]}
      >
        <ul>
          {CAST.map((c) => {
            const path = `messenger/lumenia-messenger-${c.file}.png`;
            const f = brandFile(path);
            return (
              <li key={c.file}>
                <figure>
                  <Image src={f.href} alt={`The messenger, ${c.name.toLowerCase()}`} width={f.width} height={f.height} sizes="(max-width: 860px) 40vw, 280px" />
                  <Get path={path} of={`the messenger, ${c.name.toLowerCase()}`} />
                </figure>
                <h4 className="br-h3">{c.name}</h4>
                <p className="br-p">{c.when}</p>
                <small>
                  {f.width} by {f.height} px
                </small>
              </li>
            );
          })}
        </ul>
      </Switch>
      <ul className="br-rules">
        {RULES.map(([good, title, text]) => (
          <li key={title}>
            <span className="br-mark" data-good={good ? "" : undefined}>
              {good ? <Check size={16} strokeWidth={2.6} aria-hidden="true" /> : <X size={16} strokeWidth={2.6} aria-hidden="true" />}
            </span>
            <div>
              <h3 className="br-h3">{title}</h3>
              <p className="br-p">{text}</p>
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}
