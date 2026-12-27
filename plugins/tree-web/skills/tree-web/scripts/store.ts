/**
 * A session saved as a markdown snapshot, a snapshot restored as a session, the store's index, and
 * the git store they live in. A save is one folder, `<store>/sessions/<s>/<yyyymmdd-hhmmss>/`
 * (UTC, as a run id starts), laid out like the session and readable on GitHub or GitLab, beside
 * the session's images, which every save of it shares:
 *
 *   sessions/<s>/assets/<name>         each image of the session, once: its name is its bytes' sha256
 *   sessions/<s>/<stamp>/              one save:
 *     save.json                        session, time, host, profile, title, issue, closed, left
 *                                      out, the images it links (`assets`) and its `content` hash
 *     session.json  session.md         the session; each repo with `code`, where its checkout stands
 *     brief.md                         what `tw brief` printed
 *     chat.jsonl  chat.md              the chat as is, and as a conversation (acks left out)
 *     screens.json  runs/<id>.json     the screenshots' list, every run record
 *     progress.json                    what the work consists of, and how far each item is
 *     asks.md  asks/<id>.json          the approvals, without their challenge, signature and keys
 *     asks/<id>/<k>-<pane>.md          an approval's pinned copies
 *     <n>-<window>/<n>-<pane>.md       an md pane
 *     <n>-<window>/<n>-<pane>.log.md   a log pane, in a fenced block
 *     <n>-<window>/<n>-<pane>.tree.md  a tree pane's ASCII render, in a fenced block
 *     <n>-<window>/<n>-<pane>.tree.json  …and its input, so a restored tree still takes `tw decide`
 *
 * In every md, a session image's link `/api/s/<s>/asset/<name>` is made relative to the shared
 * folder (`../assets/<name>` from the save's root, `../../assets/<name>` from a window), so the store
 * shows the image; restore turns it back. An image already in the shared folder is not written
 * again, and a save whose `content` (`contentOf`) equals the newest save's, made in the same
 * profile, writes nothing at all: ✓ unchanged. In the git store a save keeps the newest
 * KEPT_SAVES of the session in its profile; the older ones leave the branch and stay in its history,
 * where `tw resume --at` finds them (`pruneSaves`, `prunedSaves`). A save an older version made
 * has its own `assets/`: a restore refuses it (`refuseOldSave`). Every text file passes the
 * guard first (`guardFiles`): code's redaction of secrets and personal data on every one, and the
 * judge (when the session's is on) only on the run logs (`.log.md`), the one text that was redacted
 * but never judged when it was written; every other text was judged then. Images (screenshots,
 * issue uploads) go in as they are: the guard reads only text. A held file is the line
 * `> Held by the guard (<label>)`, and when the guard can't run nothing is written. Left out: an
 * ask's `challenge`, `assertion`, `credential` and `passkeys`, session.json's `guard.credential`, a
 * detached run's `.worker.log` (its raw output, never guarded), the guard's records (a held
 * message's holds the attack: its chat line stays, and the page and chat.md say the record stayed
 * behind; so does the marker of a line an earlier resume held, below), the save's own run record
 * (still running) and anything else in the session's folder (save.json `left_out` lists each). A
 * save says how many texts an earlier resume held that it lacks (`held_before`, `heldBefore`).
 * The root's own files (the page token, passkeys, paired devices, tls/) are never read.
 *
 * A save and a restore are chains (chain.ts), so `tw save` and `tw resume` can run them as tw.ts's
 * other chains: `writeSnapshot` and `restoreSnapshot` return the run record (not saved), one step
 * per phase (`saveSteps`, `restoreSteps`) and an output that says what each phase did (counts,
 * held files, left-out paths). Every decision in them is code's.
 *
 * A restore (`restoreSnapshot`) reads a save as it is; `tw resume` (`storeResume`) first passes
 * every text a restore reads through the guard's in-check, the judge included, since anyone who can
 * push to the store can edit it (`guardSave`; a chat line with no free text skips the judge, and a
 * held line comes back as a marker in its place, chatline.ts) and every name of a file that
 * tree-web does not write itself (savename.ts: a held one's file is left out), and finds each repo's
 * checkout on this machine (`planRepos`), adding a worktree of the saved branch when it has to, or at
 * the session's pinned commit when the remote has no such branch (`fetchWorktree`). `tw resume`
 * alone lists the store's sessions (`storeSessions`), their titles guarded the same way. `tw resume
 * <query>` picks the session in code first (`findSession`, `pickSession`): an
 * exact id, else the one fuzzy match of its id, title, issue and host clear of the rest; none, and
 * it lists the ranked candidates instead.
 *
 * The git store (`storeSave`, `setStore`): a private git repo the user chose, `<root>/store.json`
 * `{url, set, by}`, cloned at `<root>/store/` partial and sparse (`cloneSparse`):
 * every commit and tree, and on disk the root files (index.json, sessions.md) and only the
 * sessions this machine saved or resumed, whose files' bytes git fetches when the save or the
 * resume checks them out (`pullStore`); the index still lists every session (`buildIndex`). A
 * public repo is refused, at the setting and at every save (`refusePublic`: an anonymous
 * `git ls-remote`). A GitLab store whose branch is protected against the user's push is said at the
 * setting (`protectionNote`). `tw save` is the save chain with three git
 * steps before it (store, public, pull) and two after (commit, push); the push retries a rejected
 * push after a rebase, regenerating the derived index files on a conflict. Every git step in the
 * clone holds the store's lock (`withStoreLock`).
 *
 * tw.ts imports this module, so it never imports tw.ts (lint.ts refuses an import cycle): what
 * only tw.ts reads (`tw brief`, a tree rendered at the pinned sha) comes in as `views`.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  type Dirent,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import Joi from './vendor/joi';
import { KEPT_ASIDE_DAYS, setAsideIfAny } from './aside';
import { LEVEL, pipe, runChain, runId, type RunRecord, type Steps } from './chain';
import { checkoutsHere, gitOut, isCheckout, remoteKey, remotesFor } from './checkout';
import { hasNoFreeText, heldLine, heldNameFiles, heldNameLine, isHeldMarker } from './chatline';
import { imageStem, letterDigest } from './digest';
import { defaultDeps, guardTexts, redactAll, type GuardDeps, type GuardResult } from './guard';
import { withLock, withLongLock } from './lock';
import { field, isObject } from './narrow';
import {
  ASKS_DIR,
  ASSETS_DIR,
  LOG_MD,
  MD,
  PROGRESS_FILE,
  REFUSED,
  RUNS_DIR,
  SAVE_FILE,
  SCREENS_FILE,
  SESSION_FILE,
  heldNames,
  isOurName,
  namesToJudge,
  refusedName,
  saveFiles,
  stemOf,
  type SaveName,
} from './savename';
import { remoteWeb } from './host';
import { HOST, kindOf } from './links';
import { SESSION_SCHEMA, type Repo, type Session } from './session';
import { TEXT, mustShape, shaped } from './shape';
import { bringSteps, trustSteps } from './steps';
import { drawable, renderAscii } from './tree';
import {
  ASK_STATE,
  ASSET_NAME,
  CHAT_FILE,
  CHAT_KIND,
  GUARD_MODE,
  MS_PER_SECOND,
  PANE_FILE,
  PROFILE,
  PROFILES,
  RUN_ID,
  SESSION_ID,
  SHORT_SHA,
  WINDOW_DIR,
  assetUrl,
  type Profile,
} from './wire';

/** What only tw.ts reads, passed in: its `brief` and `treeAscii`. */
interface SessionViews {
  brief: (root: string, s: string) => string;
  treeAscii: (root: string, s: string, pane: string) => { ok: boolean; ascii: string };
}

/** The open MR (GitLab) or PR (GitHub) of a checkout's branch. */
interface OpenMr {
  url: string;
  title: string;
}

/** Where a session repo's checkout stands at the save: what a resume needs to bring it back. */
interface RepoCode {
  path: string;
  /** Null on a detached HEAD. */
  branch: string | null;
  head: string;
  /** The branch's remote (origin when it tracks none), its fetch URL without a user or token. */
  remote?: { name: string; url: string };
  /** `origin/<branch>`, or null when the branch tracks none. */
  upstream: string | null;
  /**
   * Commits not pushed: on HEAD and not on the upstream, or with no upstream on no remote branch at
   * all (a branch never pushed). Absent when git can't count them (no commit yet).
   */
  ahead?: number;
  /** Commits on the upstream and not on HEAD; with an upstream. */
  behind?: number;
  /** The entries `git status` lists: changed, staged or untracked. */
  dirty: number;
  mr?: OpenMr;
}

interface SnapshotDeps {
  guard: GuardDeps;
  /** The open MR or PR of `branch`; undefined when there is none or it can't be told (no tool, offline). */
  findMr: (repo: { path: string; remote: string; branch: string }) => Promise<OpenMr | undefined>;
}

export interface SnapshotOptions {
  views: SessionViews;
  deps?: Partial<SnapshotDeps>;
  /** When the save is (its folder's name); now when not given. */
  now?: Date;
  /** The machine it is saved on; os.hostname() when not given. */
  host?: string;
  /** The profile it is saved in: save.json records it; the other profile's resume refuses it. */
  profile: Profile;
  /** The save's own run record (tw.ts writes it as running before the steps): left out. */
  self?: string;
  /** The store is a git clone, whose history keeps a save that leaves it: prune (`pruneSaves`). */
  prune?: boolean;
  /** Save even when the newest save's `content` is this one's: the store lost files of it. */
  again?: boolean;
}

/** A file of the session not copied into a save, and why. */
interface LeftOut {
  path: string;
  why: string;
}

export interface RestoreOptions {
  /** Each session repo's checkout on this machine, by repo name. */
  repos?: Readonly<Record<string, string>>;
  /** Overwrite a local session that changed after the save. */
  force?: boolean;
}

/** `save.json`: what the index reads of a save. */
interface Save {
  s: string;
  at: string;
  host: string;
  /** The profile it was saved in; none in a save from before, which is work's (`savedIn`). */
  profile?: Profile;
  title: string;
  issue: { repo: string; iid: number; url: string };
  closed?: string;
  left_out: LeftOut[];
  /**
   * The images the save links, by name, each in `sessions/<s>/assets/`. A save
   * of an older version has none: its images are in its own `assets/` (`refuseOldSave`).
   */
  assets?: string[];
  /** The session's own files' hash (`contentOf`); a save from before the shared images has none. */
  content?: string;
}

const SAVE_SCHEMA = Joi.object<Save>({
  s: TEXT.required(),
  at: TEXT.required(),
  host: TEXT.required(),
  profile: Joi.string().valid(...PROFILES),
  title: TEXT.required(),
  issue: Joi.object({
    repo: TEXT.required(),
    iid: Joi.number().required(),
    url: TEXT.required(),
  }).required(),
  closed: TEXT,
  left_out: Joi.array()
    .items(Joi.object({ path: TEXT.required(), why: TEXT.required() }))
    .required(),
  assets: Joi.array().items(Joi.string().pattern(ASSET_NAME)),
  content: TEXT,
});

interface IndexedSave {
  at: string;
  host: string;
  /** `savedIn`; absent in an index written before profiles, whose saves are all work's. */
  profile?: Profile;
  closed: boolean;
  /** The save's folder, relative to the store. */
  dir: string;
}

/** A session in the store's index. */
interface IndexEntry {
  s: string;
  title: string;
  issue: Save['issue'];
  /** Whether the latest save is of a closed session. */
  closed: boolean;
  /** Newest first. */
  saves: IndexedSave[];
}

/** `index.json` at the store's root; `sessions.md` says the same for people. */
export interface StoreIndex {
  sessions: IndexEntry[];
}

/** A session of `index.json` as the store holds it: anyone who can push to the store may have written it. */
const INDEX_ENTRY_SCHEMA = Joi.object<IndexEntry>({
  s: Joi.string().pattern(SESSION_ID).required(),
  title: TEXT.required(),
  issue: SAVE_SCHEMA.extract('issue'),
  closed: Joi.boolean().required(),
  saves: Joi.array()
    .items(
      Joi.object({
        at: TEXT.required(),
        host: TEXT.required(),
        profile: SAVE_SCHEMA.extract('profile'),
        closed: Joi.boolean().required(),
        dir: TEXT.required(),
      }),
    )
    .required(),
});

/** The chains this module builds, as their run records name them (tw.ts runs the resume's). */
const STORE_CHAIN = {
  SAVE: 'save',
  RESTORE: 'restore',
  RESUME: 'resume',
} as const;
const SESSIONS_DIR = 'sessions';
/** The folder of a save: a run id's stamp, without its random part. */
const STAMP = /^\d{8}-\d{6}$/;
/** How many saves of a session each profile keeps on the store's branch. */
export const KEPT_SAVES = 5;
/** In an ISO time: where the minutes and the seconds end. */
const ISO_MINUTE_END = 16;
const ISO_SECOND_END = 19;
/** A held file's text starts so. */
const HELD_MARK = '> Held by the guard';
/** Why a JSON text is held when the guard's redaction left it unparsable. */
const NOT_JSON = 'no longer JSON once guarded';
/** Why a guard record in a save is held on a resume: a save leaves them out, so it was planted. */
const PLANTED_RECORD = 'a guard record, which no save holds';
/** Why a file's name is held when the guard would restore it as another (a redaction in it). */
const REWRITTEN = 'a name the guard rewrites';
/** Why a text is held for a held name in it. */
const NAMES_HELD = 'it has the name of a file that was held';
/** The store's index, at its root (`writeIndex`). */
const INDEX_FILE = 'index.json';
/** git's machine-readable output, for `status` and `worktree list`. */
const PORCELAIN = '--porcelain';
/** git's listing of paths alone, for `ls-tree` and `diff`. */
const NAME_ONLY = '--name-only';
/** What a clone checks out of the store: git's sparse checkout, in cone mode. */
const SPARSE = 'sparse-checkout';
/** A pane file's extension, PANE_FILE's third group. */
const PANE_EXT = { TREE: 'tree.json', MD: 'md', LOG: 'log' } as const;
/** A tree pane's ASCII render in a save, beside its input. */
const TREE_MD = '.tree.md';
/** The approvals for people, at a save's root. */
const ASKS_MD = 'asks.md';
/** An approval's pinned copy is write-once (tw.ts `pinPanes`). */
const READ_ONLY = 0o444;
/** How long the MR lookup (`glab`, `gh`) may take. */
const MR_TIMEOUT_MS = 10_000;
/** The ask fields that prove or name a passkey: they never leave the machine. */
const ASK_SECRETS = new Set(['challenge', 'assertion', 'credential', 'passkeys']);
/** The session's own lists, each one JSON file: a save holds them as they are. */
const LISTS: readonly string[] = [SCREENS_FILE, PROGRESS_FILE];
/** The session's own files and folders; window folders match WINDOW_DIR. */
const SESSION_ENTRIES = new Set([
  SESSION_FILE,
  CHAT_FILE,
  ...LISTS,
  RUNS_DIR,
  ASKS_DIR,
  ASSETS_DIR,
]);
/** Why a file is left out of a save. */
export const WHY = {
  WORKER_LOG: "a detached run's raw output, never guarded",
  UNKNOWN: "not part of a session's layout",
  NOT_ASK: 'not an ask record',
  SELF: "this save's own run record, still running",
  GUARD: "a guard record: the texts the guard checked, a held message's attack among them",
} as const;
/** Why a save lacks what tree-web itself wrote; a file left out for any other reason is the user's. */
const OURS: ReadonlySet<string> = new Set([WHY.WORKER_LOG, WHY.GUARD, WHY.SELF]);
/** The chain of a guard record (tw.ts `guard`): the guard's log, with the texts it checked. */
const GUARD_CHAIN = 'guard';
/** A pane's link to a session image, `/api/s/<s>/asset/<name>`, as the name's pattern (unanchored). */
const ASSET_NAME_PART = ASSET_NAME.source.slice(1, -1);

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
/** What is in `dir`, by name: a disk's own order differs between machines, and a save's may not. */
const entries = (dir: string): Dirent[] =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))
    : [];
const stampOf = (at: string) => at.slice(0, ISO_SECOND_END).replace(/[-:]/g, '').replace('T', '-');
/** The time a save's stamp says, in ms; NaN for one that is no time. */
const timeOf = (stamp: string) =>
  Date.parse(stamp.replace(/^(....)(..)(..)-(..)(..)(..)$/, '$1-$2-$3T$4:$5:$6Z'));
const minute = (at: unknown) => String(at).slice(0, ISO_MINUTE_END).replace('T', ' ');
const cell = (value: unknown) =>
  String(value ?? '')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\|/g, '\\|');
const table = (head: string[], rows: unknown[][]) =>
  [head, head.map(() => '---'), ...rows.map((r) => r.map(cell))]
    .map((r) => `| ${r.join(' | ')} |`)
    .join('\n');

function checkSession(s: string): void {
  if (!SESSION_ID.test(s))
    throw new Error(`session id ${JSON.stringify(s)} must match ${String(SESSION_ID)}`);
}

/** `text` in a fenced block whose fence is longer than any run of backticks in it. */
function fenced(text: string, info: string): string {
  const fence = '`'.repeat(Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length)) + 1);
  return `${fence}${info}\n${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${fence}\n`;
}

/** What `fenced` wrapped; a text that is no fenced block (a held file's marker) as it is. */
function unfenced(md: string): string {
  const fence = /^`{3,}/.exec(md)?.[0];
  const start = md.indexOf('\n') + 1;
  if (!fence || !md.endsWith(`\n${fence}\n`) || start <= 0) return md;
  return md.slice(start, md.length - fence.length - 1);
}

/**
 * A relative link to an image `up` folders above an md (`up`: `../` repeated), the name in group 1.
 * Not inside a longer path: `../assets/<name>` is no match in `../../assets/<name>`.
 */
const assetLink = (up: string) =>
  new RegExp(
    `(?<![\\w./-])${`${up}${ASSETS_DIR}/`.replace(/\./g, '\\.')}(${ASSET_NAME_PART})`,
    'g',
  );

/** How many folders up an md at `path` (relative to its save) reaches `sessions/<s>/`. */
const toSession = (path: string) => '../'.repeat(path.split('/').length);

/**
 * The session images' links in an md at `path` (relative to the save) made relative to the
 * session's shared `assets/` beside the save (`../assets/<name>` from the save's
 * root, `../../assets/<name>` from a window), or back to `/api/s/<s>/asset/<name>`.
 */
function relinked(s: string, path: string, text: string, back = false): string {
  const up = toSession(path);
  if (!back)
    return text.replace(
      new RegExp(`${assetUrl(s, '')}(${ASSET_NAME_PART})`, 'g'),
      `${up}${ASSETS_DIR}/$1`,
    );
  return text.replace(assetLink(up), (_m, name: string) => assetUrl(s, name));
}

function readSession(root: string, s: string): Session {
  checkSession(s);
  const file = join(root, s, SESSION_FILE);
  if (!existsSync(file)) throw new Error(`no session ${s} in ${root}`);
  return mustShape(file, JSON.parse(readFileSync(file, 'utf8')), SESSION_SCHEMA);
}

// ---- where the code is ----------------------------------------------------------------------

/** The branch checked out at `path`, or null on a detached HEAD. */
const branchAt = (path: string) => gitOut(path, ['symbolic-ref', '--short', '-q', 'HEAD']) || null;

/** Where the checkout at `path` stands, read-only; undefined when it is no git checkout. */
async function repoCode(
  path: string,
  findMr: SnapshotDeps['findMr'],
): Promise<RepoCode | undefined> {
  const head = isCheckout(path) ? gitOut(path, ['rev-parse', 'HEAD']) : null;
  if (head === null) return undefined;
  const branch = branchAt(path);
  const upstream = gitOut(path, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  const name = (branch && gitOut(path, ['config', '--get', `branch.${branch}.remote`])) || 'origin';
  const url = gitOut(path, ['remote', 'get-url', name]);
  const remote = url ? { name, url: url.replace(/\/\/[^@/]*@/, '//') } : undefined;
  const counts = upstream && gitOut(path, ['rev-list', '--left-right', '--count', 'HEAD...@{u}']);
  const [ahead, behind] = counts ? counts.split(/\s+/).map(Number) : [];
  const unpushed = upstream
    ? null
    : gitOut(path, ['rev-list', '--count', 'HEAD', '--not', '--remotes']);
  const status = gitOut(path, ['status', PORCELAIN]) ?? '';
  const mr = remote && branch ? await findMr({ path, remote: remote.url, branch }) : undefined;
  return {
    path,
    branch,
    head,
    ...(remote ? { remote } : {}),
    upstream,
    ...(ahead === undefined ? {} : { ahead, behind }),
    ...(unpushed ? { ahead: Number(unpushed) } : {}),
    dirty: status.split('\n').filter(Boolean).length,
    ...(mr ? { mr } : {}),
  };
}

/** GitLab's CLI: `glab`, or what TREE_WEB_GLAB names. */
const glabTool = () => process.env.TREE_WEB_GLAB ?? 'glab';

/** The open MR of `branch`: `gh` for a GitHub remote, else `glab` (`glabTool`); best effort. */
async function openMr(repo: { path: string; remote: string; branch: string }) {
  const web = remoteWeb(repo.remote);
  const github = web !== null && kindOf({ web }) === HOST.GITHUB;
  const cmd = github
    ? [process.env.TREE_WEB_GH ?? 'gh', 'pr', 'list', '--head', repo.branch, '--json', 'url,title']
    : [glabTool(), 'mr', 'list', '--source-branch', repo.branch, '-R', repo.remote, '-F', 'json'];
  try {
    const p = Bun.spawn(cmd, {
      cwd: repo.path,
      stdout: 'pipe',
      stderr: 'ignore',
      timeout: MR_TIMEOUT_MS,
      windowsHide: true,
    });
    const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    const first = code === 0 ? field(JSON.parse(out), 0) : undefined;
    const url = field(first, github ? 'url' : 'web_url');
    const title = field(first, 'title');
    return typeof url === 'string' && typeof title === 'string' ? { url, title } : undefined;
  } catch {
    return undefined; // no tool, offline, or not its JSON
  }
}

// ---- the texts of a save --------------------------------------------------------------------

/** A text file of the save, relative to its folder. */
interface Text {
  path: string;
  text: string;
}

type SavedRepo = Repo & { code?: RepoCode };

function sessionMarkdown(session: Session, repos: SavedRepo[], at: string, host: string): string {
  const issues = session.issues ?? [{ ...session.issue, title: session.title }];
  const code = (r: SavedRepo) => {
    const c = r.code;
    if (!c) return [r.name, r.path, 'not a git checkout', '', '', '', '', ''];
    return [
      r.name,
      c.path,
      c.branch ?? 'detached',
      c.head.slice(0, SHORT_SHA),
      c.upstream ?? 'none',
      c.ahead ?? '',
      c.dirty,
      c.mr ? `[${c.mr.title}](${c.mr.url})` : '',
    ];
  };
  return [
    `# ${session.title}`,
    '',
    `Saved ${at} on ${host}; the session was ${session.closed ? `closed ${session.closed}` : 'open'}.`,
    '',
    '## Issues',
    '',
    table(
      ['issue', 'title'],
      issues.map((i) => [`[${i.repo}#${String(i.iid)}](${i.url})`, i.title]),
    ),
    '',
    '## Repos',
    '',
    table(
      ['repo', 'ref', 'pinned sha'],
      repos.map((r) => [r.name, r.ref, r.sha]),
    ),
    '',
    '## Code',
    '',
    table(
      ['repo', 'path', 'branch', 'head', 'upstream', 'not pushed', 'dirty', 'MR'],
      repos.map(code),
    ),
    '',
    '## Steps',
    '',
    table(
      ['step', 'repo', 'command'],
      Object.entries(session.steps).map(([name, d]) => [name, d.repo, d.cmd]),
    ),
    '',
  ].join('\n');
}

/** A run's one line in chat.md: its chain and step, ✓ or ✗, and its result's text. */
function runLine(run: unknown): string {
  const step = field(field(run, 'input'), 'step');
  const result = field(field(field(run, 'output'), 'result'), 'text');
  return [
    String(field(run, 'chain') ?? 'run'),
    ...(typeof step === 'string' ? [step] : []),
    field(run, 'ok') === true ? '✓' : '✗',
    ...(typeof result === 'string' ? [result] : []),
  ].join(' ');
}

/** A run in a chat.md line's head: linked to its record, or said to have none here. */
const runRef = (id: string, here: boolean) =>
  here ? ` [run ${id}](${RUNS_DIR}/${id}.json)` : ` run ${id} (its record isn't here)`;

/** The keys chat.md shows in a line's head, or not at all. */
const CHAT_SHOWN = new Set(['ts', 'from', 'kind', 'id', 'source', 'guard', 'run', 'text']);

/** A resume's marker in chat.md: of a line it held, or of a name, with how many files it kept out. */
function markerEntry(e: Record<string, unknown>): string {
  const files = heldNameFiles(e);
  return files
    ? `**${minute(e.ts)} · guard · held**: left out on a resume: ${heldNames(files)}`
    : `**${minute(e.ts) || 'no time'} · ${String(e.was ?? 'unknown')} · held**: held by the guard on a resume; its text is not here`;
}

/**
 * One chat line in chat.md; an ack (a status under a message) is left out. A run it names links to
 * its record, when the save has it (a resume may have held it); a held line links none, since its
 * guard record stays behind (`runTexts`), and neither does a resume's marker of what it held.
 */
function chatEntry(e: Record<string, unknown>, runs: ReadonlyMap<string, Text>): string | null {
  if (e.kind === CHAT_KIND.ACK) return null;
  if (isHeldMarker(e)) return markerEntry(e);
  const head = `**${minute(e.ts)} · ${String(e.from)} · ${String(e.kind)}**`;
  if (e.kind === CHAT_KIND.HELD)
    return `${head}: held by the guard; its record, with the text, stayed on the machine that saved this`;
  if (e.kind === CHAT_KIND.WAITING)
    return `${head}: waited for the guard, which could not run; its text stayed on the machine that saved this`;
  if (e.kind === CHAT_KIND.DROPPED)
    return `${head}: an answer in words that still waited for the guard when its question was decided`;
  const id = typeof e.run === 'string' ? e.run : undefined;
  const ref = id === undefined ? '' : runRef(id, runs.has(id));
  let run: unknown;
  try {
    run = id ? JSON.parse(runs.get(id)?.text ?? 'null') : undefined;
  } catch {
    run = undefined;
  }
  if (typeof e.text === 'string') return `${head}${ref}\n\n${e.text}`;
  const summary = field(field(run, 'summary'), 'text');
  if (e.kind === CHAT_KIND.SUMMARY && typeof summary === 'string')
    return `${head}${ref}\n\n${summary}`;
  if (e.kind === CHAT_KIND.RUN) return `${head}${ref}${isObject(run) ? `: ${runLine(run)}` : ''}`;
  const rest = Object.entries(e)
    .filter(([k]) => !CHAT_SHOWN.has(k))
    .map(([k, v]) => `${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`);
  return `${head}${ref}${rest.length ? `: ${rest.join(' · ')}` : ''}`;
}

function chatTexts(
  root: string,
  s: string,
  title: string,
  runs: ReadonlyMap<string, Text>,
): Text[] {
  const file = join(root, s, CHAT_FILE);
  if (!existsSync(file)) return [];
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n').flatMap((l) => {
    try {
      const e: unknown = JSON.parse(l);
      return isObject(e) ? [e] : [];
    } catch {
      return []; // the last line, being written
    }
  });
  const md = lines.flatMap((e) => chatEntry(e, runs) ?? []);
  return [
    { path: CHAT_FILE, text },
    { path: 'chat.md', text: [`# Chat: ${title}`, ...md].join('\n\n') + '\n' },
  ];
}

/**
 * The session's run records by id, in name order: all but the save's own (still running) and the
 * guard records (`isGuardRecord`); those, a detached run's worker log and anything else in runs/
 * go to `leftOut`.
 */
function runTexts(root: string, s: string, leftOut: LeftOut[], self?: string): Map<string, Text> {
  const runs = new Map<string, Text>();
  const list = entries(join(root, s, RUNS_DIR)).sort((a, b) => a.name.localeCompare(b.name));
  for (const d of list) {
    const path = `${RUNS_DIR}/${d.name}`;
    const id = d.name.slice(0, -'.json'.length);
    if (id === self) leftOut.push({ path, why: WHY.SELF });
    else if (d.isFile() && d.name.endsWith('.json') && RUN_ID.test(id)) {
      const text = readFileSync(join(root, s, path), 'utf8');
      if (isGuardRecord(text)) leftOut.push({ path, why: WHY.GUARD });
      else runs.set(id, { path, text });
    } else
      leftOut.push({
        path,
        why: d.name.endsWith('.worker.log') ? WHY.WORKER_LOG : WHY.UNKNOWN,
      });
  }
  return runs;
}

/** The save chain's records among `runs`, and this save's own (`self`): `contentOf` leaves them out. */
const saveRuns = (runs: ReadonlyMap<string, Text>, self?: string): Set<string> =>
  new Set([
    ...[...runs].flatMap(([id, t]) => (chainOf(t.text) === STORE_CHAIN.SAVE ? [id] : [])),
    ...(self === undefined ? [] : [self]),
  ]);

/** The chain a run record's text names, or undefined when it is no JSON record. */
function chainOf(text: string): unknown {
  try {
    return field(JSON.parse(text), 'chain');
  } catch {
    return undefined;
  }
}

/**
 * Whether a run record's text is a guard record (chain `guard`). It is left out of a save:
 * the texts it checked are in the chat already, but a held message's record holds the attack and
 * the judge's reason, which must not go to the store. Its held line stays, without the record.
 */
const isGuardRecord = (text: string) => chainOf(text) === GUARD_CHAIN;

/** An approval in asks.md: its title, state at the save, who answered where, its copies, its detail. */
function askMarkdown(id: string, a: Record<string, unknown>, pins: string[], now: number): string {
  const expired = a.state === ASK_STATE.PENDING && now > Date.parse(String(a.expires));
  const device = field(field(a, 'device'), 'name');
  const answered =
    typeof a.answered_at === 'string'
      ? ` · answered ${a.answered_at} by ${String(a.by)}${typeof device === 'string' ? ` on ${device}` : ''}`
      : '';
  const state = expired ? ASK_STATE.EXPIRED : String(a.state);
  return [
    `## ${String(a.title)}`,
    '',
    `${id} · ${String(a.action)} · ${state} · asked ${String(a.created)} · expires ${String(a.expires)}${answered}`,
    ...(pins.length ? ['', `Pinned: ${pins.map((p) => `[${basename(p)}](${p})`).join(', ')}`] : []),
    '',
    String(a.detail ?? ''),
  ].join('\n');
}

/** Each ask without its secrets, its pinned copies, and asks.md. */
function askTexts(root: string, s: string, at: string, leftOut: LeftOut[]): Text[] {
  const out: Text[] = [];
  const md: string[] = [];
  const read = (path: string) => readFileSync(join(root, s, path), 'utf8');
  for (const d of entries(join(root, s, ASKS_DIR)).sort((x, y) => x.name.localeCompare(y.name))) {
    const path = `${ASKS_DIR}/${d.name}`;
    const id = d.name.slice(0, -'.json'.length);
    // An ask's folder (its pins) goes with its record, below.
    if (d.isDirectory() && existsSync(join(root, s, `${path}.json`))) continue;
    let ask: unknown;
    try {
      ask =
        d.isFile() && RUN_ID.test(id) && d.name.endsWith('.json') ? JSON.parse(read(path)) : null;
    } catch {
      ask = null;
    }
    if (!isObject(ask)) {
      leftOut.push({ path, why: WHY.NOT_ASK });
      continue;
    }
    const stripped = Object.fromEntries(Object.entries(ask).filter(([k]) => !ASK_SECRETS.has(k)));
    const beside = entries(join(root, s, ASKS_DIR, id));
    const isPin = (p: Dirent) => p.isFile() && p.name.endsWith(MD);
    const pins = beside.filter(isPin).map((p) => `${ASKS_DIR}/${id}/${p.name}`);
    for (const p of beside)
      if (!isPin(p)) leftOut.push({ path: `${ASKS_DIR}/${id}/${p.name}`, why: WHY.UNKNOWN });
    out.push({ path, text: json(stripped) }, ...pins.map((p) => ({ path: p, text: read(p) })));
    md.push(askMarkdown(id, stripped, pins, Date.parse(at)));
  }
  return md.length ? [...out, { path: ASKS_MD, text: `# Approvals\n\n${md.join('\n\n')}\n` }] : out;
}

/** A tree pane's ASCII render: at the pinned sha when tw.ts can, else as drawn without the code. */
function treeRender(root: string, s: string, path: string, views: SessionViews): string {
  try {
    const at = views.treeAscii(root, s, path);
    if (at.ok) return at.ascii;
  } catch {
    // Not a tree at the pinned sha (a repo gone, a session.json tw.ts refuses): drawn without it.
  }
  try {
    const tree = drawable(JSON.parse(readFileSync(join(root, s, path), 'utf8')));
    if (tree) return renderAscii(tree);
  } catch {
    // Not JSON: no tree to draw.
  }
  return '(not a tree)';
}

/** One pane's files in the save: an md as is, a log fenced, a tree's input and its render. */
function paneOut(root: string, s: string, path: string, views: SessionViews): Text[] {
  // PANE_FILE's third group: the pane's extension.
  const kind = PANE_FILE.exec(basename(path))?.[3];
  const text = readFileSync(join(root, s, path), 'utf8');
  if (kind === PANE_EXT.LOG) return [{ path: `${path}${MD}`, text: fenced(text, 'text') }];
  if (kind !== PANE_EXT.TREE) return [{ path, text }];
  const render = fenced(treeRender(root, s, path, views), 'text');
  return [
    { path, text },
    { path: `${path.slice(0, -'.json'.length)}${MD}`, text: render },
  ];
}

function paneTexts(root: string, s: string, views: SessionViews, leftOut: LeftOut[]): Text[] {
  const windows = entries(join(root, s)).filter((d) => d.isDirectory() && WINDOW_DIR.test(d.name));
  return windows.flatMap((w) =>
    entries(join(root, s, w.name)).flatMap((p) => {
      const path = `${w.name}/${p.name}`;
      if (p.isFile() && PANE_FILE.test(p.name)) return paneOut(root, s, path, views);
      leftOut.push({ path, why: WHY.UNKNOWN });
      return [];
    }),
  );
}

/** The session's images by name; anything else in assets/ is left out. */
function assetNames(root: string, s: string, leftOut: LeftOut[]): string[] {
  return entries(join(root, s, ASSETS_DIR)).flatMap((d) => {
    if (d.isFile() && ASSET_NAME.test(d.name)) return [d.name];
    leftOut.push({ path: `${ASSETS_DIR}/${d.name}`, why: WHY.UNKNOWN });
    return [];
  });
}

const isJson = (path: string) => path.endsWith('.json') || path.endsWith('.jsonl');

/** Whether a JSON file still parses; of a JSON-lines file every whole line (the last may be half-written). */
function parses(path: string, text: string): boolean {
  try {
    if (!path.endsWith('.jsonl')) JSON.parse(text);
    else for (const l of text.split('\n').slice(0, -1)) JSON.parse(l);
    return true;
  } catch {
    return false;
  }
}

/** A text as the guard left it: redacted, or held (`held`: code's label). */
interface Checked {
  text: string;
  redactions: Record<string, number>;
  held?: string;
}

/**
 * Every text through the guard: code's redaction (guard.ts `redactAll`: the fast rules
 * and one gitleaks scan for them all) on every text, and the whole outgoing check, the judge
 * included unless `judge` is false, on the run logs (`.log.md`) alone: every other text was judged
 * when it was written (a pane, a tree render, a chat line, an issue, a run's tail), but a log pane
 * was only redacted. Each file as the guard redacted it, or its marker when held (or a JSON file the
 * redaction left unparsable); the redactions by kind; how many the judge read. Throws when the guard
 * could not run: nothing is saved.
 */
async function guardFiles(texts: Text[], deps: GuardDeps, judge: boolean) {
  const isLog = (t: Text) => t.path.endsWith(LOG_MD);
  const logs = texts.filter(isLog);
  const rest = texts.filter((t) => !isLog(t));
  let secrets: { kind: string; secret: string }[] = [];
  try {
    if (rest.length) secrets = await deps.gitleaks(rest.map((t) => t.text).join('\n\n'));
  } catch (err) {
    throw new Error(`nothing saved: gitleaks could not run: ${message(err)}`);
  }
  const scan: GuardDeps = {
    ...deps,
    gitleaks: (text) => Promise.resolve(secrets.filter((x) => text.includes(x.secret))),
  };
  const redacted = await Promise.all(rest.map((t) => redactAll(t.text, scan)));
  const judged = logs.length
    ? await guardTexts(
        'out',
        logs.map((t) => t.text),
        deps,
        { judge },
      )
    : [];
  const broken = judged.find((r) => r.failed);
  if (broken) throw new Error(`nothing saved: ${broken.reason ?? 'the guard could not run'}`);
  const checked = new Map<Text, Checked>([
    ...rest.map((t, i): [Text, Checked] => [t, redacted[i] ?? { text: '', redactions: {} }]),
    ...logs.map((t, i): [Text, Checked] => {
      const r = judged[i];
      return [
        t,
        r?.ok
          ? r
          : {
              text: '',
              redactions: r?.redactions ?? {},
              held: r?.held ?? 'held',
            },
      ];
    }),
  ]);
  const held: string[] = [];
  const redactions: Record<string, number> = {};
  const files = texts.map((t): Text => {
    const r = checked.get(t) ?? { text: '', redactions: {}, held: 'held' };
    for (const [kind, n] of Object.entries(r.redactions))
      redactions[kind] = (redactions[kind] ?? 0) + n;
    const label = r.held ?? (isJson(t.path) && !parses(t.path, r.text) ? NOT_JSON : null);
    if (label === null) return { path: t.path, text: r.text };
    held.push(t.path);
    return { path: t.path, text: `${HELD_MARK} (${label})\n` };
  });
  return { files, held, redactions, judged: judge ? logs.length : 0 };
}

/** The save chain's input: what was asked, with the time, machine and profile fixed before it runs. */
interface SaveInput {
  s: string;
  store: string;
  at: string;
  host: string;
  profile: Profile;
}

/** What the save chain's phases gathered before the guard. */
interface Gathered extends SaveInput {
  session: Session;
  repos: SavedRepo[];
  runs: ReadonlyMap<string, Text>;
  /** The save chain's records among the session's runs, this save's too (`saveRuns`). */
  saves: ReadonlySet<string>;
  chat: Text[];
  asks: Text[];
  panes: Text[];
  assets: string[];
  /** screens.json and progress.json. */
  lists: Text[];
  brief: { ok: boolean; text: string };
  leftOut: LeftOut[];
}

/** brief.md: what `tw brief` printed, or why it could not. */
function briefText(root: string, s: string, views: SessionViews): Gathered['brief'] {
  try {
    return { ok: true, text: fenced(views.brief(root, s), 'text') };
  } catch (err) {
    return { ok: false, text: `No brief: ${message(err)}\n` };
  }
}

/** The session's lists it has (`LISTS`). */
const listTexts = (root: string, s: string): Text[] =>
  entries(join(root, s))
    .filter((d) => LISTS.includes(d.name))
    .map((d) => ({ path: d.name, text: readFileSync(join(root, s, d.name), 'utf8') }));

/** The session folder's entries that are not a session's (listed as left out). */
function strays(root: string, s: string): LeftOut[] {
  return entries(join(root, s)).flatMap((d) =>
    SESSION_ENTRIES.has(d.name) || (d.isDirectory() && WINDOW_DIR.test(d.name))
      ? []
      : [{ path: d.name, why: WHY.UNKNOWN }],
  );
}

/** session.json as the save holds it: no passkey id, each repo with `code`. */
function savedSession(v: Pick<Gathered, 'session' | 'repos'>): string {
  const { guard, ...rest } = v.session;
  const { credential: _credential, ...judge } = guard ?? {
    mode: GUARD_MODE.ON,
  };
  return json({ ...rest, ...(guard ? { guard: judge } : {}), repos: v.repos });
}

const sha256 = (data: string | Uint8Array) =>
  new Bun.CryptoHasher('sha256').update(data).digest('hex');

/** chat.jsonl without the lines that name one of `runs` (a whole line that is no JSON stays). */
function withoutRuns(text: string, runs: ReadonlySet<string>): string {
  return text
    .split('\n')
    .filter((l) => {
      try {
        const run = field(JSON.parse(l), 'run');
        return typeof run !== 'string' || !runs.has(run);
      } catch {
        return true;
      }
    })
    .join('\n');
}

/**
 * A save's `content`: sha256 over the sorted `<path>\t<sha256>` lines of the
 * session's own files as the save holds them, before the guard: session.json (each repo's `code`
 * in it, so a checkout that moved is a change), chat.jsonl, runs/<id>.json, the asks without their
 * secrets and their pinned copies, the panes (a tree's input, not its render), screens.json and
 * progress.json,
 * and one line per image (`assets/<name>`: the name is its bytes' sha256). Left out: the derived
 * files (brief.md, chat.md, session.md, asks.md, save.json, a tree's render) and the save chain's
 * own records with the chat lines that name them, since every `tw save` adds its record and a
 * chat line to the session: with them, no session would ever be unchanged since its last save. It
 * is written in letters alone (`letterDigest`): save.json passes the guard's redaction too, and one
 * whose `content` it cut would never equal the next save's.
 */
function contentOf(v: Gathered): string {
  return digestOf(ownTexts(v), v.assets);
}

type Own = Pick<
  Gathered,
  'session' | 'repos' | 'chat' | 'runs' | 'saves' | 'asks' | 'panes' | 'lists'
>;

/** The session's own texts, as `contentOf` says, each at its path in a save. */
function ownTexts(v: Own): Text[] {
  return [
    { path: SESSION_FILE, text: savedSession(v) },
    ...v.chat
      .filter((t) => t.path === CHAT_FILE)
      .map((t) => ({ ...t, text: withoutRuns(t.text, v.saves) })),
    ...[...v.runs].filter(([id]) => !v.saves.has(id)).map(([, t]) => t),
    ...v.asks.filter((t) => t.path !== ASKS_MD),
    ...v.panes.filter((t) => !t.path.endsWith(TREE_MD)),
    ...v.lists,
  ];
}

function digestOf(texts: readonly Text[], images: readonly string[]): string {
  const lines = [
    ...texts.map((t) => `${t.path}\t${sha256(t.text)}`),
    ...images.map((name) => `${ASSETS_DIR}/${name}\t${name}`),
  ];
  return letterDigest(lines.sort().join('\n'));
}

/** The saves in `base` (a session's folder in the store) by their folders' stamps, newest first. */
const stampsIn = (base: string) =>
  entries(base)
    .filter((d) => d.isDirectory() && STAMP.test(d.name))
    .map((d) => d.name)
    .sort()
    .reverse();

/** The newest save of `s` in `store` (by its folder's stamp) whose save.json reads. */
function newestSave(store: string, s: string): { stamp: string; save: Save } | undefined {
  const base = join(store, SESSIONS_DIR, s);
  for (const stamp of stampsIn(base)) {
    const save = readSave(join(base, stamp));
    if (save) return { stamp, save };
  }
  return undefined;
}

/**
 * Removes the saves of `s` in `store` that `profile` made before its newest KEPT_SAVES, never the
 * one just written (`written`, one of them), and returns their stamps. Each profile has its own count: one id can be a session in both. The shared
 * images stay: every save lists all the session's images, so an older save hardly ever links one
 * alone, and a save another machine is pushing may link any of them. A folder whose save.json
 * doesn't read is left alone, and so is a save with its own `assets/`: the older
 * version that made it converts it only while it is on the branch, and no resume takes it before.
 */
function pruneSaves(store: string, s: string, profile: Profile, written: string): string[] {
  const base = join(store, SESSIONS_DIR, s);
  const old = stampsIn(base)
    .filter((stamp) => {
      const save = readSave(join(base, stamp));
      const old = existsSync(join(base, stamp, ASSETS_DIR));
      return !old && stamp !== written && save !== undefined && savedIn(save) === profile;
    })
    .slice(KEPT_SAVES - 1);
  for (const stamp of old) rmSync(join(base, stamp), { recursive: true });
  return old;
}

/** Every text file of the save, with the session images' links made relative in each md. */
function saveTexts(v: Gathered & { content: string }): Text[] {
  const save: Save = {
    s: v.s,
    at: v.at,
    host: v.host,
    profile: v.profile,
    title: v.session.title,
    issue: v.session.issue,
    ...(v.session.closed ? { closed: v.session.closed } : {}),
    left_out: v.leftOut,
    assets: v.assets,
    content: v.content,
  };
  return [
    { path: SESSION_FILE, text: savedSession(v) },
    {
      path: 'session.md',
      text: sessionMarkdown(v.session, v.repos, v.at, v.host),
    },
    { path: 'brief.md', text: v.brief.text },
    ...v.chat,
    ...v.runs.values(),
    ...v.asks,
    ...v.panes,
    ...v.lists,
    { path: SAVE_FILE, text: json(save) },
  ].map((t) => (t.path.endsWith(MD) ? { ...t, text: relinked(v.s, t.path, t.text) } : t));
}

/**
 * The session's images `names` into the store's `sessions/<s>/assets/` (`to`), each one not there
 * yet, or there with other bytes (each atomically, beside it, then renamed in); how many it wrote.
 */
function putImages(root: string, s: string, to: string, names: readonly string[]): number {
  const own = (name: string) => readFileSync(join(root, s, ASSETS_DIR, name));
  const fresh = names.filter((name) => {
    const there = join(to, name);
    return !existsSync(there) || !readFileSync(there).equals(own(name));
  });
  for (const name of fresh) {
    const tmp = join(to, `.${name}.tmp`);
    write(tmp, own(name));
    renameSync(tmp, join(to, name));
  }
  return fresh.length;
}

/** Writes the save's texts beside its folder, then renames it in: whole or not at all. */
function writeSave(dir: string, files: readonly Text[]) {
  const tmp = join(dirname(dir), `.${basename(dir)}.tmp`);
  rmSync(tmp, { recursive: true, force: true });
  for (const f of files) write(join(tmp, f.path), f.text);
  renameSync(tmp, dir);
}

/**
 * The places the resumes of a session held (`chat.jsonl:<line>`, or a file's path in the save), from
 * its run records `texts`: each resume's card lists them (`output.guard.held`).
 */
export function resumeHeld(texts: Iterable<string>): Set<string> {
  const places = new Set<string>();
  for (const text of texts) {
    if (chainOf(text) !== STORE_CHAIN.RESUME) continue;
    const held = field(field(field(JSON.parse(text), 'output'), 'guard'), 'held');
    for (const place of Array.isArray(held) ? held : [])
      if (typeof place === 'string') places.add(place);
  }
  return places;
}

/** A chat line's text parsed when it is a resume's marker, else undefined. */
function markerOf(text: string): unknown {
  try {
    const e: unknown = JSON.parse(text);
    return isHeldMarker(e) ? e : undefined;
  } catch {
    return undefined;
  }
}

/**
 * How many texts an earlier resume of this session held that the save therefore lacks, so a thinner
 * save isn't taken for the whole session: each held chat line (its marker is in the line's place),
 * each file left out for its name (counted in the name's marker), each JSON file it didn't restore
 * that is still not there, and each md or log that is still its marker. A file written again since
 * (a pane collected anew) is whole, and one killed is gone for another reason: neither counts.
 */
function heldBefore(v: Gathered): number {
  const own = [...v.chat, ...v.runs.values(), ...v.asks, ...v.panes, ...v.lists];
  const texts = new Map(own.map((t) => [t.path, t.text]));
  const markers = (texts.get(CHAT_FILE) ?? '').split('\n').map(markerOf);
  const names = markers.reduce<number>((n, e) => n + heldNameFiles(e), 0);
  const places = new Set(
    markers.flatMap((e, i) => (e && !heldNameFiles(e) ? [`${CHAT_FILE}:${String(i + 1)}`] : [])),
  );
  for (const place of resumeHeld([...v.runs.values()].map((t) => t.text))) {
    const text = texts.get(place);
    const lacking = isJson(place)
      ? text === undefined
      : text !== undefined && unfenced(text).startsWith(HELD_MARK);
    if (lacking || place.startsWith(`${CHAT_FILE}:`)) places.add(place);
  }
  return places.size + names;
}

/** What a save's result says of them, after its other words; nothing when there are none. */
const heldBeforeText = (n: number) =>
  n
    ? ` · ${String(n)} text${n === 1 ? '' : 's'} an earlier resume held ${n === 1 ? 'is' : 'are'} not in it`
    : '';

/** What a save's result says of the older saves it took out of the store's branch. */
const prunedText = (n: number) =>
  n ? ` · ${String(n)} older save${n === 1 ? '' : 's'} now only in the store's git history` : '';

/** What a save says of a clock behind another machine's. */
const laterText = (stamp: string | null) =>
  stamp === null
    ? ''
    : ` · the store has a save of ${stamp}, later than this machine's clock: this one is dated right after it, check the clocks`;

/** A window's file in a save: `<n>-<window>/…`. */
const IN_WINDOW = /^\d+-[\w-]+\//;

/** What a save reports, phase by phase: the save chain's output. */
function saveReport(
  v: Gathered & {
    dir: string;
    content: string;
    unchanged: string | null;
    laterSave: string | null;
    files: Text[];
    held: string[];
    redactions: Record<string, number>;
    judged: number;
    written: number;
    pruned: string[];
  },
  index: StoreIndex,
) {
  // Unchanged, the guard read nothing: the counts are of the files the save would have held.
  const paths = (v.unchanged === null ? v.files : saveTexts(v)).map((f) => f.path);
  const count = (re: RegExp) => paths.filter((p) => re.test(p)).length;
  const windows = new Set(paths.filter((p) => IN_WINDOW.test(p)).map((p) => p.split('/')[0]));
  const chat = v.chat.find((t) => t.path === CHAT_FILE)?.text ?? '';
  return {
    /** The new save's folder; unchanged, the save it equals. */
    dir: v.dir,
    at: v.at,
    /** The stamp of a save later than this machine's clock, which `at` is right after; or null. */
    later_save: v.laterSave,
    host: v.host,
    profile: v.profile,
    /** The stamp of the newest save whose `content` this one has (nothing written), or null. */
    unchanged: v.unchanged,
    content: v.content,
    /** Each repo's checkout: branch (null: detached), commits not pushed, dirty entries, MR. */
    code: v.repos.map(({ name, code }) =>
      code
        ? {
            repo: name,
            branch: code.branch,
            ahead: code.ahead,
            dirty: code.dirty,
            mr: code.mr?.url,
          }
        : { repo: name, missing: true },
    ),
    runs: v.runs.size,
    chat: chat.split('\n').filter(Boolean).length,
    asks: {
      asks: count(/^asks\/[^/]+\.json$/),
      pins: count(/^asks\/[^/]+\/[^/]+$/),
    },
    layout: {
      windows: windows.size,
      panes: paths.filter((p) => IN_WINDOW.test(p) && !p.endsWith(TREE_MD)).length,
      logs: count(/\.log\.md$/),
      trees: count(/\.tree\.json$/),
    },
    /** The images the save links, and how many of them the shared folder did not have yet. */
    assets: { linked: v.assets.length, written: v.written },
    brief: v.brief.ok,
    /**
     * Every text file redacted (`checked`); the judge's mode and the run logs it read (`judged`);
     * the texts an earlier resume held, which the session and so this save lack (`held_before`).
     */
    guard: {
      checked: v.files.length,
      held: v.held,
      held_before: heldBefore(v),
      redactions: v.redactions,
      judge: v.session.guard?.mode ?? GUARD_MODE.ON,
      judged: v.judged,
    },
    left_out: v.leftOut,
    /** The stamps of the older saves that left the store's branch (`pruneSaves`), newest first. */
    pruned: v.pruned,
    index: {
      sessions: index.sessions.length,
      saves: index.sessions.reduce((n, x) => n + x.saves.length, 0),
    },
  };
}

/** What a step skipped for an unchanged save says (its note), and the result's text. */
const unchangedSince = (stamp: string) => `unchanged since ${stamp}`;
const skippedAs = (stamp: string) => `skipped: ${unchangedSince(stamp)}`;

/**
 * The save chain's steps (chain.ts `pipe`), after `start`'s: read, code, runs, chat, asks, layout,
 * assets, brief, content, guard, write, prune, index. Each phase adds its part; the last returns the
 * report (`saveReport`), so a run record says what every phase did. `content` hashes the session's
 * own files (`contentOf`): equal to the newest save's `content` in the store, and that save made in
 * the same profile (`savedIn`), the save is unchanged, and guard, write, prune and index do
 * nothing, each saying so in its note. Nothing is written before `write`, which writes the images the shared
 * `sessions/<s>/assets/` lacks, then the save whole or not at all; `prune` then takes out the older
 * saves (only with `opts.prune`: a plain folder has no history that keeps them) and `index` rebuilds
 * the store's index. `start` is `pipe<SaveInput>()` for a folder, or the git store's steps before them
 * (`storeSave`). Every decision is code's.
 */
function saveSteps<I>(root: string, s: string, opts: SnapshotOptions, start: Steps<I, SaveInput>) {
  const deps: SnapshotDeps = {
    guard: defaultDeps(root),
    findMr: openMr,
    ...opts.deps,
  };
  return start
    .then('read', (input) => {
      const session = readSession(root, s);
      const base = join(input.store, SESSIONS_DIR, s);
      // The newest save is the one with the latest stamp, so this one's is after all there are,
      // though another machine's clock is ahead of this one's.
      const last = stampsIn(base).find((x) => !Number.isNaN(timeOf(x))) ?? '';
      const laterSave = last > stampOf(input.at) ? last : null;
      const at =
        last < stampOf(input.at) ? input.at : new Date(timeOf(last) + MS_PER_SECOND).toISOString();
      const leftOut: LeftOut[] = [];
      return {
        ...input,
        at,
        now: input.at,
        laterSave,
        session,
        dir: join(base, stampOf(at)),
        leftOut,
      };
    })
    .then('code', async (v) => {
      const repos: SavedRepo[] = await Promise.all(
        v.session.repos.map(async (r) => {
          const code = await repoCode(r.path, deps.findMr);
          return code ? { ...r, code } : r;
        }),
      );
      return { ...v, repos };
    })
    .then('runs', (v) => {
      const runs = runTexts(root, s, v.leftOut, opts.self);
      return { ...v, runs, saves: saveRuns(runs, opts.self) };
    })
    .then('chat', (v) => ({
      ...v,
      chat: chatTexts(root, s, v.session.title, v.runs),
    }))
    .then('asks', (v) => ({ ...v, asks: askTexts(root, s, v.now, v.leftOut) }))
    .then('layout', (v) => {
      const panes = paneTexts(root, s, opts.views, v.leftOut);
      v.leftOut.push(...strays(root, s));
      return { ...v, panes };
    })
    .then('assets', (v) => {
      return { ...v, assets: assetNames(root, s, v.leftOut), lists: listTexts(root, s) };
    })
    .then('brief', (v) => ({ ...v, brief: briefText(root, s, opts.views) }))
    .then('content', (v) => {
      const content = contentOf(v);
      const newest = newestSave(v.store, s);
      // Unchanged only in the profile it was saved in: else the other profile's resume refuses it.
      if (!opts.again && newest?.save.content === content && savedIn(newest.save) === v.profile) {
        const dir = join(v.store, SESSIONS_DIR, s, newest.stamp);
        return { ...v, content, unchanged: newest.stamp, dir };
      }
      return { ...v, content, unchanged: null };
    })
    .then('guard', async (v, say) => {
      if (v.unchanged !== null) {
        say(skippedAs(v.unchanged));
        return { ...v, files: [], held: [], redactions: {}, judged: 0 };
      }
      const judge = v.session.guard?.mode !== GUARD_MODE.OFF;
      return { ...v, ...(await guardFiles(saveTexts(v), deps.guard, judge)) };
    })
    .then('write', (v, say) => {
      if (v.unchanged !== null) {
        say(skippedAs(v.unchanged));
        return { ...v, written: 0 };
      }
      const images = join(v.store, SESSIONS_DIR, s, ASSETS_DIR);
      // The images first: a save folder never links an image the store lacks.
      const written = putImages(root, s, images, v.assets);
      writeSave(v.dir, v.files);
      return { ...v, written };
    })
    .then('prune', (v, say) => {
      if (v.unchanged !== null) {
        say(skippedAs(v.unchanged));
        return { ...v, pruned: [] };
      }
      return {
        ...v,
        pruned: opts.prune ? pruneSaves(v.store, s, v.profile, basename(v.dir)) : [],
      };
    })
    .then('index', (v, say) => {
      if (v.unchanged === null) return saveReport(v, writeIndex(v.store));
      say(skippedAs(v.unchanged));
      return saveReport(v, buildIndex(v.store));
    });
}

/**
 * Saves session `s` of `root` as a new folder under `<store>/sessions/<s>/`, its images in the
 * shared `<store>/sessions/<s>/assets/`, and rebuilds the store's index; nothing when the session
 * is unchanged since its newest save there (`unchanged`). The save chain (`saveSteps`) as a run
 * record, not saved (tw.ts saves it). See the module docblock for what a save holds.
 */
export function writeSnapshot(
  root: string,
  s: string,
  store: string,
  opts: SnapshotOptions,
): Promise<RunRecord<ReturnType<typeof saveReport>>> {
  const at = (opts.now ?? new Date()).toISOString();
  const input: SaveInput = {
    s,
    store,
    at,
    host: opts.host ?? hostname(),
    profile: opts.profile,
  };
  return runChain(STORE_CHAIN.SAVE, input, saveSteps(root, s, opts, pipe<SaveInput>()));
}

function write(file: string, data: string | Uint8Array, mode?: number): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data, mode === undefined ? {} : { mode });
}

// ---- restore --------------------------------------------------------------------------------

function readSave(dir: string): Save | undefined {
  const file = join(dir, SAVE_FILE);
  return existsSync(file) ? parseSave(readFileSync(file, 'utf8')) : undefined;
}

/** The save.json `text`; undefined when it does not read. */
function parseSave(text: string): Save | undefined {
  try {
    return shaped(JSON.parse(text), SAVE_SCHEMA);
  } catch {
    return undefined;
  }
}

/** The profile a save was made in: its `profile`, else workevery save from before profiles. */
const savedIn = (save: Pick<Save, 'profile'>): Profile => save.profile ?? PROFILE.WORK;

/** The newest modification time of a file under `dir`, in ms; 0 when it has none. */
function newestFile(dir: string): number {
  let newest = 0;
  for (const rel of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    const st = statSync(join(dir, rel), { throwIfNoEntry: false });
    if (st?.isFile()) newest = Math.max(newest, st.mtimeMs);
  }
  return newest;
}

/**
 * The save's session.json, open again, each repo at its checkout on this machine, and the guard's
 * judge on: only the page turns it off, with the user's passkey, never a file that arrives.
 */
function restoredSession(src: string, repos: Readonly<Record<string, string>>): Session {
  const text = readFileSync(join(src, SESSION_FILE), 'utf8');
  if (text.startsWith(HELD_MARK))
    throw new Error(`the save's ${SESSION_FILE} was held by the guard: it can't be restored`);
  const session = mustShape(SESSION_FILE, JSON.parse(text), SESSION_SCHEMA);
  const missing = session.repos.filter((r) => repos[r.name] === undefined).map((r) => r.name);
  if (missing.length)
    throw new Error(
      `no checkout on this machine for repo ${missing.join(', ')}: pass ${missing.map((n) => `--repo ${n}=<path>`).join(' ')}`,
    );
  const { closed: _closed, guard: _guard, ...open } = session;
  return {
    ...open,
    repos: session.repos.map((r) => ({
      ...r,
      path: resolve(repos[r.name] ?? r.path),
    })),
  };
}

/** A restored ask: no challenge of this machine's, so an open one is expired. */
function restoredAsk(text: string): { text: string; expired: boolean } {
  const raw: unknown = JSON.parse(text);
  if (!isObject(raw)) throw new Error('not an ask record');
  const expired = raw.state === ASK_STATE.PENDING;
  return {
    text: json({
      ...raw,
      challenge: '',
      state: expired ? ASK_STATE.EXPIRED : raw.state,
    }),
    expired,
  };
}

/**
 * A rebuild in progress, into `tmp` beside the session: the files written, and the held files of
 * the save not written (a JSON file the session could not read).
 */
interface Rebuild {
  src: string;
  s: string;
  tmp: string;
  done: string[];
  skipped: string[];
  put: (path: string, data: string | Uint8Array, mode?: number) => void;
  /** The text of `path` in the save, or null when it has none or it was held (then skipped). */
  read: (path: string) => string | null;
}

function startRebuild(src: string, s: string, tmp: string): Rebuild {
  rmSync(tmp, { recursive: true, force: true });
  const r: Rebuild = {
    src,
    s,
    tmp,
    done: [],
    skipped: [],
    put: (path, data, mode) => {
      write(join(tmp, path), data, mode);
      r.done.push(path);
    },
    read: (path) => {
      if (!existsSync(join(src, path))) return null;
      const text = readFileSync(join(src, path), 'utf8');
      if (!text.startsWith(HELD_MARK)) return text;
      r.skipped.push(path);
      return null;
    },
  };
  return r;
}

/** Copies `path` as saved, unless the save has none or it was held; whether it did. */
function copied(r: Rebuild, path: string): boolean {
  const text = r.read(path);
  if (text !== null) r.put(path, text);
  return text !== null;
}

/** Each ask (restoredAsk) and its pinned copies, write-once again. */
function rebuildAsks(r: Rebuild): {
  asks: number;
  pins: number;
  expired: number;
} {
  const n = { asks: 0, pins: 0, expired: 0 };
  for (const d of entries(join(r.src, ASKS_DIR))) {
    const path = `${ASKS_DIR}/${d.name}`;
    const text = d.isFile() && d.name.endsWith('.json') ? r.read(path) : null;
    if (text !== null) {
      const ask = restoredAsk(text);
      r.put(path, ask.text);
      n.asks += 1;
      if (ask.expired) n.expired += 1;
    }
    for (const p of d.isDirectory() ? entries(join(r.src, path)) : []) {
      const pin = `${path}/${p.name}`;
      r.put(pin, relinked(r.s, pin, readFileSync(join(r.src, pin), 'utf8'), true), READ_ONLY);
      n.pins += 1;
    }
  }
  return n;
}

/** The windows: md panes, logs out of their fence, trees' inputs (their renders are tw.ts's). */
function rebuildLayout(r: Rebuild): {
  panes: number;
  logs: number;
  trees: number;
} {
  const n = { panes: 0, logs: 0, trees: 0 };
  const md = (path: string) => relinked(r.s, path, readFileSync(join(r.src, path), 'utf8'), true);
  for (const w of entries(r.src).filter((d) => d.isDirectory() && WINDOW_DIR.test(d.name)))
    for (const { name } of entries(join(r.src, w.name))) {
      const path = `${w.name}/${name}`;
      const log = name.endsWith(LOG_MD) ? path.slice(0, -MD.length) : undefined;
      if (log !== undefined && PANE_FILE.test(basename(log))) {
        r.put(log, unfenced(md(path)));
        n.logs += 1;
      } else if (PANE_FILE.test(name) && name.endsWith(MD)) r.put(path, md(path));
      else if (PANE_FILE.test(name) && copied(r, path)) n.trees += 1;
      else continue; // `<n>-<pane>.tree.md`, a render: tw.ts draws a tree from its input
      n.panes += 1;
    }
  return n;
}

/** The restore chain's input: the save, the repos' checkouts here, and whether to overwrite. */
interface RestoreInput {
  s: string;
  src: string;
  /** The folder of the save's images: `sessions/<s>/assets/` beside it in a store. */
  images: string;
  repos: Readonly<Record<string, string>>;
  force: boolean;
  /** The session here as the resume found it saved (`workHere`); none: its files' times decide. */
  here?: string | null;
}

/**
 * Throws when the save at `dir` has its own `assets/`: an older version of tree-web made it, its
 * links point there, and only that version can move its images to `sessions/<s>/assets/`.
 */
function refuseOldSave(dir: string, name = dir): void {
  if (existsSync(join(dir, ASSETS_DIR)))
    throw new Error(
      `${name} was saved by an older version of tree-web (it keeps its images in its own ${ASSETS_DIR}/): convert the store with that version first (its tw store migrate --push)`,
    );
}

/** The image `name` of a save in `images`; throws, without its name, when the store lacks it. */
function imageOf(images: string, name: string, save: string): string {
  const file = join(images, name);
  if (!existsSync(file)) throw new Error(`${save} links an image the store's ${ASSETS_DIR}/ lacks`);
  return file;
}

/**
 * The restore chain's steps (chain.ts `pipe`), after `start`'s: read, check, runs, chat, assets,
 * asks, layout, place. Each phase adds its count; `place` puts the session in and returns the
 * report. Nothing of the local session changes before `place`. A save with its own `assets/` is
 * refused at `read` (`refuseOldSave`); `assets` copies the images save.json lists from
 * `images`. `start` is `pipe<RestoreInput>()` for a save folder, or the resume's steps before
 * them (`storeResume`).
 */
function restoreSteps<I>(root: string, s: string, start: Steps<I, RestoreInput>) {
  return start
    .then('read', (input) => {
      checkSession(s);
      const save = readSave(input.src);
      if (!save) throw new Error(`${input.src} is not a save (no readable ${SAVE_FILE})`);
      refuseOldSave(input.src);
      return {
        ...input,
        save,
        session: restoredSession(input.src, input.repos),
      };
    })
    .then('check', (v) => {
      const dir = join(root, s);
      const newest = existsSync(dir) ? newestFile(dir) : 0;
      if (v.here === undefined && !v.force && newest > Date.parse(v.save.at))
        throw new Error(
          `${dir} has a file from ${new Date(newest).toISOString()}, after the save (${v.save.at}): restore with force to overwrite it`,
        );
      const r = startRebuild(v.src, s, join(root, `.${s}.restore`));
      return { ...v, dir, replaced: existsSync(dir), r };
    })
    .then('runs', (v) => {
      const runs = entries(join(v.src, RUNS_DIR)).filter((d) =>
        copied(v.r, `${RUNS_DIR}/${d.name}`),
      );
      return { ...v, runs: runs.length };
    })
    .then('chat', (v) => ({ ...v, chat: copied(v.r, CHAT_FILE) }))
    .then('assets', (v) => {
      const names = v.save.assets ?? [];
      for (const name of names)
        v.r.put(`${ASSETS_DIR}/${name}`, readFileSync(imageOf(v.images, name, v.src)));
      copied(v.r, PROGRESS_FILE);
      return { ...v, assets: names.length, screens: copied(v.r, SCREENS_FILE) };
    })
    .then('asks', (v) => ({ ...v, asks: rebuildAsks(v.r) }))
    .then('layout', (v) => ({ ...v, layout: rebuildLayout(v.r) }))
    .then('place', (v) => {
      v.r.put(SESSION_FILE, json(v.session));
      const seconds = Math.floor(Date.parse(v.save.at) / MS_PER_SECOND);
      for (const f of v.r.done) utimesSync(join(v.r.tmp, f), seconds, seconds);
      // The last look and the rename under the session's lock: no other tw writes in between.
      const aside = withLock(root, s, () => {
        if (v.here !== undefined && !v.force && printHere(root, s) !== v.here) {
          rmSync(v.r.tmp, { recursive: true, force: true });
          throw new Error(`${v.dir} changed while the save was read: nothing replaced, try again`);
        }
        const old = printHere(root, s) === null ? undefined : readSession(root, s);
        if (old) trustSteps(root, s, old);
        bringSteps(root, s);
        const was = setAsideIfAny(root, v.dir);
        renameSync(v.r.tmp, v.dir);
        write(resumedFile(root, s), printHere(root, s) ?? '');
        return was;
      });
      return {
        dir: v.dir,
        ...(aside ? { aside } : {}),
        at: v.save.at,
        host: v.save.host,
        replaced: v.replaced,
        repos: Object.fromEntries(v.session.repos.map((x) => [x.name, x.path])),
        runs: v.runs,
        chat: v.chat,
        assets: v.assets,
        screens: v.screens,
        asks: v.asks,
        layout: v.layout,
        skipped: v.r.skipped,
        files: v.r.done.length,
      };
    });
}

/**
 * Rebuilds session `s` in `root` from save `src` (a `<store>/sessions/<s>/<stamp>/` folder), as
 * the restore chain (`restoreSteps`), returned as a run record (not saved): the panes, chat, runs,
 * screenshots and images as saved (the images save.json lists, from `sessions/<s>/assets/` beside
 * the save, linked as the page loads them; a log pane out of its fence), each ask without a
 * challenge (an open one expired: its challenge was the other machine's), session.json open again
 * (no `closed`, the judge on) with each repo's `path` from `opts.repos` and its `code` as saved
 * (where the checkout stood there). A held JSON file is not written. ✗ for a save with its own
 * `assets/` (`refuseOldSave`), for an image the store lacks, for a repo with no path,
 * and for a local `s` with a file newer than the save unless `opts.force`. Every file gets the
 * save's time (whole seconds), so a file changed here after the restore is what counts as newer.
 * The session is built beside `<root>/<s>`, then put in its place.
 */
export function restoreSnapshot(root: string, s: string, src: string, opts: RestoreOptions = {}) {
  const input: RestoreInput = {
    s,
    src,
    images: join(dirname(src), ASSETS_DIR),
    repos: opts.repos ?? {},
    force: opts.force ?? false,
  };
  return runChain(STORE_CHAIN.RESTORE, input, restoreSteps(root, s, pipe<RestoreInput>()));
}

// ---- the index ------------------------------------------------------------------------------

function indexMarkdown(index: StoreIndex): string {
  const when = (at: string) => `${at.slice(0, ISO_SECOND_END).replace('T', ' ')} UTC`;
  const state = (closed: boolean) => (closed ? 'closed' : 'open');
  const link = (x: IndexedSave) => `[${when(x.at)}](${x.dir}/session.md)`;
  const rows = index.sessions.flatMap((x) => {
    const [last] = x.saves;
    if (!last) return [];
    const issue = `[${x.issue.repo}#${String(x.issue.iid)}](${x.issue.url})`;
    return [[x.s, x.title, issue, link(last), last.host, savedIn(last), state(x.closed)]];
  });
  const saves = index.sessions.map((x) =>
    [
      `## ${x.s} · ${x.title}`,
      '',
      ...x.saves.map((v) => `- ${link(v)} · ${v.host} · ${savedIn(v)} · ${state(v.closed)}`),
    ].join('\n'),
  );
  return [
    '# Saved sessions',
    '',
    table(['session', 'title', 'issue', 'last save', 'host', 'profile', 'state'], rows),
    '',
    ...saves.flatMap((x) => [x, '']),
  ].join('\n');
}

/** Session `s`'s entry in the index from its save folders `stamps`, each one's save.json read by `read` (one that doesn't read is skipped), or none. */
function indexed(
  s: string,
  stamps: readonly string[],
  read: (dir: string) => Save | undefined,
): IndexEntry[] {
  const saves = stamps
    .flatMap((stamp) => {
      const dir = `${SESSIONS_DIR}/${s}/${stamp}`;
      const save = read(dir);
      return save ? [{ save, dir }] : [];
    })
    .sort((a, b) => b.save.at.localeCompare(a.save.at));
  const last = saves[0]?.save;
  if (!last) return [];
  const all = saves.map(({ save, dir }) => ({
    at: save.at,
    host: save.host,
    profile: savedIn(save),
    closed: save.closed !== undefined,
    dir,
  }));
  return [
    {
      s,
      title: last.title,
      issue: last.issue,
      closed: last.closed !== undefined,
      saves: all,
    },
  ];
}

/** A save's save.json in `git ls-tree -r`: its blob, its session and its stamp. */
const IN_TREE = new RegExp(
  `^100644 blob (\\w+)\\t${SESSIONS_DIR}/([a-z0-9-]+)/(\\d{8}-\\d{6})/${SAVE_FILE.replace('.', '\\.')}$`,
);

/** The session folders a clone's HEAD holds under `sessions/`, by name, from git's trees alone. */
const treeSessions = (clone: string) =>
  (cloneOut(clone, ['ls-tree', '-d', NAME_ONLY, `HEAD:${SESSIONS_DIR}`]) ?? '')
    .split('\n')
    .filter((name) => SESSION_ID.test(name));

/**
 * The entries of the sessions of HEAD's tree that `store` has not checked out (a sparse clone has
 * on disk only the sessions saved or resumed on this machine): as the committed index (HEAD's
 * `index.json`) has them, each one that reads (INDEX_ENTRY_SCHEMA), and from their saves in the
 * tree (`inTree`) where it does not list them, as anyone who can push may have broken it. None
 * outside a git clone and before its first commit. During a rebase HEAD is the branch rebased onto,
 * whose index has the other machine's saves.
 */
function notCheckedOut(store: string, onDisk: ReadonlySet<string>): IndexEntry[] {
  if (!existsSync(join(store, '.git'))) return [];
  const kept = new Set(treeSessions(store).filter((s) => !onDisk.has(s)));
  if (!kept.size) return [];
  const listed = committedIndex(store).filter((x) => kept.delete(x.s));
  return [...listed, ...inTree(store, kept)];
}

/** The entries of HEAD's `index.json` that read (INDEX_ENTRY_SCHEMA), each session once. */
function committedIndex(store: string): IndexEntry[] {
  let committed: unknown;
  try {
    committed = JSON.parse(cloneOut(store, ['show', `HEAD:${INDEX_FILE}`]) ?? '');
  } catch {
    return [];
  }
  const sessions = field(committed, 'sessions');
  const seen = new Set<string>();
  return (Array.isArray(sessions) ? sessions : []).flatMap((x: unknown) => {
    const entry = shaped(x, INDEX_ENTRY_SCHEMA);
    if (!entry || seen.has(entry.s)) return [];
    seen.add(entry.s);
    return [entry];
  });
}

/**
 * What `tw resume` lists and picks from: the committed index as it is, and each session of the
 * tree it does not list (a broken one lists none) from its saves.
 */
function listedIndex(store: string): StoreIndex {
  const listed = committedIndex(store);
  const has = new Set(listed.map((x) => x.s));
  const rest = inTree(store, new Set(treeSessions(store).filter((s) => !has.has(s))));
  return { sessions: rest.length ? [...listed, ...rest].sort(newestFirst) : listed };
}

const newestFirst = (a: IndexEntry, b: IndexEntry) =>
  (b.saves[0]?.at ?? '').localeCompare(a.saves[0]?.at ?? '');

/** The entries of `sessions` from their saves in HEAD's tree. */
function inTree(store: string, sessions: ReadonlySet<string>): IndexEntry[] {
  if (!sessions.size) return [];
  const tree = cloneOut(store, ['ls-tree', '-r', 'HEAD', '--', `${SESSIONS_DIR}/`]) ?? '';
  const saves = tree.split('\n').flatMap((line) => {
    const [, id, s, stamp] = IN_TREE.exec(line) ?? [];
    return id && s && stamp && sessions.has(s) ? [{ id, s, stamp }] : [];
  });
  // A partial clone lacks them, and git would fetch each on its own: all at once first.
  const ids = saves.map((x) => x.id);
  if (ids.length)
    cloneOut(store, [
      'fetch',
      '-q',
      '--no-tags',
      '--no-write-fetch-head',
      PARTIAL,
      'origin',
      ...ids,
    ]);
  return [...sessions].flatMap((s) => {
    const own = saves.filter((x) => x.s === s);
    const texts = new Map(
      own.map((x) => [
        `${SESSIONS_DIR}/${s}/${x.stamp}`,
        cloneOut(store, ['cat-file', 'blob', x.id]),
      ]),
    );
    return indexed(
      s,
      own.map((x) => x.stamp),
      (dir) => parseSave(texts.get(dir) ?? ''),
    );
  });
}

/**
 * The store's index, written nowhere: each session checked out from its saves under `sessions/`
 * (`indexed`), each one a sparse clone has not checked out as the committed index has it
 * (`notCheckedOut`), so the index lists every session of the store on any machine. Sessions by
 * their latest save, newest first.
 */
function buildIndex(store: string): StoreIndex {
  const base = join(store, SESSIONS_DIR);
  const local = entries(base)
    .filter((d) => d.isDirectory() && SESSION_ID.test(d.name))
    .map((d) => d.name);
  const sessions = [
    ...local.flatMap((s) =>
      indexed(s, stampsIn(join(base, s)), (dir) => readSave(join(store, dir))),
    ),
    ...notCheckedOut(store, new Set(local)),
  ].sort(newestFirst);
  return { sessions };
}

/**
 * Writes `index.json` and `sessions.md` at the store's root (`buildIndex`): derived, never
 * appended, so two machines' saves merged are indexed by running it again, in a sparse clone too.
 */
export function writeIndex(store: string): StoreIndex {
  const index = buildIndex(store);
  write(join(store, INDEX_FILE), json(index));
  write(join(store, 'sessions.md'), indexMarkdown(index));
  return index;
}

// ---- the git store --------------------------------------------------------------------------

/** The store's files under <root>: its setting and its clone; no session takes `CLONE`. */
export const STORE_FILE = {
  CONFIG: 'store.json',
  CLONE: 'store',
} as const;
/** Who set the store: `tw store set`, or the page with the user's passkey. */
export const STORE_BY = { TERMINAL: 'terminal', PAGE: 'page' } as const;
type StoreBy = (typeof STORE_BY)[keyof typeof STORE_BY];

/** `<root>/store.json`. */
interface StoreConfig {
  url: string;
  /** When it was set (ISO). */
  set: string;
  by: StoreBy;
}

const STORE_CONFIG_SCHEMA = Joi.object<StoreConfig>({
  url: TEXT.required(),
  set: TEXT.required(),
  by: Joi.valid(...Object.values(STORE_BY)).required(),
});

/** What one git command did. */
interface GitResult {
  code: number;
  out: string;
  err: string;
}

/** Runs git: `runGit`, or a stand-in in tests (an `ls-remote` that answers, a push held back). */
export type GitRunner = (
  args: string[],
  opts: {
    cwd: string;
    env?: Record<string, string | undefined>;
    timeoutMs?: number;
  },
) => Promise<GitResult>;

/** How long a git command over the network (clone, fetch, push) may take, and the anonymous check. */
const NETWORK_TIMEOUT_MS = 120_000;
const PUBLIC_CHECK_TIMEOUT_MS = 20_000;
/** The store's lock: no session has a name with a dot. */
const STORE_LOCK = 'store.clone';
/** How long a save or a `store set` waits for another one in the same root. */
const STORE_LOCK_WAIT_MS = 300_000;
/** How many times a rejected push is tried again, each after a fetch and a rebase. */
const PUSH_RETRIES = 3;
/**
 * A save beside the removal of an older one is no rename: two machines' would conflict. Before git
 * 2.50 only the `recursive` strategy can leave renames out; later its name means the default one.
 */
const NO_RENAMES = ['-s', 'recursive', '-X', 'no-renames'];
/** The most commits one rebase takes through a derived-file conflict before it gives up. */
const MAX_REBASE_STEPS = 100;
/** How many of the saves another save conflicts in a refusal names. */
const CONFLICTS_SHOWN = 3;
/** How many files a refusal names. */
const FILES_SHOWN = 5;
/** A file in a save of the store, up to its save's folder: no part of it can be a sentence but its session's id. */
const IN_SAVE = new RegExp(`^${SESSIONS_DIR}/[a-z0-9-]+/\\d{8}-\\d{6}(?=/)`);
/** What a save or a resume says with no store set. */
const NO_STORE = 'no store set: tw store set <url>, or Store under ^B ? on the page';
/** The store's files that `writeIndex` derives from the saves: a conflict in them is regenerated. */
const DERIVED = [INDEX_FILE, 'sessions.md'];
/** The branch a first save makes when the empty clone names none. */
const DEFAULT_BRANCH = 'main';
/**
 * A protected branch, by host: what a push to it is refused with, and
 * where the project's settings keep the protection. Only the user changes it there: tw never does.
 */
const PROTECTED = {
  GITLAB: {
    refused: /You are not allowed to (?:push code to|create) protected branches/i,
    settings: 'GitLab: Settings > Repository > Protected branches',
  },
  GITHUB: {
    refused: /\bGH006\b|Protected branch update failed/i,
    settings: 'GitHub: Settings > Branches',
  },
} as const;
type ProtectedBy = (typeof PROTECTED)[keyof typeof PROTECTED];
/** What the user does about a protected branch, in a failed push and in `tw store set`'s note. */
const unprotect = (by: ProtectedBy) =>
  `the user allows their role to push or unprotects it in the project's settings (${by.settings})`;
/** How long the look at a GitLab store's protection (`protectionNote`) may take, its calls together. */
const PROTECTION_TIMEOUT_MS = 8_000;
/** GitLab's `access_level` of a rule that lets nobody push, an owner included. */
const NO_ONE = 0;
/** GitLab's roles, by their `access_level`. */
const GITLAB_ROLES = {
  Guest: 10,
  Planner: 15,
  Reporter: 20,
  Developer: 30,
  Maintainer: 40,
  Owner: 50,
  Admin: 60,
} as const;
/** The anonymous check's git config: none of the user's, so no keychain, helper or `insteadOf`. */
const NO_CONFIG = '/dev/null';
/** In the clone: no hook of the user's runs and no commit asks for a signature. */
const STORE_GIT = [
  ...['core.hooksPath=/dev/null', 'commit.gpgsign=false'],
  // Every file goes in as it is: no ignore file, no line ends changed.
  ...['core.excludesFile=/dev/null', 'core.attributesFile=/dev/null', 'core.autocrlf=false'],
].flatMap((x) => ['-c', x]);
/** The environment variables that point git at another repo: never passed into the clone's git. */
const REPO_ENV = /^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|COMMON_DIR|NAMESPACE|PREFIX)$/;
/**
 * The clone is partial: every commit and tree, and a file's bytes only once it is
 * checked out, which git then fetches.
 */
const PARTIAL = '--filter=blob:none';
/** git's warning when the store sent every object anyway: its server, or a local path, ignores the filter. */
const FILTER_IGNORED = /^warning: (.*\bfilter.*)$/im;
/** What a clone made in full says, after why. */
const IN_FULL = 'cloned in full (every save in .git), checked out sparse';
/** What the pull says when a clone made in full from before the shared images turned sparse. */
const TURNED_SPARSE =
  'the clone turned sparse, keeping its objects: only the root files and the sessions saved or resumed here are checked out';

const lastLine = (text: string) => text.trim().split('\n').pop() ?? '';
/** The git commands that write the store's files, whose messages name them. */
const WRITES_FILES: ReadonlySet<string> = new Set([
  'checkout',
  'clean',
  'read-tree',
  'rebase',
  'reset',
  SPARSE,
]);
/** A lock file of git's own in the clone, there when a git that was stopped left it. */
const GIT_LOCKED = /\b((?:index|HEAD|config|packed-refs)\.lock)': File exists/;
/** Why git could not write a file, in the words it ends such a line with. */
const NOT_WRITTEN =
  /File name too long|Illegal byte sequence|No space left on device|Permission denied/;
/**
 * Why git's `verb` failed in the clone `dir`: git's last line, but only the reason (`NOT_WRITTEN`)
 * when it writes the store's files. Anyone who can push names those, and Claude reads this message.
 * No other tw runs git there (the store's lock), so a lock file (`GIT_LOCKED`) is a left-over.
 */
function gitSaid(dir: string, verb: string, err: string): string {
  const lock = GIT_LOCKED.exec(err)?.[1];
  if (lock !== undefined)
    return `git ${verb} failed: a git that was stopped left its lock file; when no git runs there, remove ${join(dir, '.git', lock)}`;
  return WRITES_FILES.has(verb)
    ? `git ${verb} failed (${NOT_WRITTEN.exec(err)?.[0] ?? 'its own words may name a file of the store, so they are not shown'})`
    : lastLine(err) || `git ${verb} failed`;
}
/** Why a push failed: the remote's own lines and the refs it rejected, else git's last line. */
const pushReason = (err: string) =>
  err
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('remote:') || l.startsWith('!'))
    .join(' · ') || lastLine(err);

/** The environment of the clone's git: never a prompt, an editor that accepts, no foreign repo. */
function storeEnv(): Record<string, string | undefined> {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !REPO_ENV.test(k))),
    GIT_TERMINAL_PROMPT: '0',
    GIT_EDITOR: 'true',
    GIT_SEQUENCE_EDITOR: 'true',
  };
}

/** git in the clone, synchronously (the index is built in sync code): its stdout, or null when it fails. */
function cloneOut(dir: string, args: string[]): string | null {
  const p = Bun.spawnSync(['git', ...STORE_GIT, ...args], {
    cwd: dir,
    env: storeEnv(),
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: NETWORK_TIMEOUT_MS,
    windowsHide: true,
  });
  return p.exitCode === 0 ? p.stdout.toString() : null;
}

/** git, asynchronously (a push may take a while, and the server keeps answering meanwhile). */
export const runGit: GitRunner = async (args, opts) => {
  const p = Bun.spawn(['git', ...args], {
    cwd: opts.cwd,
    env: opts.env ?? storeEnv(),
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: opts.timeoutMs ?? NETWORK_TIMEOUT_MS,
    windowsHide: true,
  });
  const [out, err, code] = await Promise.all([
    Bun.readableStreamToText(p.stdout),
    Bun.readableStreamToText(p.stderr),
    p.exited,
  ]);
  if (p.signalCode) return { code: -1, out, err: `git ${args.join(' ')} timed out` };
  return { code, out, err };
};

/**
 * The store's URL as given, and the https form the public check reads, or null for a path on this
 * machine (a local path or `file://`: private, for tests and one machine). `git@host:path` and
 * `ssh://[user@]host[:port]/path` map to `https://host/path`, an https URL loses its user. Refused:
 * a password or token in the URL (a credential helper keeps it, not store.json), a remote helper
 * (`<transport>::`), a relative path, and anything that would read as a git option.
 */
export function storeUrl(raw: string): { url: string; https: string | null } {
  const url = raw.trim();
  const say = (why: string) => new Error(`store URL ${JSON.stringify(url)}: ${why}`);
  if (!url || /[\s\p{Cc}]/u.test(url) || url.startsWith('-'))
    throw say('give one URL, without spaces, that does not start with -');
  if (/^[a-z][\w+.-]*::/i.test(url)) throw say('a remote helper (<transport>::) is no store');
  if (url.startsWith('/') || /^file:\/\/\//i.test(url)) return { url, https: null };
  let m = /^(https?):\/\/(?:([^@/]*)@)?([^/@]+)(\/.+)$/i.exec(url);
  if (m) {
    if (m[2]?.includes(':'))
      throw say('it holds a password or token: keep that in a credential helper, not the URL');
    return {
      url,
      https: `${(m[1] ?? '').toLowerCase()}://${m[3] ?? ''}${m[4] ?? ''}`,
    };
  }
  m = /^(?:ssh|git|git\+ssh|ssh\+git):\/\/(?:[^@/]*@)?([^/:@]+)(?::\d+)?(\/.+)$/i.exec(url);
  if (m) return { url, https: `https://${m[1] ?? ''}${m[2] ?? ''}` };
  m = /^(?:[^@/:]+@)?([^/:@]+):(?!\/\/)(.+)$/.exec(url);
  if (m)
    return {
      url,
      https: `https://${m[1] ?? ''}/${(m[2] ?? '').replace(/^\/+/, '')}`,
    };
  throw say('give an https://, ssh:// or git@host:path URL, file:// or an absolute path');
}

/**
 * Throws when anyone can read the store: `git ls-remote` on its https form, with no
 * credential, no askpass, no prompt and none of the user's or the system's git config (so neither a
 * keychain nor an `insteadOf` can make a private repo look public, or a public one private), from an
 * empty HOME (no .netrc). Exit 0 means it answered anyone: refused. Any other answer (sign-in
 * needed, not found, no network) counts as private. A path on this machine is private.
 */
export async function refusePublic(url: string, git: GitRunner = runGit): Promise<void> {
  const { https } = storeUrl(url);
  if (https === null) return;
  const home = mkdtempSync(join(tmpdir(), 'tw-anon-'));
  try {
    const env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
      HOME: home,
      XDG_CONFIG_HOME: home,
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '',
      SSH_ASKPASS: '',
      GIT_CONFIG_GLOBAL: NO_CONFIG,
      GIT_CONFIG_NOSYSTEM: '1',
    };
    const args = ['-c', 'credential.helper=', 'ls-remote', '--', https];
    const r = await git(args, {
      cwd: home,
      env,
      timeoutMs: PUBLIC_CHECK_TIMEOUT_MS,
    });
    if (r.code === 0)
      throw new Error(
        `${url} is public: anyone can read it without signing in (git ls-remote ${https} answers). A store holds your sessions: make the repo private, then set it again`,
      );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** The store setting, or null when none is set. */
export function readStore(root: string): StoreConfig | null {
  const file = join(root, STORE_FILE.CONFIG);
  if (!existsSync(file)) return null;
  return mustShape(file, JSON.parse(readFileSync(file, 'utf8')), STORE_CONFIG_SCHEMA);
}

/**
 * Runs `fn` holding the store's lock (lock.ts), so a save in the terminal and one from the page
 * never run git in the clone at once. Waits up to STORE_LOCK_WAIT_MS for the holder, then throws.
 */
export const withStoreLock = <T>(root: string, fn: () => Promise<T>): Promise<T> =>
  withLongLock(root, STORE_LOCK, STORE_LOCK_WAIT_MS, fn);

/**
 * Runs `fn`, a resume or a forget of session `s`, once no other one of `s` runs: each replaces or
 * removes its folder, and builds in the same places beside it. Taken before the store's lock.
 */
export const withFolderLock = <T>(root: string, s: string, fn: () => Promise<T>): Promise<T> =>
  withLongLock(root, `${s}.folder`, STORE_LOCK_WAIT_MS, fn);

/** git in the clone: its config (STORE_GIT) and environment, and the whole result. */
const inClone =
  (dir: string, git: GitRunner) =>
  (...args: string[]) =>
    git([...STORE_GIT, ...args], { cwd: dir });

/** Like `inClone`, but throws `what: <why>` (`gitSaid`) when git fails. */
const mustClone =
  (dir: string, git: GitRunner) =>
  async (what: string, ...args: string[]) => {
    const r = await inClone(dir, git)(...args);
    if (r.code !== 0) throw new Error(`${what}: ${gitSaid(dir, args[0] ?? '', r.err)}`);
    return r.out.trim();
  };

/**
 * Counts the clone's commits on no remote branch (never pushed), on any branch of its own: during a
 * rebase HEAD is the remote's, and only the branch has them.
 */
const COUNT_UNPUSHED = 'rev-list --count --exclude=refs/tags/* --all --not --remotes'.split(' ');
const unpushed = async (dir: string, git: GitRunner): Promise<number> =>
  Number(await mustClone(dir, git)("can't count the commits not pushed", ...COUNT_UNPUSHED));

/**
 * Clones `url` into `tmp` partial and sparse: `--filter=blob:none --sparse`, so it
 * has every commit and tree and, checked out in cone mode, the root files only (index.json,
 * sessions.md); a save or a resume checks out its session (`pullStore`), and git fetches its files
 * then. A store that refuses the filter is cloned again in full, and one that ignores it (git
 * warns: a server without it, or a local path) sends every object: both checked out sparse, and
 * what it returns, the note, says so. Throws when no clone works.
 */
async function cloneSparse(root: string, url: string, tmp: string, git: GitRunner) {
  const clone = (...filter: string[]) =>
    git([...STORE_GIT, 'clone', '-q', ...filter, '--sparse', '--', url, tmp], {
      cwd: root,
    });
  const partial = await clone(PARTIAL);
  if (partial.code === 0) {
    const ignored = FILTER_IGNORED.exec(partial.err)?.[1];
    return ignored === undefined
      ? undefined
      : `the store ignored the partial clone (${ignored}): ${IN_FULL}`;
  }
  rmSync(tmp, { recursive: true, force: true });
  const full = await clone();
  if (full.code !== 0) {
    rmSync(tmp, { recursive: true, force: true });
    throw new Error(`can't clone ${url}: ${lastLine(full.err)}`);
  }
  return `the store refused a partial clone (${lastLine(partial.err)}): ${IN_FULL}`;
}

/**
 * The clone at `<root>/store/` of `url`: kept when its origin is `url`, else cloned again (beside
 * it, then put in its place) partial and sparse (`cloneSparse`, whose note it returns). The old
 * clone is set aside, as the store it came from may be gone, and the note says where. Refused
 * while it holds commits not pushed, or git can't tell, and when `<root>/store` is a session of old or a
 * folder that is no clone.
 */
async function ensureClone(
  root: string,
  url: string,
  git: GitRunner,
): Promise<{ cloned: boolean; note?: string }> {
  const dir = join(root, STORE_FILE.CLONE);
  if (existsSync(dir)) {
    if (existsSync(join(dir, SESSION_FILE)))
      throw new Error(`${dir} holds a session named store: rename it before setting a store`);
    if (!existsSync(join(dir, '.git')) && entries(dir).length)
      throw new Error(`${dir} is not a git clone: remove it, then set the store again`);
    const origin = existsSync(join(dir, '.git'))
      ? (await inClone(dir, git)('remote', 'get-url', 'origin')).out.trim()
      : '';
    if (origin === url) return { cloned: false };
    const ahead = existsSync(join(dir, '.git')) ? await unpushed(dir, git) : 0;
    if (ahead > 0)
      throw new Error(
        `the store clone at ${dir} holds ${String(ahead)} commit(s) not pushed to ${origin}: run tw save to push them, or remove ${dir}`,
      );
  }
  const tmp = join(root, `.${STORE_FILE.CLONE}.clone`);
  rmSync(tmp, { recursive: true, force: true });
  const note = await cloneSparse(root, url, tmp, git);
  const old = setAsideIfAny(root, dir);
  renameSync(tmp, dir);
  const notes = [
    ...(note === undefined ? [] : [note]),
    ...(old ? [`the clone of the store before is kept at ${old.dir} until ${old.until}`] : []),
  ];
  return { cloned: true, ...(notes.length ? { note: notes.join(' · ') } : {}) };
}

/** A GitLab project as `protectionNote` reads it: its default branch and the user's access. */
interface GitlabProject {
  default_branch: string | null;
  empty_repo?: boolean;
  permissions?: {
    project_access?: { access_level: number } | null;
    group_access?: { access_level: number } | null;
  };
  /** The groups the project is shared with: the user may be in one, with at most this access. */
  shared_with_groups?: { group_access_level: number }[];
}
const GITLAB_ACCESS = Joi.object({
  access_level: Joi.number().required(),
}).allow(null);
const GITLAB_PROJECT_SCHEMA = Joi.object<GitlabProject>({
  default_branch: Joi.string().required().allow(null),
  empty_repo: Joi.boolean(),
  permissions: Joi.object({
    project_access: GITLAB_ACCESS,
    group_access: GITLAB_ACCESS,
  }),
  shared_with_groups: Joi.array().items(
    Joi.object({ group_access_level: Joi.number().required() }),
  ),
});

/** Who may push to a protected branch: a role, or the one user, group, deploy key or custom role it names. */
interface PushRule {
  access_level: number | null;
  [id: `${string}_id`]: number | null;
}
interface GitlabProtection {
  /** A branch's name, or a pattern with `*`. */
  name: string;
  push_access_levels: PushRule[];
}
const GITLAB_PROTECTION_SCHEMA = Joi.array().items(
  Joi.object<GitlabProtection>({
    name: Joi.string().required(),
    push_access_levels: Joi.array()
      .items(Joi.object({ access_level: Joi.number().required().allow(null) }))
      .required(),
  }),
);

/**
 * `glab <args>`'s stdout, or undefined when it can't be had: no glab, an error, or not there by
 * `until` (ms). It never waits for what a stopped glab leaves running with its stdout open.
 */
async function glabOut(args: string[], until: number): Promise<string | undefined> {
  try {
    const p = Bun.spawn([glabTool(), ...args], {
      cwd: tmpdir(),
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
      timeout: Math.max(1, until - Date.now()),
      killSignal: 'SIGKILL',
      windowsHide: true,
    });
    const reader = p.stdout.getReader();
    const chunks: Uint8Array[] = [];
    const read = async () => {
      for (let r = await reader.read(); !r.done; r = await reader.read()) chunks.push(r.value);
    };
    const all = read();
    const code = await p.exited;
    if (code !== 0) await reader.cancel();
    await all;
    return code === 0 ? Buffer.concat(chunks).toString('utf8') : undefined;
  } catch {
    return undefined;
  }
}

/** A branch's name as a protected branch's `pattern` matches it: `*` is any text. */
const protects = (pattern: string, branch: string) =>
  new RegExp(
    `^${pattern
      .split('*')
      .map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}$`,
  ).test(branch);

/** A GitLab access level by its role's name. */
const roleName = (level: number) =>
  Object.entries(GITLAB_ROLES).find(([, n]) => n === level)?.[0] ?? `access level ${String(level)}`;

/**
 * Why `project`'s user can't push to its default branch by `protections`, or after the first push
 * of an empty project may not; undefined when they can, or when it can't be told (a rule names a
 * user, a group or a deploy key, or the user's role isn't known). GitLab takes a push that any rule
 * matching the branch allows, and the highest access the user has.
 */
function pushRefusal(project: GitlabProject, protections: GitlabProtection[]): string | undefined {
  const branch = project.default_branch ?? DEFAULT_BRANCH;
  const rules = protections
    .filter((x) => protects(x.name, branch))
    .flatMap((x) => x.push_access_levels);
  if (!rules.length)
    return project.empty_repo
      ? `the project is empty, and GitLab may protect ${branch} after its first push: if later saves are refused, ${unprotect(PROTECTED.GITLAB)}`
      : undefined;
  const named = rules.some((r) =>
    Object.entries(r).some(([key, id]) => key.endsWith('_id') && id !== null),
  );
  const levels = rules.flatMap((r) => (r.access_level === null ? [] : [r.access_level]));
  if (named || levels.length < rules.length) return undefined;
  const says = (who: string) =>
    `${branch} is a protected branch of the store, and ${who}, so a save's push will be refused: ${unprotect(PROTECTED.GITLAB)}`;
  const roles = levels.filter((n) => n !== NO_ONE);
  if (!roles.length) return says('its rule lets no one push');
  const { project_access, group_access } = project.permissions ?? {};
  const own = Math.max(project_access?.access_level ?? 0, group_access?.access_level ?? 0);
  const shared = (project.shared_with_groups ?? []).map((g) => g.group_access_level);
  const needed = Math.min(...roles);
  if (!own || Math.max(own, ...shared) >= needed) return undefined;
  return says(`pushing to it takes ${roleName(needed)} (your role: ${roleName(own)})`);
}

/**
 * What `tw store set` says at once when a push to the store at `url` would be refused
 *: GitLab protects a project's default branch, often right after its
 * first push, and a save would only find out at its push. Read with glab, GET only, when it is
 * signed in to the store's host (so no token goes to another): the project, its protected branches
 * and the user's role (`pushRefusal`). Best effort within `timeoutMs`: a path on this machine,
 * GitHub, no glab, not signed in, too slow or any error, and it says nothing. Only the user changes
 * a protection.
 */
export async function protectionNote(
  url: string,
  timeoutMs = PROTECTION_TIMEOUT_MS,
): Promise<string | undefined> {
  const { https } = storeUrl(url);
  if (https === null || !URL.canParse(https)) return undefined;
  const { host, hostname: name, pathname } = new URL(https);
  if (name === 'github.com') return undefined;
  const until = Date.now() + timeoutMs;
  if ((await glabOut(['auth', 'status', '--hostname', host], until)) === undefined)
    return undefined;
  const path = pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  const at = `projects/${encodeURIComponent(path)}`;
  const get = (endpoint: string) =>
    glabOut(['api', '--method', 'GET', '--hostname', host, endpoint], until);
  const [project, protections] = await Promise.all([
    get(at),
    get(`${at}/protected_branches?per_page=100`),
  ]);
  if (project === undefined || protections === undefined) return undefined;
  try {
    return pushRefusal(
      mustShape(at, JSON.parse(project), GITLAB_PROJECT_SCHEMA),
      mustShape(at, JSON.parse(protections), GITLAB_PROTECTION_SCHEMA),
    );
  } catch {
    return undefined; // not GitLab's JSON
  }
}

/**
 * Sets the store (`tw store set`, or the page once the passkey signed): the public check first,
 * before anything is written, then the clone (partial and sparse, `ensureClone`), then
 * `<root>/store.json`, all holding the store's lock. `note` says when the clone is in full, then
 * when the store's branch is protected against the user's push (`protectionNote`).
 */
export async function setStore(
  root: string,
  raw: string,
  by: StoreBy,
  git: GitRunner = runGit,
): Promise<StoreConfig & { cloned: boolean; note?: string }> {
  const { url } = storeUrl(raw);
  const { note, ...set } = await withStoreLock(root, async () => {
    await refusePublic(url, git);
    const clone = await ensureClone(root, url, git);
    const config: StoreConfig = { url, set: new Date().toISOString(), by };
    const file = join(root, STORE_FILE.CONFIG);
    write(`${file}.tmp`, json(config));
    renameSync(`${file}.tmp`, file);
    return { ...config, ...clone };
  });
  const notes = [note, await protectionNote(url)].filter((n) => n !== undefined);
  return { ...set, ...(notes.length ? { note: notes.join(' · ') } : {}) };
}

/**
 * The store as `tw store` and GET /api/store show it: the setting (url null when none), the clone,
 * its last commit (the newest save there, this machine's or one pulled) and the commits not pushed.
 */
export function storeState(root: string) {
  const config = readStore(root);
  if (!config) return { url: null };
  const dir = join(root, STORE_FILE.CLONE);
  const log = existsSync(join(dir, '.git'))
    ? gitOut(dir, ['log', '-1', '--format=%H%n%cI%n%s'])
    : null;
  const [commit, at, subject] = log ? log.split('\n') : [];
  const ahead = existsSync(join(dir, '.git')) ? gitOut(dir, COUNT_UNPUSHED) : null;
  return {
    ...config,
    clone: dir,
    last: commit ? { commit, at, subject } : null,
    ahead: Number(ahead ?? 0),
  };
}

/** Each session repo's checkout for the close prompt: branch, commits not pushed, dirty entries. */
export async function repoStates(session: Session) {
  return Promise.all(
    session.repos.map(async (r) => {
      const code = await repoCode(r.path, () => Promise.resolve(undefined));
      return code
        ? {
            name: r.name,
            branch: code.branch,
            ahead: code.ahead ?? 0,
            dirty: code.dirty,
          }
        : { name: r.name, branch: null, ahead: 0, dirty: 0, missing: true };
    }),
  );
}

/** A rebase stopped on a conflict that is not only the derived index files: it was aborted. */
class RebaseConflict extends Error {}

/**
 * Rebases the clone's commits not pushed onto `upstream`. A conflict in the derived files alone
 * (index.json, sessions.md) is resolved by regenerating them from the saves (`writeIndex`). A
 * commit with any other conflict is left out with `drop`, which gets the saves it is in (and no
 * file of them); without it the rebase is aborted and throws RebaseConflict, which names them.
 */
async function rebaseOnto(
  dir: string,
  upstream: string,
  git: GitRunner,
  drop?: (saves: string) => void,
): Promise<void> {
  const run = inClone(dir, git);
  // git names who rebases too, and refuses to on a machine where it finds no one.
  const who = await identity(dir, hostname(), git);
  let r = await run(...who, 'rebase', '-q', ...NO_RENAMES, upstream);
  for (let step = 0; r.code !== 0; step++) {
    const listed = await run('diff', NAME_ONLY, '--diff-filter=U');
    const conflicted = listed.out.split('\n').filter(Boolean);
    const own = conflicted.filter((f) => !DERIVED.includes(f));
    const saves = [...new Set(own.map((f) => IN_SAVE.exec(f)?.[0] ?? 'a file of no save'))];
    const more = saves.length > CONFLICTS_SHOWN ? ', …' : '';
    const named = `${saves.slice(0, CONFLICTS_SHOWN).join(', ')}${more}`;
    if (!conflicted.length || step > MAX_REBASE_STEPS || (own.length && !drop)) {
      await run('rebase', '--abort');
      throw new RebaseConflict(
        own.length
          ? `another save conflicts with this one in ${named}`
          : `the rebase onto ${upstream} stopped: ${gitSaid(dir, 'rebase', r.err)}`,
      );
    }
    if (own.length) {
      drop?.(named);
      r = await run(...who, 'rebase', '--skip');
      continue;
    }
    writeIndex(dir);
    await run('add', '--', ...DERIVED);
    r = await run(...who, 'rebase', '--continue');
  }
}

/** Whether `origin/<branch>` has commits the clone's HEAD does not. */
async function remoteAhead(dir: string, branch: string, git: GitRunner): Promise<boolean> {
  const run = inClone(dir, git);
  if ((await run('rev-parse', '-q', '--verify', `refs/remotes/origin/${branch}`)).code !== 0)
    return false;
  return (await run('merge-base', '--is-ancestor', `origin/${branch}`, 'HEAD')).code !== 0;
}

/**
 * A rebase left by a crash aborted, and anything not committed thrown away (only a save writes
 * here, and a save that never committed is written again by this one): whether HEAD is born, and
 * how many entries `git status` listed.
 */
async function cleanClone(dir: string, git: GitRunner) {
  const run = inClone(dir, git);
  const must = mustClone(dir, git);
  if (['rebase-merge', 'rebase-apply'].some((d) => existsSync(join(dir, '.git', d))))
    await run('rebase', '--abort');
  const born = (await run('rev-parse', '-q', '--verify', 'HEAD')).code === 0;
  const status = await run('status', PORCELAIN, '--ignored');
  const discarded = status.out.split('\n').filter(Boolean).length;
  if (discarded) {
    // Before the first commit there is no HEAD to reset to: the index is emptied instead.
    await must('reset the clone', ...(born ? ['reset', '-q', '--hard'] : ['read-tree', '--empty']));
    await must('clean the clone', 'clean', '-fdxq');
  }
  return { born, discarded };
}

/**
 * The clone checked out sparse in cone mode. One cloned in full before turns
 * sparse here, keeping every object it has: `git sparse-checkout set --cone` (what `init --cone`
 * and `set` did) leaves the root files only, and each save and resume adds its session. Whether it
 * turned now.
 */
async function sparsen(dir: string, git: GitRunner): Promise<boolean> {
  const run = inClone(dir, git);
  const on = async (key: string) => (await run('config', '--bool', key)).out.trim() === 'true';
  if ((await on('core.sparseCheckout')) && (await on('core.sparseCheckoutCone'))) return false;
  await mustClone(dir, git)('check the clone out sparse', SPARSE, 'set', '--cone');
  return true;
}

/**
 * The clone's branch caught up with the remote's: the commits not pushed rebased onto it, or,
 * before the first commit, the remote's branch checked out. How many commits came, and the saves
 * of the commits left out, each in conflict with another machine's: a commit that waits would
 * else stop every later save and resume here.
 */
async function catchUp(dir: string, branch: string, born: boolean, git: GitRunner) {
  const run = inClone(dir, git);
  const must = mustClone(dir, git);
  const remote = `refs/remotes/origin/${branch}`;
  const dropped: string[] = [];
  if ((await run('rev-parse', '-q', '--verify', remote)).code !== 0) return { pulled: 0, dropped };
  const count = async (range: string) =>
    Number((await must('count the commits', 'rev-list', '--count', range)).trim());
  if (!born) {
    await must('check out the store', 'checkout', '-q', '-B', branch, remote);
    return { pulled: await count('HEAD'), dropped };
  }
  const pulled = await count(`HEAD..${remote}`);
  await rebaseOnto(dir, remote, git, (saves) => void dropped.push(saves));
  return { pulled, dropped };
}

/**
 * The clone made ready for a save or a resume: cleaned (`cleanClone`), sparse
 * (`sparsen`), the remote fetched and the branch caught up (`catchUp`), then `cone` (each a
 * `sessions/<s>`) added to what is checked out, so git fetches those files' bytes now (a partial
 * clone has none it did not check out). The branch is the clone's (git names it after the remote's
 * default on an empty clone), else main. A clone that turned sparse here fetches with the filter
 * once, so it turns partial too (its next fetches bring no file's bytes until it is checked out),
 * and `note` says it turned; it also names the saves `catchUp` left out.
 */
async function pullStore(dir: string, git: GitRunner, cone: readonly string[] = []) {
  const run = inClone(dir, git);
  const must = mustClone(dir, git);
  const { born, discarded } = await cleanClone(dir, git);
  const turned = await sparsen(dir, git);
  if (!turned || (await run('fetch', '-q', PARTIAL, 'origin')).code !== 0)
    await must("can't reach the store", 'fetch', '-q', '--prune', 'origin');
  const branch = (await run('symbolic-ref', '--short', '-q', 'HEAD')).out.trim() || DEFAULT_BRANCH;
  const { pulled, dropped } = await catchUp(dir, branch, born, git);
  if (cone.length) await must(`check out ${cone.join(', ')}`, SPARSE, 'add', '--', ...cone);
  const notes = [
    ...(turned ? [TURNED_SPARSE] : []),
    ...dropped.map(
      (saves) =>
        `a save made here that was not pushed yet conflicts with another one in ${saves}: it was dropped, save that session again`,
    ),
  ];
  return { branch, pulled, discarded, ...(notes.length ? { note: notes.join('; ') } : {}) };
}

/** The identity of the save's commit and its rebase: the user's, or tree-web's on `host` when git has none. */
async function identity(dir: string, host: string, git: GitRunner): Promise<string[]> {
  const run = inClone(dir, git);
  const name = (await run('config', 'user.name')).out.trim();
  const email = (await run('config', 'user.email')).out.trim();
  return name && email ? [] : ['-c', 'user.name=tree-web', '-c', `user.email=tree-web@${host}`];
}

/**
 * Drops the save's commit (HEAD) after its rebase met another save in the same folder (two
 * machines saved the session in the same second): the session is still here, a new save makes
 * another folder.
 */
async function dropSave(dir: string, git: GitRunner): Promise<void> {
  const run = inClone(dir, git);
  if ((await run('rev-parse', '-q', '--verify', 'HEAD~1')).code === 0)
    await run('reset', '-q', '--hard', 'HEAD~1');
  else {
    await run('update-ref', '-d', 'HEAD');
    await run('read-tree', '--empty');
    await run('clean', '-fdq');
  }
}

/**
 * Pushes the clone's branch. A rejected push whose remote moved meanwhile (another machine saved)
 * is fetched, rebased (`rebaseOnto`) and pushed again, PUSH_RETRIES times at most; one that fails
 * for another reason (sign-in, no network) is not, nor one the remote refused because the branch is
 * protected, which says what the user changes (`PROTECTED`). Throws why when it gives up: the
 * save's commit stays in the clone for the next save to push, unless the rebase met another save in
 * the same folder, when it is dropped (`dropSave`).
 */
async function pushStore(dir: string, branch: string, git: GitRunner): Promise<number> {
  const run = inClone(dir, git);
  const ref = `refs/heads/${branch}`;
  for (let tries = 1; ; tries++) {
    const r = await run('push', '-q', '-u', 'origin', `${ref}:${ref}`);
    if (r.code === 0) return tries;
    const by = Object.values(PROTECTED).find((x) => x.refused.test(r.err));
    if (by)
      throw new Error(
        `push failed: ${branch} is a protected branch of the store: ${unprotect(by)}; the save's commit waits in ${dir}, and the next tw save pushes it`,
      );
    const reason = pushReason(r.err);
    const fetched = await run('fetch', '-q', 'origin');
    if (tries > PUSH_RETRIES || fetched.code !== 0 || !(await remoteAhead(dir, branch, git)))
      throw new Error(
        `push failed: ${reason} (tried ${String(tries)}); the save's commit stays in ${dir} for the next save to push`,
      );
    try {
      await rebaseOnto(dir, `origin/${branch}`, git);
    } catch (err) {
      if (!(err instanceof RebaseConflict)) throw err;
      await dropSave(dir, git);
      throw new Error(`${err.message}: this save was dropped, save again`);
    }
  }
}

/** `tw save`'s options: the snapshot's, and git (a stand-in in tests). */
export interface StoreSaveOptions extends SnapshotOptions {
  git?: GitRunner;
}

/**
 * The store set (else ✗ NO_STORE) and its clone, kept or made again for its URL; that URL, and the
 * clone's note when it was made in full (`ensureClone`).
 */
async function setClone(root: string, git: GitRunner): Promise<{ url: string; note?: string }> {
  const config = readStore(root);
  if (!config) throw new Error(NO_STORE);
  const { note } = await ensureClone(root, config.url, git);
  return { url: config.url, ...(note === undefined ? {} : { note }) };
}

/** What a chain in the clone keeps of its first steps: the store's URL and how the pull went. */
interface CloneCtx {
  url: string;
  branch: string;
  pulled: number;
  discarded: number;
}

/** The `store` step of a chain in the clone: `setClone`, its URL kept in `ctx`, its note said. */
const storeStep =
  (root: string, git: GitRunner, ctx: CloneCtx) =>
  async <V>(v: V, say: (note: string) => void): Promise<V> => {
    const set = await setClone(root, git);
    ctx.url = set.url;
    if (set.note !== undefined) say(set.note);
    return v;
  };

/** The `pull` step's work: `pullStore` with `cone` checked out, kept in `ctx`, its note said. */
async function pullStep(
  dir: string,
  git: GitRunner,
  { ctx, cone, say }: { ctx: CloneCtx; cone?: readonly string[]; say: (note: string) => void },
) {
  const { note, ...pulled } = await pullStore(dir, git, cone);
  Object.assign(ctx, pulled);
  if (note !== undefined) say(note);
}

/** The store chain's input: the session, and the time, machine and profile fixed before it runs. */
interface StoreSaveInput {
  s: string;
  at: string;
  host: string;
  profile: Profile;
}

/**
 * `tw save <s>` as one chain (tw.ts runs it between its begin and finish, holding the store's
 * lock): store (the setting, and the clone kept or made again for its URL, partial and sparse),
 * public (refused when anyone can read it), pull (`pullStore`, checking out `sessions/<s>` only,
 * which the save's `content` and `write` read), then the save chain's own steps into the clone
 * (`saveSteps`), commit (`save <s> <stamp> from <host>`) and push (`pushStore`). The output is the
 * save's report with `store: {url, branch, commit, pulled, discarded, tries}` and a `result` line:
 * ▲ (warning) when the guard held a file, ✓ otherwise; any step that throws makes it ✗. The line
 * also says how many older saves left the branch (`pruneSaves`) and how many texts an earlier
 * resume held that the save lacks (`heldBefore`). A session
 * unchanged since its newest save in the clone is ✓ `<s> unchanged since <stamp>`
 * with no folder, index change or commit (`commit` null), each skipped step saying so; its push
 * step pushes only the clone's commits a save before it could not push (`tries` 0 when none).
 * Every decision is code's; images go in as they are (see the module docblock).
 */
export function storeSave(root: string, s: string, opts: StoreSaveOptions) {
  const git = opts.git ?? runGit;
  const dir = join(root, STORE_FILE.CLONE);
  const input: StoreSaveInput = {
    s,
    at: (opts.now ?? new Date()).toISOString(),
    host: opts.host ?? hostname(),
    profile: opts.profile,
  };
  const ctx: CloneCtx = {
    url: '',
    branch: DEFAULT_BRANCH,
    pulled: 0,
    discarded: 0,
  };
  const before = pipe<StoreSaveInput>()
    .then('store', storeStep(root, git, ctx))
    .then('public', async (v) => {
      await refusePublic(ctx.url, git);
      return v;
    })
    .then('pull', async (v, say): Promise<SaveInput> => {
      await pullStep(dir, git, { ctx, cone: [`${SESSIONS_DIR}/${s}`], say });
      return { ...v, store: dir };
    });
  const steps = saveSteps(root, s, { ...opts, prune: true }, before)
    .then('commit', async (report, say) => {
      if (report.unchanged !== null) {
        say(skippedAs(report.unchanged));
        return { ...report, commit: null };
      }
      const must = mustClone(dir, git);
      const who = await identity(dir, input.host, git);
      await must('stage the save', 'add', '-A', '-f');
      const subject = `save ${s} ${stampOf(report.at)} from ${input.host}`;
      await must('commit the save', ...who, 'commit', '-q', '--no-verify', '-m', subject);
      return {
        ...report,
        commit: await must('read the commit', 'rev-parse', 'HEAD'),
      };
    })
    .then('push', async ({ commit, ...report }, say) => {
      if (report.unchanged !== null) {
        const earlier = await unpushed(dir, git);
        const tries = earlier ? await pushStore(dir, ctx.branch, git) : 0;
        const pushed = earlier ? `; pushed ${String(earlier)} commit(s) of an earlier save` : '';
        say(earlier ? `${unchangedSince(report.unchanged)}${pushed}` : skippedAs(report.unchanged));
        return {
          ...report,
          store: { ...ctx, commit, tries },
          result: {
            level: LEVEL.SUCCESS,
            text: `${s} ${unchangedSince(report.unchanged)}${pushed}${heldBeforeText(report.guard.held_before)}`,
          },
        };
      }
      const tries = await pushStore(dir, ctx.branch, git);
      const held = report.guard.held.length;
      const now = held ? ` · ${String(held)} held by the guard` : '';
      const text = `${s} saved to ${ctx.url}${now}${prunedText(report.pruned.length)}${heldBeforeText(report.guard.held_before)}${laterText(report.later_save)}`;
      return {
        ...report,
        store: { ...ctx, commit, tries },
        result: { level: held || report.later_save ? LEVEL.WARNING : LEVEL.SUCCESS, text },
      };
    });
  return { input, steps };
}

// ---- forget ----------------------------------------------------------------

/** A saved file's text is the guard's marker, a log's in its fence too. */
const isHeldText = (text: string) => unfenced(text).startsWith(HELD_MARK);

/**
 * The files of the save `dir` (of session `s`) that are the guard's marker while the session here has
 * the text itself: this machine has their only whole copy. Read from the save, so an unchanged
 * save's count too (its own run checked nothing). A pane that is the marker here as well (a held
 * issue note) is not one.
 */
export function heldInSave(root: string, s: string, dir: string): string[] {
  return saveFiles(dir).files.filter((path) => {
    if (!isHeldText(readFileSync(join(dir, path), 'utf8'))) return false;
    const here = join(root, s, path.endsWith(LOG_MD) ? path.slice(0, -MD.length) : path);
    return existsSync(here) && !isHeldText(readFileSync(here, 'utf8'));
  });
}

/** A session of this machine as a save would hold it, without what only the save chain changes. */
interface Mine {
  texts: Text[];
  images: string[];
  /** Files no save holds that are the user's. */
  strays: string[];
}

/** The two files a save writes with more in them than the session has: each repo's `code` goes. */
function plainSession(text: string): string {
  try {
    const x: unknown = JSON.parse(text);
    if (!isObject(x) || !Array.isArray(x.repos)) return text;
    const repos = x.repos.map((r: unknown) => (isObject(r) ? { ...r, code: undefined } : r));
    return json({ ...x, repos });
  } catch {
    return text;
  }
}

/** tree-web's own temp files and the system's; any other dot file is the user's. */
const NOBODYS = /^\.(DS_Store|localized|.*\.tmp)$/;

/** The runs a save or a resume adds, whose records and chat lines are no work of the user's. */
const chainRuns = (runs: ReadonlyMap<string, Text>) =>
  new Set([
    ...saveRuns(runs),
    ...[...runs].flatMap(([id, t]) => (chainOf(t.text) === STORE_CHAIN.RESUME ? [id] : [])),
  ]);

function mineOf(root: string, s: string): Mine & { ours: ReadonlySet<string> } {
  const session = readSession(root, s);
  const leftOut: LeftOut[] = [];
  const runs = runTexts(root, s, leftOut);
  const ours = chainRuns(runs);
  const v = {
    ...{ session, repos: session.repos, runs, saves: ours },
    chat: chatTexts(root, s, session.title, runs),
    asks: askTexts(root, s, '', leftOut),
    panes: paneTexts(
      root,
      s,
      { brief: () => '', treeAscii: () => ({ ok: true, ascii: '' }) },
      leftOut,
    ),
    lists: listTexts(root, s),
  };
  const images = assetNames(root, s, leftOut);
  leftOut.push(...strays(root, s));
  return {
    texts: ownTexts(v).map((t) => ({
      path: t.path,
      text:
        t.path === SESSION_FILE
          ? plainSession(t.text)
          : t.path.endsWith(MD)
            ? relinked(s, t.path, t.text)
            : t.text,
    })),
    images,
    strays: leftOut
      .filter((x) => !OURS.has(x.why) && !NOBODYS.test(basename(x.path)))
      .map((x) => x.path),
    ours,
  };
}

const printOf = (v: Mine) => digestOf(v.texts, [...v.images, ...v.strays]);

/** The hash of session `s` as it is here now (`Mine`); null when there is none that reads. */
export function printHere(root: string, s: string): string | null {
  try {
    return printOf(mineOf(root, s));
  } catch {
    return null;
  }
}

/** The hash (`printHere`) session `s` had when it was last resumed. */
const resumedFile = (root: string, s: string) => join(root, `.${s}.resumed`);

/** How long an id is in a repo of sha256 ids. */
const SHA256_HEX = 64;
/** git's id of a file with these bytes, in a repo whose ids are as long as `like`. */
const blobId = (data: string | Uint8Array, like: string) => {
  const bytes = Buffer.from(data);
  return new Bun.CryptoHasher(like.length === SHA256_HEX ? 'sha256' : 'sha1')
    .update(`blob ${String(bytes.length)}\0`)
    .update(bytes)
    .digest('hex');
};

/**
 * Session `s` here against its save `stamp` as the remote holds it (`origin/<branch>`, fetched by
 * the caller, who holds the lock), file by file: `missing`, the files it lacks or has otherwise (a
 * held one too); `redacted`, those it has only as the guard redacted them; `strays`, those no save
 * holds; `print`, what was compared (`printHere`).
 */
export async function onlyHere(
  root: string,
  s: string,
  save: { branch: string; stamp: string },
  { git, deps }: { git: GitRunner; deps: GuardDeps },
) {
  const mine = mineOf(root, s);
  const run = inClone(join(root, STORE_FILE.CLONE), git);
  const [base, ref] = [`${SESSIONS_DIR}/${s}`, `refs/remotes/origin/${save.branch}`];
  const dir = `${base}/${save.stamp}`;
  const listed = await run('ls-tree', '-r', '-z', ref, '--', `${dir}/`, `${base}/${ASSETS_DIR}/`);
  const ids = new Map(
    listed.out.split('\0').flatMap((l) => {
      const m = /^100\d{3} blob (\w+)\t(.+)$/s.exec(l);
      return m?.[1] && m[2] ? [[m[2], m[1]] as const] : [];
    }),
  );
  /** A file of the save as `mineOf` gives this machine's. */
  const theirs = async (path: string) => {
    const id = ids.get(`${dir}/${path}`);
    const r = id === undefined ? undefined : await run('cat-file', 'blob', id);
    if (r?.code !== 0) return undefined;
    if (path === SESSION_FILE) return plainSession(r.out);
    return path === CHAT_FILE ? withoutRuns(r.out, mine.ours) : r.out;
  };
  const differ: { path: string; there: string | undefined }[] = [];
  for (const { path, text } of mine.texts) {
    const id = ids.get(`${dir}/${path}`);
    if (id !== undefined && blobId(text, id) === id) continue;
    const there = await theirs(path);
    if (there !== text) differ.push({ path, there });
  }
  const guarded = differ.some((x) => x.there !== undefined)
    ? new Map((await guardFiles(mine.texts, deps, false)).files.map((f) => [f.path, f.text]))
    : new Map<string, string>();
  const isRedacted = (x: { path: string; there: string | undefined }) =>
    x.there !== undefined && x.there === guarded.get(x.path);
  const images = mine.images.filter((name) => {
    const id = ids.get(`${base}/${ASSETS_DIR}/${name}`);
    return id === undefined || blobId(readFileSync(join(root, s, ASSETS_DIR, name)), id) !== id;
  });
  return {
    missing: [
      ...differ.filter((x) => !isRedacted(x)).map((x) => x.path),
      ...images.map((name) => `${ASSETS_DIR}/${name}`),
    ],
    redacted: differ.filter(isRedacted).map((x) => x.path),
    strays: mine.strays,
    print: printOf(mine),
  };
}

/** The remote's branches fetched, those it no longer has dropped (the caller holds the lock). */
export const fetchStore = (root: string, git: GitRunner = runGit) =>
  mustClone(join(root, STORE_FILE.CLONE), git)(
    "can't read the store back",
    ...['fetch', '-q', '--prune', 'origin'],
  );

/**
 * What a resume of `s` would take from this machine that the store does not have: `only`, its files
 * (none when the session is as it was last resumed, or as one of its saves `stamps` on the remote
 * holds it, whatever its files' times), and `print`, the session as it was looked at.
 */
async function workHere(
  root: string,
  s: string,
  { branch, stamps }: { branch: string; stamps: readonly string[] },
  io: { git: GitRunner; deps: GuardDeps },
): Promise<{ only: string[]; print: string | null }> {
  if (!existsSync(join(root, s))) return { only: [], print: null };
  const print = printHere(root, s);
  if (print === null) return { only: [SESSION_FILE], print };
  const file = resumedFile(root, s);
  if (existsSync(file) && readFileSync(file, 'utf8') === print) return { only: [], print };
  let only: string[] | undefined;
  for (const stamp of stamps) {
    const x = await onlyHere(root, s, { branch, stamp }, io);
    const files = [...x.missing, ...x.redacted, ...x.strays];
    if (!files.length) return { only: [], print: x.print };
    only ??= files;
  }
  return { only: only ?? [SESSION_FILE], print };
}

/**
 * Takes `sessions/<s>` out of what the store's clone has checked out (the caller holds the lock):
 * its saves stay in the store and in the index, and a resume checks them out again.
 */
export async function uncheckSession(root: string, s: string, git: GitRunner = runGit) {
  const must = mustClone(join(root, STORE_FILE.CLONE), git);
  const cone = (await must('read what is checked out', SPARSE, 'list')).split('\n').filter(Boolean);
  const rest = cone.filter((path) => path !== `${SESSIONS_DIR}/${s}`);
  if (rest.length < cone.length)
    await must(`take ${s} out of the checkout`, SPARSE, 'set', '--cone', '--', ...rest);
}

// ---- resume ---------------------------------------------------------------------------------

/** What a held text of the store is shown as in `tw resume`'s list. */
const heldText = (label: string) => `[held by the guard: ${label}]`;

/**
 * The store pulled (the caller holds the store's lock), so a resume or the list sees every
 * machine's saves: the setting, the clone kept or made again for its URL, then `pullStore` with
 * `cone` checked out; `notes`, what the clone and the pull said.
 */
async function pulledStore(root: string, git: GitRunner, cone: readonly string[] = []) {
  const set = await setClone(root, git);
  const dir = join(root, STORE_FILE.CLONE);
  const { note, ...pulled } = await pullStore(dir, git, cone);
  const notes = [set.note, note].filter((n) => n !== undefined);
  return { url: set.url, dir, ...pulled, notes };
}

/**
 * `tw resume` with no session: the store pulled, then its sessions from `index.json`, newest first
 * (session, title, issue, last save, its host and profile, open or closed, how many saves and each
 * one's `--at` stamp), and `notes` when the clone or the pull said something (`pulledStore`). The store is
 * written by whoever can push to it, so each session's title, issue and host pass the guard's
 * in-check (`listed`). Throws when the guard can't run.
 */
export async function storeSessions(
  root: string,
  opts: { git?: GitRunner; guard?: GuardDeps } = {},
) {
  const git = opts.git ?? runGit;
  const store = await withStoreLock(root, () => pulledStore(root, git));
  const sessions = await listed(listedIndex(store.dir).sessions, opts.guard ?? defaultDeps(root));
  return {
    store: store.url,
    branch: store.branch,
    pulled: store.pulled,
    ...(store.notes.length ? { notes: store.notes } : {}),
    sessions,
  };
}

/**
 * The `sessions` of the store's index as `tw resume` lists them, in their order: each one's title,
 * issue and host through the guard's in-check, the judge included, a held one as
 * `[held by the guard: <label>]`. Throws when the guard can't run.
 */
async function listed(sessions: readonly IndexEntry[], deps: GuardDeps) {
  const texts = sessions.map((x) =>
    json({ title: x.title, issue: x.issue, host: x.saves[0]?.host ?? '' }),
  );
  const checked = texts.length ? await guardTexts('in', texts, deps, { judge: true }) : [];
  const broken = checked.find((r) => r.failed);
  if (broken) throw new Error(`the store's index was not read: ${broken.reason ?? 'held'}`);
  return sessions.map((x, i) => {
    const r = checked[i];
    let seen: {
      title: string;
      issue: string;
      url: string;
      host: string;
    } | null = null;
    try {
      const v: unknown = r?.ok ? JSON.parse(r.text) : null;
      const issue = field(v, 'issue');
      const [title, repo, iid, url, host] = [
        field(v, 'title'),
        field(issue, 'repo'),
        field(issue, 'iid'),
        field(issue, 'url'),
        field(v, 'host'),
      ];
      if ([title, repo, url, host].every((t) => typeof t === 'string') && typeof iid === 'number')
        seen = {
          title: String(title),
          issue: `${String(repo)}#${String(iid)}`,
          url: String(url),
          host: String(host),
        };
    } catch {
      seen = null; // redaction left it no longer JSON: held as a whole
    }
    const held = heldText(r?.held ?? NOT_JSON);
    return {
      s: x.s,
      title: seen?.title ?? held,
      issue: seen?.issue ?? held,
      url: seen?.url ?? null,
      last: x.saves[0]?.at ?? null,
      host: seen?.host ?? held,
      // One of PROFILES (INDEX_ENTRY_SCHEMA), so no text: none in an index of before profiles is work.
      profile: x.saves[0] ? savedIn(x.saves[0]) : null,
      state: x.closed ? 'closed' : 'open',
      saves: x.saves.length,
      /** Each save's time as `--at` takes it, newest first. */
      at: x.saves.map((v) => basename(v.dir)).filter((stamp) => STAMP.test(stamp)),
    };
  });
}

// ---- tw resume <query> -----------------------------------------------------

/** How `tw resume <query>` picks a session, the same way every time; scores are out of 100. */
const MATCH = {
  /** The least a pick scores. */
  MIN: 60,
  /** How far a pick scores above the second best. */
  MARGIN: 20,
  /** How many candidates a query that picks none lists. */
  SHOWN: 5,
} as const;
/** What one word of a query scores against one word of a session (`wordScore`). */
const WORD_SCORE = {
  EXACT: 100,
  PREFIX: 80,
  INFIX: 60,
  SUBSEQUENCE: 40,
} as const;
/** The shortest query word that scores as the start of a word, and as a part of one. */
const PREFIX_MIN = 2;
const PART_MIN = 3;
/** How a query picked its session: an exact id, or a match clear of the rest. */
export const PICKED_BY = { ID: 'id', MATCH: 'match' } as const;

/** A query that reads as a session's id (`be-21`): the one it names, or none. */
const ID_LIKE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*-\d+(-[a-z0-9]+)*$/;

/** A text's words as a query and a session are matched: accents dropped, case folded. */
const words = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Whether `w` has every letter of `q`, in order. */
function inOrder(q: string, w: string): boolean {
  const letters = [...q];
  let i = 0;
  for (const c of w) if (c === letters[i]) i += 1;
  return i === letters.length;
}

/**
 * What query word `q` scores against a session's word `w`: EXACT when equal; PREFIX when `w`
 * starts with it (PREFIX_MIN letters at least); with PART_MIN letters at least, INFIX when `w`
 * holds it, and SUBSEQUENCE when `w` has its letters in order from the same first letter. A number
 * scores only when equal: 4 is not issue 44.
 */
function wordScore(q: string, w: string): number {
  if (q === w) return WORD_SCORE.EXACT;
  if (/^\p{N}+$/u.test(q)) return 0;
  if (q.length >= PREFIX_MIN && w.startsWith(q)) return WORD_SCORE.PREFIX;
  if (q.length < PART_MIN) return 0;
  if (w.includes(q)) return WORD_SCORE.INFIX;
  return q[0] === w[0] && inOrder(q, w) ? WORD_SCORE.SUBSEQUENCE : 0;
}

/**
 * How well the query's words match session `x`, out of 100: each word's best score against the
 * words of the session's id, title, issue (`repo#iid`) and last save's host, averaged over the
 * query's words and rounded, so each word counts (one exact word of two is 50).
 */
function matchScore(x: IndexEntry, query: readonly string[]): number {
  const own = [
    x.s,
    x.title,
    `${x.issue.repo}#${String(x.issue.iid)}`,
    x.saves[0]?.host ?? '',
  ].flatMap(words);
  const total = query.reduce((sum, q) => sum + Math.max(0, ...own.map((w) => wordScore(q, w))), 0);
  return query.length ? Math.round(total / query.length) : 0;
}

/**
 * `tw resume <query>`'s pick, in code and the same for one index and one query every time
 *. An exact id wins (case folded), and a query like one (`ID_LIKE`) picks nothing else. Else each session scores the query
 * (`matchScore`), and the best one is picked when it scores MATCH.MIN or more and MATCH.MARGIN
 * above the second best. `ranked`: every session that scored, by score, then the newest save, then
 * the id; `pick` null when the query picks none.
 */
export function pickSession(index: StoreIndex, query: string) {
  const id = query.trim().toLowerCase();
  const q = words(query);
  const ranked = index.sessions
    .map((x) => ({
      s: x.s,
      score: x.s === id ? WORD_SCORE.EXACT : matchScore(x, q),
      last: x.saves[0]?.at ?? '',
    }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.last.localeCompare(a.last) || a.s.localeCompare(b.s));
  if (index.sessions.some((x) => x.s === id)) return { pick: id, by: PICKED_BY.ID, ranked };
  const [best, next] = ranked;
  const clear =
    !ID_LIKE.test(id) &&
    best !== undefined &&
    best.score >= MATCH.MIN &&
    best.score - (next?.score ?? 0) >= MATCH.MARGIN;
  return clear ? { pick: best.s, by: PICKED_BY.MATCH, ranked } : { pick: null, by: null, ranked };
}

/** What a query that picks no session says: why, with the ranked candidates. */
function noPick(query: string, top: readonly { score: number }[]) {
  const q = JSON.stringify(query);
  const best = top[0]?.score ?? 0;
  if (best < MATCH.MIN)
    return `no session matches ${q}${top.length ? ' (the closest below)' : ''}: tw resume lists them all`;
  const near = top.filter((x) => best - x.score < MATCH.MARGIN).length;
  return `${String(near)} sessions match ${q} within ${String(MATCH.MARGIN)} points (of 100) of the best: show the user the candidates, and tw resume <s> the one they name`;
}

/**
 * `tw resume <query>` before it resumes: the store pulled (holding its lock),
 * then the session picked in code. An id the store's tree holds is picked as it is (as `tw resume
 * <s>` always was, even when the index lacks it); else `pickSession` on `index.json`. A pick is
 * `{s, by, score, next}` (the best score and the second's, of 100); none is `{s: null, query,
 * store, candidates, result}`, the candidates ranked best first (MATCH.SHOWN at most: id, title,
 * issue, last save, host, profile, score), their texts through the guard as `tw resume` lists them
 * (`listed`), and nothing is resumed. `notes`: what the clone and the pull said.
 */
export async function findSession(
  root: string,
  query: string,
  opts: { git?: GitRunner; guard?: GuardDeps } = {},
) {
  const store = await withStoreLock(root, () => pulledStore(root, opts.git ?? runGit));
  const asked = query.trim();
  const id = asked.toLowerCase();
  if (treeSessions(store.dir).includes(id))
    return {
      s: id,
      by: PICKED_BY.ID,
      score: WORD_SCORE.EXACT,
      next: 0,
      notes: store.notes,
    };
  const index = listedIndex(store.dir);
  const { pick, by, ranked } = pickSession(index, asked);
  const [best, next] = ranked;
  if (pick !== null)
    return {
      s: pick,
      by,
      score: best?.score ?? 0,
      next: next?.score ?? 0,
      notes: store.notes,
    };
  const top = ranked.slice(0, MATCH.SHOWN);
  const of = new Map(index.sessions.map((x) => [x.s, x]));
  const rows = await listed(
    top.flatMap((r) => of.get(r.s) ?? []),
    opts.guard ?? defaultDeps(root),
  );
  const candidates = rows.map((x, i) => ({
    s: x.s,
    title: x.title,
    issue: x.issue,
    last: x.last,
    host: x.host,
    profile: x.profile,
    score: top[i]?.score ?? 0,
  }));
  return {
    s: null,
    query: asked,
    store: store.url,
    candidates,
    result: { level: LEVEL.ERROR, text: noPick(asked, top) },
    notes: store.notes,
  };
}

/** The folder a resume works in, beside the session: the save as pulled (`raw`), and as guarded. */
const resumeDir = (root: string, s: string) => join(root, `.${s}.resume`);
const RAW = 'raw';
const GUARDED = 'save';

/**
 * Copies the files of save `src` a restore reads into `dst` (savename.ts `saveFiles`); the
 * human-only ones stay behind. The names code refuses, which it did not copy.
 */
function copyRestorable(src: string, dst: string): SaveName[] {
  rmSync(dst, { recursive: true, force: true });
  const { files, refused } = saveFiles(src);
  for (const rel of files) write(join(dst, rel), readFileSync(join(src, rel)));
  return refused;
}

/**
 * Copies the images `names` of `save` from `images` into `dst`: the names of those it copied, and
 * of those it refused: a symlink, or an image whose name is not its bytes' sha256, as a planted
 * name in words can't be. Throws when the store lacks one.
 */
function copyImages(images: string, dst: string, names: readonly string[], save: string) {
  rmSync(dst, { recursive: true, force: true });
  const copied: string[] = [];
  const refused: SaveName[] = [];
  for (const name of names) {
    const file = imageOf(images, name, save);
    const link = lstatSync(file).isSymbolicLink();
    const bytes = link ? undefined : readFileSync(file);
    if (bytes && imageStem(bytes) === name.split('.')[0]) {
      write(join(dst, name), bytes);
      copied.push(name);
    } else refused.push(refusedName(`${ASSETS_DIR}/${name}`, link ? REFUSED.LINK : REFUSED.IMAGE));
  }
  return { copied, refused };
}

/** How many texts one guard call takes, so a big save's in-check goes in steps that report. */
const GUARD_BATCH = 24;

/** A text of a save on its way in: a file, one line of chat.jsonl, or a file's name. */
interface InText {
  path: string;
  line?: number;
  text: string;
  /**
   * A chat line with no free text (`hasNoFreeText`), or a name code refuses: code checks it, and
   * the judge doesn't read it.
   */
  byCode: boolean;
}

/** Where a text of a save is, as the resume's output names it: its path, `chat.jsonl:<line>` for a line. */
const placeOf = (t: InText) => (t.line === undefined ? t.path : `${t.path}:${String(t.line)}`);

/** The texts of `files`, of the save at `raw`: each file, and each line of its chat on its own. */
function textsIn(raw: string, files: readonly string[]): InText[] {
  return files.flatMap((path): InText[] => {
    const text = readFileSync(join(raw, path), 'utf8');
    if (path !== CHAT_FILE) return [{ path, text, byCode: false }];
    const lines = text.split('\n').map((l, i) => ({ path, line: i + 1, text: l }));
    return lines.filter((l) => l.text.trim()).map((l) => ({ ...l, byCode: hasNoFreeText(l.text) }));
  });
}

/** What a resume's in-check runs with: the guard's gitleaks and judge, and who hears how far it is. */
interface InCheck {
  deps: GuardDeps;
  progress: (line: string) => void;
}

/**
 * Each of `texts` (`what` they are, for `progress`) through the guard's in-check: the ones code
 * checks with the judge off (redaction and code's holds only), the rest with it on, in batches
 * `progress` hears about. Throws when the guard can't run.
 */
async function checkedIn(
  what: 'texts' | 'names',
  texts: readonly InText[],
  { deps, progress }: InCheck,
): Promise<ReadonlyMap<InText, GuardResult>> {
  const results = new Map<InText, GuardResult>();
  const check = async (batch: readonly InText[], judge: boolean) => {
    if (!batch.length) return;
    const of = batch.map((t) => t.text);
    const checked = await guardTexts('in', of, deps, { judge });
    const broken = checked.find((r) => r.failed);
    if (broken) throw new Error(`nothing restored: ${broken.reason ?? 'the guard could not run'}`);
    batch.forEach((t, i) => {
      const r = checked[i];
      if (r) results.set(t, r);
    });
    progress(`guarded ${String(results.size)} of ${String(texts.length)} ${what}`);
  };
  await check(
    texts.filter((t) => t.byCode),
    false,
  );
  const rest = texts.filter((t) => !t.byCode);
  for (let i = 0; i < rest.length; i += GUARD_BATCH)
    await check(rest.slice(i, i + GUARD_BATCH), true);
  return results;
}

/**
 * Why a text on its way in is held, in code's words (the guard's `held`, or code's own), or null.
 * `names`: the held names of files. A text with one in it is held, but for save.json, of which a
 * restore keeps nothing and without which there is none.
 */
function heldAs(t: InText, r: GuardResult, names: readonly string[]): string | null {
  if (!r.ok) return r.held ?? 'held';
  if (t.path.startsWith(`${RUNS_DIR}/`) && isGuardRecord(r.text)) return PLANTED_RECORD;
  const isJsonText = t.line !== undefined || isJson(t.path);
  if (isJsonText && !parses(t.line === undefined ? t.path : 'line.json', r.text)) return NOT_JSON;
  return t.path !== SAVE_FILE && names.some((name) => r.text.includes(name)) ? NAMES_HELD : null;
}

/** Why a name of a save is held: code's refusal, the guard's, or a name it would change; else null. */
function nameHeldAs(t: InText, name: SaveName, r: GuardResult): string | null {
  if (name.refused !== undefined) return name.refused;
  if (!r.ok) return r.held ?? 'held';
  return r.text === t.text ? null : REWRITTEN;
}

/**
 * A held text in the resume's guard record: the guard's result, as a held page message's record has
 * it, plus `at`, its place. `text` is redacted: a chat line's whole, a file's as the judge read it
 * (a long log cut in the middle), since the page reads every record of a session when it opens it.
 */
const heldResult = (t: InText, r: GuardResult, label: string) => ({
  ...r,
  at: placeOf(t),
  ok: false,
  text: t.line === undefined ? (r.layers[0]?.text ?? '') : r.text,
  layers: r.layers.slice(1),
  held: label,
  reason: r.reason ?? label,
});

/** The guard record of what a resume held, its output one `heldResult` per held text. */
const heldRecord = (
  id: string,
  held: readonly ReturnType<typeof heldResult>[],
  ms: number,
): RunRecord => ({
  id,
  chain: GUARD_CHAIN,
  input: {
    direction: 'in',
    flow: STORE_CHAIN.RESUME,
    texts: held.length,
    judge: GUARD_MODE.ON,
  },
  steps: [{ name: 'guard', ok: true, ms }],
  output: held,
  ok: false,
});

/** A name of a save the resume held: how many files stay out with it, and what its record has. */
interface HeldName {
  files: number;
  result: ReturnType<typeof heldResult>;
}

/**
 * The names of a save through the guard (savename.ts), before any of its texts:
 * those of `files` tree-web writes itself pass by code, the judge reads each other one, and a name
 * the guard would change is held too, as a file can't be restored under half its name. `refused`,
 * the names code refused already, are held without the judge. `left`: the files that stay out; a
 * held folder takes its files with it, so it is one `held`. `said`: each held name as a text of the
 * save would write it, for `guardSave`.
 */
async function guardNames(files: readonly string[], refused: readonly SaveName[], check: InCheck) {
  const names = new Map(
    [...refused, ...namesToJudge(files)].map((name): [InText, SaveName] => [
      { path: name.path, text: name.text, byCode: name.refused !== undefined },
      name,
    ]),
  );
  const results = await checkedIn('names', [...names.keys()], check);
  const left = new Set<string>();
  const held: HeldName[] = [];
  const said: string[] = [];
  for (const [t, name] of names) {
    const r = results.get(t);
    const label = r ? nameHeldAs(t, name, r) : null;
    if (!r || label === null) continue;
    if (name.refused === undefined) said.push(stemOf(name.path));
    if (name.files.every((f) => left.has(f))) continue; // in a held folder
    for (const f of name.files) left.add(f);
    const at = heldNames(name.files.length);
    held.push({
      files: name.files.length,
      result: { ...heldResult(t, r, label), at },
    });
  }
  return { left, held, said, judged: names.size - refused.length };
}

/** What the resume's in-check did, for its output: places and counts only, no text and no reason. */
interface GuardedSave {
  texts: number;
  /** The texts the judge read. */
  judged: number;
  /** The chat lines with no free text, which code checked instead of the judge. */
  by_code: number;
  /**
   * The names of the save's files: those code passed, those the judge read, and
   * how many files stayed out of the session for a held one.
   */
  names: { by_code: number; judged: number; held: number };
  /** The places of the held texts. */
  held: string[];
  redactions: Record<string, number>;
  /** The guard record of the held texts, in the restored session; none when nothing was held. */
  record?: string;
}

/** A resume's `guard` before its in-check: `images`, the images it copied as they are. */
const notGuarded = (): GuardedSave & { images: number } => ({
  texts: 0,
  images: 0,
  judged: 0,
  by_code: 0,
  names: { by_code: 0, judged: 0, held: 0 },
  held: [],
  redactions: {},
});

/** The redactions of `results` added up by kind. */
function redactionsOf(results: Iterable<GuardResult>): Record<string, number> {
  const sum: Record<string, number> = {};
  for (const r of results)
    for (const [kind, n] of Object.entries(r.redactions)) sum[kind] = (sum[kind] ?? 0) + n;
  return sum;
}

/**
 * Every text of save `raw` a restore reads, through the guard's in-check (anyone who can
 * push to the store can edit it), written into `out` as the guard left it (the images are not in
 * `raw`: `pullSave` copied them as they are, since the guard reads only text). The judge reads
 * every text but the chat lines with no free text (chatline.ts `hasNoFreeText`);
 * redaction and code's holds run on those too. `progress` hears after each batch. Throws when the
 * guard can't run: nothing is restored.
 *
 * The files' names come first (`guardNames`; `refused`, those `pullSave` met and did not copy). A
 * file whose name is held is not written and its text not read, and a text with a held name in it
 * is held as well, but for save.json, which no restore keeps. Each held name is in the guard record
 * below, and a marker for it ends the chat (`heldNameLine`), which the page opens; what Claude gets
 * has how many files stayed out (`heldNames`).
 *
 * A held md (a pane, a log, a pinned copy) is the line `> Held by the guard (<label>)`; a held JSON
 * file is that line too, which restore skips and lists; a held chat line is a marker in its place
 * (`heldLine`). A guard record in the save is held whatever the judge says: no save holds one, so it
 * was planted, and a marker could name it. What was held and why goes into one guard record of the
 * restored session (`runs/<record>.json`, as a held page message's: `heldResult`), which each
 * marker names, so the page can show the user a held line's text and the judge's reason. The output
 * has the places only, since Claude reads it.
 *
 * One verdict decides: a held text gets no second try. The judge does waver on borderline texts (18
 * Dec 2026, be-44, 3 runs over 277 texts: of the 18 with free text that were held at least once, 7
 * were held every time), but a second try would spare only about 3 of those 277, and it would give
 * a planted text a second chance to pass. The user can open a held line on the page anyway.
 */
async function guardSave(
  raw: string,
  out: string,
  refused: readonly SaveName[],
  check: InCheck,
): Promise<GuardedSave> {
  const start = performance.now();
  rmSync(out, { recursive: true, force: true });
  const { files } = saveFiles(raw);
  const names = await guardNames(files, refused, check);
  const restored = files.filter((f) => !names.left.has(f));
  const texts = textsIn(raw, restored);
  const results = await checkedIn('texts', texts, check);
  const record = runId();
  const held = names.held.map((h) => h.result);
  const marker = (t: InText, label: string) =>
    t.line === undefined ? `${HELD_MARK} (${label})\n` : heldLine(t.text, record, held.length - 1);
  const chat: string[] = [];
  for (const t of texts) {
    const r = results.get(t);
    if (!r) continue;
    const label = heldAs(t, r, names.said);
    if (label !== null) held.push(heldResult(t, r, label));
    const left = label === null ? r.text : marker(t, label);
    if (t.line === undefined) write(join(out, t.path), left);
    else chat.push(left);
  }
  chat.push(...names.held.map((h, n) => heldNameLine(record, n, h.files)));
  if (chat.length || restored.includes(CHAT_FILE))
    write(join(out, CHAT_FILE), chat.map((l) => `${l}\n`).join(''));
  if (held.length) {
    const ms = Math.round(performance.now() - start);
    write(join(out, RUNS_DIR, `${record}.json`), json(heldRecord(record, held, ms)));
  }
  return {
    texts: texts.length,
    judged: [...results.values()].filter((r) => r.verdicts.length > 0).length,
    by_code: texts.filter((t) => t.byCode).length,
    names: {
      by_code: files.filter(isOurName).length,
      judged: names.judged,
      held: names.left.size,
    },
    held: held.slice(names.held.length).map((h) => h.at),
    redactions: redactionsOf(results.values()),
    ...(held.length ? { record } : {}),
  };
}

/** Where a resume found a session repo's checkout: given, an earlier session's, or a new worktree. */
const REPO_FROM = {
  GIVEN: 'given',
  SESSION: 'session',
  WORKTREE: 'worktree',
} as const;

/** What a save says of its branch: whether the remote had it, and its commits not pushed. */
interface SavedBranch {
  pushed: boolean;
  ahead?: number;
}

/** A session repo's checkout on this machine, as a resume planned it (`planRepos`). */
type RepoPlan =
  | {
      name: string;
      path: string;
      from: typeof REPO_FROM.GIVEN | typeof REPO_FROM.SESSION;
      /** The checkout is on another branch (null: a detached HEAD) than the save's: used as it is. */
      off?: { branch: string | null; saved: string };
    }
  | {
      name: string;
      path: string;
      from: typeof REPO_FROM.WORKTREE;
      /** The checkout of the same remote it is added beside, its remote's name there, the branch. */
      checkout: string;
      remote: string;
      branch: string;
      /** A worktree of that branch is there already: nothing to add. */
      exists: boolean;
      /** Where it goes when the remote has no such branch: the session's pinned commit, null for none. */
      sha: string | null;
      was: SavedBranch;
    };
type PlannedWorktree = Extract<RepoPlan, { from: typeof REPO_FROM.WORKTREE }>;

/**
 * A saved branch its remote does not have, so its worktree was added
 * at the session's pinned commit, on no branch: the resume's `not_on_remote`.
 */
interface NotOnRemote {
  name: string;
  branch: string;
  /** The remote had the branch when it was saved, so it is gone since; else it was never pushed. */
  was_pushed: boolean;
  /** The machine that has the branch, and how many of its commits were not pushed, when the save says. */
  host: string;
  ahead?: number;
  path: string;
  sha: string;
  /** The way on, once the branch is pushed. */
  next: string;
}

/** The worktree of `checkout`'s repo that has `branch` checked out, if any. */
function worktreeOf(checkout: string, branch: string): string | undefined {
  const list = gitOut(checkout, ['worktree', 'list', PORCELAIN]) ?? '';
  return list
    .split('\n\n')
    .map((block) => ({
      path: /^worktree (.+)$/m.exec(block)?.[1],
      branch: /^branch (.+)$/m.exec(block)?.[1],
    }))
    .find((w) => w.branch === `refs/heads/${branch}`)?.path;
}

/** Whether `branch` is a branch name git takes (and no option): it goes into git's arguments. */
const branchOk = (branch: unknown): branch is string =>
  typeof branch === 'string' &&
  !branch.startsWith('-') &&
  gitOut(tmpdir(), ['check-ref-format', '--branch', branch]) !== null;

/** A commit's whole sha: one from a save goes into git's arguments. */
const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** What git on the remote answers when it is asked for a commit it does not have. */
const NOT_THEIRS = /\bnot our ref\b/;

/**
 * A saved repo's `code` (where its checkout stood on the other machine): its remote and branch, and
 * what `was` with the branch (`pushed`: it tracked its own name on that remote).
 */
function savedCode(
  raw: unknown,
  name: string,
): { remote: string | null; branch: unknown; was: SavedBranch } {
  const repos = field(raw, 'repos');
  const list: unknown[] = Array.isArray(repos) ? repos : [];
  const saved = list.find((r) => field(r, 'name') === name);
  const code = field(saved, 'code');
  const remote = field(code, 'remote');
  const url = field(remote, 'url');
  const branch = field(code, 'branch');
  const ahead = field(code, 'ahead');
  const pushed = field(code, 'upstream') === `${String(field(remote, 'name'))}/${String(branch)}`;
  return {
    remote: typeof url === 'string' ? url : null,
    branch,
    was: { pushed, ...(typeof ahead === 'number' ? { ahead } : {}) },
  };
}

/**
 * `off` when the checkout at `path`, used as it is (`--repo`, or an earlier session's), is on
 * another branch than the save's (`saved`, from its `code`), or on a detached HEAD: the resume
 * goes on, ▲, saying so. Nothing when the save names no branch git takes, or `path` is no checkout.
 */
function offBranch(
  path: string,
  saved: unknown,
): { off?: { branch: string | null; saved: string } } {
  if (!branchOk(saved) || !existsSync(path) || !statSync(path).isDirectory()) return {};
  if (gitOut(path, ['rev-parse', '-q', '--verify', 'HEAD']) === null) return {};
  const branch = branchAt(path);
  return branch === saved ? {} : { off: { branch, saved } };
}

/**
 * Where each repo of the save goes on this machine (decided): `--repo <name>=<path>`; else an
 * earlier session here with a repo of the same name and the same remote; else, from the save's
 * `code` (remote and branch), a checkout of that remote among the earlier sessions' repos, beside
 * which a worktree of the branch is added (named after it, `/` → `-`; at the session's pinned
 * commit when the remote has no such branch, `fetchWorktree`), or its worktree there already.
 * Nothing found: ✗ naming the `--repo` to pass. A checkout used as it is (the first two) on another
 * branch than the save's is `off` (`offBranch`): the resume goes on, ▲. `save` is the guarded copy:
 * the names, the remote and the branch that go into git and into the messages passed the guard.
 */
function planRepos(
  root: string,
  save: string,
  given: Readonly<Record<string, string>>,
): RepoPlan[] {
  const text = readFileSync(join(save, SESSION_FILE), 'utf8');
  if (text.startsWith(HELD_MARK))
    throw new Error(`the save's ${SESSION_FILE} was held by the guard: it can't be restored`);
  const parsed: unknown = JSON.parse(text);
  const session = mustShape(SESSION_FILE, parsed, SESSION_SCHEMA);
  const names = session.repos.map((r) => r.name);
  const unknown = Object.keys(given).filter((n) => !names.includes(n));
  if (unknown.length)
    throw new Error(
      `--repo ${unknown.join(', ')}: the save has no such repo (it has ${names.join(', ')})`,
    );
  const here = checkoutsHere(root);
  const missing: string[] = [];
  const plans = session.repos.flatMap((r): RepoPlan[] => {
    const code = savedCode(parsed, r.name);
    const path = given[r.name];
    if (path !== undefined) {
      const folder = resolve(path);
      // A folder inside the checkout means the checkout, as new-session pins it (checkout.ts
      // `isCheckout` takes the top level only).
      const top = isCheckout(folder) ? null : gitOut(folder, ['rev-parse', '--show-toplevel']);
      const at = top ?? folder;
      return [
        {
          name: r.name,
          path: at,
          from: REPO_FROM.GIVEN,
          ...offBranch(at, code.branch),
        },
      ];
    }
    const key = code.remote === null ? null : remoteKey(code.remote);
    const same = key === null ? [] : here.filter((x) => remotesFor(x.path, key).length > 0);
    const earlier = same.find((x) => x.name === r.name);
    if (earlier) {
      const at = earlier.path;
      return [
        {
          name: r.name,
          path: at,
          from: REPO_FROM.SESSION,
          ...offBranch(at, code.branch),
        },
      ];
    }
    const [checkout] = same;
    if (!checkout || key === null || !branchOk(code.branch)) {
      const where = code.remote
        ? ` (${code.remote}${typeof code.branch === 'string' ? ` ${code.branch}` : ''})`
        : '';
      missing.push(`${r.name}${where}`);
      return [];
    }
    const branch = code.branch;
    const remote = remotesFor(checkout.path, key)[0] ?? 'origin';
    const existing = worktreeOf(checkout.path, branch);
    const target = existing ?? join(dirname(checkout.path), branch.replaceAll('/', '-'));
    if (!existing && existsSync(target))
      throw new Error(
        `${target} is there and is no worktree of ${branch}: pass --repo ${r.name}=<path>`,
      );
    return [
      {
        name: r.name,
        path: target,
        from: REPO_FROM.WORKTREE,
        checkout: checkout.path,
        remote,
        branch,
        exists: existing !== undefined,
        sha: COMMIT_SHA.exec(r.sha)?.[0] ?? null,
        was: code.was,
      },
    ];
  });
  if (missing.length)
    throw new Error(
      `no checkout on this machine for ${missing.join(', ')}: pass ${missing.map((m) => `--repo ${m.split(' ')[0] ?? m}=<path>`).join(' ')}`,
    );
  for (const p of plans)
    if (!existsSync(p.path) && p.from !== REPO_FROM.WORKTREE)
      throw new Error(`--repo ${p.name}=${p.path}: no such folder`);
  return plans;
}

/** The checkouts used as they are on another branch than the save's, for a resume's result. */
const offBranches = (repos: readonly RepoPlan[]) =>
  repos.flatMap((p) =>
    p.from !== REPO_FROM.WORKTREE && p.off ? [{ name: p.name, path: p.path, ...p.off }] : [],
  );

/** git in the checkout a planned worktree is added beside. */
const besideIt =
  (p: PlannedWorktree, git: GitRunner) =>
  (...args: string[]) =>
    git(args, { cwd: p.checkout });

/** Why a planned worktree's commits did not come (`what`: the branch, or the pinned commit). */
const cantFetch = (p: PlannedWorktree, what: string, err: string) =>
  new Error(
    `can't fetch ${what} from ${p.remote} in ${p.checkout}: ${lastLine(err)}; pass --repo ${p.name}=<path>`,
  );

/**
 * Whether the planned worktree's pinned commit is in its checkout, fetched from the remote by its
 * sha when it isn't (no ref moves and none is made here); false when the remote says it has no such
 * commit. Throws when that can't be told: the remote stops answering, or is too old to be asked so.
 */
async function pinnedHere(p: PlannedWorktree, sha: string, git: GitRunner): Promise<boolean> {
  const run = besideIt(p, git);
  const here = async () => (await run('cat-file', '-e', `${sha}^{commit}`)).code === 0;
  if (await here()) return true;
  const asked = await run('fetch', '-q', '--no-tags', '--no-write-fetch-head', p.remote, sha);
  if (asked.code !== 0 && !NOT_THEIRS.test(asked.err))
    throw cantFetch(p, sha.slice(0, SHORT_SHA), asked.err);
  return here();
}

/** A branch its remote does not have, as a resume says it: since when, its commits, and who has them. */
function branchLost(p: PlannedWorktree, host: string): string {
  const { pushed, ahead } = p.was;
  const state = pushed ? `is not on ${p.remote} any more` : 'was never pushed';
  const commits =
    ahead === undefined
      ? 'its commits are'
      : `${String(ahead)} commit${ahead === 1 ? '' : 's'} not pushed,`;
  return `${p.name}: ${p.branch} ${state} (${commits} on ${host})`;
}

/**
 * A planned worktree's commits fetched from the checkout's remote: what `git worktree add` takes for
 * it. On the branch: the local one when there is one, else a new one tracking `<remote>/<branch>`.
 * When the remote answers that it has no such branch (never pushed
 * from the machine that saved it, `host`, or deleted since) and there is none here either: detached
 * at the session's pinned commit, and `lost` says what to do. No branch of that name starts here,
 * so nothing diverges from the real one, and once that is pushed `git switch` makes it, tracking.
 * Throws when the remote can't be reached, and when it doesn't have the pinned commit either.
 */
async function fetchWorktree(p: PlannedWorktree, host: string, git: GitRunner) {
  const run = besideIt(p, git);
  const tracking = `refs/remotes/${p.remote}/${p.branch}`;
  const fetched = await run('fetch', '-q', p.remote, `+refs/heads/${p.branch}:${tracking}`);
  const local = (await run('rev-parse', '-q', '--verify', `refs/heads/${p.branch}`)).code === 0;
  if (fetched.code === 0)
    return {
      p,
      args: local
        ? [p.path, p.branch]
        : ['--track', '-b', p.branch, p.path, `${p.remote}/${p.branch}`],
    };
  const heads = await run('ls-remote', '--heads', p.remote, `refs/heads/${p.branch}`);
  if (local || heads.code !== 0 || heads.out.trim()) throw cantFetch(p, p.branch, fetched.err);
  if (p.sha === null || !(await pinnedHere(p, p.sha, git))) {
    const pin =
      p.sha === null
        ? 'the save has no pinned commit'
        : `its pinned commit ${p.sha.slice(0, SHORT_SHA)} is not on ${p.remote} either`;
    throw new Error(
      `${branchLost(p, host)}, and ${pin}: push ${p.branch} on ${host} and resume again, or pass --repo ${p.name}=<path>`,
    );
  }
  const fetch = p.remote === 'origin' ? 'git fetch' : `git fetch ${p.remote}`;
  const lost: NotOnRemote = {
    name: p.name,
    branch: p.branch,
    was_pushed: p.was.pushed,
    host,
    ...(p.was.ahead === undefined ? {} : { ahead: p.was.ahead }),
    path: p.path,
    sha: p.sha,
    next: `push ${p.branch} on ${host}, then ${fetch} and git switch ${p.branch} in ${p.path}`,
  };
  const at = `its worktree is at the pinned commit ${p.sha.slice(0, SHORT_SHA)}, on no branch`;
  return {
    p,
    args: ['--detach', p.path, p.sha],
    lost,
    says: `${branchLost(p, host)}: ${at}; ${lost.next}`,
  };
}

/**
 * Adds the planned worktrees that are not there yet, each beside its checkout: every one's commits
 * fetched first (`fetchWorktree`), so one that can't be had stops the resume with none added. Those
 * whose branch the remote does not have, with the line the result says for each.
 */
async function addWorktrees(plans: readonly RepoPlan[], host: string, git: GitRunner) {
  const ready = [];
  for (const p of plans)
    if (p.from === REPO_FROM.WORKTREE && !p.exists) ready.push(await fetchWorktree(p, host, git));
  for (const { p, args } of ready) {
    const added = await besideIt(p, git)('worktree', 'add', '-q', ...args);
    if (added.code !== 0)
      throw new Error(`can't add a worktree of ${p.branch} at ${p.path}: ${lastLine(added.err)}`);
  }
  return ready.flatMap(({ lost, says }) => (lost ? [{ lost, says }] : []));
}

/**
 * The saves of `s` that left the clone's branch (`pruneSaves`): each stamp with the commit that took
 * it out, the last one should there be two. From git's trees alone: a partial clone has every one.
 */
async function prunedSaves(dir: string, s: string, git: GitRunner): Promise<Map<string, string>> {
  const out = await mustClone(dir, git)(
    "read the store's history",
    ...['log', '--format=%H', '--no-renames', '--diff-filter=D', NAME_ONLY],
    ...['--', `:(glob)${SESSIONS_DIR}/${s}/*/${SAVE_FILE}`],
  );
  const found = new Map<string, string>();
  let commit = '';
  for (const line of out.split('\n').filter(Boolean)) {
    if (COMMIT_SHA.test(line)) commit = line;
    else {
      const stamp = basename(dirname(line));
      if (STAMP.test(stamp) && !found.has(stamp)) found.set(stamp, commit);
    }
  }
  return found;
}

/**
 * Puts the save of `s` at `stamp`, which left the branch, back on disk in the clone, from the commit
 * before the one that took it out; its images never left `sessions/<s>/assets/`. The caller removes
 * it once it is copied out (the next pull would too, `cleanClone`). Throws, naming every save there
 * is, when the history has none either.
 */
async function fromHistory(
  dir: string,
  { s, stamp, here }: { s: string; stamp: string; here: readonly string[] },
  git: GitRunner,
): Promise<void> {
  const pruned = await prunedSaves(dir, s, git);
  const commit = pruned.get(stamp);
  const older = [...pruned.keys()].filter((x) => !here.includes(x)).sort();
  if (commit === undefined)
    throw new Error(
      `the store has no save of ${s} at ${stamp}: it has ${here.join(', ')}${older.length ? `, and in its git history ${older.join(', ')}` : ''}`,
    );
  await mustClone(dir, git)(
    `read the save of ${stamp} from the store's history`,
    ...['restore', `--source=${commit}^`, '--worktree', '--', `${SESSIONS_DIR}/${s}/${stamp}`],
  );
}

/**
 * The resume's pull, holding the store's lock: the store pulled with `sessions/<s>` checked out
 * (only it: a partial clone fetches its files' bytes then), the save picked (`at`, taken from the
 * store's history when it left the branch, `fromHistory`; else the newest; one with its own
 * `assets/` is refused, `refuseOldSave`), the files a restore reads
 * copied out to `<tmp>/raw` (`copyRestorable`) and the images its save.json lists to `<tmp>/assets`
 * (`copyImages`), so the clone is free again while the guard reads them. `refused`: the names code
 * refused on the way, which were not copied (an image's is taken out of the raw save.json too).
 * Throws when the session's folder in the store is a symlink, which could lead out of it.
 */
async function pullSave(
  root: string,
  s: string,
  { at, tmp, git, deps }: { at: string | null; tmp: string; git: GitRunner; deps: GuardDeps },
) {
  return withStoreLock(root, async () => {
    const store = await pulledStore(root, git, [`${SESSIONS_DIR}/${s}`]);
    const base = join(store.dir, SESSIONS_DIR, s);
    if (existsSync(base) && realpathSync(base) !== join(realpathSync(store.dir), SESSIONS_DIR, s))
      throw new Error(`${SESSIONS_DIR}/${s} in the store is ${REFUSED.LINK}: nothing restored`);
    const here = stampsIn(base).reverse();
    const stamp = at ?? here.at(-1);
    if (!here.length || stamp === undefined)
      throw new Error(`the store has no save of ${s} (tw resume lists them)`);
    const save = `${SESSIONS_DIR}/${s}/${stamp}`;
    const io = { git, deps };
    const work = await workHere(root, s, { branch: store.branch, stamps: [...here].reverse() }, io);
    const left = !here.includes(stamp);
    const raw = join(tmp, RAW);
    let refused: SaveName[];
    try {
      if (left) await fromHistory(store.dir, { s, stamp, here }, git);
      refuseOldSave(join(base, stamp), save);
      refused = copyRestorable(join(base, stamp), raw);
    } finally {
      if (left) rmSync(join(base, stamp), { recursive: true, force: true });
    }
    const saved = readSave(raw);
    const names = saved?.assets ?? [];
    const images = copyImages(join(base, ASSETS_DIR), join(tmp, ASSETS_DIR), names, save);
    if (images.refused.length)
      write(join(raw, SAVE_FILE), json({ ...saved, assets: images.copied }));
    const { branch, pulled } = store;
    const notes = left
      ? [...store.notes, `${save} read from the store's git history`]
      : store.notes;
    return {
      store: { branch, pulled, save },
      work,
      images: images.copied.length,
      notes,
      refused: [...refused, ...images.refused],
    };
  });
}

/** `tw resume <s>`'s options: which save, the checkouts given, overwrite; git and the guard in tests. */
export interface StoreResumeOptions {
  /** The profile it runs in: a save of the other one is refused. */
  profile: Profile;
  /** `--at <yyyymmdd-hhmmss>`: that save, not the newest. */
  at?: string;
  /** `--repo <name>=<path>`. */
  repos?: Readonly<Record<string, string>>;
  /** `--force`: overwrite a local session that changed after the save. */
  force?: boolean;
  git?: GitRunner;
  guard?: GuardDeps;
  /** Hears how far the guard's in-check is (tw.ts prints it on stderr). */
  progress?: (line: string) => void;
}

/** The resume chain's input: what was asked. */
interface ResumeInput {
  s: string;
  profile: Profile;
  at: string | null;
  repos: Readonly<Record<string, string>>;
  force: boolean;
}

/**
 * The resume's pick, on the save as pulled (`save`, its folder in the store, copied out to `raw`).
 * Before the guard: only its time and profile go into code, as a time and one of PROFILES (the
 * schema's), so no text of it reaches a message. ✗ for a save of the other profile (one with none
 * is work's), and for a local session with files no save has (`work`, `workHere`) unless `force`.
 */
function pickSave(
  root: string,
  v: ResumeInput,
  { raw, save, work }: { raw: string; save: string; work: readonly string[] },
): void {
  const read = readSave(raw);
  const at = Date.parse(read?.at ?? '');
  if (!read || Number.isNaN(at))
    throw new Error(`${save} is not a save (no readable ${SAVE_FILE})`);
  const saved = savedIn(read);
  if (saved !== v.profile)
    throw new Error(
      `${save} was saved in profile ${saved}, and this is ${v.profile}: TREE_WEB_PROFILE=${saved} tw resume ${v.s} --at ${basename(save)} resumes it there`,
    );
  if (!v.force && work.length) {
    const more = work.length > FILES_SHOWN ? `, and ${String(work.length - FILES_SHOWN)} more` : '';
    throw new Error(
      `${join(root, v.s)} holds what no save has as it is here (${work.slice(0, FILES_SHOWN).join(', ')}${more}): tw save ${v.s} saves it, tw resume ${v.s} --force sets it aside for ${String(KEPT_ASIDE_DAYS)} days`,
    );
  }
}

/** A branch its remote does not have, and the line the result says for it. */
interface LostBranch {
  lost: NotOnRemote;
  says: string;
}

/**
 * A resume's result: `what` was resumed, how many worktrees were added, then a line for each branch
 * not on its remote, each checkout on another branch than the save's (`off`) and what the guard
 * held: ▲ with any of those, else ✓.
 */
function resumeResult(
  what: string,
  repos: readonly RepoPlan[],
  {
    lost,
    off,
    held,
  }: {
    lost: LostBranch[];
    off: ReturnType<typeof offBranches>;
    held: string[];
  },
) {
  const says = [
    ...lost.map((x) => x.says),
    ...off.map((o) => `${o.name} is on ${o.branch ?? 'a detached HEAD'}, the save on ${o.saved}`),
    ...held,
  ];
  const added = repos.filter((p) => p.from === REPO_FROM.WORKTREE && !p.exists).length;
  const worktrees = added ? [`${String(added)} worktree${added === 1 ? '' : 's'} added`] : [];
  return {
    level: says.length ? LEVEL.WARNING : LEVEL.SUCCESS,
    text: [what, ...worktrees, ...says].join(' · '),
  };
}

/**
 * `tw resume <s>` as one chain (tw.ts runs it and saves its record in the restored session): store
 * (the setting), pull (holding the store's lock: the clone pulled with `sessions/<s>` added to what
 * it has checked out, the save picked, the newest or `--at`, refused when it has its own
 * `assets/`, and the files a restore reads and the images it links copied out to `resumeDir`,
 * `pullSave`; its note, what the clone and the pull said), pick (`pickSave`: its save.json; a save
 * of the other profile is refused, and a local session changed after the save unless `force`),
 * guard (`guardSave`: the files' names, then every text of those not held, through the in-check,
 * the judge on all but the names tree-web writes itself and the chat lines with no free text),
 * repos (`planRepos`), worktrees (`addWorktrees`), then the restore chain's own steps from the
 * guarded copy (`restoreSteps`) and the result: ▲ when the guard held anything, a checkout used as
 * it is is on another branch than the save's (each in `off_branch` {name, path, branch, saved}) or
 * a branch is not on its remote, so its worktree stands at the pinned commit (each in
 * `not_on_remote`, NotOnRemote), the last two as a line of the result each; ✓ otherwise; any step
 * that throws makes it ✗. Nothing of the local session or its repos changes before worktrees.
 * Every decision is code's.
 */
export function storeResume(root: string, s: string, opts: StoreResumeOptions) {
  checkSession(s);
  const git = opts.git ?? runGit;
  const tmp = resumeDir(root, s);
  const deps = opts.guard ?? defaultDeps(root);
  const input: ResumeInput = {
    s,
    profile: opts.profile,
    at: opts.at ?? null,
    repos: opts.repos ?? {},
    force: opts.force ?? false,
  };
  const ctx = {
    store: { url: '', branch: DEFAULT_BRANCH, pulled: 0, save: '' },
    refused: [] as readonly SaveName[],
    work: { only: [] as string[], print: null as string | null },
    guard: notGuarded(),
    repos: [] as RepoPlan[],
    lost: [] as LostBranch[],
  };
  const steps = pipe<ResumeInput>()
    .then('store', (v) => {
      const config = readStore(root);
      if (!config) throw new Error(NO_STORE);
      ctx.store.url = config.url;
      return v;
    })
    .then('pull', async (v, say) => {
      const pulled = await pullSave(root, s, { at: v.at, tmp, git, deps });
      ctx.work = pulled.work;
      Object.assign(ctx.store, pulled.store);
      ctx.refused = pulled.refused;
      ctx.guard.images = pulled.images;
      if (pulled.notes.length) say(pulled.notes.join('; '));
      return v;
    })
    .then('pick', (v) => {
      pickSave(root, v, {
        raw: join(tmp, RAW),
        save: ctx.store.save,
        work: ctx.work.only,
      });
      return v;
    })
    .then('guard', async (v) => {
      const progress = opts.progress ?? (() => undefined);
      const [raw, guarded] = [join(tmp, RAW), join(tmp, GUARDED)];
      const checked = await guardSave(raw, guarded, ctx.refused, {
        deps,
        progress,
      });
      ctx.guard = { ...checked, images: ctx.guard.images };
      return v;
    })
    .then('repos', (v) => {
      ctx.repos = planRepos(root, join(tmp, GUARDED), v.repos);
      return v;
    })
    .then('worktrees', async (v): Promise<RestoreInput> => {
      // The guarded copy's: a save.json the guard held names no machine (and `read` then stops).
      const host = readSave(join(tmp, GUARDED))?.host;
      ctx.lost = await addWorktrees(ctx.repos, host || 'the machine that saved it', git);
      const repos = Object.fromEntries(ctx.repos.map((p) => [p.name, p.path]));
      const [src, images] = [join(tmp, GUARDED), join(tmp, ASSETS_DIR)];
      return { s, src, images, repos, force: v.force, here: ctx.work.print };
    });
  // The restore's `repos` (name → path) goes: `checkouts` says it, with where each was found.
  const resumed = restoreSteps(root, s, steps).then('result', ({ repos: _repos, ...report }) => {
    const places = [...new Set([...ctx.guard.held, ...report.skipped])];
    const names = ctx.guard.names.held;
    const held = [...places, ...(names ? [heldNames(names)] : [])];
    const heldText = `${String(places.length + names)} held by the guard${names ? ` (${heldNames(names)})` : ''}`;
    const off = offBranches(ctx.repos);
    const what = `${s} resumed from the save of ${minute(report.at)} on ${report.host}`;
    const says = { lost: ctx.lost, off, held: held.length ? [heldText] : [] };
    return {
      ...report,
      // Without the guard's own record of what it held, which `guard.record` names.
      runs: report.runs - (ctx.guard.record === undefined ? 0 : 1),
      store: ctx.store,
      guard: { ...ctx.guard, held },
      checkouts: ctx.repos.map(({ name, path, from }) => ({
        name,
        path,
        from,
      })),
      ...(ctx.lost.length ? { not_on_remote: ctx.lost.map((x) => x.lost) } : {}),
      ...(off.length ? { off_branch: off } : {}),
      result: resumeResult(what, ctx.repos, says),
    };
  });
  return { input, steps: resumed, tmp };
}
