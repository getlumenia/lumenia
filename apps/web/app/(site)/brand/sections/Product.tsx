/** The running product, photographed on practice money by day and after dark, and the pieces it is made of. */
import Image from "next/image";
import { PersonChip } from "../../../../components/brand/PersonChip";
import { StatusPill } from "../../../../components/brand/StatusPill";
import "../../../../components/site/app-theme.css";
import { brandFile } from "../files";
import { Get } from "../parts/Download";
import { Part, Section } from "../parts/Section";
import { Switch } from "../parts/Switch";

const PHONES: Array<{ file: string; name: string; alt: string; both: boolean }> = [
  { file: "start", name: "Hello", alt: "The messenger says: Hey, I've got a message for you. One button: Get started", both: true },
  { file: "money-for-you", name: "The link, opened", alt: "Ana sent you money, $0.50, and one button: Take $0.50", both: false },
  { file: "you-are-in", name: "You're in", alt: "You're in. The messenger celebrates, and one button: See my money", both: true },
  { file: "someone-asks", name: "Somebody asks", alt: "Ana is asking for $25.00, and one button: Pay Ana $25.00", both: true },
  { file: "split", name: "A bill, split", alt: "$42.00 split three ways, a link to share for each person", both: true },
  { file: "activity", name: "Activity", alt: "A list of what was sent and received", both: true },
];

export function Product() {
  return (
    <Section
      id="product"
      title="One thing on every screen."
      lead="These are photographs of the running app on practice money, not drawings. Use them when you show the product. If you have to crop one, crop the bottom."
    >
      <Switch
        className="br-phones"
        title="The app and the extension"
        note="PNG, the phone 1170 by 2532 and the extension 1080 by 1800. Press one to download it."
        label="The look of the app"
        options={[["light", "By day"], ["dark", "After dark"]]}
      >
        <ul>
          {PHONES.map((p) => (
            <li key={p.file}>
              {(p.both ? ["light", "dark"] : ["light"]).map((look) => {
                const path = `screens/lumenia-app-${p.file}-${look}.png`;
                return (
                  <span key={look} className="br-phone" data-look={p.both ? look : "any"}>
                    <Image src={brandFile(path).href} alt={p.alt} width={390} height={844} sizes="300px" />
                    <Get path={path} of={`the screen ${p.name}`} />
                  </span>
                );
              })}
              {p.name}
              {!p.both && <small>One look: it opens light for everybody</small>}
            </li>
          ))}
          <li className="br-popup">
            {["light", "dark"].map((look) => {
              const path = `screens/lumenia-extension-send-${look}.png`;
              return (
                <span key={look} className="br-phone" data-look={look}>
                  <Image src={brandFile(path).href} alt="The browser extension: How much are you sending? And one button: Make the link" width={360} height={600} sizes="360px" />
                  <Get path={path} of="the extension's window" />
                </span>
              );
            })}
            The browser extension
          </li>
        </ul>
      </Switch>

      <Part title="The pieces" note="What you press is periwinkle and says what it does. When there is one next step, there is one such button. Everything else is quieter." />
      <div className="br-pieces">
        <div className="br-card">
          <div className="br-piece">
            <span className="br-ui br-ui-main">Take $25.00</span>
            <span className="br-ui br-ui-quiet">Copy link</span>
            <button type="button" disabled className="br-ui br-ui-off">
              Make the link
            </button>
          </div>
          <h3 className="br-h3">Buttons</h3>
          <p className="br-p">The main one is 48 to 56 px tall, so a thumb finds it. Its label is the action, with the amount in it.</p>
        </div>
        <div className="br-card">
          <div className="br-piece app-pw">
            <StatusPill status="waiting" />
            <StatusPill status="received" />
            <StatusPill status="returned" />
          </div>
          <h3 className="br-h3">Where a link stands</h3>
          <p className="br-p">Three states, in words people know. Only money that arrived gets the colour.</p>
        </div>
        <div className="br-card">
          <div className="br-piece app-pw">
            <PersonChip name="Ana" />
            <PersonChip name="Leo" />
            <PersonChip name="Eva" />
          </div>
          <h3 className="br-h3">People</h3>
          <p className="br-p">A letter and a first name. We never invent a face.</p>
        </div>
        <div className="br-card">
          <div className="br-piece">
            <span className="br-amount">$25.00</span>
          </div>
          <h3 className="br-h3">Amounts</h3>
          <p className="br-p">The heaviest thing on the screen, always with two decimals.</p>
        </div>
      </div>
    </Section>
  );
}
