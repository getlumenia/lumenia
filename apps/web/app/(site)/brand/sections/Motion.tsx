/** The three movements, playing, and the curves and times behind them. */
import { brandFile } from "../files";
import { CopyButton } from "../parts/CopyButton";
import { Demo } from "../parts/Demo";
import { Get } from "../parts/Download";
import { Loop } from "../parts/Loop";
import { Part, Section } from "../parts/Section";

const FILM = "/brand-kit-assets/opening-frames";
const LOOPS = [
  { file: "light-arrives", name: "The light arrives", alt: "A periwinkle light rolls over warm cloth and leaves a glow behind it", still: "f_101" },
  { file: "tap", name: "The tap", alt: "A finger taps a phone on a blanket, and rings of light spread from it", still: "f_221" },
  { file: "celebration", name: "Arrived", alt: "Two clay hands hold a glowing phone while paper confetti falls", still: "f_381" },
];

/** The curves the site runs on, as drawn by their own control points. */
const CURVES: Array<{ name: string; css: string; use: string; path: string }> = [
  { name: "Settle", css: "cubic-bezier(.2, .7, .2, 1)", use: "Something arrives, 0.6 s", path: "M8 92C24.8 33.2 24.8 8 92 8" },
  { name: "Land", css: "cubic-bezier(.3, 1.4, .5, 1)", use: "The check after the money, 0.5 s", path: "M8 92C33.2 -25.6 50 8 92 8" },
  { name: "Plain", css: "ease", use: "A colour under the pointer, 0.18 s", path: "M8 92C29 83.6 29 8 92 8" },
];

export function Motion() {
  return (
    <Section
      id="motion"
      title="Things move once, for a reason."
      lead="A step is taken away, money arrives, a finger lands. Each is one short movement that settles and stops. Only the messenger keeps breathing. When a device asks for less motion, the finished picture is simply there."
    >
      <ul className="br-demos">
        <Demo title="Take away" note="The line is drawn, the word steps back, the link stays. 0.6 seconds each.">
          <p className="br-m-away">
            <span className="br-m-old">A wallet</span>
            <span className="br-m-new">Just a link.</span>
          </p>
        </Demo>
        <Demo title="Arrive" note="It rises 20 px and settles in 0.6 seconds. The check is drawn after it, never before.">
          <p className="br-m-arrive">
            <span className="br-m-sum">$25.00</span>
            <svg className="br-m-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M20 6 9 17l-5-5" pathLength="1" />
            </svg>
          </p>
        </Demo>
        <Demo title="Tap" note="The button gives a little and one soft ring opens under the finger. Then it is still.">
          <p className="br-m-tap">
            <span className="br-m-btn">Take $25.00</span>
            <span className="br-m-ring" />
          </p>
        </Demo>
      </ul>

      <Part title="Three moments from our film" note="Each repeats without a jump. MP4, 1280 by 720, no sound. Press one to download it." />
      <ul className="br-loops">
        {LOOPS.map((l) => (
          <li key={l.file}>
            <span>
              <Loop src={brandFile(`loops/lumenia-loop-${l.file}.mp4`).href} poster={`${FILM}/${l.still}.webp`} label={l.alt} />
              <Get path={`loops/lumenia-loop-${l.file}.mp4`} of={l.name} />
            </span>
            {l.name}
          </li>
        ))}
      </ul>

      <Part title="Three curves" note="Press one to copy it." />
      <ul className="br-curves">
        {CURVES.map((c) => (
          <li key={c.name}>
            <CopyButton value={c.css} className="br-curve" name={`Copy the curve ${c.name}, ${c.css}`}>
              <svg viewBox="0 0 100 100" fill="none" aria-hidden="true">
                <path className="br-curve-box" d="M8 8V92H92" />
                <path className="br-curve-line" d={c.path} />
              </svg>
              <b>{c.name}</b>
              <i>{c.use}</i>
              <code>{c.css}</code>
            </CopyButton>
          </li>
        ))}
      </ul>
    </Section>
  );
}
