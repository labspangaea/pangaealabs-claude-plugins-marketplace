import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  progressHint,
  progressLine,
  progressList,
  readProgress,
  withItem,
} from '../../../plugins/tree-web/skills/tree-web/scripts/progress';
import { LAUNCHER } from '../../../plugins/tree-web/skills/tree-web/scripts/checkout';
import type { ProgressItem } from '../../../plugins/tree-web/skills/tree-web/scripts/wire';
import { brief, setProgress } from '../../../plugins/tree-web/skills/tree-web/scripts/tw';
import { stubbed } from './stubbed';

/** What the work consists of: `tw progress`, and who reads it (the page, tw brief, tw watch). */

setDefaultTimeout(20_000);
const { root, tw, start, serve, clean } = stubbed();
const page = serve();
beforeAll(async () => {
  await Promise.all(['p-1', 'p-2', 'p-3'].map(start));
});
afterAll(() => {
  page.server.stop();
  clean();
});

const run = (args: string[]) => tw(args, page.env).done;
const items = (s: string) => readProgress(root, s);
interface Win {
  id: string;
  name: string;
  virtual?: true;
  items?: ProgressItem[];
}
const windows = async (s: string) => (await page.get(`s/${s}/windows`)) as Win[];

describe('an item', () => {
  const at = (min: number) => new Date(Date.UTC(2026, 10, 1, 10, min)).toISOString();
  it('keeps when it was started, and its note only while its status stays', () => {
    let list = withItem([], 'Write  the parser', { status: 'todo', note: 'after the review' });
    list = withItem(list, 'write the parser', { status: 'doing', now: at(0) });
    expect(list).toEqual([{ item: 'Write  the parser', status: 'doing', started: at(0) }]);
    list = withItem(list, '1', { status: 'doing', note: '2 of 5 files', now: at(5) });
    list = withItem(list, '1', { status: 'doing', now: at(6) });
    expect(list[0]).toMatchObject({ started: at(0), note: '2 of 5 files' });
    expect(withItem(list, '1', { status: 'doing', note: '' })[0]).not.toHaveProperty('note');
    list = withItem(list, '1', { status: 'done', now: at(12) });
    expect(list[0]).toEqual({
      item: 'Write  the parser',
      status: 'done',
      started: at(0),
      ended: at(12),
    });
    expect(withItem(list, '1', { status: 'done', now: at(20) })[0]?.ended).toBe(at(12));
    expect(withItem(list, '1', { status: 'todo' })[0]).not.toHaveProperty('started');
    expect(withItem(list, '1', { status: 'drop' })).toEqual([]);
  });

  it('the line says how many are done, what is doing and for how long, and what is next', () => {
    const list: ProgressItem[] = [
      { item: 'Read', status: 'done' },
      { item: 'Write', status: 'doing', started: at(0) },
      { item: 'Check', status: 'todo' },
    ];
    expect(progressLine(list, Date.parse(at(12)))).toBe(
      '1 of 3 done · doing: 2 Write (12 min) · next: 3 Check',
    );
    expect(progressLine([])).toBe('no items yet');
    expect(progressList([{ item: 'Read', status: 'todo', note: 'first' }])).toBe(
      '1 Read: todo (first)\n0 of 1 done · next: 1 Read',
    );
  });

  it('the hint is there until something is doing', async () => {
    await start('p-4');
    expect(progressHint(root, 'p-4').progress).toBe('tw progress p-4 "<what you do now>" doing');
    const doing: ProgressItem[] = [{ item: 'Read', status: 'doing' }];
    writeFileSync(join(root, 'p-4', 'progress.json'), JSON.stringify(doing));
    expect(progressHint(root, 'p-4')).toEqual({});
  });
});

describe('tw progress', () => {
  it('sets several at once, then one by its number, and the page and brief show it', async () => {
    const all = ['progress', 'p-1', 'Read the code', 'Write the parser', 'Check the page'];
    expect((await run([...all, 'todo'])).out).toBe('0 of 3 done · next: 1 Read the code\n');
    // No judge for what the list already holds: this one would refuse everything.
    const down = { ...page.env, TREE_WEB_JUDGE: '/nonexistent' };
    expect((await tw(['progress', 'p-1', '1', 'done'], down).done).code).toBe(0);
    const doing = await run(['progress', 'p-1', '2', 'doing', '--note', '2 of 5 files']);
    expect(doing.out).toBe('1 of 3 done · doing: 2 Write the parser · next: 3 Check the page\n');
    expect((await run(['progress', 'p-1'])).out).toContain(
      '2 Write the parser: doing (2 of 5 files)\n3 Check the page: todo\n',
    );
    expect((await run(['brief', 'p-1'])).out).toContain(
      'progress: 1 of 3 done · doing: 2 Write the parser',
    );
    const [first] = await windows('p-1');
    expect(first).toMatchObject({ id: 'progress', virtual: true, items: items('p-1') });
    expect(first?.items?.map((x) => x.status)).toEqual(['done', 'doing', 'todo']);
  });

  it('two at once both land, and the guard reads a new text before it is written', async () => {
    const names = ['A', 'B', 'C', 'D'];
    const said = await Promise.all(names.map((x) => run(['progress', 'p-2', x, 'doing'])));
    expect(said.map((x) => x.code)).toEqual([0, 0, 0, 0]);
    expect(
      items('p-2')
        .map((x) => x.item)
        .sort(),
    ).toEqual(names);
    const held = await run(['progress', 'p-2', 'A', 'doing', '--note', 'HOLD-ME']);
    expect(held.code).toBe(1);
    expect(held.err).toContain('held by the guard');
    expect((await run(['progress', 'p-2', 'E', 'HOLD-ME', 'todo'])).code).toBe(1);
    expect(items('p-2')).toHaveLength(4);
    expect((await run(['progress', 'p-2', 'b', 'C', 'D', 'drop'])).out).toBe(
      '0 of 1 done · doing: 1 A\n',
    );
  });

  it('keeps an item and its note, renames none, and is in the brief', async () => {
    await start('p-9');
    const set = (words: string[], to: string, note?: string) =>
      setProgress(root, 'p-9', words, to, note);
    expect(await set(['Read the code', 'Fix it'], 'todo')).toBe(
      '0 of 2 done · next: 1 Read the code',
    );
    expect(await set(['1'], 'doing', 'the parser')).toBe(
      '0 of 2 done · doing: 1 Read the code · next: 2 Fix it',
    );
    expect(readProgress(root, 'p-9')[0]).toMatchObject({
      item: 'Read the code',
      note: 'the parser',
    });
    expect(brief(root, 'p-9')).toContain('progress: 0 of 2 done · doing: 1 Read the code');
    expect(await set(['Fix it'], 'drop')).toBe('0 of 1 done · doing: 1 Read the code');
    await expect(set(['Unknown'], 'drop')).rejects.toThrow('no item "Unknown"');
    await expect(set(['1', 'x'], 'done', 'n')).rejects.toThrow('--note is for one item');
  });

  it('says what it takes', async () => {
    const bad = [
      [['p-1', 'Read the code'], 'progress <s> "<item>"... todo|doing|done|drop'],
      [['p-1', 'todo'], 'progress <s> "<item>"...'],
      [['p-1', 'A', 'B', 'done', '--note', 'x'], '--note is for one item'],
      [['p-1', 'two\nlines', 'todo'], 'one line each'],
      [['p-1', 'Never listed', 'drop'], 'no item "Never listed"'],
      [['p-1', '9', 'done'], 'no item 9: '],
      [['p-1', '9', 'done'], `${LAUNCHER} progress <s> lists them`],
    ] as const;
    const said = await Promise.all(bad.map(([args]) => run(['progress', ...args])));
    for (const [i, [, why]] of bad.entries()) {
      expect(said[i]?.code).toBeGreaterThan(0);
      expect(said[i]?.err).toContain(why);
    }
  });
});

describe('the windows every session has', () => {
  it('progress and runs are there before anything ran, and the first run makes that window', async () => {
    const before = await windows('p-3');
    expect(before.map((w) => w.name)).toEqual(['progress', 'issue', 'runs', 'changes']);
    expect(before[2]).toMatchObject({ id: '1-runs', virtual: true });
    expect(before[0]?.items).toEqual([]);
    expect((await run(['step', 'add', 'p-3', 'app:hello=echo hello'])).code).toBe(0);
    await run(['run', 'p-3', 'hello']);
    const after = await windows('p-3');
    expect(after.map((w) => w.id)).toEqual(['progress', '0-issue', '1-runs', '9-changes']);
    expect(after[2]).not.toHaveProperty('virtual');
  });

  it('a file that is no list reads as an empty one', () => {
    writeFileSync(join(root, 'p-3', 'progress.json'), '{"item": 1}');
    expect(items('p-3')).toEqual([]);
    writeFileSync(join(root, 'p-3', 'progress.json'), '[]');
    expect(readFileSync(join(root, 'p-3', 'progress.json'), 'utf8')).toBe('[]');
  });
});

describe('tw watch', () => {
  it('names the command with a message while nothing is doing, and not once something is', async () => {
    const typed = { ts: '2026-11-01T10:00:00.000Z', from: 'user', kind: 'text', text: 'Hello' };
    for (const [s, id] of [
      ['p-1', 'm-20261101-100000-aaaa'],
      ['p-3', 'm-20261101-100000-bbbb'],
    ] as const)
      appendFileSync(join(root, s, 'chat.jsonl'), `${JSON.stringify({ ...typed, id })}\n`);
    const watch = tw(['watch', 'p-1', 'p-3'], page.env);
    const handed = (s: string) =>
      readFileSync(join(root, s, 'chat.jsonl'), 'utf8').includes('"delivered"');
    for (let i = 0; i < 200 && !(handed('p-1') && handed('p-3')); i++) await Bun.sleep(50);
    watch.kill();
    const lines = (await watch.done).out.trim().split('\n');
    const [first, third] = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(first).toMatchObject({ s: 'p-1', text: 'Hello' });
    expect(first).not.toHaveProperty('progress'); // `Write the parser` is doing
    expect(third).toMatchObject({
      s: 'p-3',
      progress: expect.stringContaining(
        `${LAUNCHER} progress p-3 "<what you do now>" doing`,
      ) as unknown,
    });
  });
});
