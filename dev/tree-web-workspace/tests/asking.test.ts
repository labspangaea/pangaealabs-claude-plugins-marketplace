/**
 * `tw ask` over the two parts: the app holds an ask in its memory and checks the answer against that,
 * and the agent part waits. What an edited file, another passkey, a restart and a repeat come to.
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { askApp } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/appclient';
import { newSecret } from '../../../plugins/tree-web/skills/tree-web/scripts/shared/contract';
import { field } from '../../../plugins/tree-web/skills/tree-web/scripts/shared/narrow';
import { signedText, startServer, type AskRecord } from './app.suite';
import { softKey } from './softkey';
import { stubbed } from './stubbed';
import { refusal } from './agentkit';
import {
  asTw,
  appOf,
  browser,
  freePort,
  letterDigest,
  storePasskey,
  until,
  write,
} from './testkit';

setDefaultTimeout(60_000);
const { root, stub, twIn, startsApp, start, clean } = stubbed();
const S = 's-1';
const port = freePort();
const origin = `http://localhost:${port}`;
const env = { ...process.env, TREE_WEB_PORT: port };
const app = appOf(env);
const web = browser();
const key = await softKey();
const asks = join(root, S, 'asks');

beforeAll(async () => {
  await start(S);
  mkdirSync(asks);
  storePasskey(root, key, origin);
  await app.up();
  web.letIn(Number(port), root);
  await pane('note', 'The comment.\n');
});
afterAll(async () => {
  await app.down();
  clean();
});

/** Puts pane `name`.md in the issue's window; its path. */
async function pane(name: string, text: string) {
  const { out } = await twIn(env, ['split-window', `${S}:1`, `${name}.md`], text).done;
  return String(field(JSON.parse(out), 'pane'));
}

const agent = (path: string, body?: object) =>
  askApp({ root, port: Number(port) }, `/api/s/${S}/${path}`, body);
const fileOf = (id: string) => join(asks, `${id}.json`);
const record = (id: string) => JSON.parse(readFileSync(fileOf(id), 'utf8')) as AskRecord;
const page = async (path: string, body?: object) => {
  const url = new URL(`${origin}/api/s/${S}/asks/${path}`);
  const res = await (body ? web.post(url, body, true) : web.fetch(url));
  return { status: res.status, body: (await res.json()) as unknown };
};
/** The user approves with `by` what the card shows: the challenge\'s answer when that is refused. */
async function approve(id: string, by = key) {
  const shown = field((await page(id)).body, 'shown');
  const asked = await page(`${id}/challenge`, { shown });
  if (asked.status !== 200) return asked;
  const assertion = await by.sign(String(field(asked.body, 'challenge')), origin);
  return page(`${id}/answer`, { answer: 'approve', assertion });
}
/** `tw ask` started, and the ids it says it asked with, in turn. */
const asking = (...more: string[]) =>
  waiting('ask', S, '--action', 'comment', '--title', 'Post it', '--pin', '1.note', ...more);
function waiting(...args: string[]) {
  const before = new Set(readdirSync(asks));
  // While the test's app is away it can't start one of its own, which would have no stand-in for the judge.
  const run = twIn({ ...env, TREE_WEB_SETUP_PORT: 'none' }, args);
  const id = async (n = 0) => {
    const now = () =>
      readdirSync(asks)
        .filter((f) => f.endsWith('.json') && !before.has(f))
        .sort((a, b) => (record(a.slice(0, -5)).created < record(b.slice(0, -5)).created ? -1 : 1));
    await until(() => now().length > n);
    const found = (now()[n] ?? '').slice(0, -'.json'.length);
    // It is on record before `tw` hears of it.
    await until(() => run.said().includes(`(ask ${found})`));
    return found;
  };
  const said = async () => {
    const { code, out, err } = await run.done;
    return { code, err, result: JSON.parse(out) as unknown };
  };
  return { id, said, done: () => run.done, kill: run.kill };
}

it('says approve once the user signed what was asked, and gives the agent no challenge', async () => {
  const run = asking();
  const id = await run.id();
  expect(await agent(`asks/${id}`)).toEqual({ state: 'pending' });
  expect((await approve(id)).status).toBe(200);
  const { code, result } = await run.said();
  expect(code).toBe(0);
  expect(result).toMatchObject({
    ask: id,
    answer: 'approve',
    proof: 'passkey',
    credential: key.id,
  });
  expect(await agent(`asks/${id}`)).toEqual({ state: 'ended', result });
  // To cancel it changes nothing now.
  expect(await agent(`asks/${id}/cancel`, {})).toEqual({ ask: id, state: 'approved' });
  expect(record(id).state).toBe('approved');
});

const edit = (id: string, change: object) => {
  // In one go: the app reads it meanwhile.
  writeFileSync(`${fileOf(id)}.tmp`, JSON.stringify({ ...record(id), ...change }));
  renameSync(`${fileOf(id)}.tmp`, fileOf(id));
};
it.each([
  [
    'its text',
    (id: string) => {
      edit(id, { detail: 'Something else.' });
    },
    'changed in its file',
  ],
  [
    'its end',
    (id: string) => {
      edit(id, { expires: '2099-01-01T00:00:00.000Z' });
    },
    'changed in its file',
  ],
  [
    'a pinned copy',
    (id: string) => {
      const copy = join(root, S, record(id).pins?.[0]?.file ?? '');
      chmodSync(copy, 0o644);
      writeFileSync(copy, 'Another comment.');
    },
    'the pinned copy of 1.note changed',
  ],
])('is invalid when somebody edits %s while it waits', async (_what, change, reason) => {
  const run = asking();
  const id = await run.id();
  change(id);
  expect((await approve(id)).status).toBe(409);
  const { code, result } = await run.said();
  expect(code).toBe(1);
  expect(result).toMatchObject({ ask: id, answer: 'invalid' });
  expect(field(result, 'reason')).toContain(reason);
  expect(record(id).state).toBe('expired');
});

it('is invalid when only its file says approved', async () => {
  const run = asking();
  const id = await run.id();
  edit(id, { state: 'approved', answered_at: new Date().toISOString() });
  expect((await run.said()).result).toMatchObject({ ask: id, answer: 'invalid' });
});

it('is invalid when another passkey was put in place of the one there was', async () => {
  const run = asking();
  const id = await run.id();
  const other = await softKey();
  storePasskey(root, other, origin);
  try {
    expect((await approve(id, other)).status).toBe(409);
    const { result } = await run.said();
    expect(result).toMatchObject({ answer: 'invalid', reason: 'signed with another passkey' });
    expect(record(id).state).toBe('expired');
    // The same id with another key is no better.
    storePasskey(root, key, origin);
    const again = asking();
    const second = await again.id();
    storePasskey(root, { ...other, id: key.id }, origin);
    const asSame = {
      ...other,
      sign: async (c: string, o: string) => ({ ...(await other.sign(c, o)), id: key.id }),
    };
    expect((await approve(second, asSame)).status).toBe(409);
    expect((await again.said()).result).toMatchObject({ answer: 'invalid' });
  } finally {
    storePasskey(root, key, origin);
  }
});

it('asks again by itself with the same text when the app was restarted', async () => {
  const run = asking('--minutes', '5');
  const first = await run.id();
  await app.down();
  await app.up();
  const second = await run.id(1);
  expect(record(first)).toMatchObject({ state: 'expired', why: 'the app restarted' });
  const shown = ({ action, title, detail }: ReturnType<typeof record>) => ({
    action,
    title,
    detail,
  });
  expect(shown(record(second))).toEqual(shown(record(first)));
  expect(Date.parse(record(second).expires)).toBeLessThan(Date.parse(record(first).expires) + 1000);
  expect((await approve(first)).status).toBe(409);
  expect((await approve(second)).status).toBe(200);
  const { code, err, result } = await run.said();
  expect(code).toBe(0);
  expect(result).toMatchObject({ ask: second, answer: 'approve' });
  expect(err).toContain(`the app restarted and holds ask ${first} no more`);
});

it('never says approve for an answer the app wrote and did not tell before it stopped', async () => {
  const run = asking();
  const id = await run.id();
  await app.down();
  // As the app writes it: signed by the user, over this very text.
  const assertion = await key.sign(signedText(S, id, record(id)), origin);
  const at = new Date().toISOString();
  edit(id, { state: 'approved', assertion, credential: key.id, by: 'page', answered_at: at });
  await app.up();
  expect(await refusal(agent(`asks/${id}`))).toMatchObject({ code: 'none' });
  const second = await run.id(1);
  // Only one of the two may count, and that is the new one.
  expect(record(id)).toMatchObject({
    state: 'expired',
    why: 'asked again after the app restarted',
  });
  expect(record(id).assertion).toBeUndefined();
  await agent(`asks/${second}/cancel`, {});
  const { code, result } = await run.said();
  expect(code).toBe(1);
  expect(result).toMatchObject({ ask: second, answer: 'cancelled' });
});

it('leaves an ask on the page when tw ask is killed', async () => {
  const run = asking();
  const id = await run.id();
  run.kill();
  expect((await approve(id)).status).toBe(200);
  expect(record(id).state).toBe('approved');
});

/** Ask `id`, answered as `change` says while no app held it, asked again by the `tw ask` that waits. */
async function lostWith(change: (id: string) => object) {
  const run = asking();
  const id = await run.id();
  await app.down();
  edit(id, change(id));
  await app.up();
  return { id, ...(await run.done()) };
}
const AT = new Date().toISOString();

it.each([
  ['declined', 'decline'],
  ['cancelled', 'cancelled'],
])('reports an ask that was %s before the restart, and asks no other', async (state, answer) => {
  const count = readdirSync(asks).length;
  const { id, code, out } = await lostWith(() => ({ state, answered_at: AT }));
  expect({ code, said: JSON.parse(out) as unknown }).toMatchObject({
    code: 1,
    said: { ask: id, answer },
  });
  expect(readdirSync(asks).filter((f) => f.endsWith('.json')).length).toBeLessThanOrEqual(
    count + 1,
  );
  expect(record(id).state).toBe(state);
});

it('asks nothing new once tw do has begun with the approval, which stays as it is', async () => {
  const did = { 0: { state: 'started' } };
  const { id, code, err } = await lostWith(() => ({ state: 'approved', did }));
  expect(code).toBe(1);
  expect(err).toContain(`ask ${id} was approved, and its approval is already being carried out`);
  expect(record(id).state).toBe('approved');
});

/** A page message; its id. */
async function saidOnPage() {
  const body = { kind: 'text', text: 'Post the note, please' };
  const said = await web.post(new URL(`${origin}/api/s/${S}/event`), body, true);
  return String(field(await said.json(), 'id'));
}

it('answers the page message an ask names', async () => {
  const msg = await saidOnPage();
  const run = asking('--re', msg);
  const id = await run.id();
  const lines = () =>
    readFileSync(join(root, S, 'chat.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as unknown);
  const acks = () => lines().filter((l) => field(l, 're') === msg);
  await until(() => acks().length > 0);
  await agent(`asks/${id}/cancel`, {});
  expect((await run.said()).code).toBe(1);
  expect(acks().map((l) => field(l, 'state'))).toEqual(['done']);
});

it('waits for a slow guard, and makes one ask', async () => {
  await app.down();
  const count = readdirSync(asks).filter((f) => f.endsWith('.json')).length;
  process.env.JUDGE_MS = '700';
  // Each request is told to come back (202) long before the guard is done.
  const slow = startServer({
    root,
    port: Number(port),
    lanPort: 0,
    setupPort: 0,
    jobWaitMs: 50,
  });
  try {
    const run = asking();
    const id = await run.id();
    expect((await approve(id)).status).toBe(200);
    expect(await run.said()).toMatchObject({ code: 0, result: { ask: id, answer: 'approve' } });
    expect(readdirSync(asks).filter((f) => f.endsWith('.json'))).toHaveLength(count + 1);
  } finally {
    Reflect.deleteProperty(process.env, 'JUDGE_MS');
    slow.stop();
    await app.up();
  }
});

it('sends its first request again when the app stopped under it: one ask, which counts', async () => {
  const own = await startsApp();
  const begun = join(stub, 'begun');
  write(stub, { hangs: `#!/bin/sh\ntouch '${begun}'\nexec sleep 5\n` });
  chmodSync(join(stub, 'hangs'), 0o755);
  await app.down();
  const dying = appOf({ ...env, TREE_WEB_JUDGE: join(stub, 'hangs') });
  await dying.up();
  const before = new Set(readdirSync(asks));
  const run = twIn({ ...own, TREE_WEB_PORT: port }, [
    ...['ask', S, '--action', 'comment', '--title', 'Post it'],
  ]);
  await until(() => existsSync(begun));
  await dying.down();
  const made = () => readdirSync(asks).filter((f) => f.endsWith('.json') && !before.has(f));
  try {
    await until(() => made().length > 0, 40_000);
    expect((await approve((made()[0] ?? '').slice(0, -'.json'.length))).status).toBe(200);
    const { code, out, err } = await run.done;
    expect(err).toContain(`starting it on port ${port}`);
    expect({ code, said: JSON.parse(out) as unknown }).toMatchObject({
      code: 0,
      said: { answer: 'approve' },
    });
    expect(made()).toHaveLength(1);
  } finally {
    run.kill();
    const pid = Number(readFileSync(join(root, 'server.pid'), 'utf8'));
    process.kill(pid, 'SIGKILL');
    await until(async () => !(await app.answers()));
    await app.up();
  }
});

/** Session S with the steps `cmds`, as a resume brings them. */
function brought(cmds: Record<string, string>) {
  const file = join(root, S, 'session.json');
  const session = JSON.parse(readFileSync(file, 'utf8')) as object;
  const steps = Object.fromEntries(
    Object.entries(cmds).map(([name, cmd]) => [name, { repo: 'app', cmd }]),
  );
  write(root, {
    [`${S}/session.json`]: JSON.stringify({ ...session, steps }),
    [`.steps/${S}.resumed`]: '',
  });
}
const toBeConfirmed = async () => {
  const shown = field(await agent('read/steps'), 'shown');
  return (field(shown, 'steps') as { step: string }[]).map((x) => x.step);
};
const confirming = () => waiting('step', 'confirm', S, '--bell');

it('confirms the steps the bell showed once the user signed them, and the agent alone confirms none', async () => {
  brought({ one: 'echo one-a', two: 'echo two-a' });
  const run = confirming();
  const id = await run.id();
  for (const what of ['challenge', 'answer'])
    expect(await refusal(agent(`asks/${id}/${what}`, { answer: 'approve' }))).toMatchObject({
      code: 'may-not',
    });
  expect(await toBeConfirmed()).toEqual(['one', 'two']);
  expect((await approve(id)).status).toBe(200);
  expect(await run.said()).toMatchObject({
    code: 0,
    result: { confirmed: ['one', 'two'], answer: 'approve', ask: id },
  });
  expect(await toBeConfirmed()).toEqual([]);
  expect((await twIn(env, ['run', S, 'one']).done).code).toBe(0);
});

it('confirms nothing when a step changed after the bell showed it', async () => {
  brought({ one: 'echo one-b' });
  const run = confirming();
  const id = await run.id();
  brought({ one: 'echo one-b; echo more' });
  expect((await approve(id)).status).toBe(409);
  const { code, result } = await run.said();
  expect(code).toBe(1);
  expect(result).toEqual({
    confirmed: [],
    answer: 'invalid',
    ask: id,
    reason: `the steps of ${S} changed while the bell asked: ask again`,
  });
  expect(await toBeConfirmed()).toEqual(['one']);
});

it('asks for the steps as they are after a restart, and says when they are others', async () => {
  brought({ one: 'echo one-c' });
  const run = confirming();
  const first = await run.id();
  brought({ one: 'echo one-c', two: 'echo two-c' });
  await app.down();
  await app.up();
  const second = await run.id(1);
  expect(record(second).detail).toContain('echo two-c');
  expect((await approve(first)).status).toBe(409);
  expect(await toBeConfirmed()).toEqual(['one', 'two']);
  expect((await approve(second)).status).toBe(200);
  const { code, err, result } = await run.said();
  expect({ code, result }).toMatchObject({ code: 0, result: { confirmed: ['one', 'two'] } });
  expect(err).toContain(`the commands changed since ask ${first}`);
});

it('what the bell can’t show is confirmed by nothing: tw leaves it to the user, and gives no code', async () => {
  for (const [cmd, why] of [
    ['echo a\u202eb', "has characters that don't show"],
    [`echo ${'x'.repeat(17_000)}`, 'over 16 KB'],
  ] as const) {
    brought({ one: cmd });
    const { code, err, out } = await confirming().done();
    expect({ code, out }).toEqual({ code: 1, out: '' });
    expect(err).toContain(why);
    expect(err).toContain("can't be confirmed at all");
    expect(err).toContain('they run it themselves in a terminal of their own');
    expect(err).toContain("Don't word one yourself");
    expect(err).not.toMatch(/on their yes|step confirm s-1 \S/);
    expect(await toBeConfirmed()).toEqual(['one']);
  }
});

it('takes no word of the agent for the steps, and starts no approval without an app', async () => {
  brought({ one: 'echo one-e' });
  const count = readdirSync(asks).length;
  // One it could answer: these forms still take none.
  const msg = await saidOnPage();
  const more = ['title', 'detail', 'pins', 're', 'steps', 'code', 'do', 'again', 'lesson'];
  for (const field of [...more, 'from', 'source', 'by', 'device', 'id', 'ts'])
    expect([
      field,
      (
        await refusal(
          agent('asks', { key: newSecret(), action: 'steps', [field]: field === 're' ? msg : 'x' }),
        )
      ).code,
    ]).toEqual([field, 'usage']);
  const off = await twIn({ ...env, TREE_WEB_PORT: '0' }, ['step', 'confirm', S, '--bell']).done;
  expect(off).toMatchObject({ code: 1, out: '' });
  expect(readdirSync(asks)).toHaveLength(count);
});

/** Lesson `id`, whose text is in pane `1.<id>`: the user said File it to `read`. */
async function accepted(id: string, text: string, read?: string) {
  const path = await pane(id, text);
  const said = { state: 'accepted', at: AT, seen: 1, s: S, q: 'q9', pane: path };
  const digest = letterDigest(read ?? readFileSync(join(root, S, path), 'utf8'));
  const lessons = [{ id, ...said, digest }];
  write(root, { 'lessons.json': JSON.stringify({ lessons }) });
}

it('files a lesson with exactly the text the user read, asked in its own session', async () => {
  await accepted('l-one', 'Make the bell larger.');
  const run = waiting('lessons', 'file', 'l-one');
  const id = await run.id();
  expect(record(id).pins).toMatchObject([{ pane: '1.l-one' }]);
  expect((await approve(id)).status).toBe(200);
  const { code, err, result } = await run.said();
  expect(code).toBe(0);
  expect(err).toContain(`/?s=${S} (ask ${id}); waiting for the answer`);
  expect(asTw(err)).toContain(
    'next: post the pinned file as it is, then tw lessons set l-one filed',
  );
  expect(result).toMatchObject({ ask: id, action: 'other', answer: 'approve' });
  const [pin] = field(result, 'pins') as { file: string }[];
  expect(readFileSync(pin?.file ?? '', 'utf8')).toBe('Make the bell larger.');
});
