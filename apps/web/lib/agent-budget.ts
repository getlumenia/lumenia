/**
 * WHAT AN AGENT MAY SEND IN A DAY (lib/agent-mcp.ts).
 *
 * The sponsor's caps bound what one sender costs the service. This bound is the operator's own: a
 * model that was talked into paying twenty people stops here whatever it was told, because the limit
 * is in the server's environment and none of the server's tools can change it.
 *
 * The payments of the last 24 hours are kept in a file on the operator's disk, so restarting the
 * server does not start a new day. Amounts and times only: no link, no key, no recipient. A file that
 * cannot be read or written stops the payment, because an unknown amount already spent is not zero.
 *
 * One server writes one file. An agent that may also edit files on the same machine could change the
 * record, so the directory belongs where it cannot write.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface DayBudget {
  /** The limit, in dollars. */
  readonly limit: number;
  /** What may still be sent now, in dollars. Throws when the record cannot be read. */
  left(): number;
  /**
   * Count one payment before it is made. Null when it does not fit; otherwise the way to take it back,
   * for a payment that certainly never left the account. Throws when the record cannot be kept.
   */
  take(dollars: number): (() => void) | null;
}

interface Spent {
  at: number;
  cents: number;
}

const isSpent = (x: unknown): x is Spent => {
  const s = x as Spent | null;
  return typeof s?.at === "number" && typeof s.cents === "number" && s.cents >= 0;
};

export function fileBudget(path: string, limit: number, now: () => number = Date.now): DayBudget {
  const limitCents = Math.round(limit * 100);
  const read = (): Spent[] => {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (e) {
      if ((e as { code?: string }).code === "ENOENT") return []; // nothing sent from here yet
      throw new Error(`the record of what was sent today could not be read (${path})`);
    }
    let rows: unknown;
    try {
      rows = JSON.parse(text);
    } catch {
      rows = null;
    }
    if (!Array.isArray(rows) || !rows.every(isSpent)) throw new Error(`the record of what was sent today is damaged (${path})`);
    return rows.filter((r) => r.at > now() - DAY_MS);
  };
  const write = (rows: Spent[]): void => {
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(`${path}.new`, JSON.stringify(rows), { mode: 0o600 });
      renameSync(`${path}.new`, path); // whole or not at all
    } catch {
      throw new Error(`the record of what was sent today could not be written (${path})`);
    }
  };
  const leftCents = (rows: Spent[]): number => limitCents - rows.reduce((sum, r) => sum + r.cents, 0);
  return {
    limit,
    left: () => Math.max(0, leftCents(read())) / 100,
    take: (dollars) => {
      const rows = read();
      const row: Spent = { at: now(), cents: Math.round(dollars * 100) };
      if (row.cents > leftCents(rows)) return null;
      write([...rows, row]);
      return () => {
        try {
          const later = read();
          const i = later.findIndex((r) => r.at === row.at && r.cents === row.cents);
          if (i >= 0) write(later.filter((_, j) => j !== i));
        } catch {
          /* It stays counted: the day's limit is reached sooner, never later. */
        }
      };
    },
  };
}
