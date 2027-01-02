/** The chat of a session as the page and Claude write it, for the tests of `tw watch` and of the hooks. */
import { appendFileSync, cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { write } from './testkit';

export const TS = '2026-11-02T08:00:00.000Z';
export const id = (n: number) => `m-20261102-080000-${String(n).padStart(4, '0')}`;
export const USER = { ts: TS, from: 'user', source: 'page' };
export const text = (n: number, said = `message ${String(n)}`) => ({
  ...{ ...USER, kind: 'text', text: said, id: id(n) },
});

export const linesIn = (said: string) =>
  said
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);

/** Sessions of their own in `root`, copies of its session `base`. */
export function chats(root: string) {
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
  /** The acks a watch had written in `s`, by message. */
  const acks = (s: string) =>
    linesIn(readFileSync(chatOf(s), 'utf8'))
      .filter((e) => e.kind === 'ack' && e.state === 'delivered')
      .map((e) => e.re);
  return { chatOf, say, session, close, acks };
}
