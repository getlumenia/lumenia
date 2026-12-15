/**
 * First-load self-test: what the app screens may and may not need before their first picture.
 *
 * WHY THIS IS TESTED. @stellar/stellar-sdk (with buffer, bignumber.js, the curve code and
 * hash-wasm) is about 120 KB compressed, and one import line anywhere between a screen and it is
 * enough to put all of that back in front of every screen. That had happened three times without
 * anyone choosing it: for two constant strings (lib/network.ts), for a checksum (lib/request.ts)
 * and for a menu item that clears localStorage (DisconnectButton). Nothing else fails when it
 * happens, so this does.
 *
 *   [1] reading an address without the library gives the library's answer, on good and damaged input
 *   [2] the two network passphrases written out in lib/network.ts are the library's
 *   [3] no app screen reaches the heavy packages through static imports, except the three listed
 *   [4] the functions in lib/on-demand.ts exist in the modules they name
 *
 * RUN: pnpm --filter @lumenia/web test:weight   (offline, no keys, no network)
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, Networks, StrKey } from "@stellar/stellar-sdk";
import { mainnetConfig, testnetConfig } from "./network";
import { accountKeyOf, isAccountAddress } from "./strkey";

let passed = 0;
let failed = 0;
function ok(label: string, cond: boolean, detail = "") {
  if (cond) {
    passed++;
    console.log(`  ✔ ${label}`);
  } else {
    failed++;
    console.log(`  ✗ ${label}${detail ? `\n      ${detail}` : ""}`);
  }
}

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Packages no screen may need before its first picture. */
const HEAVY = /^(@stellar\/stellar-sdk|@stellar\/js-xdr|@noble\/|buffer$|bignumber\.js|hash-wasm|near-api-js|viem|react-qr-code|three|@react-three\/)/;

/**
 * Three screens behind the second tap, whose every field check is done by the module that also
 * builds the payment. They keep their static import; nothing else may join them without a reason.
 */
const ALLOWED = new Set(["app/(app)/send-out/page.tsx", "app/(app)/add-money/convert/page.tsx", "app/(app)/add-money/base/page.tsx"]);

/** Comments out, so a package named in one is not read as an import. */
const strip = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Every module this file imports when it is loaded: type-only and dynamic imports do not count. */
function staticImports(file: string): string[] {
  const src = strip(readFileSync(file, "utf8"));
  const out: string[] = [];
  for (const m of src.matchAll(/(?:^|\n)\s*(?:import|export)\s+(type\s+)?([\s\S]*?)\s*from\s*["']([^"']+)["']/g)) {
    if (m[1]) continue;
    const named = m[2]!.match(/^\{([\s\S]*)\}$/);
    // `import { type A, type B }` is erased whole, exactly like `import type { A, B }`.
    if (named && named[1]!.split(",").map((x) => x.trim()).filter(Boolean).every((x) => x.startsWith("type "))) continue;
    out.push(m[3]!);
  }
  for (const m of src.matchAll(/(?:^|\n)\s*import\s+["']([^"']+)["']/g)) out.push(m[1]!);
  return out;
}

function locate(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? join(WEB_ROOT, spec.slice(2)) : spec.startsWith(".") ? resolve(dirname(from), spec) : null;
  if (!base) return null;
  for (const end of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
    const full = `${base.replace(/\.js$/, "")}${end}`;
    if (existsSync(full) && statSync(full).isFile()) return full;
  }
  return null;
}

/** The shortest chain of static imports from `entry` to a heavy package, or null when there is none. */
function heavyChain(entry: string): string | null {
  const cameFrom = new Map<string, string | null>([[entry, null]]);
  const queue = [entry];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (!/\.(ts|tsx)$/.test(file)) continue;
    for (const spec of staticImports(file)) {
      if (HEAVY.test(spec)) {
        const chain = [spec];
        for (let at: string | null = file; at !== null; at = cameFrom.get(at) ?? null) chain.unshift(relative(WEB_ROOT, at));
        return chain.join(" > ");
      }
      const next = locate(file, spec);
      if (next && !cameFrom.has(next)) {
        cameFrom.set(next, file);
        queue.push(next);
      }
    }
  }
  return null;
}

function screens(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) screens(full, out);
    else if (/^(page|layout|template|error|loading|not-found)\.tsx$/.test(name)) out.push(full);
  }
  return out;
}

async function main(): Promise<void> {
  console.log("\n[1] an account address, read without the library (lib/strkey.ts)");
  {
    let same = true;
    let first = "";
    const mismatch = (what: string) => {
      if (same) first = what;
      same = false;
    };
    const addresses = Array.from({ length: 400 }, () => Keypair.random().publicKey());
    for (const g of addresses) {
      const key = accountKeyOf(g);
      const theirs = new Uint8Array(StrKey.decodeEd25519PublicKey(g));
      if (!key || key.length !== 32 || !key.every((b, i) => b === theirs[i])) mismatch(g);
    }
    ok("400 random accounts: the same 32 bytes the library reads", same, first);

    same = true;
    const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let damaged = 0;
    let stillValid = 0;
    for (const g of addresses.slice(0, 60)) {
      for (let i = 0; i < g.length; i++) {
        // Every position, one wrong character: a checksum that only looked right would let one through.
        const wrong = ALPHABET[(ALPHABET.indexOf(g[i]!) + 1 + ((i * 7) % 31)) % 32]!;
        const bad = g.slice(0, i) + wrong + g.slice(i + 1);
        damaged++;
        if (isAccountAddress(bad)) stillValid++;
        if (isAccountAddress(bad) !== StrKey.isValidEd25519PublicKey(bad)) mismatch(bad);
      }
    }
    ok(`${damaged} addresses with one wrong character: the library's verdict on every one`, same, first);
    ok("  ...and not one of them reads as an account", stillValid === 0);

    const g = addresses[0]!;
    const other = [
      "", "G", g.slice(0, 55), `${g}A`, g.toLowerCase(), ` ${g}`, `${g} `, g.replace(/.$/, "="), g.replace(/^G/, "M"), g.replace(/^G/, "S"),
      Keypair.random().secret(), StrKey.encodeContract(Buffer.alloc(32, 7)), StrKey.encodePreAuthTx(Buffer.alloc(32, 7)),
      "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "0".repeat(56), "\u{1F600}".repeat(28),
    ];
    const wrongOnes = other.filter((s) => isAccountAddress(s) !== StrKey.isValidEd25519PublicKey(s));
    ok("short, long, lower case, spaced, padded, secret keys, contracts, the null account: the same verdict", wrongOnes.length === 0, wrongOnes.join(" | "));
    ok("something that is not a string is not an address", !isAccountAddress(undefined) && !isAccountAddress(null) && !isAccountAddress(5) && !isAccountAddress({}));
  }

  console.log("\n[2] the networks (lib/network.ts)");
  ok("practice money: the passphrase is the library's testnet one", testnetConfig().passphrase === Networks.TESTNET);
  {
    const src = readFileSync(join(WEB_ROOT, "lib", "network.ts"), "utf8");
    ok("real money: the passphrase is the library's public one", src.includes(`const MAINNET_PASSPHRASE = ${JSON.stringify(Networks.PUBLIC)};`) && /passphrase: MAINNET_PASSPHRASE,/.test(src));
    const live = mainnetConfig();
    ok("  ...and a build configured for real money hands out that one", live === null || live.passphrase === Networks.PUBLIC);
  }

  console.log("\n[3] what the app screens need before their first picture");
  const all = screens(join(WEB_ROOT, "app", "(app)"));
  ok("the app's screens were found", all.length >= 20, `${all.length} files`);
  const heavy = all.filter((f) => !ALLOWED.has(relative(WEB_ROOT, f))).flatMap((f) => heavyChain(f) ?? []);
  ok(`${all.length - ALLOWED.size} screens and layouts reach none of the heavy packages`, heavy.length === 0, heavy.join("\n      "));
  for (const tool of ["app/(site)/tools/link-check/page.tsx", "app/(site)/tools/verify/page.tsx"]) {
    const chain = heavyChain(join(WEB_ROOT, tool));
    ok(`  ...nor does ${tool}`, chain === null, chain ?? "");
  }
  for (const f of ALLOWED) ok(`  ...${f} is a screen that still exists (or drop it from the list)`, existsSync(join(WEB_ROOT, f)));
  for (const shared of ["lib/wallet.tsx", "lib/on-demand.ts", "components/brand/AppShell.tsx", "lib/link-return.ts", "lib/sent-senders.ts", "lib/refused-sends.ts", "lib/link-facts.ts", "lib/network.ts", "lib/request.ts"]) {
    const chain = heavyChain(join(WEB_ROOT, shared));
    ok(`  ...nor does ${shared}`, chain === null, chain ?? "");
  }

  console.log("\n[4] every function in lib/on-demand.ts is the one of the same name");
  {
    const src = strip(readFileSync(join(WEB_ROOT, "lib", "on-demand.ts"), "utf8"));
    const lines = [...src.matchAll(/export const (\w+) = later\(async \(\) => \(await import\("\.\/([\w-]+)"\)\)\.(\w+)\);/g)];
    ok("the list was read", lines.length >= 20, `${lines.length} found`);
    ok("no wrapper hands back a function of another name", lines.every((m) => m[1] === m[3]), lines.filter((m) => m[1] !== m[3]).map((m) => m[0]).join(" "));
    ok("nothing in the file is wrapped in a shape this test does not read", (src.match(/= later\(/g) ?? []).length === lines.length);
    const missing = lines.filter((m) => !new RegExp(`export (?:async )?function ${m[3]}\\(`).test(readFileSync(join(WEB_ROOT, "lib", `${m[2]}.ts`), "utf8")));
    ok("each one is a function its module exports (the compiler holds that it answers with a promise)", missing.length === 0, missing.map((m) => m[1]).join(" "));
  }

  console.log(`\n${failed === 0 ? "✅" : "❌"} APP WEIGHT SELF-TEST ${passed}/${passed + failed}\n`);
  if (failed > 0) process.exit(1);
}

void main();
