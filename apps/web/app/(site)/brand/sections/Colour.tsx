/** The two palettes, how much of each colour a page takes, which pairs can be read, and the files. */
import { brandFile, weight } from "../files";
import { Chip } from "../parts/Download";
import { Palette, type Swatch } from "../parts/Palette";
import { Part, Section } from "../parts/Section";
import { DAY, NIGHT, NIGHT_SIGNALS, SIGNALS, contrast, hsl, rgb, type Ink } from "../palette";

const LIGHT = "#F6F4FD";
const DARK = "#1E1B22";
const swatch = (ink: Ink): Swatch => ({
  name: ink.name,
  role: ink.role,
  hex: ink.hex,
  on: contrast(ink.hex, LIGHT) > contrast(ink.hex, DARK) ? LIGHT : DARK,
  written: { hex: ink.hex, rgb: `rgb(${rgb(ink.hex)})`, hsl: `hsl(${hsl(ink.hex)})`, css: `var(--lumenia-${ink.token})` },
});
const by = (inks: Ink[], token: string) => inks.find((i) => i.token === token)!;

const SHARE: Array<{ label: string; parts: Array<[Ink, number]> }> = [
  { label: "By day", parts: [[by(DAY, "paper"), 62], [by(DAY, "surface"), 16], [by(DAY, "ink"), 14], [by(DAY, "accent"), 8]] },
  { label: "After dark", parts: [[by(NIGHT, "paper"), 62], [by(NIGHT, "surface"), 16], [by(NIGHT, "ink"), 14], [by(NIGHT, "accent"), 8]] },
];

const PAIRS: Array<[text: Ink, ground: Ink, use: string]> = [
  [by(DAY, "ink"), by(DAY, "paper"), "Everything you read"],
  [by(DAY, "muted"), by(DAY, "paper"), "The second voice"],
  [by(DAY, "accent"), by(DAY, "paper"), "Links, in semibold"],
  [by(DAY, "on-accent"), by(DAY, "accent"), "Words on a button"],
  [by(NIGHT, "ink"), by(NIGHT, "paper"), "Everything, after dark"],
  [by(NIGHT, "muted"), by(NIGHT, "paper"), "The second voice, after dark"],
  [by(NIGHT, "accent"), by(NIGHT, "paper"), "Links, after dark"],
  [by(NIGHT, "on-accent"), by(NIGHT, "accent"), "Words on a button, after dark"],
];
/** WCAG 2 asks 4.5 for small text, 3 for large or bold, 7 for the strictest level. */
const level = (c: number) => (c >= 7 ? "AAA" : c >= 4.5 ? "AA" : "AA, large or bold only");

export function Colour() {
  return (
    <Section
      id="colour"
      title="Warm paper, one periwinkle."
      lead="Everything rests on warm paper and dark ink. Periwinkle is kept for two moments: something you can do, and something that has arrived. If it is everywhere, it says nothing."
    >
      <Palette sets={[{ title: "By day", swatches: DAY.map(swatch) }, { title: "After dark", swatches: NIGHT.map(swatch) }]} />

      <div className="br-two">
        <div className="br-card">
          <h3 className="br-h3">How much of each</h3>
          <p className="br-p">Mostly ground. Words in ink. Periwinkle is the smallest part, so people notice it.</p>
          {SHARE.map((s) => (
            <div key={s.label} className="br-share" role="img" aria-label={`${s.label}: ${s.parts.map(([i, n]) => `${i.name} ${n} percent`).join(", ")}`}>
              {s.parts.map(([ink, n]) => (
                <span key={ink.name} style={{ flex: `0 0 ${n}%`, background: ink.hex, color: swatch(ink).on }}>
                  {n}%
                </span>
              ))}
            </div>
          ))}
        </div>
        <div className="br-card">
          <h3 className="br-h3">Signals</h3>
          <p className="br-p">Amber warns, red says that something is wrong; after dark the red is lifted so it can be read. They are never decoration. There is no green: good news is periwinkle with a check.</p>
          <ul className="br-signals">
            {[...SIGNALS, ...NIGHT_SIGNALS].map((s) => (
              <li key={s.name}>
                <span style={{ background: s.hex }} aria-hidden="true" />
                <b>{s.name}</b> {s.hex}
              </li>
            ))}
          </ul>
        </div>
      </div>

      <Part title="Pairs that can be read" note="Measured with the web's own rule for contrast (WCAG 2). Small text needs 4.5 to 1." />
      <ul className="br-pairs">
        {PAIRS.map(([text, ground, use]) => {
          const c = contrast(text.hex, ground.hex);
          return (
            <li key={use} style={{ background: ground.hex, color: text.hex }}>
              <b aria-hidden="true">Aa</b>
              <span>
                {text.name} on {ground.name.toLowerCase()}
                <small>{use}</small>
              </span>
              <span>
                {c} to 1<small>{level(c)}</small>
              </span>
            </li>
          );
        })}
      </ul>

      <div className="br-card br-row">
        <div>
          <h3 className="br-h3">The same colours, as files</h3>
          <p className="br-p">Variables for a website, design tokens for a design tool, and a swatch file for Illustrator, Photoshop and InDesign ({weight(brandFile("colours/lumenia-colours.ase").bytes)}).</p>
        </div>
        <div className="br-chips">
          <Chip path="colours/lumenia-colours.css" of="the colours" />
          <Chip path="colours/lumenia-colours.json" label="Tokens, JSON" of="the colours" />
          <Chip path="colours/lumenia-colours.ase" label="Adobe, ASE" of="the colours" />
        </div>
      </div>
    </Section>
  );
}
