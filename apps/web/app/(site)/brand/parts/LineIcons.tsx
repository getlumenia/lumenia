"use client";

/** LineIcons: the thin icons the product uses, each one a button that copies its SVG. */
import { useRef } from "react";
import {
  ArrowDownLeft, ArrowLeft, ArrowRight, ArrowUpRight, Bell, Check, ChevronDown, ChevronRight, Copy, FileDown, HandCoins, LifeBuoy,
  Lock, LogOut, Menu, Moon, QrCode, RefreshCw, ScanFace, Send, Settings, Split, StickyNote, Sun, TriangleAlert, User, Users, X,
  type LucideIcon,
} from "lucide-react";
import { useCopy } from "./useCopy";

const ICONS: Array<[string, LucideIcon]> = [
  ["Send", Send], ["Ask", HandCoins], ["Split", Split], ["People", Users], ["You", User], ["Alerts", Bell], ["Lock", Lock],
  ["Face ID", ScanFace], ["QR code", QrCode], ["Copy", Copy], ["Done", Check], ["Close", X], ["Settings", Settings], ["Help", LifeBuoy],
  ["Sent", ArrowUpRight], ["Received", ArrowDownLeft], ["Next", ArrowRight], ["Back", ArrowLeft], ["Open", ChevronDown], ["Go in", ChevronRight],
  ["Again", RefreshCw], ["Save a file", FileDown], ["Note", StickyNote], ["Warning", TriangleAlert], ["Menu", Menu], ["By day", Sun],
  ["After dark", Moon], ["Leave", LogOut],
];

function LineIcon({ name, Icon }: { name: string; Icon: LucideIcon }) {
  const button = useRef<HTMLButtonElement>(null);
  const [said, copy] = useCopy();
  function take() {
    const svg = button.current?.querySelector("svg")?.cloneNode(true) as SVGElement | undefined;
    if (!svg) return;
    svg.removeAttribute("class");
    svg.removeAttribute("aria-hidden");
    void copy(svg.outerHTML);
  }
  return (
    <button ref={button} type="button" data-icon={name} onClick={take} aria-label={`Copy the ${name} icon as SVG`}>
      <Icon size={24} strokeWidth={2} aria-hidden="true" />
      <span>{said ?? name}</span>
    </button>
  );
}

export function LineIcons() {
  return (
    <ul className="br-lines">
      {ICONS.map(([name, Icon]) => (
        <li key={name}>
          <LineIcon name={name} Icon={Icon} />
        </li>
      ))}
    </ul>
  );
}
