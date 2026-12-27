/**
 * What the tests share (tw.test.ts, store.test.ts): temporary folders, a quiet git, files written
 * in one call, and the flow tree they render and decide.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { field } from '../../../plugins/tree-web/skills/tree-web/scripts/narrow';
import type { Tree } from '../../../plugins/tree-web/skills/tree-web/scripts/tree';
import { startServer } from '../../../plugins/tree-web/skills/tree-web/scripts/tw';

// None of the git settings of who runs the tests: an `insteadOf` there would send a test's push to the
// real host.
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';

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
      for (const dir of made) rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** What the CLI printed, with each command of this checkout's launcher as `tw` (verbs.test.ts runs them). */
export const asTw = (text: string) =>
  text.replaceAll(
    /(?:TREE_WEB_(?:ROOT|PORT|PROFILE)=(?:'[^']*'|\S+) )*\S+\/tree-web\/tw (?=\w)/g,
    'tw ',
  );

/** git in `dir` with a throwaway identity, no signing and no hooks; its stdout, or a throw. */
export function git(dir: string, ...args: string[]): string {
  const quiet = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false'];
  const p = Bun.spawnSync(['git', ...quiet, '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: dir,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (p.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${p.stderr.toString()}`);
  return p.stdout.toString().trim();
}

/** Each of `files` (path relative to `dir` → content), with its folders. */
export function write(dir: string, files: Record<string, string | Uint8Array>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

/** A flow tree on src/a.ts with one question: a blocks Crew (recommended), b allows it. */
export const tree = (): Tree => ({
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

/** The page's token of `root`, as a browser that was let in keeps it. */
export const pageTokenOf = (root: string) => readFileSync(join(root, '.token'), 'utf8');

/**
 * A browser that was let in: `fetch` sends the page's token to each server `startServer` started
 * here, or `letIn(port, root)` named, unless the request gives an `X-Tree-Web-Token` of its own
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
    startServer: (opts: Parameters<typeof startServer>[0]) => {
      const srv = startServer(opts);
      letIn(srv.port, opts.root);
      return srv;
    },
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

/** A request to the server as the tests make it: a GET without `body`. */
type Call<R extends unknown[]> = (path: string, body?: unknown, ...rest: R) => Promise<Response>;

/** `call` as an approval's card makes it: the challenge it asks for names the text it showed. */
export const asCard =
  <R extends unknown[]>(call: Call<R>): Call<R> =>
  async (path, body, ...rest) => {
    const view = /^(.*\/asks\/[^/]+)\/challenge$/.exec(path)?.[1];
    if (view === undefined) return call(path, body, ...rest);
    const card: unknown = await (await call(view, undefined, ...rest)).json();
    return call(path, { shown: field(card, 'shown') }, ...rest);
  };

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
