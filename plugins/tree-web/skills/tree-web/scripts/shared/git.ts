/** git in a folder, and whether a folder is a checkout: for the app and the agent part alike. */
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/** No lock on the index (a commit running at the same time must not fail), and paths are literal. */
export const GIT_ENV = {
  ...process.env,
  GIT_OPTIONAL_LOCKS: '0',
  GIT_LITERAL_PATHSPECS: '1',
  GIT_TERMINAL_PROMPT: '0',
};

/** git's own exit code outside a repository: `git`'s too when its folder is not there. */
const NO_REPO = 128;

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * What `run` writes to the file it is given. A pipe would do, but Bun's spawnSync (1.3.14, macOS) loses
 * all of what a program wrote about once in 1000 calls on a busy machine, with exit code 0: a base
 * branch was then "not known", a changed file "not changed".
 */
export function viaFile<T>(run: (fd: number) => T): { ran: T; out: string } {
  const dir = mkdtempSync(join(tmpdir(), 'tw-out-'));
  try {
    const file = join(dir, 'out');
    const fd = openSync(file, 'w');
    try {
      const ran = run(fd);
      return { ran, out: readFileSync(file, 'utf8') };
    } finally {
      closeSync(fd);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * git in `cwd`, synchronously. A `cwd` that is not there is a failed git that says so: Bun would
 * throw an ENOENT naming the command (`posix_spawn 'git'`), never the folder.
 */
export function git(
  cwd: string,
  args: string[],
  stdin?: string,
): { code: number; out: string; err: string } {
  try {
    const { ran: p, out } = viaFile((stdout) =>
      Bun.spawnSync(['git', ...args], {
        cwd,
        env: GIT_ENV,
        windowsHide: true,
        stdin: stdin === undefined ? 'ignore' : Buffer.from(stdin),
        stdout,
        stderr: 'pipe',
      }),
    );
    return { code: p.exitCode, out, err: p.stderr.toString() };
  } catch (err) {
    if (isFolder(cwd)) throw err; // no git on this machine
    return { code: NO_REPO, out: '', err: `${cwd}: no such folder` };
  }
}

/** git's stdout in `cwd`, trimmed, or null when it fails. */
export function gitOut(cwd: string, args: string[]): string | null {
  const p = git(cwd, args);
  return p.code === 0 ? p.out.trim() : null;
}

/**
 * Whether the folder at `path` is there and a git checkout: the one test of whether a session repo
 * can be used. From the files alone (no git process), so the server asks it on every poll: `.git`
 * in the folder itself (never a repo around it), and the git folder it is or names there, since a
 * worktree's `.git` outlives the clone it came from.
 */
export function isCheckout(path: string): boolean {
  const dot = join(path, '.git');
  try {
    const dir = statSync(dot).isDirectory()
      ? dot
      : resolve(path, /^gitdir: (.+)$/m.exec(readFileSync(dot, 'utf8'))?.[1] ?? '');
    return existsSync(join(dir, 'HEAD'));
  } catch {
    return false; // gone, or a folder this process may not read
  }
}
