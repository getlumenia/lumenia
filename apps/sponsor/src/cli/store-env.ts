/**
 * The shared store's credentials for an operator CLI, from an env file (`.dev.vars`). One store serves
 * both Workers and every key in it names its network, so the same file is right for either. Only the
 * four store names are read; their values go into this process's environment and are never printed.
 */
import { readFileSync } from "node:fs";
import type { StoreAccess } from "../lib/sign-latency.js";

const STORE_NAMES = /^(KV_REST_API_URL|KV_REST_API_TOKEN|UPSTASH_REDIS_REST_URL|UPSTASH_REDIS_REST_TOKEN)$/;

/**
 * The env file named on the command line: `--store FILE`. The older name `--env-file` is still taken,
 * but Node reads that flag itself, wherever it stands: it looks the file up from the directory the
 * command was typed in (so `pnpm -C apps/sponsor ... --env-file .dev.vars` stops with "not found"
 * from the repository root) and it loads every variable in the file, the signing key included.
 */
export function storeFileArg(argv: readonly string[] = process.argv): string | undefined {
  for (const name of ["--store", "--env-file"]) {
    const i = argv.indexOf(name);
    if (i >= 0) return argv[i + 1];
  }
  return undefined;
}

/** Load the store variables from `file` (when given) into process.env. */
export function loadStoreEnv(file: string | undefined): void {
  if (!file) return;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && STORE_NAMES.test(m[1])) process.env[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
  }
  const note = localStoreNote(file);
  if (note) console.error(note);
}

/**
 * A line for an operator whose file names a store on their own machine: the stand-in the suites use.
 * No deployed Worker reads that one, and without this a tool says "fetch failed" and nothing else, or,
 * with the stand-in running, reports on a store nobody sees.
 */
export function localStoreNote(
  file: string,
  url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL ?? "",
): string | null {
  const local = /^https?:\/\/(localhost|127(\.\d+){3}|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$)/i.test(url);
  return local ? `note: ${file} names a store on this machine, not the one the deployed Workers read` : null;
}

/** The store this process can reach, or null when none is configured. */
export function storeFromEnv(): StoreAccess | null {
  const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/+$/, ""), token } : null;
}
