/**
 * The pictures behind the landing's scroll film: which to fetch, in what order, and which to keep
 * decoded. ScrubHero.tsx asks for "the picture at this point of the scroll" and draws the answer.
 *
 * What this replaces, measured on 2026-12-14: 536 pictures (about 11 MB) all requested at the first
 * touch, all decoded at once, and nothing on screen until the last one was ready. A phone waited
 * 13 seconds in front of a progress bar.
 *
 * Now:
 *   - Coarse to fine. The first pass fetches every sixteenth picture, so the whole film is there,
 *     roughly, after about 17 requests. Each later pass halves the gap.
 *   - Nearest first. Within a pass the pictures closest to where the reader is come first, and the
 *     queue stops once the film has been scrolled past.
 *   - Half the pictures. The clip was interpolated up to 60 frames a second; every second one,
 *     blended with its neighbour as it is drawn, gives the same movement.
 *   - A size for phones. The film is at most 1.6 screen widths across there, so phones get their own
 *     960 px pictures, every fourth one, about 1.4 MB for the entire film.
 *   - A window of decoded pictures. A decoded 1280x720 picture is 3.7 MB of memory, so only the ones
 *     around the reader are decoded (off the main thread) and the rest stay as small files.
 */

export interface FilmCut {
  /** The folder the pictures live in. */
  dir: string;
  /** The file numbers are 1, 1 + step, 1 + 2 x step and so on. */
  step: number;
  count: number;
  /** How many decoded pictures to keep. */
  keep: number;
  /** How many requests at once. */
  lanes: number;
}

const DIR = "/brand-kit-assets/opening-frames";
export const WIDE_CUT: FilmCut = { dir: DIR, step: 2, count: 268, keep: 28, lanes: 6 };
export const PHONE_CUT: FilmCut = { dir: `${DIR}/phone`, step: 4, count: 134, keep: 16, lanes: 4 };

/** The gaps of the passes, coarse to fine. */
const PASSES = [16, 8, 4, 2, 1];
/** Two pictures further apart than this are not blended: it would read as a double exposure. */
const BLEND_GAP = 4;
/** How many decodes run at once. */
const DECODERS = 3;

export interface FilmPicture {
  lower: ImageBitmap;
  /** The next picture and how far towards it the reader is, when the two can be blended. */
  upper?: ImageBitmap;
  mix: number;
}

export class FilmFrames {
  private files: (Blob | null)[];
  private asked: Uint8Array;
  private decoded = new Map<number, ImageBitmap>();
  private decoding = new Set<number>();
  private at = 0;
  private heading = 1;
  private lanesBusy = 0;
  private allowed = -1;
  private running = true;
  private readonly pass: Uint8Array;
  private readonly abort = new AbortController();

  constructor(
    private readonly cut: FilmCut,
    /** A picture that improves what is on screen has arrived. */
    private readonly onBetter: () => void,
  ) {
    this.files = new Array<Blob | null>(cut.count).fill(null);
    this.asked = new Uint8Array(cut.count);
    this.pass = new Uint8Array(cut.count).fill(PASSES.length - 1);
    for (let p = PASSES.length - 1; p >= 0; p--) {
      for (let i = 0; i < cut.count; i += PASSES[p]!) this.pass[i] = p;
    }
    // The last picture belongs to the first pass: the film has to be able to end.
    this.pass[cut.count - 1] = 0;
  }

  /** Fetch up to this pass: 0 is the rough cut, `finest` everything. Never goes back down. */
  allow(pass: number) {
    this.allowed = Math.max(this.allowed, Math.min(pass, PASSES.length - 1));
    this.fill();
  }

  static readonly finest = PASSES.length - 1;

  /** Stop and start the queue as the film leaves and enters the screen. */
  setRunning(running: boolean) {
    if (running === this.running) return;
    this.running = running;
    if (running) this.fill();
  }

  /** Where the reader is, 0 to 1 across the film. */
  moveTo(progress: number) {
    const at = progress * (this.cut.count - 1);
    if (at !== this.at) this.heading = at > this.at ? 1 : -1;
    this.at = at;
    this.decodeAround();
  }

  /** The best picture available for where the reader is, or null before the first one. */
  picture(): FilmPicture | null {
    let low = -1;
    let high = -1;
    for (const i of this.decoded.keys()) {
      if (i <= this.at && i > low) low = i;
      if (i >= this.at && (high === -1 || i < high)) high = i;
    }
    if (low === -1 && high === -1) return null;
    if (low === -1) return { lower: this.decoded.get(high)!, mix: 0 };
    if (high === -1 || high === low) return { lower: this.decoded.get(low)!, mix: 0 };
    const mix = (this.at - low) / (high - low);
    // The change from one to the other happens around the middle: close to a picture that picture is
    // shown clean, so a film at rest is not a double exposure of its fastest things (the confetti).
    const blend = Math.min(1, Math.max(0, (mix - 0.25) * 2));
    if (high - low <= BLEND_GAP) return { lower: this.decoded.get(low)!, upper: this.decoded.get(high)!, mix: blend };
    return { lower: this.decoded.get(mix < 0.5 ? low : high)!, mix: 0 };
  }

  destroy() {
    this.running = false;
    this.abort.abort();
    for (const bitmap of this.decoded.values()) bitmap.close();
    this.decoded.clear();
    this.files = [];
  }

  /** The next picture worth fetching: the coarsest pass first, then the closest to the reader. */
  private nextToFetch(): number {
    let best = -1;
    let bestScore = Infinity;
    for (let i = 0; i < this.cut.count; i++) {
      if (this.asked[i] || this.pass[i]! > this.allowed) continue;
      const score = this.pass[i]! * this.cut.count + Math.abs(i - this.at);
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    }
    return best;
  }

  private fill() {
    while (this.running && this.lanesBusy < this.cut.lanes) {
      const i = this.nextToFetch();
      if (i === -1) return;
      this.asked[i] = 1;
      this.lanesBusy += 1;
      void this.fetchOne(i).finally(() => {
        this.lanesBusy -= 1;
        this.fill();
      });
    }
  }

  private async fetchOne(i: number) {
    const name = String(1 + i * this.cut.step).padStart(3, "0");
    try {
      // Low priority: the film always yields to the page's own text, styles and pictures.
      const response = await fetch(`${this.cut.dir}/f_${name}.webp`, { priority: "low", signal: this.abort.signal });
      if (!response.ok) return;
      this.files[i] = await response.blob();
    } catch {
      return; // A missing picture leaves a gap, and its neighbours are drawn instead.
    }
    this.decodeAround();
  }

  /** Decode the fetched pictures nearest the reader, a little ahead of the way they are going. */
  private decodeAround() {
    const distance = (i: number) => {
      const d = (i - this.at) * this.heading;
      return d >= 0 ? d : -d * 2;
    };
    const wanted: number[] = [];
    for (let i = 0; i < this.files.length; i++) if (this.files[i]) wanted.push(i);
    wanted.sort((a, b) => distance(a) - distance(b));
    const near = wanted.slice(0, Math.floor(this.cut.keep * 0.6));

    for (const i of near) {
      if (this.decoding.size >= DECODERS) break;
      if (this.decoded.has(i) || this.decoding.has(i)) continue;
      void this.decodeOne(i);
    }

    if (this.decoded.size > this.cut.keep) {
      const kept = [...this.decoded.keys()].sort((a, b) => distance(a) - distance(b));
      for (const i of kept.slice(this.cut.keep)) {
        this.decoded.get(i)!.close();
        this.decoded.delete(i);
      }
    }
  }

  private async decodeOne(i: number) {
    const file = this.files[i];
    if (!file) return;
    this.decoding.add(i);
    try {
      const bitmap = await createImageBitmap(file);
      if (this.files.length === 0) {
        bitmap.close();
        return;
      }
      this.decoded.set(i, bitmap);
      this.onBetter();
    } catch {
      this.files[i] = null;
    } finally {
      this.decoding.delete(i);
    }
    this.decodeAround();
  }
}
