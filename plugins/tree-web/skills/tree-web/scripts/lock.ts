/**
 * Locks between tw's processes (the CLI and the page's server), one small file each under
 * `<root>/.locks`. A lock is SQLite's exclusive lock on that file, which the system drops when its
 * holder ends, however it ends. So there is no stale lock to find and take over, no other holder's
 * lock to remove by mistake, and never two holders.
 *
 * The files stay when the lock is free, empty: removing one would let a second holder in. Never
 * open one any other way either (not even to read it): closing it again in the process that holds
 * the lock would drop the lock.
 *
 * The names, in the order they are taken; one that holds a later one never waits for an earlier:
 *   1. `<s>.folder`   a forget or a resume of session `s`, whole
 *   2. `store.clone`  git in the store's clone
 *   3. `<s>.decide`   a decision on a tree of `s`
 *   4. `<s>.do-<id>`  the `tw do` of approval `id`
 *   5. `<s>`          a read-change-write of the files of `s`, and the last look and rename of 1
 *   6. `.phone`       phone mode's files and the passkeys
 *   7. `.links`       the links `tw up` printed
 *   8. `.lessons`     the known lessons (lessons.ts)
 *   9. `.guard`       why the guard can't run (outage.ts)
 * 1 to 4 are `withLongLock`'s, the others `withLock`'s. What holds one of `withLock`'s is synchronous,
 * so it can't take one of 1 to 4, and can't wait for the network, the judge or a person.
 * `judge.install` (guard.ts) is a long one taken alone, in the folder that holds the roots.
 */
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { field } from './narrow';

const LOCKS_DIR = '.locks';
const MS_PER_SECOND = 1000;
const RETRY_MS = 5;
const POLL_MS = 100;
/** How long `withLock` waits: its holders read and write a few files, which takes milliseconds. */
const WAIT_MS = 10_000;

/** The lock files this process holds in `withLock`, so a function that holds one may call another. */
const held = new Set<string>();

/** Takes the lock on `file` now and returns what gives it back, or null while another holds it. */
function take(file: string): (() => void) | null {
  const db = new Database(file, { create: true });
  try {
    db.run('BEGIN EXCLUSIVE');
  } catch (err) {
    db.close();
    if (String(field(err, 'code')).startsWith('SQLITE_BUSY')) return null;
    throw err;
  }
  return () => {
    db.close(); // ends the transaction, and with it the lock
  };
}

function lockFile(root: string, name: string): string {
  const dir = join(root, LOCKS_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return join(dir, name);
}

const busy = (name: string, waited: number) =>
  new Error(
    `another tw has held the lock ${name} for ${String(waited / MS_PER_SECOND)} s: try again later`,
  );

/**
 * Runs `fn` holding lock `name` of `root`, for a read-change-write of the files that name stands
 * for. `fn` is synchronous, so it can't wait on the network, the judge or a person meanwhile:
 * do that first, then read again in here what you change. It may call `withLock` of the same name.
 */
export function withLock<T>(root: string, name: string, fn: () => T, wait = WAIT_MS): T {
  const file = lockFile(root, name);
  if (held.has(file)) return fn();
  const until = Date.now() + wait;
  let release = take(file);
  while (!release) {
    if (Date.now() > until) throw busy(name, wait);
    Bun.sleepSync(RETRY_MS);
    release = take(file);
  }
  held.add(file);
  try {
    return fn();
  } finally {
    held.delete(file);
    release();
  }
}

/**
 * Like `withLock` for an `fn` that takes a while (git in the store's clone): it waits up to `wait`
 * ms without blocking, and is not reentrant. Give it names `withLock` never uses: that one, waiting
 * in the process that holds this one, would keep it from ever ending.
 */
export async function withLongLock<T>(
  root: string,
  name: string,
  wait: number,
  fn: () => Promise<T>,
): Promise<T> {
  const file = lockFile(root, name);
  const until = Date.now() + wait;
  let release = take(file);
  while (!release) {
    if (Date.now() > until) throw busy(name, wait);
    await Bun.sleep(POLL_MS);
    release = take(file);
  }
  try {
    return await fn();
  } finally {
    release();
  }
}
