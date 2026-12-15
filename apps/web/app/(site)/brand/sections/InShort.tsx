/** The name, two ready-made descriptions and the facts a writer looks up first. */
import { CopyButton } from "../parts/CopyButton";
import { Section } from "../parts/Section";

const LINE = "Money home, in a link.";
const SENTENCE =
  "Lumenia lets you send money with a link. The person receiving it taps the link and the money is theirs: no app, no wallet, and nothing to pay.";
const PARAGRAPH =
  "Lumenia lets you send money with a link. You paste it into any chat. The person receiving it opens it in their browser, taps, and the money is theirs: no app, no wallet, no seed phrase, and nothing to pay to receive. Until then the money waits on a public ledger, never in Lumenia's hands, and anyone can check the record. Lumenia runs on practice money today. Real money is invite-only for now.";

const FACTS: Array<[string, string]> = [
  ["What it is", "A way to send money with a link"],
  ["What the receiver needs", "A browser"],
  ["What it costs to receive", "Nothing"],
  ["Where the money waits", "On a public ledger anyone can read"],
  ["Where it stands", "Practice money for everyone. Real money by invitation"],
];

export function InShort() {
  return (
    <Section
      id="short"
      title={
        <>
          It is Lumenia.
          <br />
          One word, capital&nbsp;L.
        </>
      }
      lead="Not Luminia, not Lumeria, never in capitals. Below are the words we use about ourselves. Take them as they are."
    >
      <div className="br-short">
        <div className="br-card br-say br-say-line">
          <h3 className="br-h3">In five words</h3>
          <p>{LINE}</p>
          <CopyButton value={LINE} className="br-copy" idle="Copy" name="Copy the five words" />
        </div>
        <div className="br-card br-say">
          <h3 className="br-h3">In a sentence</h3>
          <p>{SENTENCE}</p>
          <CopyButton value={SENTENCE} className="br-copy" idle="Copy" name="Copy the sentence" />
        </div>
        <div className="br-card br-say br-say-long">
          <h3 className="br-h3">In a paragraph</h3>
          <p>{PARAGRAPH}</p>
          <CopyButton value={PARAGRAPH} className="br-copy" idle="Copy" name="Copy the paragraph" />
        </div>
        <dl className="br-facts">
          {FACTS.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Section>
  );
}
