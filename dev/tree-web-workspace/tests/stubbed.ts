/**
 * One root with stubs for the judge (safe, after JUDGE_MS; HOLD-ME is unsafe), gitleaks (finds
 * nothing) and glab (issue 7, after GLAB_S), and one repo `app` pushed nowhere, for tests that
 * start `tw` as its own process: `stubbed()` once per file, `clean` in `afterAll`.
 */
import { expect } from 'bun:test';
import { chmodSync, cpSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { newSession } from './runs.suite';
import { withApp } from './agentkit';
import { startServer } from './app.suite';
import { browser, freePort, git, saidOf, startApp, tempDirs, write } from './testkit';

const EXECUTABLE = 0o755;
const TW = resolve(
  import.meta.dir,
  '../../../plugins/tree-web/skills/tree-web/scripts/agent/tw-cli.ts',
);

interface Tw {
  done: Promise<{ code: number; out: string; err: string }>;
  /** What it wrote to stderr so far. */
  said: () => string;
  kill: (signal?: NodeJS.Signals) => void;
}

export function stubbed() {
  const dirs = tempDirs();
  const stub = dirs.temp('tw-stub-');
  const root = dirs.temp('tw-root-');
  const repo = dirs.temp('tw-repo-');
  const SAFE = `if (process.argv.includes('--selftest')) { console.log('{"ok":true,"results":[]}'); process.exit(0); }
const r = JSON.parse(await Bun.stdin.text());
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
  git(repo, 'init', '-q', '-b', 'master');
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

  /** `tw <args>` started now, with an app to ask; `done` is its exit code and what it printed. */
  const tw = (args: string[], more: Record<string, string> = {}, stdin = ''): Tw =>
    twIn(withApp(args, { ...process.env, ...more }), args, stdin);
  /** The same with `env` as it is: the app may be off. */
  function twIn(env: Record<string, string | undefined>, args: string[], stdin = ''): Tw {
    const p = Bun.spawn([process.execPath, '--no-env-file', TW, ...args], {
      env,
      stdin: Buffer.from(stdin),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    let err = '';
    const heard = async () => {
      for await (const part of p.stderr.pipeThrough(new TextDecoderStream())) err += part;
    };
    const done = Promise.all([p.exited, new Response(p.stdout).text(), heard()]).then(
      ([code, out]) => ({ code, out, err: saidOf(err) }),
    );
    return { done, said: () => saidOf(err), kill: (signal) => void p.kill(signal) };
  }
  /**
   * The environment of a `tw` that starts its app itself: that one gets no stub from its caller, only
   * PATH and HOME, so stand-ins for gitleaks and, as `tw guard --install` puts it, the judge are there.
   */
  async function startsApp() {
    const [home, bin] = [dirs.temp('tw-home-'), dirs.temp('tw-bin-')];
    cpSync(join(stub, 'gitleaks'), join(bin, 'gitleaks'));
    write(bin, {
      uv: `#!/bin/sh\n[ "$1" = venv ] || exit 0\nmkdir -p "$4/bin" && cp '${join(stub, 'judge')}' "$4/bin/python"\n`,
      // The guard only looks whether it is installed; the judge above never starts it.
      claude: '#!/bin/sh\nexit 1\n',
    });
    for (const name of ['uv', 'claude']) chmodSync(join(bin, name), EXECUTABLE);
    const own = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH ?? ''}` };
    const there = { TREE_WEB_ROOT: dirs.temp('tw-install-'), TREE_WEB_PORT: freePort() };
    for (const args of [['guard', '--install'], ['down']])
      expect(await twIn({ ...own, ...there }, args).done).toMatchObject({ code: 0 });
    return own;
  }
  const start = (s: string) =>
    newSession(root, s, {
      issue: 'app#7',
      repos: [{ name: 'app', path: repo, ref: 'HEAD' }],
      steps: {},
    });

  /**
   * The root's app on a free port, for a browser that has access: `get` reads the API as JSON.
   * `here`: in this process, for a test that sets the clock or changes a stand-in meanwhile.
   */
  function serve({ here = false } = {}) {
    const port = Number(freePort());
    const server = here
      ? startServer({ root, port, profile: 'work', lanPort: 0, setupPort: 0 })
      : { port, stop: startApp({ ...process.env, TREE_WEB_PORT: String(port) }, 'serve()').stop };
    const web = browser();
    web.letIn(port, root);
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

  return { dirs, stub, root, repo, tw, twIn, startsApp, start, serve, clean };
}
