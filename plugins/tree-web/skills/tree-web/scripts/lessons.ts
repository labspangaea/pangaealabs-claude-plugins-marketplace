/**
 * `tw lessons`: what past sessions cost the user. Code counts signals in the sessions' own files and
 * compares them with the lessons already known; the agent judges the rest and words a proposal; the
 * user decides on it in the page's bell. Nothing here files an issue or changes a skill.
 *
 * Counted, for every session under <root>, with no clock and no network, so the same sessions give
 * the same counts: the chat's lines, the run records its `chain` lines name, and the approvals'
 * records. A guard record is never opened: no such line names one, and one that a held message
 * names is skipped by its id. A held message counts by its line in the chat alone. A line or a
 * record that can't be read is passed over.
 *
 *   <root>/lessons.json       the known lessons, each with its state (0600; the profile's own)
 *   <root>/.commands.jsonl    {ts, verb, exit} per tw command that failed: no argument, no session
 *   <root>/private-words.txt  the user's list: a line per word or name that must never go public
 */
import {
  appendFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import Joi from './vendor/joi';
import { letterDigest } from './digest';
import { normalize } from './guard';
import { withLock } from './lock';
import { field, isObject, isOneOf, isString } from './narrow';
import { TEXT, mustShape } from './shape';
import { isVerb } from './verbs';
import {
  ACK,
  ASK_STATE,
  CHAT_FILE,
  CHAT_KIND,
  FROM,
  KIB,
  MSG_ID,
  MS_PER_MINUTE,
  RUN_ID,
  SESSION_ID,
  SOURCE,
  isQuestionsPane,
} from './wire';

// ---- the signals ------------------------------------------------------------------------------

interface Cost {
  readonly what: string;
  readonly minutes: number;
}
/**
 * Each signal: what it says, in general words, and the minutes of the user's time one hit is taken
 * to cost. The minutes only rank the signals; nobody measured them here.
 */
const SIGNALS = {
  'approval-expired': { what: 'An approval expired before the user answered it', minutes: 30 },
  'picked-up-late': {
    what: 'A page message waited more than five minutes for the agent',
    minutes: 15,
  },
  'ask-on-page': { what: 'The user had to say that questions belong on the page', minutes: 5 },
  'cannot-see': {
    what: 'The user looked for something on the page and did not find it',
    minutes: 5,
  },
  'asked-back': {
    what: 'A question could not be answered without asking what it means',
    minutes: 5,
  },
  'progress-asked': { what: 'The user had to ask how far the work is', minutes: 3 },
  'message-held': { what: 'The guard held a message of the user', minutes: 3 },
  'merge-reported': { what: 'The user reported a merge by hand', minutes: 2 },
  'no-reply': { what: 'A page message was picked up and never answered', minutes: 2 },
  'refused-text': { what: 'A text of the agent was refused', minutes: 1 },
} as const satisfies Record<string, Cost>;
type Signal = keyof typeof SIGNALS;
/** One hit of a chain that failed at a step (`failed-<chain>-<step>`), and of a refused call (`usage-<verb>`). */
const FAILED_MINUTES = 3;
const USAGE_MINUTES = 1;
/** The user asked for it in so many words: before every counted signal. */
const FEEDBACK_MINUTES = 1000;

/** The chains whose failure is tw's or the agent's; a `run` or a `ladder` fails for the code's sake. */
const OWN_CHAINS = ['collect', 'tree', 'decide', 'deploy', 'save', 'resume'];
const STEP_NAME = /^[a-z][a-z-]{0,20}$/;

/** What the user types, by signal: in the message without what was pasted into it. */
const PHRASES: readonly (readonly [Signal, RegExp])[] = [
  [
    'ask-on-page',
    /\bask\b.{0,40}\b(?:in|on|via|through) (?:the |my )?(?:bell|page)\b|\bnot in (?:the )?terminal\b/,
  ],
  [
    'progress-asked',
    /\bprogress\s*\?|\bany (?:progress|update|news)\b|\bwhat(?:'s| is) (?:the )?(?:progress|status|next)\b|\bwhat next\b|\b(?:is|are) (?:it|this|that|they|you) (?:done|finished|ready)\b|^(?:progress|status|update)[\s.!]*$/,
  ],
  [
    'cannot-see',
    /\b(?:can't|cannot|can not|cant|don't|do not|dont) see\b|\bnot (?:showing|shown|visible)\b|\b(?:window|pane|page|tab) is (?:still )?(?:empty|blank)\b/,
  ],
];
const MERGED = /\bmerged\b/;
const NOT_MERGED =
  /\?|\b(?:not|isn't|once|when|after|if|until|before|unless|to be|get|gets)\b[^.\n]{0,40}\bmerged\b/;
const ASKS_BACK = /\?|\b(?:explain|why|context|unclear|not clear|don't (?:understand|get))\b/;

/** From here a message waited too long, and from here on a missing reply counts. */
const LATE_MINUTES = 5;
const NO_REPLY_MINUTES = 30;

type Line = Record<string, unknown>;
interface Hit {
  id: string;
  /** The session; '' for a command. */
  s: string;
  ts: number;
}

/** A page message as typed: no pasted pane lines, fenced or announced, and one kind of apostrophe. */
const typed = (text: string) =>
  text
    .replace(/^From window .*$/gm, '')
    .replace(/```[\s\S]*?(?:```|$)/g, '')
    .replaceAll('’', "'")
    .trim();
const timeOf = (e: unknown) => {
  const ts = field(e, 'ts');
  return typeof ts === 'string' ? Date.parse(ts) : NaN;
};

/** The JSON objects of a `.jsonl` file, each with a time; a line half-written or damaged is left out. */
function linesOf(file: string): Line[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .flatMap((l) => {
      try {
        const e: unknown = JSON.parse(l);
        return isObject(e) && Number.isFinite(timeOf(e)) ? [e] : [];
      } catch {
        return [];
      }
    });
}

/** A record's JSON, or undefined when it is missing, damaged or being written. */
function recordAt(...path: string[]): unknown {
  try {
    return JSON.parse(readFileSync(join(...path), 'utf8'));
  } catch {
    return undefined;
  }
}

/** The step a failed chain stopped at, for a run record that says it failed. */
function failedAt(run: unknown): { chain: string; step: string; note: string } | undefined {
  const chain = field(run, 'chain');
  const steps = field(run, 'steps');
  if (field(run, 'ok') !== false || typeof chain !== 'string' || !Array.isArray(steps)) return;
  const last: unknown = steps.find((x) => field(x, 'ok') === false);
  const step = field(last, 'name');
  if (typeof step !== 'string' || !STEP_NAME.test(step)) return;
  return { chain, step, note: String(field(last, 'note') ?? '') };
}

/** The ids of the guard records the held lines of a chat name: never opened. */
const heldRuns = (lines: readonly Line[]) =>
  new Set(lines.filter((e) => e.kind === CHAT_KIND.HELD).map((e) => e.run));

/** The records of the runs that a chat's cards show, in order, without those of held messages. */
function* cardsOf(root: string, s: string, lines: readonly Line[]) {
  const held = heldRuns(lines);
  for (const e of lines) {
    if (e.from !== FROM.CHAIN || e.kind !== CHAT_KIND.RUN || held.has(e.run)) continue;
    if (typeof e.run !== 'string' || !RUN_ID.test(e.run)) continue;
    yield { ts: timeOf(e), run: recordAt(root, s, 'runs', `${e.run}.json`) };
  }
}

/** What message `e` says by its words. */
function saidIn(e: Line): Signal[] {
  if (e.kind === CHAT_KIND.HELD) return ['message-held'];
  if (e.kind === CHAT_KIND.DECISION && isString(e.other))
    return ASKS_BACK.test(typed(e.other).toLowerCase()) ? ['asked-back'] : [];
  if (e.kind !== CHAT_KIND.TEXT || !isString(e.text)) return [];
  const text = typed(e.text).toLowerCase();
  const found = PHRASES.filter(([, re]) => re.test(text)).map(([id]) => id);
  return MERGED.test(text) && !NOT_MERGED.test(text) ? [...found, 'merge-reported'] : found;
}

interface Handled {
  first: number;
  answered: boolean;
}

/** When Claude first took each message, and whether it was answered. */
function handledIn(lines: readonly Line[]): Map<string, Handled> {
  const seen = new Map<string, Handled>();
  for (const e of lines) {
    if (e.from !== FROM.CLAUDE || typeof e.re !== 'string') continue;
    const at = seen.get(e.re) ?? { first: timeOf(e), answered: false };
    if (e.kind !== CHAT_KIND.ACK || e.state === ACK.DONE) at.answered = true;
    seen.set(e.re, at);
  }
  return seen;
}

/** What message `e` cost by how it was handled; `end` stands in for the clock. */
function waitedFor(e: Line, took: Handled | undefined, end: number): Signal[] {
  if (e.kind !== CHAT_KIND.TEXT && !isString(e.other)) return [];
  const minutes = (until: number) => (until - timeOf(e)) / MS_PER_MINUTE;
  const found: Signal[] = minutes(took?.first ?? end) > LATE_MINUTES ? ['picked-up-late'] : [];
  if (took && !took.answered && minutes(end) > NO_REPLY_MINUTES) found.push('no-reply');
  return found;
}

/** Whether the approval that chat line `e` asked for ran out with no answer. */
function ranOut(root: string, s: string, e: Line, end: number): boolean {
  const id = String(e.ask);
  if (e.from !== FROM.CLAUDE || e.kind !== CHAT_KIND.ASK || !RUN_ID.test(id)) return false;
  const ask = recordAt(root, s, 'asks', `${id}.json`);
  const state = field(ask, 'state');
  const over = Date.parse(String(field(ask, 'expires'))) < end;
  return state === ASK_STATE.EXPIRED || (state === ASK_STATE.PENDING && over);
}

/** Every hit in session `s`. Its last line stands in for the clock. */
function hitsIn(root: string, s: string, lines: readonly Line[]): Hit[] {
  const end = lines.reduce((t, e) => Math.max(t, timeOf(e)), 0);
  const handled = handledIn(lines);
  const said = lines.flatMap((e): Hit[] => {
    const hit = (id: string) => ({ id, s, ts: timeOf(e) });
    if (ranOut(root, s, e, end)) return [hit('approval-expired')];
    if (e.from !== FROM.USER || e.source !== SOURCE.PAGE || !isString(e.id)) return [];
    return [...saidIn(e), ...waitedFor(e, handled.get(e.id), end)].map(hit);
  });
  const failed = [...cardsOf(root, s, lines)].flatMap(({ ts, run }): Hit[] => {
    const at = failedAt(run);
    return at && OWN_CHAINS.includes(at.chain)
      ? [{ id: `failed-${at.chain}-${at.step}`, s, ts }]
      : [];
  });
  return [...said, ...failed];
}

// ---- the log of commands ----------------------------------------------------------------------

const COMMANDS = '.commands.jsonl';
/** The log's size at which it starts again; the one before it is kept, and counted. */
const LOG_BYTES = KIB * KIB;
const OWNER_ONLY = 0o600;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;
/** Run by the hooks and by `up`, not by anyone: not logged. */
const UNLOGGED = ['hook', 'serve'];

/**
 * One line for a command that ended with another exit code than 0, the only ones counted (so
 * `tw brief` writes nothing). It never stops a command.
 */
export function logCommand(root: string, verb: string, exit: number): void {
  if (exit === 0 || UNLOGGED.includes(verb) || !existsSync(root)) return;
  const file = join(root, COMMANDS);
  const known = isVerb(verb) ? verb : 'other'; // any other word may be the user's
  try {
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > LOG_BYTES)
      renameSync(file, `${file}.1`);
    const line = JSON.stringify({ ts: new Date().toISOString(), verb: known, exit });
    appendFileSync(file, `${line}\n`, { mode: OWNER_ONLY });
  } catch {
    // a full disk or a folder that can't be written: the command's own result stands
  }
}

function commandHits(root: string): Hit[] {
  return [`${COMMANDS}.1`, COMMANDS].flatMap((name) => {
    const file = join(root, name);
    if (!existsSync(file)) return [];
    return linesOf(file).flatMap((e) => {
      const at = { s: '', ts: timeOf(e) };
      if (e.exit === EXIT_USAGE) return [{ id: `usage-${String(e.verb)}`, ...at }];
      const text = e.verb === 'send' || e.verb === 'summarize';
      return e.exit === EXIT_FAILED && text ? [{ id: 'refused-text', ...at }] : [];
    });
  });
}

// ---- the known lessons ------------------------------------------------------------------------

/** `open`: may be proposed. `accepted`: File it was picked. `later`: until its count has doubled. */
const STATE = {
  OPEN: 'open',
  PROPOSED: 'proposed',
  ACCEPTED: 'accepted',
  FILED: 'filed',
  FIXED: 'fixed',
  LATER: 'later',
  DECLINED: 'declined',
} as const;
type State = (typeof STATE)[keyof typeof STATE];
/** What `tw lessons set` takes; the other two come from the bell alone. */
export const SET_STATES = [
  STATE.OPEN,
  STATE.LATER,
  STATE.DECLINED,
  STATE.FILED,
  STATE.FIXED,
] as const;
/** The answers to a proposal, as the options of its question. */
export const ANSWERS = { FILE: 'a', LATER: 'b', NEVER: 'c' } as const;

/** One message kept as feedback. */
interface Said {
  s: string;
  msg: string;
  ts: string;
  text: string;
  window?: string;
  /** The last chain that had failed in the session by then. */
  error?: { chain: string; step: string; note: string };
}
interface Lesson {
  id: string;
  state: State;
  /** When the state was set. */
  at: string;
  /** The count at that moment: what `later` must double. */
  seen: number;
  /** It was fixed at this time, and has come back since. */
  fixed_at?: string;
  said?: Said[];
  /** Its proposal: the session and the question that ask about it, and the text's pane. */
  s?: string;
  q?: string;
  pane?: string;
  digest?: string;
}
interface Book {
  /** Whether the sessions were counted before: the first count proposes a few and parks the rest. */
  counted?: boolean;
  lessons: Lesson[];
}

const BOOK_SCHEMA = Joi.object<Book>({
  counted: Joi.boolean(),
  lessons: Joi.array()
    .items(
      Joi.object<Lesson>({
        id: TEXT.required(),
        state: Joi.valid(...Object.values(STATE)).required(),
        at: TEXT.required(),
        seen: Joi.number().required(),
        fixed_at: TEXT,
        said: Joi.array().items(
          Joi.object({
            s: TEXT.required(),
            msg: TEXT.required(),
            ts: TEXT.required(),
            text: TEXT.required(),
            window: TEXT,
            error: Joi.object({ chain: TEXT, step: TEXT, note: TEXT }),
          }),
        ),
        s: TEXT,
        q: TEXT,
        pane: TEXT,
        digest: TEXT,
      }),
    )
    .required(),
});

const bookFile = (root: string) => join(root, 'lessons.json');

/** The known lessons; a damaged file throws by name: without it, declined ones would come back. */
function readBook(root: string): Book {
  const file = bookFile(root);
  if (!existsSync(file)) return { lessons: [] };
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`${file} is not JSON (${String(err)}): fix it, or move it away`, {
      cause: err,
    });
  }
  return mustShape(file, value, BOOK_SCHEMA);
}

/** Changes the known lessons under their lock; `fn` gets them with the bell's answers read. */
function inBook<T>(root: string, fn: (book: Book) => T): T {
  return withLock(root, '.lessons', () => {
    const book = answered(root, readBook(root));
    const result = fn(book);
    const tmp = `${bookFile(root)}.tmp`;
    rmSync(tmp, { force: true }); // a crash's leftover would keep its own mode
    writeFileSync(tmp, `${JSON.stringify(book, null, 2)}\n`, { mode: OWNER_ONLY });
    renameSync(tmp, bookFile(root));
    return result;
  });
}

const now = () => new Date().toISOString();
const isClosed = (root: string, s: string) =>
  field(recordAt(root, s, 'session.json'), 'closed') !== undefined;

/** The option picked for question `q` of session `s`; undefined while nobody has answered. */
function answerIn(root: string, s: string, q: string): string | undefined {
  const dir = join(root, s);
  const windows = existsSync(dir) ? readdirSync(dir).filter((w) => /^\d+-questions$/.test(w)) : [];
  for (const w of windows)
    for (const p of readdirSync(join(dir, w)).filter((f) => isQuestionsPane(`${w}/${f}`))) {
      const list = field(recordAt(dir, w, p), 'questions');
      const answer = Array.isArray(list)
        ? field(
            list.find((x) => field(x, 'id') === q),
            'answer',
          )
        : undefined;
      if (typeof answer === 'string') return answer;
    }
  return undefined;
}

/** `book` with each proposal's answer from the bell; one that nobody can answer now is open again. */
function answered(root: string, book: Book): Book {
  for (const x of book.lessons) {
    if (x.state !== STATE.PROPOSED || x.s === undefined || x.q === undefined) continue;
    const answer = answerIn(root, x.s, x.q);
    if (answer === undefined) {
      if (!existsSync(join(root, x.s)) || isClosed(root, x.s)) x.state = STATE.OPEN;
    } else if (answer === ANSWERS.FILE) x.state = STATE.ACCEPTED;
    else x.state = answer === ANSWERS.NEVER ? STATE.DECLINED : STATE.LATER;
  }
  return book;
}

// ---- the count, compared with what is known ---------------------------------------------------

/** The most proposals at a time, waiting ones included, and the hits that make a signal one. */
const MAX_PROPOSALS = 3;
const MIN_HITS = 3;
const DOUBLED = 2;

interface Count {
  id: string;
  count: number;
  sessions: number;
  state: State | 'new';
  /** What it is taken to have cost, by the table above. */
  minutes: number;
}
interface Proposal extends Omit<Count, 'state'> {
  what: string;
  /** It was fixed, and these came after. */
  returned?: true;
  /** Feedback: what was typed, and where. */
  text?: string;
  window?: string;
  error?: Said['error'];
}
export interface Report {
  sessions: number;
  /** Sessions whose chat could not be read. */
  unreadable: number;
  propose: Proposal[];
  /** Proposals the user has not answered yet. */
  waiting: { id: string; s: string }[];
  /** File it was picked, and no issue was reported filed. */
  to_file: string[];
  /** How many more could be proposed once these are answered. */
  more: number;
  counts: Count[];
}

const signalOf = (id: string): Cost => {
  const known = Object.entries(SIGNALS).find(([key]) => key === id);
  if (known) return known[1];
  const [, chain, step] = /^failed-([a-z]+)-(.+)$/.exec(id) ?? [];
  if (chain !== undefined && step !== undefined)
    return { what: `The ${chain} chain failed at its ${step} step`, minutes: FAILED_MINUTES };
  const [, verb] = /^usage-(.+)$/.exec(id) ?? [];
  if (verb !== undefined)
    return { what: `tw ${verb} was called in a way it refuses`, minutes: USAGE_MINUTES };
  return { what: 'Feedback typed on the page', minutes: FEEDBACK_MINUTES };
};

/** Every hit under <root>, by signal, with how many sessions were read. */
function countAll(root: string) {
  let sessions = 0;
  let unreadable = 0;
  const hits = commandHits(root);
  for (const { s, lines } of chatsOf(root)) {
    if (!lines) unreadable++;
    else {
      sessions++;
      hits.push(...hitsIn(root, s, lines));
    }
  }
  return { sessions, unreadable, found: Map.groupBy(hits, (h) => h.id) };
}

/** Each session's chat, by id; `lines` is undefined when it can't be read. */
function* chatsOf(root: string): Generator<{ s: string; lines: Line[] | undefined }> {
  const dirs = existsSync(root) ? readdirSync(root, { withFileTypes: true }) : [];
  const ids = dirs.filter((d) => d.isDirectory() && SESSION_ID.test(d.name)).map((d) => d.name);
  for (const s of ids.sort()) {
    const file = join(root, s, CHAT_FILE);
    if (!existsSync(file)) continue;
    let lines: Line[] | undefined;
    try {
      lines = linesOf(file);
    } catch {
      lines = undefined;
    }
    yield { s, lines };
  }
}

/** The hits of lesson `x`: after its fix when it had one, else all. */
function hitsOf(x: Lesson, found: ReadonlyMap<string, Hit[]>): Hit[] {
  const all =
    x.said?.map((m) => ({ id: x.id, s: m.s, ts: Date.parse(m.ts) })) ?? found.get(x.id) ?? [];
  const fixed = x.state === STATE.FIXED ? x.at : x.fixed_at;
  return fixed === undefined ? all : all.filter((h) => h.ts > Date.parse(fixed));
}

const countOf = (id: string, state: Count['state'], hits: readonly Hit[]): Count => ({
  id,
  count: hits.length,
  sessions: new Set(hits.map((h) => h.s).filter(Boolean)).size,
  state,
  minutes: hits.length * signalOf(id).minutes,
});

/** Brings `book` up to date with the count, and says what is worth proposing now. */
function compare(root: string, book: Book): Report {
  const { sessions, unreadable, found } = countAll(root);
  for (const x of book.lessons) {
    const count = hitsOf(x, found).length;
    if (x.state === STATE.FIXED && count > 0) {
      x.fixed_at = x.at;
      x.state = STATE.OPEN;
    } else if (x.state === STATE.LATER && count >= Math.max(1, x.seen) * DOUBLED)
      x.state = STATE.OPEN;
  }
  const known = new Map(book.lessons.map((x) => [x.id, x]));
  const counts = [
    ...book.lessons.map((x) => countOf(x.id, x.state, hitsOf(x, found))),
    ...[...found].filter(([id]) => !known.has(id)).map(([id, hits]) => countOf(id, 'new', hits)),
  ].sort((a, b) => b.minutes - a.minutes || (a.id < b.id ? -1 : 1));
  const ready = counts.filter(
    (c) => (c.state === STATE.OPEN && c.count > 0) || (c.state === 'new' && c.count >= MIN_HITS),
  );
  const waiting = book.lessons.filter((x) => x.state === STATE.PROPOSED);
  const chosen = ready.slice(0, Math.max(0, MAX_PROPOSALS - waiting.length));
  for (const c of ready.filter((x) => x.state === 'new')) {
    const offered = chosen.includes(c);
    if (!offered && book.counted) continue; // proposed once there is room
    c.state = offered ? STATE.OPEN : STATE.LATER;
    book.lessons.push({ id: c.id, state: c.state, at: now(), seen: c.count });
  }
  book.counted = true;
  return {
    sessions,
    unreadable,
    propose: chosen.map(({ state: _state, ...c }) => {
      const x = known.get(c.id);
      const last = x?.said?.at(-1);
      return {
        ...c,
        what: signalOf(c.id).what,
        ...(x?.fixed_at === undefined ? {} : { returned: true as const }),
        ...(last ? { text: last.text } : {}),
        ...(last?.window === undefined ? {} : { window: last.window }),
        ...(last?.error ? { error: last.error } : {}),
      };
    }),
    waiting: waiting.map((x) => ({ id: x.id, s: x.s ?? '' })),
    to_file: book.lessons.filter((x) => x.state === STATE.ACCEPTED).map((x) => x.id),
    more: ready.filter((c) => !chosen.includes(c) && c.state !== STATE.LATER).length,
    counts,
  };
}

/** `tw lessons`: counts every session, compares, and says what to propose. */
export const runLessons = (root: string): Report => inBook(root, (book) => compare(root, book));

// ---- one lesson: kept, set, proposed, filed ---------------------------------------------------

const lessonOf = (book: Book, id: string): Lesson => {
  const x = book.lessons.find((l) => l.id === id);
  if (!x) throw new Error(`no lesson ${id} (tw lessons lists them)`);
  return x;
};

/** `tw lessons set <id> <state>`: what the user said of a lesson, or what became of it. */
export function setLesson(root: string, id: string, state: (typeof SET_STATES)[number]): Count {
  return inBook(root, (book) => {
    const { found } = countAll(root);
    if (!book.lessons.some((x) => x.id === id) && found.has(id))
      book.lessons.push({ id, state: STATE.OPEN, at: now(), seen: 0 });
    const x = lessonOf(book, id);
    if (state === STATE.FIXED) delete x.fixed_at;
    const count = countOf(id, state, hitsOf(x, found));
    Object.assign(x, { state, at: now(), seen: count.count });
    return count;
  });
}

const MAX_SAID = 2000;
const PASTED_FROM = /^From window .*\(([a-z0-9-]+:\d+\.[\w-]+)\):?\s*$/m;

/**
 * `tw lessons add`: page message `line` of session `s` as a lesson of its own, or one more hit of
 * lesson `as`, with the pane it quotes and the last chain that had failed by then. `added` is false
 * when the message is kept already.
 */
export function addFeedback(root: string, s: string, line: Line, as?: string) {
  const text = isString(line.text) ? line.text : isString(line.other) ? line.other : '';
  const msg = String(line.id);
  if (!text || !MSG_ID.test(msg)) throw new Error(`${msg} has no text to keep`);
  const ts = timeOf(line);
  const failed = [...cardsOf(root, s, linesOf(join(root, s, CHAT_FILE)))]
    .filter((c) => c.ts <= ts)
    .flatMap((c) => failedAt(c.run) ?? []);
  const error = failed.at(-1);
  const pane = PASTED_FROM.exec(text)?.[1] ?? field(line.quote, 'pane');
  const said: Said = {
    s,
    msg,
    ts: String(line.ts),
    text: (typed(text) || text).slice(0, MAX_SAID),
    ...(isString(pane) ? { window: pane } : {}),
    ...(error ? { error: { ...error, note: error.note.slice(0, MAX_SAID) } } : {}),
  };
  return inBook(root, (book) => {
    const kept = book.lessons.find((x) => x.said?.some((m) => m.s === s && m.msg === msg));
    const x: Lesson =
      kept ??
      (as === undefined
        ? { id: `feedback-${msg.slice(2)}`, state: STATE.OPEN, at: now(), seen: 0, said: [] }
        : lessonOf(book, as));
    if (!x.said) throw new Error(`${x.id} is counted by code: --as takes a feedback lesson`);
    if (!kept) x.said.push(said);
    if (!book.lessons.includes(x)) book.lessons.push(x);
    return { lesson: { id: x.id, count: x.said.length, state: x.state }, added: !kept };
  });
}

/** Throws unless lesson `id` may be proposed now. */
export function mayPropose(root: string, id: string): Count {
  const book = answered(root, readBook(root));
  const x = lessonOf(book, id);
  if (x.state !== STATE.OPEN)
    throw new Error(
      `${id} is ${x.state}: only an open lesson is proposed (when the user wants it after all: tw lessons set ${id} open)`,
    );
  if (book.lessons.filter((l) => l.state === STATE.PROPOSED).length >= MAX_PROPOSALS)
    throw new Error(`${String(MAX_PROPOSALS)} proposals wait for the user already`);
  return countOf(id, x.state, hitsOf(x, countAll(root).found));
}

/** Lesson `id` now waits in the bell: question `q` of session `s`, on the text in `pane`. */
export function proposed(
  root: string,
  id: string,
  at: { s: string; q: string; pane: string; text: string },
): void {
  inBook(root, (book) => {
    const x = lessonOf(book, id);
    const { s, q, pane } = at;
    Object.assign(x, { s, q, pane, digest: letterDigest(at.text) });
    Object.assign(x, { state: STATE.PROPOSED, at: now() });
  });
}

/** The session and the pane of a lesson the user said File it to, with the text as it was then. */
export function toFile(root: string, id: string): { s: string; pane: string; text: string } {
  const { s, pane, state, digest } = lessonOf(answered(root, readBook(root)), id);
  if (state !== STATE.ACCEPTED || s === undefined || pane === undefined)
    throw new Error(`${id} is ${state}: only one the user said "File it" to is filed`);
  const text = readFileSync(join(root, s, pane), 'utf8');
  if (letterDigest(text) !== digest)
    throw new Error(
      `the text in ${pane} changed since the user read it: tw lessons set ${id} open, then propose it again`,
    );
  return { s, pane, text };
}

// ---- text that could become public ------------------------------------------------------------

const WORDS_FILE = 'private-words.txt';
/** So many words in a row, the same as in a page message, are a quote. */
const QUOTE_WORDS = 5;

/** One spelling for comparing: the guard's normalized characters, small letters, single spaces. */
const flat = (text: string) =>
  normalize(text)
    .text.toLowerCase()
    .replace(/[\s_-]+/g, ' ')
    .trim();
const wordsOf = (text: string) => flat(text).match(/[\p{L}\p{N}']+/gu) ?? [];
function runsOfWords(text: string): string[] {
  const words = wordsOf(text);
  return words.slice(QUOTE_WORDS - 1).map((_, i) => words.slice(i, i + QUOTE_WORDS).join(' '));
}

/** The user's private words, with their line in the file; none without one, a throw when unreadable. */
function privateWords(root: string): { line: number; word: string }[] {
  const file = join(root, WORDS_FILE);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((l, i) => ({ line: i + 1, word: l.trim().startsWith('#') ? '' : flat(l) }))
    .filter((x) => x.word !== '');
}

/** The hosts and project paths of the repos of session `s`. */
function repoNames(root: string, s: string): string[] {
  const repos = field(recordAt(root, s, 'session.json'), 'repos');
  return (Array.isArray(repos) ? repos : []).flatMap((r) => {
    const web = String(field(r, 'web'));
    if (!URL.canParse(web)) return [];
    const { host, pathname } = new URL(web);
    return [host, pathname.replace(/^\/+|\/+$/g, '')].filter(Boolean);
  });
}

/**
 * Why `text` may not become public, by kind (never the word itself), and how many private words it
 * was checked against. The guard comes on top of this.
 */
export function whyPrivate(root: string, text: string): { problems: string[]; words: number } {
  const listed = privateWords(root);
  const said = flat(text);
  const problems = listed
    .filter((x) => said.includes(x.word))
    .map((x) => `it has the word of ${WORDS_FILE} line ${String(x.line)}`);
  const own = new Set(runsOfWords(text));
  const names = { session: false, repo: false, quote: false };
  for (const { s, lines } of chatsOf(root)) {
    // A plain word as an id (`search`) says nothing about a session.
    if (/[\d-]/.test(s) && ` ${wordsOf(text).join(' ')} `.includes(` ${wordsOf(s).join(' ')} `))
      names.session = true;
    if (repoNames(root, s).some((n) => said.includes(flat(n)))) names.repo = true;
    names.quote ||= (lines ?? []).some(
      (e) =>
        e.from === FROM.USER &&
        [e.text, e.other].some((t) => isString(t) && runsOfWords(typed(t)).some((r) => own.has(r))),
    );
  }
  if (names.session) problems.push('it names a session');
  if (names.repo) problems.push('it names the host or the project of a repo');
  if (names.quote)
    problems.push(`it quotes a page message (${String(QUOTE_WORDS)} words in a row)`);
  if (/\d{8}-\d{6}-[0-9a-f]{4}/.test(text)) problems.push('it has the id of a message or a run');
  if (/[\w./-]+#\d+/.test(text)) problems.push('it names an issue');
  if (text.includes(homedir())) problems.push('it has the path of the home folder');
  return { problems, words: listed.length };
}

// ---- what tw watch adds -----------------------------------------------------------------------

const ASKS_TO_KEEP =
  /\b(?:add|file|log|note|record|save|keep|take)\b[^.?!\n]{0,40}\bas (?:an? )?(?:feedback|lesson)\b/i;
const REFUSED_BEFORE = /\b(?:don't|do not|never|not)\b[^.?!\n]*$/i;
const FEEDBACK_LINE = /^\s*feedback\s*:\s*\S/im;

function asksToKeep(text: string): boolean {
  const said = typed(text);
  const m = ASKS_TO_KEEP.exec(said);
  return FEEDBACK_LINE.test(said) || (!!m && !REFUSED_BEFORE.test(said.slice(0, m.index)));
}

/**
 * The next command for page line `e` of session `s`, when it is about a lesson: a message that asks
 * to be kept as feedback, File it picked for a proposal, or a close with something to propose.
 */
export function lessonHint(root: string, s: string, e: Line): { next?: string } {
  if (e.from !== FROM.USER || e.source !== SOURCE.PAGE) return {};
  try {
    if (e.kind === CHAT_KIND.TEXT && isString(e.text) && asksToKeep(e.text))
      return { next: `tw lessons add ${s} --from ${String(e.id)}` };
    if (e.kind === CHAT_KIND.CLOSE)
      return compare(root, answered(root, readBook(root))).propose.length
        ? { next: 'tw lessons' }
        : {};
    if (e.kind !== CHAT_KIND.DECISION || e.option !== ANSWERS.FILE || !isString(e.pane)) return {};
    if (!isQuestionsPane(e.pane)) return {};
    const x = readBook(root).lessons.find((l) => l.s === s && l.q === e.q);
    return x ? { next: `tw lessons file ${x.id}` } : {};
  } catch {
    return {}; // a damaged lessons.json: `tw lessons` names it, the watch goes on
  }
}

/** `value` as a state `tw lessons set` takes. */
export const isSetState = (value: unknown): value is (typeof SET_STATES)[number] =>
  isOneOf(SET_STATES, value);
