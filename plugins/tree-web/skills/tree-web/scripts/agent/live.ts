/**
 * What `scripts/live.sh` runs for Claude Code's hooks: the report of an event to the app, for the line
 * under every window, and the watch that waits for the page's next message and wakes Claude with it.
 *
 * Which session a conversation is on is in `<root>/.live/<its id>`, written by the `tw` that named the
 * session last (`bind`). With `.away` at its name the app did not answer, and with `.over` the
 * conversation ended: the script finds no file then, and starts nothing. `.wait` is the watch's own: its
 * process id, its Claude Code's, and where it reads on. `.by` is the Claude Code of a conversation that
 * somebody attends: while that lives, no other conversation gets the session.
 *
 * A command, its output, a prompt and a path outside the repo never leave this process. Nothing here
 * says why it failed: Claude Code would show it.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { AppError, MisfitError, askApp, speaks, type App } from './appclient';
import { LAST_MS, shown, writeLine } from './follow';
import { RETRY_MS, isAway, persist } from './runner';
import { CODE, WAIT_S, isFollowed, type Followed } from '../shared/contract';
import { field, isString } from '../shared/narrow';
import { PROFILE_PORTS, profileOf } from '../shared/verbs';
import { KIB, MS_PER_MINUTE, MS_PER_SECOND } from '../shared/wire';

// ---- which session --------------------------------------------------------------------------------

const AWAY = '.away';
const OVER = '.over';
const WAIT = '.wait';
const BY = '.by';
/** An app that speaks none of these has no live line: then `tw watch` is the watch, as before it. */
const NEEDS = ['1.2'];
/** As live.sh takes it: no other name is ever looked for, or written. */
const CONVERSATION = /^[A-Za-z0-9-]{1,128}$/;
/** How long a report may take: nobody waits for it, and the app is on this computer. */
const ANSWER_MS = 1000;
/**
 * How often an end is told to an app that is slow or just waking, a second apart: no later report says it.
 * Counted, not timed: the computer may sleep meanwhile. The app takes one that comes twice once.
 */
const END_TRIES = 6;
const OWNER_ONLY = 0o700;

const markerOf = (root: string, id: string, kind = '') => join(root, '.live', id + kind);
const read = (file: string) => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
};
const remove = (file: string) => {
  rmSync(file, { force: true });
};
const move = (from: string, to: string) => {
  try {
    renameSync(from, to);
  } catch {
    // another hook did it, or it can't be written
  }
};

/** The conversation this process is in, when Claude Code says it. */
export const conversationOf = (id: unknown = process.env.CLAUDE_CODE_SESSION_ID) =>
  isString(id) && CONVERSATION.test(id) ? id : undefined;

/** Whether conversation `id` is on session `s`, as far as is known here. */
export const isOn = (root: string, s: string, id: string) => read(markerOf(root, id)) === s;

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** When process `pid` started (ms); 0 when `ps` doesn't say. */
function startOf(pid: number): number {
  const env = { ...process.env, LC_ALL: 'C', TZ: 'UTC' };
  const { stdout } = Bun.spawnSync(['ps', '-o', 'lstart=', '-p', String(pid)], { env });
  return Date.parse(`${stdout.toString().trim()} UTC`) || 0;
}
/** How far two readings of one start may be apart: Linux works it out from a clock that is corrected. */
const SAME_START_S = 10;
const SAME_START_MS = SAME_START_S * MS_PER_SECOND;

/** What is in `.live`: each file, its conversation, and its kind (`''`: the session it is on). */
const filesIn = (root: string) => {
  const dir = join(root, '.live');
  const names = existsSync(dir) ? readdirSync(dir) : [];
  return names.map((name) => {
    const [of = ''] = name.split('.');
    return { of, kind: name.slice(of.length), file: join(dir, name) };
  });
};

/** A conversation that has a session, and the process id of its Claude Code. */
export interface Holder {
  id: string;
  pid: number;
}
/**
 * The conversation besides `id` that has session `s` and whose Claude Code lives. One in the Claude Code
 * of this process was cleared: that has one conversation at a time.
 */
export function holderOf(root: string, s: string, id: string): Holder | undefined {
  for (const { of, kind, file } of filesIn(root)) {
    if (of === id || (kind !== '' && kind !== AWAY) || read(file) !== s) continue;
    const [pid = 0, started = 0] = (read(markerOf(root, of, BY)) ?? '').split(' ').map(Number);
    if (!(pid > 0) || String(pid) === process.env.CLAUDE_PID || !isAlive(pid)) continue;
    const now = started && startOf(pid);
    if (!now || Math.abs(now - started) < SAME_START_MS) return { id: of, pid };
  }
  return undefined;
}

const isAttended = () => process.env.CLAUDE_CODE_SESSION_ATTENDED === '1';

/**
 * Puts conversation `id` on session `s`, which is on no other then, nor another on it. False, and nothing
 * is changed, when a living one has it.
 */
export async function bind(app: App, id: string, s: string): Promise<boolean> {
  if (holderOf(app.root, s, id)) return false;
  const asked = { event: 'session', conversation: id, session: s, at: Date.now() };
  await askApp({ ...app, answerMs: ANSWER_MS, needs: NEEDS }, '/api/live', asked);
  mkdirSync(join(app.root, '.live'), { recursive: true, mode: OWNER_ONLY });
  const claude = isAttended() ? Number(process.env.CLAUDE_PID) : 0;
  const by = markerOf(app.root, id, BY);
  if (claude > 0) writeFileSync(by, `${String(claude)} ${String(startOf(claude))}`);
  else remove(by);
  writeFileSync(markerOf(app.root, id), s);
  const files = filesIn(app.root).map((x) => ({ ...x, own: [WAIT, BY].includes(x.kind) }));
  for (const { of, kind, file, own } of files)
    if (!own && (of === id ? kind !== '' : read(file) === s)) remove(file);
  for (const { of, file, own } of files)
    if (own && !files.some((x) => x.of === of && !x.own && existsSync(x.file))) remove(file);
  if (process.env.TREE_WEB_ROOT) return true;
  for (const TREE_WEB_PROFILE of Object.keys(PROFILE_PORTS)) {
    const { root } = profileOf({ ...process.env, TREE_WEB_PROFILE });
    if (root !== app.root) unbind(root, id);
  }
  return true;
}

function unbind(root: string, id: string): void {
  for (const kind of ['', AWAY, OVER, BY]) remove(markerOf(root, id, kind));
}

/** `err` of a `bind`: a session that is closed or gone, or an app without the line, lets the conversation go. */
function unbound(root: string, id: string, err: unknown): boolean {
  const gone = err instanceof MisfitError || (err instanceof AppError && err.code === CODE.NONE);
  if (gone) unbind(root, id);
  return gone;
}

// ---- the report ------------------------------------------------------------------------------------

/** What the app takes (tw.ts `liveReport`): a body, a sentence, an id and the tasks. */
const MAX_BODY_KIB = 64;
const MAX_BODY = MAX_BODY_KIB * KIB;
const MAX_TEXT = 2000;
const MAX_TASKS = 100;
const ID = /^[\w.:-]{1,128}$/;
const idIn = (value: unknown) => (isString(value) && ID.test(value) ? value : undefined);

/** A sentence of Claude's own; a longer one would be cut, and a secret in it no longer seen as one. */
const said = (value: unknown) =>
  isString(value) && /\S/.test(value) && value.length <= MAX_TEXT ? value : undefined;

/** The repo that holds `dir`. */
function repoOf(dir: string): string | undefined {
  if (existsSync(join(dir, '.git'))) return dir;
  const up = dirname(dir);
  return up === dir ? undefined : repoOf(up);
}

/** `file` from the top of the repo that holds `cwd`, or that it is not in there. */
function fileIn(cwd: unknown, file: unknown): string {
  const outside = 'a file outside the repo';
  if (!isString(cwd) || !isString(file)) return outside;
  const repo = repoOf(resolve(cwd));
  const path = repo && relative(repo, resolve(cwd, file));
  return path && !isAbsolute(path) && !/^\.\.(?:\/|$)/.test(path)
    ? (said(path) ?? outside)
    : outside;
}

const DOES = new Map([
  ['Read', 'reads'],
  ['Edit', 'changes'],
  ['NotebookEdit', 'changes'],
  ['Write', 'writes'],
]);
/** These say in `description` what the call does; in another tool's it is a text it works on. */
const DESCRIBED = ['Bash', 'Monitor'];
const helperText = (description: unknown) => {
  const text = said(description);
  return text === undefined ? 'starts a helper' : `helper: ${text}`;
};

/** One sentence on a call, for the page. */
function sentence(e: unknown): string {
  const name = String(field(e, 'tool_name'));
  const input = field(e, 'tool_input');
  const does = DOES.get(name);
  if (does !== undefined)
    return `${does} ${fileIn(field(e, 'cwd'), field(input, 'file_path') ?? field(input, 'notebook_path'))}`;
  if (DESCRIBED.includes(name)) return said(field(input, 'description')) ?? 'runs a command';
  if (name === 'Agent' || name === 'Task') return helperText(field(input, 'description'));
  if (name === 'AskUserQuestion') return 'asks a question';
  const [, server, tool] = /^mcp__(?:plugin_[^_]+_)?(.+?)__(.+)$/.exec(name) ?? [];
  if (server === undefined || tool === undefined) return said(`uses ${name}`) ?? 'uses a tool';
  const verb = tool.startsWith(`${server}_`) ? tool.slice(server.length + 1) : tool;
  return said(`uses ${server}: ${verb.replaceAll('_', ' ')}`) ?? 'uses a tool';
}

/** `tw watch` under a Monitor only waits: it is no work. */
const isWatch = (command: unknown) => isString(command) && /\btw['"]? watch /.test(command);

/** What still runs after a turn. */
function tasksIn(e: unknown) {
  const all = field(e, 'background_tasks');
  return (Array.isArray(all) ? all : [])
    .flatMap((task: unknown) => {
      const [type, description, command] = ['type', 'description', 'command'].map((k) =>
        field(task, k),
      );
      const id = idIn(field(task, 'id'));
      if (id === undefined || field(task, 'status') !== 'running' || isWatch(command)) return [];
      if (type === 'subagent') return [{ id, text: helperText(description) }];
      const text = said(description);
      // Without a description of its own Claude Code may put the command there, whole or cut.
      const own = text?.replace(/(?:…|\.{3})$/, '');
      const isCommand = own !== undefined && isString(command) && command.includes(own);
      return [text === undefined || isCommand ? { id } : { id, text }];
    })
    .slice(0, MAX_TASKS);
}

/** The id a call goes on under in the background. */
function taskIn(response: unknown): string | undefined {
  const helper = field(response, 'isAsync') === true ? field(response, 'agentId') : undefined;
  return idIn(field(response, 'backgroundTaskId') ?? helper);
}

/** The background task whose end a prompt of Claude Code's own tells. */
const ENDED = /^<task-notification>\s*<task-id>([^<]+)<\/task-id>[^]*?<status>/;

const isSmall = (body: object) => Buffer.byteLength(JSON.stringify(body)) < MAX_BODY;

/** What the app is told of event `e` besides the conversation and the time; undefined: nothing. */
function reportOf(e: unknown): object | undefined {
  const turn = idIn(field(e, 'prompt_id'));
  const call = idIn(field(e, 'tool_use_id'));
  const helper = idIn(field(e, 'agent_id'));
  const name = field(e, 'hook_event_name');
  if (name === 'SessionEnd') return { event: 'close' };
  if (name === 'SubagentStop')
    return helper === undefined ? undefined : { event: 'helper-end', helper };
  if (turn === undefined) return undefined;
  const isWaiting = isWatch(field(field(e, 'tool_input'), 'command'));
  switch (name) {
    case 'UserPromptSubmit': {
      const [, ended] = ENDED.exec(String(field(e, 'prompt'))) ?? [];
      return { event: 'prompt', turn, task: idIn(ended) };
    }
    case 'PreToolUse': {
      if (call === undefined || isWaiting) return undefined;
      const asks = field(e, 'tool_name') === 'AskUserQuestion' || undefined;
      return { event: 'start', turn, helper, call, text: sentence(e), asks };
    }
    case 'PostToolUse':
    case 'PostToolUseFailure':
      if (call === undefined || isWaiting) return undefined;
      return { event: 'end', turn, helper, call, task: taskIn(field(e, 'tool_response')) };
    case 'PostToolBatch':
      return { event: 'batch', turn, helper };
    case 'Notification':
      if (field(e, 'notification_type') !== 'permission_prompt') return undefined;
      return { event: 'permission', turn, helper };
    case 'Interrupt':
    // An error ended the turn. The app has no word for that; this is the nearest that isn't "finished".
    case 'StopFailure':
      return { event: 'interrupt', turn };
    case 'Stop': {
      const tasks = tasksIn(e);
      const last = field(e, 'last_assistant_message');
      const answer = isString(last) ? last : undefined;
      // The app redacts it: it goes as it is, or not at all.
      const whole = { event: 'stop', turn, tasks, answer };
      if (isSmall({ whole, room: ' '.repeat(KIB) })) return whole;
      const without = { ...whole, answer: answer === undefined ? answer : null };
      if (isSmall({ without, room: ' '.repeat(KIB) })) return without;
      return { ...without, tasks: tasks.map(({ id }) => ({ id })) };
    }
    default:
      return undefined;
  }
}

const ENDS = ['Stop', 'StopFailure', 'Interrupt', 'SessionEnd'];

/** Tells the app of Claude Code's event `e` in conversation `id`. */
async function tell(app: App, id: string, e: unknown, at: number): Promise<void> {
  const own = markerOf(app.root, id);
  const name = String(field(e, 'hook_event_name'));
  const isOver = name === 'SessionEnd';
  // Read anew each time: meanwhile it may have gone to another session.
  const on = () => (name === 'SessionStart' ? read(own + OVER) : (read(own) ?? read(own + AWAY)));
  const more = reportOf(e);
  if (on() === undefined || (name !== 'SessionStart' && !more)) return;
  if (isOver) move(own, own + OVER);
  const send = () =>
    askApp({ ...app, needs: NEEDS }, '/api/live', { ...more, conversation: id, at });
  const again = async () => {
    const s = on();
    if (s === undefined) return;
    try {
      // Another one took it over meanwhile.
      if (!(await bind(app, id, s))) unbind(app.root, id);
    } catch (err) {
      if (!unbound(app.root, id, err)) throw err;
    }
  };
  for (let left = ENDS.includes(name) ? END_TRIES : 1; ;) {
    try {
      if (name === 'SessionStart') await again();
      else
        await send().catch(async (err: unknown) => {
          const lost = err instanceof AppError && err.code === CODE.NONE;
          // The app was started again: it knows no conversation.
          if (!lost || isOver) throw err;
          await again();
          if (existsSync(own)) await send();
        });
      return;
    } catch (err) {
      if (err instanceof MisfitError) unbind(app.root, id);
      if (!isAway(err) || err instanceof MisfitError) return;
      if (--left === 0) {
        if (!isOver) move(own, own + AWAY);
        return;
      }
    }
    await Bun.sleep(RETRY_MS);
    // It was resumed meanwhile, or another one has its session.
    if (isOver && !existsSync(own + OVER)) return;
  }
}

// ---- the watch -------------------------------------------------------------------------------------

/** In the place of its process id: the watch ended with a message, and the next one starts after this turn. */
const HANDED = '-';
/** What the last watch of a conversation left: whether it is there, and where it reads on, by session. */
function waitIn(file: string) {
  const [first = '', places = ''] = (read(file) ?? '').split('\n');
  const [pid = '', claude] = first.split(' ');
  let follow: unknown;
  try {
    follow = JSON.parse(places);
  } catch {
    // none yet
  }
  const all = { events: [], follow, ended: [], gone: [] };
  // After a crash its process id may be another program's.
  const isOurs = claude !== undefined && claude === process.env.CLAUDE_PID;
  return {
    pid: Number(pid),
    lives: isOurs && Number(pid) > 0 && isAlive(Number(pid)),
    handed: isOurs && pid === HANDED,
    follow: isFollowed(all) ? all.follow : ({} satisfies Followed['follow']),
  };
}

/** How long after the `tw` that named the session its watch has to be there: that command may go on. */
const ARMED_MS = MS_PER_MINUTE;
/**
 * Whether the page's messages come to conversation `id` by themselves: its watch is there, or will be
 * when the `tw` that names a session has ended. Else it is on none, its hooks don't run, or nobody is
 * there to be woken (`claude -p`, see live.sh), and it needs `tw watch`.
 */
export function isArmed(root: string, id: string | undefined): boolean {
  if (id === undefined || !isAttended()) return false;
  const { lives, handed } = waitIn(markerOf(root, id, WAIT));
  const named = statSync(markerOf(root, id), { throwIfNoEntry: false })?.mtimeMs;
  // With the app away for a moment the marker is, and the watch goes on.
  if (named === undefined) return lives && existsSync(markerOf(root, id, AWAY));
  return lives || handed || Date.now() - named < ARMED_MS;
}
/** The same for one that may not have named a session yet: the `tw` that does puts it there. */
export const willCome = async (app: App, id: string | undefined): Promise<boolean> =>
  isArmed(app.root, id) ||
  (id !== undefined &&
    isAttended() &&
    !existsSync(markerOf(app.root, id)) &&
    speaks({ ...app, needs: NEEDS }));

/** Waits for the page's next messages to conversation `id`, and prints them for Claude: 2, which wakes it. */
async function waitFor(app: App, id: string, isResumed: boolean): Promise<number> {
  const own = markerOf(app.root, id);
  // It had ended, and is on its session again: the loop tells the app, as after any time away.
  if (isResumed && !existsSync(own)) move(own + OVER, own + AWAY);
  const lock = own + WAIT;
  const before = waitIn(lock);
  if (before.lives) return 0;
  let { follow } = before;
  const claude = Number(process.env.CLAUDE_PID);
  const keep = (pid: number | typeof HANDED, flag = 'w') => {
    writeFileSync(lock, `${String(pid)} ${String(claude)}\n${JSON.stringify(follow)}`, { flag });
  };
  remove(lock);
  keep(process.pid, 'wx');
  const isMine = () => waitIn(lock).pid === process.pid && isAlive(claude);
  const on = () => read(own) ?? read(own + AWAY);

  let away = false;
  while (isMine()) {
    const s = on();
    if (s === undefined) break;
    try {
      // An app that was started again knows no conversation.
      if ((away || !existsSync(own)) && !(await bind(app, id, s))) {
        unbind(app.root, id);
        break;
      }
      away = false;
      const asked = { follow: { [s]: follow[s] ?? null }, delivered: {}, wait: WAIT_S };
      const settled = new AbortController();
      const news = askApp(app, '/api/follow', asked).finally(() => {
        settled.abort();
      });
      // It is asked no more once the conversation went on elsewhere, or ended.
      const moved = async () => {
        while (!settled.signal.aborted && isMine() && read(own) === s)
          await Bun.sleep(RETRY_MS / 2);
        return undefined;
      };
      const answer = await Promise.race([news, moved()]);
      if (answer === undefined) {
        news.catch(() => undefined);
        continue;
      }
      if (!isFollowed(answer)) break;
      // Nobody reads it there any more: it is left for the conversation that is next.
      if (!isMine() || on() !== s) continue;
      const { events, ended, gone } = answer;
      if (!events.every((e) => writeLine(JSON.stringify(shown(e)), 2))) break;
      follow = answer.follow;
      if (events.length) {
        const ids = events.flatMap(({ line }) => (isString(line.id) ? [line.id] : []));
        const printed = { follow: {}, delivered: { [s]: ids }, wait: 0 };
        // When that fails, Claude has them all the same: the next watch reads on after them.
        await persist(() => askApp(app, '/api/follow', printed), LAST_MS).catch(() => undefined);
      }
      try {
        if (ended.length || gone.length) unbind(app.root, id);
        keep(events.length ? HANDED : process.pid);
      } catch (err) {
        // What is printed has to reach Claude, also with a full disk.
        if (!events.length) throw err;
      }
      if (events.length) return 2;
    } catch (err) {
      if (unbound(app.root, id, err) || !isAway(err)) break;
      away = true;
      await Bun.sleep(RETRY_MS);
    }
  }
  if (on() === undefined && waitIn(lock).pid === process.pid) remove(lock);
  return 0;
}

if (import.meta.main) {
  let code = 0;
  try {
    const app = profileOf();
    const e: unknown = JSON.parse(await Bun.stdin.text());
    // The script looked for the file of the conversation that this environment names.
    const id = conversationOf();
    if (id !== undefined && field(e, 'session_id') === id) {
      if (process.argv[2] !== 'wait')
        await tell({ ...app, answerMs: ANSWER_MS }, id, e, Math.round(performance.timeOrigin));
      // Claude is woken, not its helper.
      else if (field(e, 'agent_id') === undefined)
        code = await waitFor(app, id, field(e, 'hook_event_name') === 'SessionStart');
    }
  } catch {
    // no event, or a disk that is full: Claude Code goes on as without this
  }
  process.exit(code);
}
