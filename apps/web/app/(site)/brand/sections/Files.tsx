/** The list of everything on the page, the one file that holds it all, and the terms. */
import { ArrowDownToLine } from "lucide-react";
import { Mascot } from "../../../../components/brand/Mascot";
import { IntentLink as Link } from "../../../../components/site/IntentLink";
import { KIT, folder, weight } from "../files";
import { Section } from "../parts/Section";

const BRAND_REPOSITORY = "https://github.com/getlumenia/brand";
const MAIL = "hello@getlumenia.com";

const GROUPS: Array<[dir: string, name: string, what: string, anchor: string]> = [
  ["logo", "Logo", "The wordmark in five versions, the small mark, the app icon, the profile picture", "logo"],
  ["messenger", "The messenger", "Six poses on a transparent background", "messenger"],
  ["colours", "Colours", "CSS variables, design tokens, an Adobe swatch file", "colour"],
  ["icons", "Icons", "Sixteen clay tiles on a transparent background", "icons"],
  ["pictures", "Pictures", "Eight scenes", "pictures"],
  ["backgrounds", "Grounds", "Paper, periwinkle and night, in three shapes", "pictures"],
  ["screens", "The product", "The app and the extension, by day and after dark", "product"],
  ["loops", "Loops", "Three moments of our film that repeat", "motion"],
  ["social", "Posts", "Link cards, headers, posts, stories and slides", "social"],
];

export function Files() {
  return (
    <Section id="files" title="Take what you need.">
      <div className="br-kit">
        <div>
          <p className="br-kit-line">Every file on this page, in one folder.</p>
          <p className="br-p">
            {KIT.count} files with plain names, and a short note that says what is what.
          </p>
          <a className="br-btn" href={KIT.href} download>
            <ArrowDownToLine size={18} strokeWidth={2.2} aria-hidden="true" />
            Download everything
            <small>ZIP, {weight(KIT.bytes)}</small>
          </a>
        </div>
        <Mascot pose="thumbsup" enter="none" lazy />
      </div>

      <table className="br-files">
        <thead>
          <tr>
            <th scope="col">What</th>
            <th scope="col">In it</th>
            <th scope="col">Files</th>
            <th scope="col">Format</th>
            <th scope="col">Size</th>
          </tr>
        </thead>
        <tbody>
          {GROUPS.map(([dir, name, what, anchor]) => {
            const f = folder(dir);
            return (
              <tr key={dir}>
                <th scope="row">
                  <a className="br-link" href={`#${anchor}`}>
                    {name}
                  </a>
                </th>
                <td>{what}</td>
                <td>{f.count}</td>
                <td>{f.formats.join(", ")}</td>
                <td>{weight(f.bytes)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <div className="br-two br-terms">
        <div>
          <h3 className="br-h3">The terms</h3>
          <p className="br-p">
            You are welcome to use the name, the wordmark and these pictures to write about Lumenia or to link to it.
            Please leave them as they are, don&apos;t build them into a logo of your own, and don&apos;t suggest a
            partnership that doesn&apos;t exist. The full terms, the 3D models and the originals are{" "}
            <a className="br-link" href={BRAND_REPOSITORY} target="_blank" rel="noreferrer">
              on GitHub
            </a>
            .
          </p>
        </div>
        <div>
          <h3 className="br-h3">Not sure, or something missing?</h3>
          <p className="br-p">
            Write to{" "}
            <a className="br-link" href={`mailto:${MAIL}`}>
              {MAIL}
            </a>
            . To see the product itself,{" "}
            <Link className="br-link" href="/try">
              try it with practice money
            </Link>
            .
          </p>
        </div>
      </div>
    </Section>
  );
}
