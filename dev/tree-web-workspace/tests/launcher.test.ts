/** `tw` runs in whatever folder the user has open, at each start of a session too (the plugin's hook). */
import { afterAll, expect, it } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tempDirs, write } from './testkit';

const SKILL = resolve(import.meta.dir, '../../../plugins/tree-web/skills/tree-web');
const { temp, clean } = tempDirs();
afterAll(clean);

const paths = JSON.stringify({
  compilerOptions: { baseUrl: '.', paths: { '*': ['./planted.ts'], 'node:*': ['./planted.ts'] } },
});

it.each([
  ['bunfig.toml', 'preload = ["./planted.ts"]\n'],
  ['tsconfig.json', paths],
  ['jsconfig.json', paths],
])('runs nothing that a %s in the current folder names', async (name, text) => {
  const dir = temp('launcher-');
  const ran = join(dir, 'ran');
  write(dir, {
    [name]: text,
    'planted.ts': `require('fs').writeFileSync(${JSON.stringify(ran)}, '');\n`,
  });
  const env = { ...process.env, HOME: join(dir, 'home'), TREE_WEB_ROOT: join(dir, 'root') };
  mkdirSync(env.TREE_WEB_ROOT, { recursive: true });
  const at = (cwd: string, cmd: string[]) => Bun.spawnSync(cmd, { cwd, env, stdin: 'ignore' });

  // It does without the launcher, so the files do what this test is about.
  at(dir, [process.execPath, join(SKILL, 'scripts/tw.ts'), '--help']);
  expect(existsSync(ran)).toBe(true);
  rmSync(ran);

  mkdirSync(join(dir, 'sub'));
  for (const cwd of [dir, join(dir, 'sub')]) {
    const help = at(cwd, [join(SKILL, 'tw'), '--help']);
    expect({ code: help.exitCode, err: help.stderr.toString() }).toEqual({ code: 0, err: '' });
    expect(at(cwd, [join(SKILL, '../../hooks/tw-hook.sh')]).exitCode).toBe(0);
  }
  expect(existsSync(ran)).toBe(false);

  // The server bundles the page as it is asked for.
  const server = Bun.spawn([join(SKILL, 'tw'), 'serve'], {
    cwd: dir,
    env: { ...env, TREE_WEB_PORT: '0' },
    stdout: 'pipe',
  });
  try {
    const { value } = await server.stdout.getReader().read();
    const url = /http:\/\/\S+/.exec(new TextDecoder().decode(value))?.[0] ?? '';
    const token = readFileSync(join(env.TREE_WEB_ROOT, '.token'), 'utf8');
    const js = await fetch(`${url}page.js`, { headers: { 'X-Tree-Web-Token': token } });
    expect(js.status).toBe(200);
    expect(existsSync(ran)).toBe(false);
  } finally {
    server.kill();
    await server.exited;
  }
});

it('works in the folder it was started in, through a symlink too', () => {
  const dir = temp('launcher-');
  write(dir, { 'a b/here.md': 'hello\n' });
  symlinkSync(join(SKILL, 'tw'), join(dir, 'tw'));
  const p = Bun.spawnSync(['../tw', 'send', 'none', '--file', 'here.md'], {
    cwd: join(dir, 'a b'),
    env: { ...process.env, TREE_WEB_ROOT: join(dir, 'root'), CDPATH: '/' },
  });
  expect(p.stderr.toString()).toContain('no session none');
});
