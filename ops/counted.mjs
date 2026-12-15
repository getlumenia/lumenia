#!/usr/bin/env node
/**
 * Run a test suite and hold it to the number of checks it is known to have.
 *
 * An exit code says that nothing failed, not that anything ran: a suite that ends half way, or whose
 * list of cases came out empty, is green as well. ops/test-counts.json keeps the number of checks of
 * every suite. A run passes when all the checks it made passed and there were at least that many.
 *
 *   node ops/counted.mjs apps/sponsor test:caps            a script of that package
 *   node ops/counted.mjs contracts/lumen-drop test         cargo test in that crate
 *   node ops/counted.mjs --write apps/sponsor test:caps    record the number, after checks were added
 *   node ops/counted.mjs --all                             every suite in the file, one after another
 *   node ops/counted.mjs --selftest                        this file's own checks, and that CI uses it
 *
 * Removing checks on purpose is a smaller number in the file, in the same commit, where a reader sees it.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const COUNTS = join(ROOT, "ops", "test-counts.json");
const readCounts = () => JSON.parse(readFileSync(COUNTS, "utf8"));
const quoted = (n) => `${n} check${n === 1 ? "" : "s"}`;

/** What a suite says about itself: how many checks passed and how many it made. Null when it says nothing. */
export function countOf(output) {
  const text = output.replace(/\u001b\[[0-9;]*m/g, "");
  // cargo: one line for each test binary of the crate
  const cargo = [...text.matchAll(/^test result: \w+\. (\d+) passed; (\d+) failed;/gm)];
  if (cargo.length > 0) {
    const passed = cargo.reduce((sum, m) => sum + Number(m[1]), 0);
    return { passed, made: cargo.reduce((sum, m) => sum + Number(m[2]), passed) };
  }
  // vitest: "Tests  3 failed | 125 passed (128)"; a skipped test was not made
  const vitest = [...text.matchAll(/^ *Tests +(.*)$/gm)].at(-1)?.[1];
  if (vitest) {
    const of = (word) => Number(new RegExp(`(\\d+) ${word}`).exec(vitest)?.[1] ?? 0);
    return { passed: of("passed"), made: of("passed") + of("failed") };
  }
  // our own suites: "... 104/104" on their last line
  const own = [...text.matchAll(/(?<![\d/.])(\d+)\/(\d+)(?![\d/])/g)].at(-1);
  return own ? { passed: Number(own[1]), made: Number(own[2]) } : null;
}

/** Null when the run is good, otherwise what is wrong with it. */
export function verdict(code, count, expected) {
  if (code !== 0) return `it ended with exit code ${code}`;
  if (!count) return "it did not say how many checks it made";
  if (count.passed !== count.made) return `${count.passed} of its ${quoted(count.made)} passed`;
  if (count.made === 0) return "it made no check at all";
  if (expected === undefined) return `it made ${quoted(count.made)} and ops/test-counts.json has no number for it (add it with --write)`;
  if (count.made < expected) return `it made ${quoted(count.made)} and ops/test-counts.json says ${expected}`;
  return null;
}

function run(dir, args) {
  const cargo = existsSync(join(ROOT, dir, "Cargo.toml"));
  const child = cargo
    ? spawn("cargo", args, { cwd: join(ROOT, dir), stdio: ["inherit", "pipe", "inherit"] })
    : spawn("pnpm", ["-C", dir, "run", ...args], { cwd: ROOT, stdio: ["inherit", "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", (chunk) => {
    out += chunk;
    process.stdout.write(chunk);
  });
  return new Promise((done) => {
    child.on("error", (e) => {
      console.error(e.message);
      done({ code: 127, out });
    });
    child.on("close", (code) => done({ code: code ?? 1, out }));
  });
}

async function suite(name, write) {
  const [dir, ...args] = name.split(" ");
  const { code, out } = await run(dir, args);
  const count = countOf(out);
  const expected = readCounts()[name];
  const wrong = verdict(code, count, write ? 0 : expected);
  if (wrong) {
    console.error(`${process.env.GITHUB_ACTIONS ? "::error::" : ""}${name}: ${wrong}`);
    return code || 1;
  }
  if (write) {
    writeFileSync(COUNTS, `${JSON.stringify({ ...readCounts(), [name]: count.made }, null, 2)}\n`);
    console.log(`${name}: ${count.made} recorded`);
  } else if (count.made > expected) {
    console.log(`${name}: ${quoted(count.made)}, ${count.made - expected} more than recorded (node ops/counted.mjs --write ${name})`);
  }
  return 0;
}

/** The lines of a workflow that start a suite, whatever starts it. */
export function suitesStarted(workflow) {
  return workflow
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => !line.startsWith("#") && !line.startsWith("- name:"))
    .filter((line) => /\bpnpm\b.*\s(test(:[\w-]+)?|fake-kv)(\s|$)|\bcargo test\b|ops\/counted\.mjs (?!--)/.test(line));
}

function selftest() {
  let passed = 0;
  const failures = [];
  const check = (name, good) => (good ? passed++ : failures.push(name));
  const says = (text, passedOf, made) => {
    const c = countOf(text);
    return c?.passed === passedOf && c.made === made;
  };
  check("our own last line", says("  ok   six a day  (6/6)\n ✅ CANARY CAP TESTS PASS (299/299)\n=====\n", 299, 299));
  check("a date, a path and a ratio with a point are not counts", countOf("2026/12/14 /a/1/2/b 0.5/1.5") === null);
  check("vitest, in colours", says("\u001b[2m Test Files \u001b[22m 14 passed (14)\n\u001b[2m      Tests \u001b[22m \u001b[1m128 passed\u001b[39m (128)\n", 128, 128));
  check("vitest with failures and skips", says("      Tests  3 failed | 2 skipped | 123 passed (128)\n", 123, 126));
  check("cargo, all test binaries of a crate", says("test result: ok. 62 passed; 0 failed; 2 ignored;\ntest result: ok. 3 passed; 0 failed; 0 ignored;\n", 65, 65));
  check("cargo with a failure", says("test result: FAILED. 61 passed; 1 failed; 2 ignored;\n", 61, 62));
  check("a suite that says nothing", countOf("done\n") === null);

  const n = (passedOf, made = passedOf) => ({ passed: passedOf, made });
  check("the recorded number passes", verdict(0, n(10), 10) === null);
  check("more than recorded passes", verdict(0, n(11), 10) === null);
  check("one fewer fails", verdict(0, n(9), 10) !== null);
  check("0 of 0 fails, recorded or not", verdict(0, n(0), 10) !== null && verdict(0, n(0), 0) !== null);
  check("a failed check fails, whatever the exit code says", verdict(0, n(9, 10), 5) !== null);
  check("an exit code fails, whatever the count says", verdict(1, n(10), 10) !== null);
  check("no count fails", verdict(0, null, 10) !== null);
  check("a suite without a number fails", verdict(0, n(10), undefined) !== null);

  const started = suitesStarted(readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8"));
  const bare = started.filter((line) => !line.includes("ops/counted.mjs "));
  check(`ci.yml starts every suite through this file${bare.length ? `: not "${bare.join('", "')}"` : ""}`, started.length >= 80 && bare.length === 0);
  const inCi = new Set(started.map((line) => line.split("ops/counted.mjs ")[1]?.trim()));
  const counts = Object.keys(readCounts());
  const dropped = counts.filter((name) => !inCi.has(name));
  check(`ci.yml runs every suite that has a number${dropped.length ? `: not ${dropped.join(", ")}` : ""}`, dropped.length === 0);
  const unknown = [...inCi].filter((name) => !counts.includes(name));
  check(`every suite in ci.yml has a number${unknown.length ? `: not ${unknown.join(", ")}` : ""}`, unknown.length === 0);

  for (const name of failures) console.error(`  ✗ ${name}`);
  console.log(`COUNTED SELF-TEST ${passed}/${passed + failures.length}`);
  return failures.length === 0 ? 0 : 1;
}

async function main(args) {
  if (args[0] === "--selftest") return selftest();
  if (args[0] === "--all") {
    const failed = [];
    for (const name of Object.keys(readCounts())) if ((await suite(name, false)) !== 0) failed.push(name);
    console.log(failed.length === 0 ? "\nevery suite passed" : `\nfailed: ${failed.join(", ")}`);
    return failed.length === 0 ? 0 : 1;
  }
  const write = args[0] === "--write";
  const name = (write ? args.slice(1) : args).join(" ");
  if (!name.includes(" ")) {
    console.error("usage: node ops/counted.mjs [--write] <directory> <script> | --all | --selftest");
    return 2;
  }
  return suite(name, write);
}

process.exitCode = await main(process.argv.slice(2));
