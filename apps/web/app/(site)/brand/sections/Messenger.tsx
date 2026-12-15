/** The character: six poses on a ground you can change, when each one appears, and what is left alone. */
import { Check, X } from "lucide-react";
import { Mascot, type MascotPose } from "../../../../components/brand/Mascot";
import { brandFile } from "../files";
import { Get } from "../parts/Download";
import { Section } from "../parts/Section";
import { Switch } from "../parts/Switch";

const CAST: Array<{ pose: MascotPose; file: string; name: string; when: string }> = [
  { pose: "messenger", file: "messenger", name: "Messenger", when: "Hands over the link. The first hello." },
  { pose: "wave", file: "wave", name: "Wave", when: "Welcome, or see you soon." },
  { pose: "phone", file: "tap", name: "Tap", when: "The link has just been opened." },
  { pose: "celebrate", file: "celebrate", name: "Celebrate", when: "The money has arrived." },
  { pose: "thumbsup", file: "thumbs-up", name: "Thumbs up", when: "Done. Nothing left to do." },
  { pose: "heart", file: "heart", name: "Heart", when: "Thank you." },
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
          {CAST.map((c) => (
            <li key={c.pose}>
              <figure>
                <Mascot pose={c.pose} enter="none" lazy alt={`The messenger, ${c.name.toLowerCase()}`} />
                <Get path={`messenger/lumenia-messenger-${c.file}.png`} of={`the messenger, ${c.name.toLowerCase()}`} />
              </figure>
              <h4 className="br-h3">{c.name}</h4>
              <p className="br-p">{c.when}</p>
              <small>
                {brandFile(`messenger/lumenia-messenger-${c.file}.png`).width} by {brandFile(`messenger/lumenia-messenger-${c.file}.png`).height} px
              </small>
            </li>
          ))}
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
