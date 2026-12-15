/** How we write: the words we use instead, one text made plain, numbers and names, and our headlines. */
import { CopyButton } from "../parts/CopyButton";
import { Part, Section } from "../parts/Section";

const WORDS: Array<[string, string]> = [
  ["You pay nothing to receive.", "Gasless"],
  ["Tap the link.", "Connect your wallet"],
  ["Held in dollars.", "Stablecoin balance"],
  ["See the public record.", "View transaction hash"],
  ["You can take it back.", "Reclaim the escrow"],
  ["Practice money.", "Testnet tokens"],
  ["About 30 seconds is the target.", "Instant"],
];

const LINES = ["Money home, in a link.", "You send. They just tap.", "Nothing to set up.", "They tap it, and it's theirs.", "No wallet. No seed phrase. No app. Just a link.", "Let the link do the asking."];

const STYLE: Array<[string, string]> = [
  ["Amounts", "$25.00, with both decimals and the sign in front."],
  ["Names", "First names, as their owners write them. \"Ana sent you $25.00.\""],
  ["Time", "\"2m ago\", \"3h ago\", \"5d ago\". A date only where the day matters."],
  ["Buttons", "A verb and what it acts on: \"Take $25.00\", \"Copy link\"."],
  ["Bad news", "What happened, whether the money is safe, what to do next. In that order."],
  ["Never", "Exclamation marks, capitals for effect, \"seamless\", \"revolutionary\", a promise we can't show."],
];

export function Voice() {
  return (
    <Section id="voice" title="Say it plainly, to one person." lead="Name the worry, then take it away. Short sentences. If something is not ready, we say that it is not ready.">
      <table className="br-words">
        <thead>
          <tr>
            <th scope="col">We write</th>
            <th scope="col">We cross out</th>
          </tr>
        </thead>
        <tbody>
          {WORDS.map(([ours, theirs]) => (
            <tr key={ours}>
              <td>{ours}</td>
              <td>
                <s>{theirs}</s>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="br-two br-rewrite">
        <figure className="br-card">
          <figcaption className="br-h3">Before</figcaption>
          <blockquote>
            <s>Transaction failed. The escrow could not be funded due to an unexpected network error. Please retry your request!</s>
          </blockquote>
        </figure>
        <figure className="br-card br-card-on">
          <figcaption className="br-h3">After</figcaption>
          <blockquote>We couldn&apos;t finish. Your money hasn&apos;t moved. Try again.</blockquote>
        </figure>
      </div>

      <dl className="br-style">
        {STYLE.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>

      <Part title="Lines we use" note="Headlines you may quote. Press one to copy it." />
      <ul className="br-lines-we-use">
        {LINES.map((line) => (
          <li key={line}>
            <CopyButton value={line} className="br-line" name={`Copy: ${line}`}>
              <span>{line}</span>
            </CopyButton>
          </li>
        ))}
      </ul>
    </Section>
  );
}
