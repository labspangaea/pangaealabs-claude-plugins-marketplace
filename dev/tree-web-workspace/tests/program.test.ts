/**
 * The commands of `tw` that are the app's own program (tw.ts), which `tw` (tw-cli.ts) starts in its place
 * (start.ts `runProgram`): the same terminal, environment, streams, signals and exit code.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runProgram } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/start';
import { LAUNCHER } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/launcher';
import { stubbed } from './stubbed';
import { freePort, write } from './testkit';

setDefaultTimeout(40_000);
const { dirs, root, tw, start, clean } = stubbed();
beforeAll(() => start('s-1'));
afterAll(clean);

const alone = () => ({
  TREE_WEB_ROOT: dirs.temp('tw-program-'),
  TREE_WEB_PORT: freePort(),
  TREE_WEB_LAN_PORT: '0',
  TREE_WEB_SETUP_PORT: '0',
});
/** The pid of the app on `port`; undefined when none answers. */
const pidAt = (port: string) =>
  fetch(`http://127.0.0.1:${port}/health`).then(
    async (res) => ((await res.json()) as { pid: number }).pid,
    () => undefined,
  );
const answers = async (port: string) => (await pidAt(port)) !== undefined;
/** Leaves no app on `port` when the test failed. */
const stopAt = async (port: string) => {
  const pid = await pidAt(port);
  if (pid !== undefined) process.kill(pid, 'SIGKILL');
};
/** Waits until `is` holds, and fails when it never does. */
const until = async (is: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 200; i++) {
    if (await is()) return;
    await Bun.sleep(50);
  }
  throw new Error('it never happened');
};

it('tw up gives the app the environment of its caller, and its link alone on stdout', async () => {
  const seen = join(dirs.temp('tw-program-seen-'), 'env');
  const bin = dirs.temp('tw-program-bin-');
  write(bin, { gitleaks: `#!/bin/sh\nenv > '${seen}'\necho '[]'\n` });
  chmodSync(join(bin, 'gitleaks'), 0o755);
  const own = { TREE_WEB_GITLEAKS: join(bin, 'gitleaks'), TREE_WEB_GUARD_MODEL: 'mine' };
  const { TREE_WEB_ROOT: _root, ...ports } = alone();
  const env = { ...ports, ...own, GH_TOKEN: 'x y' };
  try {
    const up = await tw(['up'], env).done;
    const link = `http://localhost:${env.TREE_WEB_PORT}/enter#`;
    expect(up).toMatchObject({ code: 0 });
    expect(up.out).toMatch(new RegExp(`^${link}[\\w-]+\\n$`));
    expect(up.err).toContain('This link lets one browser in');
    expect(up.err).not.toContain('/enter#');
    // The app runs the guard: with the programs `tw up` had, not with those of this call.
    const other = { TREE_WEB_PORT: env.TREE_WEB_PORT, TREE_WEB_GITLEAKS: '/no/such' };
    expect(await tw(['guard', 's-1', 'a normal text'], other).done).toMatchObject({ code: 0 });
    const has = readFileSync(seen, 'utf8').split('\n');
    for (const [name, value] of Object.entries(env)) expect(has).toContain(`${name}=${value}`);
  } finally {
    await tw(['down'], env).done;
  }
});

describe('a signal', () => {
  it.each(['SIGTERM', 'SIGINT', 'SIGHUP'] as const)(
    '%s to tw serve stops the server, and tw ends by it',
    async (signal) => {
      const env = alone();
      const p = Bun.spawn([LAUNCHER, 'serve'], {
        env: { ...process.env, ...env },
        stdout: 'ignore',
        stderr: 'ignore',
      });
      try {
        await until(() => answers(env.TREE_WEB_PORT));
        p.kill(signal);
        await until(() => p.signalCode === signal);
        expect(await answers(env.TREE_WEB_PORT)).toBe(false);
      } finally {
        await stopAt(env.TREE_WEB_PORT);
      }
    },
  );

  it('^C in a terminal stops it too', async () => {
    const env = alone();
    let shown = '';
    const p = Bun.spawn([LAUNCHER, 'serve'], {
      env: { ...process.env, ...env },
      terminal: { data: (_terminal, data) => void (shown += new TextDecoder().decode(data)) },
    });
    try {
      await until(() => shown.includes('tree-web on '));
      p.terminal?.write('\u0003');
      await until(() => p.signalCode === 'SIGINT');
      expect(await answers(env.TREE_WEB_PORT)).toBe(false);
    } finally {
      await stopAt(env.TREE_WEB_PORT);
      p.terminal?.close();
    }
  });
});

it('the exit code is the program’s, also from within', async () => {
  expect(await runProgram(['passkey'])).toBe(2);
});

it('an app of the version before this one: tw says what to do, and tw down stops it', async () => {
  const env = alone();
  const old = dirs.temp('tw-program-old-');
  // It looks as `tw up` of that version left it: `…/scripts/tw.ts serve`, and its pid in the root. Its
  // own `down` is the one that stops it.
  write(old, {
    'scripts/tw.ts': `const file = process.env.TREE_WEB_ROOT + '/server.pid';
if (process.argv[2] === 'down') {
  const pid = Number(await Bun.file(file).text());
  process.kill(pid);
  await Bun.file(file).delete();
  console.log(\`stopped (pid \${String(pid)})\`);
} else Bun.serve({ hostname: '127.0.0.1', port: Number(process.env.TREE_WEB_PORT),
  fetch: () => Response.json({ ok: true, pid: process.pid, proof: 'x' }) });`,
  });
  const p = Bun.spawn([process.execPath, '--no-env-file', join(old, 'scripts/tw.ts'), 'serve'], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'ignore', 'ignore'],
    detached: true,
  });
  try {
    await until(() => answers(env.TREE_WEB_PORT));
    writeFileSync(join(env.TREE_WEB_ROOT, 'server.pid'), String(p.pid));
    const asked = await tw(['sessions'], env).done;
    expect(asked).toMatchObject({ code: 1, out: '' });
    expect(asked.err).toMatch(/run \S.*\/tree-web\/tw down, then \S.*\/tree-web\/tw up\n$/);
    expect(await tw(['down'], env).done).toMatchObject({
      code: 0,
      out: `stopped (pid ${String(p.pid)})\n`,
    });
    await p.exited;
    expect(existsSync(join(env.TREE_WEB_ROOT, 'server.pid'))).toBe(false);
  } finally {
    p.kill('SIGKILL');
  }
});
