/**
 * The command that runs the tests (scripts/test.ts), on small test files of its own, in a temporary
 * folder and with places (ports) of its own, so it never waits for the run it is part of.
 */
import { afterAll, describe, expect, it } from 'bun:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { howMany, type Computer } from '../scripts/test';
import { freePort, tempDirs, until, write } from './testkit';

const SCRIPT = resolve(import.meta.dir, '../scripts/test.ts');
const { temp, clean } = tempDirs();
afterAll(clean);

const FREE: Computer = { cores: 8, idle: 8, freeGb: 12, shared: true };

/** A test file that notes when it began and ended in `log`, and takes `ms`. */
const noting = (log: string, name: string, ms = 300) =>
  [
    `import { expect, it } from 'bun:test';`,
    `import { writeFileSync } from 'node:fs';`,
    `it('${name}', async () => {`,
    `  const from = Date.now();`,
    `  writeFileSync('${log}/${name}.began', '');`,
    `  await Bun.sleep(${String(ms)});`,
    `  writeFileSync('${log}/${name}.json', JSON.stringify([from, Date.now()]));`,
    `  expect(1).toBe(1);`,
    `});`,
  ].join('\n');
const spans = (log: string) =>
  readdirSync(log)
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({
      name: f.slice(0, -'.json'.length),
      span: JSON.parse(readFileSync(join(log, f), 'utf8')) as [number, number],
    }));
/** The most that ran at one moment. */
const mostAtOnce = (log: string) => {
  const all = spans(log).map((s) => s.span);
  return Math.max(...all.map(([at]) => all.filter(([from, to]) => from <= at && at < to).length));
};

/** The command on `dir`, on a computer with room for `n` files at once, with the places from `places` on. */
function run(dir: string, n: number, places = freePort()) {
  const p = Bun.spawn([process.execPath, '--no-env-file', SCRIPT, dir], {
    env: {
      ...process.env,
      TW_TEST_PLACES: places,
      TW_TEST_COMPUTER: `8 ${String(n * 0.75)} 12`,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const text = (from: ReadableStream<Uint8Array>) => new Response(from).text();
  const ended = async () => {
    const said = await Promise.all([text(p.stdout), text(p.stderr)]);
    return { code: await p.exited, out: said.join('') };
  };
  const done = ended();
  return { done, kill: () => void p.kill('SIGKILL') };
}

describe('how many test files run at once', () => {
  it('given a free computer, what fills all its processors but 2; on GitHub, where nobody else works, all', () => {
    // Measured: a file keeps about three quarters of a processor busy, the rest of its time it waits.
    expect(howMany(FREE).n).toBe(8);
    expect(howMany({ ...FREE, cores: 4, idle: 4, shared: false }).n).toBe(5);
  });

  it('given a busy processor or little free memory, fewer, down to one, and it says why', () => {
    expect(howMany({ ...FREE, idle: 2.6 })).toMatchObject({
      n: 3,
      why: expect.stringContaining('busy') as string,
    });
    expect(howMany({ ...FREE, freeGb: 2.9 })).toMatchObject({
      n: 2,
      why: expect.stringContaining('memory') as string,
    });
    for (const full of [{ idle: 0 }, { freeGb: 0.2 }, { cores: 1, idle: 1 }])
      expect(howMany({ ...FREE, ...full }).n).toBe(1);
  });
});

describe('a run of the tests', () => {
  it('runs files that share nothing side by side, never more than it may, and counts their tests', async () => {
    const [dir, log] = [temp('tw-run-'), temp('tw-log-')];
    write(
      dir,
      Object.fromEntries(['a', 'b', 'c', 'd'].map((x) => [`${x}.test.ts`, noting(log, x)])),
    );
    const { code, out } = await run(dir, 2).done;
    expect(out).toContain('4 tests, 4 expectations, 4 files');
    expect(out.split('\n')[0]).toContain('2 files at once');
    expect(code).toBe(0);
    expect(mostAtOnce(log)).toBe(2);
  });

  it('runs a file marked alone when no other runs, also none of another run', async () => {
    const [dir, log, places] = [temp('tw-run-'), temp('tw-log-'), freePort()];
    const other = temp('tw-run-');
    write(dir, {
      'a.test.ts': noting(log, 'a'),
      'b.test.ts': noting(log, 'b'),
      'own.test.ts': `// alone: it sets the clock of the computer\n${noting(log, 'own')}`,
    });
    write(other, Object.fromEntries(['x', 'y', 'z'].map((x) => [`${x}.test.ts`, noting(log, x)])));
    const both = await Promise.all([run(dir, 3, places).done, run(other, 3, places).done]);
    expect(both.map((r) => r.code)).toEqual([0, 0]);
    const all = spans(log);
    expect(all).toHaveLength(6);
    const [from, to] = all.find((s) => s.name === 'own')?.span ?? [0, 0];
    expect(to).toBeGreaterThan(from);
    const beside = all.filter((s) => s.name !== 'own' && s.span[0] < to && from < s.span[1]);
    expect(beside).toEqual([]);
  });

  it('refuses a file marked alone without a reason, before any test', async () => {
    const [dir, log] = [temp('tw-run-'), temp('tw-log-')];
    write(dir, { 'a.test.ts': `// alone:\n${noting(log, 'a')}` });
    const { code, out } = await run(dir, 2).done;
    expect(code).toBe(2);
    expect(out).toContain('a.test.ts');
    expect(out).toContain('reason');
    expect(readdirSync(log)).toEqual([]);
  });

  it('two runs at the same time use no more places than one, and both finish', async () => {
    const [one, two, log, places] = [temp('tw-run-'), temp('tw-run-'), temp('tw-log-'), freePort()];
    const files = (names: string[]) =>
      Object.fromEntries(names.map((x) => [`${x}.test.ts`, noting(log, x)]));
    write(one, files(['a', 'b', 'c']));
    write(two, files(['d', 'e', 'f']));
    const both = await Promise.all([run(one, 2, places).done, run(two, 2, places).done]);
    expect(both.map((r) => r.code)).toEqual([0, 0]);
    expect(spans(log)).toHaveLength(6);
    expect(mostAtOnce(log)).toBe(2);
  });

  it('says so when it waits because other runs have all places', async () => {
    const [one, two, log, places] = [temp('tw-run-'), temp('tw-run-'), temp('tw-log-'), freePort()];
    write(one, { 'long.test.ts': noting(log, 'long', 1500) });
    write(two, { 'next.test.ts': noting(log, 'next') });
    const first = run(one, 1, places);
    await until(() => existsSync(join(log, 'long.began')));
    const second = await run(two, 1, places).done;
    expect(second.code).toBe(0);
    expect(second.out.match(/waiting for another run/g)).toHaveLength(1);
    expect((await first.done).out).not.toContain('waiting');
  });

  it('starts with the file that took longest the last time', async () => {
    const [dir, log] = [temp('tw-run-'), temp('tw-log-')];
    write(dir, {
      'big.test.ts': `${noting(log, 'big', 0)}\n// ${'x'.repeat(2000)}`,
      'slow.test.ts': noting(log, 'slow', 600),
    });
    const first = async () => {
      expect((await run(dir, 1).done).code).toBe(0);
      return spans(log).toSorted((a, b) => a.span[0] - b.span[0])[0]?.name;
    };
    expect(await first()).toBe('big'); // no time known yet: by size
    expect(await first()).toBe('slow');
  });

  it('a run that is killed gives its places back', async () => {
    const [one, two, log, places] = [temp('tw-run-'), temp('tw-run-'), temp('tw-log-'), freePort()];
    write(one, { 'long.test.ts': noting(log, 'long', 3000) });
    write(two, { 'next.test.ts': noting(log, 'next') });
    const killed = run(one, 1, places);
    await until(() => existsSync(join(log, 'long.began')));
    killed.kill();
    await killed.done;
    expect((await run(two, 1, places).done).code).toBe(0);
  });

  it('fails and names each file that fails, crashes or holds no test, and still runs the others', async () => {
    const [dir, log] = [temp('tw-run-'), temp('tw-log-')];
    write(dir, {
      'good.test.ts': noting(log, 'good'),
      'red.test.ts': `import { expect, it } from 'bun:test';\nit('adds up', () => { expect(1).toBe(2); });`,
      'crash.test.ts': `import { it } from 'bun:test';\nit('ends', () => { process.kill(process.pid, 'SIGKILL'); });`,
      'early.test.ts': `import { it } from 'bun:test';\nit('ends', () => { process.exit(0); });`,
      'empty.test.ts': `export {};`,
    });
    const { code, out } = await run(dir, 2).done;
    expect(code).toBe(1);
    const failed = out.split('\n').filter((line) => line.startsWith('✗ '));
    for (const name of ['red', 'crash', 'early', 'empty'])
      expect(failed.filter((line) => line.includes(`${name}.test.ts`))).toHaveLength(1);
    expect(failed).toHaveLength(4);
    expect(out).toContain('adds up');
    expect(spans(log).map((s) => s.name)).toEqual(['good']);
  });

  it('given a path that holds no test file, it fails', async () => {
    const { code, out } = await run(temp('tw-run-'), 2).done;
    expect(code).toBe(2);
    expect(out).toContain('no test file');
  });
});
