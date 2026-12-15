/**
 * Packs everything the brand page hands out into one file, public/brand/lumenia-brand-kit.zip.
 *
 * It runs before every build (package.json, "build"), so the zip is never in git and never older than
 * the files it holds. It also refuses to build when a file on the page's list is missing or has another
 * size, or when a file is there that the list does not know: run scripts/brand-files.ts then.
 *
 * The pictures are compressed already, so they are stored as they are; that keeps this to the zip
 * format's plainest form and needs no package.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32 } from "node:zlib";

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FILES = join(WEB, "public/brand");
const KIT = "lumenia-brand-kit.zip";
const listed = JSON.parse(readFileSync(join(WEB, "app/(site)/brand/files.json"), "utf8"));

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
const found = walk(FILES)
  .map((f) => relative(FILES, f))
  .filter((f) => f !== KIT && !f.split("/").pop().startsWith("."))
  .sort();

const wrong = [
  ...Object.keys(listed).filter((f) => !found.includes(f)).map((f) => `missing: ${f}`),
  ...found.filter((f) => !listed[f]).map((f) => `not on the list: ${f}`),
];
const entries = [["READ-ME.txt", readFileSync(join(WEB, "scripts/brand-kit-readme.txt"))]];
for (const name of found) {
  const data = readFileSync(join(FILES, name));
  if (listed[name] && listed[name].bytes !== data.length) wrong.push(`changed since it was listed: ${name}`);
  entries.push([name, data]);
}
if (wrong.length) {
  console.error(`The brand page's list and public/brand do not agree. Run scripts/brand-files.ts.\n  ${wrong.join("\n  ")}`);
  process.exit(1);
}

/** One date for every entry, so that the same files always make the same zip: 2026-01-01, 00:00. */
const DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
const local = [];
const central = [];
let offset = 0;
for (const [name, data] of entries) {
  const path = Buffer.from(`lumenia-brand-kit/${name}`);
  const shared = Buffer.alloc(26);
  shared.writeUInt16LE(20, 0); // needs version 2.0
  shared.writeUInt16LE(0x0800, 2); // names are UTF-8
  shared.writeUInt16LE(0, 4); // stored
  shared.writeUInt16LE(0, 6);
  shared.writeUInt16LE(DATE, 8);
  shared.writeUInt32LE(crc32(data), 10);
  shared.writeUInt32LE(data.length, 14);
  shared.writeUInt32LE(data.length, 18);
  shared.writeUInt16LE(path.length, 22);
  local.push(Buffer.from("PK\x03\x04", "latin1"), shared, path, data);
  const tail = Buffer.alloc(14);
  tail.writeUInt32LE(offset, 10);
  central.push(Buffer.from("PK\x01\x02\x14\x00", "latin1"), shared, tail, path);
  offset += 4 + shared.length + path.length + data.length;
}
const directory = Buffer.concat(central);
const end = Buffer.alloc(22);
end.write("PK\x05\x06", 0, "latin1");
end.writeUInt16LE(entries.length, 8);
end.writeUInt16LE(entries.length, 10);
end.writeUInt32LE(directory.length, 12);
end.writeUInt32LE(offset, 16);
const zip = Buffer.concat([...local, directory, end]);
writeFileSync(join(FILES, KIT), zip);
console.log(`brand kit: ${entries.length} files, ${(zip.length / 1e6).toFixed(1)} MB`);
