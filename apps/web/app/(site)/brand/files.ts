/**
 * Every file the page hands out, with its size, from the list scripts/brand-files.ts writes. A name that
 * is not on the list stops the build, so the page never links to something that is not there.
 */
import list from "./files.json";

interface Listed {
  bytes: number;
  width?: number;
  height?: number;
}
const LIST = list as Record<string, Listed>;

export interface BrandFile extends Listed {
  /** Where it is served. */
  href: string;
  /** "PNG", "SVG" and so on. */
  format: string;
}

export function brandFile(path: string): BrandFile {
  const found = LIST[path];
  if (!found) throw new Error(`brand page: ${path} is not in files.json`);
  return { ...found, href: `/brand/${path}`, format: path.slice(path.lastIndexOf(".") + 1).toUpperCase() };
}

/** Everything in one folder: how many, how heavy, and in which formats. */
export function folder(name: string): { count: number; bytes: number; formats: string[] } {
  const inside = Object.entries(LIST).filter(([path]) => path.startsWith(`${name}/`));
  if (inside.length === 0) throw new Error(`brand page: no files in ${name}`);
  return {
    count: inside.length,
    bytes: inside.reduce((sum, [, f]) => sum + f.bytes, 0),
    formats: [...new Set(inside.map(([path]) => path.slice(path.lastIndexOf(".") + 1).toUpperCase()))],
  };
}

/** The one file that holds them all. It is packed at build time (scripts/brand-kit.mjs). */
export const KIT = {
  href: "/brand/lumenia-brand-kit.zip",
  count: Object.keys(LIST).length,
  bytes: Object.values(LIST).reduce((sum, f) => sum + f.bytes, 0),
};

export const weight = (bytes: number) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(bytes >= 1e7 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`);
