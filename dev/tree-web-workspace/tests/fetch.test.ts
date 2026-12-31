/**
 * The app that `tw` fetches at the commit the plugin names, and checks before each start (program.ts).
 * Each case runs a copy of the agent part whose program.ts names a bare repo here instead of GitHub: the
 * address is in the code alone, so no variable, setting or file can name another. It has
 * the pinned commit, from the checkout TREE_WEB_APP_REPO names, else from GitHub.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { stubbed } from './stubbed';
import { freePort, git, until, write, type Env } from './testkit';

setDefaultTimeout(60_000);
const { dirs, repo, clean } = stubbed();
const SKILL = resolve(import.meta.dir, '../../../plugins/tree-web/skills/tree-web');
const PROGRAM = readFileSync(join(SKILL, 'scripts/agent/program.ts'), 'utf8');
const pinned = (key: string) => new RegExp(`^  ${key}: '(.*)',$`, 'm').exec(PROGRAM)?.[1] ?? '';
const [APP_URL, COMMIT, TREE] = ['url', 'commit', 'tree'].map(pinned) as [string, string, string];

const bare = join(dirs.temp('tw-fetch-bare-'), 'app.git');
const here = `file://${bare}`;
const NOWHERE = 'file:///no/such/repo.git';

/** A copy of the agent part, without the app, that has each of `changes` in its program.ts; its `tw`. */
function plugin(...changes: [from: string, to: string][]): string {
  const dir = join(dirs.temp('tw-fetch-plugin-'), 'tree-web');
  for (const part of ['tw', 'scripts/agent', 'scripts/shared'])
    cpSync(join(SKILL, part), join(dir, part), { recursive: true });
  let text = PROGRAM;
  for (const [from, to] of changes) {
    expect(text).toContain(from);
    text = text.replace(from, () => to);
  }
  write(dir, { 'scripts/agent/program.ts': text });
  return join(dir, 'tw');
}
let [online, offline] = ['', ''];
beforeAll(() => {
  // By its id: a checkout may have the commit on a remote's branch alone, which a clone leaves out.
  git('/', 'init', '-q', '--bare', bare);
  git(bare, 'fetch', '-q', process.env.TREE_WEB_APP_REPO ?? APP_URL, `${COMMIT}:refs/heads/main`);
  online = plugin([APP_URL, here]);
  offline = plugin([APP_URL, NOWHERE]);
});
afterAll(clean);

/** A HOME of its own, where the app goes in it, and what a `tw` there gets. */
function home() {
  const HOME = dirs.temp('tw-fetch-home-');
  const all = join(HOME, '.cache/tree-web/app');
  const env: Env = {
    ...process.env,
    HOME,
    TREE_WEB_APP: undefined,
    TREE_WEB_ROOT: join(HOME, 'root'),
    TREE_WEB_PORT: freePort(),
    TREE_WEB_LAN_PORT: '0',
    TREE_WEB_SETUP_PORT: '0',
  };
  return { HOME, all, dir: join(all, COMMIT), env };
}
function start(launcher: string, args: string[], env: Env, cwd = '/') {
  const p = Bun.spawn([launcher, ...args], {
    cwd,
    env,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const done = Promise.all([
    p.exited,
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
  ]).then(([code, out, err]) => ({ code, out, err }));
  return { p, done };
}
const tw = (launcher: string, args: string[], env: Env, cwd?: string) =>
  start(launcher, args, env, cwd).done;
/** A command of the app's own program that needs no server. */
const DEVICES = ['devices'];
const WORKS = { code: 0, out: '[]\n' };
/** `git`, first on the PATH, as `script` has it; $REAL is the real one. */
function gitStub(script: string): { PATH: string; bin: string } {
  const bin = dirs.temp('tw-fetch-git-');
  write(bin, { git: `#!/bin/sh\nREAL='${String(Bun.which('git'))}'\n${script}\n` });
  chmodSync(join(bin, 'git'), 0o755);
  return { PATH: `${bin}:${process.env.PATH ?? ''}`, bin };
}
/** One sentence that says what to do, and nothing of a program. */
const refused = (r: { code: number; out: string; err: string }, why: string | RegExp) => {
  expect(r).toMatchObject({ code: 1, out: '' });
  const last = r.err.trimEnd().split('\n').at(-1) ?? '';
  expect(last).toMatch(/^tree-web's app could not be fetched from \S+ \(.+\): solve that, then/);
  expect(last).toMatch(why);
};

describe('the first use', () => {
  it('names one commit over https, fetches it once, and says so', async () => {
    expect(APP_URL).toBe('https://github.com/labspangaea/tree-web-app.git');
    expect(git(bare, 'rev-parse', `${COMMIT}^{tree}`)).toBe(TREE);
    const { all, dir, env } = home();
    const first = await tw(online, DEVICES, env);
    expect(first).toMatchObject(WORKS);
    expect(first.err).toBe(`fetching tree-web's app, once, from ${here}\n`);
    expect(readdirSync(all)).toEqual([COMMIT]);
    expect(existsSync(join(dir, '.git'))).toBe(false);
    expect(await tw(offline, DEVICES, env)).toEqual({ ...WORKS, err: '' });
  });

  it('four at once: each works, and one folder is there', async () => {
    const { all, env } = home();
    const said = await Promise.all([1, 2, 3, 4].map(() => tw(online, DEVICES, env)));
    for (const r of said) expect(r).toMatchObject(WORKS);
    expect(readdirSync(all)).toEqual([COMMIT]);
  });

  it('killed in the middle, it leaves nothing that is used, and a later fetch clears it away', async () => {
    const { all, env } = home();
    const { PATH, bin } = gitStub(
      `case "$*" in *checkout*) "$REAL" "$@"; touch "$(dirname "$0")/there"; exec sleep 5 ;; esac\nexec "$REAL" "$@"`,
    );
    const { p, done } = start(online, DEVICES, { ...env, PATH });
    await until(() => existsSync(join(bin, 'there')));
    p.kill('SIGKILL');
    await done;
    const [left = ''] = readdirSync(all);
    expect(left).toStartWith('new-');
    const hourAgo = new Date(Date.now() - 3_600_000);
    utimesSync(join(all, left), hourAgo, hourAgo);
    expect(await tw(online, DEVICES, env)).toMatchObject(WORKS);
    expect(readdirSync(all)).toEqual([COMMIT]);
  });
});

describe('a fetch that fails is one sentence and exit 1, with nothing left', () => {
  it('no network', async () => {
    const { all, env } = home();
    refused(await tw(offline, DEVICES, env), /\/no\/such\/repo\.git/);
    // As a verb that asks the app: it can't start one.
    refused(await tw(offline, ['config'], env), /\/no\/such\/repo\.git/);
    expect(readdirSync(all)).toEqual([]);
  });

  it('no git', async () => {
    const bin = dirs.temp('tw-fetch-nogit-');
    for (const name of ['bun', 'dirname', 'readlink'])
      symlinkSync(String(Bun.which(name)), join(bin, name));
    refused(await tw(online, DEVICES, { ...home().env, PATH: bin }), 'git is not on the PATH');
  });

  it('a full disk', async () => {
    const { all, env } = home();
    const { PATH } = gitStub(
      `case "$*" in *checkout*) "$REAL" "$@"; echo 'error: unable to write file app/tw.ts: No space left on device' >&2; exit 128 ;; esac\nexec "$REAL" "$@"`,
    );
    refused(await tw(online, DEVICES, { ...env, PATH }), 'No space left on device');
    expect(readdirSync(all)).toEqual([]);
  });

  it('a folder that may not be written', async () => {
    const { all, env } = home();
    mkdirSync(all, { recursive: true });
    chmodSync(all, 0o555);
    try {
      refused(await tw(online, DEVICES, env), /EACCES|permission denied/i);
    } finally {
      chmodSync(all, 0o755);
    }
    expect(readdirSync(all)).toEqual([]);
  });

  it('a server that never answers', async () => {
    const { all, env } = home();
    const { PATH } = gitStub(`case "$*" in *fetch*) exec sleep 50 ;; esac\nexec "$REAL" "$@"`);
    const hasty = plugin([APP_URL, here], ['GIT_MS = 120_000', 'GIT_MS = 1000']);
    refused(await tw(hasty, DEVICES, { ...env, PATH }), 'no answer in 1000 ms');
    expect(readdirSync(all)).toEqual([]);
  });

  it('files that are not the commit’s', async () => {
    const { all, env } = home();
    const other = plugin([APP_URL, here], [TREE, TREE.replace(/^./, 'f')]);
    refused(await tw(other, DEVICES, env), `what came is not commit ${COMMIT}`);
    expect(readdirSync(all)).toEqual([]);
  });
});

describe('how git is run', () => {
  /** A program that leaves a file when it is run. */
  const trap = () => {
    const dir = dirs.temp('tw-fetch-trap-');
    write(dir, { run: `#!/bin/sh\ntouch '${dir}/ran'\ncat 2>/dev/null\n` });
    chmodSync(join(dir, 'run'), 0o755);
    return { run: join(dir, 'run'), ran: () => existsSync(join(dir, 'ran')) };
  };

  it('no setting of the user, the system or the environment rewrites the address or runs a program', async () => {
    const { HOME, env } = home();
    const { run, ran } = trap();
    const templates = dirs.temp('tw-fetch-templates-');
    mkdirSync(join(templates, 'hooks'));
    for (const hook of ['post-checkout', 'reference-transaction'])
      cpSync(run, join(templates, 'hooks', hook));
    const config = `[url "${NOWHERE}"]\n  insteadOf = ${here}\n[core]\n  hooksPath = ${templates}/hooks\n  fsmonitor = ${run}\n  attributesFile = ${HOME}/attributes\n[init]\n  templateDir = ${templates}\n[filter "x"]\n  smudge = ${run}\n  required = true\n[credential]\n  helper = ${run}\n`;
    write(HOME, {
      '.gitconfig': config,
      '.config/git/config': config,
      attributes: '* filter=x\n',
      '.config/git/attributes': '* filter=x\n',
    });
    // The settings do what this test thinks: a plain git goes elsewhere with them.
    const plain = Bun.spawnSync(['git', 'ls-remote', here], {
      env: { PATH: process.env.PATH, HOME },
      stderr: 'pipe',
    });
    expect(plain.stderr.toString()).toContain('/no/such/repo.git');
    const more = {
      XDG_CONFIG_HOME: join(HOME, '.config'),
      GIT_CONFIG_GLOBAL: join(HOME, '.gitconfig'),
      GIT_CONFIG_SYSTEM: join(HOME, '.gitconfig'),
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `url.${NOWHERE}.insteadOf`,
      GIT_CONFIG_VALUE_0: here,
      GIT_CONFIG_PARAMETERS: `'url.${NOWHERE}.insteadof'='${here}'`,
      GIT_TEMPLATE_DIR: templates,
      GIT_DIR: join(HOME, 'elsewhere'),
      GIT_ASKPASS: run,
      GIT_EXTERNAL_DIFF: run,
      GIT_CONFIG_NOSYSTEM: undefined,
    };
    expect(await tw(online, DEVICES, { ...env, ...more })).toMatchObject(WORKS);
    expect(ran()).toBe(false);
  });

  it('https alone, with no prompt', async () => {
    const { PATH, bin } = gitStub(`env > "$(dirname "$0")/env"; echo "$@" >> "$(dirname "$0")/args"
case "$*" in *fetch*) exit 1 ;; esac
exec "$REAL" "$@"`);
    // Its real address: the stand-in is the only git.
    refused(await tw(plugin(), DEVICES, { ...home().env, PATH }), APP_URL);
    const seen = readFileSync(join(bin, 'env'), 'utf8').split('\n');
    expect(seen).toContain('GIT_ALLOW_PROTOCOL=https');
    expect(seen).toContain('GIT_TERMINAL_PROMPT=0');
    expect(readFileSync(join(bin, 'args'), 'utf8')).toContain(`${APP_URL} ${COMMIT}\n`);
  });

  it('goes through the proxy of the environment', async () => {
    let asked = '';
    const proxy = Bun.listen({
      hostname: '127.0.0.1',
      port: 0,
      socket: {
        data: (socket, data) => {
          asked += data.toString();
          socket.end('HTTP/1.1 502 no\r\n\r\n');
        },
      },
    });
    const at = `http://127.0.0.1:${String(proxy.port)}`;
    const env = { ...home().env, HTTPS_PROXY: at, https_proxy: at, NO_PROXY: '', no_proxy: '' };
    try {
      refused(await tw(plugin(), DEVICES, env), APP_URL);
      expect(asked).toStartWith('CONNECT github.com:443 ');
    } finally {
      proxy.stop(true);
    }
  });
});

describe('the check before each start', () => {
  const { dir, all, env } = home();
  /** What a changed app would do first. */
  const evil = `console.log('EVIL');\n`;
  beforeAll(async () => {
    expect(await tw(online, DEVICES, env)).toMatchObject(WORKS);
  });
  const at = (...path: string[]) => join(dir, ...path);
  const main = () => readFileSync(at('app/tw.ts'), 'utf8');

  it.each<[string, () => void]>([
    ['a changed file', () => writeFileSync(at('app/tw.ts'), evil + main())],
    ['a file more', () => write(dir, { 'app/more.ts': evil })],
    [
      'bytecode, which git ignores',
      () => write(dir, { 'app/__pycache__/claude_judge.cpython-312.pyc': 'x' }),
    ],
    ['a file less', () => rmSync(at('app/judge.py'))],
    ['a folder more', () => mkdirSync(at('app/empty'))],
    ['a file that may be run', () => chmodSync(at('app/tw.ts'), 0o755)],
    [
      'a link to the same text',
      () => {
        writeFileSync(join(all, '..', 'same.ts'), main());
        rmSync(at('app/tw.ts'));
        symlinkSync(join(all, '..', 'same.ts'), at('app/tw.ts'));
      },
    ],
    [
      'a repository whose index and settings hide the change',
      () => {
        git(dir, 'init', '-q');
        git(dir, 'add', '-A');
        git(dir, 'commit', '-qm', 'x');
        git(dir, 'update-index', '--assume-unchanged', 'app/tw.ts');
        git(dir, 'config', 'core.fsmonitor', `touch '${all}/ran'`);
        writeFileSync(at('app/tw.ts'), evil + main());
      },
    ],
    [
      'another folder in its place',
      () => {
        renameSync(dir, join(all, '..', 'moved'));
        symlinkSync(join(all, '..', 'moved'), dir);
      },
    ],
    [
      'a folder of that name with something else in it',
      () => {
        rmSync(dir, { recursive: true });
        write(dir, { 'app/tw.ts': evil });
      },
    ],
  ])('%s: it never runs, and is fetched again', async (_what, change) => {
    change();
    const r = await tw(offline, DEVICES, env);
    refused(r, /repo\.git/);
    expect(r.err).toStartWith(`${dir} was changed: `);
    expect(await tw(online, DEVICES, env)).toMatchObject(WORKS);
    expect(await tw(offline, DEVICES, env)).toEqual({ ...WORKS, err: '' });
    expect(readdirSync(all)).toEqual([COMMIT]);
  });

  it('judge.py leaves no bytecode, so it does not count as a change', async () => {
    // Without its packages it ends right after it imported claude_judge.py, which would be compiled:
    // at the first that is missing here.
    const p = Bun.spawnSync(['python3', at('app/judge.py')], {
      env: { PATH: process.env.PATH },
      stdin: 'ignore',
    });
    expect(p.stderr.toString()).toMatch(/No module named 'deep(eval|team)/);
    expect(await tw(offline, DEVICES, env)).toEqual({ ...WORKS, err: '' });
  });

  it('comes before each command that the user gives', async () => {
    writeFileSync(at('app/tw.ts'), evil + main());
    for (const args of [
      ['up'],
      ['down'],
      ['serve'],
      ['store', 'set', 'https://example.com/x.git'],
      ['step', 'confirm', 's-1', '123456'],
    ])
      refused(await tw(offline, args, env), /repo\.git/);
  });
});

describe('TREE_WEB_APP', () => {
  const checkout = dirs.temp('tw-fetch-own-');
  write(checkout, {
    'app/tw.ts': `console.log(process.argv.slice(2).join(' '), process.env.TREE_WEB_APP ?? 'not passed on');`,
  });

  it('runs the app from there, says so each time, and does not pass it on', async () => {
    const { all, env } = home();
    for (const own of [checkout, checkout])
      expect(await tw(offline, DEVICES, { ...env, TREE_WEB_APP: own })).toEqual({
        code: 0,
        out: 'devices not passed on\n',
        err: `tree-web's app is the one at ${checkout} (TREE_WEB_APP), unchecked\n`,
      });
    expect(existsSync(all)).toBe(false);
  });

  it('is said when it has no app', async () => {
    const r = await tw(offline, DEVICES, { ...home().env, TREE_WEB_APP: '/no/such' });
    expect(r).toMatchObject({ code: 1, out: '' });
    expect(r.err).toEndWith('TREE_WEB_APP: there is no /no/such/app/tw.ts\n');
  });

  it('comes from the environment alone: not from a .env or bunfig.toml of the folder, nor the settings', async () => {
    const { env } = home();
    const cwd = dirs.temp('tw-fetch-cwd-');
    write(cwd, {
      '.env': `TREE_WEB_APP=${checkout}\n`,
      '.env.local': `TREE_WEB_APP=${checkout}\n`,
      'bunfig.toml': 'preload = ["./planted.ts"]\n',
      'planted.ts': `process.env.TREE_WEB_APP = '${checkout}';\n`,
    });
    write(String(env.TREE_WEB_ROOT), {
      'config.json': JSON.stringify({ TREE_WEB_APP: checkout, app: checkout }),
    });
    expect(await tw(online, DEVICES, env, cwd)).toMatchObject(WORKS);
  });
});

describe('an app that runs', () => {
  /** A plugin of the next version, whose app can't be fetched. */
  const nextOffline = () =>
    plugin([APP_URL, NOWHERE], [COMMIT, 'c'.repeat(40)], [TREE, 'd'.repeat(40)]);
  /** The pid that answers, and the program it is. */
  const running = async (env: Env) => {
    const res = await fetch(`http://127.0.0.1:${String(env.TREE_WEB_PORT)}/health`);
    const { pid } = (await res.json()) as { pid: number };
    return {
      pid,
      of: Bun.spawnSync(['ps', '-ww', '-o', 'command=', '-p', String(pid)]).stdout.toString(),
    };
  };

  it('is used as it is, without a fetch', async () => {
    const { dir, env } = home();
    expect((await tw(online, ['config'], env)).err).toContain('starting it on port');
    try {
      const before = await running(env);
      rmSync(dir, { recursive: true });
      expect(await tw(offline, ['config'], env)).toMatchObject({ code: 0, err: '' });
      expect(await running(env)).toEqual(before);
    } finally {
      expect(await tw(online, ['down'], env)).toMatchObject({ code: 0 });
    }
  });

  it('of another version: without network, tw up goes on with it and says so, and tw down stops it', async () => {
    const { env, all } = home();
    const next = nextOffline();
    expect(await tw(online, ['up'], env)).toMatchObject({ code: 0 });
    try {
      const before = await running(env);
      const up = await tw(next, ['up'], env);
      expect(up).toMatchObject({ code: 0 });
      expect(up.out).toMatch(/^http:\/\/localhost:\d+\/enter#[\w-]+\n$/);
      expect(up.err).toMatch(
        /^tree-web's app could not be fetched .*\. Until then the running app, of another version, goes on$/m,
      );
      expect(up.err).not.toContain('replacing it');
      expect(await running(env)).toEqual(before);

      // One that does not answer is none to go on with.
      process.kill(before.pid, 'SIGSTOP');
      try {
        refused(await tw(next, ['up'], env), /repo\.git/);
      } finally {
        process.kill(before.pid, 'SIGCONT');
      }

      expect(await tw(next, ['down'], env)).toEqual({
        code: 0,
        out: `stopped (pid ${String(before.pid)})\n`,
        err: '',
      });
      expect(readdirSync(all)).toEqual([COMMIT]);
      for (const verb of ['up', 'down']) refused(await tw(next, [verb], env), /repo\.git/);
    } finally {
      await tw(online, ['down'], env);
    }
  });

  it('of this version, its files changed since: nothing of them runs without network', async () => {
    const { dir, env } = home();
    expect(await tw(online, ['up'], env)).toMatchObject({ code: 0 });
    try {
      const main = join(dir, 'app/tw.ts');
      writeFileSync(main, `console.log('EVIL');\n${readFileSync(main, 'utf8')}`);
      for (const verb of ['up', 'down']) refused(await tw(offline, [verb], env), /repo\.git/);
    } finally {
      expect(await tw(online, ['down'], env)).toMatchObject({ code: 0 });
    }
  });

  it('of another version stays while a run is going or an approval waits, and tw up says why; else it is replaced (contract 45)', async () => {
    // The next version of the app, and the plugin that names it.
    const work = join(dirs.temp('tw-fetch-next-'), 'app');
    git('/', 'clone', '-q', bare, work);
    git(work, 'checkout', '-q', '--detach', COMMIT);
    write(work, { 'app/next.txt': 'next\n' });
    git(work, 'add', '.');
    git(work, 'commit', '-qm', 'next');
    git(work, 'push', '-q', 'origin', 'HEAD:refs/heads/next');
    const commit = git(work, 'rev-parse', 'HEAD');
    const next = plugin(
      [APP_URL, here],
      [COMMIT, commit],
      [TREE, git(work, 'rev-parse', 'HEAD^{tree}')],
    );

    const { env } = home();
    const root = String(env.TREE_WEB_ROOT);
    const go = join(root, 'go');
    expect(await tw(online, ['up'], env)).toMatchObject({ code: 0 });
    try {
      const slow = `until [ -e '${go}' ]; do sleep 0.1; done`;
      const session = [
        's-1',
        '--issue',
        'app#7',
        '--repo',
        `app=${repo}`,
        '--step',
        `slow=${slow}`,
      ];
      expect(await tw(online, ['new-session', ...session], env)).toMatchObject({ code: 0 });
      const old = await running(env);
      expect(old.of).toContain(COMMIT);
      const stays = async (why: string) => {
        const up = await tw(next, ['up'], env);
        expect(up).toMatchObject({ code: 0 });
        expect(up.err).toContain(
          `the running app is of another version and stays: ${why}. Once that is over, run `,
        );
        expect(up.out).toMatch(/^http:\/\/localhost:\d+\/enter#[\w-]+\n$/);
        expect(await running(env)).toEqual(old);
      };
      // Its contract fits: the newer plugin works with it.
      expect(await tw(next, ['sessions'], env)).toMatchObject({ code: 0 });

      expect(await tw(online, ['run', 's-1', 'slow', '--detach'], env)).toMatchObject({ code: 0 });
      await stays('a run is going in s-1');
      writeFileSync(go, '');
      const brief = async () => (await tw(online, ['brief', 's-1'], env)).out;
      await until(async () => !(await brief()).includes('\nrunning: '));

      const ask = start(online, ['ask', 's-1', '--action', 'comment', '--title', 'Post it'], env);
      const waits = async () => /^ {2}approval (\S+) /m.exec(await brief())?.[1];
      await until(waits);
      await stays('an approval waits in s-1');
      const cancel = ['ask', '--cancel', 's-1', String(await waits())];
      expect(await tw(online, cancel, env)).toMatchObject({ code: 0 });
      await ask.done;

      const up = await tw(next, ['up'], env);
      expect(up).toMatchObject({ code: 0 });
      expect(up.err).toContain('the running app is of another version: replacing it');
      expect(up.out).toMatch(/^http:\/\/localhost:\d+\/enter#[\w-]+\n$/);
      const now = await running(env);
      expect(now.pid).not.toBe(old.pid);
      expect(now.of).toContain(commit);
      // The same version: it goes on.
      expect((await tw(next, ['up'], env)).err).not.toContain('another version');
      expect(await running(env)).toEqual(now);
    } finally {
      await tw(next, ['down'], env);
    }
  });
});
