/** The top of the page: what this is, the one file with everything in it, and the whole brand at a glance. */
import Image from "next/image";
import { ArrowDownToLine } from "lucide-react";
import { Mascot } from "../../../../components/brand/Mascot";
import { DAY } from "../palette";
import { KIT, brandFile, weight } from "../files";
import { Wordmark } from "../parts/Wordmark";

const ICONS = ["send", "ask", "link", "face-id", "arrived"];
const STRIPES = ["accent", "accent-soft", "ink", "paper", "muted"].map((t) => DAY.find((i) => i.token === t)!);

export function Opening() {
  return (
    <header className="br-open">
      <div className="br-wide">
        <div className="br-open-words">
          <h1 className="br-h1">The Lumenia brand</h1>
          <div>
            <p className="br-lead">
              The logo, the messenger, colours, type, icons, pictures and words, each with the files to use.
              For anyone who writes about Lumenia or makes something with it.
            </p>
            <div className="br-actions">
              <a className="br-btn" href={KIT.href} download>
                <ArrowDownToLine size={18} strokeWidth={2.2} aria-hidden="true" />
                Download everything
                <small>ZIP, {weight(KIT.bytes)}</small>
              </a>
              <a className="br-btn br-btn-quiet" href="#files">
                See the list
              </a>
            </div>
          </div>
        </div>

        <ul className="br-wall">
          <li className="br-tile-m">
            <a href="#messenger">
              <Mascot pose="messenger" size="hero" enter="none" priority />
              <span>The messenger</span>
            </a>
          </li>
          <li className="br-tile-w">
            <a href="#logo">
              <Wordmark className="br-wm" />
              <span>The wordmark</span>
            </a>
          </li>
          <li className="br-tile-s">
            <a href="#product">
              <Image src={brandFile("screens/lumenia-app-money-for-you-light.png").href} alt="" width={390} height={844} sizes="(max-width: 760px) 50vw, 320px" />
              <span>The product</span>
            </a>
          </li>
          <li className="br-tile-t">
            <a href="#type">
              <b aria-hidden="true">
                A<i>a</i>
              </b>
              <span>Type</span>
            </a>
          </li>
          <li className="br-tile-a">
            <a href="#logo">
              <Image src={brandFile("logo/lumenia-app-icon-rounded-1024.png").href} alt="" width={220} height={220} sizes="200px" />
              <span>App icon</span>
            </a>
          </li>
          <li className="br-tile-p">
            <a href="#pictures">
              <Image src={brandFile("pictures/lumenia-picture-passing-it-on.jpg").href} alt="" fill sizes="(max-width: 760px) 92vw, 460px" />
              <span>Pictures</span>
            </a>
          </li>
          <li className="br-tile-c">
            <a href="#colour">
              {STRIPES.map((c) => (
                <i key={c.token} style={{ background: c.hex }} aria-hidden="true" />
              ))}
              <span>Colour</span>
            </a>
          </li>
          <li className="br-tile-i">
            <a href="#icons">
              {ICONS.map((n) => (
                <Image key={n} src={brandFile(`icons/lumenia-icon-${n}.png`).href} alt="" width={96} height={96} sizes="96px" />
              ))}
              <span>Icons</span>
            </a>
          </li>
        </ul>
      </div>
    </header>
  );
}
