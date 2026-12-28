/**
 * One root with stubs for the judge (safe, after JUDGE_MS; HOLD-ME is unsafe), gitleaks (finds
 * nothing) and glab (issue 7, after GLAB_S), and one repo `app` pushed nowhere, for tests that
 * start `tw` as its own process: `stubbed()` once per file, `clean` in `afterAll`.
 */
import { expect } from 'bun:test';
import { chmodSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { newSession } from '../../../plugins/tree-web/skills/tree-web/scripts/tw';
import { browser, git, tempDirs, write } from './testkit';

const EXECUTABLE = 0o755;
/** Test servers' ports: from here, as many again. */
const PORTS = 20_000;
const TW = resolve(import.meta.dir, '../../../plugins/tree-web/skills/tree-web/scripts/tw.ts');

interface Tw {
  done: Promise<{ code: number; out: string; err: string }>;
  kill: () => void;
}

/** Each of `runs` ended with exit 0. */
export const all = async (runs: Tw[]) => {
  const said = await Promise.all(runs.map((r) => r.done));
  for (const r of said) expect({ code: r.code, err: r.err }).toMatchObject({ code: 0 });
  return said;
};

export function stubbed() {
  const dirs = tempDirs();
  const stub = dirs.temp('tw-stub-');
  const root = dirs.temp('tw-root-');
  const repo = dirs.temp('tw-repo-');
  const SAFE = `const r = JSON.parse(await Bun.stdin.text());
await Bun.sleep(Number(process.env.JUDGE_MS ?? 0));
console.log(JSON.stringify({ ms: 1, results: r.items.map((i) => ({ id: i.id, breached: /HOLD-ME/.test(JSON.stringify(i)),
  verdicts: [{ name: 'Prompt Injection Guard', safety_level: /HOLD-ME/.test(JSON.stringify(i)) ? 'unsafe' : 'safe', reason: 'fine' }] })) }));`;
  write(stub, {
    judge: `#!/usr/bin/env bun\n${SAFE}\n`,
    gitleaks: `#!/bin/sh\necho '[]'\n`,
    glab: `#!/bin/sh\nsleep \${GLAB_S:-0}\ncase "$2" in */notes*) echo '[]' ;; *) echo '{"title":"T","description":"d","web_url":"https://gitlab.example.com/g/demo/-/issues/7","state":"opened","created_at":"2026-11-20T03:04:05Z","author":{"username":"qa"}}' ;; esac\n`,
  });
  for (const f of ['judge', 'gitleaks', 'glab']) chmodSync(join(stub, f), EXECUTABLE);
  write(repo, { 'src/a.ts': 'export function route() {\n  return MARKER;\n}\n' });
  git(repo, 'init', '-q');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'first');
  git(repo, 'remote', 'add', 'origin', 'git@gitlab.example.com:g/demo.git');

  const env = {
    TREE_WEB_PROFILE: 'work',
    TREE_WEB_ROOT: root,
    TREE_WEB_JUDGE: join(stub, 'judge'),
    TREE_WEB_GITLEAKS: join(stub, 'gitleaks'),
    TREE_WEB_GLAB: join(stub, 'glab'),
  };
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  const clean = () => {
    for (const [k, v] of Object.entries(before))
      if (v === undefined) Reflect.deleteProperty(process.env, k);
      else process.env[k] = v;
    dirs.clean();
  };

  /** `tw <args>` started now; `done` is its exit code and what it printed. */
  function tw(args: string[], more: Record<string, string> = {}, stdin = ''): Tw {
    const p = Bun.spawn([process.execPath, '--no-env-file', TW, ...args], {
      env: { ...process.env, ...more },
      stdin: Buffer.from(stdin),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const done = Promise.all([
      p.exited,
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
    ]).then(([code, out, err]) => ({ code, out, err }));
    return { done, kill: () => void p.kill() };
  }
  const start = (s: string) =>
    newSession(root, s, {
      issue: 'app#7',
      repos: [{ name: 'app', path: repo, ref: 'HEAD' }],
      steps: {},
    });

  /** The root's server on a free port, for a browser that has access: `get` reads the API as JSON. */
  function serve(more: { recheckMs?: number } = {}) {
    const port = PORTS + Math.floor(Math.random() * PORTS);
    const web = browser();
    const server = web.startServer({
      root,
      port,
      profile: 'work',
      lanPort: 0,
      setupPort: 0,
      pollMs: 50,
      ...more,
    });
    const fetched = (path: string) => web.fetch(new URL(`http://localhost:${String(port)}${path}`));
    /** A page message, as the page sends it: the server's answer. */
    const post = async (s: string, body: object): Promise<unknown> => {
      const url = new URL(`http://localhost:${String(port)}/api/s/${s}/event`);
      return (await web.post(url, body, true)).json();
    };
    const get = async (path: string): Promise<unknown> => (await fetched(`/api/${path}`)).json();
    /** The page's event stream, from now: `told` waits for the next event with `part` in it. */
    const events = async (part: string) => {
      const res = await fetched('/events');
      if (!res.body) throw new Error('no event stream');
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      const told = async () => {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return false;
          if (value.includes(part)) return true;
        }
      };
      return { told, end: () => reader.cancel() };
    };
    return { env: { TREE_WEB_PORT: String(port) }, server, fetched, get, post, events };
  }

  return { dirs, stub, root, repo, tw, start, serve, clean };
}
