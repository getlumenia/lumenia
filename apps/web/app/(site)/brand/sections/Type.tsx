/** The two faces, a place to try them, the steps of the scale, and the few rules. */
import { ArrowUpRight } from "lucide-react";
import { Part, Section } from "../parts/Section";
import { TypeTester } from "../parts/TypeTester";

const SCALE: Array<{ step: string; spec: string; text: string }> = [
  { step: "Display", spec: "Sentient, 40 to 88 px", text: "Money home, in a link." },
  { step: "Heading 1", spec: "Sentient, 34 to 60 px", text: "Nothing to set up." },
  { step: "Heading 2", spec: "Sentient, 26 to 40 px", text: "No seed phrase. Nothing to memorize." },
  { step: "Heading 3", spec: "Sentient, 22 px", text: "See the public record" },
  { step: "Lead", spec: "Switzer, 19 px", text: "Paste a link into a chat. They tap it, and the money is theirs." },
  { step: "Body", spec: "Switzer, 16 px", text: "Practice money lets you walk through all of it before anything is real." },
  { step: "Small", spec: "Switzer, 14 px", text: "They get the link in a chat they already use." },
  { step: "Caption", spec: "Switzer, 12.5 px, medium", text: "Held in dollars" },
];

const RULES = [
  ["Sentence case", "Only the first letter is large, in headlines and on buttons too."],
  ["Set tight, set short", "Headlines close up a little (-0.02 to -0.03 em) and stay under about twelve words."],
  ["Numbers in columns", "Amounts use figures of one width, so they line up and don't jump."],
  ["Left, or in the middle", "Never justified. Lines stay under about 80 characters."],
];

export function Type() {
  return (
    <Section
      id="type"
      title="Two typefaces."
      lead="Sentient is for what we want you to feel. Switzer is for what you need to know. Both are free to use."
    >
      <div className="br-faces">
        <article className="br-face br-face-sentient">
          <p className="br-aa" aria-hidden="true">Aa</p>
          <div>
            <h3>Sentient</h3>
            <p className="br-p">Headlines, amounts in a headline, the odd short sentence. Medium, set tight.</p>
            <p className="br-glyphs">ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789 $&amp;?!</p>
            <a className="br-link" href="https://www.fontshare.com/fonts/sentient" target="_blank" rel="noreferrer">
              Get Sentient, free at Fontshare <ArrowUpRight size={15} aria-hidden="true" />
            </a>
          </div>
        </article>
        <article className="br-face br-face-switzer">
          <p className="br-aa" aria-hidden="true">Aa</p>
          <div>
            <h3>Switzer</h3>
            <p className="br-p">Everything you read or press. Regular, medium and semibold.</p>
            <p className="br-glyphs">ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789 $&amp;?!</p>
            <a className="br-link" href="https://www.fontshare.com/fonts/switzer" target="_blank" rel="noreferrer">
              Get Switzer, free at Fontshare <ArrowUpRight size={15} aria-hidden="true" />
            </a>
          </div>
        </article>
      </div>

      <Part title="Try them" note="Write over the line below." />
      <TypeTester />

      <Part title="The steps" note="The sizes to start from. A big page like this one may go larger." />
      <dl className="br-scale">
        {SCALE.map((s, i) => (
          <div key={s.step} className={`br-step br-step-${i + 1}`}>
            <dt>
              {s.step} <span>{s.spec}</span>
            </dt>
            <dd>{s.text}</dd>
          </div>
        ))}
      </dl>

      <ul className="br-notes">
        {RULES.map(([title, text]) => (
          <li key={title}>
            <h3 className="br-h3">{title}</h3>
            <p className="br-p">{text}</p>
          </li>
        ))}
      </ul>
    </Section>
  );
}
