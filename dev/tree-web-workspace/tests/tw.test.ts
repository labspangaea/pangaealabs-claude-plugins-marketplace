import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import {
  chmodSync,
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { LAUNCHER } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/launcher';
import { withApp } from './agentkit';
import { asTw, commandIn, git, saidOf, tempDirs, tree, write, STUB_SECRET } from './testkit';
import { newSession } from './runs.suite';

// These tests run the CLI and the server as real processes (the guard's stub judge, git, a
// stand-in agent): on a busy machine one can take longer than bun's 5 s default, which then
// cuts it off and leaves its processes running. coverage.ts gives the same 20 s.
setDefaultTimeout(20_000);

/**
 * tw.ts: the chains as the CLI runs them (in-process, against temporary git repos and a stub
 * `glab`), the CLI wrapper itself (spawned: stdout JSON, exit codes, `up` / `down`), and the server
 * on a free port: the trust boundary (Host, Origin, ids and paths, body size), a decision event,
 * the pane, chat and run routes, and the SSE `fs` and `changes` events. The tests share one root
 * and run in order. Not in CI (the `./` matters, bun skips dot-folders otherwise):
 *   bun test ./dev/tree-web-workspace/tests/
 */

const TW = resolve(
  import.meta.dir,
  '../../../plugins/tree-web/skills/tree-web/scripts/agent/tw-cli.ts',
);
const dirs = tempDirs();
/** Every temporary folder of this file, so the last test can read each chat the others wrote. */
const made: string[] = [];
const temp = (prefix: string) => {
  const dir = dirs.temp(prefix);
  made.push(dir);
  return dir;
};
afterAll(dirs.clean);

/** `files` in one commit; `origin` is a GitLab ssh remote and origin/development is that commit. */
function makeRepo(files: Record<string, string>): string {
  const dir = temp('tw-repo-');
  write(dir, files);
  git(dir, 'init', '-q');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'first');
  git(dir, 'remote', 'add', 'origin', 'git@gitlab.example.com:group/demo.git');
  git(dir, 'update-ref', 'refs/remotes/origin/development', 'HEAD');
  return dir;
}

// src/a.ts: MARKER on line 4.
const repo = makeRepo({
  'src/a.ts': "import x from 'y';\n\nexport function route() {\n  return MARKER;\n}\n",
  '.gitignore': 'dist/\n*.log\n',
  'README.md': '# demo\n',
});
const WEB = 'https://gitlab.example.com/group/demo';

/** A stub for `glab api <endpoint> --hostname <host>`: logs its args, prints the issue or the notes. */
const stub = temp('tw-glab-');
const GLAB = join(stub, 'glab');
const GLAB_FAILS = join(stub, 'glab-fails');
writeFileSync(
  GLAB,
  `#!/bin/sh\necho "$*" >> "${stub}/calls"\ncase "$2" in\n  */notes*) cat "${stub}/notes.json" ;;\n  *) cat "${stub}/issue.json" ;;\nesac\n`,
);
writeFileSync(GLAB_FAILS, '#!/bin/sh\necho "401 Unauthorized" >&2\nexit 1\n');
chmodSync(GLAB, 0o755);
chmodSync(GLAB_FAILS, 0o755);
writeFileSync(
  join(stub, 'issue.json'),
  JSON.stringify({
    title: 'Guard Crew on /x',
    description:
      'Steps <script>alert(1)</script> and [click](javascript:alert(1)).\n\n![shot](/uploads/abc/shot.png)',
    labels: ['bug', 'BE'],
    web_url: `${WEB}/-/issues/7`,
    state: 'opened',
    created_at: '2026-11-20T03:04:05Z',
    author: { username: 'qa' },
  }),
);
writeFileSync(
  join(stub, 'notes.json'),
  JSON.stringify([
    {
      body: 'second',
      system: false,
      created_at: '2026-11-22T00:00:00Z',
      author: { username: 'pm' },
    },
    {
      body: 'set label',
      system: true,
      created_at: '2026-11-21T01:00:00Z',
      author: { username: 'b' },
    },
    {
      body: 'first',
      system: false,
      created_at: '2026-11-21T00:00:00Z',
      author: { username: 'dev' },
    },
  ]),
);

/**
 * Stubs for the guard (TREE_WEB_JUDGE, TREE_WEB_GITLEAKS), set for this file only: the judge holds
 * a text with HOLD-ME in it and fails outright on JUDGE-DOWN; gitleaks finds STUB-SECRET-123456.
 */
const JUDGE = join(stub, 'judge');
const GITLEAKS = join(stub, 'gitleaks');
writeFileSync(
  JUDGE,
  `#!/usr/bin/env bun
const req = JSON.parse(await Bun.stdin.text());
const all = (i) => i.layers.map((l) => l.text).join('\\n');
if (req.items.some((i) => all(i).includes('JUDGE-DOWN'))) {
  console.error('the judge is down');
  process.exit(1);
}
const results = req.items.map((i) => {
  const bad = all(i).includes('HOLD-ME');
  const level = bad ? 'unsafe' : 'safe';
  return { id: i.id, breached: bad, verdicts: [{ name: 'Prompt Injection Guard', safety_level: level, reason: bad ? 'it says HOLD-ME' : 'fine' }] };
});
console.log(JSON.stringify({ results, ms: 1 }));
`,
);
writeFileSync(
  GITLEAKS,
  `#!/bin/sh\nif grep -q ${STUB_SECRET}; then echo '[{"RuleID":"stub-secret","Secret":"${STUB_SECRET}"}]'; else echo '[]'; fi\n`,
);
chmodSync(JUDGE, 0o755);
chmodSync(GITLEAKS, 0o755);
const outerGuardEnv = {
  judge: process.env.TREE_WEB_JUDGE,
  gitleaks: process.env.TREE_WEB_GITLEAKS,
};
beforeAll(() => {
  process.env.TREE_WEB_JUDGE = JUDGE;
  process.env.TREE_WEB_GITLEAKS = GITLEAKS;
});
afterAll(() => {
  for (const [key, value] of [
    ['TREE_WEB_JUDGE', outerGuardEnv.judge],
    ['TREE_WEB_GITLEAKS', outerGuardEnv.gitleaks],
  ] as const) {
    if (value === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = value;
  }
});

const root = temp('tw-root-');
const spec = (path = repo) => ({
  issue: 'app#7',
  repos: [{ name: 'app', path, ref: 'HEAD' }],
  steps: {},
});

/**
 * The CLI's environment on root `own`: profile work, whatever this login's is, ssh turned
 * off, and no GitLab but the stub glab.
 */
const cliEnv = (own: string, env: Record<string, string> = {}) => ({
  ...process.env,
  TREE_WEB_PROFILE: 'work',
  TREE_WEB_ROOT: own,
  TREE_WEB_GLAB: GLAB,
  GIT_SSH_COMMAND: 'false',
  ...env,
});

/** `tw <args>` as its own process, in `env` (whole), with `stdin`: its exit code, stdout and stderr. */
function twSync(args: string[], env: Record<string, string | undefined>, stdin = '') {
  const p = Bun.spawnSync([process.execPath, '--no-env-file', TW, ...args], {
    env: withApp(args, env),
    stdin: Buffer.from(stdin),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return { code: p.exitCode, out: p.stdout.toString(), err: saidOf(p.stderr.toString()) };
}

/** The CLI on root `own` (`cliEnv`), waited for. */
const cliSync = (own: string, args: string[], env?: Record<string, string>) =>
  twSync(args, cliEnv(own, env));

/** `cliSync` without blocking this process (a stub server in it must keep answering). */
const cliIn = (own: string, args: string[], env?: Record<string, string>) =>
  twIn(args, cliEnv(own, env));

/** `twSync` without blocking this process. */
async function twIn(args: string[], env: Record<string, string | undefined>) {
  const p = Bun.spawn([process.execPath, '--no-env-file', TW, ...args], {
    env: withApp(args, env),
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  return { code, out, err: saidOf(err) };
}

const chatLines = (s: string) =>
  readFileSync(join(root, s, 'chat.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);

describe('the CLI', () => {
  const cli = (args: string[], opts: { stdin?: string; env?: Record<string, string> } = {}) =>
    twSync(
      args,
      { ...process.env, TREE_WEB_ROOT: root, TREE_WEB_GLAB: GLAB, ...opts.env },
      opts.stdin,
    );

  it('send reads its text from --file', async () => {
    await newSession(root, 'life', spec(), GLAB);
    const file = join(temp('tw-text-'), 'note.md');
    writeFileSync(file, 'From a **file**.\n');
    expect(cli(['send', 'life', '--file', file]).code).toBe(0);
    expect(chatLines('life').at(-1)).toMatchObject({
      from: 'claude',
      kind: 'text',
      text: 'From a **file**.',
    });
  });

  it('run refuses to start without --no-env-file (the cwd .env would reach the step)', () => {
    const p = Bun.spawnSync([process.execPath, TW, 'run', 'demo', 'ok'], {
      env: { ...process.env, TREE_WEB_ROOT: root },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(p.exitCode).toBe(2);
    expect(asTw(p.stderr.toString())).toContain('run it as `tw run …`');
  });
});

describe('acks from the chains, needs_summary and tw watch', () => {
  const STEPS_R4 = {
    ok: { repo: 'app', cmd: 'echo " 2 pass"; echo " 0 fail"' },
    two: { repo: 'app', cmd: 'echo two' },
    bad: { repo: 'app', cmd: 'echo "src/a.ts(1,1): error TS1005: x"; exit 2' },
  };
  /** A step whose name makes a ladder's ack note longer than 200 characters. */
  const LONG = 'l'.repeat(70);
  const tw = (args: string[], extra?: Record<string, string>) => cliSync(root, args, extra);
  let seq = 0;
  /**
   * A page line, written by hand as the server writes one (`source: page` unless `fields` says
   * otherwise); returns its id.
   */
  const page = (s: string, fields: Record<string, unknown>): string => {
    seq += 1;
    const id = `m-20261128-000000-${seq.toString(16).padStart(4, '0')}`;
    const line = { ts: new Date().toISOString(), from: 'user', source: 'page', ...fields, id };
    writeFileSync(join(root, s, 'chat.jsonl'), `${JSON.stringify(line)}\n`, { flag: 'a' });
    return id;
  };
  /** Claude's acks about page message `id`, oldest first. */
  const acksOf = (s: string, id: string) =>
    chatLines(s).filter((e) => e.from === 'claude' && e.kind === 'ack' && e.re === id);

  beforeAll(async () => {
    await newSession(
      root,
      'r4-acks',
      { ...spec(), steps: { ...STEPS_R4, [LONG]: STEPS_R4.two } },
      GLAB,
    );
  });

  describe('--re: a chain acks the page message it works on', () => {
    it('run --detach --re: the worker acks working, once; wait prints the run answered', () => {
      const id = page('r4-acks', { kind: 'run', step: 'two' });
      const started = tw(['run', 'r4-acks', 'two', '--detach', '--re', id]);
      expect(started.code).toBe(0);
      const shown = JSON.parse(started.out) as { id: string; pid: number };
      expect(shown.pid).not.toBe(process.pid);
      const waited = tw(['wait', 'r4-acks', shown.id]);
      expect(waited.code).toBe(0);
      expect(JSON.parse(waited.out)).toMatchObject({
        id: shown.id,
        pid: shown.pid,
        re: id,
        answered: id,
        needs_summary: false,
      });
      expect(acksOf('r4-acks', id)).toMatchObject([
        { state: 'working', note: 'run two' },
        { state: 'done', run: shown.id },
      ]);
    });
  });
});

describe('a repo whose folder is gone: code read elsewhere, else what to do', () => {
  const MAIN = {
    'src/a.ts': "import x from 'y';\n\nexport function route() {\n  return MARKER;\n}\n",
    'README.md': '# demo\n',
  };
  const RUN_STEPS = {
    ok: { repo: 'app', cmd: 'echo fine' },
    leave: { repo: 'app', cmd: 'mv "$PWD" "$PWD-away"' },
  };
  /** What a raw failure of Bun or git in a missing folder reads like: never shown. */
  const RAW = /ENOENT|posix_spawn|no such file/i;
  const runFiles = (own: string, s: string) => readdirSync(join(own, s, 'runs')).sort();

  /**
   * Session be-44 on a worktree of `main`, with the flow tree on its pane (❓1 open); `put` takes
   * its folder away and back. The root and the worktree have a space in their names, which the
   * printed command must quote.
   */
  const setup = async () => {
    const own = temp('tw gone-');
    const main = makeRepo(MAIN);
    const folder = join(realpathSync(temp('tw wt-')), 'be-44');
    git(main, 'worktree', 'add', '-q', '-b', 'fix', folder);
    await newSession(own, 'be-44', { ...spec(folder), steps: RUN_STEPS }, GLAB);
    expect(cliSync(own, ['new-window', 'be-44', 'flow']).out).toBe('be-44:2\n');
    const text = JSON.stringify(tree());
    const made = twSync(['split-window', 'be-44:2', 'flow.tree.json'], cliEnv(own), text);
    expect(made.code).toBe(0);
    const away = () => {
      renameSync(folder, `${folder}-away`);
    };
    const back = () => {
      renameSync(`${folder}-away`, folder);
    };
    const sha = git(main, 'rev-parse', 'HEAD');
    return { own, main: realpathSync(main), folder, sha, away, back };
  };
  const PANE = '2-flow/1-flow.tree.json';
  const sessionOf = (own: string) =>
    JSON.parse(readFileSync(join(own, 'be-44/session.json'), 'utf8')) as {
      repos: object[];
      issue: unknown;
      steps: unknown;
      title: string;
    };
  type Setup = Awaited<ReturnType<typeof setup>>;
  /** Another session of the same project: be-45, in `main` itself. */
  const second = (x: Setup) => newSession(x.own, 'be-45', spec(x.main), GLAB);

  const cli = async (own: string, args: string[], env: Record<string, string> = {}) => {
    const res = await cliIn(own, args, env);
    expect(res.out + res.err).not.toMatch(RAW);
    return res;
  };
  /** Runs a message's last line as a person would paste it, in a shell that knows no root. */
  const paste = (text: string) => {
    const command = commandIn(text);
    const [, own] = /^TREE_WEB_ROOT='([^']+)'/.exec(command) ?? [];
    if (own === undefined) throw new Error(`${command}: never the real root`);
    const { TREE_WEB_ROOT: _root, ...env } = withApp(['repoint'], cliEnv(own));
    const p = Bun.spawnSync(['sh', '-c', command], {
      env,
      cwd: dirname(TW),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
  };

  it('run, ladder, deploy and changes are refused before they start; the printed command points the session at the other checkout, with everything kept', async () => {
    const x = await setup();
    await second(x);
    expect((await cli(x.own, ['decide', 'be-44:2.flow', 'q1', 'b'])).code).toBe(0);
    x.away();
    const was = sessionOf(x.own);
    const files = runFiles(x.own, 'be-44');
    const chat = readFileSync(join(x.own, 'be-44/chat.jsonl'), 'utf8');
    const urls = { TREE_WEB_DEPLOY_URLS: JSON.stringify({ app: 'http://127.0.0.1:9/version' }) };
    const deployArgs = ['deploy', 'be-44', '--app', `app=${x.sha}`, '--minutes', '1'];
    let said = '';
    for (const args of [
      ['run', 'be-44', 'ok'],
      ['run', 'be-44', 'ok', '--detach'],
      ['ladder', 'be-44', 'ok'],
      ['ladder', 'be-44', 'ok', '--detach'],
      deployArgs,
      [...deployArgs, '--detach'],
      ['changes', 'be-44', '--json'],
      ['changes', 'be-44', '--base', 'mr', '--json'],
    ]) {
      const res = await cli(x.own, args, urls);
      expect({ args, code: res.code, out: res.out }).toEqual({ args, code: 1, out: '' });
      expect(res.err).toContain(
        `app: ${x.folder} is not there any more; ${x.main} (session be-45) has its commit ${x.sha.slice(0, 7)}. Put the folder back, or point session be-44 at another checkout with this command, which keeps everything else:\n`,
      );
      said = res.err;
    }
    // Nothing started: no record, no worker's log, no window, no chat line.
    expect(runFiles(x.own, 'be-44')).toEqual(files);
    expect(readdirSync(join(x.own, 'be-44')).filter((d) => /runs$|deployment$/.test(d))).toEqual([
      'runs',
    ]);
    expect(readFileSync(join(x.own, 'be-44/chat.jsonl'), 'utf8')).toBe(chat);

    expect(paste(said).code).toBe(0);
    const now = sessionOf(x.own);
    expect(now.repos).toEqual([{ ...was.repos[0]!, path: x.main }]);
    expect({ issue: now.issue, steps: now.steps, title: now.title }).toEqual({
      issue: was.issue,
      steps: was.steps,
      title: was.title,
    });
    expect(await cli(x.own, ['tree', 'be-44:2.flow', '--ascii'])).toMatchObject({
      code: 0,
      err: '',
    });
    const kept = JSON.parse(readFileSync(join(x.own, 'be-44', PANE), 'utf8')) as {
      questions: { answer?: string }[];
    };
    expect(kept.questions[0]?.answer).toBe('b');
    expect((await cli(x.own, ['run', 'be-44', 'ok'])).code).toBe(0);
    expect((await cli(x.own, ['changes', 'be-44', '--json'])).code).toBe(0);
  });
});

describe('profiles: work and personal, each with its own root, ports, passkey and page', () => {
  /** What picks a profile, a root or a port: left out of the environment, so each test sets its own. */
  const PICKS = new Set([
    'TREE_WEB_PROFILE',
    'CLAUDE_CONFIG_DIR',
    'TREE_WEB_ROOT',
    'TREE_WEB_PORT',
    'TREE_WEB_LAN_PORT',
    'TREE_WEB_SETUP_PORT',
  ]);
  const bare = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !PICKS.has(k)));

  describe('the CLI, without TREE_WEB_ROOT (HOME is a temporary folder)', () => {
    const home = temp('tw-home-');
    const base = join(home, '.cache', 'tree-web');
    const personalDir = join(home, '.claude-personal');
    const run = (args: string[], env: Record<string, string> = {}) =>
      twSync(args, { ...bare(), HOME: home, TREE_WEB_GLAB: GLAB, ...env });

    it('works in <base>/<profile>: new-session makes the root, brief names the profile first; the other profile has no such session', () => {
      const made = run(['new-session', 'pv', '--issue', 'app#7', '--repo', `app=${repo}@HEAD`], {
        CLAUDE_CONFIG_DIR: personalDir,
      });
      expect(made.code).toBe(0);
      expect(made.err).toMatch(/^http:\/\/localhost:\d+\/\?s=pv\n$/);
      expect(existsSync(join(base, 'personal', 'pv', 'session.json'))).toBe(true);
      const brief = run(['brief', 'pv'], { CLAUDE_CONFIG_DIR: personalDir });
      expect(brief.code).toBe(0);
      const [first, dir] = brief.out.split('\n');
      expect(first).toBe('pv · Guard Crew on /x · profile personal');
      expect(dir).toBe(`dir: ${join(base, 'personal', 'pv')}`);
      // TREE_WEB_PROFILE comes before CLAUDE_CONFIG_DIR: work's root has no session pv.
      expect(
        run(['brief', 'pv'], { CLAUDE_CONFIG_DIR: personalDir, TREE_WEB_PROFILE: 'work' }),
      ).toEqual({
        code: 1,
        out: '',
        err: `no session pv in ${join(base, 'work')}; profile personal has it: put TREE_WEB_PROFILE=personal before every command for it, up and the watch too\n`,
      });
      // Work's app was started to say so, and made its root.
      expect(readdirSync(base).sort()).toEqual(['personal', 'work']);
    });

    it("a repo's folder that is gone: no checkout of the other profile's sessions stands in, and the command to paste names the profile", () => {
      const own = temp('tw-home-gone-');
      const env = { ...bare(), HOME: own, TREE_WEB_GLAB: GLAB };
      const main = realpathSync(makeRepo({ 'README.md': '# demo\n' }));
      const folder = join(realpathSync(temp('tw-wt-')), 'gone');
      git(main, 'worktree', 'add', '-q', '-b', 'fix', folder);
      const sha = git(main, 'rev-parse', 'HEAD');
      const as = (profile: string, ...args: string[]) =>
        twSync(args, { ...env, TREE_WEB_PROFILE: profile });
      const session = (profile: string, s: string, path: string) =>
        as(profile, 'new-session', s, '--issue', 'app#7', '--repo', `app=${path}@HEAD`);
      expect(session('personal', 'pv', folder).code).toBe(0);
      expect(session('work', 'wk', main).code).toBe(0);
      rmSync(folder, { recursive: true });
      const gone = `app: ${folder} is not there any more`;
      const short = sha.slice(0, 7);
      const alone = as('personal', 'changes', 'pv');
      expect(alone.code).toBe(1);
      expect(alone.err).toContain(
        `${gone}, and no other session of profile personal has a checkout of gitlab.example.com/group/demo with ${short}. `,
      );
      expect(commandIn(alone.err)).toBe(
        `TREE_WEB_PROFILE=personal ${LAUNCHER} repoint pv app '<path to a checkout>'`,
      );
      // A session of the same profile stands in, and the command works in a terminal of the other.
      expect(session('personal', 'pv-2', main).code).toBe(0);
      const found = as('personal', 'changes', 'pv').err;
      expect(found).toContain(`${gone}; ${main} (session pv-2) has its commit ${short}. `);
      const command = commandIn(found);
      expect(command).toStartWith(`TREE_WEB_PROFILE=personal ${LAUNCHER} `);
      const { TREE_WEB_PORT } = withApp(['repoint'], { ...env, TREE_WEB_PROFILE: 'personal' });
      const pasted = Bun.spawnSync(['sh', '-c', command], {
        env: { ...env, TREE_WEB_PORT, TREE_WEB_PROFILE: 'work' },
      });
      expect(pasted.exitCode).toBe(0);
      expect(as('personal', 'changes', 'pv').code).toBe(0);
      const sessions = (profile: string) =>
        readdirSync(join(own, '.cache', 'tree-web', profile))
          .filter((n) => !n.startsWith('.'))
          .sort();
      expect([sessions('personal'), sessions('work')]).toEqual([['pv', 'pv-2'], ['wk']]);
    });
  });
});
