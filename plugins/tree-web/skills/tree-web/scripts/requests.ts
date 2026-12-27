/**
 * The merge and pull requests a session opened, as session.json keeps them (`requests`), and the
 * server's look at whether one was merged. Read-only: tree-web never merges.
 */
import { REQUEST_STATE, hostOf, type MergeRequest } from './host';
import { repoUrl, wordsOf, type OnHost } from './links';
import type { RequestRef, Session } from './session';
import { SHORT_SHA } from './wire';

const same = (a: RequestRef, b: { repo: string; n: number }) => a.repo === b.repo && a.n === b.n;

/** `list` with the request as the host has it now; `list` itself when that changes nothing. */
export function withRequest(
  list: readonly RequestRef[],
  repo: string,
  now: Pick<MergeRequest, 'n' | 'state' | 'merged'>,
): readonly RequestRef[] {
  const next: RequestRef = {
    repo,
    n: now.n,
    state: now.state,
    ...(now.merged === undefined ? {} : { merged: now.merged }),
  };
  const was = list.find((x) => same(x, next));
  if (was?.state === next.state && was.merged === next.merged) return list;
  return was ? list.map((x) => (x === was ? next : x)) : [...list, next];
}

/** `backend!14`, or `backend#14` on GitHub. */
const requestName = (repo: OnHost & { name: string }, n: number) =>
  `${repo.name}${wordsOf(repo).mark}${String(n)}`;

/** The requests of `session` as `tw brief` lists them. */
export const requestLines = (session: Session): string[] =>
  (session.requests ?? []).flatMap((r) => {
    const repo = session.repos.find((x) => x.name === r.repo);
    if (!repo) return [];
    const at = r.merged === undefined ? '' : ` as ${r.merged.slice(0, SHORT_SHA)}`;
    const url = repoUrl(repo, 'request', r.n);
    return [`${requestName(repo, r.n)} · ${wordsOf(repo).short} ${r.state}${at} · ${url}`];
  });

/** What comes after a merge: the deploy when the repo has a dev URL, else what still waits. */
export function afterMerge(
  s: string,
  session: Session,
  repo: string,
  n: number,
  deploys: boolean,
): string {
  const merged = session.requests?.find((x) => same(x, { repo, n }))?.merged;
  if (deploys && merged !== undefined) return `tw deploy ${s} --app ${repo}=${merged} --detach`;
  const waits = (session.requests ?? []).filter((x) => x.state === REQUEST_STATE.OPEN);
  return waits.length
    ? `tw brief ${s} (still open: ${waits.map((x) => `${x.repo} ${String(x.n)}`).join(', ')})`
    : `tw send ${s} "Merged. Nothing here waits any more: close this session when you like (^B s, then x)."`;
}

/**
 * Reads each request of the open `sessions` that isn't merged yet and hands on what the host says.
 * One that can't be read (offline, no login) is skipped without a word: the next look tells.
 */
export async function lookAtRequests(
  sessions: ReadonlyMap<string, Session>,
  tell: (s: string, repo: string, now: MergeRequest) => void,
): Promise<void> {
  for (const [s, session] of sessions) {
    if (session.closed !== undefined) continue;
    for (const r of session.requests ?? []) {
      const repo = session.repos.find((x) => x.name === r.repo);
      if (!repo || r.state === REQUEST_STATE.MERGED) continue;
      const now = await hostOf(repo)
        .request(r.n)
        .catch(() => null);
      if (now) tell(s, r.repo, now);
    }
  }
}
