/**
 * The app's own program: fetched on first use at the one commit this plugin names, and compared with
 * that commit before each start. The folder keeps no `.git`: its git tree id is computed here from the
 * files as they are, so no config, hook, index or ref in there has a say, and one file more, `.pyc` or
 * ignored, is a difference like any other (judge.py writes none).
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { AppOffError } from './appclient';
import { viaFile } from '../shared/git';
import { rootsBase } from '../shared/verbs';

/** `tree` is `git rev-parse <commit>^{tree}`: another one than the commit's is never started. */
const PIN = {
  url: 'https://github.com/labspangaea/tree-web-app.git',
  commit: '5b589dff130fb6dcfaaf43f63d6912f14f30f174',
  tree: '0ecd73c300d3a83d253fa4eebbbdbb82199d94ca',
};
/** How long each git of a fetch may take. */
const GIT_MS = 120_000;
/** A fetch's own folder this old is of one that was interrupted. */
const LEFT_MS = 600_000;
const FETCHING = 'new-';
const OWNER_ONLY = 0o700;
const OWNER_RUNS = 0o100;

/** What a fetch's git gets of this environment: how to reach the network, and none of git's own. */
const KEPT = [
  'PATH',
  'TMPDIR',
  ...['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'].flatMap((n) => [n, n.toLowerCase()]),
  // The authority of a proxy that looks into TLS.
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'GIT_SSL_CAINFO',
];

const gitId = (type: string, body: Buffer) =>
  createHash('sha1')
    .update(`${type} ${String(body.length)}\0`)
    .update(body)
    .digest();

const FOLDER = '40000';
/** `path` as git's tree of its folder has it: its mode and its id. */
function entryAt(path: string): { mode: string; id: Buffer } {
  const at = lstatSync(path);
  if (at.isDirectory()) {
    const entries = readdirSync(path).map((name) => {
      const { mode, id } = entryAt(join(path, name));
      const order = Buffer.from(mode === FOLDER ? `${name}/` : name);
      return { order, line: Buffer.concat([Buffer.from(`${mode} ${name}\0`), id]) };
    });
    entries.sort((a, b) => Buffer.compare(a.order, b.order));
    return { mode: FOLDER, id: gitId('tree', Buffer.concat(entries.map((e) => e.line))) };
  }
  // The app has no symlink, and what one leads to could change after this.
  if (!at.isFile()) throw new Error(`${path} is no file`);
  const mode = at.mode & OWNER_RUNS ? '100755' : '100644';
  return { mode, id: gitId('blob', readFileSync(path)) };
}

/** Whether `dir` holds the pinned commit's files, and nothing else. */
function isPinned(dir: string): boolean {
  try {
    const { mode, id } = entryAt(dir);
    return mode === FOLDER && id.toString('hex') === PIN.tree;
  } catch {
    return false;
  }
}

function git(cwd: string, ...args: string[]): void {
  const { ran, out } = viaFile((stderr) =>
    Bun.spawnSync(['git', '-c', 'gc.auto=0', ...args], {
      cwd,
      env: {
        ...Object.fromEntries(KEPT.map((name) => [name, process.env[name]])),
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_ATTR_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
        // That of the URL above: https, also where a server sends it on.
        GIT_ALLOW_PROTOCOL: new URL(PIN.url).protocol.slice(0, -1),
        LC_ALL: 'C',
      },
      stdin: 'ignore',
      stdout: 'ignore',
      stderr,
      timeout: GIT_MS,
    }),
  );
  if (ran.exitedDueToTimeout) throw new Error(`no answer in ${String(GIT_MS)} ms`);
  if (ran.exitCode === 0) return;
  const said = out.trim().split('\n');
  const why = said.findLast((line) => /^(?:fatal|error): /.test(line)) ?? said.at(-1);
  throw new Error(why || `git ended with ${String(ran.exitCode ?? ran.signalCode)}`);
}

/** Best effort: what stays is out of the way, and the next fetch tries again. */
function remove(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // a folder in it may not be written
  }
}

/** Puts the pinned commit's files at `dir`, whole or not at all. */
function fetchTo(dir: string): void {
  const all = dirname(dir);
  mkdirSync(all, { recursive: true, mode: OWNER_ONLY });
  for (const name of readdirSync(all).filter((n) => n.startsWith(FETCHING))) {
    const made = lstatSync(join(all, name), { throwIfNoEntry: false })?.mtimeMs ?? Infinity;
    if (Date.now() - made > LEFT_MS) remove(join(all, name));
  }
  const own = mkdtempSync(join(all, FETCHING));
  try {
    const app = join(own, 'app');
    mkdirSync(app);
    git(own, 'init', '--quiet', '--bare', '--template=', 'git');
    git(join(own, 'git'), 'fetch', '--quiet', '--depth=1', '--no-tags', PIN.url, PIN.commit);
    git(join(own, 'git'), `--work-tree=${app}`, 'checkout', '--quiet', '--detach', PIN.commit);
    if (!isPinned(app)) throw new Error(`what came is not commit ${PIN.commit}`);
    if (isPinned(dir)) return; // another tw was first
    try {
      renameSync(dir, join(own, 'old'));
    } catch {
      // nothing there: the usual case
    }
    try {
      renameSync(app, dir);
    } catch (err) {
      if (!isPinned(dir)) throw err;
    }
  } finally {
    remove(own);
  }
}

/** The pinned app can't be had: no network, or no git. */
export class NoFetchError extends AppOffError {}

/** The pinned app's folder, fetched when it isn't there or was changed; a NoFetchError when it can't be. */
function pinnedApp(): string {
  const dir = join(rootsBase(), 'app', PIN.commit);
  if (isPinned(dir)) return dir;
  console.error(
    existsSync(dir)
      ? `${dir} was changed: fetching tree-web's app again`
      : `fetching tree-web's app, once, from ${PIN.url}`,
  );
  try {
    if (!Bun.which('git')) throw new Error('git is not on the PATH');
    fetchTo(dir);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new NoFetchError(
      `tree-web's app could not be fetched from ${PIN.url} (${why}): solve that, then run the command again`,
    );
  }
  return dir;
}

/** What starts the app's program. TREE_WEB_APP: a checkout of the app to run in its place, for who develops it. */
export function appProgram(): string[] {
  const own = process.env.TREE_WEB_APP && resolve(process.env.TREE_WEB_APP);
  if (own) console.error(`tree-web's app is the one at ${own} (TREE_WEB_APP), unchecked`);
  const main = join(own || pinnedApp(), 'app', 'tw.ts');
  if (own && !existsSync(main)) throw new AppOffError(`TREE_WEB_APP: there is no ${main}`);
  return startOf(main);
}

const startOf = (main: string) => [process.execPath, '--no-env-file', main];

/**
 * What starts the program of an app that runs, `main`: another version's, or a TREE_WEB_APP's. Undefined
 * when its file is gone, and for the pinned one, which starts by `appProgram` alone, checked.
 */
export const otherProgram = (main: string | undefined): string[] | undefined =>
  main && !main.includes(`/${PIN.commit}/`) && existsSync(main) ? startOf(main) : undefined;
