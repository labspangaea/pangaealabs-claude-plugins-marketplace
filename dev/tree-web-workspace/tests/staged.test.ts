/** The pre-commit and commit-msg hooks, through real commits in a small repo with this one's config. */
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEV, ROOT, SOURCES } from '../scripts/lint';
import { lintStaged } from '../scripts/staged';

const HOOKS = 'dev/privacy-check/hooks';
const CODE = `${SOURCES[0] ?? ''}/crew.ts`;
const GOOD = "export const crew = { a: 1, b: 'two' };\n";
const UGLY = 'export const crew = {a:1,   b:"two"}\n';
const ANY = 'export const crew: any = 1;\n';

let top = '';
let repo = '';
let env: Record<string, string | undefined> = {};

const git = (...args: string[]) => {
  const p = Bun.spawnSync(['git', ...args], { cwd: repo, env });
  return { ok: p.success, out: p.stdout.toString(), err: p.stderr.toString() };
};
const put = (file: string, text: string) => {
  writeFileSync(join(repo, file), text);
};
const commit = (message = 'crew') => git('commit', '-qm', message);

beforeAll(() => {
  top = realpathSync(mkdtempSync(join(tmpdir(), 'tw-hooks-')));
  const stubs = join(top, 'bin');
  mkdirSync(stubs);
  mkdirSync(join(top, 'words'));
  writeFileSync(join(top, 'words', 'denylist.txt'), 'zorblat\n');
  writeFileSync(join(stubs, 'gitleaks'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(stubs, 'gitleaks'), 0o755);
  env = {
    ...process.env,
    PATH: `${stubs}:${process.env.PATH ?? ''}`,
    PRIVACY_CHECK_DIR: join(top, 'words'),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    ...{ GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com' },
    ...{ GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' },
  };
});

beforeEach(() => {
  repo = mkdtempSync(join(top, 'repo-'));
  for (const part of [
    'dev/privacy-check',
    ...['scripts', 'eslint-rules', 'eslint.config.mjs', '.prettierrc.json'].map(
      (f) => `${DEV}/${f}`,
    ),
    ...['tsconfig.json', 'tsconfig.page.json'].map((f) => `${DEV}/${f}`),
  ])
    cpSync(join(ROOT, part), join(repo, part), {
      recursive: true,
      filter: (from) => !from.endsWith('__pycache__'),
    });
  symlinkSync(join(ROOT, DEV, 'node_modules'), join(repo, DEV, 'node_modules'));
  mkdirSync(join(repo, SOURCES[0] ?? ''), { recursive: true });
  put(CODE, GOOD);
  put('.gitignore', 'node_modules\n__pycache__\n');
  git('init', '-q');
  git('add', '-A');
  expect(commit('base').ok).toBe(true);
  git('config', 'core.hooksPath', HOOKS);
});

afterAll(() => {
  rmSync(top, { recursive: true, force: true });
});

test('a badly formatted file is fixed in the same commit', () => {
  put(CODE, UGLY.replace('two', 'three'));
  git('add', '-A');
  expect(commit()).toMatchObject({ ok: true });
  expect(git('show', `HEAD:${CODE}`).out).toBe(GOOD.replace('two', 'three'));
  expect(git('status', '--porcelain').out).toBe('');
});

test('an ESLint error stops the commit', () => {
  put(CODE, ANY);
  git('add', '-A');
  const { ok, err } = commit();
  expect(ok).toBe(false);
  expect(err).toContain('no-explicit-any');
});

test('a partly staged file is checked as staged, and never rewritten', () => {
  put(CODE, UGLY);
  git('add', '-A');
  put(CODE, `${UGLY}// not yet\n`);
  const { ok, err } = commit();
  expect(ok).toBe(false);
  expect(err).toContain('only partly staged');
  expect(readFileSync(join(repo, CODE), 'utf8')).toBe(`${UGLY}// not yet\n`);

  put(CODE, GOOD.replace('two', 'three'));
  git('add', '-A');
  put(CODE, ANY); // the unstaged part is nobody's business yet
  expect(commit()).toMatchObject({ ok: true });
  expect(readFileSync(join(repo, CODE), 'utf8')).toBe(ANY);
});

test('a private word stops the commit, also one in a file the style check fixed', () => {
  put(CODE, UGLY.replace('two', 'Zorblat'));
  git('add', '-A');
  const { ok, err } = commit();
  expect(ok).toBe(false);
  expect(err).toContain('"Zorblat"');
});

test('without the tools the style is skipped, and the privacy check is not', () => {
  rmSync(join(repo, DEV, 'node_modules'));
  put(CODE, UGLY);
  git('add', '-A');
  const plain = commit();
  expect(plain.ok).toBe(true);
  expect(plain.err).toContain('style not checked');
  put(CODE, UGLY.replace('two', 'zorblat'));
  git('add', '-A');
  expect(commit().ok).toBe(false);
});

test('attribution lines are refused in a commit message, and words about them are not', () => {
  for (const line of [
    'Co-Authored-By: A <a@example.com>',
    'co-authored-by: A <a@example.com>',
    'Claude-Session: 1',
    '🤖 Generated with [Claude Code](https://example.com)',
  ]) {
    const { ok, err } = git('commit', '-q', '--allow-empty', '-m', 'crew', '-m', line);
    expect({ line, ok }).toEqual({ line, ok: false });
    expect(err).toContain('remove the Co-Authored-By');
  }
  expect(git('commit', '-q', '--allow-empty', '-m', 'refuse Co-Authored-By: lines').ok).toBe(true);
});

test('a push from a branch without the check still runs it, with the hooks of another checkout', () => {
  const bare = join(top, 'bare.git');
  Bun.spawnSync(['git', 'init', '-q', '--bare', bare], { env });
  git('config', 'core.hooksPath', join(ROOT, HOOKS));
  git('rm', '-rq', 'dev/privacy-check');
  expect(commit('without it').ok).toBe(true);
  expect(git('push', '-q', bare, 'HEAD:refs/heads/one')).toMatchObject({ ok: true });
  git('-c', 'core.hooksPath=/dev/null', 'commit', '-q', '--allow-empty', '-m', 'for Zorblat');
  const { ok, err } = git('push', '-q', bare, 'HEAD:refs/heads/two');
  expect(ok).toBe(false);
  expect(err).toContain('"Zorblat"');
});

test('lintStaged: nothing of tree-web staged is nothing to do; a broken git is no pass', () => {
  put('notes.md', 'x\n');
  git('add', '-A');
  expect(lintStaged(repo)).toBe(true);
  put(CODE, UGLY);
  git('add', '-A');
  expect(lintStaged(repo)).toBe(true);
  expect(git('show', `:${CODE}`).out).toBe(GOOD);
  put(CODE, UGLY);
  git('add', '-A');
  put(CODE, GOOD);
  expect(lintStaged(repo)).toBe(false);
  expect(() => lintStaged(join(top, 'words'))).toThrow('git diff');
});
