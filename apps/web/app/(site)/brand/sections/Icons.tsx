/** The sixteen clay tiles, the thin icons, and how a new one is made. */
import Image from "next/image";
import { brandFile } from "../files";
import { Get } from "../parts/Download";
import { LineIcons } from "../parts/LineIcons";
import { Part, Section } from "../parts/Section";
import { Switch } from "../parts/Switch";

const TILES = [
  ["send", "Send"], ["receive", "Receive"], ["ask", "Ask"], ["link", "The link"], ["arrived", "Arrived"], ["face-id", "Face ID"], ["key", "Your key"], ["seven-days", "Seven days"],
  ["home", "Home"], ["you", "You"], ["activity", "Activity"], ["alerts", "Alerts"], ["messages", "Messages"], ["people", "People"], ["split", "Split"], ["settings", "Settings"],
] as const;

/** Where a round, a tall and a wide object sit on the tile's 12 by 12 grid. */
const KEYLINES = [
  <circle key="round" className="br-kl-shape" cx="54" cy="54" r="40" />,
  <rect key="tall" className="br-kl-shape" x="27" y="13" width="54" height="82" rx="10" />,
  <rect key="wide" className="br-kl-shape" x="13" y="27" width="82" height="54" rx="10" />,
];

export function Icons() {
  return (
    <Section
      id="icons"
      title="Small, soft, one thing each."
      lead="Two sets. Clay tiles name a place in the product: send, ask, people. Thin lines go on buttons and in menus, beside the word they belong to. Neither one decorates a sentence."
    >
      <Switch
        className="br-tiles"
        title="Sixteen tiles"
        note="PNG with a clear ground, 164 px. Press one to download it. They are small drawings: don't enlarge them."
        label="The ground behind the tiles"
        options={[["paper", "Paper"], ["soft", "Soft"], ["night", "Night"]]}
      >
        <ul>
          {TILES.map(([file, name]) => (
            <li key={file}>
              <span>
                <Image src={brandFile(`icons/lumenia-icon-${file}.png`).href} alt="" width={112} height={112} sizes="112px" />
                <Get path={`icons/lumenia-icon-${file}.png`} of={`the ${name.toLowerCase()} tile`} />
              </span>
              {name}
            </li>
          ))}
        </ul>
      </Switch>

      <Part title="Twenty-eight lines" note="Round ends, two pixels wide on a grid of 24, in the colour of the words beside them. Press one to copy its SVG. They are from Lucide, which is free to use." />
      <LineIcons />

      <div className="br-two">
        <div className="br-card">
          <svg className="br-keylines" viewBox="0 0 362 108" aria-hidden="true" fill="none">
            {KEYLINES.map((object, k) => (
              <g key={k} transform={`translate(${1 + k * 126} 0)`}>
                <path className="br-kl-grid" d={Array.from({ length: 13 }, (_, i) => `M${i * 9} 0V108M0 ${i * 9}H108`).join("")} />
                <rect className="br-kl-tile" x="1" y="1" width="106" height="106" rx="31" />
                {object}
              </g>
            ))}
          </svg>
          <h3 className="br-h3">Inside a tile</h3>
          <p className="br-p">Round, tall or wide, the object fills about three quarters of the tile and sits where the eye says the middle is. One object, three colours, light from the top left.</p>
        </div>
        <div className="br-card">
          <div className="br-atsize" aria-hidden="true">
            {[96, 64, 40, 28].map((s) => (
              <Image key={s} src={brandFile("icons/lumenia-icon-send.png").href} alt="" width={s} height={s} sizes={`${s}px`} />
            ))}
          </div>
          <h3 className="br-h3">At size</h3>
          <p className="br-p">64 px on a home screen, 40 px in a list. Below 28 px take the thin line instead.</p>
        </div>
      </div>
    </Section>
  );
}
