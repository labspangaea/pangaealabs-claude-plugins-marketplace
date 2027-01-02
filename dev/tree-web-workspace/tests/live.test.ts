/**
 * What the hooks of Claude Code run (scripts/live.sh, agent/live.ts): the report for the line under every
 * window, and the watch that wakes an idle conversation. The real script, app and git; the events are those
 * of the real Claude Code 2.1.358 (live.fixtures.json), with their paths made up.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import {
  agentProof,
  answerSignature,
  readAgentKey,
  signedRequest,
} from '../../../plugins/tree-web/skills/tree-web/scripts/shared/contract';
import { field } from '../../../plugins/tree-web/skills/tree-web/scripts/shared/narrow';
import { askApp } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/appclient';
import {
  appOf,
  asTw,
  freePort,
  olderApp,
  pageTokenOf,
  runApp,
  until,
  write,
  type Env,
} from './testkit';
import { TS, chats, id as msg, text } from './chats.suite';
import { stubbed } from './stubbed';
import recorded from './live.fixtures.json';

// Not for a slow step, which `until` ends before: the clock also runs while the computer sleeps.
setDefaultTimeout(180_000);
const PLUGIN = resolve(import.meta.dir, '../../../plugins/tree-web');
const SKILL = join(PLUGIN, 'skills/tree-web');
const LIVE = join(SKILL, 'scripts/live.sh');
const { dirs, root, repo, twIn, start, serve, clean } = stubbed();
let page: ReturnType<typeof serve>;
beforeAll(async () => {
  await start('base');
  page = serve();
});
afterAll(() => {
  for (const p of claudes) p.kill('SIGKILL');
  page.server.stop();
  clean();
});

// ---- a session, a conversation and its events -------------------------------------------------------

type Event = Record<string, unknown>;
const { chatOf, say, session, close, acks: delivered } = chats(root);

let conversations = 0;
const conversation = () => `c0000000-0000-4000-8000-${String(++conversations).padStart(12, '0')}`;
/** An event as Claude Code sends it, its conversation first. */
const event = (id: string, name: string, more: Event = {}): Event => ({
  ...{ session_id: id, transcript_path: `/home/u/.claude/projects/p/${id}.jsonl`, cwd: repo },
  ...(name.startsWith('Session') ? {} : { prompt_id: 'p1' }),
  ...{ hook_event_name: name, ...more },
});
const bash = (call: string, more: Event = {}) => ({
  ...{ tool_name: 'Bash', tool_use_id: call },
  tool_input: { command: 'make secret-target', description: 'Run the tests', ...more },
});

/** What Claude Code tells its hooks and commands in a terminal. */
const CLAUDE = { CLAUDE_PID: String(process.pid), CLAUDE_CODE_SESSION_ATTENDED: '1' };
const envOf = (more: Env = {}): Env => ({ ...process.env, ...page.env, ...CLAUDE, ...more });
/** An app of the test's own, to stop and start again, and the environment that names it. */
function ownApp() {
  const env = envOf({ TREE_WEB_PORT: freePort() });
  return { env, app: appOf({ ...env, TREE_WEB_PORT: String(env.TREE_WEB_PORT) }) };
}
/** Another Claude Code: its process, and the environment of its hooks and commands. */
const claudes: Bun.Subprocess[] = [];
function claude(more: Env = {}) {
  const p = Bun.spawn(['sleep', '900'], { stdio: ['ignore', 'ignore', 'ignore'] });
  claudes.push(p);
  const quit = async () => {
    p.kill('SIGKILL');
    await p.exited;
  };
  return { env: envOf({ CLAUDE_PID: String(p.pid), ...more }), pid: p.pid, quit };
}
/** What hooks.json gives the script for an event. */
const ARGS = new Map([
  ['SessionStart', ['resumed']],
  ['SessionEnd', ['ended']],
]);
/** `env` with the conversation of `e`, as Claude Code's hooks have it. */
const inEnv = (e: Event | string, env: Env): Env =>
  typeof e === 'string' ? env : { ...env, CLAUDE_CODE_SESSION_ID: String(e.session_id) };
/** The script as Claude Code runs it: its exit code and all it printed. */
async function hook(e: Event | string, env = envOf(), cwd?: string) {
  const args = typeof e === 'string' ? [] : (ARGS.get(String(e.hook_event_name)) ?? []);
  const p = Bun.spawn(['sh', LIVE, ...args], {
    ...(cwd === undefined ? {} : { cwd }),
    ...{ env: inEnv(e, env), stdout: 'pipe', stderr: 'pipe' },
    stdin: Buffer.from(typeof e === 'string' ? e : JSON.stringify(e)),
  });
  const code = await p.exited;
  const said = await new Response(p.stdout).text();
  return { said: { code, said: said + (await new Response(p.stderr).text()) } };
}
const SILENT = { code: 0, said: '' };
/** The same as the watch: it waits. */
function waiter(e: Event, env = envOf()) {
  const resumed = e.hook_event_name === 'SessionStart' ? ['resumed'] : [];
  const p = Bun.spawn(['sh', LIVE, 'wait', ...resumed], {
    ...{
      env: inEnv(e, env),
      stdin: Buffer.from(JSON.stringify(e)),
      stdout: 'pipe',
      stderr: 'pipe',
    },
  });
  const done = (async () => {
    const [out, err] = await Promise.all([p.stdout.text(), p.stderr.text()]);
    return { code: await p.exited, out, err };
  })();
  return { p, done };
}
const marker = (id: string, kind = '', at = root) => join(at, '.live', id + kind);
const sessionOf = (id: string) =>
  existsSync(marker(id)) ? readFileSync(marker(id), 'utf8') : undefined;
/** `tw <args>` in the conversation `id`. */
const twFrom = async (id: string, args: string[], env = envOf()) => {
  // No app is started here when the test's own is gone: it would run on with the user's judge.
  const own = { ...env, CLAUDE_CODE_SESSION_ID: id, TREE_WEB_APP: '/no/such-app' };
  const said = await twIn(own, args).done;
  return { ...said, err: asTw(said.err), out: asTw(said.out) };
};
const bound = async (s: string, env = envOf()) => {
  const id = conversation();
  expect(await twFrom(id, ['progress', s], env)).toMatchObject({ code: 0 });
  expect(sessionOf(id)).toBe(s);
  return id;
};
interface Live {
  live: {
    open: boolean;
    count: number;
    text?: string;
    asked?: { what: string };
    end?: { how: string };
    ends: { text: string }[];
  } | null;
  answers: { html?: string }[];
}
const lineOf = async (s: string, env = envOf(), at = root) => {
  const url = `http://127.0.0.1:${String(env.TREE_WEB_PORT)}/api/s/${s}/live`;
  return (await (
    await fetch(url, { headers: { 'X-Tree-Web-Token': pageTokenOf(at) } })
  ).json()) as Live;
};
const watched = (s: string) => existsSync(join(root, '.watching', s));
/** Stand-ins for `names` first on the PATH; each writes that it ran to `ran`. */
function standIns(...names: string[]) {
  const dir = dirs.temp('tw-bin-');
  const ran = join(dir, 'ran');
  for (const name of names) {
    write(dir, { [name]: `#!/bin/sh\necho ${name} >>'${ran}'\n` });
    chmodSync(join(dir, name), 0o755);
  }
  return { PATH: `${dir}:${process.env.PATH ?? ''}`, ran: () => existsSync(ran) };
}

// ---- the requests ----------------------------------------------------------------------------------

/**
 * In the app's place: takes each report and keeps what it was sent. It leaves the first `asleep`
 * requests without an answer, and the first `late` reports, which it took.
 */
function recorder({ asleep = 0, late = 0 } = {}) {
  const status = 200;
  const got: Event[] = [];
  let asked = 0;
  const never = () => new Promise<Response>(() => undefined);
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 0,
    fetch: async (req, srv) => {
      const key = readAgentKey(root) ?? '';
      const port = srv.port ?? 0;
      const { pathname: path, searchParams } = new URL(req.url);
      if (++asked <= asleep) return never();
      if (path === '/health') {
        const proof = agentProof(key, searchParams.get('n') ?? '', port, ['1.2']);
        return Response.json({ ok: true, pid: 1, contract: ['1.2'], agent_proof: proof });
      }
      const header = req.headers.get('x-tree-web-agent') ?? '';
      const signed = signedRequest(key, { method: 'POST', path, port, contract: '1.2' }, header);
      got.push((await req.json()) as Event);
      if (got.length <= late) return never();
      const headers = { 'x-tree-web-answer': answerSignature(key, signed?.n ?? '', status, '{}') };
      return new Response('{}', { status, headers });
    },
  });
  const env = envOf({ TREE_WEB_PORT: String(server.port) });
  return { got, env, asked: () => asked, stop: () => server.stop(true) };
}
/**
 * What `events` send, one after the other as in Claude Code; `sends`: whether one sends something. An end
 * that was told again, as the answer was slow, counts once, as the app takes it.
 */
async function sent(events: Event[], sends: (e: Event) => boolean = tells) {
  const app = recorder();
  const id = conversation();
  const from = Date.now();
  try {
    for (const e of events) {
      write(root, { [`.live/${id}`]: 'base' });
      const before = app.got.length;
      expect((await hook({ ...e, session_id: id }, app.env)).said).toEqual(SILENT);
      if (sends(e)) await until(() => app.got.length > before);
    }
    for (const r of app.got) {
      expect(r.conversation).toBe(id);
      // When it happened: not before this began, and not after it arrived.
      expect(Number(r.at)).toBeGreaterThanOrEqual(from - 1);
      expect(Number(r.at)).toBeLessThanOrEqual(Date.now() + 1);
    }
    const once = new Map(app.got.map((r) => [JSON.stringify(r), r]));
    return [...once.values()].map(({ conversation: _c, at: _at, ...rest }) => rest);
  } finally {
    await app.stop();
  }
}
const run = (name: keyof typeof recorded): Event[] =>
  JSON.parse(JSON.stringify(recorded[name]).replaceAll('/work/proj', repo)) as Event[];

/** One of these tells the app nothing. */
const QUIET = ['SessionStart', 'SubagentStart', 'PermissionRequest'];
const tells = (e: Event) => !QUIET.includes(String(e.hook_event_name));

describe('what leaves the hook, from the events of the real Claude Code', () => {
  it('example 1: a sentence for each step, and the end of each, with its turn and call', async () => {
    const told = await sent(run('r01').slice(1));
    expect(told.filter((r) => r.event === 'start').map((r) => r.text)).toEqual([
      'Say hi slowly',
      'reads a.txt',
      'changes a.txt',
      'Part one',
      'Part two',
      'Fail on purpose',
    ]);
    const turn = '2d7c65e4-f3c7-461b-9301-ee088dc23a51';
    const call = 'toolu_01NLpF1ASzfwMmKxiuhkxeMm';
    expect(told.slice(0, 4)).toEqual([
      { event: 'prompt', turn },
      { event: 'start', turn, call, text: 'Say hi slowly' },
      { event: 'end', turn, call },
      { event: 'batch', turn },
    ]);
    // Also the command that failed has its end.
    expect(told.filter((r) => r.event === 'end')).toHaveLength(6);
    expect(told.slice(-2)).toEqual([
      {
        ...{ event: 'stop', turn, tasks: [] },
        answer:
          'All done. The steps ran in order. The last step, `false`, exited with code 1 as you asked.',
      },
      { event: 'close' },
    ]);
  });

  it('example 1: a helper, its own steps, and what goes on in the background', async () => {
    const helpers = (await sent(run('r02').filter(tells))).filter(
      (r) => r.event === 'start' || r.event === 'helper-end',
    );
    expect(helpers.slice(0, 4).map((r) => [r.event, r.text, r.helper])).toEqual([
      ['start', 'helper: Look at file A', undefined],
      ['start', 'helper: Look at file B', undefined],
      ['start', 'Helper A sleeps', 'a4c8edf6c1477900c'],
      ['start', 'Helper B sleeps', 'a80424b5085f054b2'],
    ]);
    expect(helpers).toContainEqual({ event: 'helper-end', helper: 'a80424b5085f054b2' });
    const told = await sent(run('r03').filter(tells));
    expect(told.flatMap((r) => (r.event === 'end' && r.task ? [r.task] : []))).toEqual([
      'aacfaee1794fac793',
      'b4b6re5aj',
    ]);
    expect(told.filter((r) => r.event === 'stop').map((r) => r.tasks)).toEqual([
      [
        { id: 'aacfaee1794fac793', text: 'helper: Background helper' },
        { id: 'b4b6re5aj', text: 'Long background job' },
      ],
      [{ id: 'b4b6re5aj', text: 'Long background job' }],
      [],
    ]);
    expect(told.flatMap((r) => (r.event === 'prompt' && r.task ? [r.task] : []))).toEqual([
      'aacfaee1794fac793',
      'b4b6re5aj',
    ]);
  });

  it('example 3: a question for a permission, and a cancelled turn', async () => {
    // PermissionRequest comes before a yes that is quick: the notification says that it waits.
    const asked = await sent(run('r05').slice(1));
    expect(asked.map((r) => r.event).sort()).toEqual(
      ['batch', 'close', 'end', 'permission', 'prompt', 'start', 'stop'].sort(),
    );
    expect((await sent(run('r06').slice(1))).map((r) => r.event)).toEqual([
      ...['prompt', 'start', 'interrupt', 'prompt', 'stop', 'close'],
    ]);
  });

  it('example 7: never a command, its output, a prompt, or a path outside the repo', async () => {
    const events = Object.keys(recorded).flatMap((name) => run(name as keyof typeof recorded));
    const told = JSON.stringify(await sent(events.filter(tells)));
    const secret = events.flatMap((e) => [
      ...[e.cwd, e.transcript_path, e.prompt, e.error, field(e.tool_input, 'command')],
      ...[field(e.tool_input, 'prompt'), field(e.tool_response, 'stdout')],
      field(field(e.tool_response, 'file'), 'content'),
    ]);
    // `false` is also in Claude's own answer, and "hi" in a description.
    const long = secret.filter((x): x is string => typeof x === 'string' && x.length > 8);
    expect(long.length).toBeGreaterThan(100);
    const answers = events.map((e) => String(e.last_assistant_message));
    for (const x of new Set(long))
      if (!answers.some((a) => a.includes(x)))
        expect(told).not.toContain(JSON.stringify(x).slice(1, -1));
    expect(told).not.toMatch(/tool_input|tool_response|\/home\/u|\/tmp\/claude/);
  });

  const starts = async (tools: [string, Event][]) =>
    (
      await sent(
        tools.map(([name, input], i) =>
          event('', 'PreToolUse', {
            tool_name: name,
            tool_input: input,
            tool_use_id: `t${String(i)}`,
          }),
        ),
      )
    ).map((r) => r.text);

  it('the sentence of each tool; a text that may hold what it works on is none', async () => {
    write(repo, { 'sub/x.ts': '' });
    const tools: [string, Event, string][] = [
      ['Bash', { command: 'cat /etc/passwd' }, 'runs a command'],
      ['Bash', { command: 'x', description: ' \n ' }, 'runs a command'],
      // Cut here, a secret in it might no longer be seen as one.
      ['Bash', { command: 'x', description: 'a'.repeat(2001) }, 'runs a command'],
      ['Read', { file_path: join(repo, 'sub/x.ts') }, 'reads sub/x.ts'],
      ['Read', { file_path: 'sub/x.ts' }, 'reads sub/x.ts'],
      ['Write', { file_path: join(repo, 'new.ts') }, 'writes new.ts'],
      ['NotebookEdit', { notebook_path: join(repo, 'n.ipynb') }, 'changes n.ipynb'],
      ['Read', { file_path: '/etc/passwd' }, 'reads a file outside the repo'],
      ['Edit', { file_path: join(repo, '../x') }, 'changes a file outside the repo'],
      ['Read', { file_path: `${repo}-other/x` }, 'reads a file outside the repo'],
      ['Read', {}, 'reads a file outside the repo'],
      ['Grep', { pattern: 'password=hunter2' }, 'uses Grep'],
      ['WebFetch', { url: 'https://x/?token=1' }, 'uses WebFetch'],
      ['Agent', { description: 'Look around', prompt: 'p' }, 'helper: Look around'],
      ['Agent', { prompt: 'p' }, 'starts a helper'],
      // Its description is what it writes there, not what it does.
      ['mcp__plugin_acme_jira__jira_create_issue', { description: 'x' }, 'uses jira: create issue'],
      ['mcp__web-search__find_all', {}, 'uses web-search: find all'],
    ];
    expect(await starts(tools.map(([name, input]) => [name, input]))).toEqual(
      tools.map(([, , said]) => said),
    );
  });

  it('a file is named from the repo’s top, and none is where there is no repo', async () => {
    const from = (cwd: string, file: string) =>
      event('', 'PreToolUse', {
        ...{ cwd, tool_name: 'Read', tool_input: { file_path: file }, tool_use_id: 't' },
      });
    const plain = dirs.temp('tw-plain-');
    const told = await sent([
      from(join(repo, 'src'), join(repo, 'src/a.ts')),
      from(join(repo, 'src'), '../src/a.ts'),
      from(plain, join(plain, 'notes.md')),
    ]);
    expect(told.map((r) => r.text)).toEqual([
      ...['reads src/a.ts', 'reads src/a.ts', 'reads a file outside the repo'],
    ]);
  });

  it('a question in the terminal says so', async () => {
    const [asks] = await sent([
      event('', 'PreToolUse', { tool_name: 'AskUserQuestion', tool_input: {}, tool_use_id: 'q' }),
    ]);
    expect(asks).toMatchObject({ event: 'start', asks: true, text: 'asks a question' });
  });

  it('a background command without a description is not named by its command', async () => {
    const command = 'curl -H "token: hunter2" https://x';
    const [told] = await sent([
      event('', 'Stop', {
        background_tasks: [
          { id: 'b1', type: 'shell', status: 'running', description: command, command },
          { id: 'b2', type: 'shell', status: 'running', description: 'curl -H "tok…', command },
          { id: 'b3', type: 'monitor', status: 'running', description: 'the log', command: 'x' },
          // The watch of an older version is no work.
          {
            id: 'b4',
            type: 'monitor',
            status: 'running',
            description: 'w',
            command: `"/s/tw" watch be-1`,
          },
          { id: 'b5', type: 'shell', status: 'completed', description: 'over', command: 'x' },
        ],
      }),
    ]);
    expect(told?.tasks).toEqual([{ id: 'b1' }, { id: 'b2' }, { id: 'b3', text: 'the log' }]);
  });

  it('a turn that an error ended is not told as finished', async () => {
    const failed = event('', 'StopFailure', { error: 'rate_limit', last_assistant_message: 'x' });
    expect(await sent([failed])).toEqual([{ event: 'interrupt', turn: 'p1' }]);
  });

  it('the watch of an older version, under a Monitor, is no step', async () => {
    const watch = {
      ...{ tool_name: 'Monitor', tool_use_id: 'w' },
      tool_input: { command: '"/s/tree-web/tw" watch be-1', description: 'page messages' },
    };
    const told = await sent(
      [
        event('', 'PreToolUse', watch),
        event('', 'PostToolUse', watch),
        event('', 'PostToolUseFailure', watch),
        event('', 'PreToolUse', bash('c')),
      ],
      (e) => e.tool_name === 'Bash',
    );
    expect(told).toMatchObject([{ event: 'start', call: 'c' }]);
  });

  it('example 4: the last answer as it is, or null when it is too large', async () => {
    const answer = ' **Done**\n\n```\n<b>"x"</b>\u0000 é 🙂 glpat-abc\n```\n';
    const stop = (last: string, more: Event = {}) =>
      event('', 'Stop', { last_assistant_message: last, background_tasks: [], ...more });
    const many = Array.from({ length: 150 }, (_, i) => ({
      ...{ id: `b${String(i)}`, type: 'shell', status: 'running', description: 'y'.repeat(1900) },
    }));
    const told = await sent([
      stop(answer),
      stop('a'.repeat(60_000)),
      stop('é'.repeat(40_000)),
      stop('short', { background_tasks: many }),
    ]);
    expect(told.map((r) => r.answer)).toEqual([answer, 'a'.repeat(60_000), null, null]);
    expect(told[3]?.tasks).toHaveLength(100);
    for (const r of told) expect(Buffer.byteLength(JSON.stringify(r))).toBeLessThan(64 * 1024);
  });

  it('an event of another conversation than the environment names is not reported', async () => {
    const app = recorder();
    const id = conversation();
    write(root, { [`.live/${id}`]: 'base' });
    const other = JSON.stringify(event(conversation(), 'PreToolUse', bash('c')));
    await hook(other, { ...app.env, CLAUDE_CODE_SESSION_ID: id });
    await Bun.sleep(700);
    await app.stop();
    expect(app.got).toEqual([]);
  });

  it('only what the app takes as an id is sent', async () => {
    const app = recorder();
    const id = conversation();
    write(root, { [`.live/${id}`]: 'base' });
    for (const bad of ['a b', '$(id)', '../x', 'x'.repeat(129), 7, null])
      await hook(event(id, 'PreToolUse', { ...bash('c'), tool_use_id: bad }), app.env);
    await hook({ ...event(id, 'PreToolUse', bash('c')), prompt_id: undefined }, app.env);
    await hook(
      event(id, 'PostToolUse', { ...bash('c'), tool_response: { backgroundTaskId: 'a b' } }),
      app.env,
    );
    await until(() => app.got.length > 0);
    await Bun.sleep(500);
    await app.stop();
    expect(app.got.map(({ at: _at, ...r }) => r)).toEqual([
      { event: 'end', conversation: id, turn: 'p1', call: 'c' },
    ]);
  });
});

// ---- Claude Code never notices it --------------------------------------------------------------------

describe('example 9: it never gets in Claude’s way', () => {
  it('a conversation without a session starts nothing and prints nothing, whatever its id says', async () => {
    const bin = standIns('bun', 'cat', 'dd', 'mv');
    const canary = join(dirs.temp('tw-canary-'), 'x');
    write(root, { '.live/other': 'base', 'planted/chat.jsonl': '' });
    const ids = [
      '',
      '.',
      '..',
      '../planted',
      '../../x',
      `$(touch ${canary})`,
      `\`touch ${canary}\``,
    ];
    for (const id of [conversation(), ...ids, `a; touch ${canary}`, '*', 'othe?', '-e', 'a\nb'])
      for (const e of [event(id, 'PreToolUse', bash('c')), event(id, 'SessionStart')])
        expect((await hook(e, envOf({ PATH: bin.PATH }))).said).toEqual(SILENT);
    for (const more of [{ TREE_WEB_ROOT: '/no/such' }, { TREE_WEB_ROOT: undefined, HOME: '/no' }])
      expect(
        (await hook(event('other', 'Stop'), envOf({ ...bin, ...more, ran: undefined }))).said,
      ).toEqual(SILENT);
    expect(bin.ran()).toBe(false);
    expect(existsSync(canary)).toBe(false);
  });

  it('ends at once while the app takes its time', async () => {
    // The report gives up after a second: that it did is how a hook that waited for it is told.
    let gaveUp = false;
    const slow = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: (req) => {
        req.signal.addEventListener('abort', () => (gaveUp = true));
        return new Promise(() => undefined);
      },
    });
    const id = await bound(session('slow'));
    // Its output has ended as well: Claude Code reads it to the end.
    const { said } = await hook(
      event(id, 'PreToolUse', bash('c')),
      envOf({ TREE_WEB_PORT: String(slow.port) }),
    );
    expect([said, gaveUp]).toEqual([SILENT, false]);
    await until(() => gaveUp);
    await slow.stop(true);
  });

  it('with the app off it says nothing, starts no app, and the next event starts nothing at all', async () => {
    const id = await bound(session('away'));
    const off = envOf({ TREE_WEB_PORT: freePort() });
    expect((await hook(event(id, 'PreToolUse', bash('c')), off)).said).toEqual(SILENT);
    await until(() => !existsSync(marker(id)));
    const bin = standIns('bun');
    expect(
      (await hook(event(id, 'PostToolUse', bash('c')), { ...off, PATH: bin.PATH })).said,
    ).toEqual(SILENT);
    expect(bin.ran()).toBe(false);
    await expect(fetch(`http://127.0.0.1:${String(off.TREE_WEB_PORT)}/health`)).rejects.toThrow();
  });

  it('a broken event, no bun, and a folder it can’t write in change nothing', async () => {
    const id = await bound(session('broken'));
    const whole = JSON.stringify(event(id, 'Stop', { last_assistant_message: 'x' }));
    const own = envOf({ CLAUDE_CODE_SESSION_ID: id });
    for (const e of ['', 'no JSON', '{', '7', whole.slice(0, -9), '\u0000\u0001'])
      expect((await hook(e, own)).said).toEqual(SILENT);
    expect((await hook(event(id, 'NoSuchEvent'))).said).toEqual(SILENT);
    expect((await hook(whole, { ...own, PATH: '/usr/bin:/bin' })).said).toEqual(SILENT);
    // A folder is where its files would be.
    write(root, { [`.live/${id}.away/x`]: '', [`.live/${id}.wait/x`]: '' });
    expect((await hook(whole, { ...own, TREE_WEB_PORT: freePort() })).said).toEqual(SILENT);
    expect(await waiter(event(id, 'Stop')).done).toEqual({ code: 0, out: '', err: '' });
    for (const kind of ['.away', '.wait']) rmSync(marker(id, kind), { recursive: true });
  });

  it('no code that the current folder names runs', async () => {
    const folder = dirs.temp('tw-folder-');
    const ran = join(folder, 'ran');
    write(folder, {
      'bunfig.toml': 'preload = ["./own.ts"]\n',
      'own.ts': `require('node:fs').writeFileSync(${JSON.stringify(ran)}, '');\n`,
    });
    // Bun does run it from there.
    Bun.spawnSync([process.execPath, '-e', '1'], { cwd: folder });
    expect(existsSync(ran)).toBe(true);
    rmSync(ran);
    const s = session('folder');
    const id = await bound(s);
    await hook(event(id, 'PreToolUse', bash('c')), envOf(), folder);
    await until(async () => (await lineOf(s)).live?.count);
    expect(existsSync(ran)).toBe(false);
  });

  it('takes an event of several MB', async () => {
    const id = await bound(session('large'));
    const big = { stdout: 'x'.repeat(5_000_000), backgroundTaskId: 'bg1' };
    await hook(event(id, 'PreToolUse', bash('c')));
    expect(
      (await hook(event(id, 'PostToolUse', { ...bash('c'), tool_response: big }))).said,
    ).toEqual(SILENT);
    await hook(
      event(id, 'Stop', {
        background_tasks: [
          { id: 'bg1', type: 'shell', status: 'running', description: 'Run the tests' },
        ],
      }),
    );
    await until(async () => (await lineOf('large')).live?.end);
    expect((await lineOf('large')).live).toMatchObject({ open: true, text: 'Run the tests' });
  });
});

// ---- the end of a turn ------------------------------------------------------------------------------

describe('an end is told also when the app is slow or just waking', () => {
  const stop = (id: string) =>
    event(id, 'Stop', { last_assistant_message: 'All done', background_tasks: [] });

  it('an app that stands still for 3 seconds has the end of the turn, and its answer once', async () => {
    const { env, app } = ownApp();
    await app.up();
    try {
      const ends: [(id: string) => Event, string][] = [
        [stop, 'finished'],
        [(id) => event(id, 'Interrupt'), 'cancelled'],
        [(id) => event(id, 'SessionEnd', { reason: 'other' }), 'the conversation ended'],
      ];
      for (const [i, [end, how]] of ends.entries()) {
        const s = session(`still-${String(i)}`);
        const id = await bound(s, env);
        await hook(event(id, 'UserPromptSubmit'), env);
        await until(async () => (await lineOf(s, env)).live?.open);
        const pid = app.pid() ?? 0;
        process.kill(pid, 'SIGSTOP');
        expect((await hook(end(id), env)).said).toEqual(SILENT);
        await Bun.sleep(3000);
        process.kill(pid, 'SIGCONT');
        await until(async () => (await lineOf(s, env)).live?.end);
        expect((await lineOf(s, env)).live).toMatchObject({ open: false, end: { how } });
        if (end !== stop) continue;
        await until(async () => (await lineOf(s, env)).answers.length);
        await Bun.sleep(1500);
        expect((await lineOf(s, env)).answers).toHaveLength(1);
        expect(sessionOf(id)).toBe(s);
      }
    } finally {
      await app.down();
    }
  });

  it('one that was taken, and told again as no answer came, ends one turn once', async () => {
    const app = recorder({ late: 1 });
    const s = session('twice');
    const id = await bound(s);
    await hook(stop(id), app.env);
    await until(() => app.got.length > 1);
    await app.stop();
    const [first = {}, again = {}] = app.got;
    expect(again).toEqual(first);
    // Both reach the app, the second when the next turn goes on.
    const tell = (body: object) =>
      askApp({ root, port: Number(page.env.TREE_WEB_PORT) }, '/api/live', body);
    const at = Number(first.at);
    await tell({ event: 'prompt', conversation: id, turn: 'p1', at: at - 10 });
    await tell(first);
    await tell({ event: 'prompt', conversation: id, turn: 'p2', at: at + 10 });
    await tell(again);
    await until(async () => (await lineOf(s)).answers.length);
    await Bun.sleep(300);
    const line = await lineOf(s);
    expect(line.answers).toHaveLength(1);
    expect(line.live).toMatchObject({ open: true, end: { how: 'finished', at } });
  });

  it('also when the computer slept meanwhile', async () => {
    const dir = dirs.temp('tw-bin-');
    write(dir, { bun: `#!/bin/sh\necho $$ >'${dir}/pid'\nexec '${process.execPath}' "$@"\n` });
    chmodSync(join(dir, 'bun'), 0o755);
    const app = recorder({ asleep: 1 });
    const id = await bound(session('slept'));
    await hook(stop(id), { ...app.env, PATH: `${dir}:${process.env.PATH ?? ''}` });
    await until(() => app.asked());
    const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'));
    process.kill(pid, 'SIGSTOP');
    await Bun.sleep(12_000);
    process.kill(pid, 'SIGCONT');
    await until(() => app.got.length);
    await app.stop();
  });

  it('the end of a conversation that was resumed since is told no more', async () => {
    const app = recorder({ asleep: 1 });
    const id = await bound(session('back'));
    await hook(event(id, 'SessionEnd', { reason: 'other' }), app.env);
    await until(() => app.asked());
    rmSync(marker(id, '.over'));
    write(root, { [`.live/${id}`]: 'back' });
    await Bun.sleep(4000);
    await app.stop();
    expect([app.got, sessionOf(id)]).toEqual([[], 'back']);
  });
});

// ---- which session --------------------------------------------------------------------------------

describe('example 8: a conversation is on the session its tw named last', () => {
  const works = (id: string, call = 'c', description = 'Run the tests', env = envOf()) =>
    hook(event(id, 'PreToolUse', bash(call, { description })), env);

  it('the page shows what it does, from the first tw on; another command changes nothing', async () => {
    const s = session('one');
    const id = conversation();
    await works(id);
    await twFrom(id, ['sessions']);
    expect(existsSync(marker(id))).toBe(false);
    await twFrom(id, ['send', s, 'hello']);
    await works(id);
    await until(async () => (await lineOf(s)).live?.count);
    expect((await lineOf(s)).live).toMatchObject({ open: true, text: 'Run the tests' });
    await hook(event(id, 'Stop', { last_assistant_message: 'All **done**', background_tasks: [] }));
    await until(async () => (await lineOf(s)).answers.length);
    expect((await lineOf(s)).answers[0]?.html).toContain('<strong>done</strong>');
  });

  it('a tw outside Claude Code, and one that failed, binds nothing', async () => {
    const before = readdirSync(join(root, '.live')).length;
    await twIn(envOf({ CLAUDE_CODE_SESSION_ID: undefined }), ['progress', 'one']).done;
    for (const id of ['', '../x', 'a b', 'x'.repeat(200)]) await twFrom(id, ['progress', 'one']);
    expect((await twFrom(conversation(), ['progress', 'no-such'])).code).not.toBe(0);
    expect(readdirSync(join(root, '.live'))).toHaveLength(before);
  });

  it('two conversations in one folder stay apart, and the one that names a session last has it', async () => {
    const [a, b] = [await bound(session('two-a')), await bound(session('two-b'))];
    await works(a, 'c1', 'Work of a');
    await works(b, 'c2', 'Work of b');
    await until(
      async () => (await lineOf('two-a')).live?.count && (await lineOf('two-b')).live?.count,
    );
    expect((await lineOf('two-a')).live?.text).toBe('Work of a');
    expect((await lineOf('two-b')).live?.text).toBe('Work of b');
    await twFrom(b, ['progress', 'two-a']);
    expect([sessionOf(a), sessionOf(b)]).toEqual([undefined, 'two-a']);
    await works(a, 'c3', 'More of a');
    await works(b, 'c4', 'More of b');
    await until(async () => (await lineOf('two-a')).live?.text === 'More of b');
    await Bun.sleep(300);
    expect(JSON.stringify((await lineOf('two-a')).live)).not.toContain('of a');
  });

  it('a command that ends late does not take the conversation back to its session', async () => {
    const [a, b] = [session('late-a'), session('late-b')];
    const id = conversation();
    await twFrom(id, ['step', 'add', a, 'nap=sleep 2']);
    const nap = twFrom(id, ['run', a, 'nap']);
    await until(() => sessionOf(id) === a);
    await Bun.sleep(500);
    await twFrom(id, ['progress', b]);
    expect(await nap).toMatchObject({ code: 0 });
    expect(sessionOf(id)).toBe(b);
  });

  it('goes on after the app was started again', async () => {
    const { env, app } = ownApp();
    await app.up();
    try {
      const id = await bound(session('again'), env);
      await app.down();
      await app.up();
      await works(id, 'c', 'After the restart', env);
      await until(async () => (await lineOf('again', env)).live?.text === 'After the restart');
      expect(sessionOf(id)).toBe('again');
    } finally {
      await app.down();
    }
  });

  it('/clear ends it, and a resumed conversation is on its session again', async () => {
    const s = session('resumed');
    const id = await bound(s);
    await works(id);
    await hook(event(id, 'SessionEnd', { reason: 'clear' }));
    await until(async () => (await lineOf(s)).live?.end);
    expect((await lineOf(s)).live).toMatchObject({
      ...{ open: false, end: { how: 'the conversation ended' } },
    });
    expect(existsSync(marker(id))).toBe(false);
    // The conversation after /clear has another id, and no session yet.
    await works(conversation());
    await hook(event(id, 'SessionStart', { source: 'resume' }));
    await until(() => sessionOf(id) === s);
    await hook({ ...event(id, 'PreToolUse', bash('c9')), prompt_id: 'p2' });
    await until(async () => (await lineOf(s)).live?.count);
  });

  it('a session closed on the page is let go', async () => {
    const s = session('shut');
    const id = await bound(s);
    close(s);
    // The app sees the file a moment later.
    await until(async () => {
      await works(id);
      await Bun.sleep(200);
      return !existsSync(marker(id));
    });
    expect(readdirSync(join(root, '.live')).filter((f) => f.startsWith(id))).toEqual([]);
  });

  it('two profiles at once: each conversation reports to the page of its own', async () => {
    const home = dirs.temp('tw-home-');
    const of = (profile: string) => {
      const at = join(home, '.cache/tree-web', profile);
      cpSync(join(root, 'base'), join(at, 'same'), { recursive: true });
      const env: Env = {
        ...process.env,
        HOME: home,
        TREE_WEB_ROOT: undefined,
        TREE_WEB_PROFILE: profile,
      };
      return { at, env: runApp(at, env, 15_000, 'two profiles') };
    };
    const [work, personal] = [of('work'), of('personal')];
    const ids = [conversation(), conversation()];
    const both = [
      [ids[0] ?? '', work, personal],
      [ids[1] ?? '', personal, work],
    ] as const;
    for (const [id, own, other] of both) {
      await twFrom(id, ['progress', 'same'], own.env);
      expect([existsSync(marker(id, '', own.at)), existsSync(marker(id, '', other.at))]).toEqual([
        true,
        false,
      ]);
      // Which conversation is on what is nobody else's.
      expect(statSync(join(own.at, '.live')).mode & 0o777).toBe(0o700);
      // Claude Code's hook is told no profile: the marker says it.
      const env = { ...own.env, TREE_WEB_PROFILE: undefined };
      const said = `Work of ${id}`;
      await works(id, 'c', said, env);
      await until(async () => (await lineOf('same', own.env, own.at)).live?.text === said);
    }
    // The same conversation goes to the other profile: it is on that one alone.
    await twFrom(ids[0] ?? '', ['progress', 'same'], personal.env);
    expect(both.map(([, own]) => existsSync(marker(ids[0] ?? '', '', own.at)))).toEqual([
      false,
      true,
    ]);
  });
});

// ---- the watch --------------------------------------------------------------------------------------

/** What `tw watch` prints for the messages of `s` that are open. */
const asWatched = async (s: string, lines: number, env = envOf()) => {
  const p = Bun.spawn([join(SKILL, 'tw'), 'watch', s], {
    env,
    stdout: 'pipe',
    stderr: 'ignore',
  });
  let out = '';
  for await (const part of p.stdout.pipeThrough(new TextDecoderStream())) {
    out += part;
    if (out.split('\n').length > lines) break;
  }
  p.kill();
  return out;
};

describe('the watch without Monitor', () => {
  it('a message wakes the conversation with the line of tw watch, its next: too, and is delivered', async () => {
    const same = await asWatched(session('line', text(1)), 1);
    const s = session('wake');
    const id = await bound(s);
    const w = waiter(event(id, 'Stop'));
    await until(() => watched(s));
    await Bun.sleep(500);
    expect(w.p.exitCode).toBeNull();
    say(s, text(1));
    const { code, out, err } = await w.done;
    expect({ code, out }).toEqual({ code: 2, out: '' });
    expect(err).toBe(same.replaceAll('line', 'wake'));
    expect(field(JSON.parse(err), 'next')).toMatch(/\/tw send wake "<your reply>" --re m-/);
    expect(delivered(s)).toEqual([msg(1)]);
  });

  it('there is one for a conversation, and none for one without a session or for a helper’s step', async () => {
    const s = session('single');
    const id = await bound(s);
    const quiet = { code: 0, out: '', err: '' };
    expect(await waiter(event(conversation(), 'Stop')).done).toEqual(quiet);
    const helper = { agent_id: 'a1', agent_type: 'general-purpose', ...bash('c') };
    expect(await waiter(event(id, 'PostToolUse', helper)).done).toEqual(quiet);
    const all = [1, 2, 3].map(() => waiter(event(id, 'UserPromptSubmit')));
    await until(() => all.filter((w) => w.p.exitCode === 0).length === 2);
    await until(() => watched(s));
    say(s, text(1));
    const said = await Promise.all(all.map((w) => w.done));
    expect(said.map((x) => x.code).sort()).toEqual([0, 0, 2]);
  });

  it('claude -p, which waits for its hooks before it ends, has none, and is told of tw watch', async () => {
    const s = session('print');
    for (const more of [
      { CLAUDE_CODE_SESSION_ATTENDED: '0' },
      { CLAUDE_CODE_SESSION_ATTENDED: undefined },
    ]) {
      const env = envOf(more);
      const id = await bound(s, env);
      expect(await waiter(event(id, 'Stop'), env).done).toEqual({ code: 0, out: '', err: '' });
      expect((await twFrom(id, ['brief', s], env)).out).toContain('Start one with Monitor');
    }
    const none = envOf({ CLAUDE_PID: undefined });
    expect(await waiter(event(await bound(s), 'Stop'), none).done).toMatchObject({ code: 0 });
  });

  it('the next one goes on where it ended: nothing twice, and nothing lost that has no id', async () => {
    const s = session('places');
    const id = await bound(s);
    const first = waiter(event(id, 'Stop'));
    await until(() => watched(s));
    await Bun.sleep(500);
    say(s, text(1));
    expect((await first.done).err).toContain('message 1');
    say(s, { ts: TS, from: 'chain', kind: 'paired', device: { id: 'd-1', name: 'Phone' } });
    const { code, err } = await waiter(event(id, 'Stop')).done;
    expect(code).toBe(2);
    expect(err).toContain('"paired"');
    expect(err).not.toContain('message 1');
  });

  it('waits while the app is away, binds again, and hands on what came meanwhile', async () => {
    const s = session('restart');
    const { env, app } = ownApp();
    await app.up();
    try {
      const id = await bound(s, env);
      const w = waiter(event(id, 'Stop'), env);
      await until(() => watched(s));
      await app.down();
      await hook(event(id, 'PreToolUse', bash('c')), env);
      await until(() => !existsSync(marker(id)));
      say(s, text(1));
      await Bun.sleep(1500);
      expect([w.p.exitCode, await app.answers()]).toEqual([null, false]);
      await app.up();
      expect(await w.done).toMatchObject({ code: 2 });
      expect(sessionOf(id)).toBe(s);
    } finally {
      await app.down();
    }
  });

  it('tells an app that was started again of the conversation, before anything happens in it', async () => {
    const s = session('told');
    const { env, app } = ownApp();
    await app.up();
    try {
      const w = waiter(event(await bound(s, env), 'Stop'), env);
      await until(() => watched(s));
      await app.down();
      await app.up();
      await until(async () => (await lineOf(s, env)).live !== null);
      w.p.kill();
    } finally {
      await app.down();
    }
  });

  it('ends silently with the conversation, and when another one takes the session', async () => {
    for (const end of ['cleared', 'taken']) {
      const s = session(`ends-${end}`);
      const id = await bound(s);
      const w = waiter(event(id, 'Stop'));
      await until(() => watched(s));
      if (end === 'taken') await bound(s);
      else await hook(event(id, 'SessionEnd', { reason: 'clear' }));
      expect(await w.done).toEqual({ code: 0, out: '', err: '' });
      expect(existsSync(marker(id, '.wait'))).toBe(false);
    }
  });

  it('wakes Claude also when it can’t write where it reads on', async () => {
    const s = session('full');
    const id = await bound(s);
    const w = waiter(event(id, 'Stop'));
    await until(() => watched(s));
    await Bun.sleep(500);
    chmodSync(marker(id, '.wait'), 0o400);
    say(s, text(1));
    const { code, err } = await w.done;
    expect([code, field(JSON.parse(err), 'id')]).toEqual([2, msg(1)]);
  });

  it('ends with a conversation that ends while the app is off', async () => {
    const id = await bound(session('ends-off'));
    const off = envOf({ TREE_WEB_PORT: freePort() });
    const w = waiter(event(id, 'Stop'), off);
    await until(() => existsSync(marker(id, '.wait')));
    await hook(event(id, 'PreToolUse', bash('c')), off);
    await until(() => existsSync(marker(id, '.away')));
    const bin = standIns('bun');
    await hook(event(id, 'SessionEnd', { reason: 'clear' }), { ...off, PATH: bin.PATH });
    expect(await w.done).toEqual({ code: 0, out: '', err: '' });
    expect([bin.ran(), existsSync(marker(id, '.over'))]).toEqual([false, true]);
  });

  it('a resumed conversation has one from its start: what waits wakes it before any prompt', async () => {
    for (const was of ['.over', '', '.away']) {
      const s = session(`start-${was.slice(1) || 'crashed'}`);
      const id = await bound(s);
      if (was) {
        rmSync(marker(id));
        write(root, { [`.live/${id}${was}`]: s });
      }
      say(s, text(1));
      const start = event(id, 'SessionStart', { source: 'resume' });
      // Claude Code runs both at once.
      const [said] = await Promise.all([waiter(start).done, hook(start)]);
      expect([said.code, said.err.includes('message 1')]).toEqual([2, true]);
      expect(sessionOf(id)).toBe(s);
      expect(delivered(s)).toEqual([msg(1)]);
    }
    // One after /clear, or a new one, has no session.
    expect(await waiter(event(conversation(), 'SessionStart')).done).toMatchObject({ code: 0 });
  });

  it('goes to the session the conversation names next', async () => {
    const [a, b] = [session('from'), session('to')];
    const id = await bound(a);
    const w = waiter(event(id, 'Stop'));
    await until(() => watched(a));
    await twFrom(id, ['progress', b]);
    await until(() => watched(b), 5000);
    say(b, text(1));
    expect(JSON.parse((await w.done).err)).toMatchObject({ s: b, id: msg(1) });
  });

  it('hands on that the session was closed, and lets it go', async () => {
    const s = session('closing');
    const id = await bound(s);
    const w = waiter(event(id, 'Stop'));
    await until(() => watched(s));
    await Bun.sleep(300);
    close(s);
    const { code, err } = await w.done;
    expect(code).toBe(2);
    expect(err).toContain('"kind":"close"');
    expect(existsSync(marker(id))).toBe(false);
  });

  it('ends when Claude Code is gone, and takes no message then', async () => {
    const s = session('orphan');
    const id = await bound(s);
    const claude = Bun.spawn(['sleep', '60']);
    const w = waiter(event(id, 'Stop'), envOf({ CLAUDE_PID: String(claude.pid) }));
    await until(() => watched(s));
    claude.kill();
    await claude.exited;
    expect(await w.done).toEqual({ code: 0, out: '', err: '' });
    say(s, text(1));
    await Bun.sleep(700);
    expect(delivered(s)).toEqual([]);
  });
});

/** The `tw` that named the session of `id` was 10 minutes ago. */
const old = (id: string) => {
  const was = new Date(Date.now() - 600_000);
  utimesSync(marker(id), was, was);
};
const QUIET_END = { code: 0, out: '', err: '' };
const ASKS = ['Go?', '--option', 'a=Yes', '--option', 'b=No'];

describe('a message that can’t be recorded as delivered', () => {
  it('wakes Claude once, and the next one still comes', async () => {
    const s = session('unwritable');
    const id = await bound(s);
    const w = waiter(event(id, 'Stop'));
    await until(() => watched(s));
    await Bun.sleep(500);
    say(s, text(1));
    chmodSync(chatOf(s), 0o400);
    expect((await w.done).code).toBe(2);
    const next = waiter(event(id, 'Stop'));
    await Bun.sleep(1500);
    expect(next.p.exitCode).toBeNull();
    chmodSync(chatOf(s), 0o600);
    say(s, text(2));
    const { code, err } = await next.done;
    expect([code, err.includes('message 1'), err.includes('message 2')]).toEqual([2, false, true]);
    expect(delivered(s)).toEqual([msg(2)]);
  });
});

describe('a session is the conversation’s that watches it, while its Claude lives', () => {
  /** Two of Claude Code, and conversation `a` in the first, whose watch `w` follows `s`. */
  const watching = async (s: string) => {
    const [one, two] = [claude(), claude()];
    const a = await bound(s, one.env);
    const w = waiter(event(a, 'Stop'), one.env);
    await until(() => watched(s));
    return { one, two, a, w };
  };
  const says = async (b: string, s: string, env: Env) => (await twFrom(b, ['brief', s], env)).out;

  it('another one that reads it takes no message, and is told who has it', async () => {
    const s = session('kept');
    const { one, two, a, w } = await watching(s);
    const [own, b] = [session('kept-own'), conversation()];
    await twFrom(b, ['progress', own], two.env);
    const brief = await says(b, s, two.env);
    expect(brief).toMatch(new RegExp(`^watch: conversation ${a} .*${String(one.pid)}`, 'm'));
    expect(brief).not.toContain('Monitor');
    const asked = await twFrom(b, ['question', s, ...ASKS], two.env);
    expect(asked.err).toContain(`next: the answer goes to conversation ${a}`);
    expect((await twFrom(b, ['sessions'], two.env)).out).not.toContain(`tw watch ${s}`);
    // It stays on its own.
    expect([sessionOf(a), sessionOf(b)]).toEqual([s, own]);
    await Bun.sleep(700);
    expect(w.p.exitCode).toBeNull();
    say(s, text(1));
    expect(await w.done).toMatchObject({ code: 2 });
    expect(delivered(s)).toEqual([msg(1)]);
    // Also between two watches.
    old(a);
    await says(b, s, two.env);
    expect([sessionOf(a), sessionOf(b)]).toEqual([s, own]);
  });

  for (const end of [
    'ended',
    'was cleared',
    'is gone',
    'is gone, its process id another program’s',
  ])
    it(`another one takes over when it ${end}: nothing is lost, nothing comes twice`, async () => {
      const s = session(`over-${String(++conversations)}`);
      const { one, two, a, w } = await watching(s);
      await Bun.sleep(500);
      say(s, text(1));
      expect(await w.done).toMatchObject({ code: 2 });
      const last = waiter(event(a, 'Stop'), one.env);
      await until(() => readFileSync(marker(a, '.wait'), 'utf8').includes('"at"'));
      // The conversation after /clear is in the same process.
      let env = two.env;
      if (end === 'ended') await hook(event(a, 'SessionEnd', { reason: 'other' }), one.env);
      else if (end === 'was cleared') env = one.env;
      else if (end === 'is gone') await one.quit();
      else {
        await one.quit();
        const [, started = ''] = readFileSync(marker(a, '.by'), 'utf8').split(' ');
        const before = String(Number(started) - 3_600_000);
        write(root, { [`.live/${a}.by`]: `${String(claude().pid)} ${before}` });
      }
      if (end === 'ended') await until(() => !existsSync(marker(a)));
      const b = conversation();
      expect(await says(b, s, env)).not.toMatch(/^watch: /m);
      expect([sessionOf(a), sessionOf(b)]).toEqual([undefined, s]);
      expect(await last.done).toEqual(QUIET_END);
      say(s, text(2));
      expect(await waiter(event(a, 'Stop'), one.env).done).toEqual(QUIET_END);
      const { code, err } = await waiter(event(b, 'Stop'), env).done;
      expect([code, err.includes('message 1'), err.includes('message 2')]).toEqual([
        ...[2, false, true],
      ]);
      expect(delivered(s)).toEqual([msg(1), msg(2)]);
      // Resumed, the first one leaves it where it is.
      if (end !== 'ended') return;
      write(root, { [`.live/${a}.over`]: s });
      const start = event(a, 'SessionStart', { source: 'resume' });
      const [watch] = await Promise.all([waiter(start, one.env).done, hook(start, one.env)]);
      expect(watch).toEqual(QUIET_END);
      await until(() => !existsSync(marker(a, '.over')));
      expect([sessionOf(a), sessionOf(b)]).toEqual([undefined, s]);
    });

  it('a message right after the end waits for the next conversation', async () => {
    for (const n of [1, 2, 3, 4, 5, 6]) {
      const s = session(`late-${String(n)}`);
      const a = await bound(s);
      const w = waiter(event(a, 'Stop'));
      await until(() => watched(s));
      await Bun.sleep(500);
      rmSync(marker(a));
      say(s, text(1));
      expect(await w.done).toEqual(QUIET_END);
      expect(delivered(s)).toEqual([]);
    }
  });

  it('a conversation that nobody attends holds nothing', async () => {
    const s = session('unattended');
    await bound(s, claude({ CLAUDE_CODE_SESSION_ATTENDED: '0' }).env);
    await bound(s, claude().env);
  });
});

describe('what an app or a folder can’t do is not promised', () => {
  it('with an app from before the live line all goes as before it: tw watch is named, and works', async () => {
    const s = session('older');
    const env = envOf({ TREE_WEB_PORT: freePort() });
    const app = appOf(
      { ...env, TREE_WEB_PORT: String(env.TREE_WEB_PORT) },
      olderApp(dirs.temp('tw-older-')),
    );
    await app.up();
    try {
      const id = conversation();
      // A marker that a newer app left changes nothing.
      for (const left of [false, true]) {
        if (left) write(root, { [`.live/${id}`]: s });
        if (left) {
          expect((await hook(event(id, 'PreToolUse', bash('c')), env)).said).toEqual(SILENT);
          await until(() => !existsSync(marker(id)));
        }
        for (const _ of [1, 2])
          expect((await twFrom(id, ['brief', s], env)).out).toContain(
            `Start one with Monitor: tw watch ${s}`,
          );
        expect((await twFrom(id, ['sessions'], env)).out).toContain(`no watch: tw watch ${s}`);
        expect((await twFrom(id, ['question', s, ...ASKS], env)).err).toEndWith(
          `next: the answer comes through tw watch ${s}\n`,
        );
        const start = JSON.stringify(event(id, 'SessionStart'));
        const { out } = await twIn({ ...env, CLAUDE_CODE_SESSION_ID: id }, ['hook'], start).done;
        expect(out).toMatch(/The answers come through \S.* watch /);
        expect(await waiter(event(id, 'Stop'), env).done).toEqual(QUIET_END);
        expect(readdirSync(join(root, '.live')).filter((f) => f.startsWith(id))).toEqual([]);
      }
      say(s, text(1));
      expect(await asWatched(s, 1, env)).toContain('message 1');
    } finally {
      await app.down();
    }
  });

  it('a conversation that can’t be put on its session is told of tw watch', async () => {
    const s = session('readonly');
    const id = conversation();
    chmodSync(join(root, '.live'), 0o500);
    try {
      expect((await twFrom(id, ['brief', s])).out).toContain('Start one with Monitor');
      expect((await twFrom(id, ['question', s, ...ASKS])).err).toContain('through tw watch');
    } finally {
      chmodSync(join(root, '.live'), 0o700);
    }
  });
});

describe('no Monitor is asked for where the hook watches', () => {
  it('not after a message either, when the next watch is still to start', async () => {
    const s = session('after');
    const id = await bound(s);
    old(id);
    const w = waiter(event(id, 'Stop'));
    await until(() => watched(s));
    await Bun.sleep(500);
    say(s, text(1));
    expect(await w.done).toMatchObject({ code: 2 });
    expect((await twFrom(id, ['question', s, ...ASKS])).err).toEndWith(
      'next: the answer comes to you by itself\n',
    );
    for (const args of [['brief', s], ['sessions']])
      expect((await twFrom(id, args)).out).not.toMatch(new RegExp(`Monitor|watch ${s}`));
  });

  it('a watch is there only when its process is one of this Claude Code', async () => {
    // After a crash its process id may be another program's. The second is as an older plugin wrote it.
    for (const claudeWas of [' 99999', '']) {
      const s = session(`reused${String(claudeWas.length)}`);
      const id = await bound(s);
      old(id);
      write(root, { [`.live/${id}.wait`]: `${String(claude().pid)}${claudeWas}\n{}` });
      expect((await twFrom(id, ['brief', s])).out).toContain('Start one with Monitor');
      say(s, text(1));
      expect(await waiter(event(id, 'Stop')).done).toMatchObject({ code: 2 });
    }
  });

  it('tw new-session says to start one only where no hook watches', async () => {
    const made = async (s: string, env: Env) => {
      const args = ['new-session', s, '--issue', 'app#7', '--repo', `app=${repo}@HEAD`];
      const said = await twFrom(conversation(), args, env);
      expect(said.code).toBe(0);
      return said.err;
    };
    expect(await made('made-a', envOf())).not.toMatch(/Monitor|watch/);
    expect(await made('made-b', envOf({ CLAUDE_CODE_SESSION_ATTENDED: '0' }))).toContain(
      'next: start the watch with Monitor: tw watch made-b\n',
    );
  });

  it('tw brief, sessions and question, in a conversation with the hooks and in one without', async () => {
    const s = session('words');
    const id = conversation();
    for (const args of [['brief', s], ['sessions']]) {
      const said = await twFrom(id, args);
      expect(said.code).toBe(0);
      expect(said.out).not.toMatch(/Monitor|tw watch/);
    }
    const asks = ['question', s, 'Go?', '--option', 'a=Yes', '--option', 'b=No'];
    expect((await twFrom(id, asks)).err).toEndWith('next: the answer comes to you by itself\n');
    // Its hooks never started a watch: it has none.
    old(id);
    expect((await twFrom(id, ['brief', s])).out).toContain(
      'Start one with Monitor: tw watch words',
    );
    expect((await twFrom(id, ['sessions'])).out).toContain('no watch: tw watch words');
    expect((await twFrom(id, asks)).err).toEndWith(
      'next: the answer comes through tw watch words\n',
    );
    // Another agent.
    expect((await twIn(envOf(), ['brief', s]).done).out).toContain('Start one with Monitor');
  });

  it('what the plugin says at the start, and for a question dialog', async () => {
    for (const s of readdirSync(root).filter((n) => /^[a-z]/.test(n) && n !== 'base'))
      if (existsSync(join(root, s, 'session.json'))) rmSync(join(root, s), { recursive: true });
    const dialog = {
      tool_name: 'AskUserQuestion',
      tool_input: {
        questions: [{ question: 'Go?', options: [{ label: 'Yes' }, { label: 'No' }] }],
      },
    };
    const said = async (e: Event) => (await twIn(envOf(), ['hook'], JSON.stringify(e)).done).out;
    const id = conversation();
    const first = await said(event(id, 'SessionStart'));
    expect(first).toContain('The answers come to you by themselves; where the work stands');
    const refused = await said(event(id, 'PreToolUse', dialog));
    expect(refused).toContain('The answer comes to you by itself.');
    expect(first + refused).not.toMatch(/Monitor| watch /);
    JSON.parse(refused);
    write(root, { [`.live/${id}`]: 'base' });
    old(id);
    expect(await said(event(id, 'PreToolUse', dialog))).toContain('arm it with Monitor');
    const other = await bound('base', claude().env);
    for (const e of [event(id, 'SessionStart'), event(id, 'PreToolUse', dialog)]) {
      const held = await said(e);
      expect(held).toMatch(new RegExp(`The answers? go(es)? to conversation ${other}, which has`));
      expect(held).not.toMatch(/Monitor| watch |to you by/);
    }
  });
});

// ---- where the hooks are ------------------------------------------------------------------------------

describe('the hooks of the plugin and of the skill alone', () => {
  interface Hook {
    command: string;
    timeout: number;
    asyncRewake?: boolean;
  }
  type Hooks = Record<string, { matcher?: string; hooks: Hook[] }[]>;
  const plugin = (
    JSON.parse(readFileSync(join(PLUGIN, 'hooks/hooks.json'), 'utf8')) as { hooks: Hooks }
  ).hooks;
  const [, front = ''] = readFileSync(join(SKILL, 'SKILL.md'), 'utf8').split(/^---$/m);
  const skill = (Bun.YAML.parse(front) as { hooks: Hooks }).hooks;
  const flat = (hooks: Hooks) =>
    Object.entries(hooks).flatMap(([name, groups]) =>
      groups.flatMap((g) =>
        g.hooks
          .filter((h) => h.command.includes('live.sh'))
          .map((h) => ({
            name,
            matcher: g.matcher,
            arg: / (resumed|ended|wait|wait resumed)$/.exec(h.command)?.[1],
            ...h,
            command: '',
          })),
      ),
    );

  it('are the same; a skill’s come only once it is there, so it has no SessionStart', () => {
    const named = (hooks: Hooks) =>
      Object.fromEntries(flat(hooks).map((h) => [`${h.name} ${h.arg ?? ''}`, h]));
    const {
      'SessionStart resumed': first,
      'SessionStart wait resumed': watch,
      ...rest
    } = named(plugin);
    expect([first, watch]).not.toContain(undefined);
    expect(named(skill)).toEqual(rest);
    expect(Object.keys(rest)).toContain('SessionEnd ended');
    for (const h of flat(plugin))
      expect([h.asyncRewake, h.timeout]).toEqual(
        h.arg?.startsWith('wait') ? [true, 86_400] : [undefined, 5],
      );
  });

  it('each runs the script from where Claude Code says it is; in the plugin the skill’s do nothing', async () => {
    const commands = (hooks: Hooks) => [
      ...new Set(
        Object.values(hooks)
          .flat()
          .flatMap((g) => g.hooks.map((h) => h.command))
          .filter((c) => c.includes('live.sh')),
      ),
    ];
    const s = session('wired');
    let n = 0;
    /** Runs `command`, and waits until the line has its call; `nothing`: the line must not get it. */
    const ran = async (command: string, at: string, nothing = false) => {
      const id = await bound(s);
      const e = event(
        id,
        'PreToolUse',
        bash(`w${String(++n)}`, { description: `Call ${String(n)}` }),
      );
      const p = Bun.spawn(['sh', '-c', command], {
        ...{
          env: inEnv(e, envOf({ CLAUDE_PLUGIN_ROOT: at })),
          stdin: Buffer.from(JSON.stringify(e)),
        },
        ...{ stdout: 'pipe', stderr: 'pipe' },
      });
      expect(await p.exited).toBe(0);
      expect((await new Response(p.stdout).text()) + (await new Response(p.stderr).text())).toBe(
        '',
      );
      const told = async () => (await lineOf(s)).live?.text === `Call ${String(n)}`;
      if (!nothing) return until(told);
      await Bun.sleep(700);
      expect(await told()).toBe(false);
    };
    // A folder with a space in its name, as the skill alone is installed.
    const alone = join(dirs.temp('tw-alone-'), 'my skill');
    cpSync(SKILL, alone, { recursive: true });
    const report = (hooks: Hooks) => commands(hooks).filter((c) => !/ (?:wait|resumed)$/.test(c));
    for (const c of report(plugin)) await ran(c, PLUGIN);
    for (const c of report(skill)) {
      await ran(c, alone);
      await ran(c, PLUGIN, true);
    }
  });
});
