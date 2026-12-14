/**
 * /brand: the brand book, and the only brand route.
 *
 * It is the old "Brand Guidelines 2026" book finished and opened to everybody: the cover, the story,
 * the wordmark, the messenger in all six poses, the colours, the type, the pictures, the icons, the
 * movements, the voice, and what to take away. The working folder it grew out of (/brand-kit, twelve
 * internal studies that never answered in production) is gone; next.config.ts sends its addresses
 * here.
 *
 * Three grounds run through it. Paper follows the visitor's theme, like the rest of the site. Night
 * and periwinkle are shown as they are in both themes, because on this page they are the subject.
 *
 * Every value printed here is the one the product runs on: the colours are pw-tokens.css, the type
 * steps are brand.md section 5, the poses come from components/brand/Mascot.tsx.
 */
import type { Metadata } from "next";
import type { CSSProperties } from "react";
import Image from "next/image";
import { Bell, Check, Copy, Lock, QrCode, ScanFace, Send, Settings, Split, Users } from "lucide-react";
import { Mascot, mascotRatio, type MascotPose } from "../../../components/brand/Mascot";
import { IntentLink as Link } from "../../../components/site/IntentLink";
import { Reveal } from "../../../components/site/Reveal";
import { Footer } from "../../../components/site/sections/Footer";
import { CopyButton } from "./CopyButton";
import { Demo } from "./Demo";
import { ClearSpace, Wordmark, WordmarkArt } from "./Wordmark";
import "../../../components/site/page.css";
import "./brand.css";

const PAGE_TITLE = "Brand";
const TITLE = `${PAGE_TITLE} | Lumenia`; // OG/Twitter keep the full branded form
const DESCRIPTION =
  "The Lumenia brand book: the story, the wordmark, the messenger, colours, type, pictures, icons, motion and voice, with the files to use.";

export const metadata: Metadata = {
  title: PAGE_TITLE, // the (site) layout template appends " | Lumenia"
  description: DESCRIPTION,
  alternates: { canonical: "/brand" },
  openGraph: {
    type: "website",
    url: "/brand",
    siteName: "Lumenia",
    title: TITLE,
    description: DESCRIPTION,
    locale: "en_US",
    images: [{ url: "/og.png", width: 1200, height: 630, alt: "Lumenia. Money home, in a link." }],
  },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, images: ["/og.png"] },
};

const ART = "/brand-kit-assets";
const BRAND_FILES = "https://github.com/getlumenia/brand";
const MAIL = "hello@getlumenia.com";

/** The book's pages after the cover, in order. The number on each is its place in this list. */
const PAGES = [
  ["story", "Story"],
  ["wordmark", "Wordmark"],
  ["messenger", "The messenger"],
  ["colour", "Colour"],
  ["type", "Type"],
  ["pictures", "Pictures"],
  ["icons", "Icons"],
  ["motion", "Motion"],
  ["voice", "Voice"],
  ["use", "Using it"],
] as const;
type PageId = (typeof PAGES)[number][0];
const numberOf = (id: PageId) => String(PAGES.findIndex(([p]) => p === id) + 2).padStart(2, "0");

const TAKEN_AWAY = ["A wallet", "Twelve secret words", "An app to install", "A fee to receive"];

const CAST: Array<{ pose: MascotPose; name: string; when: string }> = [
  { pose: "messenger", name: "Messenger", when: "Hands over the link. The first hello." },
  { pose: "wave", name: "Wave", when: "Welcome, or see you soon." },
  { pose: "phone", name: "Tap", when: "The link has just been opened." },
  { pose: "celebrate", name: "Celebrate", when: "The money has arrived." },
  { pose: "thumbsup", name: "Thumbs up", when: "Done. Nothing left to do." },
  { pose: "heart", name: "Heart", when: "Thank you." },
];

interface Ink {
  name: string;
  hex: string;
  role: string;
  /** Text on top of it. */
  on: string;
  /** How much of the wall it takes: the three that carry a page, or one that supports them. */
  size: "lead" | "main" | "small";
}

const INK = "#1E1B22";
const PALE = "#F6F4FD";
const LIGHT: Ink[] = [
  { name: "Paper", hex: "#F5F3EF", role: "The ground of every page", on: INK, size: "lead" },
  { name: "Ink", hex: "#1E1B22", role: "Words", on: PALE, size: "main" },
  { name: "Periwinkle", hex: "#6E5FCE", role: "What you can do, and what has arrived", on: PALE, size: "main" },
  { name: "Surface", hex: "#FBFAF8", role: "Cards", on: INK, size: "small" },
  { name: "Muted", hex: "#67626E", role: "Second voice", on: PALE, size: "small" },
  { name: "Line", hex: "#E5DFE8", role: "Edges", on: INK, size: "small" },
  { name: "Soft", hex: "#E8E3F7", role: "Tints", on: INK, size: "small" },
  { name: "Deep", hex: "#5F50C2", role: "Under the pointer", on: PALE, size: "small" },
];
const DARK: Ink[] = [
  { name: "Night", hex: "#15121C", role: "The ground after dark", on: "#EDEAF3", size: "lead" },
  { name: "Pale ink", hex: "#EDEAF3", role: "Words", on: "#1A1622", size: "main" },
  { name: "Lavender", hex: "#B7ACE8", role: "Periwinkle, lifted for the dark", on: "#1A1622", size: "main" },
  { name: "Surface", hex: "#1D1926", role: "Cards", on: "#EDEAF3", size: "small" },
  { name: "Muted", hex: "#A59DB2", role: "Second voice", on: "#1A1622", size: "small" },
  { name: "Line", hex: "#2C2536", role: "Edges", on: "#EDEAF3", size: "small" },
  { name: "Soft", hex: "#2A2338", role: "Tints", on: "#EDEAF3", size: "small" },
  { name: "Bright", hex: "#C7BEF0", role: "Under the pointer", on: "#1A1622", size: "small" },
];

const SCALE: Array<{ step: string; spec: string; text: string }> = [
  { step: "Display", spec: "Sentient, 40 to 88 px", text: "Money home, in a link." },
  { step: "Heading 1", spec: "Sentient, 34 to 60 px", text: "Nothing to set up." },
  { step: "Heading 2", spec: "Sentient, 26 to 40 px", text: "No seed phrase. Nothing to memorize." },
  { step: "Heading 3", spec: "Sentient, 22 px", text: "See the public record" },
  { step: "Lead", spec: "Switzer, 19 px", text: "Paste a link into a chat. They tap it, and the money is theirs." },
  { step: "Body", spec: "Switzer, 16 px", text: "Practice money lets you walk through all of it before anything is real." },
  { step: "Caption", spec: "Switzer, 12.5 px, medium", text: "Held in dollars" },
];

const PICTURES: Array<{ src: string; name: string; alt: string; spot: string }> = [
  { src: "il-hands.webp", name: "Passing it on", alt: "Two woollen hands passing a glowing periwinkle light across a wooden table", spot: "a" },
  { src: "il-phone.webp", name: "The tap", alt: "A clay hand tapping a phone, and a periwinkle light opening under the finger", spot: "b" },
  { src: "il-home.webp", name: "Home", alt: "An armchair by a window at dusk, a phone glowing on the side table", spot: "c" },
  { src: "il-onboard.webp", name: "An open door", alt: "A round wooden door standing open onto a lit living room", spot: "d" },
  { src: "il-request.webp", name: "Asking", alt: "An open clay hand holding a soft periwinkle light", spot: "e" },
];

const GROUNDS = [
  { name: "Paper", kind: "paper" },
  { name: "Glow", kind: "glow" },
  { name: "Drift", kind: "drift" },
  { name: "Night", kind: "night" },
] as const;

/** In the order they sit on icons-16.webp, eight to a row. */
const TILES = ["Send", "Receive", "Ask", "The link", "Arrived", "Face ID", "Your key", "Seven days", "Home", "You", "Activity", "Alerts", "Messages", "People", "Split", "Settings"];

const LINE_ICONS = [Send, QrCode, Split, Users, Bell, Lock, ScanFace, Copy, Settings, Check];

/** Where a round, a tall and a wide object sit on the tile's 12 by 12 grid. */
const KEYLINES = [
  <circle key="round" className="bb-kl-shape" cx="54" cy="54" r="40" />,
  <rect key="tall" className="bb-kl-shape" x="27" y="13" width="54" height="82" rx="10" />,
  <rect key="wide" className="bb-kl-shape" x="13" y="27" width="82" height="54" rx="10" />,
];

const WORDS: Array<[string, string]> = [
  ["You pay nothing to receive.", "Gasless"],
  ["Tap the link.", "Connect your wallet"],
  ["Held in dollars.", "Stablecoin balance"],
  ["See the public record.", "View transaction hash"],
  ["You can take it back.", "Reclaim the escrow"],
  ["Practice money.", "Testnet tokens"],
  ["About 30 seconds is the target.", "Instant"],
];

const SHORT =
  "Lumenia lets you send money with a link. The person receiving it taps the link and the money is theirs: no app, no wallet, and nothing to pay.";
const LONG =
  "Lumenia lets you send money with a link. You paste it into any chat. The person receiving it opens it in their browser, taps, and the money is theirs: no app, no wallet, no seed phrase, and nothing to pay to receive. Until then the money waits on a public ledger, never in Lumenia's hands, and anyone can check the record. Lumenia runs on practice money today. Real money is invite-only for now.";

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(" ");

function Head({ n }: { n: string }) {
  return (
    <div className="bb-head">
      <Wordmark className="bb-head-mark" />
      <span className="bb-head-mid">Brand Guidelines 2026</span>
      <span className="bb-head-no">P. {n}</span>
    </div>
  );
}

function Plate({ id, ground, children }: { id: PageId; ground: "paper" | "soft" | "surface" | "night" | "peri"; children: React.ReactNode }) {
  return (
    <section id={id} className={`bb-plate bb-${ground}`} aria-labelledby={`${id}-title`}>
      <div className="bb-in">
        <Head n={numberOf(id)} />
        {children}
      </div>
    </section>
  );
}

function Title({ id, children, lead }: { id: PageId; children: React.ReactNode; lead?: React.ReactNode }) {
  return (
    <div className="bb-title">
      <Reveal as="h2" id={`${id}-title`} className="bb-h2" amount={0.4}>
        {children}
      </Reveal>
      {lead && (
        <Reveal as="p" className="bb-lead" amount={0.4} delay={0.08}>
          {lead}
        </Reveal>
      )}
    </div>
  );
}

function Wall({ label, inks }: { label: string; inks: Ink[] }) {
  return (
    <div className="bb-wall" role="group" aria-label={label}>
      {inks.map((c) => (
        <CopyButton
          key={c.name}
          value={c.hex}
          name={`Copy ${c.name}, ${c.hex}`}
          className={`bb-ink bb-ink-${c.size}`}
          style={{ background: c.hex, color: c.on } as CSSProperties}
        >
          <span className="bb-ink-name">{c.name}</span>
          <span className="bb-ink-role">{c.role}</span>
          <span className="bb-ink-code">
            <span>{c.hex}</span>
            <span>{rgb(c.hex)}</span>
          </span>
        </CopyButton>
      ))}
    </div>
  );
}

export default function Brand() {
  return (
    <div className="pg bb">
      <WordmarkArt />

      {/* ------------------------------------------------------------------ 01, the cover */}
      <header className="bb-plate bb-night bb-cover">
        <div className="bb-in">
          <Head n="01" />
          <div className="bb-cover-row">
            <div className="bb-cover-words">
              <span className="bb-cover-no" aria-hidden="true">
                01
              </span>
              <h1 className="bb-cover-h">
                Brand
                <br />
                Guidelines
              </h1>
            </div>
            <div className="bb-cover-art">
              <Mascot pose="messenger" size="hero" priority alt="The Lumenia messenger, holding out a periwinkle envelope" />
            </div>
          </div>
          <p className="bb-cover-lead">
            How Lumenia looks, sounds and moves. For anyone who writes about us or makes something with us.
          </p>
          <nav className="bb-index" aria-label="In this book">
            <ol>
              {PAGES.map(([id, name]) => (
                <li key={id}>
                  <a href={`#${id}`}>
                    <span aria-hidden="true">{numberOf(id)}</span>
                    {name}
                  </a>
                </li>
              ))}
            </ol>
          </nav>
        </div>
      </header>

      {/* ------------------------------------------------------------------ 02, the story */}
      <Plate id="story" ground="paper">
        <Title id="story">Nothing to set up.</Title>
        <div className="bb-story">
          <Reveal as="div" className="bb-away" amount={0.35} y={0}>
            <p className="bb-vh">What we take away:</p>
            <ul>
              {TAKEN_AWAY.map((step, i) => (
                <li key={step} style={{ "--i": i } as CSSProperties}>
                  <s>{step}</s>
                </li>
              ))}
            </ul>
            <p className="bb-keep">
              Just a link.
              <span className="bb-tick" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M20 6 9 17l-5-5" pathLength="1" />
                </svg>
              </span>
            </p>
          </Reveal>
          <div className="bb-prose">
            <p>
              Receiving money from far away usually starts with homework. An app to install, an account
              to open, twelve words to write down and never lose. Plenty of people stop there.
            </p>
            <p>
              Lumenia starts with the person receiving. They get a link in a chat they already use.
              They tap it, and the money is theirs.
            </p>
            <p>
              So we are known by what we take away. Every step that puts people off is crossed out,
              until one is left.
            </p>
          </div>
        </div>
        <Reveal as="figure" className="bb-promise" amount={0.35}>
          <blockquote>Your money is never ours. That&apos;s the point.</blockquote>
          <figcaption>
            A link&apos;s money waits on a public ledger, never in our hands, and anyone can check it
            there. We build in the open and say plainly what works today and what does not yet.
          </figcaption>
        </Reveal>
      </Plate>

      {/* ------------------------------------------------------------------ 03, the wordmark */}
      <Plate id="wordmark" ground="surface">
        <Title
          id="wordmark"
          lead="It is Lumenia. Not Luminia, not Lumeria. The wordmark is drawn, not typed: the L runs on under the u, and the dot of the i is a small light. It is our logo, so please use the file as it is."
        >
          One word, capital L.
        </Title>
        <div className="bb-marks">
          <figure className="bb-mark bb-mark-paper">
            <ClearSpace className="bb-clear" label="The Lumenia wordmark in periwinkle on paper, with an empty space as tall as its L on every side" />
            <figcaption>Keep a space as tall as the L free on every side.</figcaption>
          </figure>
          <figure className="bb-mark bb-mark-night">
            <Wordmark className="bb-wm" label="The wordmark in lavender on night" />
          </figure>
          <figure className="bb-mark bb-mark-peri">
            <Wordmark className="bb-wm" label="The wordmark in pale ink on periwinkle" />
          </figure>
        </div>
        <ul className="bb-small-marks">
          <li>
            <Wordmark className="bb-wm-min" />
            <p className="bb-p">
              <strong>How small.</strong> 72 px wide on a screen is the smallest we go. Below that, use
              the small mark.
            </p>
          </li>
          <li>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`${ART}/mark-link-128.webp`} alt="Two periwinkle ends joined by one arc" width={64} height={64} loading="lazy" decoding="async" />
            <p className="bb-p">
              <strong>The small mark.</strong> Two ends and the arc between them: one who sends, one who
              receives. It stands in where a name does not fit, such as a chat bubble.
            </p>
          </li>
          <li>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="bb-appicon" src="/icon-192.png" alt="The messenger on a periwinkle square" width={64} height={64} loading="lazy" decoding="async" />
            <p className="bb-p">
              <strong>The app icon.</strong> On a home screen the messenger does the job.
            </p>
          </li>
        </ul>
        <h3 className="bb-h3 bb-gap">Please don&apos;t</h3>
        <ul className="bb-donts">
          <li>
            <span className="bb-dont bb-dont-colour"><Wordmark className="bb-wm" /></span>
            <span>give it another colour</span>
          </li>
          <li>
            <span className="bb-dont bb-dont-bend"><Wordmark className="bb-wm" /></span>
            <span>stretch or tilt it</span>
          </li>
          <li>
            <span className="bb-dont bb-dont-type" aria-hidden="true">Lumenia</span>
            <span>type it out in a font</span>
          </li>
          <li>
            <span className="bb-dont bb-dont-busy">
              <Image src={`${ART}/il-onboard.webp`} alt="" fill sizes="(max-width: 700px) 46vw, 280px" />
              <Wordmark className="bb-wm" />
            </span>
            <span>lay it over a busy picture</span>
          </li>
        </ul>
      </Plate>

      {/* ------------------------------------------------------------------ 04, the messenger */}
      <Plate id="messenger" ground="soft">
        <Title id="messenger" lead="A small ceramic character who hands you the money. The envelope is the link.">
          The messenger.
        </Title>
        <ul className="bb-cast">
          {CAST.map((c) => (
            <li key={c.pose} style={{ "--w": mascotRatio(c.pose).toFixed(3) } as CSSProperties}>
              <Mascot pose={c.pose} enter="none" lazy alt={`The messenger, ${c.name.toLowerCase()}`} />
              <h3 className="bb-h3">{c.name}</h3>
              <p className="bb-p">{c.when}</p>
            </li>
          ))}
        </ul>
        <ul className="bb-rules">
          <li>
            <h3 className="bb-h3">At a moment that matters</h3>
            <p className="bb-p">A hello, a tap, an arrival, a thank you. If nothing has happened to a person, the messenger stays home.</p>
          </li>
          <li>
            <h3 className="bb-h3">One at a time</h3>
            <p className="bb-p">This page is the only place they line up. Never a pattern, never a background.</p>
          </li>
          <li>
            <h3 className="bb-h3">Left as it is</h3>
            <p className="bb-p">Warm ceramic, periwinkle envelope. No clothes, no coins, no other colours.</p>
          </li>
        </ul>
      </Plate>

      {/* ------------------------------------------------------------------ 05, colour */}
      <Plate id="colour" ground="paper">
        <Title
          id="colour"
          lead="Everything rests on warm paper and dark ink. Periwinkle is kept for two moments: something you can do, and something that has arrived. If it is everywhere, it says nothing."
        >
          Warm paper, one periwinkle.
        </Title>
        <h3 className="bb-h3">By day</h3>
        <Wall label="Colours by day" inks={LIGHT} />
        <h3 className="bb-h3 bb-gap">After dark</h3>
        <Wall label="Colours after dark" inks={DARK} />
        <div className="bb-signals">
          <ul>
            <li>
              <span className="bb-dot" style={{ background: "#D98A2B" }} aria-hidden="true" />
              Amber <b>#D98A2B</b> for a warning
            </li>
            <li>
              <span className="bb-dot" style={{ background: "#C4362B" }} aria-hidden="true" />
              Red <b>#C4362B</b> for a problem
            </li>
          </ul>
          <p className="bb-p">
            Those two are signals, never decoration. There is no green: good news is periwinkle with a
            check.
          </p>
        </div>
      </Plate>

      {/* ------------------------------------------------------------------ 06, type */}
      <Plate id="type" ground="night">
        <Title id="type" lead="Sentient is for what we want you to feel. Switzer is for what you need to know.">
          Two typefaces.
        </Title>
        <div className="bb-faces">
          <article className="bb-face bb-face-sentient">
            <p className="bb-aa" aria-hidden="true">
              Aa
            </p>
            <h3 className="bb-face-h">Sentient</h3>
            <p className="bb-p">Headlines, amounts, the odd short sentence. Medium and semibold, set tight.</p>
            <p className="bb-glyphs">
              ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789 $&amp;?!
            </p>
            <a className="bb-link" href="https://www.fontshare.com/fonts/sentient" target="_blank" rel="noreferrer">
              Sentient on Fontshare, free
            </a>
          </article>
          <article className="bb-face bb-face-switzer">
            <p className="bb-aa" aria-hidden="true">
              Aa
            </p>
            <h3 className="bb-face-h">Switzer</h3>
            <p className="bb-p">Everything you read or press. Regular, medium and semibold.</p>
            <p className="bb-glyphs">
              ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789 $&amp;?!
            </p>
            <a className="bb-link" href="https://www.fontshare.com/fonts/switzer" target="_blank" rel="noreferrer">
              Switzer on Fontshare, free
            </a>
          </article>
        </div>
        <dl className="bb-scale">
          {SCALE.map((s, i) => (
            <div key={s.step} className={`bb-step bb-step-${i + 1}`}>
              <dt>
                {s.step} <span>{s.spec}</span>
              </dt>
              <dd>{s.text}</dd>
            </div>
          ))}
        </dl>
      </Plate>

      {/* ------------------------------------------------------------------ 07, pictures */}
      <Plate id="pictures" ground="paper">
        <Title
          id="pictures"
          lead="Clay, wool, wood and paper, in window light or lamp light. Each picture has one periwinkle light in it, and it sits where the money is."
        >
          Warm things you could hold.
        </Title>
        <div className="bb-pics">
          {PICTURES.map((p) => (
            <figure key={p.src} className={`bb-pic bb-pic-${p.spot}`}>
              <Image src={`${ART}/${p.src}`} alt={p.alt} fill sizes="(max-width: 700px) 92vw, (max-width: 1500px) 56vw, 860px" />
              <figcaption>{p.name}</figcaption>
            </figure>
          ))}
        </div>
        <h3 className="bb-h3 bb-gap">Behind the words</h3>
        <ul className="bb-grounds">
          {GROUNDS.map((g) => (
            <li key={g.name} className={`bb-ground bb-ground-${g.kind}`}>
              <span>{g.name}</span>
            </li>
          ))}
        </ul>
        <p className="bb-p bb-after">
          What we leave out: coins, chains, neon, glass, chrome, and portraits of people who don&apos;t exist.
        </p>
      </Plate>

      {/* ------------------------------------------------------------------ 08, icons */}
      <Plate id="icons" ground="surface">
        <Title
          id="icons"
          lead="Soft clay tiles with a single object on them. They name a place in the product: send, ask, people. They never decorate a sentence."
        >
          Small, soft, one thing each.
        </Title>
        <ul className="bb-tiles">
          {TILES.map((name, i) => (
            <li key={name}>
              <span className="bb-tile" style={{ "--c": i % 8, "--r": Math.floor(i / 8) } as CSSProperties} aria-hidden="true" />
              {name}
            </li>
          ))}
        </ul>
        <div className="bb-icon-notes">
          <div>
            <svg className="bb-keylines" viewBox="0 0 362 108" aria-hidden="true" fill="none">
              {KEYLINES.map((object, k) => (
                <g key={k} transform={`translate(${1 + k * 126} 0)`}>
                  <path className="bb-kl-grid" d={Array.from({ length: 13 }, (_, i) => `M${i * 9} 0V108M0 ${i * 9}H108`).join("")} />
                  <rect className="bb-kl-tile" x="1" y="1" width="106" height="106" rx="31" />
                  {object}
                </g>
              ))}
            </svg>
            <h3 className="bb-h3">The tile</h3>
            <p className="bb-p">
              Round, tall or wide, the object fills about three quarters of the tile and sits where the
              eye says the middle is.
            </p>
          </div>
          <div>
            <div className="bb-lines" aria-hidden="true">
              {LINE_ICONS.map((Icon, i) => (
                <Icon key={i} size={28} strokeWidth={2} />
              ))}
            </div>
            <h3 className="bb-h3">The line</h3>
            <p className="bb-p">
              Buttons and menus use thin line icons with round ends, two pixels on a grid of 24, in the
              colour of the words beside them.
            </p>
          </div>
        </div>
      </Plate>

      {/* ------------------------------------------------------------------ 09, motion */}
      <Plate id="motion" ground="peri">
        <Title
          id="motion"
          lead="A step is taken away, money arrives, a finger lands. Each is one short movement that settles and stops. When a device asks for less motion, the finished picture is simply there."
        >
          Things move once, for a reason.
        </Title>
        <ul className="bb-demos">
          <Demo title="Take away" note="The line is drawn, the word steps back, the link stays. 0.6 seconds each.">
            <p className="bb-m-away">
              <span className="bb-m-old">A wallet</span>
              <span className="bb-m-new">Just a link.</span>
            </p>
          </Demo>
          <Demo title="Arrive" note="It rises 20 px and settles in 0.6 seconds. The check is drawn after it, never before.">
            <p className="bb-m-arrive">
              <span className="bb-m-sum">$25.00</span>
              <svg className="bb-m-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 6 9 17l-5-5" pathLength="1" />
              </svg>
            </p>
          </Demo>
          <Demo title="Tap" note="The button gives a little and one soft ring opens under the finger. Then it is still.">
            <p className="bb-m-tap">
              <span className="bb-m-btn">Take $25.00</span>
              <span className="bb-m-ring" />
            </p>
          </Demo>
        </ul>
      </Plate>

      {/* ------------------------------------------------------------------ 10, voice */}
      <Plate id="voice" ground="paper">
        <Title id="voice" lead="Name the worry, then take it away. Short sentences. No exclamation marks, no hype.">
          Say it plainly, to one person.
        </Title>
        <table className="bb-words">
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
        <p className="bb-p bb-after">
          We never promise what we can&apos;t show. If something is not ready, we say that it is not
          ready.
        </p>
      </Plate>

      {/* ------------------------------------------------------------------ 11, using it */}
      <Plate id="use" ground="night">
        <Title id="use">Take what you need.</Title>
        <div className="bb-use">
          <div className="bb-desc">
            <h3 className="bb-h3">In a sentence</h3>
            <p>{SHORT}</p>
            <CopyButton value={SHORT} className="bb-copy" idle="Copy the sentence" />
          </div>
          <div className="bb-desc">
            <h3 className="bb-h3">In a paragraph</h3>
            <p>{LONG}</p>
            <CopyButton value={LONG} className="bb-copy" idle="Copy the paragraph" />
          </div>
          <div className="bb-files">
            <h3 className="bb-h3">The files</h3>
            <ul>
              {(
                [
                  ["Wordmark for light grounds", "wordmark-on-light.svg"],
                  ["Wordmark for dark grounds", "wordmark-on-dark.svg"],
                  ["Wordmark for periwinkle", "wordmark-on-periwinkle.svg"],
                ] as const
              ).map(([name, file]) => (
                <li key={file}>
                  <a className="bb-link" href={`${ART}/${file}`} download={`lumenia-${file}`}>
                    {name}
                  </a>
                  <span>SVG</span>
                </li>
              ))}
              <li>
                <a className="bb-link" href={BRAND_FILES} target="_blank" rel="noreferrer">
                  The messenger, pictures and icons
                </a>
                <span>GitHub</span>
              </li>
            </ul>
          </div>
          <div className="bb-terms">
            <h3 className="bb-h3">The terms</h3>
            <p className="bb-p">
              You are welcome to use the name, the wordmark and these pictures to write about Lumenia or
              to link to it. Please leave them as they are, don&apos;t build them into a logo of your
              own, and don&apos;t suggest a partnership that doesn&apos;t exist. The full terms sit with
              the files.
            </p>
            <p className="bb-p">
              Anything else, or not sure? Write to{" "}
              <a className="bb-link" href={`mailto:${MAIL}`}>
                {MAIL}
              </a>
              . To see the product itself, <Link className="bb-link" href="/try">try it with practice money</Link>.
            </p>
          </div>
        </div>
      </Plate>

      <Footer />
    </div>
  );
}
