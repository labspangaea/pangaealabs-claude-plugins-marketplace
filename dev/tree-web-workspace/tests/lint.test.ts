import { describe, expect, it } from 'bun:test';
import { ESLint } from 'eslint';
import { join } from 'node:path';
import { DEV, ROOT, importCycles } from '../scripts/lint';

// Else typescript-eslint reads the file from the disk.
process.env.TSESTREE_SINGLE_RUN = 'false';
/** One for all tests here: loading it with its rules takes seconds, a text takes a moment. */
const eslint = new ESLint({ cwd: ROOT, overrideConfigFile: join(ROOT, DEV, 'eslint.config.mjs') });
/** What ESLint says of `lines` as the text of `file`. */
const lint = async (file: string, lines: string[]) => {
  const [found] = await eslint.lintText(lines.join('\n'), { filePath: join(ROOT, file) });
  return found?.messages ?? [];
};
const TEST_FILE = 'dev/tree-web-workspace/tests/lint.test.ts';

describe('lint: import cycles', () => {
  it('finds none in a star around one module, and names each cycle by its path', () => {
    const star = new Map([
      ['tw.ts', ['tree.ts', 'guard.ts']],
      ['tree.ts', []],
      ['guard.ts', ['tree.ts']],
    ]);
    expect(importCycles(star)).toEqual([]);
    star.set('tree.ts', ['tw.ts']);
    expect(importCycles(star)).toEqual(['tw.ts → tree.ts → tw.ts']);
  });
});

describe('the border between the parts (tree-web/border)', () => {
  /** The lines of `lines`, as the text of `file`, that the rule refuses. */
  const refused = async (file: string, lines: string[]) =>
    (await lint(`plugins/tree-web/skills/tree-web/scripts/${file}`, lines))
      .filter((m) => m.ruleId === 'tree-web/border')
      .map((m) => lines[m.line - 1]);
  const crossing = (to: string) => [
    `import { a } from '../${to}';`,
    `import type { B } from '../${to}';`,
    `export type C = import('../${to}').C;`,
    `await import('../${to}');`,
    `require('../${to}');`,
    `import.meta.resolve('../${to}.ts');`,
    `new URL('../${to}.ts', import.meta.url);`,
    `join(import.meta.dir, '../${to}.ts');`,
    `join(import.meta.dir, '../../references/x.md');`,
  ];
  const fine = [`import { d } from '../shared/wire';`, `join(import.meta.dir, 'x.html');`];

  it.each([
    ['agent/start.ts', 'app/lock'],
    ['shared/git.ts', 'app/lock'],
    ['shared/git.ts', 'agent/asks'],
  ])('%s takes nothing of %s', async (file, to) => {
    expect(await refused(file, [...crossing(to), ...fine])).toEqual(crossing(to));
  });

  it('no module of the agent part names the app’s program in this folder: it is the fetched one', async () => {
    const start = `join(import.meta.dir, '../app/tw.ts');`;
    for (const file of ['agent/start.ts', 'agent/program.ts'])
      expect(await refused(file, [start])).toEqual([start]);
  });

  it('launcher.ts of the agent part alone names the command beside scripts/', async () => {
    const tw = `join(import.meta.dir, '../..', 'tw');`;
    expect(await refused('agent/launcher.ts', [tw])).toEqual([]);
    for (const file of ['agent/asks.ts', 'shared/verbs.ts'])
      expect(await refused(file, [tw])).toEqual([tw]);
  });
});

describe('tests first: what lint says of a test (eslint-rules/tests-first.mjs)', () => {
  /** What lint says of `lines` as a test file: `rule line`, a warning with a `?`. */
  const said = async (lines: string[]) =>
    (await lint(TEST_FILE, lines))
      .filter((m) => /^(tree-web\/|no-restricted-syntax)/.test(m.ruleId ?? ''))
      .map((m) => `${String(m.ruleId)}${m.severity === 1 ? '?' : ''} ${String(m.line)}`);
  const MOCKS = 'tree-web/few-mocks';
  const inTest = (...lines: string[]) => [`it('keeps the order', () => {`, ...lines, '});'];

  it('given a module of tw’s own that is replaced, it fails, and says to use the real one', async () => {
    const lines = [
      `import * as store from '../app/store';`,
      `import { door } from './door';`,
      `mock.module('../app/store', () => ({}));`,
      `spyOn(store, 'save');`,
      `spyOn(door, 'open');`,
    ];
    expect(await said(lines)).toEqual([`${MOCKS} 3`, `${MOCKS} 4`, `${MOCKS} 5`]);
    expect((await lint(TEST_FILE, lines)).find((m) => m.ruleId === MOCKS)?.message).toContain(
      'use the real one',
    );
  });

  it.each([
    ['the network', `globalThis.fetch = answer;`],
    ['the network, spied on', `spyOn(globalThis, 'fetch');`],
    ['the clock', `setSystemTime(new Date());`],
    ['the time', `spyOn(Date, 'now');`],
    ['random numbers', `spyOn(Math, 'random');`],
    ['random ids', `spyOn(crypto, 'randomUUID');`],
    ['a network module', `mock.module('node:http', () => ({}));`],
  ])('given %s, it passes', async (_what, line) => {
    expect(await said(inTest(line))).toEqual([]);
  });

  it('given 3 replaced things in one test, it fails; 2, or the same one twice, pass', async () => {
    const [net, clock, random] = [
      `globalThis.fetch = answer;`,
      `setSystemTime(new Date());`,
      `spyOn(Math, 'random');`,
    ];
    expect(await said(inTest(net, clock))).toEqual([]);
    expect(await said(inTest(net, clock, `setSystemTime();`, `globalThis.fetch = real;`))).toEqual(
      [],
    );
    expect(await said(inTest(net, clock, random))).toEqual([`${MOCKS} 1`]);
  });

  it('given what is replaced before each test, it counts for each test', async () => {
    const before = [
      `beforeEach(() => {`,
      `globalThis.fetch = answer;`,
      `setSystemTime(now);`,
      '});',
    ];
    const test = inTest(`spyOn(Math, 'random');`);
    expect(await said([...before, ...inTest()])).toEqual([]);
    expect(await said([...before, ...test])).toEqual([`${MOCKS} 5`]);
    expect(await said([`describe('a', () => {`, ...before, ...test, '});'])).toEqual([
      `${MOCKS} 6`,
    ]);
    // Another group's are not its own.
    expect(await said([`describe('a', () => {`, ...before, '});', ...test])).toEqual([]);
  });

  it('given the terminal’s output that is caught, it passes, and does not count', async () => {
    expect(
      await said(
        inTest(
          `spyOn(console, 'log');`,
          `spyOn(console, 'error');`,
          `spyOn(process.stderr, 'write');`,
          `spyOn(Bun.stdin, 'text');`,
          `globalThis.fetch = answer;`,
          `setSystemTime(new Date());`,
        ),
      ),
    ).toEqual([]);
  });

  it('given anything else that is replaced, it fails, unless a reason is beside it', async () => {
    const line = `spyOn(fs, 'writeSync');`;
    const off = `// eslint-disable-next-line ${MOCKS}`;
    expect(await said([line])).toEqual([`${MOCKS} 1`]);
    expect(await said([`mock.module('node:fs', () => ({}));`])).toEqual([`${MOCKS} 1`]);
    expect(await said([`${off} -- a full disk can't be made here`, line])).toEqual([]);
    for (const none of [off, `${off} --`, `/* eslint-disable ${MOCKS} */`])
      expect(await said([none, line])).toContain('tree-web/exception-has-reason 1');
  });

  it('given .skip, .only or .todo, it fails; skipIf passes', async () => {
    const skipped = [
      `it.skip('a b', () => {});`,
      `test.only('a b', () => {});`,
      `it.todo('a b');`,
      `describe.skip('a b', () => {});`,
      `it.skip.each([1])('a b', () => {});`,
      `xit('a b', () => {});`,
    ];
    expect(await said([...skipped, `it.skipIf(!here)('a b', () => {});`])).toEqual(
      skipped.map((_, i) => `no-restricted-syntax ${String(i + 1)}`),
    );
  });

  it('given a title that only names a function, it warns', async () => {
    const titles = [
      'calls saveOrder()',
      'saveOrder',
      'saveOrder()',
      'store.save()',
      'returns getX()',
    ];
    const fine = [
      'a cancelled order is not in the export',
      'saveOrder() refuses a cancelled order',
      'works',
    ];
    const lines = [...titles, ...fine].map((t) => `it('${t}', () => {});`);
    expect(await said(lines)).toEqual(
      titles.map((_, i) => `tree-web/title-says-behaviour? ${String(i + 1)}`),
    );
  });
});
