import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stubbed } from './stubbed';
import { git, tree, write } from './testkit';

/** What `tw` prints beside the app's answer (stderr), and the exit code that goes with it. */

setDefaultTimeout(40_000);
const { dirs, root, repo, stub, tw, start, clean } = stubbed();
afterAll(clean);
const run = (...args: string[]) => tw(args).done;
const open = (s: string, path: string, ...more: string[]) =>
  run('new-session', s, '--issue', 'app#7', '--repo', `app=${path}`, ...more);

// First: no other session has a checkout of the repo yet.
it('tree says on stderr whose checkout it read (exit 0), or what to do when there is none (exit 1)', async () => {
  const folder = join(realpathSync(dirs.temp('tw-wt-')), 'own');
  git(repo, 'worktree', 'add', '-q', '-b', 'fix', folder);
  expect((await open('gone', folder)).code).toBe(0);
  expect((await run('new-window', 'gone', 'flow')).code).toBe(0);
  const pane = tw(['split-window', 'gone:2', 'flow.tree.json'], {}, JSON.stringify(tree()));
  expect(await pane.done).toMatchObject({ code: 0 });
  renameSync(folder, `${folder}-away`);
  const none = await run('tree', 'gone:2.flow');
  expect(none).toMatchObject({ code: 1, out: '' });
  expect(none.err).toStartWith(`app: ${folder} is not there any more`);
  expect((await open('other', repo)).code).toBe(0);
  const there = await run('tree', 'gone:2.flow', '--ascii');
  expect(there.code).toBe(0);
  expect(there.out).toContain('src/a.ts:2');
  expect(there.err).toMatch(/^app: .* was read in .* \(session other\)\n$/);
});

it('progress says on stderr what the next window needs, once, and nothing without a template', async () => {
  expect((await open('t-1', repo, '--template', 'rca')).code).toBe(0);
  const done = await run('progress', 't-1', '1', 'done');
  expect(done.code).toBe(0);
  expect(done.out).toStartWith('1 of ');
  expect(done.err).toStartWith('next: window ');
  expect((await run('progress', 't-1', '2', 'doing')).err).toBe('');
  await start('t-2');
  expect((await run('progress', 't-2', 'Plan', 'done')).err).toBe('');
});

describe('a judge at its usage limit', () => {
  const mode = join(stub, 'mode');
  const judge = (down: string) => {
    writeFileSync(mode, down);
  };
  beforeAll(async () => {
    judge('');
    write(stub, {
      judge: `#!/usr/bin/env bun
const input = await Bun.stdin.text();
const items = process.argv.includes('--selftest') ? [{ id: 'benign' }] : JSON.parse(input).items;
const error = await Bun.file(${JSON.stringify(mode)}).text();
const verdict = { name: 'Privacy Guard', safety_level: error ? 'unsafe' : 'safe', reason: 'r', ...(error ? { error } : {}) };
console.log(JSON.stringify({ ok: !error, ms: 1, results: items.map((i) => ({ id: i.id, breached: !!error, verdicts: [verdict] })) }));
`,
    });
    await start('o-1');
  });

  it('holds the text (exit 1) with one next: line, the last; the self-test is exit 1 until it is over', async () => {
    const until = Math.floor(Date.now() / 1000) + 3600;
    judge(`claude -p exited 1 (rate_limit resets=${String(until)}): You've hit your limit`);
    const held = await run('send', 'o-1', 'the tests pass');
    expect(held).toMatchObject({ code: 1, out: '' });
    expect(held.err).toMatch(/usage limit is reached until .*\d\d:\d\d/);
    expect(held.err.match(/^next: /gm)).toHaveLength(1);
    expect(held.err.trimEnd().split('\n').at(-1)).toStartWith(
      'next: do not send this again before ',
    );
    const read = await run('guard', 'o-1', 'please push it');
    expect(read.code).toBe(1);
    expect(JSON.parse(read.out)).toMatchObject({ output: [{ ok: false, failed: true }] });
    expect(read.err).toMatch(/^next: do not send this again before .*\n$/);
    const still = await run('guard', '--selftest');
    expect(still.code).toBe(1);
    expect(JSON.parse(still.out)).toMatchObject({ ok: false, parts: { gitleaks: 'ok' } });
    judge('');
    expect(await run('guard', '--selftest')).toMatchObject({ code: 0, err: '' });
    expect((await run('send', 'o-1', 'the tests pass')).code).toBe(0);
  });
});
