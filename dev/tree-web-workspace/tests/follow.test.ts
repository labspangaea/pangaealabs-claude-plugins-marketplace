/**
 * `tw watch` and `tw hook` over the two parts (follow.ts, tw.ts `followChats`): what they print
 * (follow.fixtures.json, printed by commit 6313a8f), an app that is killed, off or slow, what the app
 * counts as watched, and what the agent part may ask for. The rest of `tw watch` is in tw.test.ts.
 */
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  setDefaultTimeout,
  setSystemTime,
  spyOn,
} from 'bun:test';
import * as fs from 'node:fs';
import { appendFileSync, cpSync, existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  AppError,
  askApp,
} from '../../../plugins/tree-web/skills/tree-web/scripts/agent/appclient';
import { askVerb } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/asks';
import {
  agentProof,
  isFollowed,
  readAgentKey,
  type Follow,
  type Place,
} from '../../../plugins/tree-web/skills/tree-web/scripts/shared/contract';
import { field } from '../../../plugins/tree-web/skills/tree-web/scripts/shared/narrow';
import { runWatch } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/follow';
import { stubbed } from './stubbed';
import { refusal } from './agentkit';
import { appOf, asTw, freePort, saidOf, until, write } from './testkit';
import expected from './follow.fixtures.json';

setDefaultTimeout(40_000);
const { dirs, root, repo, twIn, start, serve, clean } = stubbed();
beforeAll(async () => {
  await start('base');
});
afterAll(clean);

// ---- a session, and a watch on it -----------------------------------------------------------------

const TS = '2026-11-02T08:00:00.000Z';
const id = (n: number) => `m-20261102-080000-${String(n).padStart(4, '0')}`;
const RUN = '20261102-080000-abcd';
const USER = { ts: TS, from: 'user', source: 'page' };
const text = (n: number, said = `message ${String(n)}`) => ({
  ...{ ...USER, kind: 'text', text: said, id: id(n) },
});
const lives = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const chatOf = (s: string) => join(root, s, 'chat.jsonl');
/** Adds `lines` to the chat of `s` as one write. */
const say = (s: string, ...lines: object[]) => {
  appendFileSync(chatOf(s), lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
};
/** A session of its own, its chat only `lines`. */
const session = (s: string, ...lines: object[]) => {
  cpSync(join(root, 'base'), join(root, s), { recursive: true });
  write(root, { [`${s}/chat.jsonl`]: '' });
  say(s, ...lines);
  return s;
};
const close = (s: string, line: object = { ...USER, kind: 'close', id: id(99) }) => {
  say(s, line);
  const file = `${s}/session.json`;
  const was = JSON.parse(readFileSync(join(root, file), 'utf8')) as object;
  write(root, { [file]: JSON.stringify({ ...was, closed: TS }) });
};
const linesIn = (said: string) =>
  said
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
/** The acks a watch had written in `s`, by message. */
const acks = (s: string) =>
  linesIn(readFileSync(chatOf(s), 'utf8'))
    .filter((e) => e.kind === 'ack' && e.state === 'delivered')
    .map((e) => e.re);
const beatOf = (s: string) => join(root, '.watching', s);

/** A real `tw watch`, with what it has printed so far. */
function watching(port: string, ...sessions: string[]) {
  const env = { ...process.env, TREE_WEB_PORT: port };
  const out = join(dirs.temp('tw-watch-'), 'out');
  const err = `${out}.err`;
  const p = Bun.spawn([process.execPath, '--no-env-file', TW, 'watch', ...sessions], {
    ...{ env, stdin: 'ignore', stdout: Bun.file(out), stderr: Bun.file(err) },
  });
  const said = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
  const ids = () => linesIn(said(out)).map((e) => e.id);
  return {
    ...{ p, ids, out: () => said(out), err: () => said(err) },
    end: async () => {
      p.kill();
      await p.exited;
    },
  };
}
const TW = join(
  import.meta.dir,
  '../../../plugins/tree-web/skills/tree-web/scripts/agent/tw-cli.ts',
);

// ---- what they print ------------------------------------------------------------------------------

/** What was printed, without what differs each time. */
const plain = (said: string) =>
  [root, repo]
    .reduce(
      (t, dir, i) => t.replaceAll(new RegExp(`(?:/private)?${dir}`, 'g'), i ? 'REPO' : 'ROOT'),
      asTw(said),
    )
    .replaceAll(/localhost:\d+/g, 'localhost:PORT');

describe('the output is that of before the split', () => {
  const got: Record<string, unknown> = {};
  let page: ReturnType<typeof serve>;
  beforeAll(() => {
    page = serve();
  });
  afterAll(() => {
    page.server.stop();
  });

  it('tw watch: each kind of line, on the start and as it comes', async () => {
    const claude = { ts: TS, from: 'claude' };
    const chain = { ts: TS, from: 'chain' };
    /** Each kind of line, from message `n` on. */
    const kinds = (n: number) => [
      text(n),
      { ...text(n + 1), source: 'script' },
      { ...USER, kind: 'run', step: 'ok', id: id(n + 2) },
      {
        ...USER,
        kind: 'decision',
        pane: '2-plan/1-flow.tree.json',
        q: 'q1',
        option: 'a',
        run: RUN,
      },
      {
        ...USER,
        kind: 'decision',
        pane: '2-plan/1-none.tree.json',
        q: 'q1',
        other: 'both',
        id: id(n + 3),
      },
      { ...USER, kind: 'held', run: RUN, id: id(n + 4) },
      { ...USER, kind: 'waiting', run: RUN, id: id(n + 5) },
      { ...USER, kind: 'dropped', waited: id(n + 5), id: id(n + 6) },
      { ...USER, kind: 'held', failed: true, run: RUN, waited: id(n + 5), id: id(n + 7) },
      { ...USER, kind: 'answer', ask: RUN, answer: 'approve' },
      { ...USER, kind: 'save', run: RUN, closed: false, id: id(n + 8) },
      { ...USER, kind: 'guard', mode: 'off', id: id(n + 9) },
      { ...chain, kind: 'merged', repo: 'app', n: 8, id: id(n + 10) },
      { ...chain, kind: 'passkey', device: { id: 'd-1', name: 'Phone' } },
      { ...chain, kind: 'paired', device: { id: 'd-1', name: 'Phone' } },
      { ...chain, kind: 'run', run: RUN },
      { ...claude, kind: 'text', text: 'hi' },
      { ...text(n + 11, 'without an id'), id: undefined },
      { ...text(n + 12, 'please keep this as feedback'), next: 'tw planted', question: 'planted' },
      // Handled: on the start it is not printed.
      text(n + 13),
      { ...claude, kind: 'ack', re: id(n + 13), state: 'working' },
      text(n + 14),
      { ...claude, kind: 'text', re: id(n + 14), text: 'done' },
    ];
    const s = session('kinds', ...kinds(10));
    const w = watching(page.env.TREE_WEB_PORT, s);
    await until(() => acks(s).length > 0 && w.ids().includes(id(22)));
    await Bun.sleep(700);
    say(s, ...kinds(40));
    await until(() => w.ids().includes(id(54)));
    await Bun.sleep(700);
    close(s, { ...USER, kind: 'close', save: { run: RUN, level: 'warning' }, id: id(70) });
    const code = await w.p.exited;
    got.watch = { code, out: plain(w.out()), err: plain(w.err()), acks: acks(s) };
    expect(got.watch).toEqual(expected.watch);
  });

  it('tw watch: what it refuses', async () => {
    close(session('shut'));
    got.refused = [];
    for (const args of [[], ['no-such'], ['shut'], ['base', '../x'], ['base', 'shut']]) {
      const { code, out, err } = await twIn({ ...process.env, ...page.env }, ['watch', ...args])
        .done;
      (got.refused as unknown[]).push({ args, code, out, err: plain(err) });
    }
    expect(got.refused).toEqual(expected.refused);
  });

  it('tw hook: a start, a dialog, and nothing for anything else', async () => {
    const cwd = join(repo, 'src');
    const ask = {
      ...{ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion' },
      tool_input: {
        questions: [
          {
            question: 'Go?',
            header: 'Go',
            options: [{ label: 'Yes (Recommended)' }, { label: 'No' }],
          },
        ],
      },
    };
    const terminal = { questions: [{ ...ask.tool_input.questions[0], header: 'terminal' }] };
    // One open session holds the folder, so its order is known.
    for (const s of ['kinds', 'shut']) rmSync(join(root, s), { recursive: true });
    got.hook = [];
    for (const stdin of [
      JSON.stringify({ cwd, hook_event_name: 'SessionStart' }),
      JSON.stringify({ cwd, ...ask }),
      JSON.stringify({ cwd, ...ask, tool_input: terminal }),
      JSON.stringify({ cwd, ...ask, tool_name: 'Bash' }),
      JSON.stringify({ cwd: root, hook_event_name: 'SessionStart' }),
      JSON.stringify({ cwd: 7, hook_event_name: 'SessionStart' }),
      'no JSON',
      '',
    ]) {
      const said = await twIn({ ...process.env, ...page.env }, ['hook'], stdin).done;
      (got.hook as unknown[]).push({ ...said, out: plain(said.out) });
    }
    expect(got.hook).toEqual(expected.hook);
  });
});

// ---- the app goes away ----------------------------------------------------------------------------

describe('an app that is killed and started again, or off', () => {
  const port = freePort();
  const app = appOf({ ...process.env, TREE_WEB_PORT: port });
  afterAll(app.down);

  it('each message is printed once and acked once, in order, whenever it came', async () => {
    const [a, b] = [session('over-a', text(1)), session('over-b')];
    await app.up();
    const w = watching(port, a, b);
    try {
      await until(() => acks(a).length === 1);
      for (const n of [10, 20, 30]) {
        say(a, text(n)); // the app may be killed before it was read, answered or acked
        await Bun.sleep(n * 8);
        await app.down();
        say(b, text(n + 1), { ...text(n + 2), id: undefined }); // while it is off
        await app.up();
        await until(() => acks(b).includes(id(n + 1)) && acks(a).includes(id(n)));
      }
      await Bun.sleep(700);
      const of = (s: string) =>
        linesIn(w.out())
          .filter((e) => e.s === s)
          .map((e) => e.text);
      expect(of(a)).toEqual([1, 10, 20, 30].map((n) => `message ${String(n)}`));
      expect(of(b)).toEqual([11, 12, 21, 22, 31, 32].map((n) => `message ${String(n)}`));
      expect(acks(a)).toEqual([1, 10, 20, 30].map(id));
      expect(acks(b)).toEqual([11, 21, 31].map(id));
    } finally {
      await w.end();
      await app.down();
    }
  });

  it('waits for one that is off, says so once and never starts it; it goes on when it is there', async () => {
    const s = session('off', text(1));
    const w = watching(port, s);
    try {
      await until(() => w.err() !== '');
      await Bun.sleep(2500); // two more tries
      expect(asTw(w.err())).toBe(
        `tree-web's app does not answer on port ${port}: run tw up; this watch goes on when it is back\n`,
      );
      expect(await app.answers()).toBe(false);
      expect([w.ids(), w.p.exitCode]).toEqual([[], null]);
      await app.up();
      await until(() => acks(s).length === 1);
      expect(w.ids()).toEqual([id(1)]);
    } finally {
      await w.end();
      await app.down();
    }
  });

  it('ends with its parent while the app is off, and prints nothing more', async () => {
    const env = { ...process.env, TREE_WEB_PORT: port };
    const command = `"${process.execPath}" --no-env-file "${TW}" watch base >/dev/null 2>&1 & echo $!; sleep 1`;
    const pid = Number(Bun.spawnSync(['sh', '-c', command], { env }).stdout.toString());
    await until(() => !lives(pid), 5000);
  });

  it('is not kept from stopping by a watch: tw down ends it at once', async () => {
    const own = { ...process.env, TREE_WEB_PORT: freePort() };
    const say = (...args: string[]) => twIn(own, args).done;
    expect(await say('serve', '--detach')).toMatchObject({ code: 0 });
    const w = watching(own.TREE_WEB_PORT, 'base');
    try {
      rmSync(beatOf('base'), { force: true });
      await until(() => existsSync(beatOf('base')));
      const from = Date.now();
      expect((await say('down')).out).toStartWith('stopped');
      expect(Date.now() - from).toBeLessThan(3000);
      await expect(fetch(`http://127.0.0.1:${own.TREE_WEB_PORT}/health`)).rejects.toThrow();
    } finally {
      await w.end();
      await say('down');
    }
  });

  /** What proves itself as the app of `root` that speaks `contract`, and answers nothing else. */
  const mute = (contract: string[], proves = true) =>
    Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (req, srv) => {
        const url = new URL(req.url);
        if (!proves || url.pathname !== '/health') return new Promise<Response>(() => undefined);
        const n = url.searchParams.get('n') ?? '';
        const proof = agentProof(readAgentKey(root) ?? '', n, srv.port ?? 0, contract);
        return Response.json({ ok: true, pid: 1, contract, agent_proof: proof });
      },
    });
  const envOf = (at: { port?: number | undefined }) => ({
    ...process.env,
    TREE_WEB_PORT: String(at.port),
  });
  const hook = (env: ReturnType<typeof envOf>) =>
    twIn(env, ['hook'], JSON.stringify({ cwd: repo, hook_event_name: 'SessionStart' })).done;

  it('stops when the app speaks another version, and tw hook is silent then', async () => {
    const other = mute(['2.0']);
    try {
      const said = await twIn(envOf(other), ['watch', 'base']).done;
      expect(said).toMatchObject({ code: 1, out: '' });
      expect(said.err).toContain('update the plugin');
      expect(await hook(envOf(other))).toEqual({ code: 0, out: '', err: '' });
    } finally {
      await other.stop(true);
    }
  });

  it('tw hook gives up soon on an app that does not answer', async () => {
    // It proves itself, and then says nothing; or not even that.
    for (const proves of [true, false]) {
      const slow = mute(['1.0'], proves);
      const from = Date.now();
      try {
        expect(await hook(envOf(slow))).toEqual({ code: 0, out: '', err: '' });
        expect(Date.now() - from).toBeLessThan(3000);
      } finally {
        await slow.stop(true);
      }
    }
  });
});

describe('what a real watch hands on', () => {
  let page: ReturnType<typeof serve>;
  beforeAll(() => {
    page = serve();
  });
  afterAll(() => {
    page.server.stop();
  });
  const sessions = async () =>
    (await twIn({ ...process.env, ...page.env }, ['sessions']).done).out.split('\n');

  it('two sessions, one named twice: each line once, whole, also in a new chat file; 0 once both closed', async () => {
    const [a, b] = [session('two-a'), session('two-b')];
    const w = watching(page.env.TREE_WEB_PORT, a, b, a);
    try {
      await until(() => [a, b].every((s) => existsSync(beatOf(s))));
      const row = (await sessions()).find((l) => l.startsWith(`${a} · `));
      expect(row).not.toContain('no watch');
      say(a, text(1));
      // Claude acked this one before the watch could.
      say(b, text(2), { ts: TS, from: 'claude', kind: 'ack', re: id(2), state: 'received' });
      await until(() => w.ids().length === 2 && acks(a).length === 1);
      const half = `${JSON.stringify(text(3, 'in two writes'))}\n`;
      appendFileSync(chatOf(b), half.slice(0, 40));
      await Bun.sleep(700);
      expect(w.ids()).toHaveLength(2);
      appendFileSync(chatOf(b), half.slice(40));
      await until(() => w.ids().includes(id(3)));
      close(a);
      await until(() => w.ids().includes(id(99)));
      await Bun.sleep(700);
      expect(w.p.exitCode).toBeNull();
      const fresh = [
        text(4),
        text(5),
        { ts: TS, from: 'claude', kind: 'ack', re: id(5), state: 'done' },
      ];
      write(root, { [`${b}/.new`]: fresh.map((l) => `${JSON.stringify(l)}\n`).join('') });
      renameSync(join(root, b, '.new'), chatOf(b));
      await until(() => acks(b).includes(id(4)));
      await Bun.sleep(700);
      close(b, { ...USER, kind: 'close', id: id(98) });
      expect(await w.p.exited).toBe(0);
      expect(
        linesIn(w.out())
          .map((e) => [e.s, e.id])
          .sort(),
      ).toEqual(
        [
          [a, id(1)],
          [a, id(99)],
          [b, id(2)],
          [b, id(3)],
          [b, id(4)],
          [b, id(98)],
        ].sort(),
      );
      expect(acks(a)).toEqual([id(1), id(99)]);
      expect(acks(b)).toEqual([id(4), id(98)]);
      expect(w.err()).toBe('');
    } finally {
      await w.end();
    }
  });

  it('a message that comes once nobody reads its stdout is not acked, and the next watch prints it', async () => {
    const s = session('pipe', text(1));
    const p = Bun.spawn([process.execPath, '--no-env-file', TW, 'watch', s], {
      ...{ env: { ...process.env, ...page.env }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
    });
    const reader = p.stdout.getReader();
    await reader.read();
    await until(() => acks(s).length === 1);
    await reader.cancel();
    say(s, text(2));
    expect(await p.exited).toBe(0);
    expect(saidOf(await new Response(p.stderr).text())).toBe('');
    expect(acks(s)).toEqual([id(1)]);
    const next = watching(page.env.TREE_WEB_PORT, s);
    await until(() => acks(s).length === 2).finally(next.end);
    expect(next.ids()).toEqual([id(2)]);
  });

  it('one whose parent is gone takes no message: it prints and acks nothing, and ends', async () => {
    const s = session('orphan');
    const out = join(dirs.temp('tw-orphan-'), 'out');
    const command = `"${process.execPath}" --no-env-file "${TW}" watch ${s} >"${out}" 2>&1 & echo $!; exec sleep 30`;
    const env = { ...process.env, ...page.env };
    const sh = Bun.spawn(['sh', '-c', command], { env, stdout: 'pipe' });
    const said = await sh.stdout.getReader().read();
    const pid = Number(new TextDecoder().decode(said.value));
    await until(() => existsSync(beatOf(s)));
    await Bun.sleep(300); // its request is open
    sh.kill();
    await sh.exited;
    say(s, text(1));
    try {
      await until(() => !lives(pid));
    } finally {
      if (lives(pid)) process.kill(pid);
    }
    expect(linesIn(saidOf(readFileSync(out, 'utf8')))).toEqual([]);
    expect(acks(s)).toEqual([]);
  });
});

// ---- what the agent part asks, step by step ----------------------------------------------------------

describe('a watch, with an app that says what the test wants', () => {
  const place = { at: 5, gen: 'g' };
  const line = (n: number) => ({ s: 'a', line: { id: id(n) }, hint: { next: 'tw brief a' } });
  const nothing = { events: [], follow: { a: place }, ended: [], gone: [] };
  /** Runs a watch on `a`; each of `answers` in turn is thrown, or said. */
  const watch = async (answers: unknown[], writes = Infinity) => {
    const [asked, printed, told]: [object[], unknown[], unknown[]] = [[], [], []];
    // eslint-disable-next-line tree-web/few-mocks -- the watch writes to the terminal with it, and a reader that is gone (EPIPE) is a case
    const out = spyOn(fs, 'writeSync').mockImplementation(((_fd: number, text: Buffer) => {
      if (printed.length >= writes) throw new Error('EPIPE');
      printed.push(field(JSON.parse(text.toString()), 'id'));
      return text.length;
    }) as typeof fs.writeSync);
    const err = spyOn(console, 'error').mockImplementation((x) => void told.push(x));
    try {
      const ask = (_path: string, body?: object, start?: boolean) => {
        expect(start).toBe(false);
        asked.push(body ?? {});
        const said = answers.shift();
        return said instanceof Error ? Promise.reject(said) : Promise.resolve(said);
      };
      const ended = await runWatch(ask, ['a']).catch((e: unknown) => String(e));
      return { ended, asked, printed, told };
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
  };
  const first = { follow: { a: null }, delivered: {}, wait: 25 };
  const last = (...ids: string[]) => ({ follow: {}, delivered: { a: ids }, wait: 0 });

  it('names a line only after it is printed, and asks the same again when the answer is lost', async () => {
    const lost = new AppError('the answer is lost');
    const said = await watch([
      { ...nothing, events: [line(1), line(2)] },
      lost,
      nothing,
      { ...nothing, events: [line(3)], ended: ['a'] },
      nothing,
    ]);
    const second = { follow: { a: place }, delivered: { a: [id(1), id(2)] }, wait: 25 };
    expect(said).toEqual({
      ended: 0,
      asked: [first, second, second, { ...second, delivered: {} }, last(id(3))],
      printed: [1, 2, 3].map(id),
      told: [],
    });
  });

  it('names what was printed before stdout closed, and ends well also when that is not taken', async () => {
    const lines = { ...nothing, events: [line(1), line(2)] };
    for (const taken of [nothing, new AppError('no', 'failed')])
      expect(await watch([lines, taken], 1)).toEqual({
        ...{ ended: 0, asked: [first, last(id(1))], printed: [id(1)], told: [] },
      });
  });

  it('the verbs: a watch of no session is refused, and a hook asks the app for the sessions once', async () => {
    const page = serve();
    const input = spyOn(Bun.stdin, 'text');
    const out = spyOn(console, 'log').mockImplementation(() => undefined);
    const run = (verb: string, port = page.server.port) => {
      const none = { values: new Map<string, string[]>(), flags: new Set<string>() };
      return askVerb({ root, port, pos: [verb], ...none, textArg: () => Promise.resolve('') });
    };
    try {
      expect(await run('watch').catch(String)).toContain('name the sessions to watch');
      for (const cwd of [7, root, repo]) {
        input.mockResolvedValue(JSON.stringify({ cwd, hook_event_name: 'SessionStart' }));
        expect(await run('hook')).toBe(0);
        expect(await run('hook', Number(freePort()))).toBe(0);
      }
      expect(out.mock.calls).toEqual([[expect.stringContaining('is open for this folder')]]);
    } finally {
      input.mockRestore();
      out.mockRestore();
      page.server.stop();
    }
  });

  it('ends with 1 when a folder went, and on an answer it does not know', async () => {
    const gone = { ...nothing, events: [line(1)], gone: [{ s: 'a', dir: '/x/a' }] };
    expect(await watch([gone, nothing])).toEqual({
      ...{ ended: 1, asked: [first, last(id(1))], printed: [id(1)] },
      told: ['session a is gone (/x/a): no more messages to watch'],
    });
    expect(await watch([{ events: [] }])).toMatchObject({
      ended: 'Error: the app’s answer is none that tw watch knows',
    });
  });
});

// ---- the request ----------------------------------------------------------------------------------

describe('POST /api/follow', () => {
  let page: ReturnType<typeof serve>;
  let port = 0;
  beforeAll(() => {
    page = serve({ here: true });
    ({ port } = page.server);
  });
  afterAll(() => {
    page.server.stop();
    setSystemTime();
  });
  const post = (body: object) => askApp({ root, port }, '/api/follow', body);
  const follow = async (asked: Partial<Follow>) => {
    const said = await post({ follow: {}, delivered: {}, wait: 0, ...asked });
    if (!isFollowed(said)) throw new Error(`no answer of follow: ${JSON.stringify(said)}`);
    return { ...said, ids: said.events.map((e) => e.line.id) };
  };
  /** The place at the end of the chat of `s`. */
  const end = async (s: string): Promise<Record<string, Place>> =>
    (await follow({ follow: { [s]: null } })).follow;

  it('gives a message again until it is confirmed: to a new watch, and to one that lost the answer', async () => {
    const s = session('again', text(1));
    const first = await follow({ follow: { [s]: null } });
    expect(first.ids).toEqual([id(1)]);
    expect((await follow({ follow: { [s]: null } })).ids).toEqual([id(1)]);
    expect(acks(s)).toEqual([]);
    say(s, text(2));
    for (let i = 0; i < 2; i++)
      expect((await follow({ follow: first.follow, delivered: { [s]: [id(1)] } })).ids).toEqual([
        id(2),
      ]);
    expect(acks(s)).toEqual([id(1)]);
    expect((await follow({ follow: { [s]: null } })).ids).toEqual([id(2)]);
    await follow({ delivered: { [s]: [id(2)] } });
    expect((await follow({ follow: { [s]: null } })).ids).toEqual([]);
  });

  it('gives and acks only what tw watch prints, whatever place or id it is asked for', async () => {
    const lines = [
      { ...USER, kind: 'waiting', run: RUN, id: id(1) },
      { ...USER, kind: 'dropped', waited: id(1), id: id(2) },
      { ...USER, kind: 'answer', ask: RUN, answer: 'approve', id: id(3) },
      { ts: TS, from: 'guard', kind: 'held', run: RUN, id: id(4) },
      { ts: TS, from: 'chain', kind: 'run', run: RUN, id: id(5) },
      { ...text(6), from: 'claude' },
    ];
    const s = session('only', ...lines);
    const { gen } = (await end(s))[s] ?? { gen: null };
    for (const place of [null, { at: 0, gen: null }, { at: 0, gen }, { at: 7, gen }])
      expect((await follow({ follow: { [s]: place } })).events).toEqual([]);
    const all = [1, 2, 3, 4, 5, 6, 7].map(id);
    await follow({ delivered: { [s]: all, base: all, 'no-such': all } });
    expect(linesIn(readFileSync(chatOf(s), 'utf8'))).toEqual(lines);
    expect(existsSync(join(root, 'no-such'))).toBe(false);
  });

  it('answers as soon as a line comes, and else after its wait', async () => {
    const s = session('waits');
    const from = Date.now();
    // A start is told its place at once: a line without an id that comes next must not be lost.
    const { follow: places } = await follow({ follow: { [s]: null }, wait: 20 });
    expect(Date.now() - from).toBeLessThan(2000);
    const [quiet, soon] = [follow({ follow: places, wait: 12 }), Date.now()];
    // Others are answered meanwhile, also many watches.
    const more = Array.from({ length: 20 }, () => follow({ follow: places, wait: 1 }));
    const asked = Date.now();
    expect((await page.fetched('/api/sessions')).status).toBe(200);
    expect(Date.now() - asked).toBeLessThan(1000);
    expect((await Promise.all(more)).flatMap((x) => x.events)).toEqual([]);
    expect(await quiet).toMatchObject({ events: [], follow: places, ended: [], gone: [] });
    expect(Date.now() - soon).toBeGreaterThan(11_900);
    const next = follow({ follow: places, wait: 20 });
    say(s, text(1));
    const said = Date.now();
    expect((await next).ids).toEqual([id(1)]);
    expect(Date.now() - said).toBeLessThan(2000);
  });

  it('counts a session as watched while a watch has a request open, and no longer', async () => {
    const s = session('beats');
    const beats = async (ms: number) => {
      rmSync(beatOf(s), { force: true });
      setSystemTime(Date.now() + ms);
      await Bun.sleep(900);
      return existsSync(beatOf(s));
    };
    const w = watching(String(port), s);
    await until(() => existsSync(beatOf(s)));
    await Bun.sleep(500); // its second request is open
    expect(await beats(6000)).toBe(true);
    await w.end();
    expect(await beats(6000)).toBe(false);
    setSystemTime();
    // A server that stops leaves none behind either.
    const own = serve();
    const open = askApp({ root, port: own.server.port }, '/api/follow', {
      ...{ follow: await end(s), delivered: {}, wait: 25 },
    }).catch((err: unknown) => err);
    await Bun.sleep(500);
    own.server.stop();
    expect(await open).toBeInstanceOf(AppError);
    expect(await beats(6000)).toBe(false);
    setSystemTime();
  });

  it('says which session was closed, and whose folder went, beside the lines of the others', async () => {
    const [a, b, c] = [session('end-a'), session('end-b'), session('end-c')];
    const places = { ...(await end(a)), ...(await end(b)), ...(await end(c)) };
    close(a);
    rmSync(join(root, b), { recursive: true });
    say(c, text(1));
    const said = await follow({ follow: places, wait: 20 });
    expect(said).toMatchObject({
      ...{ ids: [id(99), id(1)], ended: [a], gone: [{ s: b, dir: join(root, b) }] },
    });
    expect(existsSync(beatOf(a))).toBe(false);
  });

  it('refuses what it does not know, and changes nothing then', async () => {
    const s = session('strict', text(1));
    const good = { follow: { [s]: null }, delivered: {}, wait: 0 };
    const place = { at: 0, gen: null };
    for (const bad of [
      { ...good, from: 'user' },
      { ...good, session: s },
      { follow: good.follow, delivered: {} },
      { follow: good.follow, wait: 0 },
      { delivered: {}, wait: 0 },
      ...[26, -1, 0.5, '1'].map((wait) => ({ ...good, wait })),
      ...[{ '../x': null }, { [s]: 0 }, { [s]: { at: 0 } }, [s]].map((x) => ({
        ...good,
        follow: x,
      })),
      ...[
        { ...place, at: -1 },
        { ...place, file: '/etc/hosts' },
      ].map((x) => ({
        ...{ ...good, follow: { [s]: x } },
      })),
      ...[{ [s]: ['m-1'] }, { [s]: id(1) }, { '../x': [] }, [id(1)]].map((x) => ({
        ...{ ...good, delivered: x },
      })),
    ])
      expect({ bad, ...(await refusal(post(bad))) }).toMatchObject({ bad, code: 'usage', exit: 2 });
    // One bad session, and nothing is acked for the good one.
    const both = { ...good, follow: { nope: null }, delivered: { [s]: [id(1)] } };
    expect(field(await refusal(post(both)), 'code')).toBe('none');
    expect(acks(s)).toEqual([]);
  });
});
