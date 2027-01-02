/**
 * The host a repo is on: which one (`pickHost`), and what tree-web reads and writes there, through
 * the user's own `gh` or `glab` (TREE_WEB_GH and TREE_WEB_GLAB name others). One interface
 * (`Host`), two versions; both answer in the same shapes. The reads: an issue, all its comments,
 * the images attached to them, a request's state. The writes are only what `tw do` carries out
 * (actions.ts), and none of them merges or deletes.
 */
import { tmpdir } from 'node:os';
import { viaFile } from './git';
import { HOST, WORDS, kindByName, kindOf, type HostKind, type OnHost } from './links';
import { mustShape, TEXT } from './shape';
import { startError } from './tools';
import Joi from './vendor/joi';
import { KIB, MS_PER_MINUTE } from './wire';

/** An issue as the host has it. */
export interface Issue {
  title: string;
  body: string;
  url: string;
  state: string;
  created: string;
  author: string;
  labels: string[];
}
export interface Comment {
  body: string;
  created: string;
  author: string;
  url: string;
}
/** An image a text shows that the host itself stores. */
interface Attached {
  /** The text that shows it, whole. */
  shown: string;
  alt: string;
  /** Its address there, and what it is one image by, whatever the address. */
  url: string;
  key: string;
  file: string;
  bytes: () => Promise<Uint8Array>;
}
export const REQUEST_STATE = { OPEN: 'open', MERGED: 'merged', CLOSED: 'closed' } as const;
type RequestState = (typeof REQUEST_STATE)[keyof typeof REQUEST_STATE];
/** A merge or pull request. */
export interface MergeRequest {
  n: number;
  url: string;
  title: string;
  body: string;
  state: RequestState;
  /** Once merged: the commit to deploy. */
  merged?: string;
}

/** What a comment is on. */
export interface Thread {
  kind: 'issue' | 'request';
  n: number;
}
export interface Host {
  issue: (n: number) => Promise<Issue>;
  /** Every comment a person wrote, oldest first. */
  comments: (on: Thread) => Promise<Comment[]>;
  images: (text: string) => Attached[];
  request: (n: number) => Promise<MergeRequest>;
  /** The open requests from `branch` of this project. */
  requestsFrom: (branch: string) => Promise<MergeRequest[]>;
  /** What the host says `branch` is, when a push to it is the user's own to do; else null. */
  guarded: (branch: string) => Promise<'default' | 'protected' | null>;
  open: (r: { branch: string; into: string; title: string; body: string }) => Promise<void>;
  comment: (on: Thread, body: string) => Promise<void>;
  /**
   * The id of the newest comment on an issue that the login in use wrote and that starts with `mark`;
   * null when there is none. Not in `comments`, whose shape is the contract's (contract.ts).
   */
  ownComment: (issue: number, mark: string) => Promise<number | null>;
  /** Changes a comment of an issue, by its id. */
  recomment: (issue: number, id: number, body: string) => Promise<void>;
  /** Whether anyone can read the project, without a login. */
  isPublic: () => Promise<boolean>;
  close: (issue: number) => Promise<void>;
  edit: (issue: number, body: string) => Promise<void>;
}

// ---- which host -------------------------------------------------------------------------------

const glab = () => process.env.TREE_WEB_GLAB ?? 'glab';
const gh = () => process.env.TREE_WEB_GH ?? 'gh';
/** What ssh reaches for an alias of ~/.ssh/config, such as `github.com-work`. */
const PUBLIC = { HUB: 'github.com', LAB: 'gitlab.com' } as const;
const SSH_NAMES: Readonly<Record<string, string>> = {
  [PUBLIC.HUB]: PUBLIC.HUB,
  'ssh.github.com': PUBLIC.HUB,
  [PUBLIC.LAB]: PUBLIC.LAB,
  'altssh.gitlab.com': PUBLIC.LAB,
};
function sshName(alias: string): string | undefined {
  try {
    const ssh = ['ssh', '-G', '--', alias];
    const { out } = viaFile((stdout) => Bun.spawnSync(ssh, { stdout, stderr: 'ignore' }));
    return /^hostname (\S+)$/m.exec(out)?.[1]?.toLowerCase();
  } catch {
    return undefined;
  }
}

/**
 * `git@host:g/x.git`, `ssh://git@host:22/g/x.git` or `https://[user@]host/g/x.git` → the web URL;
 * null for any other. An alias in ~/.ssh/config of a public host is that host.
 */
export function remoteWeb(remote: string, resolve = sshName): string | null {
  const named = (host: string) =>
    kindByName(host) !== null && SSH_NAMES[host] === host
      ? host
      : (SSH_NAMES[resolve(host) ?? ''] ?? host);
  const scp = /^[\w.-]+@([\w.-]+):(?!\/)(.+?)(?:\.git)?\/?$/.exec(remote);
  if (scp?.[1] && scp[2]) return `https://${named(scp[1])}/${scp[2]}`;
  if (!URL.canParse(remote)) return null;
  const url = new URL(remote);
  const project = url.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  if (!project) return null;
  if (url.protocol === 'ssh:') return `https://${named(url.hostname)}/${project}`;
  // `host` has the port and never the user or token.
  return url.protocol === 'https:' || url.protocol === 'http:'
    ? `${url.protocol}//${url.host}/${project}`
    : null;
}

/**
 * Whether `tool` holds a login for `hostname`, read on this machine. Its answer is a token, so it
 * never goes through a file (`viaFile`): an empty one, which Bun may have lost, is asked for again.
 */
function signedIn(tool: string, args: string[]): boolean {
  const answered = () => {
    const p = Bun.spawnSync([tool, ...args], { stdout: 'pipe', stderr: 'ignore', cwd: tmpdir() });
    return p.exitCode === 0 && p.stdout.toString().trim() !== '';
  };
  try {
    return answered() || answered();
  } catch {
    return false;
  }
}

/**
 * The host of the repo at `web`: the setting `hosts.<name>`, else what the name says, else the one
 * of `gh` and `glab` that is signed in there. A throw says which setting to make when none tells.
 */
export function pickHost(web: string, set: Readonly<Record<string, HostKind>> = {}): HostKind {
  const { hostname } = new URL(web);
  const known = set[hostname] ?? kindByName(hostname);
  if (known) return known;
  const github = signedIn(gh(), ['auth', 'token', AT_HOST, hostname]);
  const gitlab = signedIn(glab(), ['config', 'get', 'token', '--host', hostname]);
  if (github !== gitlab) return github ? HOST.GITHUB : HOST.GITLAB;
  throw new Error(
    `can't tell whether ${hostname} is GitHub or GitLab. Set it with: tw config set hosts.${hostname} github (or gitlab)`,
  );
}

// ---- the tools ----------------------------------------------------------------------------------

const MIB = KIB * KIB;
const MAX_IMAGE_MIB = 10;
/** The largest image taken from a host. */
export const MAX_IMAGE = MAX_IMAGE_MIB * MIB;
export const TOO_BIG = `the image is over ${String(MAX_IMAGE_MIB)} MB`;
const MAX_ANSWER_MIB = 50;
const PAGE = 100;
/** At most this many pages of comments: past it the read fails and says so. */
const MAX_PAGES = 50;

interface Call {
  method?: 'POST' | 'PUT' | 'PATCH';
  body?: object;
  headers?: string[];
  max?: number;
}
const AT_HOST = '--hostname';
class ToolError extends Error {}
/** A host's own command: `gh` or `glab`, or a stand-in. */
interface Tool {
  kind: HostKind;
  bin: string;
}
const toolOf = (kind: HostKind): Tool => ({ kind, bin: kind === HOST.GITHUB ? gh() : glab() });

async function run(cmd: string[], input?: string, max = MAX_ANSWER_MIB * MIB) {
  let p;
  try {
    p = Bun.spawn(cmd, {
      cwd: tmpdir(),
      env: process.env,
      stdin: input === undefined ? 'ignore' : new Blob([input]),
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: MS_PER_MINUTE,
      maxBuffer: max,
      windowsHide: true,
    });
  } catch (err) {
    throw startError(cmd[0] ?? '', err);
  }
  const [out, err, code] = await Promise.all([
    // Not `bytes()`: of an output that comes in more than one piece Bun 1.3 gives an ArrayBuffer there.
    new Response(p.stdout).arrayBuffer().then((x) => new Uint8Array(x)),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  return { out, err: err.trim(), code };
}

/** `gh api` or `glab api`, as bytes; a throw carries the tool's own first line. */
async function call(tool: Tool, hostname: string, endpoint: string, c: Call = {}) {
  const cmd = [tool.bin, 'api', endpoint, AT_HOST, hostname];
  if (c.method) cmd.push('--method', c.method, '--input', '-');
  for (const h of [...(c.headers ?? []), ...(c.body ? ['Content-Type: application/json'] : [])])
    cmd.push('-H', h);
  const r = await run(cmd, c.body && JSON.stringify(c.body), c.max);
  if (c.max !== undefined && r.out.length >= c.max) throw new Error(TOO_BIG);
  if (r.code === 0) return r.out;
  const said = r.err.split('\n')[0] ?? '';
  throw new ToolError(`${WORDS[tool.kind].host} ${endpoint}: ${said || `exit ${String(r.code)}`}`);
}

/** The logins `gh` or `glab` has on `hostname`, the active one first. */
async function logins(tool: Tool, hostname: string): Promise<string[]> {
  const r = await run([tool.bin, 'auth', 'status', AT_HOST, hostname]).catch(() => null);
  const text = r ? `${Buffer.from(r.out).toString()}\n${r.err}` : '';
  const found = text.split(/(?=Logged in to )/).flatMap((part) => {
    const name = /^Logged in to \S+ (?:account|as) (\S+)/.exec(part)?.[1];
    return name ? [{ name, active: !/Active account: false/.test(part) }] : [];
  });
  return [...found.filter((x) => x.active), ...found.filter((x) => !x.active)].map((x) => x.name);
}

/** Who the tool is on `hostname`, and what to run for another login. */
export async function loginText(
  hostname: string,
  kind: HostKind,
  tool = toolOf(kind),
): Promise<string> {
  const name = kind === HOST.GITHUB ? 'gh' : 'glab';
  const [active, ...others] = await logins(tool, hostname);
  if (active === undefined)
    return `${name} is not logged in to ${hostname}: ${name} auth login --hostname ${hostname}`;
  const way =
    others.length && kind === HOST.GITHUB
      ? `also logged in: ${others.join(', ')} (gh auth switch --hostname ${hostname} --user ${others[0] ?? ''})`
      : `for another account: ${name} auth login --hostname ${hostname}`;
  return `${name} uses the login ${active} on ${hostname}; ${way}`;
}

const DEFAULT_BRANCH = Joi.object<{ default_branch?: string | null }>({
  default_branch: TEXT.allow(null),
});
const BRANCH = Joi.object<{ protected: boolean }>({ protected: Joi.boolean().required() });

/** The parts both hosts share: JSON calls whose refusal says who is logged in, and paging. */
function client(repo: OnHost, tool: Tool, base: string) {
  const { host, hostname, pathname } = new URL(repo.web);
  const api = async (path: string, c?: Call): Promise<unknown> => {
    try {
      const out = await call(tool, host, `${base}${path}`, c);
      return JSON.parse(Buffer.from(out).toString() || 'null');
    } catch (err) {
      if (!(err instanceof ToolError) || !/\b40[134]\b|auth|log ?in/i.test(err.message)) throw err;
      const seen = await call(tool, host, base).then(
        () => true,
        () => false,
      );
      if (seen && !c?.method) throw err;
      const what = seen ? 'may not do this in' : "can't see";
      throw new Error(
        `${err.message}. The login in use ${what} ${pathname.slice(1)}: ${await loginText(hostname, tool.kind, tool)}`,
        { cause: err },
      );
    }
  };
  const all = async (path: string, c?: Call): Promise<unknown[]> => {
    const items: unknown[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const more = page > 1 ? `&page=${String(page)}` : '';
      const got = await api(`${path}?per_page=${String(PAGE)}${more}`, c);
      if (!Array.isArray(got)) throw new Error(`${path}: expected a list`);
      items.push(...(got as unknown[]));
      if (got.length < PAGE) return items;
    }
    throw new Error(`${path}: over ${String(MAX_PAGES * PAGE)} comments`);
  };
  const write = async (method: Call['method'] & string, path: string, body: object) => {
    await api(path, { method, body });
  };
  /** `Host.guarded`; `also` looks at a branch the host does not have yet. */
  const guarded = async (branch: string, also = () => Promise.resolve(false)) => {
    const main = mustShape(base, await api(''), DEFAULT_BRANCH).default_branch;
    // A project with none is empty: its first push makes the default one.
    if ((main ?? branch) === branch) return 'default';
    const path = `/branches/${encodeURIComponent(branch)}`;
    const there = await api(path).catch((err: unknown) => {
      // `api` keeps the tool's own error only when the login does see the project.
      if (err instanceof ToolError && /\b404\b/.test(err.message)) return null;
      throw err;
    });
    const kept = there === null ? await also() : mustShape(path, there, BRANCH).protected;
    return kept ? 'protected' : null;
  };
  /** The login in use, as `schema` finds it in the host's answer. */
  const me = async <T>(schema: Joi.ObjectSchema<T>): Promise<T> => {
    const out = await call(tool, host, 'user');
    return mustShape('user', JSON.parse(Buffer.from(out).toString()), schema);
  };
  return { host, pathname, api, all, write, guarded, me };
}

/** `Host.ownComment`'s choice among an issue's comments, each with its author. */
function newestOwn(
  comments: { id: number; created_at: string; body?: string | null; by: string | undefined }[],
  login: string,
  mark: string,
): number | null {
  const own = comments.filter((c) => c.by === login && (c.body ?? '').startsWith(mark));
  return own.sort((a, b) => a.created_at.localeCompare(b.created_at)).at(-1)?.id ?? null;
}

/** The attached images `pattern` finds in `text`, as `make` reads each match; null: not one. */
const found = (text: string, pattern: RegExp, make: (m: RegExpExecArray) => Attached | null) =>
  [...text.matchAll(pattern)].flatMap((m) => make(m) ?? []);

const byDate = (a: Comment, b: Comment) => a.created.localeCompare(b.created);
const UNKNOWN = '?';
const WHO = (key: string) =>
  Joi.object({ [key]: TEXT.required() })
    .unknown()
    .allow(null);

// ---- GitLab ---------------------------------------------------------------------------------------

interface LabIssue {
  title: string;
  description: string | null;
  labels?: string[];
  web_url: string;
  state: string;
  created_at: string;
  author?: { username: string } | null;
}
const LAB_ISSUE = Joi.object<LabIssue>({
  title: TEXT.required(),
  description: TEXT.allow(null).required(),
  labels: Joi.array().items(TEXT),
  web_url: TEXT.required(),
  state: TEXT.required(),
  created_at: TEXT.required(),
  author: WHO('username'),
});
interface LabNote {
  id?: number;
  body: string;
  system: boolean;
  created_at: string;
  author?: { username: string } | null;
}
const LAB_NOTES = Joi.array().items(
  Joi.object<LabNote>({
    id: Joi.number(),
    body: TEXT.required(),
    system: Joi.boolean().required(),
    created_at: TEXT.required(),
    author: WHO('username'),
  }),
);
const LAB_LOGIN = Joi.object<{ username: string }>({ username: TEXT.required() });
const LAB_PROJECT = Joi.object<{ visibility: string }>({ visibility: TEXT.required() });
const LAB_OWN = Joi.array().items(
  Joi.object<LabNote & { id: number }>({
    id: Joi.number().required(),
    body: TEXT.required(),
    created_at: TEXT.required(),
    author: WHO('username'),
  }),
);
interface LabRequest {
  iid: number;
  web_url: string;
  title: string;
  description: string | null;
  state: string;
  sha?: string | null;
  merge_commit_sha?: string | null;
  squash_commit_sha?: string | null;
}
const COMMIT = TEXT.allow(null);
const LAB_PROTECTED = Joi.array().items(Joi.object<{ name: string }>({ name: TEXT.required() }));
const literal = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, String.raw`\$&`);
const LAB_REQUEST = Joi.object<LabRequest>({
  iid: Joi.number().required(),
  web_url: TEXT.required(),
  title: TEXT.required(),
  description: TEXT.allow(null).required(),
  state: TEXT.required(),
  sha: COMMIT,
  merge_commit_sha: COMMIT,
  squash_commit_sha: COMMIT,
});
/**
 * An upload in markdown: `![alt](/uploads/<secret>/<file>)`, the same under the project's web URL,
 * or `/-/project/<id>/uploads/…`, maybe with GitLab's `{width=… height=…}` after it.
 */
const LAB_IMAGE =
  /!\[([^\]\n]*)\]\(((?:https?:\/\/[^/\s)]+)?(?:\/[^\s)]*?)?\/uploads\/([0-9a-f]{32})\/([^/\s)]+))\)(\{[^}\n]*\})?/g;

const labRequest = (r: LabRequest): MergeRequest => {
  const merged = r.state === REQUEST_STATE.MERGED;
  const sha = r.merge_commit_sha ?? r.squash_commit_sha ?? r.sha;
  const open = r.state === 'opened' || r.state === 'locked';
  return {
    n: r.iid,
    url: r.web_url,
    title: r.title,
    body: r.description ?? '',
    state: merged ? REQUEST_STATE.MERGED : open ? REQUEST_STATE.OPEN : REQUEST_STATE.CLOSED,
    ...(merged && sha ? { merged: sha } : {}),
  };
};

function gitlab(repo: OnHost, tool: Tool): Host {
  const id = encodeURIComponent(new URL(repo.web).pathname.slice(1));
  const { host, pathname, api, all, write, guarded, me } = client(repo, tool, `projects/${id}`);
  const issueAt = (n: number) => `/issues/${String(n)}`;
  const at = (on: Thread) =>
    on.kind === 'issue' ? issueAt(on.n) : `/merge_requests/${String(on.n)}`;
  /** The API path of an upload of this host's; null for an address elsewhere. */
  const uploadAt = (url: string, rest: string): string | null => {
    if (url.startsWith('/uploads/')) return `projects/${id}/uploads/${rest}`;
    const full = `https://${host}`;
    if (!URL.canParse(url, full)) return null;
    const u = new URL(url, full);
    if (u.host !== host) return null;
    const byId = /^\/-\/project\/(\d+)\/uploads\//.exec(u.pathname)?.[1];
    if (byId !== undefined) return `projects/${byId}/uploads/${rest}`;
    return u.pathname.startsWith(`${pathname}/uploads/`) ? `projects/${id}/uploads/${rest}` : null;
  };
  return {
    issue: async (n) => {
      const i = mustShape(issueAt(n), await api(issueAt(n)), LAB_ISSUE);
      return {
        title: i.title,
        body: i.description ?? '',
        url: i.web_url,
        state: i.state,
        created: i.created_at,
        author: i.author?.username ?? UNKNOWN,
        labels: i.labels ?? [],
      };
    },
    comments: async (on) => {
      const path = `${at(on)}/notes`;
      const page = `${repo.web}/-${at(on)}`;
      return mustShape(path, await all(path), LAB_NOTES)
        .filter((x) => !x.system)
        .map((x) => ({
          body: x.body,
          created: x.created_at,
          author: x.author?.username ?? UNKNOWN,
          url: x.id ? `${page}#note_${String(x.id)}` : page,
        }))
        .sort(byDate);
    },
    images: (text) =>
      found(text, LAB_IMAGE, ([shown, alt = '', url = '', secret = '', file = '']) => {
        const path = uploadAt(url, `${secret}/${file}`);
        return path === null
          ? null
          : {
              shown,
              alt,
              url,
              key: path,
              file,
              bytes: () => call(tool, host, path, { max: MAX_IMAGE + 1 }),
            };
      }),
    request: async (n) => {
      const path = `/merge_requests/${String(n)}`;
      return labRequest(mustShape(path, await api(path), LAB_REQUEST));
    },
    requestsFrom: async (branch) => {
      const path = `/merge_requests?state=opened&source_branch=${encodeURIComponent(branch)}`;
      return mustShape(path, await api(path), Joi.array().items(LAB_REQUEST)).map(labRequest);
    },
    // A name with a `*` protects branches that are not there yet.
    guarded: (branch) =>
      guarded(branch, async () => {
        const path = '/protected_branches';
        return mustShape(path, await all(path), LAB_PROTECTED).some(({ name }) =>
          new RegExp(`^${name.split('*').map(literal).join('.*')}$`).test(branch),
        );
      }),
    open: (r) =>
      write('POST', '/merge_requests', {
        source_branch: r.branch,
        target_branch: r.into,
        title: r.title,
        description: r.body,
      }),
    comment: (on, body) => write('POST', `${at(on)}/notes`, { body }),
    ownComment: async (n, mark) => {
      const path = `${issueAt(n)}/notes`;
      const [{ username }, notes] = await Promise.all([me(LAB_LOGIN), all(path)]);
      const read = mustShape(path, notes, LAB_OWN);
      return newestOwn(
        read.map((x) => ({ ...x, by: x.author?.username })),
        username,
        mark,
      );
    },
    recomment: (n, note, body) => write('PUT', `${issueAt(n)}/notes/${String(note)}`, { body }),
    isPublic: async () => mustShape(pathname, await api(''), LAB_PROJECT).visibility === 'public',
    close: (n) => write('PUT', issueAt(n), { state_event: 'close' }),
    edit: (n, description) => write('PUT', issueAt(n), { description }),
  };
}

// ---- GitHub ---------------------------------------------------------------------------------------

interface HubIssue {
  title: string;
  body?: string | null;
  body_html?: string | null;
  labels?: { name: string }[];
  html_url: string;
  state: string;
  created_at: string;
  user?: { login: string } | null;
  pull_request?: object;
}
const HUB_TEXT = { body: TEXT.allow(null), body_html: TEXT.allow(null), html_url: TEXT.required() };
const HUB_ISSUE = Joi.object<HubIssue>({
  ...HUB_TEXT,
  title: TEXT.required(),
  labels: Joi.array().items(Joi.object({ name: TEXT.required() })),
  state: TEXT.required(),
  created_at: TEXT.required(),
  user: WHO('login'),
  pull_request: Joi.object(),
});
type HubComment = Pick<HubIssue, 'body' | 'body_html' | 'html_url' | 'created_at' | 'user'>;
const HUB_COMMENTS = Joi.array().items(
  Joi.object<HubComment>({ ...HUB_TEXT, created_at: TEXT.required(), user: WHO('login') }),
);
const HUB_LOGIN = Joi.object<{ login: string }>({ login: TEXT.required() });
const HUB_REPO = Joi.object<{ private: boolean }>({ private: Joi.boolean().required() });
const HUB_OWN = Joi.array().items(
  Joi.object<Pick<HubComment, 'body' | 'created_at' | 'user'> & { id: number }>({
    id: Joi.number().required(),
    body: TEXT.allow(null),
    created_at: TEXT.required(),
    user: WHO('login'),
  }),
);
interface HubRequest {
  number: number;
  html_url: string;
  title: string;
  body?: string | null;
  state: string;
  merged_at?: string | null;
  merge_commit_sha?: string | null;
}
const HUB_REQUEST = Joi.object<HubRequest>({
  number: Joi.number().required(),
  html_url: TEXT.required(),
  title: TEXT.required(),
  body: TEXT.allow(null),
  state: TEXT.required(),
  merged_at: TEXT.allow(null),
  merge_commit_sha: COMMIT,
});
const hubRequest = (r: HubRequest): MergeRequest => ({
  n: r.number,
  url: r.html_url,
  title: r.title,
  body: r.body ?? '',
  state: r.merged_at
    ? REQUEST_STATE.MERGED
    : r.state === 'open'
      ? REQUEST_STATE.OPEN
      : REQUEST_STATE.CLOSED,
  ...(r.merged_at && r.merge_commit_sha ? { merged: r.merge_commit_sha } : {}),
});

const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
/** An image in markdown, or the `<img>` tag GitHub writes for a pasted one. */
const HUB_IMAGE = /!\[([^\]\n]*)\]\((https:\/\/[^\s)]+)\)|<img\b[^>\n]*>/g;
const attribute = (tag: string, name: string) =>
  new RegExp(String.raw`\s${name}="([^"]*)"`).exec(tag)?.[1] ?? '';
/** The body and, beside it, the page GitHub makes of it, whose image addresses are signed. */
const FULL = ['Accept: application/vnd.github.full+json'];
/** GitHub's own image servers that ask for no login (their address is signed, or it is public). */
const HUB_FILES = new Set([
  'private-user-images.githubusercontent.com',
  'user-images.githubusercontent.com',
]);

/** The bytes at `url`, with no login and no redirect, given up past the size limit. */
async function download(url: string): Promise<Uint8Array> {
  const r = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(MS_PER_MINUTE) });
  if (!r.ok || !r.body) throw new Error(`HTTP ${String(r.status)}`);
  const parts: Uint8Array[] = [];
  const body: ReadableStream<Uint8Array> = r.body;
  const reader = body.getReader();
  let size = 0;
  for (let got = await reader.read(); !got.done; got = await reader.read()) {
    size += got.value.length;
    if (size > MAX_IMAGE) throw new Error(TOO_BIG);
    parts.push(got.value);
  }
  return Buffer.concat(parts);
}

function github(repo: OnHost, tool: Tool): Host {
  const path = new URL(repo.web).pathname.slice(1);
  const { host, api, all, write, guarded, me } = client(repo, tool, `repos/${path}`);
  const issueAt = (n: number) => `/issues/${String(n)}`;
  // An attachment opens only with a browser's login. The page GitHub makes of a text has a signed
  // address for each, good for minutes and with the attachment's id in it. Kept here only.
  const signed = new Map<string, string>();
  const keep = (html: string | null | undefined) => {
    for (const [tag] of (html ?? '').matchAll(/<img\b[^>]*>/g)) {
      const src = attribute(tag, 'src').replaceAll('&amp;', '&');
      const id = new RegExp(UUID).exec(src.split('?')[0] ?? '')?.[0];
      if (id !== undefined && isFile(src)) signed.set(id, src);
    }
  };
  /** An address of the host's own image store, that a plain GET may ask for. */
  const isFile = (url: string): boolean => {
    if (!URL.canParse(url)) return false;
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    return host === PUBLIC.HUB ? HUB_FILES.has(u.host) : u.host === `media.${host}`;
  };
  const attachment = (url: string): string | undefined => {
    if (isFile(url)) return url;
    const u = new URL(url);
    const own = /^\/(?:user-attachments|[^/]+\/[^/]+)\/assets\//.test(u.pathname);
    const id = new RegExp(`/(${UUID})$`).exec(u.pathname)?.[1];
    return u.host === host && own && id !== undefined ? (signed.get(id) ?? '') : undefined;
  };
  return {
    issue: async (n) => {
      const i = mustShape(issueAt(n), await api(issueAt(n), { headers: FULL }), HUB_ISSUE);
      if (i.pull_request) throw new Error(`${path}#${String(n)} is a pull request, not an issue`);
      keep(i.body_html);
      return {
        title: i.title,
        body: i.body ?? '',
        url: i.html_url,
        state: i.state,
        created: i.created_at,
        author: i.user?.login ?? UNKNOWN,
        labels: (i.labels ?? []).map((l) => l.name),
      };
    },
    comments: async (on) => {
      const at = `${issueAt(on.n)}/comments`;
      return mustShape(at, await all(at, { headers: FULL }), HUB_COMMENTS)
        .map((c) => {
          keep(c.body_html);
          const author = c.user?.login ?? UNKNOWN;
          return { body: c.body ?? '', created: c.created_at, author, url: c.html_url };
        })
        .sort(byDate);
    },
    images: (text) =>
      found(text, HUB_IMAGE, ([shown, alt = '', src]) => {
        const url = src ?? attribute(shown, 'src');
        const from = URL.canParse(url) ? attachment(url) : undefined;
        if (from === undefined) return null;
        return {
          shown,
          alt: src === undefined ? attribute(shown, 'alt').replace(/[\\[\]]/g, '') : alt,
          url,
          key: new RegExp(UUID).exec(url)?.[0] ?? url,
          file: url.split('/').at(-1) ?? url,
          bytes: () =>
            from
              ? download(from)
              : Promise.reject(new Error('GitHub gave no address to fetch it from')),
        };
      }),
    request: async (n) => {
      const at = `/pulls/${String(n)}`;
      return hubRequest(mustShape(at, await api(at), HUB_REQUEST));
    },
    requestsFrom: async (branch) => {
      const head = encodeURIComponent(`${path.split('/')[0] ?? ''}:${branch}`);
      const at = `/pulls?state=open&head=${head}`;
      return mustShape(at, await api(at), Joi.array().items(HUB_REQUEST)).map(hubRequest);
    },
    guarded: (branch) => guarded(branch),
    open: (r) =>
      write('POST', '/pulls', { title: r.title, head: r.branch, base: r.into, body: r.body }),
    comment: (on, body) => write('POST', `${issueAt(on.n)}/comments`, { body }),
    ownComment: async (n, mark) => {
      const at = `${issueAt(n)}/comments`;
      const [{ login }, comments] = await Promise.all([me(HUB_LOGIN), all(at)]);
      const read = mustShape(at, comments, HUB_OWN);
      return newestOwn(
        read.map((x) => ({ ...x, by: x.user?.login })),
        login,
        mark,
      );
    },
    recomment: (_, id, body) => write('PATCH', `/issues/comments/${String(id)}`, { body }),
    isPublic: async () => !mustShape(path, await api(''), HUB_REPO).private,
    close: (n) => write('PATCH', issueAt(n), { state: 'closed' }),
    edit: (n, body) => write('PATCH', issueAt(n), { body }),
  };
}

/** What tree-web reads and writes in `repo`, on the host it is on; `lab` stands in for `glab`. */
export const hostOf = (repo: OnHost): Host =>
  kindOf(repo) === HOST.GITHUB
    ? github(repo, toolOf(HOST.GITHUB))
    : gitlab(repo, toolOf(HOST.GITLAB));
