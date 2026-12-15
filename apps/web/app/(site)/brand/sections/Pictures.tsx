/** The eight scenes, the plain grounds, and how a new picture is made. */
import type { CSSProperties } from "react";
import Image from "next/image";
import { brandFile } from "../files";
import { Chip, Get } from "../parts/Download";
import { Part, Section } from "../parts/Section";

const SCENES: Array<{ file: string; name: string; alt: string; spot: string }> = [
  { file: "passing-it-on", name: "Passing it on", alt: "Two woollen hands passing a glowing periwinkle light across a wooden table", spot: "a" },
  { file: "an-open-door", name: "An open door", alt: "A round wooden door standing open onto a lit living room", spot: "b" },
  { file: "asking", name: "Asking", alt: "An open clay hand holding a soft periwinkle light", spot: "c" },
  { file: "home", name: "Home", alt: "An armchair by a window at dusk, a phone glowing on the side table", spot: "d" },
  { file: "the-tap", name: "The tap", alt: "A clay hand tapping a phone, and a periwinkle light opening under the finger", spot: "e" },
  { file: "ribbons", name: "Ribbons", alt: "Three ribbons, indigo, periwinkle and lilac, crossing over warm paper", spot: "f" },
  { file: "celebration", name: "Arrived", alt: "Periwinkle confetti and paper streamers falling through warm light", spot: "g" },
  { file: "night-light", name: "Night light", alt: "A soft periwinkle light moving through the dark", spot: "h" },
];

const MADE: Array<[string, string]> = [
  ["One light", "When there is money in the picture, it is the one periwinkle light."],
  ["Warm things", "Clay, wool, wood and paper. Something you could hold."],
  ["A real hour", "Window light or lamp light, when there is a room."],
  ["Left out", "Coins, chains, neon, glass, chrome, and portraits of people who don't exist."],
];

const GROUNDS = [["paper", "Paper"], ["periwinkle", "Periwinkle"], ["night", "Night"]] as const;

export function Pictures() {
  return (
    <Section
      id="pictures"
      title="Warm things you could hold."
      lead="Eight scenes to set beside our name. Press one to download it. Please don't tint them or lay the wordmark over them."
    >
      <ul className="br-scenes">
        {SCENES.map((s) => (
          <li key={s.file} style={{ gridArea: s.spot } as CSSProperties}>
            <Image src={brandFile(`pictures/lumenia-picture-${s.file}.jpg`).href} alt={s.alt} fill sizes="(max-width: 760px) 92vw, 640px" />
            <span className="br-scene-name">{s.name}</span>
            <Get path={`pictures/lumenia-picture-${s.file}.jpg`} of={`the picture ${s.name}`} />
          </li>
        ))}
      </ul>

      <ul className="br-notes">
        {MADE.map(([title, text]) => (
          <li key={title}>
            <h3 className="br-h3">{title}</h3>
            <p className="br-p">{text}</p>
          </li>
        ))}
      </ul>

      <Part title="Grounds to write on" note="Our colours with soft light in two corners. For a slide, a post or a story." />
      <ul className="br-backs">
        {GROUNDS.map(([file, name]) => (
          <li key={file}>
            <span className="br-back">
              {/* As it is: a smaller copy of a soft light breaks into blocks, and the file is 30 KB. */}
              <Image src={brandFile(`backgrounds/lumenia-background-${file}-wide.jpg`).href} alt="" fill unoptimized />
              <b data-on={file}>{name}</b>
            </span>
            <div className="br-chips">
              {(["wide", "square", "tall"] as const).map((shape) => {
                const f = brandFile(`backgrounds/lumenia-background-${file}-${shape}.jpg`);
                return <Chip key={shape} path={`backgrounds/lumenia-background-${file}-${shape}.jpg`} label={`${f.width} by ${f.height}`} of={`the ${name.toLowerCase()} ground`} />;
              })}
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}
