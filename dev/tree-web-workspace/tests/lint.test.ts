import { describe, expect, it } from 'bun:test';
import { field } from '../../../plugins/tree-web/skills/tree-web/scripts/shared/narrow';
import { DEV, ROOT, bin, importCycles } from '../scripts/lint';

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
  const refused = (file: string, lines: string[]) => {
    const path = `plugins/tree-web/skills/tree-web/scripts/${file}`;
    const run = Bun.spawnSync(
      [bin('eslint'), '-c', `${DEV}/eslint.config.mjs`].concat(
        '-f',
        'json',
        '--stdin',
        '--stdin-filename',
        path,
      ),
      {
        cwd: ROOT,
        stdin: Buffer.from(lines.join('\n')),
        // Else typescript-eslint reads the file from the disk.
        env: { ...process.env, TSESTREE_SINGLE_RUN: 'false' },
      },
    );
    const [found] = JSON.parse(run.stdout.toString()) as unknown[];
    const messages = field(found, 'messages') as { ruleId: string; line: number }[];
    return messages.filter((m) => m.ruleId === 'tree-web/border').map((m) => lines[m.line - 1]);
  };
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
  ])('%s takes nothing of %s', (file, to) => {
    expect(refused(file, [...crossing(to), ...fine])).toEqual(crossing(to));
  });

  it('no module of the agent part names the app’s program in this folder: it is the fetched one', () => {
    const start = `join(import.meta.dir, '../app/tw.ts');`;
    for (const file of ['agent/start.ts', 'agent/program.ts'])
      expect(refused(file, [start])).toEqual([start]);
  });

  it('launcher.ts of the agent part alone names the command beside scripts/', () => {
    const tw = `join(import.meta.dir, '../..', 'tw');`;
    expect(refused('agent/launcher.ts', [tw])).toEqual([]);
    for (const file of ['agent/asks.ts', 'shared/verbs.ts'])
      expect(refused(file, [tw])).toEqual([tw]);
  });
});
