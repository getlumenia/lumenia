/**
 * The colours, once. The brand page prints them, its swatches copy them, and scripts/brand-files.ts
 * writes them into the files people download. The values are those of components/site/pw-tokens.css;
 * the two that file does not carry (pressed, and the signals) are from brand.md section 4.
 */
export interface Ink {
  /** What we call it, and its name in every file we hand out. */
  name: string;
  token: string;
  hex: string;
  role: string;
}

export const DAY: Ink[] = [
  { name: "Paper", token: "paper", hex: "#F5F3EF", role: "The ground of every page" },
  { name: "Ink", token: "ink", hex: "#1E1B22", role: "Words" },
  { name: "Periwinkle", token: "accent", hex: "#6E5FCE", role: "What you can do, and what has arrived" },
  { name: "Surface", token: "surface", hex: "#FBFAF8", role: "Cards" },
  { name: "Soft", token: "accent-soft", hex: "#E8E3F7", role: "Tints" },
  { name: "Line", token: "line", hex: "#E5DFE8", role: "Edges" },
  { name: "Muted", token: "muted", hex: "#67626E", role: "The second voice" },
  { name: "Deep", token: "accent-hover", hex: "#5F50C2", role: "Under the pointer" },
  { name: "Pressed", token: "accent-pressed", hex: "#4E40A8", role: "Under the finger" },
  { name: "Pale", token: "on-accent", hex: "#F6F4FD", role: "Words on periwinkle" },
];

export const NIGHT: Ink[] = [
  { name: "Night", token: "paper", hex: "#15121C", role: "The ground after dark" },
  { name: "Pale ink", token: "ink", hex: "#EDEAF3", role: "Words" },
  { name: "Lavender", token: "accent", hex: "#B7ACE8", role: "Periwinkle, lifted for the dark" },
  { name: "Surface", token: "surface", hex: "#1D1926", role: "Cards" },
  { name: "Soft", token: "accent-soft", hex: "#2A2338", role: "Tints" },
  { name: "Line", token: "line", hex: "#2C2536", role: "Edges" },
  { name: "Muted", token: "muted", hex: "#A59DB2", role: "The second voice" },
  { name: "Bright", token: "accent-hover", hex: "#C7BEF0", role: "Under the pointer" },
  { name: "Pressed", token: "accent-pressed", hex: "#A99CE0", role: "Under the finger" },
  { name: "Dark ink", token: "on-accent", hex: "#1A1622", role: "Words on lavender" },
];

export const SIGNALS: Ink[] = [
  { name: "Amber", token: "warning", hex: "#D98A2B", role: "A warning" },
  { name: "Red", token: "danger", hex: "#C4362B", role: "A problem" },
];
/** On the night ground the red above reaches 3.4 to 1 only, so the product lifts it there. */
export const NIGHT_SIGNALS: Ink[] = [{ name: "Red, after dark", token: "danger", hex: "#E5695F", role: "A problem, after dark" }];

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

export const rgb = (hex: string) => channels(hex).join(" ");

export function hsl(hex: string): string {
  const [r, g, b] = channels(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return `0 0% ${Math.round(l * 100)}%`;
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return `${Math.round(h * 60)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
}

/** WCAG 2 contrast between two colours, to one decimal, rounded down so nothing is flattered. */
export function contrast(a: string, b: string): number {
  const light = (hex: string) => {
    const [r, g, bl] = channels(hex).map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [light(a), light(b)].sort((m, n) => n - m);
  return Math.floor(((x + 0.05) / (y + 0.05)) * 10) / 10;
}
