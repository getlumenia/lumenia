"use client";

/** LineIcons: the thin icons the product uses, each one a button that copies its SVG. */
import { useRef, useState } from "react";
import {
  ArrowDownLeft, ArrowLeft, ArrowRight, ArrowUpRight, Bell, Check, ChevronDown, ChevronRight, Copy, FileDown, HandCoins, LifeBuoy,
  Lock, LogOut, Menu, Moon, QrCode, RefreshCw, ScanFace, Send, Settings, Split, StickyNote, Sun, TriangleAlert, User, Users, X,
  type LucideIcon,
} from "lucide-react";

const ICONS: Array<[string, LucideIcon]> = [
  ["Send", Send], ["Ask", HandCoins], ["Split", Split], ["People", Users], ["You", User], ["Alerts", Bell], ["Lock", Lock],
  ["Face ID", ScanFace], ["QR code", QrCode], ["Copy", Copy], ["Done", Check], ["Close", X], ["Settings", Settings], ["Help", LifeBuoy],
  ["Sent", ArrowUpRight], ["Received", ArrowDownLeft], ["Next", ArrowRight], ["Back", ArrowLeft], ["Open", ChevronDown], ["Go in", ChevronRight],
  ["Again", RefreshCw], ["Save a file", FileDown], ["Note", StickyNote], ["Warning", TriangleAlert], ["Menu", Menu], ["By day", Sun],
  ["After dark", Moon], ["Leave", LogOut],
];

export function LineIcons() {
  const grid = useRef<HTMLUListElement>(null);
  const [said, setSaid] = useState<{ name: string; text: string } | null>(null);

  async function copy(name: string) {
    const svg = grid.current?.querySelector(`[data-icon="${name}"] svg`);
    if (!svg) return;
    const clean = svg.cloneNode(true) as SVGElement;
    clean.removeAttribute("class");
    clean.removeAttribute("aria-hidden");
    let text = "Copied";
    try {
      await navigator.clipboard.writeText(clean.outerHTML);
    } catch {
      text = "Not copied";
    }
    setSaid({ name, text });
    window.setTimeout(() => setSaid((now) => (now?.name === name ? null : now)), 1600);
  }

  return (
    <ul ref={grid} className="br-lines">
      {ICONS.map(([name, Icon]) => (
        <li key={name}>
          <button type="button" data-icon={name} onClick={() => copy(name)} aria-label={said?.name === name ? undefined : `Copy the ${name} icon as SVG`}>
            <Icon size={24} strokeWidth={2} aria-hidden="true" />
            <span aria-live="polite">{said?.name === name ? said.text : name}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
