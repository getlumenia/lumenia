/**
 * /brand: how Lumenia looks, sounds and moves, and every file to use for it.
 *
 * The only brand route. The chapters are in sections/, one file each, and what they share is in parts/.
 * Everything the page offers for download is in public/brand, made by scripts/brand-files.ts and listed in
 * files.json; the zip with all of it is packed before every build (scripts/brand-kit.mjs).
 *
 * Every value printed here is the one the product runs on: the colours are palette.ts (the same as
 * components/site/pw-tokens.css), the poses come from components/brand/Mascot.tsx, the status words and
 * the people from the app's own components, and the screens are photographs of the running app.
 */
import type { Metadata } from "next";
import { Footer } from "../../../components/site/sections/Footer";
import { KIT, weight } from "./files";
import { Rail } from "./parts/Rail";
import { Spoken } from "./parts/useCopy";
import { WordmarkArt } from "./parts/Wordmark";
import { Colour } from "./sections/Colour";
import { Files } from "./sections/Files";
import { Icons } from "./sections/Icons";
import { InShort } from "./sections/InShort";
import { Logo } from "./sections/Logo";
import { Messenger } from "./sections/Messenger";
import { Motion } from "./sections/Motion";
import { Opening } from "./sections/Opening";
import { Pictures } from "./sections/Pictures";
import { Product } from "./sections/Product";
import { Social } from "./sections/Social";
import { Story } from "./sections/Story";
import { Type } from "./sections/Type";
import { Voice } from "./sections/Voice";
import "../../../components/site/page.css";
import "./brand.css";

const PAGE_TITLE = "Brand";
const TITLE = `${PAGE_TITLE} | Lumenia`; // OG/Twitter keep the full branded form
const DESCRIPTION =
  "The Lumenia logo, messenger, colours, type, icons, pictures, screens and words, with every file to download and how to use it.";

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

const CHAPTERS = [
  ["short", "In short"],
  ["story", "Story"],
  ["logo", "Logo"],
  ["messenger", "Messenger"],
  ["colour", "Colour"],
  ["type", "Type"],
  ["icons", "Icons"],
  ["pictures", "Pictures"],
  ["product", "Product"],
  ["motion", "Motion"],
  ["voice", "Voice"],
  ["social", "Posts"],
  ["files", "Files"],
] as const;

export default function Brand() {
  return (
    <div className="pg br">
      <WordmarkArt />
      <Spoken />
      <main>
        <Opening />
        <div className="br-wide br-body">
          <Rail chapters={CHAPTERS} kit={{ href: KIT.href, weight: weight(KIT.bytes) }} />
          <div className="br-main">
            <InShort />
            <Story />
            <Logo />
            <Messenger />
            <Colour />
            <Type />
            <Icons />
            <Pictures />
            <Product />
            <Motion />
            <Voice />
            <Social />
            <Files />
          </div>
        </div>
      </main>
      <Footer />
    </div>
  );
}
