/**
 * What window 9 says of a repo it has nothing to show of, in plain words: why it is empty (the work
 * is committed, or in another folder, or there is none yet), or what keeps git from reading it. Each
 * is one sentence with what to do, and the command that does it when there is one; git's own words
 * are kept apart (`details`), for the page's Details fold.
 */
import {
  checkoutsHere,
  commitOf,
  git,
  GIT_ENV,
  gitOut,
  isCheckout,
  remoteKey,
  remotesFor,
  shellWord,
  twCommand,
} from './checkout';
import { remoteWeb } from './host';
import type { Repo, Session } from './session';
import { SHORT_SHA } from './wire';

/** One sentence on a repo. */
export interface RepoNote {
  repo: string;
  text: string;
  /** To paste in a terminal. */
  command?: string;
  /** git's or the system's own words. */
  details?: string;
  /** The view of window 9 that has something to show instead. */
  view?: 'HEAD' | 'mr';
}

/** git on `repo`, asynchronously; what `git` gives. */
type Run = (path: string, args: string[]) => Promise<{ code: number; out: string; err: string }>;

const FETCH = 'fetch origin';
const inRepo = (path: string, args: string) => `git -C ${shellWord(path)} ${args}`;

/** What stops git from reading a repo, each by what it says, and what to do about it. */
const TROUBLES: [RegExp, (path: string) => { text: string; command?: string }][] = [
  [
    /executable not found|ENOENT.*git|command not found/i,
    () => ({
      text: 'git was not found on this computer, so no changes can be read. Install it, then start the page again',
    }),
  ],
  [
    /dubious ownership/,
    (path) => ({
      text: 'its folder belongs to another user of this computer, so git does not read it. If you trust it, run this',
      command: `git config --global --add safe.directory ${shellWord(path)}`,
    }),
  ],
  [
    /ambiguous argument 'HEAD'|bad revision 'HEAD'|unknown revision/,
    () => ({ text: 'it has no commit yet, so there is nothing to compare with' }),
  ],
];

/** `said`, git's or the system's words for a failure, as a note on `repo`. */
export function troubleOf(repo: Pick<Repo, 'name' | 'path'>, said: string): RepoNote {
  const { text, command } = TROUBLES.find(([known]) => known.test(said))?.[1](repo.path) ?? {
    text: 'git could not read it. This says more',
    command: inRepo(repo.path, 'status'),
  };
  return {
    repo: repo.name,
    text: `${repo.name}: ${text}${command ? ':' : '.'}`,
    ...(command ? { command } : {}),
    details: said.trim(),
  };
}

/** Why `repo` has no branch to compare with: it has no remote, its branches are not here, or which one is not known. */
export function noBaseOf(repo: Repo, branch: string | null): RepoNote {
  const say = (text: string, args?: string): RepoNote => ({
    repo: repo.name,
    text: `${repo.name}: ${text}`,
    ...(args ? { command: inRepo(repo.path, args) } : {}),
  });
  if (branch)
    return say(`this branch and ${branch} have no commit in common here. Fetch the rest:`, FETCH);
  if (!gitOut(repo.path, ['remote']))
    return say('it has no remote, so there is no branch to compare with.');
  if (!gitOut(repo.path, ['for-each-ref', 'refs/remotes/']))
    return say('no branch of its remote is here yet. Fetch them:', FETCH);
  return say(
    'which branch it is merged into is not known here. Ask the remote:',
    'remote set-head origin --auto',
  );
}

const plural = (n: number, word: string) => `${String(n)} ${word}${n === 1 ? '' : 's'}`;

/** How many files `git status` lists in the checkout `path`; 0 when it can't say. */
async function dirtyIn(run: Run, path: string): Promise<number> {
  const p = await run(path, ['status', '--porcelain=v1', '--untracked-files=all']);
  return p.code === 0 ? p.out.split('\n').filter(Boolean).length : 0;
}

/** How many other worktrees are looked at, and how many are named. */
const MAX_LOOKED = 20;
const MAX_NAMED = 3;

/**
 * The other worktrees of `repo` with changed files, the most first, each with the command that
 * points the session there. One a session of this root uses is that session's work: left out.
 */
async function elsewhere(root: string, s: string, repo: Repo, run: Run): Promise<RepoNote[]> {
  const taken = new Set([repo.path, ...checkoutsHere(root).map((x) => x.path)]);
  const list = (await run(repo.path, ['worktree', 'list', '--porcelain'])).out.split('\n\n');
  const others = list
    .map((block) => ({
      path: /^worktree (.+)$/m.exec(block)?.[1] ?? '',
      branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1],
    }))
    .filter((x) => x.path && !taken.has(x.path) && isCheckout(x.path))
    .slice(0, MAX_LOOKED);
  const counted = await Promise.all(
    others.map(async (x) => ({ ...x, files: await dirtyIn(run, x.path) })),
  );
  return counted
    .filter((x) => x.files)
    .sort((a, b) => b.files - a.files)
    .slice(0, MAX_NAMED)
    .map(({ path, branch, files }) => ({
      repo: repo.name,
      text: `${repo.name}: another folder has ${plural(files, 'changed file')}: ${path}${branch ? ` (branch ${branch})` : ''}. To show that one here, run this:`,
      command: `${twCommand(root)} repoint ${s} ${shellWord(repo.name)} ${shellWord(path)}`,
    }));
}

/**
 * Why `repo` has nothing to show against HEAD (`view` HEAD) or against its base branch (`mr`), and
 * what does; nothing when it has something there. `base`: its merge-base and that branch, or none.
 */
export async function whyEmpty(
  run: Run,
  at: { root: string; s: string; repo: Repo },
  view: 'HEAD' | 'mr',
  base: { rev: string; branch: string } | undefined,
): Promise<RepoNote[]> {
  const { root, s, repo } = at;
  if (await dirtyIn(run, repo.path)) return [];
  const counted = base && (await run(repo.path, ['rev-list', '--count', `${base.rev}..HEAD`]));
  const commits = Number(counted?.out ?? 0);
  if (commits && view === 'mr') return [];
  const note = (text: string): RepoNote => ({ repo: repo.name, text: `${repo.name}: ${text}` });
  if (commits)
    return [
      {
        ...note(`everything is committed: ${plural(commits, 'commit')} on this branch.`),
        view: 'mr',
      },
    ];
  const others = await elsewhere(root, s, repo, run);
  if (view === 'mr' && !base) return others; // why there is no base is said already
  const none =
    view === 'mr' && base
      ? `nothing on this branch yet that ${base.branch} does not have.`
      : 'nothing has changed yet. Each write there shows here as it lands.';
  return [note(none), ...others];
}

/** Whether a remote of the checkout `top` is the project at `web` under an alias of ~/.ssh/config. */
const isAliasOf = (top: string, web: string) =>
  (gitOut(top, ['remote', '-v']) ?? '')
    .split('\n')
    .some((line) => remoteWeb(line.split(/\s/)[1] ?? '') === web);

/**
 * `repo` read in the checkout around `path` from now on: a checkout of the same project that has
 * the commit the session's trees are checked at. Everything else of it stays. Throws what is wrong.
 */
function movedTo(repo: Repo, path: string): Repo {
  const top = gitOut(path, ['rev-parse', '--show-toplevel']);
  if (!top) throw new Error(`${path} is no git checkout`);
  const key = remoteKey(repo.web);
  if (!remotesFor(top, key).length && !isAliasOf(top, repo.web))
    throw new Error(`${top} is no checkout of ${key}`);
  if (!commitOf(top, repo.sha))
    throw new Error(
      `${top} does not have commit ${repo.sha.slice(0, SHORT_SHA)}, which the session's trees are checked at. Fetch it: ${inRepo(top, FETCH)}`,
    );
  return { ...repo, path: top };
}

/** The branch the checkout `path` is on, for `tw repoint`'s answer. */
export const branchAt = (path: string): string =>
  git(path, ['branch', '--show-current']).out.trim() || 'no branch';

/** `session` with each repo of `moves` (name → a path in its new checkout) moved there (`movedTo`). */
export function repointed(session: Session, moves: ReadonlyMap<string, string>): Session {
  for (const name of moves.keys())
    if (!session.repos.some((r) => r.name === name))
      throw new Error(
        `no repo ${name} in this session: ${session.repos.map((r) => r.name).join(', ')}`,
      );
  return {
    ...session,
    repos: session.repos.map((r) => {
      const path = moves.get(r.name);
      return path === undefined ? r : movedTo(r, path);
    }),
  };
}
