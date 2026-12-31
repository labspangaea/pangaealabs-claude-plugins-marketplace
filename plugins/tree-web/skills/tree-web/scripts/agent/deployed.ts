/**
 * What `tw deploy` waits for: every app's dev /version answering, ANSWERS times in a row, with a
 * commit that has the target in its history and no revert of it. One answer proves little: behind
 * it may be one replica of several (a rollout), or a version that is taken back a minute later.
 * This is the agent part's (`runDeploy`): the app gives the addresses, keeps the log and the result.
 */
import { SHA, type DeployApp, type DeployEnd } from '../shared/contract';
import { git, gitOut, isCheckout } from '../shared/git';
import { arrayOf, field, isShape, isString } from '../shared/narrow';
import { isBegun, message, notBegun, reporter, type Work } from './runner';
import { MS_PER_MINUTE, SHORT_SHA, SURE_SHA } from '../shared/wire';

/** Answers in a row that settle what an app runs, each on its own connection. */
const ANSWERS = 10;
/** How far apart they are, while an app's answers are being settled (18 s for all of them). */
const SETTLE_POLL_MS = 2000;
/** How long one GET of dev's /version may take. */
const DEV_VERSION_TIMEOUT_MS = 10_000;
/** A whole commit id. */
const FULL_SHA = 40;

/** What may be repeated of an answer that is no commit: a version number or a tag, nothing longer. */
const VERSION_WORD = /^[\w.+-]{1,40}$/;

const short = (sha: string) => sha.slice(0, SHORT_SHA);

/** The commits of the repo at `path` whose id begins with `start`: by id only, never a branch or tag. */
function commitsNamed(path: string, start: string): string[] {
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
async function waitDeployed(
  wanted: { repo: string; target: string; url: string }[],
  o: {
    minutes: number;
    pollMs: number;
    /** The app's checkout, asked for before each use: it throws once the folder is gone. */
    folderOf: (repo: string) => string;
    log: (line: string) => void;
  },
): Promise<{ end: string; apps: DeployApp[] }> {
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
  const said = apps.map((a): DeployApp => {
    const state = stateOf(a);
    return {
      repo: a.repo,
      target: a.target,
      deployed: a.seen.kind === 'none' ? null : a.seen.version,
      state,
      ...(state === 'deployed' ? { after_ms: a.since - start } : {}),
      text: sayOf(a, start, minutes),
    };
  });
  return { end, apps: said };
}

// ---- tw deploy ----------------------------------------------------------------------------------

const DEPLOY_POLL_MS = 30_000;
/** Of an ISO time, the hours to the seconds. */
const CLOCK = { FROM: 11, TO: 19 } as const;

interface Target {
  repo: string;
  target: string;
  url: string;
  path: string;
}
const isBegunDeploy = isShape<{ apps: Target[] }>({
  apps: arrayOf(
    isShape<Target>({ repo: isString, target: isString, url: isString, path: isString }),
  ),
});

/**
 * Fetches each app's repo and looks its target up there, then waits for dev. Without the fetch, "dev
 * runs a commit that contains the merge" can't be told apart from a commit this checkout lacks; and
 * a fetch that can't reach the host names the cause (no VPN, no DNS) at once.
 */
async function follow(
  apps: readonly Target[],
  minutes: number,
  add: (log: string) => void,
): Promise<DeployEnd> {
  const log = (line: string) => {
    add(`${new Date().toISOString().slice(CLOCK.FROM, CLOCK.TO)} ${line}\n`);
  };
  let gone = false;
  const folderOf = (name: string): string => {
    const path = apps.find((x) => x.repo === name)?.path ?? '';
    gone = !isCheckout(path);
    if (gone) throw new Error(`${name}: ${path} is no checkout any more`);
    return path;
  };
  let from = performance.now();
  const took = () => {
    const ms = Math.round(performance.now() - from);
    from = performance.now();
    return ms;
  };
  let fetched: number | undefined;
  try {
    const wanted = apps.map((x) => {
      const f = git(folderOf(x.repo), ['fetch', '-q', 'origin']);
      const said = f.err.trim().split('\n')[0] ?? '';
      const [id, other] = f.code === 0 ? commitsNamed(folderOf(x.repo), x.target) : [];
      if (id !== undefined && other === undefined) return { ...x, target: id };
      const why =
        f.code !== 0
          ? `git fetch in ${x.repo}: ${said === '' ? `exit ${String(f.code)}` : said}`
          : id === undefined
            ? `${x.repo}=${x.target}: no commit of this repo, also after a fetch: give the merge's sha`
            : `${x.repo}=${x.target}: more than one commit begins with it: give more of the sha`;
      log(why);
      add(f.code === 0 ? 'STOPPED\n' : 'FETCH FAILED\n');
      throw new Error(why);
    });
    fetched = took();
    const pollMs = Number(process.env.TREE_WEB_DEPLOY_POLL_MS ?? DEPLOY_POLL_MS);
    const { end, apps: said } = await waitDeployed(wanted, { minutes, pollMs, folderOf, log });
    add(`${end}\n`);
    return { fetch: fetched, wait: took(), apps: said };
  } catch (err) {
    return {
      ...(fetched === undefined ? { fetch: took() } : { fetch: fetched, wait: took() }),
      failed: message(err),
      ...(gone ? { gone } : {}),
    };
  }
}

/** `tw deploy`: its run's record. */
export async function runDeploy(
  work: Work,
  fields: { apps: { repo: string; target: string }[]; minutes: number; re?: string | undefined },
): Promise<unknown> {
  const { ask, at } = work;
  const begun = await ask(`${at}/runs`, { chain: 'deploy', ...fields, pid: process.pid });
  if (!isBegun(begun) || !isBegunDeploy(begun)) throw notBegun();
  work.begun?.('deploy', begun);
  const report = reporter(ask, `${at}/runs/${begun.run}/report`);
  return report.end(await follow(begun.apps, fields.minutes, report.add));
}
