/**
 * What a session's work consists of and how far it is: `<s>/progress.json`, a list the agent (or a
 * subagent) changes one line at a time with `tw progress`, and the page draws. Nothing here writes
 * or guards: tw.ts does, under the session's lock.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROGRESS_FILE } from './savename';
import { mustShape, shaped, TEXT } from './shape';
import Joi from './vendor/joi';
import { MS_PER_MINUTE, PROGRESS, type ProgressItem } from './wire';

const STATES = Object.values(PROGRESS);
/** Takes an item off the list: written by mistake, or not needed any more. */
export const PROGRESS_DROP = 'drop';
/** What `tw progress` takes as its last word. */
export const PROGRESS_WORDS = [...STATES, PROGRESS_DROP] as const;
export type ProgressWord = (typeof PROGRESS_WORDS)[number];

const PROGRESS_SCHEMA = Joi.array().items(
  Joi.object<ProgressItem>({
    item: TEXT.required(),
    status: Joi.valid(...STATES).required(),
    note: TEXT,
    started: TEXT,
    ended: TEXT,
  }),
);

/** The list of `s`; empty before the first `tw progress`, and when the file is not one. */
export function readProgress(root: string, s: string): ProgressItem[] {
  try {
    const raw: unknown = JSON.parse(readFileSync(join(root, s, PROGRESS_FILE), 'utf8'));
    return shaped(raw, PROGRESS_SCHEMA) ?? [];
  } catch {
    return [];
  }
}

const plain = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

/** The item `word` names: by its number in the list, or its text (case and spaces aside). */
export function findItem(items: readonly ProgressItem[], word: string): ProgressItem | undefined {
  if (!/^\d+$/.test(word)) return items.find((x) => plain(x.item) === plain(word));
  const found = items[Number(word) - 1];
  if (!found) throw new Error(`no item ${word}: tw progress <s> lists them`);
  return found;
}

/**
 * `items` with `word` set to `to`; one it does not name yet goes last. `note` undefined keeps the
 * note while the status stays, since it says how that status stands. An item keeps when it was
 * started until it is started again.
 */
export function withItem(
  items: readonly ProgressItem[],
  word: string,
  to: { status: ProgressWord; note?: string | undefined; now?: string },
): ProgressItem[] {
  const old = findItem(items, word);
  const { status, now = new Date().toISOString() } = to;
  if (status === PROGRESS_DROP) return items.filter((x) => x !== old);
  const same = old?.status === status;
  const note = to.note ?? (same ? old.note : undefined);
  const started = status === PROGRESS.DOING && !same ? now : old?.started;
  const next: ProgressItem = {
    item: old?.item ?? word.trim(),
    status,
    ...(note ? { note } : {}),
    ...(started !== undefined && status !== PROGRESS.TODO ? { started } : {}),
    ...(status === PROGRESS.DONE ? { ended: (same && old.ended) || now } : {}),
  };
  return mustShape(
    PROGRESS_FILE,
    old ? items.map((x) => (x === old ? next : x)) : [...items, next],
    PROGRESS_SCHEMA,
  );
}

const numbered = (items: readonly ProgressItem[], x: ProgressItem) =>
  `${String(items.indexOf(x) + 1)} ${x.item}`;

/** Where the list stands, on one line: `4 of 12 done · doing: 5 … (12 min) · next: 6 …`. */
export function progressLine(items: readonly ProgressItem[], now = Date.now()): string {
  if (!items.length) return 'no items yet';
  const of = (status: ProgressItem['status']) => items.filter((x) => x.status === status);
  const doing = of(PROGRESS.DOING).map((x) => {
    const min = Math.floor((now - Date.parse(x.started ?? '')) / MS_PER_MINUTE);
    return `${numbered(items, x)}${min >= 1 ? ` (${String(min)} min)` : ''}`;
  });
  const [next] = of(PROGRESS.TODO);
  return [
    `${String(of(PROGRESS.DONE).length)} of ${String(items.length)} done`,
    ...(doing.length ? [`doing: ${doing.join(', ')}`] : []),
    ...(next ? [`next: ${numbered(items, next)}`] : []),
  ].join(' · ');
}

/** The whole list, a line per item. */
export const progressList = (items: readonly ProgressItem[]): string =>
  [
    ...items.map((x) => `${numbered(items, x)}: ${x.status}${x.note ? ` (${x.note})` : ''}`),
    progressLine(items),
  ].join('\n');

/** What `tw watch` adds to a message while no item is `doing`: the command that says what is. */
export const progressHint = (root: string, s: string): { progress?: string } =>
  readProgress(root, s).some((x) => x.status === PROGRESS.DOING)
    ? {}
    : { progress: `tw progress ${s} "<what you do now>" doing` };
