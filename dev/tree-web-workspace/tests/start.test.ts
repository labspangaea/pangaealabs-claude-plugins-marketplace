/** The app started by a verb of `tw` that finds it off: which environment it gets, two at once, and when it can't. */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stubbed } from './stubbed';
import { withApp } from './agentkit';
import { freePort, tempDirs, until, write } from './testkit';

setDefaultTimeout(40_000);
const { dirs, root, tw, start, clean } = stubbed();
beforeAll(() => start('s-1'));
afterAll(clean);

const starts = () => readFileSync(join(root, 'server.log'), 'utf8').match(/^tree-web on /gm);

describe('a verb that finds the app off', () => {
  // An empty HOME: the judge is not installed there, so none runs.
  const env = { HOME: dirs.temp('tw-start-home-'), TREE_WEB_PORT: freePort() };
  afterAll(async () => {
    await tw(['down'], env).done;
  });

  it('starts one app, also when two ask at once, without the guard’s programs of the caller', async () => {
    const stubs = dirs.temp('tw-start-stubs-');
    const ran = join(stubs, 'ran');
    for (const name of ['judge', 'gitleaks']) {
      write(stubs, { [name]: `#!/bin/sh\necho ${name} >> '${ran}'\necho '[]'\n` });
      chmodSync(join(stubs, name), 0o755);
    }
    const own = {
      TREE_WEB_JUDGE: join(stubs, 'judge'),
      TREE_WEB_GITLEAKS: join(stubs, 'gitleaks'),
    };
    const said = await Promise.all([1, 2].map(() => tw(['store'], { ...env, ...own }).done));
    expect(said.map((r) => r.code)).toEqual([0, 0]);
    expect(said[0]?.err).toContain('starting it on port');
    expect(starts()).toHaveLength(1);
    // `tw down` stops the pid that is written: the one that answers, not the one that came second.
    const health = await fetch(`http://127.0.0.1:${env.TREE_WEB_PORT}/health`);
    expect(await health.json()).toMatchObject({
      pid: Number(readFileSync(join(root, 'server.pid'), 'utf8')),
    });
    // The guard of that app: whatever it says, it asked neither of the caller's programs.
    await tw(['guard', 's-1', 'a normal text'], { ...env, ...own }).done;
    expect(existsSync(ran)).toBe(false);
    expect(starts()).toHaveLength(1);
  });

  it('ends with the temporary folder it is on, when a test leaves it', async () => {
    const own = tempDirs();
    const at = own.temp('tw-start-left-');
    const left = { ...env, TREE_WEB_ROOT: at, TREE_WEB_PORT: freePort() };
    expect(await tw(['store'], left).done).toMatchObject({ code: 0 });
    const health = () =>
      fetch(`http://127.0.0.1:${left.TREE_WEB_PORT}/health`).then(
        () => true,
        () => false,
      );
    expect(await health()).toBe(true);
    own.clean();
    await until(async () => !(await health()));
  });

  it('starts on a port that something held only for a moment, as another start does when it looks', async () => {
    const own = { ...env, TREE_WEB_ROOT: dirs.temp('tw-start-held-'), TREE_WEB_PORT: freePort() };
    let asked = false;
    const held = Bun.listen({
      hostname: '127.0.0.1',
      port: Number(own.TREE_WEB_PORT),
      socket: {
        data: (socket) => {
          socket.end();
          if (!asked) setTimeout(() => void held.stop(true), 150);
          asked = true;
        },
      },
    });
    try {
      expect(await tw(['serve', '--detach'], own).done).toMatchObject({ code: 0 });
      expect(asked).toBe(true);
    } finally {
      held.stop(true);
      await tw(['down'], own).done;
    }
  });

  it('passes on the ssh agent, the proxy and where gh and glab keep their login, and nothing that changes the judge or bun', async () => {
    await tw(['down'], env).done;
    const bin = dirs.temp('tw-start-bin-');
    const seen = join(bin, 'env');
    // The app's own gitleaks, by PATH: it is run with the app's environment.
    write(bin, { gitleaks: `#!/bin/sh\nenv > '${seen}'\necho '[]'\n` });
    chmodSync(join(bin, 'gitleaks'), 0o755);
    // It answers, so that a request to this computer sent through it is not taken for "off".
    const got: string[] = [];
    const proxy = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (req) => {
        got.push(req.url);
        return new Response('no', { status: 502 });
      },
    });
    const at = `http://127.0.0.1:${String(proxy.port)}`;
    const both = (name: string, value: string) => ({ [name]: value, [name.toLowerCase()]: value });
    const passed = {
      SSH_AUTH_SOCK: join(bin, 'agent.sock'),
      GH_CONFIG_DIR: join(bin, 'gh'),
      GLAB_CONFIG_DIR: join(bin, 'glab'),
      ...both('HTTP_PROXY', at),
      ...both('HTTPS_PROXY', at),
      ...both('ALL_PROXY', at),
    };
    const dropped = {
      ANTHROPIC_BASE_URL: at,
      NODE_OPTIONS: '--no-warnings',
      BUN_OPTIONS: '--no-install',
      GIT_SSH_COMMAND: 'false',
      GH_TOKEN: 'a token',
      XDG_CONFIG_HOME: bin,
      TREE_WEB_GUARD_MODEL: 'none',
      TREE_WEB_GUARD_MODEL_ELEVATED: 'none',
    };
    const more = {
      ...env,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      ...both('NO_PROXY', 'x.test'),
    };
    try {
      const r = await tw(['guard', 's-1', 'a normal text'], { ...more, ...passed, ...dropped })
        .done;
      expect(r.err).toContain('starting it on port');
      const has = Object.fromEntries(
        readFileSync(seen, 'utf8')
          .split('\n')
          .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
      );
      // This computer is not reached through the proxy.
      expect(has).toMatchObject({ ...passed, ...both('NO_PROXY', 'x.test,127.0.0.1,[::1]') });
      expect(Object.keys(dropped).filter((name) => name in has)).toEqual([]);
      expect(got).toEqual([]);
    } finally {
      await proxy.stop(true);
    }
  });
});

it('installs the judge again each time it is asked, says how far it is, and leaves the caller’s judge alone', async () => {
  const bin = dirs.temp('tw-install-bin-');
  const calls = join(bin, 'calls');
  write(bin, {
    uv: `#!/bin/sh\necho "$1" >> '${calls}'\n[ "$1" = venv ] || exit 0\nmkdir -p "$4/bin" && touch "$4/bin/python"\n`,
  });
  chmodSync(join(bin, 'uv'), 0o755);
  const env = {
    HOME: dirs.temp('tw-install-home-'),
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    TREE_WEB_ROOT: dirs.temp('tw-install-root-'),
    TREE_WEB_PORT: freePort(),
    // An app that has it installs none: this one was started by `tw`, and has not.
    TREE_WEB_JUDGE: join(bin, 'mine'),
  };
  try {
    for (const times of [1, 2]) {
      const { code, out, err } = await tw(['guard', '--install'], env).done;
      expect({ code, out }).toEqual({ code: 0, out: '' });
      expect(err).toMatch(
        /installing the guard’s judge, once.*\nthe guard’s judge is installed\n$/,
      );
      expect(readFileSync(calls, 'utf8')).toBe('venv\npip\n'.repeat(times));
    }
  } finally {
    await tw(['down'], env).done;
  }
});

it('tw up installs the judge also where a verb of tw started the app, which goes on as it is', async () => {
  const [home, bin] = [dirs.temp('tw-up-home-'), dirs.temp('tw-up-bin-')];
  const calls = join(bin, 'calls');
  write(bin, {
    uv: `#!/bin/sh\necho "$1" >> '${calls}'\n[ "$1" = venv ] || exit 0\nmkdir -p "$4/bin" && touch "$4/bin/python"\n`,
  });
  chmodSync(join(bin, 'uv'), 0o755);
  const env = {
    HOME: home,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    TREE_WEB_ROOT: dirs.temp('tw-up-root-'),
    TREE_WEB_PORT: freePort(),
    TREE_WEB_JUDGE: '',
  };
  const pid = () => readFileSync(join(env.TREE_WEB_ROOT, 'server.pid'), 'utf8');
  try {
    expect((await tw(['config'], env).done).err).toContain('starting it on port');
    const before = pid();
    expect(existsSync(calls)).toBe(false);
    const first = await tw(['up'], env).done;
    expect(first).toMatchObject({ code: 0 });
    expect(first.out).toStartWith(`http://localhost:${env.TREE_WEB_PORT}/enter#`);
    expect(first.err).toContain('the guard’s judge is installed\n');
    // Installed: the next one only looks.
    expect((await tw(['up'], env).done).err).not.toContain('judge');
    expect(readFileSync(calls, 'utf8')).toBe('venv\npip\n');
    expect(pid()).toBe(before);
  } finally {
    await tw(['down'], env).done;
  }
});

describe('an app that can’t start', () => {
  it('is exit 1, and 3 for what the user would answer on the page', async () => {
    const env = { TREE_WEB_PORT: '1' };
    const question = ['question', 's-1', 'Go?', '--option', 'a=Yes', '--option', 'b=No'];
    for (const [args, code] of [
      [['send', 's-1', 'hello'], 1],
      [['brief', 's-1'], 1],
      [['config'], 1],
      [question, 3],
    ] as const) {
      const r = await tw([...args], env).done;
      expect({ args, code: r.code, out: r.out }).toEqual({ args, code, out: '' });
      expect(r.err).toContain('port 1 is held by something else');
    }
  });

  it('is never started by the hook', async () => {
    const env = { TREE_WEB_PORT: freePort() };
    const event = JSON.stringify({ hook_event_name: 'SessionStart', cwd: '/' });
    expect(await tw(['hook'], env, event).done).toEqual({ code: 0, out: '', err: '' });
    await expect(fetch(`http://127.0.0.1:${env.TREE_WEB_PORT}/health`)).rejects.toThrow();
  });
});

describe('withApp', () => {
  it('gives no app to a root outside the temp folder, and says why one did not start', () => {
    const args = ['brief', 's-1'];
    const outside = { TREE_WEB_ROOT: '/no/such/root' };
    expect(withApp(args, outside)).toEqual({ ...outside, TREE_WEB_PORT: '2' });
    const late = { ...process.env, TREE_WEB_ROOT: dirs.temp('tw-late-') };
    expect(() => withApp(args, late, 0)).toThrow('no app for tw brief s-1: ');
  });
});
