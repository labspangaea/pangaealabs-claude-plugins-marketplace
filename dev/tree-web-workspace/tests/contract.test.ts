/** What the plugin has of the two parts: the agent part whole, and a copy of what the app shares with it. */
import { describe, expect, it } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { APP_DIR } from './app.suite';
import { filesOf } from './testkit';

const SKILL = join(import.meta.dir, '../../../plugins/tree-web/skills/tree-web');
const SCRIPTS = join(SKILL, 'scripts');

/** The modules of the parts' folders. */
const modulesIn = (...parts: string[]) =>
  parts.flatMap((part) =>
    readdirSync(join(SCRIPTS, part))
      .filter((name) => name.endsWith('.ts'))
      .map((name) => `${part}/${name.slice(0, -'.ts'.length)}`),
  );

describe('the two parts', () => {
  const pathOf = (name: string) =>
    join(SCRIPTS, name + (name.includes('/vendor/') ? '.js' : '.ts'));
  /** The modules `name` imports; one of node, or a type, is none. */
  const imports = (name: string) =>
    new Bun.Transpiler({ loader: 'ts' })
      .scanImports(readFileSync(pathOf(name), 'utf8').replace(/^#!.*/, ''))
      .filter((i) => !i.path.startsWith('node:') && !i.path.startsWith('bun:'))
      .map((i) => join(dirname(name), i.path));
  /** All that is loaded with `entry`, itself too. */
  const loaded = (entry: string, all = new Set<string>()): Set<string> => {
    if (!all.has(entry)) {
      all.add(entry);
      if (!entry.includes('/vendor/')) for (const name of imports(entry)) loaded(name, all);
    }
    return all;
  };

  it('tw loads all of agent/ and of shared/, and nothing else', () => {
    const shared = [...modulesIn('shared'), 'shared/vendor/joi'];
    expect([...loaded('agent/tw-cli')].sort()).toEqual([...modulesIn('agent'), ...shared].sort());
  });

  it('shared/ and the example tree are those of the app the plugin is pinned to, byte for byte', () => {
    expect(filesOf(join(SCRIPTS, 'shared'))).toEqual(filesOf(join(APP_DIR, 'shared')));
    for (const f of ['example-issue-16.ascii.txt', 'example-issue-16.tree.json'])
      expect(readFileSync(join(SKILL, 'references', f), 'utf8')).toBe(
        readFileSync(join(APP_DIR, 'app/templates/examples', f), 'utf8'),
      );
  });

  it('the contract, and what asks with it, stand on the constants and checks alone', () => {
    expect(imports('agent/appclient').sort()).toEqual([
      'shared/contract',
      'shared/narrow',
      'shared/wire',
    ]);
    expect(imports('shared/contract').sort()).toEqual(['shared/narrow', 'shared/wire']);
    for (const name of ['narrow', 'wire', 'links', 'git', 'images'])
      expect(imports(`shared/${name}`)).toEqual([]);
  });
});
