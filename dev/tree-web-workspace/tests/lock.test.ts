import { afterAll, expect, it, setDefaultTimeout } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { withLock, withLongLock } from '../../../plugins/tree-web/skills/tree-web/scripts/lock';
import { tempDirs } from './testkit';

setDefaultTimeout(20_000);
const dirs = tempDirs();
afterAll(dirs.clean);
const LOCK = resolve(import.meta.dir, '../../../plugins/tree-web/skills/tree-web/scripts/lock.ts');

/** A process running `code`, with the two locks imported, `fs` and the temp folder `root`. */
const spawn = (root: string, code: string) =>
  Bun.spawn(
    [
      process.execPath,
      '--no-env-file',
      '-e',
      `const { withLock, withLongLock } = await import(${JSON.stringify(LOCK)});
       const fs = await import('node:fs'); const root = ${JSON.stringify(root)};
       ${code}`,
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  );

/** Says so when another holder is inside too, and adds one to a counter without any lock of its own. */
const WORK = `
  fs.writeFileSync(root + '/in', '', { flag: 'wx' });
  const n = Number(fs.readFileSync(root + '/n', 'utf8'));
  Bun.sleepSync(1);
  fs.writeFileSync(root + '/n', String(n + 1));
  fs.rmSync(root + '/in');`;

const LOCKS = {
  withLock: `for (let i = 0; i < 15; i++) withLock(root, 'x', () => {${WORK}});`,
  withLongLock: `for (let i = 0; i < 4; i++) await withLongLock(root, 'x', 15000, async () => {${WORK} await Bun.sleep(1); });`,
};
for (const [name, code] of Object.entries(LOCKS))
  it(`${name}: never two holders and no change lost, also after a holder was killed`, async () => {
    const root = dirs.temp('tw-lock-');
    writeFileSync(join(root, 'n'), '0');
    const dead = spawn(
      root,
      `withLock(root, 'x', () => { fs.writeFileSync(root + '/held', ''); Bun.sleepSync(60000); });`,
    );
    while (!existsSync(join(root, 'held'))) await Bun.sleep(10);
    const all = Array.from({ length: 6 }, () => spawn(root, code));
    await Bun.sleep(100);
    expect(readFileSync(join(root, 'n'), 'utf8')).toBe('0'); // they wait for the live holder
    dead.kill('SIGKILL');
    for (const p of all) {
      expect(await new Response(p.stderr).text()).toBe('');
      expect(await p.exited).toBe(0);
    }
    expect(Number(readFileSync(join(root, 'n'), 'utf8'))).toBe(name === 'withLock' ? 90 : 24);
  });

it('withLock may be nested, gives the lock back after a throw, and names what it waited for', async () => {
  const root = dirs.temp('tw-lock-');
  const boom = () =>
    withLock(root, 'x', () =>
      withLock(root, 'x', () => {
        throw new Error('boom');
      }),
    );
  expect(boom).toThrow('boom');
  expect(withLock(root, 'x', () => withLock(root, 'y', () => 1))).toBe(1);
  await withLongLock(root, 'x', 0, async () => {
    await Bun.sleep(1);
    expect(() => withLock(root, 'x', () => 1, 20)).toThrow('lock x');
    await expect(withLongLock(root, 'x', 20, () => Promise.resolve(1))).rejects.toThrow('lock x');
  });
  expect(withLock(root, 'x', () => 2)).toBe(2);
});
