/** Ready-made pictures, each at the exact size of the place it is for. */
import type { CSSProperties } from "react";
import Image from "next/image";
import { brandFile, weight } from "../files";
import { Get } from "../parts/Download";
import { Section } from "../parts/Section";

interface Post {
  file: string;
  name: string;
  alt: string;
  use: string;
}
/** Row by row: the pictures of a row share one height and keep their own shape. */
const ROWS: Post[][] = [
  [
  { file: "link-card", name: "Link card", alt: "Money home, in a link. The messenger holds out an envelope", use: "The picture under a shared address" },
  { file: "link-card-night", name: "Link card, night", alt: "The same on a night ground", use: "The same, after dark" },
  ],
  [
  { file: "post-periwinkle", name: "Post", alt: "You send. They just tap. The messenger waves on periwinkle", use: "A post on X or LinkedIn" },
  { file: "header", name: "Header", alt: "Money home, in a link, beside two hands passing a light", use: "The top of a profile on X" },
  ],
  [
  { file: "square", name: "Square", alt: "No wallet. No seed phrase. No app. Just a link", use: "A square post" },
  { file: "portrait", name: "Portrait", alt: "They tap it, and it's theirs, over a phone with the link opened", use: "A tall post" },
  { file: "portrait-ask", name: "Portrait, asking", alt: "Let the link do the asking, over a phone where Ana asks for $25.00", use: "A tall post" },
  { file: "story", name: "Story", alt: "Money home, in a link, above the messenger", use: "A story or a phone's wallpaper" },
  { file: "story-periwinkle", name: "Story, periwinkle", alt: "You send. They just tap, above a phone", use: "A story" },
  ],
  [
  { file: "cover", name: "Slide", alt: "Money home, in a link, with the messenger on the right", use: "The first slide, or a desktop" },
  { file: "cover-night", name: "Slide, night", alt: "The same on a night ground", use: "The same, after dark" },
  { file: "youtube-banner", name: "Channel banner", alt: "Money home, in a link, in the middle, where every screen shows it", use: "The top of a YouTube channel" },
  ],
  [
  { file: "linkedin-cover", name: "Page cover", alt: "Money home, in a link, on a long strip", use: "The top of a LinkedIn page" },
  ],
];

/** Width over height. */
const shape = (p: Post) => {
  const f = brandFile(`social/lumenia-${p.file}.jpg`);
  return f.width! / f.height!;
};

export function Social() {
  return (
    <Section
      id="social"
      title="Ready to post."
      lead="Each one is drawn at the exact size of the place it is for. Press one to download it. There is no web address on them: write getlumenia.com in the post beside them. Five say Practice money, which is what everyone can use today."
    >
      <div className="br-posts">
        {ROWS.map((row) => (
          <ul key={row[0].file}>
            {row.map((p) => {
              const path = `social/lumenia-${p.file}.jpg`;
              const f = brandFile(path);
              // How much of the row's 1220 px this one takes: its shape against all the shapes beside it.
              const share = shape(p) / row.reduce((sum, other) => sum + shape(other), 0);
              return (
                <li key={p.file} style={{ "--r": shape(p).toFixed(4) } as CSSProperties}>
                  <span className="br-post">
                    <Image src={f.href} alt={p.alt} width={f.width} height={f.height} sizes={`(max-width: 760px) 92vw, ${Math.round(share * 1220)}px`} />
                    <Get path={path} of={p.name} />
                  </span>
                  <b>{p.name}</b>
                  <small>
                    {f.width} by {f.height}, {weight(f.bytes)}. {p.use}.
                  </small>
                </li>
              );
            })}
          </ul>
        ))}
      </div>
    </Section>
  );
}
