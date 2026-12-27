/**
 * What `tw forget --redacted` and `tw resume` take away is set aside, not deleted: it moves to
 * `<root>/.aside/<stamp>-<random>/<name>`, and the first of them past KEPT_ASIDE_DAYS removes it.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { runId } from './chain';
import { MS_PER_SECOND, SECONDS_PER_DAY } from './wire';

const ASIDE_DIR = '.aside';
export const KEPT_ASIDE_DAYS = 30;
const MS_PER_DAY = SECONDS_PER_DAY * MS_PER_SECOND;
/** `<yyyymmdd-hhmmss>-<random>`: any other name there is not ours to remove. */
const ASIDE = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)-\w{6}$/;

/** Moves `dir` aside under `root`: where it is now, and from when a later call removes it. */
export function setAside(root: string, dir: string): { dir: string; until: string } {
  const base = join(root, ASIDE_DIR);
  mkdirSync(base, { recursive: true });
  const now = new Date();
  for (const name of readdirSync(base)) {
    const at = Date.parse(name.replace(ASIDE, '$1-$2-$3T$4:$5:$6Z'));
    if (ASIDE.test(name) && now.getTime() - at > KEPT_ASIDE_DAYS * MS_PER_DAY)
      rmSync(join(base, name), { recursive: true, force: true });
  }
  const to = join(mkdtempSync(join(base, runId(now).replace(/\w+$/, ''))), basename(dir));
  renameSync(dir, to);
  return {
    dir: to,
    until: new Date(now.getTime() + KEPT_ASIDE_DAYS * MS_PER_DAY).toISOString(),
  };
}

/** `setAside` of a folder that may not be there. */
export const setAsideIfAny = (root: string, dir: string) =>
  existsSync(dir) ? setAside(root, dir) : undefined;
