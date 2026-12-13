/**
 * Shared plumbing for the second watcher's command-line tools (canary, heartbeat, page): flag
 * parsing, key files, the pager configuration and a 0600 JSON state file. Kept free of anything
 * that prints a secret.
 */
import { appendFile, chmod, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { fileMemory, loadEnvFile, pagerFromEnv, type PageMemory, type PagerConfig } from "../lib/github-issue.js";

/** `--name value` (or `--name=value`); `fallback` when absent; throws when absent with no fallback. */
export function flag(argv: string[], name: string, fallback?: string): string {
  const eq = argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const i = argv.indexOf(`--${name}`);
  const v = i >= 0 ? argv[i + 1] : undefined;
  if (v !== undefined && !v.startsWith("--")) return v;
  if (fallback === undefined) throw new UsageError(`missing --${name}`);
  return fallback;
}

export function has(argv: string[], name: string): boolean {
  return argv.includes(`--${name}`);
}

export class UsageError extends Error {}

/**
 * A Stellar secret key from a file that only its owner can read. The key is validated and turned
 * into a Keypair; the secret itself is never echoed, not even in an error.
 */
export async function readKeyFile(path: string): Promise<Keypair> {
  const st = await stat(path);
  if ((st.mode & 0o077) !== 0) throw new UsageError(`${path} must be readable by its owner only (chmod 600)`);
  const secret = (await readFile(path, "utf8")).trim();
  if (!/^S[A-Z2-7]{55}$/.test(secret)) throw new UsageError(`${path} does not hold one Stellar secret key (S..., 56 characters)`);
  try {
    return Keypair.fromSecret(secret);
  } catch {
    throw new UsageError(`${path} holds an invalid Stellar secret key`);
  }
}

/** The pager from the process env plus an optional env file (the file wins), and its memory dir. */
export async function pagerSetup(envFile: string | undefined, stateDir: string): Promise<{ pager: PagerConfig | null; memory: PageMemory }> {
  const fileEnv = envFile ? await loadEnvFile(envFile) : {};
  return { pager: pagerFromEnv({ ...process.env, ...fileEnv }), memory: fileMemory(stateDir) };
}

export async function readJsonFile<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** Atomic write, owner-only (the canary's state holds a pending link's key). */
export async function writePrivateJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, path);
}

export async function appendLine(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await appendFile(path, `${JSON.stringify(value)}\n`, { mode: 0o640 });
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
