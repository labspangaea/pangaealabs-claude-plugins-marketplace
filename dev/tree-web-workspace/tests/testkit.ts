/**
 * What the tests share (tw.test.ts, store.test.ts): temporary folders, a quiet git, files written
 * in one call, and the flow tree they render and decide.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { APP, APP_DIR } from './app.suite';
import { viaFile } from '../../../plugins/tree-web/skills/tree-web/scripts/shared/git';

// None of the git settings of who runs the tests: an `insteadOf` there would send a test's push to the
// real host.
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';
// Nor the conversation of who runs them: each `tw` would go on a session with it (live.test.ts has that).
delete process.env.CLAUDE_CODE_SESSION_ID;
delete process.env.CLAUDE_PID;
delete process.env.CLAUDE_CODE_SESSION_ATTENDED;
/** Nothing listens there, and nothing may: `tw` can start no app on it, nor reach the user's. */
export const NO_PORT = '2';
process.env.TREE_WEB_PORT = NO_PORT;
// Nor its gh or glab, which would ask a host: stand-ins (bin/) for whatever a test starts. By name too:
// Bun looks for a program on the PATH this process began with.
const STAND_INS = join(import.meta.dir, 'bin');
process.env.PATH = `${STAND_INS}:${process.env.PATH ?? ''}`;
process.env.TREE_WEB_GH ??= join(STAND_INS, 'gh');
process.env.TREE_WEB_GLAB ??= join(STAND_INS, 'glab');

// Also for a `tw` that starts the app by itself: none is fetched (fetch.test.ts has the fetch).
process.env.TREE_WEB_APP = APP_DIR;
/** What a `tw` wrote to stderr, without the line that says so. */
export const saidOf = (stderr: string) =>
  stderr.replace(/^tree-web's app is the one at .*\n/gm, '');

export type Env = Record<string, string | undefined>;
export const APP_WAIT_MS = 15_000;
const APP_POLL_MS = 10;
/** The app in a process of its own with all of `env`, on its port or a free one, until `stop`. `asked`: for the error. */
export function startApp(env: Env, asked: string, waitMs = APP_WAIT_MS) {
  const dir = mkdtempSync(join(tmpdir(), 'tw-app-'));
  const out = join(dir, 'out');
  const p = Bun.spawn([process.execPath, '--no-env-file', APP, 'serve'], {
    env: { ...env, TREE_WEB_LAN_PORT: '0', TREE_WEB_SETUP_PORT: '0' },
    stdin: 'ignore',
    stdout: Bun.file(out),
    stderr: Bun.file(out),
  });
  const said = () => (existsSync(out) ? readFileSync(out, 'utf8') : '');
  const stop = () => {
    p.kill('SIGKILL');
    // Its port is free once it is gone; `p.exited` needs a turn of the event loop.
    while (
      Bun.spawnSync(['ps', '-o', 'stat=', '-p', String(p.pid)], { env })
        .stdout.toString()
        .match(/^[^Z\s]/)
    )
      Bun.sleepSync(APP_POLL_MS);
    rmSync(dir, { recursive: true, force: true });
  };
  const until = Date.now() + waitMs;
  while (p.exitCode === null && Date.now() < until) {
    const port = /^tree-web on http:\/\/[^:]+:(\d+)/m.exec(said())?.[1];
    if (port !== undefined) return { port, stop };
    Bun.sleepSync(APP_POLL_MS);
  }
  const why = said();
  stop();
  throw new Error(`no app for ${asked}: ${why}`);
}

/** The app of each root the tests' `tw` asks: its environment, its port and how it is stopped. */
const apps = new Map<string, { env: string; port: string; stop: () => void }>();
/**
 * `env` with the port of an app on `root`, in a process of its own with all of `env` (its stubs): the
 * one that runs, or a new one when the environment is another. `asked`: what needs it, for the error.
 */
export function runApp(root: string, env: Env, waitMs: number, asked: string): Env {
  const wanted = JSON.stringify(env);
  const running = apps.get(root);
  if (running?.env === wanted) return { ...env, TREE_WEB_PORT: running.port };
  running?.stop();
  // The same port again: a step that runs meanwhile goes on reporting there.
  const at = running?.port ?? freePort();
  const { port, stop } = startApp({ ...env, TREE_WEB_PORT: at }, asked, waitMs);
  apps.set(root, {
    ...{ env: wanted, port },
    stop: () => {
      stop();
      apps.delete(root);
    },
  });
  return { ...env, TREE_WEB_PORT: port };
}

/** Stops the app that a `tw` started by itself under `dir`: no test has its process. */
function stopLeft(dir: string): void {
  if (!existsSync(dir)) return;
  const left = readdirSync(dir, { recursive: true, encoding: 'utf8' });
  for (const file of left.filter((name) => basename(name) === 'server.pid')) {
    const pid = Number(readFileSync(join(dir, file), 'utf8'));
    if (!(pid > 0)) continue;
    const { stdout } = Bun.spawnSync(['ps', '-ww', '-o', 'command=', '-p', String(pid)]);
    // The pid may be another program's by now.
    if (/ --no-env-file \/.*\/tw\.ts serve$/.test(stdout.toString().trim()))
      process.kill(pid, 'SIGKILL');
  }
}

/** `temp(prefix)` makes a folder under the OS's temp folder; `clean()` (in `afterAll`) removes them. */
export function tempDirs(): { temp: (prefix: string) => string; clean: () => void } {
  const made: string[] = [];
  return {
    temp: (prefix) => {
      const dir = mkdtempSync(join(tmpdir(), prefix));
      made.push(dir);
      return dir;
    },
    clean: () => {
      for (const [root, app] of apps) if (made.some((dir) => root.startsWith(dir))) app.stop();
      made.forEach(stopLeft);
      for (const dir of made) rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * Below the ports a system gives out by itself (macOS: from 49152, Linux: from 32768): while a test's app
 * is away for a moment, no other program's connection takes its port. Above tree-web's own.
 */
const PORTS = { first: 10_000, last: 32_767 };
/** One file per port a test process of now was given, with its pid. */
const TAKEN = join(tmpdir(), 'tw-test-ports');
/** Its process is over. */
const isGone = (file: string) => {
  try {
    const pid = Number(readFileSync(file, 'utf8')) || process.pid;
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};

/** A port that is free now, and that no other test of now was given. */
export function freePort(): string {
  mkdirSync(TAKEN, { recursive: true });
  for (const file of readdirSync(TAKEN).map((name) => join(TAKEN, name)))
    if (isGone(file)) rmSync(file, { force: true });
  for (;;) {
    const port = PORTS.first + Math.floor(Math.random() * (PORTS.last - PORTS.first + 1));
    const file = join(TAKEN, String(port));
    try {
      writeFileSync(file, String(process.pid), { flag: 'wx' });
      Bun.listen({ hostname: '127.0.0.1', port, socket: { data: () => undefined } }).stop(true);
      return String(port);
    } catch {
      // Another test's, or another program's.
    }
  }
}

/** The command on the last line of `text`. */
export const commandIn = (text: string) => text.trimEnd().split('\n').at(-1) ?? '';

/** What the CLI printed, with each command of this checkout's launchers as `tw` (verbs.test.ts runs them). */
export const asTw = (text: string) =>
  text.replaceAll(
    /(?:TREE_WEB_(?:ROOT|PORT|PROFILE)=(?:'[^']*'|\S+) )*\S+\/(?:tree-web\/tw|app\/tree-web) (?=\w)/g,
    'tw ',
  );

/** git in `dir` with a throwaway identity, no signing and no hooks; its stdout, or a throw. */
export function git(dir: string, ...args: string[]): string {
  const quiet = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false'];
  const all = ['git', ...quiet, '-c', 'core.hooksPath=/dev/null', ...args];
  const { ran, out } = viaFile((stdout) =>
    Bun.spawnSync(all, { cwd: dir, stdout, stderr: 'pipe' }),
  );
  if (ran.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${ran.stderr.toString()}`);
  return out.trim();
}

/** Each of `files` (path relative to `dir` → content), with its folders. */
export function write(dir: string, files: Record<string, string | Uint8Array>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

/** A commit of `files` in the repo at `dir` (null: deleted), by its id. */
export function commitOf(dir: string, files: Record<string, string | null>): string {
  for (const [path, text] of Object.entries(files))
    if (text === null) git(dir, 'rm', '-q', path);
    else write(dir, { [path]: text });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'x', '--allow-empty');
  return git(dir, 'rev-parse', 'HEAD');
}

/** A flow tree on src/a.ts with one question: a blocks Crew (recommended), b allows it. */
export const tree = () => ({
  kind: 'flow',
  title: 'GET /x',
  issue: 7,
  repo: 'app',
  nodes: [
    {
      id: 'route',
      label: 'Route',
      at: { file: 'src/a.ts', find: 'MARKER' },
      children: [
        {
          id: 'guard',
          label: 'guard',
          values: [{ who: 'Crew', now: '200', to: '403' }],
          ask: ['q1'],
        },
      ],
    },
  ],
  questions: [
    {
      id: 'q1',
      level: 'route → guard',
      text: 'Block Crew?',
      options: [
        {
          id: 'a',
          label: 'Block',
          recommended: true,
          apply: [{ node: 'guard', set: { keep: 'x' } }],
        },
        {
          id: 'b',
          label: 'Allow',
          apply: [{ node: 'guard', set: { values: [{ who: 'Crew', now: '200' }] } }],
        },
      ],
    },
  ],
});

/** Made-up secrets, put together here so that no file holds one a secret scanner would report. */
export const FAKE_PAT = ['glpat', 'abcdefghijklmnopqrstu'].join('-');
export const STUB_SECRET = ['STUB', 'SECRET', '123456'].join('-');

/** The app's digest of a text (its digest.ts): sha256 in letters alone. */
export const letterDigest = (text: string) =>
  new Bun.CryptoHasher('sha256')
    .update(text)
    .digest('hex')
    .replace(/\d/g, (d) => 'ghijklmnop'.charAt(Number(d)));

/** The page's token of `root`, as a browser that was let in keeps it. */
export const pageTokenOf = (root: string) => readFileSync(join(root, '.token'), 'utf8');

/**
 * A browser that was let in: `fetch` sends the page's token to each server
 * `letIn(port, root)` named, unless the request gives an `X-Tree-Web-Token` of its own
 * (`''`: a client with no access).
 */
export function browser() {
  const roots = new Map<string, string>();
  const letIn = (port: number, root: string) => void roots.set(String(port), root);
  const send = (url: string | URL, init: BunFetchRequestInit = {}) => {
    const { protocol, port } = new URL(url);
    const root = protocol === 'http:' ? roots.get(port) : undefined;
    const headers = new Headers(init.headers);
    if (root && existsSync(join(root, '.token')) && !headers.has('X-Tree-Web-Token'))
      headers.set('X-Tree-Web-Token', pageTokenOf(root));
    return globalThis.fetch(url, { ...init, headers });
  };
  return {
    letIn,
    fetch: send,
    /** A JSON POST as the page sends it (`asPage`), or by a client with no access. */
    post: (url: URL, body: unknown, asPage: boolean) =>
      send(url, {
        method: 'POST',
        headers: {
          Origin: url.origin,
          'Content-Type': 'application/json',
          ...(asPage ? {} : { 'X-Tree-Web-Token': '' }),
        },
        body: JSON.stringify(body),
      }),
  };
}

/** Sets up `key` (softkey.ts) as the local page's passkey of `root`, as the page at `origin` would. */
export function storePasskey(
  root: string,
  key: { id: string; register: (challenge: string, origin: string) => { spki: string } },
  origin: string,
): void {
  const { spki } = key.register('x', origin);
  const passkey = { id: key.id, spki, alg: -7, created: new Date().toISOString() };
  write(root, {
    'passkeys.json': JSON.stringify([{ ...passkey, rp_id: 'localhost', origin }]),
  });
}

/** The most that one round of `until` counts for: the computer slept through the rest. */
const ROUND_MS = 1000;
export const until = async (what: () => unknown, ms = APP_WAIT_MS) => {
  let left = ms;
  for (let from = Date.now(); !(await what()); from = Date.now()) {
    if (left <= 0) throw new Error(`waited in vain: ${String(what)}`);
    await Bun.sleep(APP_POLL_MS);
    left -= Math.min(Math.max(Date.now() - from, APP_POLL_MS), ROUND_MS);
  }
};

/** The app as a process of its own on `env`'s port, to be killed and started again. */
export function appOf(env: Env & { TREE_WEB_PORT: string }, program = APP) {
  let server: Bun.Subprocess | undefined;
  const answers = () =>
    fetch(`http://127.0.0.1:${env.TREE_WEB_PORT}/health`).then(
      () => true,
      () => false,
    );
  return {
    answers,
    up: async () => {
      server = Bun.spawn([process.execPath, '--no-env-file', program, 'serve'], {
        env: { ...env, TREE_WEB_LAN_PORT: '0', TREE_WEB_SETUP_PORT: '0' },
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
      });
      await until(answers);
    },
    down: async () => {
      server?.kill('SIGKILL');
      await server?.exited;
    },
    pid: () => server?.pid,
  };
}

/** The program of an app from before the live line, made in `dir` from the one under test: contract 1.1. */
export function olderApp(dir: string): string {
  for (const part of ['app', 'shared'])
    cpSync(join(APP_DIR, part), join(dir, part), { recursive: true });
  const without = (file: string, from: string, to: string) => {
    const was = readFileSync(join(dir, file), 'utf8');
    if (was.split(from).length !== 2) throw new Error(`${file} has not one ${from}`);
    writeFileSync(join(dir, file), was.replace(from, to));
  };
  without('shared/contract.ts', "CONTRACT = '1.2'", "CONTRACT = '1.1'");
  without('app/tw.ts', "seg[1] === 'live') return livePost", "seg[1] === 'none') return livePost");
  return join(dir, 'app/tw.ts');
}

/** Each file under `dir` with its content, a character a byte. */
export const filesOf = (dir: string) =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => join(f.parentPath, f.name))
      .map((file) => [relative(dir, file), readFileSync(file, 'latin1')]),
  );

/** The files under `folders` that hold `text`. */
export const holding = (text: string, ...folders: string[]) =>
  folders.flatMap((dir) =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => join(f.parentPath, f.name))
      .filter((f) => existsSync(f) && readFileSync(f, 'latin1').includes(text)),
  );
