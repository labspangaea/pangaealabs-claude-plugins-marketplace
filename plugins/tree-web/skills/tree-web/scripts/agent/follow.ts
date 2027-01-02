/**
 * `tw watch <s>…`, the command the agent's Monitor runs. The app finds the page lines and says what to
 * do about them (tw.ts `followChats`); this part prints each as one JSON line, the Monitor's unit of
 * notification, and only then names it to the app, which acks it `delivered`. So a crash may repeat a
 * message but never lose one. Where to read on is kept here: the app remembers nothing between two
 * requests, and one that was restarted goes on at the same place.
 */
import { writeSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { AppError, MisfitError, NoAppError } from './appclient';
import { WAIT_S, isFollowed, type Follow, type PageEvent } from '../shared/contract';
import { RETRY_MS, isAway, persist, type Ask } from './runner';
import { UsageError } from '../shared/verbs';
import { runnable } from './launcher';

const PARENT_MS = 300;
/** How long a watch that ends tries to say what it printed. */
export const LAST_MS = 10_000;

/**
 * Writes `text` and a newline to stdout (or `fd`) now, unbuffered (the Monitor reads it line by line);
 * false when that is gone (EPIPE: its reader closed). A full pipe blocks the write; it never fails it.
 */
export function writeLine(text: string, fd = 1): boolean {
  const buf = Buffer.from(`${text}\n`);
  try {
    for (let at = 0; at < buf.length;) at += writeSync(fd, buf, at);
    return true;
  } catch {
    return false;
  }
}

/** `e` as it is printed, the commands in its hints as they run from any folder. */
export const shown = ({ s, line, hint }: PageEvent) => ({
  ...line,
  s,
  ...hint,
  ...(hint.next === undefined ? {} : { next: runnable(hint.next) }),
  ...(hint.progress === undefined ? {} : { progress: runnable(hint.progress) }),
});

/**
 * Prints the page lines of `sessions` until each is closed on the page (0) or the folder of one goes
 * (1). It ends with 0 as well when stdout closes or its parent goes (the Monitor), so a stale watch
 * never confirms what nobody read. While the app is off it waits, and never starts it.
 */
export async function runWatch(ask: Ask, sessions: readonly string[]): Promise<number> {
  if (!sessions.length) throw new UsageError('watch <s> [<s2>]…: name the sessions to watch');
  const parent = process.ppid;
  // Bun reads the parent anew each time. A parent gone before this process looked is launchd too.
  const orphaned = () => process.ppid !== parent || process.ppid === 1;
  // A request may be open for long, and nothing here needs an end of its own.
  setInterval(() => {
    if (orphaned()) process.exit(0);
  }, PARENT_MS).unref();

  let told = false;
  let body: Follow = {
    follow: Object.fromEntries(sessions.map((s) => [s, null])),
    delivered: {},
    wait: WAIT_S,
  };
  for (;;) {
    let said: unknown;
    try {
      said = await ask('/api/follow', body, false);
      told = false;
    } catch (err) {
      if (!isAway(err) || err instanceof MisfitError) throw err;
      if (err instanceof NoAppError && !told) {
        console.error(`${err.message}; this watch goes on when it is back`);
        told = true;
      }
      await sleep(RETRY_MS);
      continue;
    }
    if (!isFollowed(said)) throw new AppError('the app’s answer is none that tw watch knows');
    if (orphaned()) return 0;
    const { events, follow, ended, gone } = said;
    const delivered: Record<string, string[]> = {};
    let open = true;
    for (const e of events) {
      open = writeLine(JSON.stringify(shown(e)));
      if (!open) break;
      if (typeof e.line.id === 'string') (delivered[e.s] ??= []).push(e.line.id);
    }
    const left = Object.entries(follow).filter(([s]) => !ended.includes(s));
    if (open && !gone.length && left.length) {
      body = { follow: Object.fromEntries(left), delivered, wait: WAIT_S };
      continue;
    }
    if (Object.keys(delivered).length)
      await persist(() => ask('/api/follow', { follow: {}, delivered, wait: 0 }, false), LAST_MS)
        // Then the next watch prints them once more.
        .catch(() => undefined);
    if (!open) return 0;
    for (const { s, dir } of gone)
      console.error(`session ${s} is gone (${dir}): no more messages to watch`);
    return gone.length ? 1 : 0;
  }
}
