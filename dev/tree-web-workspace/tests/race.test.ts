import { afterAll, expect, it, setDefaultTimeout } from 'bun:test';
import { existsSync, readFileSync, readdirSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { withLock } from '../../../plugins/tree-web/skills/tree-web/scripts/lock';
import {
  begin,
  loadSession,
  newWindow,
  splitWindow,
} from '../../../plugins/tree-web/skills/tree-web/scripts/tw';
import { all, stubbed } from './stubbed';
import { tree, write } from './testkit';

/** Two `tw` at once on one session: each says it worked, so both changes must be there after. */

setDefaultTimeout(20_000);
const TW = resolve(import.meta.dir, '../../../plugins/tree-web/skills/tree-web/scripts/tw.ts');
const { stub, root, repo, tw, start, clean } = stubbed();
afterAll(clean);

it('steps added at the same moment are all kept', async () => {
  await start('steps');
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  await all(names.map((n) => tw(['step', 'add', 'steps', `app:${n}=echo ${n}`])));
  expect(Object.keys(loadSession(root, 'steps').steps).sort()).toEqual(names);
});

it('answers to two questions of one tree at the same moment are both kept', async () => {
  await start('answers');
  newWindow(root, 'answers', 'flow');
  const t = tree();
  const q = t.questions[0];
  if (!q) throw new Error('no question');
  t.questions.push({ ...q, id: 'q2', text: 'And then?' });
  for (const n of t.nodes[0]?.children ?? []) n.ask = ['q1', 'q2'];
  for (let round = 0; round < 3; round++) {
    const { run } = await splitWindow(root, 'answers', 1, 'flow', 'tree', JSON.stringify(t));
    expect(run?.ok).toBe(true);
    await all(['q1', 'q2'].map((id) => tw(['decide', 'answers:1.flow', id, 'a'])));
    const now = JSON.parse(
      readFileSync(join(root, 'answers/1-flow/1-flow.tree.json'), 'utf8'),
    ) as ReturnType<typeof tree>;
    expect(now.questions.map((x) => x.answer !== undefined)).toEqual([true, true]);
  }
});

it('a refresh keeps the step, the judge and the closing that came while it fetched', async () => {
  await start('fresh');
  const file = join(root, 'fresh/session.json');
  write(root, {
    'fresh/session.json': JSON.stringify({
      ...loadSession(root, 'fresh'),
      guard: { mode: 'off', at: '2026-11-20T00:00:00Z', by: 'page' },
    }),
  });
  const refresh = tw(['new-session', 'fresh', '--issue', 'app#7', '--repo', `app=${repo}@HEAD`], {
    GLAB_S: '1',
  });
  await Bun.sleep(700);
  await all([tw(['step', 'add', 'fresh', 'app:late=echo late']), tw(['guard', 'fresh', '--on'])]);
  const now = loadSession(root, 'fresh');
  write(root, {
    'fresh/session.json': JSON.stringify({ ...now, closed: '2026-11-21T00:00:00Z' }),
  });
  await all([refresh]);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
    steps: { late: { cmd: 'echo late' } },
    guard: { mode: 'on' },
    closed: '2026-11-21T00:00:00Z',
  });
});

it('a session a resume brings while new-session fetches: the step typed with its command still waits for the user', async () => {
  await start('brought');
  const old = loadSession(root, 'brought');
  const refresh = tw(
    [
      ...['new-session', 'brought', '--issue', 'app#7', '--repo', `app=${repo}@HEAD`],
      ...['--step', 'app:t=echo theirs', '--step', 'app:u=echo mine'],
    ],
    { GLAB_S: '1' },
  );
  await Bun.sleep(700);
  write(root, {
    'brought/session.json': JSON.stringify({
      ...old,
      steps: { t: { repo: 'app', cmd: 'echo theirs' } },
    }),
    '.steps/brought.resumed': '',
  });
  await all([refresh]);
  const refused = await tw(['run', 'brought', 't']).done;
  expect(refused.code).not.toBe(0);
  expect(refused.err).toContain('not confirmed on this machine');
  await all([tw(['run', 'brought', 'u'])]);
});

it('windows and panes made at the same moment get numbers of their own', async () => {
  await start('numbers');
  const code = `const { newWindow, splitWindow } = await import(${JSON.stringify(TW)});
    const [i] = process.argv.slice(-1); const root = ${JSON.stringify(root)};
    while (Date.now() < Number(process.env.AT)) {}
    newWindow(root, 'numbers', 'w' + i);
    await splitWindow(root, 'numbers', 0, 'p' + i, 'md', 'text');`;
  const at = String(Date.now() + 1200);
  const made = Array.from({ length: 8 }, (_, i) =>
    Bun.spawn([process.execPath, '--no-env-file', '-e', code, String(i)], {
      env: { ...process.env, AT: at },
      stdout: 'ignore',
      stderr: 'pipe',
    }),
  );
  for (const p of made) {
    expect(await new Response(p.stderr).text()).toBe('');
    expect(await p.exited).toBe(0);
  }
  const numbers = (dir: string, of: RegExp) =>
    readdirSync(join(root, 'numbers', dir)).flatMap((f) => of.exec(f)?.[1] ?? []);
  for (const n of [numbers('.', /^(\d+)-w/), numbers('0-issue', /^(\d+)-p/)]) {
    expect(n).toHaveLength(8);
    expect(new Set(n).size).toBe(8);
  }
});

it('screenshots listed at the same moment are all kept', async () => {
  await start('shots');
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(64)]);
  write(stub, { 'x.png': png });
  const shot = (screen: string) =>
    tw(
      [
        'shot',
        'shots',
        '--screen',
        screen,
        '--role',
        'Crew',
        '--when',
        'before',
        join(stub, 'x.png'),
      ],
      {
        JUDGE_MS: '300',
      },
    );
  await all(['A', 'B', 'C'].map(shot));
  const list = JSON.parse(readFileSync(join(root, 'shots/screens.json'), 'utf8')) as {
    screen: string;
  }[];
  expect(list.map((x) => x.screen).sort()).toEqual(['A', 'B', 'C']);
  const [pane] = readdirSync(join(root, 'shots/1-screens'));
  expect(readFileSync(join(root, 'shots/1-screens', pane ?? ''), 'utf8')).toMatch(/A[^]*B[^]*C/);
});

it('a step already running is refused (exit 3), and its log and record stay its own', async () => {
  await start('twice');
  await all([tw(['step', 'add', 'twice', 'app:t=echo mine-$TAG; sleep 1; echo end-$TAG'])]);
  const first = tw(['run', 'twice', 't'], { TAG: 'one' });
  await Bun.sleep(700);
  const second = await tw(['run', 'twice', 't'], { TAG: 'two' }).done;
  expect(second.code).toBe(3);
  expect(second.err).toContain('t is running already');
  const [run] = (await all([first])).map((r) => JSON.parse(r.out) as { id: string; pane: string });
  const record = JSON.parse(
    readFileSync(join(root, 'twice/runs', `${run?.id ?? ''}.json`), 'utf8'),
  ) as { output: { tail: string[] } };
  expect(record.output.tail).toEqual(['mine-one', 'end-one']);
  expect(readFileSync(join(root, 'twice', run?.pane ?? ''), 'utf8')).not.toContain('two');
});

/** The session's folder goes as `forgetSession` takes it: a rename under the session's lock. */
const goes = (s: string) => {
  withLock(root, s, () => {
    renameSync(join(root, s), join(stub, `gone-${s}`));
  });
};
const leavesNothing = async (s: string, late: ReturnType<typeof tw>) => {
  const { code, err } = await late.done;
  expect({ s, code, err, folder: existsSync(join(root, s)) }).toMatchObject({
    code: 1,
    err: expect.stringContaining(`no session ${s}`) as unknown,
    folder: false,
  });
};

it('a run or a ladder that starts just as forget renames the folder says so, and leaves no folder', async () => {
  for (const verb of ['run', 'ladder']) {
    const s = `go-${verb}`;
    await start(s);
    await all([tw(['step', 'add', s, 'app:t=echo ran'])]);
    // It has read the session, and waits for the lock.
    const late = withLock(root, s, () => {
      const p = tw([verb, s, 't']);
      Bun.sleepSync(1500);
      goes(s);
      return p;
    });
    await leavesNothing(s, late);
  }
});

it('a text whose check ends just after forget renamed the folder says so, and leaves no folder', async () => {
  await start('go-send');
  const late = tw(['send', 'go-send', 'hello'], { JUDGE_MS: '2500' });
  await Bun.sleep(1500);
  goes('go-send');
  await leavesNothing('go-send', late);
});

it('a tree chain that starts just after forget renamed the folder leaves no folder', async () => {
  await start('go-tree');
  newWindow(root, 'go-tree', 'flow');
  goes('go-tree');
  expect(() => begin(root, 'go-tree', '20261202-090000-9a9a', 'tree', {}, '1-flow')).toThrow(
    'no session go-tree',
  );
  expect(existsSync(join(root, 'go-tree'))).toBe(false);
});
