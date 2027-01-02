#!/usr/bin/env bun
/**
 * Runs the tests side by side: `bun run test [<file or folder>…]` (default: tests/).
 *
 * Each test file gets a process of its own, so files share nothing, and any order and any split gives the
 * same result. How many run at once is measured at the start (`howMany`), and its first line says it.
 * The plugin's repo has the same script: runs of both, at the same time, share one set of places, so
 * together they run no more files than one would.
 *
 * A file that can't run beside another has a line `// alone: <reason>`: it runs when nothing else does.
 *
 * Exit 1 when a file fails, crashes or runs no test, 2 when nothing was run, else 0.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { cpus, freemem, totalmem } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import {
  isNumber,
  recordOf,
} from '../../../plugins/tree-web/skills/tree-web/scripts/shared/narrow';

const ROOT = resolve(import.meta.dir, '..');
/** What each file took the last time, for the order of the next run. */
const TIMES = join(ROOT, 'node_modules/.cache/test-times.json');
const USAGE = 'usage: bun run test [<file or folder>…]';
const EXIT = { OK: 0, FAILED: 1, NOTHING_RUN: 2, STOPPED: 130 } as const;
/** Each test and hook; one with a limit of its own keeps it. */
const TEST_TIMEOUT_MS = 30_000;
/** Left to whoever works on the computer meanwhile. */
const LEFT_CORES = 2;
/** What one file keeps busy on average (measured in both repos: 0.65 and 0.75); the rest of its time it waits. */
const CORES_PER_FILE = 0.75;
/** What one file takes at most, with the apps and tools it starts (measured: 0.65 GB without those). */
const GB_PER_FILE = 1;
const KB_PER_GB = 1_048_576;
const BYTES_PER_GB = 1_073_741_824;
const PERCENT = 100;
const SAMPLE_MS = 500;
const POLL_MS = 50;
const MS_PER_SECOND = 1000;
const SLOWEST = 5;
/**
 * Place `k` is port PLACES + k: one process at a time can hold it, and the system frees it however that
 * process ends. Below the ports the tests use (testkit.ts).
 */
const PLACES = Number(process.env.TW_TEST_PLACES ?? '9700');

/** `shared`: someone works on it meanwhile. */
export interface Computer {
  cores: number;
  idle: number;
  freeGb: number;
  shared: boolean;
}

/** How many files may run at once on `c`, and what sets that. */
export function howMany(c: Computer): { n: number; why: string } {
  const files = (free: number) => Math.floor(free / CORES_PER_FILE);
  const limits = [
    { n: files(c.cores - (c.shared ? LEFT_CORES : 0)), why: `${String(c.cores)} processors` },
    {
      n: files(c.idle),
      why: `the processor is busy: ${c.idle.toFixed(1)} of ${String(c.cores)} free`,
    },
    { n: Math.floor(c.freeGb / GB_PER_FILE), why: `little free memory: ${c.freeGb.toFixed(1)} GB` },
  ];
  const least = limits.reduce((a, b) => (b.n < a.n ? b : a));
  return { n: Math.max(1, least.n), why: least.why };
}

/** Memory a new program can have. `freemem()` leaves out what the system gives back when asked. */
function freeGb(): number {
  if (process.platform === 'linux') {
    const kb = /^MemAvailable:\s+(\d+)/m.exec(readFileSync('/proc/meminfo', 'utf8'))?.[1];
    if (kb !== undefined) return Number(kb) / KB_PER_GB;
  }
  if (process.platform === 'darwin') {
    const p = Bun.spawnSync(['sysctl', '-n', 'kern.memorystatus_level']);
    const percent = Number(p.stdout.toString().trim());
    if (p.exitCode === 0 && percent > 0) return ((totalmem() / BYTES_PER_GB) * percent) / PERCENT;
  }
  return freemem() / BYTES_PER_GB;
}

async function computer(): Promise<Computer> {
  // Its own tests name one, as `<cores> <idle> <free GB>`: their result may not depend on what else runs.
  const named = process.env.TW_TEST_COMPUTER;
  if (named) {
    const [cores = 0, idle = 0, free = 0] = named.split(' ').map(Number);
    return { cores, idle, freeGb: free, shared: true };
  }
  const ticks = () =>
    cpus().reduce(
      (sum, { times }) => ({
        idle: sum.idle + times.idle,
        all: sum.all + times.idle + times.user + times.sys + times.nice + times.irq,
      }),
      { idle: 0, all: 0 },
    );
  const before = ticks();
  await Bun.sleep(SAMPLE_MS);
  const after = ticks();
  const cores = cpus().length;
  const idle = (cores * (after.idle - before.idle)) / Math.max(1, after.all - before.all);
  return { cores, idle, freeGb: freeGb(), shared: !process.env.CI };
}

type Place = { stop: () => void };
function take(k: number): Place | undefined {
  try {
    const held = Bun.listen({
      hostname: '127.0.0.1',
      port: PLACES + k,
      exclusive: true,
      socket: { data: () => undefined },
    });
    return { stop: () => void held.stop(true) };
  } catch {
    return undefined;
  }
}
let running = 0;
let waited = false;
/** The first of places `ks` that is free, once one is. */
async function place(ks: number[]): Promise<Place> {
  for (;;) {
    for (const k of ks) {
      const held = take(k);
      if (held) return held;
    }
    if (!running && !waited) {
      waited = true;
      console.log(
        `waiting for another run of the tests to end a file (ports from ${String(PLACES)} on)`,
      );
    }
    await Bun.sleep(POLL_MS);
  }
}

interface Ran {
  file: string;
  ok: boolean;
  tests: number;
  expectations: number;
  ms: number;
  out: string;
}
const children = new Set<Bun.Subprocess>();
async function runFile(file: string): Promise<Ran> {
  const from = Date.now();
  const p = Bun.spawn(
    [process.execPath, '--no-env-file', 'test', `--timeout=${String(TEST_TIMEOUT_MS)}`, file],
    { cwd: ROOT, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
  );
  children.add(p);
  const [code, out, err] = await Promise.all([
    p.exited,
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
  ]);
  children.delete(p);
  const count = (what: RegExp) => Number(what.exec(err)?.[1] ?? 0);
  // Bun's last line: a file whose process ended before it has not run all its tests, whatever its exit code.
  const tests = count(/^Ran (\d+) tests? across/m);
  return {
    file: relative(ROOT, file),
    ok: code === 0 && tests > 0,
    tests,
    expectations: count(/^ *(\d+) expect\(\) calls/m),
    ms: Date.now() - from,
    out: out + err,
  };
}

const seconds = (ms: number) => `${(ms / MS_PER_SECOND).toFixed(1)} s`;
function report(r: Ran) {
  const what = r.tests ? `${String(r.tests)} tests` : 'it ended before its tests did, or has none';
  if (!r.ok) console.log(r.out.trimEnd());
  console.log(`${r.ok ? '✓' : '✗'} ${r.file}: ${what}, ${seconds(r.ms)}`);
}

const isTimes = recordOf(isNumber);
function lastTimes(): Record<string, number> {
  try {
    const last: unknown = JSON.parse(readFileSync(TIMES, 'utf8'));
    return isTimes(last) ? last : {};
  } catch {
    return {}; // the first run here, or one that was cut off
  }
}
function keepTimes(ran: Ran[]): void {
  const all = { ...lastTimes(), ...Object.fromEntries(ran.map((r) => [r.file, r.ms])) };
  const there = Object.entries(all).filter(([file]) => existsSync(join(ROOT, file)));
  mkdirSync(dirname(TIMES), { recursive: true });
  writeFileSync(TIMES, JSON.stringify(Object.fromEntries(there)));
}

function testFiles(paths: string[]): string[] {
  const found = paths.flatMap((path) => {
    const full = resolve(path);
    if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) return [full];
    return [...new Bun.Glob('**/*.test.ts').scanSync(full)].map((f) => join(full, f));
  });
  // Longest first, so that none is left running alone at the end; by size where no time is known.
  const last = lastTimes();
  const size = (f: string) => statSync(f).size;
  const ms = (f: string) => last[relative(ROOT, f)] ?? Infinity;
  const longer = (a: string, b: string) => (ms(a) === ms(b) ? size(b) - size(a) : ms(b) - ms(a));
  return [...new Set(found)].sort(longer);
}

async function main(paths: string[]): Promise<number> {
  if (paths.some((a) => a.startsWith('-'))) {
    console.error(USAGE);
    return EXIT.NOTHING_RUN;
  }
  const missing = paths.filter((p) => !statSync(resolve(p), { throwIfNoEntry: false }));
  const files = missing.length ? [] : testFiles(paths.length ? paths : [join(ROOT, 'tests')]);
  if (!files.length) {
    console.error(`no test file${missing.length ? `: ${missing.join(', ')}` : ''}`);
    return EXIT.NOTHING_RUN;
  }
  const mark = (f: string) => /^\/\/ alone:(.*)$/m.exec(readFileSync(f, 'utf8'))?.[1];
  const noReason = files.filter((f) => mark(f)?.trim() === '');
  if (noReason.length) {
    console.error(`"// alone:" needs a reason beside it: ${noReason.join(', ')}`);
    return EXIT.NOTHING_RUN;
  }

  const from = Date.now();
  const { n, why } = howMany(await computer());
  console.log(`${String(files.length)} test files, ${String(n)} files at once (${why})`);
  const ran: Ran[] = [];
  const one = async (file: string) => {
    running += 1;
    const r = await runFile(file);
    running -= 1;
    ran.push(r);
    report(r);
  };
  const beside = files.filter((f) => mark(f) === undefined);
  const places = [...Array(n).keys()];
  await Promise.all(
    places.map(async () => {
      while (beside.length) {
        const held = await place(places);
        const file = beside.shift();
        if (file) await one(file);
        held.stop();
      }
    }),
  );
  const alone = files.filter((f) => mark(f) !== undefined);
  if (alone.length) {
    // In order, so that two runs that want them all can't wait for each other.
    const all: Place[] = [];
    for (let k = 0; k < Math.max(n, cpus().length); k++) all.push(await place([k]));
    for (const file of alone) await one(file);
    for (const held of all) held.stop();
  }

  keepTimes(ran);
  const sum = (of: (r: Ran) => number) => String(ran.reduce((all, r) => all + of(r), 0));
  const slowest = ran.toSorted((a, b) => b.ms - a.ms).slice(0, SLOWEST);
  console.log(`slowest: ${slowest.map((r) => `${r.file} ${seconds(r.ms)}`).join(', ')}`);
  for (const r of ran.filter((x) => !x.ok)) console.log(`failed: ${r.file}`);
  console.log(
    `${sum((r) => r.tests)} tests, ${sum((r) => r.expectations)} expectations, ${String(ran.length)} files, ${seconds(Date.now() - from)}`,
  );
  return ran.every((r) => r.ok) ? EXIT.OK : EXIT.FAILED;
}

if (import.meta.main) {
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.on(signal, () => {
      for (const p of children) p.kill();
      process.exit(EXIT.STOPPED);
    });
  process.exit(await main(process.argv.slice(2)));
}
