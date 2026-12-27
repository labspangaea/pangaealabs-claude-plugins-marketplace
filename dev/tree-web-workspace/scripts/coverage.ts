#!/usr/bin/env bun
/**
 * Test coverage of the skill's own code may not drop, per file:
 * `bun --no-env-file dev/tree-web-workspace/scripts/coverage.ts [--update]`, from the
 * repo root.
 *
 * Runs the skill's tests once with coverage (`bun test --coverage --coverage-reporter=lcov` into a
 * temporary dir, from the repo root) and compares each source file's line % and function % with
 * coverage-baseline.json, both rounded down to 0.1. A source file is one the lcov lists (a test
 * loads it) under the skill folder, not a test and not in node_modules: page.ts (bundled for the
 * browser, checked by evals/page_checks.js) and the evals' runners are loaded by no test, so they
 * are not measured. Bun's lcov has no per-function records (FN, FNDA), only each file's totals
 * (FNF, FNH): the function % comes from those, and a file without them is compared on lines only.
 *
 * Exit 1 when the tests fail (nothing is compared: a failed test leaves code unrun; when a test only
 * ran out of time on a busy machine, run it again), when a file's line or function % is more than
 * ALLOWED_DROP points below its baseline, when a file has no baseline entry (a new file goes in on
 * purpose, with --update) or when a baseline file is no longer measured (removed, or no test loads
 * it). Exit 2 for a usage error, else 0. It prints each file against its baseline, the failures,
 * the overall totals and how long the run took.
 *
 * `--update` rewrites the baseline from this run, when the tests pass: after coverage rises, or
 * when a file is added or removed on purpose. Its diff is reviewed like code.
 *
 * Not a lint gate: lint runs on every commit and takes seconds, this is the whole suite (over a
 * minute). With coverage on a busy machine, the hooks that start a server ran past bun's 5 s, so
 * each test and hook gets TEST_TIMEOUT_MS here (a test with its own timeout keeps it).
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import {
  isNumber,
  isShape,
  opt,
  recordOf,
} from '../../../plugins/tree-web/skills/tree-web/scripts/narrow';
import { MS_PER_SECOND } from '../../../plugins/tree-web/skills/tree-web/scripts/wire';

/** The workspace: the tests and the baseline. */
const WORKSPACE = resolve(import.meta.dir, '..');
/** The repo root: the tests run from there. */
const ROOT = resolve(WORKSPACE, '..', '..');
/** What is measured: the plugin's skill, and this folder's own code. */
const SKILL = join(ROOT, 'plugins', 'tree-web', 'skills', 'tree-web');
const BASELINE = join(WORKSPACE, 'coverage-baseline.json');
const USAGE = 'usage: coverage.ts [--update]';
const UPDATE = '--update';
/** How many percentage points a file's line or function % may fall below its baseline. */
const ALLOWED_DROP = 0.5;
const PERCENT = 100;
/** Percentages are kept to 0.1, rounded down. */
const TENTHS = 10;
const TEST_TIMEOUT_SECONDS = 20;
const TEST_TIMEOUT_MS = TEST_TIMEOUT_SECONDS * MS_PER_SECOND;

/** The lcov records read (tags of lcov's tracefile format); the others are skipped. */
const LCOV = {
  FILE: 'SF',
  LINE: 'DA',
  LINES_FOUND: 'LF',
  LINES_HIT: 'LH',
  FUNCTIONS_FOUND: 'FNF',
  FUNCTIONS_HIT: 'FNH',
  END: 'end_of_record',
} as const;

const METRIC = { LINES: 'lines', FUNCTIONS: 'functions' } as const;
type Metric = (typeof METRIC)[keyof typeof METRIC];
const METRICS = Object.values(METRIC);

/** Why a file fails: below its baseline, not in it, or in it but no longer measured. */
const FINDING = { DROPPED: 'dropped', NEW: 'new', GONE: 'gone' } as const;
type Kind = (typeof FINDING)[keyof typeof FINDING];

interface Counts {
  found: number;
  hit: number;
}
/** One lcov record: a file's lines, and its functions when the lcov counts them. */
interface LcovFile {
  file: string;
  lines: Counts;
  functions?: Counts;
}
interface Percents {
  lines: number;
  functions?: number;
}
/** Each file's percentages by its path in the skill folder (`scripts/tw.ts`): the baseline. */
type Coverage = Record<string, Percents>;
interface Finding {
  file: string;
  kind: Kind;
  metric?: Metric;
  baseline?: number;
  now?: number;
}

const isCoverage = recordOf(isShape<Percents>({ lines: isNumber, functions: opt(isNumber) }));

/** Each file's record of an lcov text: LF/LH (else its DA lines counted), FNF/FNH when present. */
export function parseLcov(text: string): LcovFile[] {
  const files: LcovFile[] = [];
  let file = '';
  let tags = new Map<string, number>();
  let lines: Counts = { found: 0, hit: 0 };
  for (const line of text.split('\n')) {
    const colon = line.indexOf(':');
    const tag = colon < 0 ? line.trim() : line.slice(0, colon);
    const value = line.slice(colon + 1);
    switch (tag) {
      case LCOV.FILE:
        file = value;
        tags = new Map();
        lines = { found: 0, hit: 0 };
        break;
      case LCOV.LINE:
        lines.found++;
        if (Number(value.split(',')[1]) > 0) lines.hit++;
        break;
      case LCOV.LINES_FOUND:
      case LCOV.LINES_HIT:
      case LCOV.FUNCTIONS_FOUND:
      case LCOV.FUNCTIONS_HIT:
        tags.set(tag, Number(value));
        break;
      case LCOV.END:
        if (file) files.push(toLcovFile(file, tags, lines));
        file = '';
        break;
    }
  }
  return files;
}

function toLcovFile(file: string, tags: Map<string, number>, lines: Counts): LcovFile {
  const counts = (found: string, hit: string): Counts | undefined => {
    const f = tags.get(found);
    const h = tags.get(hit);
    return f === undefined || h === undefined ? undefined : { found: f, hit: h };
  };
  const functions = counts(LCOV.FUNCTIONS_FOUND, LCOV.FUNCTIONS_HIT);
  return {
    file,
    lines: counts(LCOV.LINES_FOUND, LCOV.LINES_HIT) ?? lines,
    ...(functions && { functions }),
  };
}

/**
 * The source files among lcov records whose paths are relative to `root`: under `skill`, not a test
 * and not in node_modules, each renamed to its path in the skill folder.
 */
export function sources(files: LcovFile[], root: string, skill: string): LcovFile[] {
  return files
    .map((f) => ({ ...f, file: relative(skill, resolve(root, f.file)) }))
    .filter(
      ({ file }) =>
        !file.startsWith('..') &&
        !isAbsolute(file) &&
        !file.split('/').includes('node_modules') &&
        !file.includes('/vendor/') &&
        !/\.(?:test|suite)\.ts$/.test(file),
    );
}

const percentOf = ({ found, hit }: Counts): number =>
  found === 0 ? PERCENT : Math.floor((hit * PERCENT * TENTHS) / found) / TENTHS;

/** Each file's line % and function % (rounded down to 0.1), by file, sorted. */
export function percentsOf(files: LcovFile[]): Coverage {
  const sorted = [...files].sort((a, b) => a.file.localeCompare(b.file));
  return Object.fromEntries(
    sorted.map(({ file, lines, functions }) => [
      file,
      { lines: percentOf(lines), ...(functions && { functions: percentOf(functions) }) },
    ]),
  );
}

/**
 * What fails against the baseline: a line or function % more than ALLOWED_DROP points below it, a
 * file it has no entry for, an entry no file measures any more. A metric one side lacks is skipped.
 */
export function compare(baseline: Coverage, now: Coverage): Finding[] {
  const found: Finding[] = Object.keys(baseline)
    .filter((file) => !Object.hasOwn(now, file))
    .map((file) => ({ file, kind: FINDING.GONE }));
  for (const [file, is] of Object.entries(now)) {
    const was = baseline[file];
    if (!was) {
      found.push({ file, kind: FINDING.NEW });
      continue;
    }
    for (const metric of METRICS) {
      const before = was[metric];
      const after = is[metric];
      if (before === undefined || after === undefined) continue;
      if (Math.round((before - after) * TENTHS) > ALLOWED_DROP * TENTHS)
        found.push({ file, kind: FINDING.DROPPED, metric, baseline: before, now: after });
    }
  }
  return found.sort((a, b) => a.file.localeCompare(b.file));
}

const pct = (n: number | undefined): string => (n === undefined ? '–' : n.toFixed(1));

function table(rows: string[][]): string {
  const widths = (rows[0] ?? []).map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  return rows
    .map((r) =>
      r
        .map((cell, i) => cell.padEnd(widths[i] ?? 0))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

function total(files: LcovFile[], metric: Metric): string {
  const sum = (key: keyof Counts) => files.reduce((n, f) => n + (f[metric]?.[key] ?? 0), 0);
  const counts = { found: sum('found'), hit: sum('hit') };
  return `${metric} ${counts.hit}/${counts.found} (${pct(percentOf(counts))}%)`;
}

const MARK: Record<Kind, string> = {
  [FINDING.DROPPED]: `✗ more than ${ALLOWED_DROP} below`,
  [FINDING.NEW]: '✗ no baseline entry: --update',
  [FINDING.GONE]: '✗ not measured: removed? --update',
};

function report(baseline: Coverage, now: Coverage, findings: Finding[]): void {
  const marks = new Map<string, string>();
  for (const f of findings) marks.set(f.file, MARK[f.kind]);
  const files = [...new Set([...Object.keys(now), ...Object.keys(baseline)])].sort();
  const header = ['file', 'lines %', 'baseline', 'functions %', 'baseline', ''];
  const rows = files.map((file) => [
    file,
    pct(now[file]?.lines),
    pct(baseline[file]?.lines),
    pct(now[file]?.functions),
    pct(baseline[file]?.functions),
    marks.get(file) ?? '',
  ]);
  console.log(`\n${table([header, ...rows])}`);
  const drops = findings.filter((f) => f.kind === FINDING.DROPPED);
  if (!drops.length) return;
  console.log(`\n✗ dropped more than ${ALLOWED_DROP} points:`);
  const dropRows = drops.map((d) => [
    d.file,
    d.metric ?? '',
    pct(d.baseline),
    pct(d.now),
    pct((d.now ?? 0) - (d.baseline ?? 0)),
  ]);
  console.log(table([['file', 'metric', 'baseline', 'now', 'change'], ...dropRows]));
}

function readBaseline(): Coverage {
  if (!existsSync(BASELINE)) return {};
  const parsed: unknown = JSON.parse(readFileSync(BASELINE, 'utf8'));
  if (!isCoverage(parsed))
    throw new Error(`${BASELINE}: not { "<file>": { "lines": n, "functions"?: n } }`);
  return parsed;
}

function main(args: string[]): number {
  const update = args.includes(UPDATE);
  if (args.some((a) => a !== UPDATE)) {
    console.error(USAGE);
    return 2;
  }
  const baseline = readBaseline();
  const started = performance.now();
  const dir = mkdtempSync(join(tmpdir(), 'tw-coverage-'));
  try {
    const tests = Bun.spawnSync(
      [
        ...[process.execPath, '--no-env-file', 'test', `--timeout=${TEST_TIMEOUT_MS}`],
        ...['--coverage', '--coverage-reporter=lcov', `--coverage-dir=${dir}`],
        `./${relative(ROOT, join(WORKSPACE, 'tests'))}/`,
      ],
      { cwd: ROOT, stdout: 'inherit', stderr: 'inherit' },
    );
    const seconds = Math.round((performance.now() - started) / MS_PER_SECOND);
    const lcov = join(dir, 'lcov.info');
    if (tests.exitCode !== 0 || !existsSync(lcov)) {
      console.log(
        `\n✗ the tests failed (exit ${tests.exitCode}, ${seconds} s): no coverage compared. ` +
          'A test that only ran out of time on a busy machine (uptime)? Run it again.',
      );
      return 1;
    }
    const records = parseLcov(readFileSync(lcov, 'utf8'));
    const files = [SKILL, WORKSPACE].flatMap((dir) => sources(records, ROOT, dir));
    const now = percentsOf(files);
    const findings = update ? [] : compare(baseline, now);
    report(baseline, now, findings);
    console.log(
      `\noverall: ${total(files, METRIC.LINES)}, ${total(files, METRIC.FUNCTIONS)}; ` +
        `${files.length} files, tests with coverage in ${seconds} s`,
    );
    if (update) {
      writeFileSync(BASELINE, `${JSON.stringify(now, null, 2)}\n`);
      console.log(`✓ baseline written: ${relative(ROOT, BASELINE)}`);
      return 0;
    }
    if (findings.length) {
      console.log(`✗ coverage dropped: ${[...new Set(findings.map((f) => f.file))].join(', ')}`);
      return 1;
    }
    console.log(`✓ coverage held: no file more than ${ALLOWED_DROP} points below its baseline`);
    return 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
