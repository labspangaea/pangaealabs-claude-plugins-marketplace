#!/usr/bin/env bun
/**
 * The skill's own lint: `bun --no-env-file dev/tree-web-workspace/scripts/lint.ts`.
 *
 * Runs every gate, in order, and exits 1 when any fails (0 when all pass, 2 when the tools are not
 * installed). ESLint's warnings (complexity, function length, parameter count) are a report and
 * never fail. The tools live in this workspace (`bun install` there once), never in the plugin. Test coverage is not a gate here: scripts/coverage.ts runs the
 * whole suite, which takes over a minute.
 *
 * - tsc: strict, over the plugin's scripts, tests/ and evals/ (tsconfig.json), and page.ts with the browser's types
 *   instead of Bun's (tsconfig.page.json).
 * - eslint: eslint.config.mjs (no `any`, names, the project selectors, raw strings for named
 *   constants, numbers that are not named constants outside tests, unawaited test assertions).
 * - prettier: `--check` with the repo's .prettierrc.json (found by walking up) over the files
 *   PRETTIER names, the one place the scope is written: the code and config. Not markdown (written
 *   by hand for people), what a tool writes in its own format (bun.lock, .jscpd-baseline.json) or
 *   evals/fixtures/ (coverage.ts writes coverage-baseline.json as Prettier does: it is checked).
 *   Run from the skill folder, so the repo's .prettierignore (it skips `.claude/`) does not apply.
 *   To fix a file it names: `node_modules/.bin/prettier --write <file>`.
 * - jscpd: fails on a copied block that is not in .jscpd-baseline.json. After removing a copy,
 *   shrink the baseline: `node_modules/.bin/jscpd --format typescript --baseline
 *   .jscpd-baseline.json --update-baseline scripts evals`.
 * - knip: no unused export (value or type) and no unused file (knip.json). Entries are what runs:
 *   tw.ts, lint.ts, coverage.ts, page.ts and phone.ts (the page's and the phone's bundles), the
 *   evals' runners and the tests, so an export a test imports counts as used. Used only in its own file: drop the `export`.
 *   Dependencies are not checked (the scripts run on the repo's).
 * - import cycles: between the skill's modules.
 * - file names: each path segment in lower case (`SKILL.md` is the skill format's own name).
 * - ruff: the Python helpers (ruff.toml), through `uvx`, pinned, so nothing is installed.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/** The workspace: the tools, their config, the tests and the evals. */
export const WORKSPACE = resolve(import.meta.dir, '..');
/** The repo root, where each tool runs: it holds the plugin's code and the workspace both. */
export const ROOT = resolve(WORKSPACE, '..', '..');
export const DEV = relative(ROOT, WORKSPACE);
const PLUGIN = 'plugins/tree-web';
const SCRIPTS = `${PLUGIN}/skills/tree-web/scripts`;
export const SOURCES = [SCRIPTS, `${DEV}/scripts`, `${DEV}/tests`, `${DEV}/evals`];
/** Names other tools read as written: the skill's file, and the workspace's readme. */
const UPPER = new Set(['SKILL.md', 'README.md']);
const NAME = /^\.?[a-z0-9][a-z0-9._-]*$/;
/** Windows: bun installs each tool as `<name>.exe`. */
export const bin = (name: string) =>
  join(WORKSPACE, 'node_modules', '.bin', process.platform === 'win32' ? `${name}.exe` : name);
const RUFF = 'ruff@0.14.8';
/** Prettier's scope, as globs Prettier expands itself (relative to the skill folder). */
export const PRETTIER = [
  `${SCRIPTS}/*.{ts,html}`,
  `${DEV}/{scripts,tests,evals}/**/*.{ts,js}`,
  `${DEV}/{tests,evals}/*.json`,
  `${DEV}/eslint-rules/**/*.mjs`,
  `${DEV}/*.{mjs,json}`,
  `!${DEV}/.jscpd-baseline.json`,
];

function tool(name: string, args: string[]): boolean {
  const run = Bun.spawnSync([bin(name), ...args], {
    cwd: ROOT,
    stdout: 'inherit',
    stderr: 'inherit',
  });
  return run.exitCode === 0;
}

/** Each cycle once, as `a.ts → b.ts → a.ts`; type-only imports don't count (scanImports skips them). */
export function importCycles(deps: Map<string, string[]>): string[] {
  const found: string[] = [];
  const done = new Set<string>();
  const path: string[] = [];
  const visit = (file: string) => {
    const at = path.indexOf(file);
    if (at >= 0) {
      found.push([...path.slice(at), file].join(' → '));
      return;
    }
    if (done.has(file)) return;
    path.push(file);
    for (const dep of deps.get(file) ?? []) visit(dep);
    path.pop();
    done.add(file);
  };
  for (const file of deps.keys()) visit(file);
  return found;
}

function cycles(): boolean {
  const transpiler = new Bun.Transpiler({ loader: 'ts' });
  const deps = new Map<string, string[]>();
  for (const file of new Bun.Glob(`{${SOURCES.join(',')}}/*.ts`).scanSync(ROOT)) {
    const local = transpiler
      .scanImports(readFileSync(join(ROOT, file), 'utf8').replace(/^#!.*/, ''))
      .filter((i) => i.path.startsWith('.'))
      .map((i) => relative(ROOT, resolve(ROOT, dirname(file), i.path)))
      .map((p) => (p.endsWith('.ts') ? p : `${p}.ts`));
    deps.set(file, local);
  }
  const found = importCycles(deps);
  for (const cycle of found) console.log(`import cycle: ${cycle}`);
  return found.length === 0;
}

function names(): boolean {
  const listed = Bun.spawnSync(
    ['git', 'ls-files', '--cached', '--others', '--exclude-standard', '--', PLUGIN, DEV],
    {
      cwd: ROOT,
    },
  );
  const bad = listed.stdout
    .toString()
    .split('\n')
    .filter((f) => f && f.split('/').some((seg) => !UPPER.has(seg) && !NAME.test(seg)));
  for (const f of bad) console.log(`file name not in lower case: ${f}`);
  return bad.length === 0;
}

function ruff(): boolean {
  if (!Bun.which('uvx')) {
    console.log(
      'uvx not found: install uv (https://docs.astral.sh/uv/) to lint the Python helpers',
    );
    return false;
  }
  const run = Bun.spawnSync(
    ['uvx', RUFF, 'check', '--no-cache', '--config', `${DEV}/ruff.toml`, ...SOURCES],
    {
      cwd: ROOT,
      stdout: 'inherit',
      stderr: 'inherit',
    },
  );
  return run.exitCode === 0;
}

const GATES: [string, () => boolean][] = [
  ['tsc', () => tool('tsc', ['-p', `${DEV}/tsconfig.json`])],
  ['tsc (page)', () => tool('tsc', ['-p', `${DEV}/tsconfig.page.json`])],
  ['eslint', () => tool('eslint', ['-c', `${DEV}/eslint.config.mjs`, ...SOURCES])],
  [
    'prettier',
    () => tool('prettier', ['--config', `${DEV}/.prettierrc.json`, '--check', ...PRETTIER]),
  ],
  [
    'jscpd',
    () =>
      tool('jscpd', [
        ...['--format', 'typescript', '--reporters', 'console'],
        ...['--baseline', `${DEV}/.jscpd-baseline.json`, '--fail-on-new-clones', '0'],
        ...SOURCES,
      ]),
  ],
  [
    'knip',
    () =>
      tool('knip', ['--no-progress', '-c', `${DEV}/knip.json`, '--treat-config-hints-as-errors']),
  ],
  ['import cycles', cycles],
  ['file names', names],
  ['ruff', ruff],
];

if (import.meta.main) {
  // Prettier too: a checkout installed before its gate has eslint but not it.
  if (!['eslint', 'prettier'].every((name) => existsSync(bin(name)))) {
    console.error(`lint tools not installed: run \`bun install\` in ${WORKSPACE}`);
    process.exit(2);
  }
  const failed = GATES.filter(([name, gate]) => {
    console.log(`\n── ${name}`);
    const ok = gate();
    console.log(ok ? `✓ ${name}` : `✗ ${name}`);
    return !ok;
  }).map(([name]) => name);
  console.log(failed.length ? `\n✗ lint failed: ${failed.join(', ')}` : '\n✓ lint passed');
  process.exit(failed.length ? 1 : 0);
}
