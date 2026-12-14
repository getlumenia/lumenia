/**
 * One scroll listener for every scroll-linked effect on the public pages.
 *
 * Each effect used to run its own requestAnimationFrame loop for the whole life of the page, so a
 * phone lying on a table with the landing open kept drawing: measured at 29% of the main thread
 * with nobody touching it. Here nothing runs until the page moves. A scroll or a resize asks for
 * one frame; in it every listener first READS what it needs, then every listener WRITES. Reading
 * first and writing second keeps one effect's style change from forcing a layout inside the next
 * one's measurement.
 */

/** Reads scroll state; may return the writes to make once everybody has read. */
export type ScrollFrameListener = (y: number, viewportHeight: number) => (() => void) | void;

const listeners = new Set<ScrollFrameListener>();
let frame = 0;

function flush() {
  frame = 0;
  const y = window.scrollY;
  const vh = window.innerHeight;
  const writes: (() => void)[] = [];
  for (const read of listeners) {
    const write = read(y, vh);
    if (write) writes.push(write);
  }
  for (const write of writes) write();
}

/** Ask for one pass. Safe to call from anywhere, any number of times per frame. */
export function requestScrollFrame() {
  if (frame === 0) frame = requestAnimationFrame(flush);
}

/** Run `listener` once now and again whenever the page scrolls or resizes. Returns the way out. */
export function onScrollFrame(listener: ScrollFrameListener): () => void {
  if (listeners.size === 0) {
    window.addEventListener("scroll", requestScrollFrame, { passive: true });
    window.addEventListener("resize", requestScrollFrame);
  }
  listeners.add(listener);
  requestScrollFrame();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.removeEventListener("scroll", requestScrollFrame);
    window.removeEventListener("resize", requestScrollFrame);
    cancelAnimationFrame(frame);
    frame = 0;
  };
}

/**
 * Tells whether a section is something a visitor can see right now.
 *
 * An IntersectionObserver alone answers this wrongly on the landing: its showpiece sections are
 * pinned (position: sticky) and stay "in the viewport" for the rest of the page while the next
 * sections lie on top of them. So a pinned section also counts as gone once the section after it has
 * reached the top of the screen.
 */
export function watchStage(section: HTMLElement, onChange: (live: boolean) => void): () => void {
  const pinned = getComputedStyle(section).position === "sticky";
  const next = section.nextElementSibling;
  let intersecting = false;
  let covered = false;
  let live: boolean | null = null;
  let stopScroll: (() => void) | null = null;

  const report = () => {
    const now = intersecting && !covered;
    if (now === live) return;
    live = now;
    onChange(now);
  };

  const io = new IntersectionObserver((entries) => {
    intersecting = entries[entries.length - 1]!.isIntersecting;
    if (pinned && next) {
      if (intersecting && !stopScroll) {
        stopScroll = onScrollFrame(() => {
          const gone = next.getBoundingClientRect().top <= 0;
          if (gone === covered) return;
          covered = gone;
          return report;
        });
      } else if (!intersecting && stopScroll) {
        stopScroll();
        stopScroll = null;
      }
    }
    report();
  });
  io.observe(section);

  return () => {
    io.disconnect();
    stopScroll?.();
  };
}
