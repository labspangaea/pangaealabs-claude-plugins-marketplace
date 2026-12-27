/**
 * Whether a `tw watch` follows a session. Each watch touches `<root>/.watching/<s>` every
 * HEARTBEAT_MS; the file's time is all that counts, so a watch that was killed and one that ended
 * read the same. A Monitor ends its watch after 30 minutes at most and the agent starts it again:
 * the page says "nobody" only after GRACE_MS, the commands (which the agent reads) at once.
 */
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { twCommand } from './checkout';

/** The folder of the heartbeats, under <root>: no session's (it starts with a dot). */
export const WATCHING_DIR = '.watching';
export const HEARTBEAT_MS = 5000;
/** How old a heartbeat may be while its watch lives: two may be late. */
const ALIVE_MS = 15_000;
/** How long the page waits before it says that nobody watches: time to start the watch again. */
export const GRACE_MS = 60_000;

const beatFile = (root: string, s: string) => join(root, WATCHING_DIR, s);

/** A watch of `s` is alive now. */
export function beat(root: string, s: string): void {
  mkdirSync(join(root, WATCHING_DIR), { recursive: true });
  writeFileSync(beatFile(root, s), '');
}

/** The session was closed: no watch is missing. */
export const forgetBeat = (root: string, s: string) => {
  rmSync(beatFile(root, s), { force: true });
};

const beatAt = (root: string, s: string) =>
  statSync(beatFile(root, s), { throwIfNoEntry: false })?.mtimeMs;

/** Whether a watch follows `s` now. */
export const isWatched = (root: string, s: string, now = Date.now()) =>
  now - (beatAt(root, s) ?? 0) < ALIVE_MS;

/** The Monitor's command for `s`, in full. */
export const watchCommand = (root: string, s: string) => `${twCommand(root)} watch ${s}`;

/** What the page says, and what the user pastes. */
export interface Unwatched {
  text: string;
  paste: string;
}

/**
 * What the page says when nobody has watched `s` for GRACE_MS (a session never watched: since its
 * session.json was written), or undefined. `paste` goes into Claude Code: not the watch
 * itself, which in a plain terminal would mark messages delivered that no agent reads.
 */
export function unwatched(root: string, s: string, now = Date.now()): Unwatched | undefined {
  const last =
    beatAt(root, s) ?? statSync(join(root, s, 'session.json'), { throwIfNoEntry: false })?.mtimeMs;
  if (last === undefined || now - last < GRACE_MS) return undefined;
  return {
    text: 'What you send waits until Claude picks this session up. To go on now, paste this into Claude Code:',
    paste: `Continue tree-web session ${s}: run ${twCommand(root)} brief ${s} and go on from there`,
  };
}
