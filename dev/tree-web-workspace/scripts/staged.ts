#!/usr/bin/env bun
/**
 * Lints and formats what is staged, for the pre-commit hook (dev/privacy-check/hooks/pre-commit):
 * `eslint --fix` and `prettier --write` on tree-web's staged files, with the fixes added to the
 * commit. Exits 1 when an ESLint error is left, 2 when the tools are not installed.
 *
 * A file that is only partly staged is checked as staged and never rewritten: a fix would take the
 * unstaged part into the commit. The scope is lint.ts's, which stays the whole check.
 */
import { existsSync } from 'node:fs';
import { DEV, PRETTIER, ROOT, SOURCES, WORKSPACE, bin } from './lint';

const formats = PRETTIER.filter((g) => !g.startsWith('!')).map((g) => new Bun.Glob(g));
const skips = PRETTIER.filter((g) => g.startsWith('!')).map((g) => g.slice(1));
const isFormatted = (file: string) =>
  !skips.includes(file) && formats.some((glob) => glob.match(file));
const isLinted = (file: string) =>
  file.endsWith('.ts') && SOURCES.some((dir) => file.startsWith(`${dir}/`));

/** What `cmd` prints; throws when it fails, so a broken git never passes for "nothing staged". */
function read(root: string, cmd: string[]): Buffer {
  const run = Bun.spawnSync(cmd, { cwd: root });
  if (!run.success) throw new Error(`${cmd.join(' ')}: ${run.stderr.toString().trim()}`);
  return run.stdout;
}

const listed = (root: string, args: string[]) =>
  read(root, ['git', 'diff', '--name-only', '-z', '--no-renames', ...args])
    .toString()
    .split('\0')
    .filter(Boolean);

/** Whether tool `name` accepts; `stdin`: a file's staged content, else it reads the files named. */
function passes(root: string, name: string, args: string[], stdin?: Buffer): boolean {
  const run = Bun.spawnSync([bin(name), ...args], {
    cwd: root,
    stdin,
    stderr: 'inherit',
    // Else typescript-eslint reads the file from the disk, and not the staged content on stdin.
    env: { ...process.env, TSESTREE_SINGLE_RUN: 'false' },
  });
  // Prettier names each file it wrote, and with --check on stdin says only "(stdin)".
  if (!run.success) process.stderr.write(run.stdout);
  return run.success;
}

/** Lints and formats what is staged in `root`; whether the commit may go on. */
export function lintStaged(root: string): boolean {
  const staged = listed(root, ['--cached', '--diff-filter=ACM']);
  const unstaged = new Set(listed(root, []));
  const eslint = ['-c', `${DEV}/eslint.config.mjs`, '--quiet', '--no-warn-ignored'];
  const prettier = ['--config', `${DEV}/.prettierrc.json`];
  let ok = true;

  const whole = staged.filter((f) => !unstaged.has(f));
  const lint = whole.filter(isLinted);
  const format = whole.filter(isFormatted);
  if (lint.length) ok = passes(root, 'eslint', [...eslint, '--fix', ...lint]);
  if (format.length) ok = passes(root, 'prettier', [...prettier, '--write', ...format]) && ok;
  const fixed = new Set(listed(root, []));
  const touched = whole.filter((f) => fixed.has(f));
  if (touched.length) {
    read(root, ['git', 'add', '--', ...touched]);
    console.log(`fixed and staged: ${touched.join(', ')}`);
  }

  for (const file of staged.filter((f) => unstaged.has(f))) {
    const content = read(root, ['git', 'show', `:${file}`]);
    const linted =
      !isLinted(file) ||
      passes(root, 'eslint', [...eslint, '--stdin', '--stdin-filename', file], content);
    const formatted =
      !isFormatted(file) ||
      passes(root, 'prettier', [...prettier, '--check', '--stdin-filepath', file], content);
    if (linted && formatted) continue;
    ok = false;
    console.error(
      `${file} is only partly staged, so it was not fixed here: stage all of it, or fix it`,
    );
  }
  return ok;
}

if (import.meta.main) {
  if (!['eslint', 'prettier'].every((name) => existsSync(bin(name)))) {
    console.error(`style not checked: run \`bun install\` in ${WORKSPACE}`);
    process.exit(2);
  }
  process.exit(lintStaged(ROOT) ? 0 : 1);
}
