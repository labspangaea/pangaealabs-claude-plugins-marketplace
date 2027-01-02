/**
 * The addresses of a repo on its host and the host's own words, in one place for the server, the
 * CLI and the page (bundled for the browser, so nothing here imports Bun, node or Joi). GitHub's
 * and GitLab's addresses differ in every kind, so nothing else in tree-web writes one.
 */
export const HOST = { GITLAB: 'gitlab', GITHUB: 'github' } as const;
export type HostKind = (typeof HOST)[keyof typeof HOST];
export const HOSTS: readonly HostKind[] = Object.values(HOST);

/** What each host calls itself and a request to merge, and what it writes before a request's number. */
export const WORDS = {
  [HOST.GITLAB]: { host: 'GitLab', request: 'merge request', short: 'MR', mark: '!' },
  [HOST.GITHUB]: { host: 'GitHub', request: 'pull request', short: 'PR', mark: '#' },
} as const;

/** A repo's place on its host: its web URL, and which host it is when session.json says. */
export interface OnHost {
  web: string;
  host?: HostKind | undefined;
}

const hostnameOf = (web: string) => (URL.canParse(web) ? new URL(web).hostname : '');

/** The host a name says by itself: a public one, or one with `github` or `gitlab` as a label. */
export function kindByName(hostname: string): HostKind | null {
  const name = hostname.toLowerCase();
  if (/(?:^|\.)github\.|\.ghe\.com$/.test(name)) return HOST.GITHUB;
  return /(?:^|\.)gitlab\./.test(name) ? HOST.GITLAB : null;
}

/** A repo's host; a session from before hosts were kept has GitLab's unless the name says GitHub. */
export const kindOf = (repo: OnHost): HostKind =>
  repo.host ?? kindByName(hostnameOf(repo.web)) ?? HOST.GITLAB;
export const wordsOf = (repo: OnHost) => WORDS[kindOf(repo)];

const PATHS = {
  [HOST.GITLAB]: {
    issue: '/-/issues/',
    request: '/-/merge_requests/',
    commit: '/-/commit/',
    code: '/-/blob/',
    tree: '/-/tree/',
  },
  [HOST.GITHUB]: {
    issue: '/issues/',
    request: '/pull/',
    commit: '/commit/',
    code: '/blob/',
    tree: '/tree/',
  },
} as const;
type Kind = keyof (typeof PATHS)[HostKind];

/** The address in `repo` of an issue or a request (its number), a commit, or a file or folder (`<sha>/<path>`). */
export const repoUrl = (repo: OnHost, kind: Kind, ref: string | number): string =>
  `${repo.web.replace(/\/+$/, '')}${PATHS[kindOf(repo)][kind]}${String(ref)}`;

/** The address of `path` at `sha`, at `line` (`12` or `4-9`). */
export function codeUrl(repo: OnHost, sha: string, path: string, line?: string): string {
  const at = line && kindOf(repo) === HOST.GITHUB ? line.replace('-', '-L') : line;
  const file = path.split('/').map(encodeURIComponent).join('/');
  return `${repoUrl(repo, 'code', `${sha}/${file}`)}${at ? `#L${at}` : ''}`;
}

/** The number of the issue or request of `repo` that `url` is the address of; null when it is none. */
export function numberIn(repo: OnHost, kind: 'issue' | 'request', url: string): number | null {
  const start = repoUrl(repo, kind, '').toLowerCase();
  const n = url.toLowerCase().startsWith(start)
    ? /^([1-9]\d*)\/?$/.exec(url.slice(start.length))
    : null;
  return n ? Number(n[1]) : null;
}

/** The web URL of the project an issue's address is in. */
export const projectOf = (url: string) => url.replace(/(?:\/-)?\/issues\/\d+.*$/, '');

/** What a bare `#n` or `!n` is looked up in: session.json's repos, issues and requests. */
export interface RefSession {
  issue?: { repo: string; iid: number };
  issues?: readonly { repo: string; iid: number }[] | undefined;
  repos: readonly { name: string }[];
  requests?: readonly { repo: string; n: number }[] | undefined;
}

/**
 * The repo a bare `#n` or `!n` is in: the only one, or the only one the session knows it from (its
 * issues, the requests it opened). Null when that isn't one repo: it is never guessed.
 */
export function repoOfRef(s: RefSession, mark: string, n: number): string | null {
  const first = s.repos[0];
  if (first && s.repos.length === 1) return first.name;
  const issues = mark === '#' ? (s.issues ?? (s.issue ? [s.issue] : [])) : [];
  const known = issues.filter((x) => x.iid === n).map((x) => x.repo);
  const asked = (s.requests ?? []).filter((x) => x.n === n).map((x) => x.repo);
  const [name, other] = new Set(known.length ? known : asked);
  return name !== undefined && other === undefined ? name : null;
}

/** A bare `#n` or `!n` in text: after a space, a bracket, a slash or a dash (`#21–#23`, `#21/#22`). */
export const BARE_REF = String.raw`(?<=^|[\s(\[/–—])(?<ref>[#!]\d+)\b`;

/** Why the bare `ref` is no link, and what would be one; null when one repo has it (or there is none). */
export const whyLoose = (s: RefSession, ref: string): string | null =>
  s.repos.length === 0 || repoOfRef(s, ref.charAt(0), Number(ref.slice(1))) !== null
    ? null
    : `${ref} is ambiguous, so it is no link: write ${s.repos.map((x) => x.name + ref).join(' or ')}`;

/** What `tw send` and `tw split-window` say of each bare ref in `text` that links nowhere. */
export function ambiguousRefs(s: RefSession, text: string): string[] {
  const bare = text.replace(/```[\s\S]*?```|`[^`\n]*`/g, '');
  const refs = new Set([...bare.matchAll(new RegExp(BARE_REF, 'gm'))].map((m) => m[0]));
  return [...refs].flatMap((r) => whyLoose(s, r) ?? []);
}
