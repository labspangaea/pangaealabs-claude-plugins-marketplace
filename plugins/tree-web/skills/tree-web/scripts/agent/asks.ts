/**
 * The verbs of `tw` that ask the app (appclient.ts): each reads its flags and its text, asks, and
 * prints what the app answers. The app checks, guards and writes. Nothing of the server's code is
 * imported here, nor any file of a session read: this part is to live without the rest.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { planActions, type ActionRepo } from '../shared/actions';
import { AppError, AppOffError, NoAppError, askApp, type App } from './appclient';
import {
  arrayOf,
  field,
  isLiteral,
  isObject,
  isOneOf,
  isShape,
  isString,
  opt,
} from '../shared/narrow';
import { hookOutput, type ActiveSession, type Asked } from '../shared/question';
import { runCollect } from './collected';
import { runRedChain } from './red';
import { CODE, WAIT_S, newSecret, readAgentKey } from '../shared/contract';
import { HOSTS } from '../shared/links';
import { runDeploy } from './deployed';
import { runWatch } from './follow';
import { bind, conversationOf, holderOf, isArmed, isOn, willCome, type Holder } from './live';
import { detach, isAway, persist, runLadder, runStep, type Ask } from './runner';
import { STRING_MAP_SCHEMA, mustShape } from '../shared/shape';
import { sendDo, sendMr, sendOpened, sendShot } from './shipping';
import { runnable, twCommand } from './launcher';
import { startApp } from './start';
import {
  CONFIG_USAGE,
  DECIDE_USAGE,
  MR_USAGE,
  PRIORITIES,
  UsageError,
  helpText,
  isVerb,
  minutesFlag,
  shellWord,
} from '../shared/verbs';
import { MS_PER_MINUTE, MS_PER_SECOND, RUN_ID, SESSION_ID } from '../shared/wire';

const EXIT = { OK: 0, FAILED: 1, NOT_NOW: 3 } as const;

/** A call of `tw`, its arguments read. */
export interface Call extends App {
  pos: readonly string[];
  values: Map<string, string[]>;
  flags: Set<string>;
  /** The text of `--file`, else of the argument, else (none, or `-`) of stdin. */
  textArg: (arg: string | undefined) => Promise<string>;
}
/** A call with the app to ask: `act` changes session `s`, `read` reads it; null is the profile. */
interface Asking extends Call {
  a: string;
  b: string;
  one: (flag: string) => string | undefined;
  act: (s: string | null, name: string, fields?: object) => Promise<unknown>;
  read: (s: string | null, what: string) => Promise<unknown>;
  /** Any other request: `at` is the path of session `a`. */
  ask: Ask;
  at: () => `/${string}`;
  /** Where the page's messages on `s` go, once it was named (live.ts). */
  way: (s: string) => Way;
  /** Puts this conversation on the session it named, which may be there only now. */
  join: () => Promise<void>;
  /** Whether those of a session do that this conversation has yet to name. */
  willCome: () => Promise<boolean>;
}
/** To this conversation by themselves (true), to the one that has the session, or through `tw watch` (false). */
type Way = boolean | Holder;

// ---- what is printed ------------------------------------------------------------------------

const isTexts = arrayOf(isString);
const texts = (value: unknown, key: string): string[] => {
  const list = field(value, key);
  return isTexts(list) ? list : [];
};
const text = (value: unknown, key: string) => String(field(value, key) ?? '');
const print = (value: unknown, indent?: number) => {
  console.log(JSON.stringify(value, null, indent));
};
const say = (lines: readonly string[]) => {
  for (const line of lines) console.error(line);
};

/** A run's record as `shownRun` gives it; the exit code. */
function printShown(run: unknown): number {
  // A step's note may name the next command.
  const asCommand = (key: string, value: unknown) =>
    key === 'note' && typeof value === 'string' ? runnable(value) : value;
  console.log(JSON.stringify(run, asCommand, 2));
  return field(run, 'ok') === true ? EXIT.OK : EXIT.FAILED;
}

// ---- the arguments --------------------------------------------------------------------------

/** `s`, a session's id: `..` in a request's path would make it another one. */
function checked(s: string): string {
  if (!SESSION_ID.test(s))
    throw new UsageError(`session id ${JSON.stringify(s)} must match ${String(SESSION_ID)}`);
  return s;
}

/** `<session>:<rest>` in two; `expected` is what the error says of anything else. */
function inSession(ref: string, expected: string): { s: string; rest: string } {
  const [, s, rest] = /^([a-z0-9-]+):(.+)$/s.exec(ref) ?? [];
  if (s === undefined || rest === undefined) throw new UsageError(`${ref}: expected ${expected}`);
  return { s, rest };
}
const PANE = '<session>:<window>.<pane>';

/** `name=path[@ref]`; the `@` is a ref only when the part before it is a directory. */
function repoSpec(arg: string): { name: string; path: string; ref: string } {
  const eq = arg.indexOf('=');
  const name = arg.slice(0, eq);
  const rest = arg.slice(eq + 1);
  const at = rest.lastIndexOf('@');
  const split = at > 0 && existsSync(rest.slice(0, at));
  const path = split ? rest.slice(0, at) : rest;
  if (eq <= 0 || !path) throw new UsageError(`--repo ${arg}: expected <name>=<path>[@ref]`);
  return {
    name,
    path: resolve(path),
    ref: (split ? rest.slice(at + 1) : '') || 'HEAD',
  };
}

/** `--option <id>=<label>`…, `--recommend`, `--context` and `--priority` as the question they make. */
function askedOf(text: string, values: Map<string, string[]>): Asked {
  const options = (values.get('option') ?? []).map((o) => {
    const [, id, label] = /^([a-z0-9][a-z0-9-]*)=(.+)$/.exec(o) ?? [];
    if (id === undefined || label === undefined)
      throw new UsageError(`--option ${o}: expected <id>=<label>, such as a="Keep it"`);
    return { id, label };
  });
  const recommend = values.get('recommend')?.[0];
  const priority = values.get('priority')?.[0];
  if (!text || options.length < 2)
    throw new UsageError('question <s> "<text>" --option a="<label>" --option b="<label>"');
  if (recommend !== undefined && !options.some((o) => o.id === recommend))
    throw new UsageError(`--recommend is one of ${options.map((o) => o.id).join(', ')}`);
  if (priority !== undefined && !isOneOf(PRIORITIES, priority))
    throw new UsageError(`--priority is one of ${PRIORITIES.join(', ')}`);
  return { text, options, recommend, priority, context: values.get('context')?.[0] };
}

/** A pane's kind, by the end of a file's name. */
const KIND = [
  ['.tree.json', 'tree'],
  ['.md', 'md'],
  ['.log', 'log'],
] as const;
const kindOf = (file: string) => KIND.find(([end]) => file.endsWith(end))?.[1];

const RENDER_USAGE = 'render <file>.tree.json --repo <name>=<path>[@<ref>]... [--answer q1=b]...';

// ---- the verbs ------------------------------------------------------------------------------

/** The line of a brief that asks for a Monitor, while no watch follows the session. */
const NO_WATCH = /^watch: .*\n?/m;

type Verb = (call: Asking) => Promise<number>;

const newWindow: Verb = async ({ a, b, act }) => {
  console.log(`${a}:${text(await act(a, 'window', { name: b }), 'n')}`);
  return EXIT.OK;
};

const splitWindow: Verb = async ({ a, b, pos, act }) => {
  const [, , , file] = pos;
  const expected = '<session>:<window>, e.g. fe-16:1';
  const { s, rest: n } = inSession(a, expected);
  if (!/^\d+$/.test(n)) throw new UsageError(`${a}: expected ${expected}`);
  const m = /^([\w-]+?)(?:\.(tree\.json|md|log))?$/.exec(b);
  const stdin = file === undefined || file === '-';
  // The kind comes from the file's extension, or from the pane name's when reading stdin.
  const kind = kindOf(stdin ? b : file);
  if (!m?.[1] || !kind)
    throw new UsageError(
      'split-window <s>:<n> <pane> [file|-]: the file must end in .tree.json, .md or .log, or with stdin the pane name must (notes.md)',
    );
  const content = stdin ? await Bun.stdin.text() : readFileSync(file, 'utf8');
  const said = await act(s, 'pane', { window: Number(n), name: m[1], kind, text: content });
  const run = field(said, 'run');
  if (run !== undefined) return printShown(run);
  print(said);
  return EXIT.OK;
};

/** Prints an answer without its `open`: the page messages still open go to stderr. */
const printReply = (said: unknown): number => {
  const { open: _open, ...shown } = isObject(said) ? said : {};
  print(shown);
  say(texts(said, 'open'));
  return EXIT.OK;
};
const send: Verb = async ({ a, pos, one, act, textArg }) =>
  printReply(await act(a, 'send', { text: await textArg(pos[2]), re: one('re') }));
const summarize: Verb = async ({ a, b, pos, one, act, textArg }) =>
  printReply(await act(a, 'summarize', { run: b, text: await textArg(pos[3]), re: one('re') }));

const ack: Verb = async ({ a, b, pos, one, act }) => {
  print(await act(a, 'ack', { msg: b, state: pos[3] ?? '', note: one('note') }));
  return EXIT.OK;
};

const progress: Verb = async ({ a, pos, one, act, read }) => {
  const items = pos.slice(2);
  const state = items.pop();
  if (state === undefined) console.log(text(await read(a, 'progress'), 'text'));
  else {
    const said = await act(a, 'progress', { items, state, note: one('note') });
    console.log(text(said, 'line'));
    say(texts(said, 'route'));
  }
  return EXIT.OK;
};

/** What to do about an answer that the page gives later. */
const comesLater = ({ a, way }: Pick<Asking, 'a' | 'way'>) => {
  const to = way(a);
  if (typeof to === 'object')
    console.error(`next: the answer goes to conversation ${to.id}, which has ${a}: tw brief ${a}`);
  else console.error(`next: the answer comes ${to ? 'to you by itself' : `through tw watch ${a}`}`);
};

const question: Verb = async ({ a, b, values, one, act, way }) => {
  const asked = askedOf(b, values);
  const code = printShown(field(await act(a, 'question', { ...asked, re: one('re') }), 'run'));
  if (code === EXIT.OK) comesLater({ a, way });
  return code;
};

const decide: Verb = async ({ a, b, pos, values, one, act }) => {
  const { s, rest: pane } = inSession(a, PANE);
  const [option, label, set] = [pos[3], one('new'), values.get('set')];
  if (label === undefined ? set !== undefined : option !== undefined)
    throw new UsageError(DECIDE_USAGE);
  const fields = { pane, q: b, option, new: label, set, re: one('re') };
  return printShown(field(await act(s, 'decide', fields), 'run'));
};

/** The step would inherit what bun loads of the folder's `.env`. */
const noEnvFile = (why: string) => {
  if (!process.execArgv.includes('--no-env-file')) throw new UsageError(why);
};
/** What a run is worked on with; the worker of a `--detach` prints its run's line, and then nothing. */
const workOf = ({ ask, at, values }: Asking) => ({
  ask,
  at: at(),
  // Before the first request, which changes NO_PROXY in this process (appclient.ts).
  env: { ...process.env },
  ...(values.has('worker')
    ? {
        begun: (chain: string, { run: id, pane }: { run: string; pane: string }) => {
          print({ id, chain, state: 'running', pane, pid: process.pid });
          console.error = () => undefined;
        },
      }
    : {}),
});
const ended = ({ values }: Asking, run: unknown) =>
  values.has('worker') ? EXIT.OK : printShown(run);

const run: Verb = async (call) => {
  const { a, b, root, flags, one } = call;
  noEnvFile(
    'run it as `tw run …`: plain bun loads the .env of the current directory and the step would inherit it',
  );
  const re = one('re');
  if (flags.has('detach'))
    return detach(['run', a, b, ...(re === undefined ? [] : ['--re', re])], root);
  return ended(call, await runStep(workOf(call), { step: b, re }));
};

const ladder: Verb = async (call) => {
  const { a, pos, root, flags, one } = call;
  noEnvFile('run it as `tw ladder …`, not with plain bun (see run)');
  const steps = pos.slice(2);
  const re = one('re');
  const keepGoing = flags.has('keep-going');
  if (flags.has('detach')) {
    const more = [
      ...(keepGoing ? ['--keep-going'] : []),
      ...(re === undefined ? [] : ['--re', re]),
    ];
    return detach(['ladder', a, ...steps, ...more], root);
  }
  return ended(call, await runLadder(workOf(call), { steps, re }, keepGoing));
};

/**
 * `tw red`: one result, printed when all is over. When only changed older tests are left, the bell asks the
 * user and the answer is in it as `asked`; `ok` and the exit code are then as they said.
 */
const red: Verb = async (call) => {
  const { a, b, pos, values, one } = call;
  const [, , , more] = pos;
  noEnvFile('run it as `tw red …`, not with plain bun (see run)');
  if (!b || more !== undefined) throw new UsageError(helpText('red'));
  minutesFlag(values); // a bad one is said before the tests run
  const into = one('into');
  const fields = { repo: b, keeps: one('keeps'), into };
  const { run: checked, ran, waits } = await runRedChain(workOf(call), fields);
  if (waits === undefined) return printShown(checked);
  console.error(waits);
  const asked = await askPage(call, { red: b, into }).catch((err: unknown) => {
    printShown(checked);
    throw err;
  });
  const answer = field(asked, 'answer');
  if (answer === 'decline')
    console.error(
      `next: put the older tests back, commit, then tw red ${a} ${shellWord(b)}${into === undefined ? '' : ` --into ${shellWord(into)}`}`,
    );
  // Without any test that ran the verdict is bad whatever they say.
  const ok = answer === 'approve' && ran;
  return printShown({ ...(isObject(checked) ? checked : {}), ok, asked });
};

const newSession: Verb = async (call) => {
  const { a, port, values, one, read, way, join } = call;
  const said = await runCollect(workOf(call), {
    issue: values.get('issue') ?? [],
    repos: (values.get('repo') ?? []).map(repoSpec),
    steps: values.get('step') ?? [],
    template: one('template'),
  });
  const { route: _route, ...run } = isObject(said) ? said : {};
  say(texts(said, 'route'));
  console.error(`http://localhost:${String(port)}/?s=${a}`);
  const code = printShown(run);
  await join();
  // No brief is read at a start, so what it says of the watch is said here. Another agent reads one (SKILL.md).
  if (
    code === EXIT.OK &&
    conversationOf() !== undefined &&
    way(a) === false &&
    NO_WATCH.test(text(await read(a, 'brief'), 'text'))
  )
    console.error(`next: start the watch with Monitor: tw watch ${a}`);
  return code;
};

/** `--minutes` when not given: how long it waits for dev. */
const DEPLOY_MINUTES = 30;
const deploy: Verb = async (call) => {
  const { a, root, values, flags, one } = call;
  noEnvFile('run it as `tw deploy …`, not with plain bun (see run)');
  const apps = (values.get('app') ?? []).map((x) => {
    const [repo = '', target = ''] = x.split('=');
    return { repo, target };
  });
  const minutes = minutesFlag(values) ?? DEPLOY_MINUTES;
  const re = one('re');
  if (flags.has('detach')) {
    const more = [
      ...apps.flatMap((x) => ['--app', `${x.repo}=${x.target}`]),
      ...['--minutes', String(minutes)],
      ...(re === undefined ? [] : ['--re', re]),
    ];
    return detach(['deploy', a, ...more], root);
  }
  return ended(call, await runDeploy(workOf(call), { apps, minutes, re }));
};

const wait: Verb = async ({ b, values, ask, at }) => {
  const minutes = minutesFlag(values);
  const path = at();
  if (!RUN_ID.test(b))
    throw new UsageError(`run id ${JSON.stringify(b)} must match ${String(RUN_ID)}`);
  const until = minutes === undefined ? Infinity : Date.now() + minutes * MS_PER_MINUTE;
  for (let first = true; ; first = false) {
    const left = Math.max(0, Math.ceil((until - Date.now()) / MS_PER_SECOND));
    // The first only asks whether the app and the run are there: a restart during a long one is waited out.
    const query = `wait=${String(first ? 0 : Math.min(WAIT_S, left))}` as const;
    const look = (start?: boolean) => ask(`${path}/runs/${b}?${query}`, undefined, start);
    // An app that answered once and is away now may be back in a moment.
    const said = await (first ? look() : persist(look));
    const state = field(said, 'state');
    if (state !== 'running')
      return printShown(state === 'lost' && isObject(said) ? { ...said, ok: false } : said);
    if (Date.now() >= until) {
      const [id, chain, pane] = ['id', 'chain', 'pane'].map((key) => field(said, key));
      print({ id, chain, state, pane });
      return EXIT.NOT_NOW;
    }
  }
};

const repoint: Verb = async ({ a, pos, act }) => {
  const pairs = pos.slice(2);
  if (!pairs.length || pairs.length % 2) throw new UsageError(helpText('repoint'));
  const moves = Object.fromEntries(
    pairs.flatMap((name, i) => (i % 2 ? [] : [[name, resolve(pairs[i + 1] ?? '')]])),
  );
  const repos = field(await act(a, 'repoint', { moves }), 'repos');
  for (const r of Array.isArray(repos) ? repos : [])
    console.log(`${text(r, 'name')}: ${text(r, 'path')} (branch ${text(r, 'branch')})`);
  return EXIT.OK;
};

const addStep: Verb = async ({ b, pos, act }) => {
  print(await act(b, 'step', { step: pos[3] ?? '' }));
  return EXIT.OK;
};

/** `tw step confirm <s>`: the commands a resume brought, and how the user confirms them. */
const stepsToConfirm = async ({ b, read }: Asking): Promise<number> => {
  const shown = field(await read(b, 'steps'), 'shown');
  const next = field(shown, 'next');
  print(isObject(shown) && isString(next) ? { ...shown, next: runnable(next) } : shown, 2);
  return EXIT.OK;
};
/** With `--bell` the page asks, and the approval confirms them; a code goes to the command itself (`verbOf`). */
const confirmSteps: Verb = async (call) => {
  if (!call.flags.has('bell')) return stepsToConfirm(call);
  const said = await askPage({ ...call, a: call.b }, { action: 'steps' });
  const [answer, ask, reason] = ['answer', 'ask', 'reason'].map((key) => field(said, key));
  print({ confirmed: texts(said, 'confirmed'), answer, ask, reason });
  return answer === undefined || answer === 'approve' ? EXIT.OK : EXIT.FAILED;
};

const isSessions = arrayOf(
  isShape<ActiveSession>({
    s: isString,
    title: isString,
    page: isLiteral('up'),
    watch: opt(isString),
    url: isString,
  }),
);
const sessions: Verb = async ({ flags, one, read, way, willCome }) => {
  const cwd = one('cwd');
  const query = cwd === undefined ? '' : `?cwd=${encodeURIComponent(resolve(cwd))}`;
  const found = field(await read(null, `sessions${query}`), 'sessions');
  const all = isSessions(found) ? found : [];
  const comes = all.some((x) => x.watch !== undefined) && (await willCome());
  const list: ActiveSession[] = all.map(({ watch, ...x }) =>
    watch === undefined || comes || way(x.s) !== false ? x : { ...x, watch: runnable(watch) },
  );
  if (flags.has('json')) print(list, 2);
  else
    for (const x of list)
      console.log(
        `${x.s} · ${x.title} · page ${x.page} · ${x.url}${x.watch ? ` · no watch: ${x.watch}` : ''}`,
      );
  return EXIT.OK;
};

/** Claude Code waits for a hook at every start of a conversation. */
const HOOK_MS = 1000;
/** What the plugin's hooks run. Whatever goes wrong here, Claude Code goes on as without the plugin. */
const hook: Verb = async ({ root, port }) => {
  try {
    const event: unknown = JSON.parse(await Bun.stdin.text());
    const cwd = field(event, 'cwd');
    if (typeof cwd !== 'string') return EXIT.OK;
    const path = `/api/read/sessions?cwd=${encodeURIComponent(resolve(cwd))}` as const;
    // Not by `ask`, which starts an app that is off.
    const list = field(await askApp({ root, port, answerMs: HOOK_MS }, path), 'sessions');
    const tw = twCommand(root);
    if (!isSessions(list) || !hookOutput(event, list, tw)) return EXIT.OK;
    const id = conversationOf(field(event, 'session_id') ?? '');
    const holder = id === undefined ? id : holderOf(root, list[0]?.s ?? '', id);
    const comes = !!holder || (await willCome({ root, port, answerMs: HOOK_MS }, id));
    const said = hookOutput(event, list, tw, comes);
    const to = `to conversation ${holder?.id ?? ''}, which has this session, not to you`;
    console.log(
      holder
        ? said
            .replace('answers come to you by themselves', `answers go ${to}`)
            .replace('answer comes to you by itself', `answer goes ${to}`)
        : said,
    );
  } catch {
    // no event, or no app
  }
  return EXIT.OK;
};

const watch: Verb = ({ pos, ask }) => runWatch(ask, pos.slice(1).map(checked));

/**
 * A brief's commands run as they are: in its `next:`, `watch:` and `guard:` lines and a gone folder's.
 * The rest quotes the user.
 */
const briefText = (said: unknown, key: string) =>
  text(said, key).replace(
    /^(?:(?:next|watch|guard): |(?:TREE_WEB_PROFILE=\S+ )?tw repoint ).*/gm,
    (line) => runnable(line),
  );
/** The brief `said` of session `s`, with what goes for this conversation on its watch. */
function withWatch(said: string, s: string, to: Way): string {
  if (to === false) return said;
  const rest = said.replace(NO_WATCH, '');
  if (to === true) return rest;
  const line = `watch: conversation ${to.id} has ${s} (Claude Code, process ${String(to.pid)}), and page messages go there. Start none. To go on here, the user ends that one or types /clear in it; then run tw brief ${s} again`;
  return rest.replace(/^dir: .*\n/m, (dir) => `${dir}${runnable(line)}\n`);
}
const brief: Verb = async ({ a, read, way }) => {
  const said = briefText(await read(a, 'brief'), 'text');
  process.stdout.write(withWatch(said, a, way(a)));
  return EXIT.OK;
};

const tree: Verb = async ({ a, read }) => {
  const { s, rest } = inSession(a, PANE);
  const said = await read(s, `tree?pane=${encodeURIComponent(rest)}`);
  say(texts(said, 'elsewhere'));
  if (field(said, 'ok') !== true) {
    console.error(texts(said, 'problems').join('\n'));
    return EXIT.FAILED;
  }
  console.log(text(said, 'ascii'));
  return EXIT.OK;
};

const render: Verb = async ({ a, b, values, act }) => {
  const repos = (values.get('repo') ?? []).map(repoSpec);
  const answers = (values.get('answer') ?? []).map((x) => {
    const [, q, option] = /^([^=]+)=(.+)$/.exec(x) ?? [];
    if (!q || !option) throw new UsageError(RENDER_USAGE);
    return [q, option];
  });
  if (!a || b || !repos.length) throw new UsageError(RENDER_USAGE);
  let drawn: string;
  try {
    drawn = readFileSync(a, 'utf8');
  } catch (err) {
    throw new Error(`${basename(a)} is not JSON: ${String(err)}`, { cause: err });
  }
  const said = await act(null, 'render', { name: a, tree: drawn, repos, answers });
  say(texts(said, 'at'));
  console.log(text(said, 'ascii'));
  return EXIT.OK;
};

const changes: Verb = async ({ a, one, read }) => {
  const base = one('base') ?? 'HEAD';
  if (base !== 'HEAD' && base !== 'mr') throw new UsageError('--base is mr (or HEAD, the default)');
  const said = await read(a, `changes?base=${base}`);
  print(said, 2);
  return texts(field(said, 'guard'), 'held').length ? EXIT.FAILED : EXIT.OK;
};

const GOES_ON = 'tw no longer waits for this. The app goes on with it, once it had begun';
const guard: Verb = async ({ a, b, pos, flags, act, read, textArg }) => {
  if (flags.has('selftest')) {
    const said = await orStopped(GOES_ON, act(null, 'guard-selftest', { job: newSecret() }));
    const tested = field(said, 'tested');
    print(tested, 2);
    return field(tested, 'ok') === true ? EXIT.OK : EXIT.FAILED;
  }
  if (flags.has('install')) {
    await orStopped(GOES_ON, act(null, 'guard-install', { job: newSecret() }));
    return EXIT.OK;
  }
  // The agent runs `tw`, so it can't drop its own judge: off is the page's, with the passkey.
  if (flags.has('off'))
    throw new UsageError(
      "the guard's judge turns off only on the page, with the user's passkey; tw guard <s> --on turns it back on",
    );
  if (flags.has('on') || flags.has('status')) {
    if (pos.length > 2 || flags.has('out'))
      throw new UsageError('guard <s> --status | --on: no text and no --out');
    print(await (flags.has('on') ? act(a, 'judge-on') : read(a, 'judge')));
    return EXIT.OK;
  }
  const direction = flags.has('out') ? 'out' : 'in';
  return printShown(field(await act(a, 'check', { direction, text: await textArg(b) }), 'run'));
};

const config: Verb = async ({ pos, act, read }) => {
  const [, verb, key, value, ...more] = pos;
  const setting = verb === 'set' && key !== undefined && value !== undefined && !more.length;
  const unsetting = verb === 'unset' && key !== undefined && value === undefined;
  if (verb !== undefined && !setting && !unsetting) throw new UsageError(CONFIG_USAGE);
  const said = await (verb === undefined
    ? read(null, 'config')
    : act(null, 'config', { key, value: value ?? null }));
  print(field(said, 'shown'), 2);
  const hint = field(said, 'hint');
  if (typeof hint === 'string') console.error(hint);
  return EXIT.OK;
};

const store: Verb = async ({ a, read }) => {
  if (a) throw new UsageError('store | store set <url>');
  print(await read(null, 'store'), 2);
  return EXIT.OK;
};

const template: Verb = async ({ a, read }) => {
  const query = a && `?name=${encodeURIComponent(a)}`;
  console.log(text(await read(null, `templates${query}`), 'text'));
  return EXIT.OK;
};

/** `tw lessons`. None files an issue or changes a skill: `file` asks for the approval to post one. */
const lessons: Verb = async (call) => {
  const { pos, one, act, read, textArg } = call;
  const [, verb, a = '', b = ''] = pos;
  const from = one('from');
  const title = one('title');
  if (verb === undefined) {
    const found = await read(null, 'lessons');
    print(found, 2);
    const propose = field(found, 'propose');
    if (Array.isArray(propose) && propose.length)
      console.error(
        'next: judge each of `propose` (one cause? tw, the skill or one slip?), then tw lessons propose <s> <id> --title "<one line>" --file <text.md>',
      );
    return EXIT.OK;
  }
  if (verb === 'add' && a && !b && from !== undefined) {
    print(await act(null, 'lesson-add', { session: a, msg: from, as: one('as') }));
    return EXIT.OK;
  }
  if (verb === 'propose' && a && b && title !== undefined) {
    const fields = { session: a, lesson: b, title, text: await textArg(undefined) };
    const said = await act(null, 'lesson-propose', fields);
    const run = field(said, 'run');
    if (run !== undefined) return printShown(run);
    print(field(said, 'shown'));
    comesLater({ a, way: call.way });
    return EXIT.OK;
  }
  if (verb === 'file' && a && !b) {
    const code = printAnswer(await askPage(call, { lesson: a }, '/api/asks'));
    if (code === EXIT.OK)
      console.error(`next: post the pinned file as it is, then tw lessons set ${a} filed`);
    return code;
  }
  if (verb === 'set' && a && b) {
    print(await act(null, 'lesson-set', { lesson: a, state: b }));
    return EXIT.OK;
  }
  throw new UsageError(helpText('lessons'));
};

const shot: Verb = async ({ b, one, ask, at }) => {
  const [screen, role, when] = [one('screen') ?? '', one('role') ?? '', one('when') ?? ''];
  print(await sendShot(ask, at(), b, { screen, role, when, note: one('note') }));
  return EXIT.OK;
};

/** The text of the file `--uploads` names, once `tw mr` is a draft or a final and that has one. */
function mrUploads({ values, flags }: Pick<Call, 'values' | 'flags'>): string | undefined {
  if (flags.has('draft') === flags.has('final')) throw new UsageError(MR_USAGE);
  const file = values.get('uploads')?.[0];
  if (file !== undefined) return readFileSync(file, 'utf8');
  if (flags.has('final')) throw new UsageError('--final needs --uploads <json>');
  return undefined;
}

function printMr(out: unknown): number {
  const next = field(out, 'next');
  print(isObject(out) && isString(next) ? { ...out, next: runnable(next) } : out);
  return EXIT.OK;
}

const mr: Verb = async (call) => {
  const uploads = mrUploads(call);
  const read = (flag: string) => {
    const file = call.one(flag);
    return file === undefined ? undefined : readFileSync(file, 'utf8');
  };
  const parts = {
    what: read('what'),
    words: read('words'),
    captures: read('captures'),
    followup: read('followup'),
    uploads: uploads === undefined ? undefined : uploadsIn(uploads),
    trees: call.values.get('tree'),
    screens: call.values.get('screen'),
  };
  return printMr(await sendMr(call.ask, call.at(), call.b, parts));
};

const mrOpened: Verb = async ({ b, one, ask, at }) => {
  print(await sendOpened(ask, at(), b, one('opened') ?? ''));
  return EXIT.OK;
};

/** `tw mr --final --ask`: the app checks the approval and makes the final from its pinned copy. */
const mrApproved: Verb = async (call) => {
  const { a, b, one, values, flags, act } = call;
  if (values.has('opened')) return mrOpened(call);
  const uploads = mrUploads(call);
  if (!flags.has('final') || uploads === undefined)
    throw new UsageError('--ask <id> goes with --final');
  const fixed = ['tree', 'screen', 'what', 'words', 'captures', 'followup'].filter((f) =>
    values.has(f),
  );
  if (fixed.length)
    throw new UsageError(
      `--ask builds the final from the pinned draft, which --${fixed.join(', --')} can't change`,
    );
  const fields = { repo: b, ask: one('ask') ?? '', uploads: uploadsIn(uploads) };
  return printMr(field(await act(a, 'mr-final', fields), 'mr'));
};

/**
 * Asks for the approval `spec` on the page and waits for the answer. An app that was restarted meanwhile
 * holds the ask no more and says nothing of it, so it is asked again, for the time left.
 */
async function askPage(
  { a, port, values, one, ask }: Asking,
  spec: object,
  to: `/${string}` = `/api/s/${checked(a)}/asks`,
): Promise<unknown> {
  let minutes = minutesFlag(values);
  let re = one('re');
  let instead: string | undefined;
  for (;;) {
    // With its key it is one ask, however often it is sent.
    const body = { key: newSecret(), ...spec, minutes, re, instead };
    const send = (start?: boolean) => ask(to, body, start);
    const asked = await send().catch((err: unknown) => {
      if (!isAway(err) || err instanceof NoAppError) throw err;
      return persist(send);
    });
    // The one it asks again was answered before the app stopped.
    const known = field(asked, 'result');
    if (known !== undefined) return known;
    const id = text(asked, 'ask');
    const s = text(asked, 's') || a; // a lesson's session is the app's to know
    const until = Date.now() + Number(field(asked, 'left_ms'));
    if (field(asked, 'changed') === true)
      console.error(
        `the commands changed since ask ${text(body, 'instead')}: this one shows them as they are now`,
      );
    console.error(
      `asked on the page: http://localhost:${String(port)}/?s=${s} (ask ${id}); waiting for the answer`,
    );
    for (;;) {
      const said = await persist((start) =>
        ask(`/api/s/${checked(s)}/asks/${id}?wait=${String(WAIT_S)}`, undefined, start),
      ).catch((err: unknown) => {
        if (err instanceof AppError && err.code === CODE.NONE) return null;
        throw err;
      });
      if (said === null) break;
      const result = field(said, 'result');
      if (result !== undefined) return result;
    }
    const left = until - Date.now();
    if (left <= 0) {
      const ts = new Date().toISOString();
      const action = field(asked, 'action');
      return { ask: id, action, answer: 'expired', ts };
    }
    console.error(`the app restarted and holds ask ${id} no more: asking again for the time left`);
    instead = id;
    minutes = left / MS_PER_MINUTE;
    re = undefined; // answered by the first
  }
}

/** Prints how an approval ended; the exit code. */
function printAnswer(result: unknown): number {
  const next = field(result, 'next');
  print(isObject(result) && isString(next) ? { ...result, next: runnable(next) } : result);
  return field(result, 'answer') === 'approve' ? EXIT.OK : EXIT.FAILED;
}

/** The agent's own words of an approval. */
const wordsOf = async ({ b, values, one, textArg }: Asking) => ({
  title: one('title') ?? '',
  detail: values.has('file') || b === '-' ? await textArg(b) : '',
  pins: values.get('pin'),
});
const askUser: Verb = async (call) =>
  printAnswer(await askPage(call, { action: call.one('action') ?? '', ...(await wordsOf(call)) }));

const isRepos = arrayOf(
  isShape<ActionRepo>({
    name: isString,
    path: isString,
    web: isString,
    host: opt((x): x is (typeof HOSTS)[number] => isOneOf(HOSTS, x)),
  }),
);
/** `raw` as the typed actions they are now, looked up in git and on the host. */
async function planned({ a, read }: Asking, raw: () => unknown) {
  const repos = field(await read(a, 'repos'), 'repos');
  if (!isRepos(repos)) throw new Error(`the app did not say where the repos of ${a} are`);
  return planActions(raw(), repos);
}
const askDo: Verb = async (call) => {
  const file = call.one('do') ?? '';
  const actions = await planned(call, () => JSON.parse(readFileSync(file, 'utf8')) as unknown);
  const spec = { do: actions, action: call.one('action'), ...(await wordsOf(call)) };
  return printAnswer(await askPage(call, spec));
};
/** The app says why not, so nothing is planned for what it would not ask again. */
const askAgain: Verb = async (call) => {
  const { a, b, read } = call;
  const old = field(await read(a, `again?ask=${encodeURIComponent(b)}`), 'do');
  const spec = { again: b, ...(old ? { do: await planned(call, () => old) } : {}) };
  return printAnswer(await askPage(call, spec));
};

/** What `tw` says when it is stopped (^C, a kill) while the app works for it. */
async function orStopped<T>(text: string, work: Promise<T>): Promise<T> {
  const stop = (signal: NodeJS.Signals) => {
    console.error(text);
    for (const x of SIGNALS) process.off(x, stop);
    process.kill(process.pid, signal);
  };
  for (const x of SIGNALS) process.on(x, stop);
  try {
    return await work;
  } finally {
    for (const x of SIGNALS) process.off(x, stop);
  }
}
const SIGNALS = ['SIGINT', 'SIGTERM'] as const;

const save: Verb = async ({ a, act }) => {
  const said = await orStopped(
    'tw no longer waits for this save. The app goes on with it, once it had begun: its card on the page says how it ends, and tw store names the last save',
    act(a, 'save', { job: newSecret() }),
  );
  const code = printShown(field(said, 'run'));
  say(texts(said, 'says'));
  return code;
};

const forget: Verb = async ({ a, b, flags, act }) => {
  if (!a || b) throw new UsageError('forget <s>: one session');
  const said = await orStopped(
    `tw forget was stopped, and the app forgets ${a} no more: it stays on this machine, unless the app was removing it just now. Its save may still go to the store`,
    act(a, 'forget', { job: newSecret(), redacted: flags.has('redacted') }),
  );
  const gone = field(said, 'gone');
  print({ ...(isObject(gone) ? gone : {}), back: runnable(text(gone, 'back')) }, 2);
  return EXIT.OK;
};

/** `--repo <name>=<path>` of `tw resume`: a checkout here, which must be there. */
function resumeRepo(arg: string): [string, string] {
  const eq = arg.indexOf('=');
  const path = resolve(arg.slice(eq + 1));
  if (eq <= 0 || !existsSync(path))
    throw new UsageError(`--repo ${arg}: expected <name>=<path> of a folder on this machine`);
  return [arg.slice(0, eq), path];
}

const RESUME_USAGE =
  'resume | resume <s>|<query> [--at <yyyymmdd-hhmmss>] [--repo <name>=<path>]... [--force]';

const resume: Verb = async ({ pos, values, flags, one, port, act, read, way }) => {
  // `tw resume store growth` is one query, as `tw resume "store growth"`.
  const query = pos.slice(1).join(' ').trim();
  if (!query) {
    if (values.size || flags.size) throw new UsageError(RESUME_USAGE);
    print(await read(null, 'saves'), 2);
    return EXIT.OK;
  }
  const at = one('at');
  if (at !== undefined && !/^\d{8}-\d{6}$/.test(at))
    throw new UsageError(`${RESUME_USAGE} (--at: a save's time as tw resume lists it)`);
  const repos = Object.fromEntries((values.get('repo') ?? []).map(resumeRepo));
  const said = await orStopped(
    'tw resume was stopped, and the app goes on with it no more: nothing here is replaced, unless it was putting the session in place just now. A worktree it added stays',
    act(null, 'resume', { job: newSecret(), query, at, repos, force: flags.has('force') }),
  );
  return printResumed(said, port, way);
};

/** Prints what a resume came to: its record, then where the session is and what to do about it. */
function printResumed(said: unknown, port: number, way: Asking['way']): number {
  const none = field(said, 'none');
  if (none !== undefined) {
    print(none, 2);
    return EXIT.FAILED;
  }
  const code = printShown(field(said, 'run'));
  const s = field(said, 's');
  if (!isString(s)) return code;
  console.error(`http://localhost:${String(port)}/?s=${s}`);
  process.stderr.write(withWatch(briefText(said, 'brief'), s, way(s)));
  say(texts(said, 'says'));
  return code;
}

const askId = (id: string): string => {
  if (!RUN_ID.test(id))
    throw new UsageError(`ask id ${JSON.stringify(id)} must match ${String(RUN_ID)}`);
  return id;
};
const cancelAsk: Verb = async ({ b, ask, at }) => {
  const path = at();
  print(await ask(`${path}/asks/${askId(b)}/cancel`, {}));
  return EXIT.OK;
};

const uploadsIn = (json: string): Record<string, string> =>
  mustShape('--uploads', JSON.parse(json), STRING_MAP_SCHEMA);
/** `tw do <s> <ask-id> <the actions in words>`. */
const doVerb: Verb = async ({ a, b, pos, one, ask }) => {
  const [, , , ...said] = pos;
  const file = one('uploads');
  const uploads = file === undefined ? {} : uploadsIn(readFileSync(file, 'utf8'));
  const out = await sendDo(ask, { id: askId(b), s: checked(a), said, uploads });
  const again = out.failed && file !== undefined ? ` --uploads ${shellWord(file)}` : '';
  print({ ...out, next: runnable(out.next + again) }, 2);
  return out.failed ? EXIT.FAILED : EXIT.OK;
};

const VERBS: Readonly<Record<string, Verb>> = {
  'new-session': newSession,
  'new-window': newWindow,
  'split-window': splitWindow,
  send,
  summarize,
  ack,
  progress,
  question,
  decide,
  run,
  ladder,
  deploy,
  red,
  wait,
  repoint,
  'step add': addStep,
  'step confirm': confirmSteps,
  sessions,
  hook,
  watch,
  brief,
  tree,
  render,
  changes,
  guard,
  config,
  store,
  template,
  lessons,
  shot,
  mr,
  'mr --opened': mrOpened,
  'mr --ask': mrApproved,
  ask: askUser,
  'ask --do': askDo,
  'ask --again': askAgain,
  'ask --cancel': cancelAsk,
  do: doVerb,
  save,
  forget,
  resume,
};
/** What the user would answer on the page, and what to do when it can't start: exit 3. */
const NO_PAGE = new Map([
  ['question', 'ask in the terminal'],
  ['lessons propose', 'tw up starts it'],
]);

/** The verb of `call` that asks the app, or undefined: a command of the app's own program (start.ts). */
function verbOf({ pos: [verb = '', a = '', , code], flags, values }: Named) {
  // No request confirms a step: with a code the program does, and says what goes with none.
  if (verb === 'step' && a === 'confirm' && (code !== undefined || values.has('re')))
    return undefined;
  if (verb === 'store' && a === 'set') return undefined;
  const given = [...flags, ...values.keys()].map((f) => `${verb} --${f}`);
  return [`${verb} ${a}`, ...given, verb].map((name) => VERBS[name]).find((x) => x !== undefined);
}
type Named = Pick<Call, 'pos' | 'flags' | 'values'>;
export const asksApp = (call: Named) => verbOf(call) !== undefined;

/**
 * Runs `call` by asking the app, which is started when it is off; its exit code. An answer may say
 * what to do next (`next`: the guard couldn't run), printed last.
 */
export async function askVerb(call: Call): Promise<number> {
  let next: unknown;
  const line = (text: string) => {
    console.error(text);
  };
  const id = conversationOf();
  /** The session this command names first; the conversation is on it from then on. */
  let named: string | undefined;
  let joined = false;
  const join = async () => {
    // Once: meanwhile another command may have named another session.
    if (id === undefined || named === undefined || joined) return;
    try {
      if (!isOn(call.root, named, id)) await bind(call, id, named);
      joined = true;
    } catch {
      // The page's line is for the eyes alone: no command fails for it.
    }
  };
  const ask: Ask = async (path, body, start = true) => {
    const said = await askApp(call, path, body, line).catch((err: unknown) => {
      if (!start || !(err instanceof NoAppError)) throw err;
      try {
        if (!(err instanceof AppOffError)) throw err;
        startApp(call);
      } catch (why) {
        const said = why instanceof Error ? why.message : String(why);
        const other = NO_PAGE.get(call.pos.slice(0, call.pos[0] === 'question' ? 1 : 2).join(' '));
        if (other === undefined) throw why;
        throw new NoAppError(`${said}\nthe page does not answer: ${other}`, EXIT.NOT_NOW);
      }
      return askApp(call, path, body, line);
    });
    if (named === undefined) {
      const s = /^\/api\/s\/([^/]+)\//.exec(path)?.[1] ?? field(said, 's');
      if (isString(s) && SESSION_ID.test(s)) named = s;
      await join();
    }
    if (!isObject(said) || Array.isArray(said)) return said;
    const { next: after, ...rest } = said;
    next = after ?? next;
    return rest;
  };
  const at = (s: string | null) => (s === null ? '/api' : (`/api/s/${checked(s)}` as const));
  const [, a = '', b = ''] = call.pos;
  const code = await verbOf(call)?.({
    ...call,
    a,
    b,
    one: (flag) => call.values.get(flag)?.[0],
    act: (s, name, fields) => ask(`${at(s)}/act`, { do: name, ...fields }),
    ask,
    way: (s) =>
      id !== undefined &&
      (holderOf(call.root, s, id) ?? (isOn(call.root, s, id) && isArmed(call.root, id))),
    join,
    willCome: () => willCome(call, id),
    at: () => at(a),
    read: (s, what) => ask(what === 'store' ? '/api/store' : `${at(s)}/read/${what}`),
  });
  await join(); // a new session is there only now
  if (typeof next === 'string') console.error(next);
  return code ?? EXIT.FAILED;
}

/** Run by the hooks and by `up`, not by anyone: not counted. */
const UNCOUNTED = ['hook', 'serve'];
/** How long each half of telling the app may take: the command has said all it had to. */
const COUNT_MS = 250;
/**
 * Tells the app of a command that ended with another exit code than 0, for `tw lessons`: its verb and
 * the code, never an argument. An app that is off stays off, and nothing here can fail.
 */
export async function countFailed({ root, port }: App, verb: string, exit: number): Promise<void> {
  if (!exit || !port || UNCOUNTED.includes(verb) || readAgentKey(root) === null) return;
  const known = isVerb(verb) ? verb : 'other'; // any other word may be the user's
  const body = { do: 'failed', verb: known, exit };
  await askApp({ root, port, answerMs: COUNT_MS }, '/api/act', body).catch(() => undefined);
}
