/** `tw render`: a tree.json checked and drawn with no session, on the two tree skills' examples. */
import { afterAll, describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderTree } from '../../../plugins/tree-web/skills/tree-web/scripts/render';
import { git, tempDirs, tree, write } from './testkit';

const SKILLS = join(import.meta.dir, '../../../plugins/tree-web/skills');
const TW = join(SKILLS, 'tree-web/scripts/tw.ts');
const { temp, clean } = tempDirs();
afterAll(clean);

/** A repo of the skills' evals: `=== <path>` starts each file of its bundle. */
function repoOf(bundle: string): string {
  const dir = temp('tw-render-');
  const all = readFileSync(join(import.meta.dir, '../evals/skills/fixtures', bundle), 'utf8');
  const files = all.split(/^=== /m).slice(1);
  write(
    dir,
    Object.fromEntries(
      files.map((x) => [x.slice(0, x.indexOf('\n')).trim(), x.slice(x.indexOf('\n') + 1)]),
    ),
  );
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'first');
  return dir;
}

/** `tw <args>` with an empty HOME, so no session, profile or setting is there. */
function tw(args: string[], preload?: string) {
  const home = temp('tw-render-home-');
  const { TREE_WEB_ROOT: _r, TREE_WEB_PROFILE: _p, CLAUDE_CONFIG_DIR: _c, ...rest } = process.env;
  const load = preload === undefined ? [] : ['--preload', preload];
  const p = Bun.spawnSync([process.execPath, '--no-env-file', ...load, TW, ...args], {
    env: { ...rest, HOME: home },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(existsSync(join(home, '.cache/tree-web'))).toBe(false);
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}

describe('tw render', () => {
  for (const [skill, name, bundle, repo] of [
    ['ui-atomic-tree', 'example-order-actions', 'shop-frontend.txt', 'frontend'],
    ['request-flow-tree', 'example-cancel-order', 'shop-backend.txt', 'backend'],
  ] as const)
    it(`draws ${skill}'s example as its text shows it, open and answered`, () => {
      const path = repoOf(bundle);
      const file = join(SKILLS, skill, 'references', name);
      const shown = readFileSync(`${file}.md`, 'utf8');
      const open = tw(['render', `${file}.tree.json`, '--repo', `${repo}=${path}@main`]);
      expect(open.err).toBe(`${repo} @ ${git(path, 'rev-parse', '--short=7', 'HEAD')}\n`);
      expect(open.code).toBe(0);
      expect(shown).toContain(open.out.trimEnd());
      const { questions } = JSON.parse(readFileSync(`${file}.tree.json`, 'utf8')) as {
        questions: { id: string; options: { id: string; recommended?: boolean }[] }[];
      };
      const picked = questions.map((q): [string, string] => [
        q.id,
        q.options.find((o) => o.recommended)?.id ?? '',
      ]);
      const answers = picked.flatMap(([q, option]) => ['--answer', `${q}=${option}`]);
      const done = tw(['render', `${file}.tree.json`, '--repo', `${repo}=${path}`, ...answers]);
      expect(done.code).toBe(0);
      expect(shown).toContain(done.out.trimEnd());
      const at = [{ name: repo, path, ref: 'HEAD' }];
      expect(`${renderTree(`${file}.tree.json`, at, []).ascii}\n`).toBe(open.out);
      expect(`${renderTree(`${file}.tree.json`, at, picked).ascii}\n`).toBe(done.out);
    });

  it('names each problem of the tree (exit 1), and a call that lacks something is exit 2', () => {
    const path = temp('tw-render-');
    write(path, { 'src/a.ts': 'const MARKER = 1;\n' });
    git(path, 'init', '-q');
    git(path, 'add', '.');
    git(path, 'commit', '-qm', 'first');
    const good = tree();
    const [node] = good.nodes;
    if (!node) throw new Error('no node');
    const bad = { ...good, nodes: [{ ...node, at: { file: 'src/gone.ts', line: '1' } }] };
    write(path, {
      'ok.tree.json': JSON.stringify(good),
      'bad.tree.json': JSON.stringify(bad),
      'cut.tree.json': '{"kind":',
    });
    const run = (file: string, ...more: string[]) => tw(['render', join(path, file), ...more]);
    const at = ['--repo', `app=${path}`];
    expect(run('ok.tree.json', ...at).code).toBe(0);
    for (const [file, more, said] of [
      ['bad.tree.json', at, 'src/gone.ts'],
      ['cut.tree.json', at, 'cut.tree.json is not JSON'],
      ['ok.tree.json', ['--repo', `app=${path}@nope`], `app: no commit nope in ${path}`],
      ['ok.tree.json', ['--repo', `app=${path}@--all`], `app: no commit --all in ${path}`],
      ['ok.tree.json', [...at, '--answer', 'q1=z'], 'unknown option z for q1'],
    ] as const) {
      const r = run(file, ...more);
      expect(r).toMatchObject({ code: 1, out: '' });
      expect(r.err).toContain(said);
    }
    const here = (file: string, ref = 'HEAD') =>
      renderTree(join(path, file), [{ name: 'app', path, ref }], []);
    expect(() => here('bad.tree.json')).toThrow('src/gone.ts');
    expect(() => here('cut.tree.json')).toThrow('cut.tree.json is not JSON');
    expect(() => here('ok.tree.json', 'nope')).toThrow(`app: no commit nope in ${path}`);
    for (const more of [[], [...at, '--answer', 'q1'], ['--repo', 'app']])
      expect(run('ok.tree.json', ...more).code).toBe(2);
    expect(tw(['render', ...at]).err).toContain('render <file>.tree.json --repo');
  });
});

it('on native Windows tw says to use WSL and does nothing', () => {
  const file = join(temp('tw-win-'), 'win.ts');
  write(join(file, '..'), {
    'win.ts': "Object.defineProperty(process, 'platform', { value: 'win32' });\n",
  });
  expect(tw(['config'], file)).toEqual({
    code: 1,
    out: '',
    err: 'tree-web runs on macOS and Linux. On Windows, run it inside WSL (it needs sh and ps).\n',
  });
});
