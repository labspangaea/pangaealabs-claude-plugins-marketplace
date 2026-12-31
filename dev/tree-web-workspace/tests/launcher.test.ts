/** `tw` runs in whatever folder the user has open, at each start of a session too (the plugin's hook). */
import { afterAll, expect, it } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { withApp } from './agentkit';
import { newSession } from './runs.suite';
import { stubbed } from './stubbed';
import { git, saidOf, write, type Env } from './testkit';

const SKILL = resolve(import.meta.dir, '../../../plugins/tree-web/skills/tree-web');
const LAUNCHER = join(SKILL, 'tw');
const NO_PHONE = { TREE_WEB_LAN_PORT: '0', TREE_WEB_SETUP_PORT: '0' };
const { dirs, root, repo, clean } = stubbed();
afterAll(clean);

const paths = JSON.stringify({
  compilerOptions: { baseUrl: '.', paths: { '*': ['./planted.ts'], 'node:*': ['./planted.ts'] } },
});

it.each([
  ['bunfig.toml', 'preload = ["./planted.ts"]\n'],
  ['tsconfig.json', paths],
  ['jsconfig.json', paths],
])(
  'runs nothing that a %s in the current folder names',
  async (name, text) => {
    const dir = dirs.temp('launcher-');
    const ran = join(dir, 'ran');
    write(dir, {
      [name]: text,
      'planted.ts': `require('fs').writeFileSync(${JSON.stringify(ran)}, '');\n`,
    });
    const at = (cwd: string, cmd: string[], env = process.env) =>
      Bun.spawnSync(cmd, { cwd, env, stdin: 'ignore' });

    // It does without the launcher, so the files do what this test is about.
    at(dir, [process.execPath, join(SKILL, 'scripts/agent/tw-cli.ts'), '--help']);
    expect(existsSync(ran)).toBe(true);
    rmSync(ran);

    const s = `s-${name.split('.')[0] ?? ''}`;
    await newSession(root, s, {
      issue: 'app#7',
      repos: [{ name: 'app', path: repo, ref: 'HEAD' }],
      steps: { ok: { repo: 'app', cmd: 'true' } },
    });
    mkdirSync(join(dir, 'sub'));
    const env = { ...process.env, TREE_WEB_ROOT: root };
    for (const cwd of [dir, join(dir, 'sub')]) {
      const planted = (what: string) => ({ what, cwd, ran: existsSync(ran) });
      const none = (what: string) => ({ what, cwd, ran: false });
      const help = at(cwd, [LAUNCHER, '--help'], env);
      expect({ code: help.exitCode, err: help.stderr.toString() }).toEqual({ code: 0, err: '' });
      expect(planted('tw')).toEqual(none('tw'));
      expect(at(cwd, [join(SKILL, '../../hooks/tw-hook.sh')], env).exitCode).toBe(0);
      expect(planted('the hook')).toEqual(none('the hook'));
      // This one goes on to the app's program, and the next to a worker of its own.
      expect(at(cwd, [LAUNCHER, 'devices'], env).stdout.toString()).toBe('[]\n');
      expect(planted('the app')).toEqual(none('the app'));
      const run = ['run', s, 'ok', '--detach'];
      expect(at(cwd, [LAUNCHER, ...run], withApp(run, env)).exitCode).toBe(0);
      expect(planted('the worker')).toEqual(none('the worker'));
    }

    // The server bundles the page as it is asked for.
    const own = dirs.temp('launcher-root-');
    const server = Bun.spawn([LAUNCHER, 'serve'], {
      cwd: dir,
      env: { ...env, TREE_WEB_ROOT: own, TREE_WEB_PORT: '0', ...NO_PHONE },
      stdout: 'pipe',
    });
    try {
      const { value } = await server.stdout.getReader().read();
      const url = /http:\/\/\S+/.exec(new TextDecoder().decode(value))?.[0] ?? '';
      const token = readFileSync(join(own, '.token'), 'utf8');
      const js = await fetch(`${url}page.js`, { headers: { 'X-Tree-Web-Token': token } });
      expect(js.status).toBe(200);
      expect(existsSync(ran)).toBe(false);
    } finally {
      server.kill();
      await server.exited;
    }
  },
  60_000,
);

it('works in the folder it was started in, through a symlink too, and so does the app’s program', () => {
  const dir = dirs.temp('launcher-');
  write(dir, { 'a b/here.md': 'hello\n' });
  symlinkSync(LAUNCHER, join(dir, 'tw'));
  const tw = (args: string[], env: Env) =>
    Bun.spawnSync(['../tw', ...args], {
      cwd: join(dir, 'a b'),
      env: { ...process.env, CDPATH: '/', ...env },
    });
  const send = ['send', 'none', '--file', 'here.md'];
  const p = tw(send, withApp(send, { ...process.env, TREE_WEB_ROOT: root }));
  expect(p.stderr.toString()).toContain('no session none');
  const url = `file://${dir}/store.git`;
  git(dir, 'init', '-q', '--bare', 'store.git');
  const set = tw(['store', 'set', url], { TREE_WEB_ROOT: 'own root' });
  expect({ code: set.exitCode, err: saidOf(set.stderr.toString()) }).toEqual({ code: 0, err: '' });
  expect(readFileSync(join(dir, 'a b/own root/store.json'), 'utf8')).toContain(url);
});
