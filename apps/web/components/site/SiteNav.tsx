/**
 * SiteNav: the (site) group's persistent top nav. A 3-column grid keeps the links optically
 * centred (logo left, links centre, actions right). Each link has an animated underline and a colour
 * hover. Built on the `.site-theme` Periwinkle scope so it stays on-brand.
 *
 * On the landing the pill chrome, wordmark and links start hidden and slide and fade in once you
 * scroll past the immersive opening hero, which carries its own wordmark and must not be covered.
 * The primary CTA (the actions cell) is EXEMPT from that gate, because a money product should always
 * offer a way in, so it is painted on first load and the pill materialises around it on scroll.
 * Every other route in the group opens on ordinary content with no wordmark of its own, so the nav is
 * simply there; the scroll gate would leave those pages chrome-less until you scrolled, with no way
 * back to the site.
 *
 * The links cell is hidden below md, where most of this audience is. Without the disclosure panel
 * below it, /how-it-works, /extension, /about and /developers exist on a phone only in the footer.
 *
 * This file is on every public page, so what it imports, every public page pays for. The movement is
 * CSS (site-nav.css) and the buttons are plain elements: the animation library and the button
 * primitive together were about 55 KB compressed of every page's first load, for a fade and two pills.
 */
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { preload } from "react-dom";
import { usePathname } from "next/navigation";
import { Menu, X } from "lucide-react";
import { IntentLink as Link } from "./IntentLink";
import { ThemeToggle } from "./ThemeToggle";
import { onScrollFrame } from "./scroll-frame";
import "./site-nav.css";

const LINKS = [
  { href: "/how-it-works", label: "How it works" },
  // The browser extension's install page: the site's way to the extension.
  { href: "/extension", label: "Extension" },
  { href: "/about", label: "About" },
  { href: "/developers", label: "Developers" },
];

const FONT = { as: "font", type: "font/woff2", crossOrigin: "" } as const;

const CTA =
  "sn-cta inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-transparent bg-primary bg-clip-padding px-4 text-sm font-medium whitespace-nowrap text-primary-foreground outline-none select-none transition-transform duration-200 hover:-translate-y-0.5 hover:bg-primary/80 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:translate-y-px";

function NavLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      href={href}
      className="group relative rounded-lg px-3 py-1.5 text-sm font-medium text-foreground/70 transition-colors duration-200 hover:text-foreground"
    >
      {label}
      <span className="pointer-events-none absolute inset-x-3 bottom-1 h-0.5 origin-left scale-x-0 rounded-full bg-primary/80 transition-transform duration-300 ease-out group-hover:scale-x-100" />
    </Link>
  );
}

export function SiteNav() {
  // The landing is the only route with an opening hero to clear, so it is the only one that gates.
  const pathname = usePathname();
  const gated = pathname === "/";

  /* Ask for the first type a page shows along with its styles instead of after them. The landing
     opens on Switzer alone (the greeting bubble); every other page opens on a Sentient headline. The
     wordmarks need nothing here: React preloads the pictures it renders on the server by itself. */
  preload("/fonts/switzer-500.woff2", FONT);
  if (!gated) preload("/fonts/sentient-500.woff2", FONT);
  const [scrolledPastHero, setScrolledPastHero] = useState(false);
  const shown = !gated || scrolledPastHero;

  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);

  const closeMenu = useCallback(() => {
    setMenuOpen(false);
    menuTriggerRef.current?.focus();
  }, []);

  /* Escape closes and hands focus back; a tap elsewhere just closes (pulling focus to the trigger
     on an outside tap would scroll the page back to the header). Deliberately NOT role="menu":
     that promises arrow-key semantics this does not implement, and a column of links is already
     operable with Tab. */
  useEffect(() => {
    if (!menuOpen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") closeMenu();
    }
    function onDown(e: MouseEvent) {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || menuTriggerRef.current?.contains(target)) return;
      setMenuOpen(false);
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [menuOpen, closeMenu]);

  // A client navigation does not unmount the nav, so the panel would hang over the page it opened.
  useEffect(() => setMenuOpen(false), [pathname]);

  // Scrolling back into the landing's hero fades the trigger out; the panel must not outlive it.
  useEffect(() => {
    if (!shown) setMenuOpen(false);
  }, [shown]);

  /* Whether this device already holds an account. Read once, from the keystore, after mount: the
     marketing shell has no WalletProvider and the record lives in IndexedDB, so there is nothing
     synchronous to read. It stays false until the answer arrives, which means a first-time visitor
     (the overwhelming majority here, and the one we cannot afford to confuse) never sees a flash of
     the returning-user door. Failure is treated as "no account" for the same reason. */
  const [hasAccount, setHasAccount] = useState(false);
  useEffect(() => {
    let alive = true;
    import("../../lib/keystore")
      .then((m) => m.getHome())
      .then((home) => {
        if (alive && home) setHasAccount(true);
      })
      .catch(() => {
        /* no keystore, blocked storage, private mode: treat as a new visitor */
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!gated) return;
    let past: boolean | null = null;
    return onScrollFrame((y, vh) => {
      const now = y > vh * 1.35;
      if (now === past) return;
      past = now;
      return () => setScrolledPastHero(now);
    });
  }, [gated]);

  return (
    // The header spans the top edge but is click-through (pointer-events-none); each cell re-enables
    // its own pointer events, so the hero beneath the invisible gated chrome is never blocked.
    <header className="site-theme pointer-events-none fixed inset-x-0 top-0 z-50 flex justify-center px-4 pt-4">
      {/* The width tracks the sections' own large-screen growth (see the large-screen block in
          landing.css). Capped at max-w-5xl the bar shrank to ~40% of a 2560 display while the
          content beneath it grew past it, and the nav read as a lost little pill. Below ~1770px this
          resolves to exactly max-w-5xl, so nothing changes at the sizes it was designed at. */}
      {/* Two columns on phones, three from md.
          The links in the middle are `hidden` below md, and a display:none grid item does not take
          a cell, so with three columns declared the ACTIONS were auto-placed into the middle one and
          the third sat empty. The bar read as logo-left, buttons-adrift-in-the-middle, nothing right.
          Declaring the columns the page actually has puts the actions back on the right edge. */}
      {/* The cell gap tightens below md: the phone row carries wordmark + menu + theme + CTA, which
          does not fit inside a 360px screen at gap-4. */}
      <nav
        aria-label="Main"
        className="sn relative grid w-full max-w-[clamp(64rem,58vw,90rem)] grid-cols-[1fr_auto] items-center gap-2 px-4 py-2.5 md:grid-cols-[1fr_auto_1fr] md:gap-4"
        data-shown={shown}
      >
        {/* The pill's chrome lives on its own gated layer so it can fade with the wordmark/links while
            the actions cell painted above it stays visible. Decorative: the cells carry the clicks. */}
        <div aria-hidden className="sn-gate sn-glass absolute inset-0 rounded-2xl border border-border/70" />

        <div className="sn-gate relative justify-self-start">
          <Link href="/" className="group block px-1" aria-label="Lumenia home">
            {/* Wordmark swaps per theme (paper-filled counters only read on light). */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/brand-kit-assets/logo-wordmark-t.svg" alt="" className="site-wordmark-light h-5 w-auto transition-transform duration-300 group-hover:scale-[1.04]" />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/brand-kit-assets/logo-wordmark-dark.svg" alt="" className="site-wordmark-dark h-5 w-auto transition-transform duration-300 group-hover:scale-[1.04]" />
          </Link>
        </div>

        <div className="sn-gate relative hidden items-center justify-self-center md:flex">
          {LINKS.map((l) => (
            <NavLink key={l.href} {...l} />
          ))}
        </div>

        {/* Actions cell, EXEMPT from the gate. Painted on first load so the landing always offers a
            way in; pointer-events re-enabled since the header itself is click-through. */}
        <div className="pointer-events-auto relative flex items-center gap-1.5 justify-self-end">
          {/* The phone-sized stand-in for the links cell, so it follows the LINKS' gate rather than
              this cell's exemption: on the landing those pages appear at the same scroll
              point they do on a desktop, and the opening hero keeps its own wordmark uncovered. */}
          <div className="sn-gate md:hidden">
            <button
              ref={menuTriggerRef}
              type="button"
              className="sn-icon"
              aria-label={menuOpen ? "Close menu" : "Open menu"}
              aria-expanded={menuOpen}
              aria-controls="site-nav-menu"
              onClick={() => setMenuOpen((v) => !v)}
            >
              {menuOpen ? <X className="size-4" aria-hidden="true" /> : <Menu className="size-4" aria-hidden="true" />}
            </button>
          </div>
          {/* Exempt from the gate like the rest of this cell, except on a phone: there the opening's own
              wordmark reaches under this button, and the two were drawn on top of each other. */}
          <div className="sn-late">
            <ThemeToggle />
          </div>
          {/* The cell answers who is looking. Someone with an account on this device gets a door to
              their money; a first-timer gets /start, the one way in: the greeting, one question
              ("new here, or bringing an account?"), and an account opened on this phone or brought
              back to it. It used to open an account on arrival at /send, and before that it was the
              /try demo link, which never gives you an account at all; the demo is still the
              landing's "See it work" and a footer link. /welcome keeps its place one step off the
              path, from settings and the nudge on /home. */}
          {hasAccount ? (
            /* ONE DOOR for somebody who already has an account: their money. "Activate" used to sit
               beside it, pointing at the sender checklist, and this header cannot tell a practice
               account from a real one, so it showed that instruction to people with nothing to
               activate. The in-app pill still offers it where the state is actually known, and only
               on real money. */
            <Link href="/home" className={CTA} warm>
              My money
            </Link>
          ) : (
            <Link href="/start" className={CTA} warm>
              Get started
            </Link>
          )}
        </div>

        {/* The panel hangs off the pill instead of taking the screen: four links do not warrant a
            full-screen takeover, and the CTA above it stays reachable while it is open. Its box
            repeats the pill's chrome so the two read as one piece of glass. Always in the page, so
            it can leave as gracefully as it arrives; closed, it is visibility:hidden and nothing in
            it can be focused or read out. */}
        <div
          id="site-nav-menu"
          ref={menuRef}
          className="sn-menu sn-glass absolute inset-x-0 top-full mt-2 flex flex-col gap-0.5 rounded-2xl border border-border/70 p-2 md:hidden"
          data-open={menuOpen}
        >
          {LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className="rounded-xl px-3 py-2.5 text-sm font-medium text-foreground/80 transition-colors duration-200 hover:bg-muted hover:text-foreground"
            >
              {l.label}
            </Link>
          ))}
        </div>
      </nav>
    </header>
  );
}
