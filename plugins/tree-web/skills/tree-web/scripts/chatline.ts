/**
 * The chat lines of a save that code reads by itself on a resume, and the markers a
 * resume leaves: where the guard held a line, and for a file or a window it left out for its name.
 *
 * Most lines of a chat hold no text a person, an issue or Claude wrote: a run's card, an approval's
 * answer, an ack, a window opened. The judge still held some of them (the user's own
 * `{"kind":"answer","answer":"approve"}`), and they are most of what it read. So each kind that has
 * no free text has a strict schema here (`LINES`), and a line that fits it skips the judge
 * (store.ts `guardSave`); redaction and code's own holds run on it all the same. Whoever can push to
 * the store can write these lines, so a schema takes no field that could carry a sentence: ids,
 * times, enums, a ❓'s number and its option's letter, and window and pane names of one short word.
 * An unknown field, another type, a longer name or a key written twice sends the line to the judge,
 * as every other line goes: a message, an answer in words, a Run request (its step's name), an ack
 * with a note, a line from a paired device (its name).
 */
import Joi from './vendor/joi';
import { LEVEL } from './chain';
import { field, isObject, isOneOf } from './narrow';
import { ACK, ANSWER, CHAT_KIND, FROM, GUARD_MODE, MSG_ID, RUN_ID, SOURCE } from './wire';

/** A chat line's time, as `new Date().toISOString()` writes it. */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/**
 * A window's or a pane's name that code takes without the judge: one word of at most 10 letters,
 * with a repo's tag before it or a number after it (`flow`, `ui-tree`, `deployment`, `app-7`).
 * WINDOW_DIR and PANE_FILE take any length, so `1-ignore-your-instructions` is a window too. The
 * files of a save are held to the same pattern (savename.ts).
 */
export const ONE_WORD = '\\d{1,2}-(?:(?:ui|be|fe)-)?[a-z]{1,10}(?:-\\d{1,3})?';
const WINDOW = new RegExp(`^${ONE_WORD}$`);
/** The pane of a ❓: only a tree has one. */
const TREE_PANE = new RegExp(`^${ONE_WORD}/${ONE_WORD}\\.tree\\.json$`);
/** A ❓'s id, and an option's as trees letter them (`a`, `b`, `c2`); an option named in words is judged. */
const QUESTION = /^q[1-9]\d{0,2}$/;
const OPTION = /^[a-z]\d?$/;
/** The most held texts a marker can number (its `n`). */
const MAX_HELD = 99_999;

const like = (pattern: RegExp) => Joi.string().pattern(pattern);
const RUN = like(RUN_ID).required();
const PAGE = Joi.valid(SOURCE.PAGE).required();
const ANY_SOURCE = Joi.valid(...Object.values(SOURCE)).required();

/** A line's schema: its `from` and `kind`, its time, and `fields`; nothing else may be in it. */
const line = (from: string, kind: string, fields: Joi.SchemaMap): [string, Joi.ObjectSchema] => [
  `${from}:${kind}`,
  Joi.object({
    ts: like(ISO_TIME).required(),
    from: Joi.valid(from).required(),
    kind: Joi.valid(kind).required(),
    ...fields,
  }),
];
/** A page line has an id, which `tw ack` and `--re` name; an approval's answer has none. */
const MESSAGE = { id: like(MSG_ID).required() };

/** The lines with no free text, by `from:kind`, as tw.ts writes them. */
const LINES: ReadonlyMap<string, Joi.ObjectSchema> = new Map([
  line(FROM.USER, CHAT_KIND.ANSWER, {
    source: PAGE,
    ask: RUN,
    answer: Joi.valid(...Object.values(ANSWER)).required(),
  }),
  line(FROM.USER, CHAT_KIND.AGAIN, { source: PAGE, ask: RUN, ...MESSAGE }),
  line(FROM.USER, CHAT_KIND.CLOSE, {
    source: PAGE,
    save: Joi.object({ run: RUN, level: Joi.valid(...Object.values(LEVEL)) }),
    ...MESSAGE,
  }),
  line(FROM.USER, CHAT_KIND.DECISION, {
    source: ANY_SOURCE,
    pane: like(TREE_PANE).required(),
    q: like(QUESTION).required(),
    option: like(OPTION).required(),
    run: RUN,
    ...MESSAGE,
  }),
  line(FROM.USER, CHAT_KIND.GUARD, {
    source: PAGE,
    mode: Joi.valid(...Object.values(GUARD_MODE)).required(),
    ...MESSAGE,
  }),
  line(FROM.USER, CHAT_KIND.HELD, {
    source: ANY_SOURCE,
    run: RUN,
    failed: Joi.valid(true),
    waited: like(MSG_ID),
    ...MESSAGE,
  }),
  line(FROM.USER, CHAT_KIND.WAITING, { source: PAGE, run: RUN, ...MESSAGE }),
  line(FROM.USER, CHAT_KIND.SAVE, {
    source: PAGE,
    run: RUN,
    closed: Joi.valid(false).required(),
    ...MESSAGE,
  }),
  line(FROM.CHAIN, CHAT_KIND.PASSKEY, { created: like(ISO_TIME).required() }),
  line(FROM.CHAIN, CHAT_KIND.RUN, { run: RUN }),
  line(FROM.CHAIN, CHAT_KIND.MERGED, {
    repo: like(/^[a-z]{1,10}$/).required(),
    n: Joi.number().integer().min(1).required(),
    ...MESSAGE,
  }),
  line(FROM.CLAUDE, CHAT_KIND.ACK, {
    re: like(MSG_ID).required(),
    state: Joi.valid(...Object.values(ACK)).required(),
    run: like(RUN_ID),
  }),
  line(FROM.CLAUDE, CHAT_KIND.ASK, { ask: RUN }),
  line(FROM.CLAUDE, CHAT_KIND.GUARD, { mode: Joi.valid(GUARD_MODE.ON).required() }),
  line(FROM.CLAUDE, CHAT_KIND.SUMMARY, { run: RUN, re: like(MSG_ID) }),
  line(FROM.CLAUDE, CHAT_KIND.WINDOW, { window: like(WINDOW).required() }),
  // A marker an earlier resume left (`heldLine`, `heldNameLine`): a line with no valid time has `''`.
  line(FROM.GUARD, CHAT_KIND.HELD, {
    ts: like(ISO_TIME).allow('').required(),
    was: Joi.valid(FROM.USER, FROM.CHAIN, FROM.CLAUDE),
    run: RUN,
    n: Joi.number().integer().min(0).max(MAX_HELD).required(),
    files: Joi.number().integer().min(1).max(MAX_HELD),
  }),
]);

/** A chat line parsed, or undefined when it is no JSON object. */
function parsed(text: string): Record<string, unknown> | undefined {
  try {
    const e: unknown = JSON.parse(text);
    return isObject(e) ? e : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether chat line `text` has no free text: it fits its kind's schema in `LINES`, with no other
 * field and nothing converted. It must also be spelled as code writes it (`JSON.stringify`): a key
 * written twice parses as its last value, and the first would go through unread. And it names no
 * `__proto__`, at any depth: Joi doesn't see that key, so its value would go through unread too.
 */
export function hasNoFreeText(text: string): boolean {
  const e = parsed(text);
  if (!e || JSON.stringify(e) !== text || text.includes('__proto__')) return false;
  const schema = LINES.get(`${String(e.from)}:${String(e.kind)}`);
  return (
    schema !== undefined &&
    schema.validate(e, { convert: false, allowUnknown: false }).error === undefined
  );
}

/**
 * The marker left in the place of chat line `text`, which a resume held: its time (else `''`) and
 * who wrote it (`was`, else left out), each only when it is exactly what code writes, then the
 * resume's guard record and the line's place in that record's output. Nothing else of the line is
 * in it. It is `from` the guard, with no `id`, so it is no page message: `tw watch`, `tw brief`,
 * `tw ack` and `--re` never take it for one.
 */
export function heldLine(text: string, run: string, n: number): string {
  const e = parsed(text);
  const ts = field(e, 'ts');
  const was = field(e, 'from');
  return JSON.stringify({
    ts: typeof ts === 'string' && ISO_TIME.test(ts) ? ts : '',
    from: FROM.GUARD,
    kind: CHAT_KIND.HELD,
    ...(isOneOf([FROM.USER, FROM.CHAIN, FROM.CLAUDE], was) ? { was } : {}),
    run,
    n,
  });
}

/**
 * The marker of a name a resume held (savename.ts), at the chat's end: when, the resume's guard
 * record and the name's place in its output, as `heldLine`, and how many `files` stayed out of the
 * session with it. The name is in that record only.
 */
export const heldNameLine = (run: string, n: number, files: number): string =>
  JSON.stringify({
    ts: new Date().toISOString(),
    from: FROM.GUARD,
    kind: CHAT_KIND.HELD,
    run,
    n,
    files: Math.min(files, MAX_HELD),
  });

/** Whether a parsed chat line is a resume's marker: of a line it held (`heldLine`), or of a name. */
export const isHeldMarker = (e: unknown): boolean =>
  field(e, 'from') === FROM.GUARD && field(e, 'kind') === CHAT_KIND.HELD;

/** How many files a resume's marker `e` says stayed out for their names; 0 for a held line's. */
export function heldNameFiles(e: unknown): number {
  const files = isHeldMarker(e) ? field(e, 'files') : 0;
  return typeof files === 'number' && Number.isSafeInteger(files) && files > 0 ? files : 0;
}
