/**
 * Makes every file the brand page (/brand) hands out, and the list the page reads.
 *
 *   pnpm brand-files [--social DIR] [--screens DIR] [--extension DIR] [--film DIR]
 *
 * Run it by hand when a logo, a pose, a picture or a colour changes, and commit what it writes:
 *   public/brand/**                    the files themselves
 *   app/(site)/brand/files.json        name, format, size in pixels and bytes of each one
 *
 * Nothing is drawn here except the plain grounds. The letters come from the wordmark the site uses, the
 * poses from the cutouts Mascot.tsx shows, cut to the same boxes with the same fade at the feet, and the
 * colours from app/(site)/brand/palette.ts.
 *
 * The sources are brand-sources/ (the full-size originals) and public/brand-kit-assets/ (what the site
 * shows). Four things come from outside. Each is made when its folder is given and stays as it is when it
 * is not, and its sources are all looked for before one old file goes:
 *   --social      the ready-made posts, drawn at exact size as <name>-<width>x<height>.png.
 *   --screens     photographs of the running app on practice money, app-phone-<look>-<screen>-1170x2532.png.
 *   --extension   the same for the browser extension's window.
 *   --film        every frame of the brand film, f_001.webp on (motion/opening-frames in
 *                 github.com/getlumenia/brand; the site keeps every second one). Needs ffmpeg.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DAY, NIGHT, NIGHT_SIGNALS, SIGNALS, type Ink } from "../app/(site)/brand/palette";

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ART = join(WEB, "public/brand-kit-assets");
const ORIGINALS = join(WEB, "brand-sources");
const OUT = join(WEB, "public/brand");
const LIST = join(WEB, "app/(site)/brand/files.json");

// The image library Next brings with it. The app does not depend on it itself, so its types are not here.
const fromNext = createRequire(createRequire(import.meta.url).resolve("next/package.json"));
const sharp = fromNext("sharp");
/** One picture laid over another. */
interface Layer {
  input: Buffer;
  left?: number;
  top?: number;
  blend?: "dest-in";
}

const given = (flag: string) => {
  const i = process.argv.indexOf(flag);
  if (i < 0) return null;
  const folder = process.argv[i + 1] ?? "";
  if (!folder || !existsSync(folder)) throw new Error(`${flag} needs a folder that is there`);
  return resolve(folder);
};
const film = given("--film");
const social = given("--social");
const screens = given("--screens");
const extension = given("--extension");

/** Takes the old files away, or only those whose name starts with `only`. */
const fresh = (folder: string, only = "") => {
  const dir = join(OUT, folder);
  mkdirSync(dir, { recursive: true });
  for (const old of readdirSync(dir)) if (old.startsWith(only)) rmSync(join(dir, old));
};
/** One source from outside. */
const found = (folder: string, file: string) => {
  const path = join(folder, file);
  if (!existsSync(path)) throw new Error(`no ${file} in ${folder}`);
  return path;
};
const put = (path: string, data: Buffer | string) => {
  mkdirSync(dirname(join(OUT, path)), { recursive: true });
  writeFileSync(join(OUT, path), data);
};

/* ---------------------------------------------------------------- the wordmark */

const source = readFileSync(join(ART, "wordmark-on-light.svg"), "utf8");
const letters = [...source.matchAll(/<path[^>]*\sd="([^"]+)"/g)].map((m) => m[1]);
if (letters.length !== 7) throw new Error(`expected 7 letters in the wordmark, found ${letters.length}`);
const LIGHT = [[0, "#FFF7DE", 1], [28, "#FDE7B0", 0.8], [65, "#F9DCA0", 0.3], [100, "#F9DCA0", 0]] as const;

/** With the light on the i, or in one flat colour for stamps, engraving and a single ink. */
function wordmark(letter: string, light: boolean, shine = light): string {
  const box = light ? [342.03, 464, 1391.41, 389.21] : [342.03, 525.3, 1391.41, 327.9];
  const glow = `<defs><radialGradient id="lumen" cx="50%" cy="50%" r="50%">${LIGHT.map(([o, c, a]) => `<stop offset="${o}%" stop-color="${c}" stop-opacity="${a}"/>`).join("")}</radialGradient></defs>`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box.join(" ")}" width="${Math.round(box[2])}" height="${Math.round(box[3])}"><title>Lumenia</title>` +
    (light ? glow : "") +
    `<g fill="${letter}" fill-rule="evenodd">${letters.map((d) => `<path d="${d}"/>`).join("")}</g>` +
    (light ? `<circle cx="1504" cy="556" r="92" fill="url(#lumen)"/>` : "") +
    `<circle cx="1504" cy="556" r="21" fill="${letter}"/>` +
    (shine ? `<circle cx="1497" cy="549" r="7" fill="#FFF7DE" opacity="0.95"/>` : "") +
    "</svg>\n"
  );
}

async function logo() {
  fresh("logo");
  const marks: Record<string, string> = {
    "lumenia-wordmark-on-light": wordmark("#6E5FCE", true),
    "lumenia-wordmark-on-dark": wordmark("#B7ACE8", true),
    "lumenia-wordmark-on-periwinkle": wordmark("#F6F4FD", true, false),
    "lumenia-wordmark-one-colour-ink": wordmark("#1E1B22", false),
    "lumenia-wordmark-one-colour-white": wordmark("#FFFFFF", false),
  };
  for (const [name, svg] of Object.entries(marks)) {
    put(`logo/${name}.svg`, svg);
    for (const width of [1024, 4096]) {
      const png = sharp(Buffer.from(svg), { density: Math.ceil((72 * width) / 1391) }).resize({ width });
      put(`logo/${name}-${width}.png`, await png.png({ compressionLevel: 9 }).toBuffer());
    }
  }
  put("logo/lumenia-small-mark-1024.png", await sharp(join(ART, "mark-link.webp")).png({ compressionLevel: 9 }).toBuffer());
  put("logo/lumenia-app-icon-1024.png", await icon(1024, { scale: 0.96 }));
  put("logo/lumenia-app-icon-512.png", await icon(512, { scale: 0.96 }));
  put("logo/lumenia-app-icon-rounded-1024.png", await icon(1024, { scale: 0.96, radius: 0.23 }));
  // X, LinkedIn and YouTube cut a profile picture to a circle, so the messenger stands a little smaller.
  put("logo/lumenia-profile-picture-800.png", await icon(800, { scale: 0.8 }));
}

/** The messenger on periwinkle, the picture the home screen and the store pages show. */
async function icon(px: number, { scale, radius = 0 }: { scale: number; radius?: number }): Promise<Buffer> {
  const side = Math.round(px * scale);
  const glow =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}"><defs><radialGradient id="g" gradientUnits="userSpaceOnUse" cx="${px / 2}" cy="${0.34 * px}" r="${0.7071 * px}">` +
    [[0, 0.8], [0.17, 0.46], [0.3, 0.2], [0.5, 0]].map(([o, a]) => `<stop offset="${o}" stop-color="#CFC6F5" stop-opacity="${a}"/>`).join("") +
    `</radialGradient></defs><rect width="${px}" height="${px}" fill="url(#g)"/></svg>`;
  const messenger = await sharp(join(ART, "mascot-messenger-cut.webp")).extract({ left: 198, top: 157, width: 643, height: 643 }).resize(side, side).png().toBuffer();
  const layers: Layer[] = [
    { input: Buffer.from(glow) },
    { input: messenger, left: Math.round((px - side) / 2), top: px - side },
  ];
  if (radius) {
    layers.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}"><rect width="${px}" height="${px}" rx="${radius * px}" fill="#fff"/></svg>`), blend: "dest-in" });
  }
  const ground = sharp({ create: { width: px, height: px, channels: 4, background: "#6E5FCE" } });
  return ground.composite(layers).png({ compressionLevel: 9 }).toBuffer();
}

/* --------------------------------------------------------------- the messenger */

/** Where each pose stands in its file and where its feet melt away: the numbers of Mascot.tsx. */
const POSES = {
  messenger: { file: "mascot-messenger-cut.webp", box: [238, 187, 563, 708], fade: [0.74, 0.93] },
  wave: { file: "mascot-wave-cut.webp", box: [0, 0, 650, 720], fade: [0.82, 1] },
  tap: { file: "mascot-phone-cut.webp", box: [0, 0, 508, 720], fade: [0.82, 1] },
  celebrate: { file: "mascot-celebrate-cut.webp", box: [165, 187, 696, 703], fade: [0.72, 0.92], rim: true },
  "thumbs-up": { file: "mascot-thumbsup-cut.webp", box: [0, 0, 575, 720], fade: [0.82, 1] },
  heart: { file: "avatar-heart-cut.webp", box: [250, 187, 526, 712], fade: [0.72, 0.92], rim: true },
} as const;

/**
 * Two of the cutouts kept a grey line of their old ground around them. The last few pixels before the edge
 * take the colour of the body just inside, and the outermost one goes.
 */
async function withoutRim(png: Buffer): Promise<Buffer> {
  const { width, height } = await sharp(png).metadata();
  const edge: Buffer = await sharp(png).extractChannel(3).blur(1.2).linear(3.6, -0.64 * 3.6 * 255).raw().toBuffer();
  const inside: Buffer = await sharp(png).extractChannel(3).blur(2.2).raw().toBuffer();
  const colour: Buffer = await sharp(png).removeAlpha().raw().toBuffer();
  const clean = Buffer.from(colour);
  const solid = (at: number) => inside[at] >= 252;
  const REACH = 8;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      if (edge[at] === 0 || solid(at)) continue;
      const sum = [0, 0, 0];
      let weight = 0;
      for (let dy = -REACH; dy <= REACH; dy++) {
        for (let dx = -REACH; dx <= REACH; dx++) {
          const near = (y + dy) * width + x + dx;
          if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height || !solid(near)) continue;
          const w = 1 / (1 + dx * dx + dy * dy) ** 2;
          weight += w;
          for (let n = 0; n < 3; n++) sum[n] += colour[near * 3 + n] * w;
        }
      }
      if (weight > 0) for (let n = 0; n < 3; n++) clean[at * 3 + n] = Math.round(sum[n] / weight);
    }
  }
  return sharp(clean, { raw: { width, height, channels: 3 } }).joinChannel(edge, { raw: { width, height, channels: 1 } }).png().toBuffer();
}

async function messenger() {
  fresh("messenger");
  for (const [pose, { file, box, fade, ...more }] of Object.entries(POSES)) {
    const [left, top, width, height] = box;
    const stops = [0, 0.25, 0.5, 0.75, 1].map((t) => `<stop offset="${fade[0] + (fade[1] - fade[0]) * t}" stop-color="#fff" stop-opacity="${1 - t * t * (3 - 2 * t)}"/>`);
    const mask = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><linearGradient id="f" x1="0" y1="0" x2="0" y2="1">${stops.join("")}</linearGradient></defs><rect width="${width}" height="${height}" fill="url(#f)"/></svg>`;
    const cut = await sharp(join(ART, file)).extract({ left, top, width, height }).ensureAlpha().png().toBuffer();
    const body = "rim" in more ? await withoutRim(cut) : cut;
    put(`messenger/lumenia-messenger-${pose}.png`, await sharp(body).composite([{ input: Buffer.from(mask), blend: "dest-in" }]).png({ compressionLevel: 9 }).toBuffer());
  }
}

/* ------------------------------------------------------- icons and pictures */

const TILES = ["send", "receive", "ask", "link", "arrived", "face-id", "key", "seven-days", "home", "you", "activity", "alerts", "messages", "people", "split", "settings"];

async function icons() {
  fresh("icons");
  const sheet = join(ORIGINALS, "icons-16.png"); // the sixteen tiles on a clear ground, 1408 by 352
  for (const [i, name] of TILES.entries()) {
    const cut = sharp(sheet).extract({ left: (i % 8) * 176 + 6, top: Math.floor(i / 8) * 176 + 6, width: 164, height: 164 });
    put(`icons/lumenia-icon-${name}.png`, await cut.png({ compressionLevel: 9 }).toBuffer());
  }
}

async function pictures() {
  fresh("pictures");
  const scenes: Record<string, string> = {
    "passing-it-on": join(ART, "il-hands.webp"),
    "the-tap": join(ART, "il-phone.webp"),
    home: join(ORIGINALS, "il-home.png"),
    "an-open-door": join(ORIGINALS, "il-onboard.png"),
    asking: join(ORIGINALS, "il-request.png"),
    celebration: join(ART, "il-celebrate.webp"),
    ribbons: join(ART, "il-abstract.webp"),
    "night-light": join(ORIGINALS, "bg-howitworks.png"),
  };
  for (const [name, file] of Object.entries(scenes)) {
    put(`pictures/lumenia-picture-${name}.jpg`, await sharp(file).flatten({ background: "#F5F3EF" }).jpeg({ quality: 92, chromaSubsampling: "4:4:4", mozjpeg: true }).toBuffer());
  }
}

/** Brand colours with soft light in two corners, and a grain of one step so the light never breaks into rings. */
const GROUNDS = {
  paper: { base: [245, 243, 239], glows: [[0.84, 0.06, 0.42, 0.5, [207, 198, 245], 0.62], [0.04, 1, 0.36, 0.42, [249, 220, 160], 0.34]] },
  periwinkle: { base: [110, 95, 206], glows: [[0.82, 0.08, 0.42, 0.5, [183, 172, 232], 0.66], [0.04, 1.02, 0.46, 0.5, [78, 64, 168], 0.8]] },
  night: { base: [21, 18, 28], glows: [[0.84, 0.06, 0.42, 0.5, [110, 95, 206], 0.5], [0.04, 1, 0.36, 0.42, [183, 172, 232], 0.1]] },
} as const;

async function grounds() {
  fresh("backgrounds");
  for (const [name, { base, glows }] of Object.entries(GROUNDS)) {
    for (const [w, h, shape] of [[2560, 1440, "wide"], [1080, 1080, "square"], [1080, 1920, "tall"]] as const) {
      let seed = 7;
      const grain = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
      const px = Buffer.alloc(w * h * 3);
      const long = Math.max(w, h) / Math.min(w, h);
      for (let y = 0, i = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const c = [...base] as number[];
          for (const [cx, cy, rx, ry, to, strength] of glows) {
            const dx = (x / w - cx) / (rx * (w < h ? Math.sqrt(long) : 1));
            const dy = (y / h - cy) / (ry * (w > h ? Math.sqrt(long) : 1));
            const k = strength * Math.exp(-2.2 * (dx * dx + dy * dy));
            for (let n = 0; n < 3; n++) c[n] += (to[n] - c[n]) * k;
          }
          const noise = (grain() + grain() - 1) * 1.4;
          for (let n = 0; n < 3; n++) px[i++] = Math.max(0, Math.min(255, Math.round(c[n] + noise)));
        }
      }
      put(`backgrounds/lumenia-background-${name}-${shape}.jpg`, await sharp(px, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 90, chromaSubsampling: "4:4:4", mozjpeg: true }).toBuffer());
    }
  }
}

/* ------------------------------------------------------ the product, and posts */

/** Screens with a money link in them are left out: the link carries its key. */
const SCREENS = { start: "01-start", "you-are-in": "03-account-ready", "someone-asks": "17-someone-asks-you", split: "19-split-links", activity: "24-activity" };
const LOOKS = ["light", "dark"];
const APP: Array<[name: string, shot: string]> = [
  ...LOOKS.flatMap((look) => Object.entries(SCREENS).map(([name, shot]): [string, string] => [`${name}-${look}`, `app-phone-${look}-${shot}-1170x2532.png`])),
  // The page that opens from a link is light for everybody.
  ["money-for-you-light", "app-phone-light-09-money-for-you-1170x2532.png"],
];
const EXTENSION = LOOKS.map((look): [string, string] => [`send-${look}`, `extension-popup-${look}-06-send-1080x1800.png`]);

/** The app and the extension share a folder, so each takes away only its own. */
async function photographs(of: "lumenia-app-" | "lumenia-extension-", from: string, shots: Array<[name: string, shot: string]>) {
  const sources = shots.map(([name, shot]) => [name, found(from, shot)]);
  fresh("screens", of);
  for (const [name, file] of sources) put(`screens/${of}${name}.png`, await sharp(file).png({ compressionLevel: 9 }).toBuffer());
}

const POSTS = ["link-card", "link-card-night", "header", "linkedin-cover", "youtube-banner", "post-periwinkle", "square", "portrait", "portrait-ask", "story", "story-periwinkle", "cover", "cover-night"];

async function posts(from: string) {
  const all = readdirSync(from);
  const sources = POSTS.map((name) => {
    const file = all.find((f) => new RegExp(`^lumenia-${name}-\\d+x\\d+\\.png$`).test(f));
    if (!file) throw new Error(`no ${name} in ${from}`);
    return [name, join(from, file)];
  });
  fresh("social");
  for (const [name, file] of sources) put(`social/lumenia-${name}.jpg`, await sharp(file).jpeg({ quality: 92, chromaSubsampling: "4:4:4", mozjpeg: true }).toBuffer());
}

/** Three moments of the film, by their first and last picture. */
const MOMENTS = [["light-arrives", 1, 136], ["tap", 166, 280], ["celebration", 313, 434]] as const;

/** The end of each melts into its start, so it repeats without a jump. */
function loops(from: string) {
  const melt = 24;
  const fps = 45; // the film's own pace
  for (const [, first, last] of MOMENTS) {
    for (let n = first; n <= last; n++) found(from, `f_${String(n).padStart(3, "0")}.webp`);
  }
  execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); // not there: stop here, with the old ones in place
  fresh("loops");
  for (const [name, first, last] of MOMENTS) {
    const n = last - first + 1;
    const cut =
      `[0]trim=end_frame=${n},setpts=PTS-STARTPTS,format=yuv444p,split[a][b];` +
      `[a]trim=start_frame=${melt},setpts=PTS-STARTPTS[body];[b]trim=end_frame=${melt},setpts=PTS-STARTPTS[head];` +
      `[body][head]xfade=transition=fade:duration=${melt / fps}:offset=${(n - 2 * melt) / fps},fps=30,scale=1280:720:flags=lanczos,format=yuv420p[v]`;
    execFileSync("ffmpeg", [
      "-v", "error", "-y", "-framerate", String(fps), "-start_number", String(first), "-i", join(from, "f_%03d.webp"), "-filter_complex", cut,
      "-map", "[v]", "-an", "-c:v", "libx264", "-preset", "slow", "-crf", "24", "-movflags", "+faststart", join(OUT, `loops/lumenia-loop-${name}.mp4`),
    ]);
  }
}

/* ------------------------------------------------------------------- colours */

/** Adobe's swatch format: Illustrator, Photoshop and InDesign open it. */
function ase(groups: Array<[string, Ink[]]>): Buffer {
  const blocks: Buffer[] = [];
  const utf16 = (s: string) => {
    const b = Buffer.alloc(2 + (s.length + 1) * 2);
    b.writeUInt16BE(s.length + 1, 0);
    for (let i = 0; i < s.length; i++) b.writeUInt16BE(s.charCodeAt(i), 2 + i * 2);
    return b;
  };
  const block = (type: number, body: Buffer) => {
    const head = Buffer.alloc(6);
    head.writeUInt16BE(type, 0);
    head.writeUInt32BE(body.length, 2);
    blocks.push(head, body);
  };
  for (const [group, inks] of groups) {
    block(0xc001, utf16(group));
    for (const ink of inks) {
      const colour = Buffer.alloc(18);
      colour.write("RGB ", 0, "latin1");
      [1, 3, 5].forEach((at, n) => colour.writeFloatBE(parseInt(ink.hex.slice(at, at + 2), 16) / 255, 4 + n * 4));
      colour.writeUInt16BE(2, 16);
      block(0x0001, Buffer.concat([utf16(`${group} ${ink.name}`), colour]));
    }
    block(0xc002, Buffer.alloc(0));
  }
  const head = Buffer.alloc(12);
  head.write("ASEF", 0, "latin1");
  head.writeUInt16BE(1, 4);
  head.writeUInt32BE(blocks.length / 2, 8);
  return Buffer.concat([head, ...blocks]);
}

function colours() {
  fresh("colours");
  const css = (inks: Ink[], pad: string) => inks.map((i) => `${pad}--lumenia-${i.token}: ${i.hex.toLowerCase()};`).join("\n");
  put(
    "colours/lumenia-colours.css",
    `/* Lumenia, the colours. Day is the default; night follows the device. */\n:root {\n${css([...DAY, ...SIGNALS], "  ")}\n}\n@media (prefers-color-scheme: dark) {\n  :root {\n${css([...NIGHT, ...NIGHT_SIGNALS], "    ")}\n  }\n}\n`,
  );
  const tokens = (inks: Ink[]) => Object.fromEntries(inks.map((i) => [i.token, { $type: "color", $value: i.hex, $description: `${i.name}. ${i.role}.` }]));
  put("colours/lumenia-colours.json", `${JSON.stringify({ lumenia: { day: tokens([...DAY, ...SIGNALS]), night: tokens([...NIGHT, ...NIGHT_SIGNALS]) } }, null, 2)}\n`);
  put("colours/lumenia-colours.ase", ase([["Lumenia day", DAY], ["Lumenia night", NIGHT], ["Lumenia signals", [...SIGNALS, ...NIGHT_SIGNALS]]]));
}

/* ------------------------------------------------------------------- the list */

async function list() {
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
  const files: Record<string, { bytes: number; width?: number; height?: number }> = {};
  for (const file of walk(OUT).sort()) {
    if (extname(file) === ".zip" || basename(file).startsWith(".")) continue;
    const picture = [".png", ".jpg", ".svg"].includes(extname(file)) ? await sharp(file).metadata() : null;
    files[relative(OUT, file)] = { bytes: statSync(file).size, ...(picture ? { width: picture.width, height: picture.height } : {}) };
  }
  writeFileSync(LIST, `${JSON.stringify(files, null, 1)}\n`);
  const total = Object.values(files).reduce((sum, f) => sum + f.bytes, 0);
  console.log(`${Object.keys(files).length} files, ${(total / 1e6).toFixed(1)} MB`);
}

async function main() {
  if (!existsSync(OUT)) mkdirSync(OUT, { recursive: true });
  await logo();
  await messenger();
  colours();
  await grounds();
  await icons();
  await pictures();
  if (film) loops(film);
  if (screens) await photographs("lumenia-app-", screens, APP);
  if (extension) await photographs("lumenia-extension-", extension, EXTENSION);
  if (social) await posts(social);
  await list();
  execFileSync(process.execPath, [join(WEB, "scripts/brand-kit.mjs")], { stdio: "inherit" });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
