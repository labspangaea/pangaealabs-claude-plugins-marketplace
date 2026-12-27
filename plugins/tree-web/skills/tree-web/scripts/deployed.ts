/**
 * What `tw deploy` waits for: every app's dev /version answering, ANSWERS times in a row, with a
 * commit that has the target in its history and no revert of it. One answer proves little: behind
 * it may be one replica of several (a rollout), or a version that is taken back a minute later.
 */
import { LEVEL, type Level } from './chain';
import { git, gitOut } from './checkout';
import { field } from './narrow';
import { MS_PER_MINUTE, SHORT_SHA } from './wire';

/** Answers in a row that settle what an app runs, each on its own connection. */
const ANSWERS = 10;
/** How far apart they are, while an app's answers are being settled (18 s for all of them). */
const SETTLE_POLL_MS = 2000;
/** How long one GET of dev's /version may take. */
const DEV_VERSION_TIMEOUT_MS = 10_000;
/** A whole commit id. */
const FULL_SHA = 40;
/** A version cut shorter than this could be another commit's than the one found here. */
const SURE_SHA = 12;

export const SHA = /^[0-9a-f]{7,40}$/;
/** What may be repeated of an answer that is no commit: a version number or a tag, nothing longer. */
const VERSION_WORD = /^[\w.+-]{1,40}$/;

const short = (sha: string) => sha.slice(0, SHORT_SHA);

/** The commits of the repo at `path` whose id begins with `start`: by id only, never a branch or tag. */
export function commitsNamed(path: string, start: string): string[] {
  const ids = gitOut(path, ['rev-parse', `--disambiguate=${start}`]) ?? '';
  return ids
    .split('\n')
    .filter((id) => id !== '' && gitOut(path, ['cat-file', '-t', id]) === 'commit');
}

/** Whether commit `a` is in the history of `b`. */
const isIn = (path: string, a: string, b: string) =>
  git(path, ['merge-base', '--is-ancestor', a, b]).code === 0;

/**
 * The commit in `head`'s history that took commit `id` back, unless that one was taken back in
 * turn; null when none did. By what git, GitLab and GitHub write into a revert's message: the
 * commit it reverts, or the merge request, whose merge is found by its own message. A revert made
 * by hand, or of only a part, is not seen.
 */
function revertOf(path: string, id: string, head: string): string | null {
  const range = ['log', '-E', '--grep=^(This reverts |Reverts )', '--format=%H%n%B%x00'];
  const log = gitOut(path, [...range, `${id}..${head}`]) ?? '';
  for (const entry of log.split('\0').map((x) => x.trim())) {
    const by = entry.split('\n')[0] ?? '';
    const commits = [...entry.matchAll(/^This reverts commit ([0-9a-f]{7,40})/gm)].flatMap((m) =>
      commitsNamed(path, m[1] ?? ''),
    );
    const requests = entry.matchAll(/^(?:This reverts merge request \S*!|Reverts \S*#)(\d+)/gm);
    const merges = [...requests].flatMap(([, n = '']) => {
      const says = [`^See merge request .*!${n}$`, `^Merge pull request #${n} `, `\\(#${n}\\)$`];
      const greps = says.map((x) => `--grep=${x}`);
      return gitOut(path, ['log', '-1', '--format=%H', '-E', ...greps, by]) || [];
    });
    // The commit itself, or the merge that brought it.
    const itsOwn = [...commits, ...merges].some(
      (m) => m === id || (isIn(path, id, m) && !isIn(path, id, `${m}^1`)),
    );
    if (itsOwn && revertOf(path, by, head) === null) return by;
  }
  return null;
}

/** What one answer of an app's /version says about the target; `shown` is the version in a line. */
type Seen =
  | { kind: 'has'; version: string; shown: string }
  | { kind: 'lacks'; version: string; shown: string; unsure?: true }
  | { kind: 'reverted'; version: string; shown: string; by: string }
  | { kind: 'none'; said: string };

/** `GET <url>` past any cache, on a connection of its own (a kept one stays with one replica). */
async function devVersion(url: string): Promise<{ version: string } | { said: string }> {
  try {
    const fresh = new URL(url);
    fresh.searchParams.set('tw', crypto.randomUUID());
    const res = await fetch(fresh, {
      headers: { 'cache-control': 'no-cache' },
      keepalive: false,
      signal: AbortSignal.timeout(DEV_VERSION_TIMEOUT_MS),
    });
    if (!res.ok) return { said: `HTTP ${String(res.status)}` };
    const version = field(await res.json().catch(() => null), 'version');
    if (typeof version !== 'string') return { said: 'no JSON with a "version"' };
    if (SHA.test(version)) return { version };
    const word = VERSION_WORD.test(version) ? `"${version}"` : 'a text';
    return { said: `the version ${word}, which is no commit` };
  } catch {
    return { said: 'no answer' };
  }
}

/** What `version` says about `target`; the repo is fetched first unless it has that whole id. */
function read(path: string, target: string, version: string): Seen {
  let ids = version.length === FULL_SHA ? commitsNamed(path, version) : [];
  if (!ids.length) {
    git(path, ['fetch', '-q', 'origin']);
    ids = commitsNamed(path, version);
  }
  const [id] = ids;
  if (id === undefined || ids.length > 1) {
    const why = id
      ? `the start of ${String(ids.length)} commits here`
      : 'which is no commit of this checkout';
    return { kind: 'lacks', version, shown: `${version}, ${why},`, unsure: true };
  }
  const shown = short(version);
  if (!isIn(path, target, id)) return { kind: 'lacks', version, shown };
  const by = revertOf(path, target, id);
  return by === null
    ? { kind: 'has', version, shown }
    : { kind: 'reverted', version, shown, by: short(by) };
}

export interface DeployApp {
  repo: string;
  /** The merge (or fix) commit that must be in what dev runs. */
  target: string;
  /** What dev ran at the last answer; null when that named no commit. */
  deployed: string | null;
  /**
   * `rolling`: some answers have the target, others don't; `rolled-back`: it ran the target, and
   * now doesn't; `reverted`: it runs the target and its revert; `unreachable`: no commit answered.
   */
  state: 'deployed' | 'waiting' | 'rolling' | 'rolled-back' | 'reverted' | 'unreachable';
  /** From the chain's start until dev ran it. */
  after_ms?: number;
}

/** One app while it is waited for. */
interface Watched {
  repo: string;
  target: string;
  url: string;
  seen: Seen;
  /** How many answers in a row said the same as `seen`. */
  row: number;
  /** When that row began. */
  since: number;
  /** Whether it was settled as deployed once. */
  held: boolean;
  /** Whether an answer without the target came after one with it. */
  mixed: boolean;
  /** The last version answered with the target, and without it. */
  had: string;
  lacked: string;
  /** What each version answered says; one this checkout can't tell is looked up again. */
  known: Map<string, Seen>;
}

const settled = (a: Watched) => a.row >= ANSWERS;
/** Waiting longer changes nothing: the target was on dev and was taken back. */
const takenBack = (a: Watched) =>
  settled(a) && (a.seen.kind === 'reverted' || (a.seen.kind === 'lacks' && a.held));
/** Its last answers say something new that is not settled yet: ask again soon. */
const settling = (a: Watched) =>
  !settled(a) &&
  (a.seen.kind === 'has' || a.seen.kind === 'reverted' || (a.seen.kind === 'lacks' && a.held));

/** Asks `a` once more, and says in one line what is new in the answer ('' when nothing is). */
async function askAgain(a: Watched, folderOf: (repo: string) => string): Promise<string> {
  const answer = await devVersion(a.url);
  let seen: Seen;
  if ('said' in answer) seen = { kind: 'none', said: answer.said };
  else {
    const folder = folderOf(a.repo); // also for a known version: a folder that went ends the wait
    seen = a.known.get(answer.version) ?? read(folder, a.target, answer.version);
    if (!('unsure' in seen)) a.known.set(answer.version, seen);
  }
  if (seen.kind !== a.seen.kind) {
    a.row = 0;
    a.since = Date.now();
  }
  a.row += 1;
  a.seen = seen;
  const count = settled(a) ? '' : `, answer ${String(a.row)} of ${String(ANSWERS)}`;
  switch (seen.kind) {
    case 'none':
      return seen.said === 'no answer'
        ? 'no answer from /version'
        : `/version answered ${seen.said}`;
    case 'has':
      a.had = seen.shown;
      if (!settled(a)) return `${a.had} contains ${short(a.target)}${count}`;
      if (a.row > ANSWERS) return '';
      a.held = true;
      return `DEPLOYED ${a.had} (contains ${short(a.target)}, ${String(ANSWERS)} answers in a row)`;
    case 'reverted':
      return `${seen.shown} contains ${short(a.target)} and its revert ${seen.by}${count}`;
    case 'lacks': {
      a.lacked = seen.shown;
      if (a.had !== '') a.mixed = true;
      return `${seen.shown.replace(/,$/, '')}, waiting for ${short(a.target)}${a.held ? count : ''}`;
    }
  }
}

function stateOf(a: Watched): DeployApp['state'] {
  if (a.seen.kind === 'none') return 'unreachable';
  if (a.seen.kind === 'reverted') return 'reverted';
  if (a.seen.kind === 'has') return settled(a) ? 'deployed' : 'rolling';
  if (a.held && settled(a)) return 'rolled-back';
  return a.had === '' ? 'waiting' : 'rolling';
}

/** Whether dev names so little of its commit that it could be another one. */
const cutShort = ({ seen }: Watched) => seen.kind === 'has' && seen.version.length < SURE_SHA;

/** The app's part of the result. */
function sayOf(a: Watched, start: number, minutes: string): string {
  const { seen, repo, had, lacked } = a;
  const it = short(a.target);
  switch (stateOf(a)) {
    case 'deployed': {
      const after = String(Math.round((a.since - start) / MS_PER_MINUTE));
      const ended = a.mixed ? ', once its rollout ended' : '';
      const cut = cutShort(a)
        ? ` (dev names only ${String(seen.kind === 'has' ? seen.version.length : 0)} characters of its commit: it could be another one, so check it)`
        : '';
      return `${repo} deployed ${had} after ${after} min${ended}${cut}`;
    }
    case 'waiting':
      return `${repo} still runs ${lacked} after ${minutes} min`;
    case 'rolling':
      if (seen.kind === 'has' && !a.mixed)
        return `${repo} runs ${had}, which contains ${it}, but only since its last ${String(a.row)} answers`;
      return settled(a)
        ? `${repo}: dev answered with ${had}, which contains ${it}, and then only with ${lacked}: rolled back, or a rollout that stopped`
        : `${repo}: the rollout has not ended after ${minutes} min: dev answers with ${had} and ${lacked}, and only the first contains ${it}`;
    case 'rolled-back':
      return `${repo} was rolled back: it ran ${had}, now it runs ${lacked} without ${it}`;
    case 'reverted': {
      const by = seen.kind === 'reverted' ? seen.by : '';
      return `${repo} runs a version that contains ${it} and also its revert ${by}: the change is not on dev`;
    }
    case 'unreachable': {
      const said = seen.kind === 'none' ? seen.said : '';
      const before = lacked || had;
      if (before) return `${repo}: /version gives ${said}; before that it ran ${before}`;
      return said === 'no answer'
        ? `${repo}: /version never answered`
        : `${repo}: /version never named a commit; its last answer: ${said}`;
    }
  }
}

/**
 * Asks each app's /version every `pollMs` (every 2 s while an answer is being settled) until all
 * of them have the target at the same time, one of them had it taken back (rolled back or
 * reverted), or `minutes` passed: `end` is DEPLOYED, STOPPED or TIMEOUT. `log` gets each line.
 */
export async function waitDeployed(
  wanted: { repo: string; target: string; url: string }[],
  o: {
    minutes: number;
    pollMs: number;
    /** The app's checkout, asked for before each use: it throws once the folder is gone. */
    folderOf: (repo: string) => string;
    log: (line: string) => void;
  },
): Promise<{ end: string; apps: { app: DeployApp; level: Level; text: string }[] }> {
  const start = Date.now();
  const until = start + o.minutes * MS_PER_MINUTE;
  const apps = wanted.map((x): Watched => ({
    ...x,
    seen: { kind: 'none', said: 'no answer' },
    row: 0,
    since: start,
    held: false,
    mixed: false,
    had: '',
    lacked: '',
    known: new Map(),
  }));
  let end = '';
  while (end === '') {
    for (const a of apps) {
      const line = await askAgain(a, o.folderOf);
      if (line) o.log(`${a.repo} ${line}`);
    }
    const allHave = apps.every((a) => a.seen.kind === 'has');
    if (allHave && apps.every(settled)) end = 'DEPLOYED';
    else if (apps.some(takenBack)) end = 'STOPPED';
    // Past the time, answers that all have it are still settled: the first other one ends it.
    else if (Date.now() >= until && !allHave) end = 'TIMEOUT';
    else {
      const next = apps.some(settling) ? Math.min(o.pollMs, SETTLE_POLL_MS) : o.pollMs;
      await Bun.sleep(allHave ? next : Math.max(0, Math.min(next, until - Date.now())));
    }
  }
  const minutes =
    end === 'TIMEOUT'
      ? String(o.minutes)
      : String(Math.round((Date.now() - start) / MS_PER_MINUTE));
  const said = apps.map((a) => {
    const state = stateOf(a);
    const app: DeployApp = {
      repo: a.repo,
      target: a.target,
      deployed: a.seen.kind === 'none' ? null : a.seen.version,
      state,
      ...(state === 'deployed' ? { after_ms: a.since - start } : {}),
    };
    const good = cutShort(a) ? LEVEL.WARNING : LEVEL.SUCCESS;
    const bad = state === 'unreachable' ? LEVEL.CRITICAL : LEVEL.ERROR;
    return { app, level: state === 'deployed' ? good : bad, text: sayOf(a, start, minutes) };
  });
  return { end, apps: said };
}
