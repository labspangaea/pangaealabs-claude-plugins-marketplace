import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  ask,
  brief,
  newWindow,
  question,
  splitWindow,
  type TreeWebServer,
} from '../../../plugins/tree-web/skills/tree-web/scripts/tw';
import { stubbed } from './stubbed';
import { asTw, browser, git, tree, write } from './testkit';

/** Questions to the user: `tw question`, the hooks, `tw decide --new` and why a question matters. */

setDefaultTimeout(20_000);
const { dirs, root, repo, tw, start, clean } = stubbed();
const port = 20_000 + Math.floor(Math.random() * 20_000);
const ENV = { TREE_WEB_PORT: String(port) };
const web = browser();
let server: TreeWebServer;
beforeAll(async () => {
  for (const s of ['q-1', 'q-2']) await start(s);
  server = web.startServer({ root, port, profile: 'work', lanPort: 0, setupPort: 0 });
});
afterAll(() => {
  server.stop();
  clean();
});

interface Pending {
  items: {
    q: string;
    text: string;
    context?: string;
    pane: string;
    options: { id: string; label: string; recommended?: true }[];
  }[];
}
const at = (path: string) => new URL(`http://localhost:${String(port)}/api/s/${path}`);
const pending = async (s: string) =>
  ((await (await web.fetch(at(`${s}/pending`))).json()) as Pending).items;
const read = (s: string, path: string) => readFileSync(join(root, s, path), 'utf8');
const chat = (s: string) =>
  read(s, 'chat.jsonl')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as Record<string, unknown>);

describe('why a question matters (context)', () => {
  it('shows in the tree and the bell, and the chain says when it is missing', async () => {
    const { n } = newWindow(root, 'q-1', 'plan');
    const bare = await splitWindow(root, 'q-1', n, 'flow', 'tree', JSON.stringify(tree()));
    expect(bare.run?.steps.find((x) => x.name === 'pane')?.note).toContain('▲ no context for q1');
    const said = tree();
    said.questions[0]!.context = 'Crew loses the page under a.';
    const full = await splitWindow(root, 'q-1', n, 'flow', 'tree', JSON.stringify(said));
    expect(full.run?.steps.find((x) => x.name === 'pane')?.note).toBeUndefined();
    expect((full.run?.output as { ascii: string }).ascii).toContain('Crew loses the page under a.');
    expect((await pending('q-1'))[0]?.context).toBe('Crew loses the page under a.');
  });
});

const ASK = ['--option', 'a=Keep it', '--option', 'b=Drop it', '--recommend', 'b'];
const run = async (args: string[], more = {}, stdin = '') =>
  tw(args, { ...ENV, ...more }, stdin).done;

describe('tw question', () => {
  it('makes one item in the bell; the pick reaches tw watch with its label', async () => {
    const asked = await run([
      'question',
      'q-2',
      'Keep the old route?',
      ...ASK,
      '--context',
      'Old links break.',
    ]);
    expect(asked).toMatchObject({ code: 0 });
    expect(JSON.parse(asked.out)).toMatchObject({ needs_summary: false });
    const items = await pending('q-2');
    expect(items).toMatchObject([
      // No tree lines: its node only repeats the number.
      { q: 'q1', text: 'Keep the old route?', context: 'Old links break.', lines: [] },
    ]);
    const { pane } = items[0]!;
    const picked = { kind: 'decision', pane, q: 'q1', option: 'b' };
    expect((await web.post(at('q-2/event'), picked, true)).status).toBe(200);
    expect(await pending('q-2')).toEqual([]);
    const second = await run(['question', 'q-2', 'And the new one?', ...ASK]);
    expect(second.code).toBe(0);
    expect(await pending('q-2')).toMatchObject([{ q: 'q2', pane }]);
    const words = { kind: 'decision', pane, q: 'q2', other: 'Only after May' };
    expect((await web.post(at('q-2/event'), words, true)).status).toBe(200);

    const { done } = tw(['watch', 'q-2'], ENV);
    await Bun.sleep(1500);
    writeFileSync(
      join(root, 'q-2/session.json'),
      JSON.stringify({ ...(JSON.parse(read('q-2', 'session.json')) as object), closed: 'now' }),
    );
    const lines = (await done).out
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as object);
    expect(lines).toMatchObject([
      { option: 'b', question: 'Keep the old route?', label: 'Drop it' },
      { other: 'Only after May', question: 'And the new one?' },
    ]);
    expect(JSON.stringify(lines[0])).toContain('tw send q-2');
  });

  it('is refused with exit 3 for a closed session and with no page, and 2 for a bad call', async () => {
    const closed = await run(['question', 'q-2', 'Now?', ...ASK]);
    expect(closed.code).toBe(3);
    expect(closed.err).toContain('in the terminal');
    const down = await run(['question', 'q-1', 'Now?', ...ASK], { TREE_WEB_PORT: '1' });
    expect(down.code).toBe(3);
    expect(down.err).toContain('in the terminal');
    expect((await run(['question', 'q-1', 'Now?', '--option', 'a=One'])).code).toBe(2);
  });

  it('marks the message it goes back to as working', async () => {
    const sent = await web.post(at('q-1/event'), { kind: 'text', text: 'clean it up' }, true);
    const { id } = (await sent.json()) as { id: string };
    expect((await run(['question', 'q-1', 'Which part?', ...ASK, '--re', id])).code).toBe(0);
    expect(chat('q-1').findLast((e) => e.re === id)).toMatchObject({ state: 'working' });
  });
});

describe('a reply that names no message', () => {
  it('says which are open and how to close each; one with --re or none open says nothing', async () => {
    const sent = await web.post(at('q-1/event'), { kind: 'text', text: 'why so slow?' }, true);
    const { id } = (await sent.json()) as { id: string };
    const loose = await run(['send', 'q-1', 'It is the index.']);
    expect(loose.err).toContain(`tw ack q-1 ${id} done`);
    expect(loose.err).toContain('why so slow?');
    for (const e of chat('q-1').filter((x) => x.from === 'user' && x.id !== id))
      await run(['ack', 'q-1', String(e.id), 'done']);
    expect((await run(['send', 'q-1', 'Fixed.', '--re', id])).err).toBe('');
    expect((await run(['send', 'q-1', 'All done.'])).err).toBe('');
  });
});

describe('the hooks', () => {
  const HOOK = resolve(import.meta.dir, '../../../plugins/tree-web/hooks/tw-hook.sh');
  const hook = async (event: object, more: Record<string, string> = {}) => {
    const p = Bun.spawn([HOOK], {
      env: { ...process.env, ...ENV, ...more },
      stdin: Buffer.from(JSON.stringify({ cwd: join(repo, 'src'), ...event })),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [code, out, err] = await Promise.all([
      p.exited,
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
    ]);
    expect({ code, err }).toEqual({ code: 0, err: '' });
    return out;
  };
  const dialog = (header = 'Route', question = "Keep the user's\nroute?") => ({
    hook_event_name: 'PreToolUse',
    tool_name: 'AskUserQuestion',
    tool_input: {
      questions: [
        {
          header,
          question,
          multiSelect: false,
          options: [
            { label: 'Keep (Recommended)', description: 'Old links work' },
            { label: 'Drop', description: '' },
          ],
        },
      ],
    },
  });

  it('a dialog in an open session’s folder is refused, with a command that runs as it is', async () => {
    const said = JSON.parse(await hook(dialog())) as {
      hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string };
    };
    expect(said.hookSpecificOutput.permissionDecision).toBe('deny');
    const command = said.hookSpecificOutput.permissionDecisionReason.split('\n')[1] ?? '';
    const p = Bun.spawn(['sh', '-c', command], {
      env: { ...process.env, ...ENV },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(await p.exited).toBe(0);
    const item = (await pending('q-1')).find((x) => x.text === "Keep the user's route?");
    expect(item?.options).toEqual([
      { id: 'a', label: 'Keep: Old links work', recommended: true },
      { id: 'b', label: 'Drop' },
    ]);
  });

  it('a start says where questions go, in one line', async () => {
    const said = await hook({ hook_event_name: 'SessionStart', source: 'startup' });
    expect(said.trim().split('\n')).toHaveLength(1);
    expect(said).toContain('question q-1');
  });

  it('says nothing for another folder, a dead page, the terminal header, another tool, no bun and no tree-web', async () => {
    const elsewhere = dirs.temp('tw-else-');
    const start = { hook_event_name: 'SessionStart' };
    expect(await hook({ ...dialog(), cwd: elsewhere })).toBe('');
    expect(await hook({ ...start, cwd: elsewhere })).toBe('');
    expect(await hook(dialog(), { TREE_WEB_PORT: '1' })).toBe('');
    expect(await hook(start, { TREE_WEB_PORT: '1' })).toBe('');
    expect(await hook(dialog('terminal'))).toBe('');
    expect(await hook(dialog('terminal-only'))).toBe('');
    expect(await hook({ ...dialog(), tool_name: 'Bash' })).toBe('');
    expect(await hook(dialog(), { PATH: '/usr/bin:/bin' })).toBe('');
    expect(await hook(dialog(), { TREE_WEB_ROOT: join(elsewhere, 'none') })).toBe('');
    expect(await hook({ cwd: 7 })).toBe('');
  });

  it('tw sessions lists the open ones for a folder, a closed one never', async () => {
    const all = JSON.parse((await run(['sessions', '--json'])).out) as object[];
    expect(all).toMatchObject([{ s: 'q-1', page: 'up' }]);
    const here = await run(['sessions', '--cwd', realpathSync(repo)]);
    expect(here.out).toContain('q-1 · T · page up');
    expect((await run(['sessions', '--cwd', dirs.temp('tw-no-')])).out).toBe('');
  });
});

describe('tw decide --new', () => {
  const words = async (q = 'q1') => {
    const said = { kind: 'decision', pane: `${plan()}/1-flow.tree.json`, q, other: 'Send 410' };
    const sent = await web.post(at('q-1/event'), said, true);
    return ((await sent.json()) as { id: string }).id;
  };
  const plan = () => `${String(newWindow(root, 'q-1', 'plan').n)}-plan`;

  it('adds the option, answers the question and the message in one call', async () => {
    const id = await words();
    const ref = `q-1:${plan().split('-')[0] ?? ''}.flow`;
    const set = ['--set', 'guard.change=answer 410', '--set', 'guard.exit=', '--re', id];
    const done = await run(['decide', ref, 'q1', '--new', 'Send 410 Gone', ...set]);
    expect(done).toMatchObject({ code: 0, err: '' });
    const saved = JSON.parse(done.out) as { answered: string; output: { ascii: string } };
    expect(saved.answered).toBe(id);
    expect(saved.output).toMatchObject({ applied: { option: 'c', label: 'Send 410 Gone' } });
    expect(saved.output.ascii).toContain('answer 410');
  });

  it('refuses a bad field, a held label and an option beside --new, and changes nothing', async () => {
    const { n } = newWindow(root, 'q-1', 'plan');
    await splitWindow(root, 'q-1', n, 'other', 'tree', JSON.stringify(tree()));
    const ref = `q-1:${String(n)}.other`;
    const label = await run(['decide', ref, 'q1', '--new', 'x', '--set', 'guard.label=y']);
    expect(label.code).toBe(2);
    expect(label.err).toContain('values, change, keep, exit, who');
    expect((await run(['decide', ref, 'q1', 'a', '--new', 'x'])).code).toBe(2);
    expect((await run(['decide', ref, 'q1', '--new', 'HOLD-ME'])).code).toBe(1);
    expect((await pending('q-1')).find((x) => x.pane.includes('other'))?.options).toHaveLength(2);
  });

  it('is the next command of an answer in words', async () => {
    const { n } = newWindow(root, 'q-1', 'plan');
    const pane = `${String(n)}-plan/2-other.tree.json`;
    const said = { kind: 'decision', pane, q: 'q1', other: 'Neither' };
    await web.post(at('q-1/event'), said, true);
    const { done } = tw(['watch', 'q-1'], ENV);
    await Bun.sleep(1500);
    const file = join(root, 'q-1/session.json');
    writeFileSync(
      file,
      JSON.stringify({ ...(JSON.parse(readFileSync(file, 'utf8')) as object), closed: 'now' }),
    );
    expect((await done).out).toContain(`tw decide q-1:${String(n)}.other q1 --new`);
  });
});

describe('an approval that expired, asked again', () => {
  const S = 'q-3';
  beforeAll(async () => {
    await start(S);
  });
  const record = (id: string) =>
    JSON.parse(read(S, `asks/${id}.json`)) as Record<string, unknown> & {
      pins: { sha256: string }[];
    };
  const asks = () =>
    readdirSync(join(root, S, 'asks'))
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.slice(0, -'.json'.length));
  const note = (text: string) => {
    const { n } = newWindow(root, S, 'ship');
    return splitWindow(root, S, n, 'note', 'md', text);
  };
  const ASKED = ['--action', 'comment', '--title', 'Post the note', '--pin', '1.note'];
  const expired = async () => {
    const asked = await run(['ask', S, ...ASKED, '--minutes', '0.001']);
    expect(asked.code).toBe(1);
    return (JSON.parse(asked.out) as { ask: string }).ask;
  };
  const again = (ask: unknown) => web.post(at(`${S}/event`), { kind: 'again', ask }, true);

  it('the button tells Claude the next command, which asks the same text anew', async () => {
    await note('The fix is on dev.');
    const old = await expired();
    const view = async (id: string) =>
      (await (await web.fetch(at(`${S}/asks/${id}`))).json()) as object;
    expect(await view(old)).toMatchObject({ state: 'expired', again: true });
    const pressed = await again(old);
    expect(pressed.status).toBe(200);
    const { id } = (await pressed.json()) as { id: string };
    // Once per approval: the message waits for Claude.
    expect((await again(old)).status).toBe(409);
    expect(await view(old)).toMatchObject({ again: false });

    const { done } = tw(['brief', S], ENV);
    const next = /^next: answer page message \S+: (.*)$/m.exec((await done).out)?.[1] ?? '';
    expect(asTw(next)).toBe(`tw ask --again ${S} ${old} --re ${id}`);
    const waiting = Bun.spawn(['sh', '-c', next], {
      env: { ...process.env, ...ENV },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    // Not by order: two ids of one second sort by their random part.
    const isNew = () => asks().find((x) => x !== old && record(x).state === 'pending');
    while (!isNew()) await Bun.sleep(50);
    const fresh = isNew() ?? '';
    const [was, now] = [record(old), record(fresh)];
    for (const key of ['action', 'title', 'detail', 'commits']) expect(now[key]).toEqual(was[key]);
    expect(now.pins[0]?.sha256).toBe(was.pins[0]?.sha256 ?? '');
    expect(now.challenge).not.toBe(was.challenge);
    expect(was.state).toBe('expired');
    while (!chat(S).some((e) => e.re === id && e.state === 'done')) await Bun.sleep(50);

    // While it waits, not a second one.
    const twice = await run(['ask', '--again', S, old]);
    expect(twice.code).toBe(1);
    expect(twice.err).toContain(`waits already as ${fresh}`);
    await run(['ask', '--cancel', S, fresh]);
    expect(await waiting.exited).toBe(1);
    const taken = await run(['ask', '--again', S, fresh]);
    expect(taken.err).toContain('is cancelled, not expired');
  });

  it('is refused, with what changed, once a pinned pane or a commit is another', async () => {
    const pane = await expired();
    await note('The fix is on dev, with one more change.');
    const said = await again(pane);
    expect(said.status).toBe(409);
    expect(await said.text()).toContain('pane 1.note changed');
    const cli = await run(['ask', '--again', S, pane]);
    expect(cli.code).toBe(1);
    expect(cli.err).toContain('pane 1.note changed');

    const commit = await expired();
    write(repo, { 'src/b.ts': 'export {};\n' });
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'second');
    expect(await (await again(commit)).text()).toContain('app is at another commit');
    expect((await run(['ask', '--again', S, commit])).err).toContain('app is at another commit');
    expect(chat(S).filter((e) => e.kind === 'again')).toHaveLength(1);
    expect(asks().filter((x) => record(x).state === 'pending')).toEqual([]);
  });

  it('never covers another text: a pane changed between the check and the copy is refused', async () => {
    await note('As it was.');
    const old = await expired();
    const { pins } = record(old) as unknown as { pins: Parameters<typeof ask>[2]['same'] };
    await note('As it is now.');
    const how = { action: 'comment', title: 'Post the note', detail: 'x', minutes: 0.01 };
    const repeat = { ...how, origin: 'http://localhost', pins: ['1.note'], same: pins };
    await expect(ask(root, S, repeat)).rejects.toThrow('pane 1.note changed');
    expect(asks().filter((x) => record(x).state === 'pending')).toEqual([]);
  });

  it('waits in the brief as a message, with a question asked about it as working', async () => {
    const old = await expired();
    const { id } = (await (await again(old)).json()) as { id: string };
    expect(brief(root, S)).toContain(`Ask again (approval ${old})`);
    expect(brief(root, S)).toContain(`tw ask --again ${S} ${old} --re ${id}`);
    const options = [
      { id: 'a', label: 'Yes' },
      { id: 'b', label: 'No' },
    ];
    const up = { up: () => Promise.resolve(true), re: id };
    const asked = await question(root, S, { text: 'Still post it?', options }, up);
    expect(asked.ok).toBe(true);
    expect(chat(S).findLast((e) => e.re === id)).toMatchObject({ state: 'working' });
    const down = { up: () => Promise.resolve(false) };
    await expect(question(root, S, { text: 'And now?', options }, down)).rejects.toThrow(
      'in the terminal',
    );
  });

  it('is the page’s only, and names an approval of the session', async () => {
    expect((await again('20260101-000000-0000')).status).toBe(400);
    expect((await again('../x')).status).toBe(400);
    expect((await run(['ask', '--again', S, 'x'])).code).toBe(2);
  });
});
