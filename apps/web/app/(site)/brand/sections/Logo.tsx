/** The wordmark in every version we hand out, the two marks beside it, and how to place them. */
import Image from "next/image";
import { Check, X } from "lucide-react";
import { brandFile } from "../files";
import { Chip } from "../parts/Download";
import { Part, Section } from "../parts/Section";
import { ClearSpace, Wordmark } from "../parts/Wordmark";

const VERSIONS = [
  { file: "on-light", name: "On light", note: "Periwinkle letters. The first choice.", ground: "paper", ink: "peri" },
  { file: "on-dark", name: "On dark", note: "Lavender letters, for after dark.", ground: "night", ink: "lavender" },
  { file: "on-periwinkle", name: "On periwinkle", note: "Pale letters, for our own colour.", ground: "peri", ink: "pale" },
] as const;

const FLAT = [
  { file: "one-colour-ink", name: "One colour, ink", note: "For a single ink, a stamp, an engraving.", ground: "paper" },
  { file: "one-colour-white", name: "One colour, white", note: "The same, on anything dark and quiet.", ground: "ink" },
] as const;

const GROUNDS = [
  { ground: "paper", ink: "peri", good: true, say: "Paper" },
  { ground: "soft", ink: "peri", good: true, say: "A soft tint" },
  { ground: "night", ink: "lavender", good: true, say: "Night" },
  { ground: "peri", ink: "lavender", good: false, say: "Lavender on periwinkle: too close" },
  { ground: "night", ink: "peri", good: false, say: "Periwinkle on night: too dark" },
  { ground: "busy", ink: "peri", good: false, say: "A busy picture" },
] as const;

const DONTS = [
  ["colour", "give it another colour"],
  ["stretch", "stretch it"],
  ["tilt", "tilt it"],
  ["type", "type it out in a font"],
  ["outline", "draw around it"],
  ["shadow", "give it a shadow"],
  ["box", "put it in a box of its own"],
  ["dark", "put out the light"],
] as const;

export function Logo() {
  return (
    <Section
      id="logo"
      title="Drawn, not typed."
      lead="The L runs on under the u, and the dot of the i is a small light. That is the whole logo, so please use the file as it is. SVG stays sharp at any size; PNG comes on a transparent background."
    >
      <ul className="br-logos">
        {VERSIONS.map((v) => (
          <li key={v.file}>
            <figure className={`br-ground br-ground-${v.ground}`}>
              <Wordmark className={`br-wm br-ink-${v.ink}`} label={`The wordmark, ${v.name.toLowerCase()}`} />
            </figure>
            <div className="br-cap">
              <div>
                <h3 className="br-h3">{v.name}</h3>
                <p className="br-p">{v.note}</p>
              </div>
              <div className="br-chips">
                <Chip path={`logo/lumenia-wordmark-${v.file}.svg`} of={`the wordmark ${v.name.toLowerCase()}`} />
                <Chip path={`logo/lumenia-wordmark-${v.file}-1024.png`} label="PNG" of={`the wordmark ${v.name.toLowerCase()}`} />
                <Chip path={`logo/lumenia-wordmark-${v.file}-4096.png`} label="PNG, large" of={`the wordmark ${v.name.toLowerCase()}`} />
              </div>
            </div>
          </li>
        ))}
        {FLAT.map((v) => (
          <li key={v.file} className="br-logo-flat">
            <figure className={`br-ground br-ground-${v.ground}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className="br-wm" src={brandFile(`logo/lumenia-wordmark-${v.file}.svg`).href} alt={`The wordmark, ${v.name.toLowerCase()}`} width={1391} height={328} loading="lazy" decoding="async" />
            </figure>
            <div className="br-cap">
              <div>
                <h3 className="br-h3">{v.name}</h3>
                <p className="br-p">{v.note}</p>
              </div>
              <div className="br-chips">
                <Chip path={`logo/lumenia-wordmark-${v.file}.svg`} of={v.name} />
                <Chip path={`logo/lumenia-wordmark-${v.file}-4096.png`} label="PNG" of={v.name} />
              </div>
            </div>
          </li>
        ))}
      </ul>

      <Part title="Where the name does not fit" note="Three pictures that stand in for it." />
      <ul className="br-stands">
        <li>
          <figure className="br-ground br-ground-paper">
            <Image src={brandFile("logo/lumenia-small-mark-1024.png").href} alt="Two periwinkle ends joined by one arc" width={190} height={190} sizes="190px" />
          </figure>
          <div className="br-cap">
            <div>
              <h3 className="br-h3">The small mark</h3>
              <p className="br-p">One who sends, one who receives, and the arc between them. For a chat bubble or a list.</p>
            </div>
            <div className="br-chips"><Chip path="logo/lumenia-small-mark-1024.png" of="the small mark" /></div>
          </div>
        </li>
        <li>
          <figure className="br-ground br-ground-soft">
            <Image src={brandFile("logo/lumenia-app-icon-rounded-1024.png").href} alt="The messenger on a periwinkle square with round corners" width={170} height={170} sizes="170px" />
          </figure>
          <div className="br-cap">
            <div>
              <h3 className="br-h3">The app icon</h3>
              <p className="br-p">For a home screen or a store. Take the square one when the system rounds it for you.</p>
            </div>
            <div className="br-chips">
              <Chip path="logo/lumenia-app-icon-rounded-1024.png" label="PNG, rounded" of="the app icon" />
              <Chip path="logo/lumenia-app-icon-1024.png" label="PNG, square" of="the app icon" />
            </div>
          </div>
        </li>
        <li>
          <figure className="br-ground br-ground-night">
            <Image className="br-round" src={brandFile("logo/lumenia-profile-picture-800.png").href} alt="The messenger, small enough to be cut to a circle" width={170} height={170} sizes="170px" />
          </figure>
          <div className="br-cap">
            <div>
              <h3 className="br-h3">The profile picture</h3>
              <p className="br-p">The messenger stands a little smaller, so a round frame leaves the face and the envelope whole.</p>
            </div>
            <div className="br-chips"><Chip path="logo/lumenia-profile-picture-800.png" of="the profile picture" /></div>
          </div>
        </li>
      </ul>

      <div className="br-two">
        <figure className="br-card br-space">
          <div className="br-ground br-ground-paper">
            <ClearSpace className="br-clear" label="The wordmark in a thin box, with an empty space as tall as its L on every side" />
          </div>
          <figcaption>
            <h3 className="br-h3">Room around it</h3>
            <p className="br-p">Keep a space as tall as the L free on every side. Nothing goes in there.</p>
          </figcaption>
        </figure>
        <figure className="br-card br-space">
          <div className="br-ground br-ground-paper br-sizes">
            {[240, 140, 72].map((w) => (
              <span key={w}>
                <Wordmark className="br-ink-peri" style={{ width: w }} />
                <small>{w} px</small>
              </span>
            ))}
            <span>
              <Image src={brandFile("logo/lumenia-small-mark-1024.png").href} alt="" width={40} height={40} sizes="40px" />
              <small>below that, the small mark</small>
            </span>
          </div>
          <figcaption>
            <h3 className="br-h3">How small</h3>
            <p className="br-p">Keep it 72 px wide or more on a screen. Only our own menus go smaller.</p>
          </figcaption>
        </figure>
      </div>

      <Part title="What it stands on" note="Quiet, and clearly lighter or darker than the letters." />
      <ul className="br-onto">
        {GROUNDS.map((g) => (
          <li key={g.say}>
            <span className={`br-ground br-ground-${g.ground}`}>
              {g.ground === "busy" && <Image src={brandFile("pictures/lumenia-picture-an-open-door.jpg").href} alt="" fill sizes="280px" />}
              <Wordmark className={`br-wm br-ink-${g.ink}`} />
            </span>
            <span className="br-verdict" data-good={g.good ? "" : undefined}>
              {g.good ? <Check size={15} strokeWidth={2.6} aria-label="Yes:" /> : <X size={15} strokeWidth={2.6} aria-label="No:" />}
              {g.say}
            </span>
          </li>
        ))}
      </ul>

      <Part title="Beside another name" note="Same height, the space of an L on both sides, one thin line between. Only when we have agreed to do something together." />
      <div className="br-ground br-ground-paper br-beside" role="img" aria-label="The wordmark, a thin upright line, and an empty frame for the other name at the same height">
        <Wordmark className="br-ink-peri" />
        <i />
        <span>Your logo</span>
      </div>

      <h3 className="br-h3 br-gap">Please don&apos;t</h3>
      <ul className="br-donts">
        {DONTS.map(([how, say]) => (
          <li key={how}>
            <span className={`br-dont br-dont-${how}`} aria-hidden="true">
              {how === "type" ? "Lumenia" : how === "dark" ? <DarkDot /> : <Wordmark className="br-wm" />}
            </span>
            {say}
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** The one that shows what is lost: the letters in colour, and no light on the i. */
function DarkDot() {
  return <i className="br-dark-dot" style={{ maskImage: `url(${brandFile("logo/lumenia-wordmark-one-colour-ink.svg").href})`, WebkitMaskImage: `url(${brandFile("logo/lumenia-wordmark-one-colour-ink.svg").href})` }} />;
}
