#!/usr/bin/env bun
/**
 * The tree-web CLI and its server, named after tmux: a session is one issue, a window one topic, a
 * pane one view, addressed as `<s>:<n>.<pane>` (e.g. `fe-16:1.ui-tree`). Every verb that runs a
 * chain prints the run record as JSON on stdout (without `input`, which the agent supplied, and
 * with `needs_summary`: whether the agent must summarize it, see `needsSummary`; a run that needs
 * none prints without its log's `tail`) and exits 1 when the run is ✗. The record is also saved,
 * whole, as <root>/<s>/runs/<id>.json and announced in <root>/<s>/chat.jsonl, where the page picks
 * it up. A chain saves its record as `state: running` before its steps run, so the page shows its
 * window as busy, and as `done` at the end; the server serves a running record whose process is
 * gone as `lost`.
 *
 * The agent's Monitor runs `tw watch`, which prints each page message (a `from: 'user'` line of
 * chat.jsonl) and acks it `delivered`. A chain run with `--re <msg>` acks that page message itself:
 * `working` when it starts, and `done` with its run (the record's `answered`) when it ends needing
 * no summary and is what the message asked for (a run or ladder for a page Run, a decide for an
 * answer in words). Otherwise the agent answers it, with `summarize --re` or `send --re`.
 *
 * verbs.ts has every verb and flag: `tw --help` and `tw <verb> --help` print them.
 *
 * `tw` is the launcher beside this folder (`bun --no-env-file tw.ts`). Every command runs in a
 * profile, work or personal (`profileOf`): TREE_WEB_PROFILE, else the folder name of
 * CLAUDE_CONFIG_DIR (.claude-work, .claude-personal), else work. Each has its own <root> =
 * ~/.cache/tree-web/<profile> (TREE_WEB_ROOT replaces it whole), its own port, 4317
 * for work and 4327 for personal (TREE_WEB_PORT; 0 = any free port, for tests), and so its own
 * server, passkey, paired phones and page. The CLI writes the files itself and never needs the
 * server. The server binds 127.0.0.1, checks Host and the page's token on every request (access.ts
 * says how a browser gets it) and Origin on every POST,
 * watches <root> and the sessions' repos, and pushes SSE; it never runs a step (a page `run` only
 * lands in chat.jsonl, and the agent runs `tw run` in its terminal). Phone mode adds two listeners
 * on the LAN, and only while a pairing code is live (`tw pair`, or Pair a phone on the page) or a
 * phone is paired: https on 4318, personal's 4328 (TREE_WEB_LAN_PORT), for paired phones at
 * https://<host>.local (TREE_WEB_HOST), and http on 4319, personal's 4329 (TREE_WEB_SETUP_PORT),
 * which serves only the certificate authority to install (see `startServer`). `run` needs
 * `bun --no-env-file`: plain `bun` loads the .env of the CURRENT directory into this process and
 * the step would inherit it. TREE_WEB_GLAB and TREE_WEB_GH
 * replace `glab` and `gh` (tests use stubs); host.ts says which a repo gets.
 *
 * Every text going into the agent (page messages, issue text, a run's tail and failure names,
 * changed paths) and every text it puts out (send, summarize, split-window panes, tree renders)
 * passes the guard first (guard.ts: normalize, decode, redact; judge.py: DeepTeam on DeepEval,
 * judged by Claude through `claude -p`). Only redacted text is written; a held page message
 * reaches the chat as `kind: 'held'` with no text, a held part of a chain's output is a marker,
 * and a held outgoing text is not written (the verb exits 1). If the guard can't run, it holds:
 * it fails closed. Each guard is a `guard` run record. TREE_WEB_JUDGE and TREE_WEB_GITLEAKS
 * replace judge.py and gitleaks (tests use stubs). `tw watch` hands the agent page lines as the
 * server wrote them, already guarded; a chain's ack note is code's text, from checked values.
 * Only the page turns a session's judge off (`guard` in session.json, with the user's
 * passkey), and it stays off until turned on, on the page or with `tw guard <s> --on`: no verb
 * turns it off, since the agent runs this CLI. Off skips the judge alone; redaction and code's
 * holds still run, and each guard run record says `judge: 'off'`.
 *
 * A session repo's folder can go (a worktree removed after its merge): checkout.ts says which and
 * what to paste. The verbs that read code at the pinned sha (split-window's trees, decide, tree, mr,
 * a ❓'s preview) go on in another session's checkout of the project; run, ladder, deploy and changes
 * stop before they start. A folder put back works at once, in the server too.
 *
 * Bun's fs.watch on macOS drops events (of a burst it reports one path, often a temp file's), so
 * an event is only a trigger: the server then re-reads <root> (a stat walk) or the repo
 * (`git status`, then the files whose stat changed), and also does both every 2 s.
 */
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
  writeSync,
  type FSWatcher,
  type Stats,
} from 'node:fs';
import {
  X509Certificate,
  createHash,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  type KeyObject,
} from 'node:crypto';
import { constants, hostname, networkInterfaces } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import Joi from './vendor/joi';
import { setAside } from './aside';
import {
  askFirst,
  confirmSteps,
  confirmText,
  mayRun,
  toConfirm,
  trustSteps,
  waitsForUser,
} from './steps';
import {
  ENTER_CSP,
  ENTER_HTML,
  ENTER_PATH,
  LINK_MINUTES,
  NOT_LET_IN,
  csp,
  isProof,
  newLink,
  newSecret,
  pageToken,
  privateRoot,
  proofOf,
  redeemLink,
  sameSecret,
  subCookie,
} from './access';
import { CONFIG_KEYS, configFile, jiraOf, readConfig, setConfig, type Config } from './config';
import {
  MAX_IMAGE,
  REQUEST_STATE,
  hostOf,
  pickHost,
  remoteWeb,
  type Host,
  type Issue,
  type MergeRequest,
} from './host';
import {
  HOST,
  ambiguousRefs,
  kindByName,
  kindOf as hostKind,
  numberIn,
  projectOf,
  repoUrl,
  wordsOf,
} from './links';
import {
  ACTIONS_SCHEMA,
  carryOut,
  obeyed,
  planActions,
  sayActions,
  sayCommand,
  sayWords,
  type Action,
  type Did,
} from './actions';
import { afterMerge, lookAtRequests, requestLines, withRequest } from './requests';
import {
  LEVEL,
  extractFailures,
  runChain,
  pipe,
  runId,
  stripAnsi,
  summarizeLog,
  worst,
  type Failure,
  type Level,
  type Result,
  type RunRecord,
  type Steps,
} from './chain';
import {
  FolderGoneError,
  GIT_ENV,
  codeAt,
  codeFolder,
  commitOf,
  git,
  gitShow,
  goneText,
  isCheckout,
  isProfileRoot,
  needFolders,
  rootsBase,
  LAUNCHER,
  gitOut,
  twCommand,
  type CodeAt,
  type Show,
  shellWord,
} from './checkout';
import { EDITING_MS, fileState, parseUnifiedDiff, type FileTrack, type ParsedDiff } from './diff';
import { SHA, commitsNamed, waitDeployed, type DeployApp } from './deployed';
import { RENDER_USAGE, renderTree } from './render';
import { UsageError, helpText, parseArgs, runnable } from './verbs';
import { imageStem } from './digest';
import {
  JUDGE_CHARS,
  defaultDeps,
  guardTexts,
  guardSelftest,
  installJudge,
  redactAll,
  redactFast,
  missingTools,
  startError,
  type Direction,
  type GuardResult,
} from './guard';
import { judgeSaid, resumeSays, saveSays, whatNext } from './hints';
import {
  ASSERTION_SCHEMA,
  ES256,
  PASSKEY_KEYS,
  REGISTRATION_SCHEMA,
  RP_ID,
  SHA256_BYTES,
  newChallenge,
  verifyAssertion,
  verifyRegistration,
  type Assertion,
  type Expected,
  type Passkey,
} from './passkey';
import { qrSvg, qrTerminal } from './qr';
import { QUESTIONS, hookOutput, withQuestion, type ActiveSession, type Asked } from './question';
import {
  ANSWERS,
  addFeedback,
  isSetState,
  lessonHint,
  logCommand,
  mayPropose,
  proposed,
  runLessons,
  setLesson,
  toFile,
  whyPrivate,
} from './lessons';
import { withLock, withLongLock } from './lock';
import { branchAt, noBaseOf, repointed, troubleOf, whyEmpty, type RepoNote } from './reponotes';
import { heldNames, PROGRESS_FILE } from './savename';
import { isLimitedTo, makeAuthority, makeHostCert } from './tls';
import { altText, firstChange, imagesIn, localLinks, swapImages, wrongUpload } from './mrtext';
import { field, isObject, isOneOf } from './narrow';
import { TEXT, mustShape, shaped } from './shape';
import {
  PATCH_FIELDS,
  PRIORITIES,
  PRIORITY,
  allNodes,
  decide,
  drawable,
  nodeTexts,
  renderAscii,
  renderHtml,
  treeSchema,
  validate,
  type Priority,
  type RepoAt,
  type Tree,
  type Validated,
  withOption,
  type Patch,
} from './tree';
import {
  ACK,
  ANSWER,
  ASK_STATE,
  ASSET_NAME,
  CHAT_FILE,
  CHAT_KIND,
  FROM,
  GUARD_MODE,
  HTTP,
  KIB,
  MAX_BODY,
  MAX_SHAS,
  MS_PER_MINUTE,
  MS_PER_SECOND,
  MSG_ID,
  MSG_STATE,
  PAGE_META,
  PANE_FILE,
  PROFILE,
  PROFILES,
  PROGRESS,
  RUN_ID,
  SECONDS_PER_DAY,
  SESSION_ID,
  SHORT_SHA,
  SOURCE,
  WINDOW_DIR,
  assetUrl,
  jiraPattern,
  jiraUrl,
  type GuardMode,
  type MsgState,
  type Profile,
  isQuestionsPane,
} from './wire';
import { blocked, metOutage, nextStep, outageOf } from './outage';
import { mayAskAgain, waitingIn } from './waiting';
import {
  beat,
  forgetBeat,
  HEARTBEAT_MS,
  isWatched,
  unwatched,
  watchCommand,
  WATCHING_DIR,
} from './watching';
import {
  findItem,
  PROGRESS_DROP,
  PROGRESS_WORDS,
  progressHint,
  progressLine,
  progressList,
  readProgress,
  withItem,
} from './progress';
import {
  ahead,
  aheadDo,
  aheadLines,
  allTemplates,
  readTemplate,
  templateList,
  templateText,
  TEMPLATES_DIR,
  withRoute,
  type Template,
} from './templates';
import { heldNameFiles, isHeldMarker } from './chatline';
import {
  PICKED_BY,
  STORE_BY,
  onlyHere,
  printHere,
  STORE_FILE,
  WHY,
  findSession,
  fetchStore,
  heldInSave,
  readStore,
  refusePublic,
  repoStates,
  resumeHeld,
  runGit,
  setStore,
  storeResume,
  storeSave,
  storeSessions,
  storeState,
  storeUrl,
  uncheckSession,
  withFolderLock,
  withStoreLock,
  type GitRunner,
  type StoreResumeOptions,
} from './store';
import {
  GUARD_MODES,
  SESSION_SCHEMA,
  type Repo,
  type Session,
  type SessionGuard,
  type StepDef,
} from './session';

// ---- the trust boundary: every id and path from the page or the CLI matches one of these ----

/** A window (`1-plan`) or a pane in it (`1-plan/2-ui-tree.tree.json`), relative to the session. */
const PANE_PATH = /^\d+-[\w-]+(\/\d+-[\w-]+\.(tree\.json|md|log))?$/;
/** A run record's path under <root>, as `scanRoot` lists it. */
const RUN_PATH = /^[a-z0-9-]+\/runs\/\d{8}-\d{6}-[0-9a-f]{4}\.json$/;
const QUESTION_ID = /^q[1-9]\d*$/;
/** A pane of the session's own windows, for `--tree` and `--pin`: `<window n>.<pane>`. */
const LOCAL_PANE_REF = /^(\d+)\.([\w-]+)$/;
/** Repo names, option and node ids (tree.ts's slug). */
const SLUG = /^[a-z0-9][a-z0-9-]*$/;
/** Window, pane and step names. */
const NAME = /^[\w-]+$/;
const WINDOW_REF = /^([a-z0-9-]+):(\d+)$/;
const PANE_REF = /^([a-z0-9-]+):(\d+)\.([\w-]+?)(?:\.(?:tree\.json|md|log))?$/;
const ISSUE_REF = /^([a-z0-9][a-z0-9-]*)#([1-9]\d*)$/;
/** A changed file asked for by the page: relative to the repo, no `..` segment. */
const REL_PATH = /^(?!\/)(?!(?:.*\/)?\.\.(?:\/|$))[^\0\r\n]+$/;

// ---- units and limits -----------------------------------------------------------------------

const MIB = KIB * KIB;
/** A file only its owner may read or write (0600): a key, a token, a secret's hash. */
const OWNER_ONLY = 0o600;
/** The highest TCP port. */
const MAX_PORT = 65_535;
/** In an ISO time (`2026-12-04T10:20:30.000Z`): where the clock starts, minutes and seconds end. */
const ISO_AT = { TIME: 11, MINUTE_END: 16, SECOND_END: 19 } as const;

/**
 * Each profile's ports (the profiles, PROFILE, are in wire.ts; `profileOf` picks one), unless
 * TREE_WEB_PORT, TREE_WEB_LAN_PORT and TREE_WEB_SETUP_PORT: the page's (http on 127.0.0.1), and
 * phone mode's LAN (https) and setup (http) listeners.
 */
const PROFILE_PORTS: Record<Profile, { page: number; lan: number; setup: number }> = {
  [PROFILE.WORK]: { page: 4317, lan: 4318, setup: 4319 },
  [PROFILE.PERSONAL]: { page: 4327, lan: 4328, setup: 4329 },
};
/** The profile a CLAUDE_CONFIG_DIR picks, by its folder name (one per Claude Code login). */
const CONFIG_DIR_PROFILE = new Map<string, Profile>([
  ['.claude-work', PROFILE.WORK],
  ['.claude-personal', PROFILE.PERSONAL],
]);
/** Bun's own cap on a request body: a backstop behind MAX_BODY. */
const MAX_REQUEST_BYTES = MIB;
const TAIL_LINES = 40;
const DEBOUNCE_MS = 300;
const FS_COALESCE_MS = 50;
const POLL_MS = 2000;
const DROP_REVERTED_MS = 2000;
/** The most diffs (one git process each) a repo's sweep runs at once. */
const DIFF_BATCH = 25;
/** How long after the first editing file's EDITING_MS runs out the changes view sweeps again. */
const SETTLE_MARGIN_MS = 20;
/**
 * How long `tw up` waits for the server it started, at most: its /health answering, or the process
 * ending, stops the wait first (a fixed 3 s gave up on a server still starting).
 */
const UP_WAIT_MS = 30_000;
/** The last lines of server.log `tw up` prints when the server it started never answered. */
const UP_LOG_LINES = 20;
/** How often `tw up` asks the new server's /health. */
const UP_POLL_MS = 100;
/** How long a /health request (ours, or on [::1]) may take. */
const HEALTH_TIMEOUT_MS = 1000;
/** How long `tw down` waits for the server to exit after SIGTERM, looking this often. */
const DOWN_WAIT_MS = 2000;
const DOWN_POLL_MS = 50;
/** How long `--detach` waits for its worker's running record, looking this often. */
const DETACH_WAIT_MS = 10_000;
const DETACH_POLL_MS = 50;
const WAIT_POLL_MS = 500;
/** How often `tw watch` reads each chat it follows. */
const WATCH_POLL_MS = 300;
/** An ack's note: one line of at most this many characters. */
const NOTE_CHARS = 200;
/** Window 9 is the changes view, served from the watcher and never written to disk. */
const CHANGES_WINDOW = {
  id: '9-changes',
  n: 9,
  name: 'changes',
  virtual: true,
  panes: [],
};
/** The progress window, on every session: drawn by the page from `<s>/progress.json` and the runs. */
const PROGRESS_WINDOW = { id: 'progress', n: -1, name: 'progress', virtual: true, panes: [] };
/** Where the runs' logs go. */
const RUNS_WINDOW = 'runs';
const DIFF_OPTIONS = ['--no-color', '--no-ext-diff', '--no-textconv'];
/** Lines of context around a hunk: git's 3, or for `context=full` the whole file (`-U<large>`). */
const CONTEXT = 3;
const FULL_CONTEXT = 1_000_000;
/** A log's generation, as the page sends it back (`gen` of an earlier read). */
const LOG_GEN = /^[\w.:-]{1,64}$/;
/** Commit-like hex the page saw in text and asks about (`/commits?q=`). */
const SHA_HEX = /^[0-9a-f]{7,40}$/;
/** Raw HTML in markdown is escaped, not passed through (checked: `<script>` → `&lt;script&gt;`). */
const MARKDOWN = { noHtmlBlocks: true, noHtmlSpans: true };
const HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store',
};
/** The Content-Type of an HTML page tw.ts serves. */
const HTML_TYPE = 'text/html; charset=utf-8';
const HTML_HEADERS = {
  ...HEADERS,
  'Content-Type': HTML_TYPE,
  'Content-Security-Policy': csp(),
};
/** What the page loads without a header, so with a cookie of its own (access.ts `subCookie`). */
const SUBRESOURCE = /^\/(?:page\.js|api\/s\/[^/]+\/asset\/[^/]+)$/;
/** GIT_ENV with optional locks allowed: only for the index refresh a repo's watch makes at its start. */
const GIT_REFRESH_ENV = { ...GIT_ENV, GIT_OPTIONAL_LOCKS: '1' };
/** bun's flag that skips the current directory's .env: tw starts itself with it; run, ladder and deploy require it. */
const NO_ENV_FILE = '--no-env-file';

// ---- types ----------------------------------------------------------------------------------

export const PANE_KIND = { TREE: 'tree', MD: 'md', LOG: 'log' } as const;
export type PaneKind = (typeof PANE_KIND)[keyof typeof PANE_KIND];
const EXTENSION: Readonly<Record<PaneKind, string>> = {
  tree: 'tree.json',
  md: 'md',
  log: 'log',
};
const kindOf = (file: string): PaneKind | undefined =>
  file.endsWith('.tree.json')
    ? 'tree'
    : file.endsWith('.md')
      ? 'md'
      : file.endsWith('.log')
        ? 'log'
        : undefined;

/** The chains, as a run record's `chain` names them. */
const CHAIN = {
  COLLECT: 'collect',
  TREE: 'tree',
  DECIDE: 'decide',
  RUN: 'run',
  LADDER: 'ladder',
  DEPLOY: 'deploy',
  GUARD: 'guard',
  SAVE: 'save',
  RESUME: 'resume',
} as const;

/** A run record's `state` (see Run.state). */
const RUN_STATE = { RUNNING: 'running', DONE: 'done', LOST: 'lost' } as const;

/** A run record as saved in `<s>/runs/<id>.json`, with the agent's summary once written. */
export interface Run<O = unknown> extends RunRecord<O> {
  summary?: { text: string; ts: string };
  /**
   * `running` from `begin` until `finish` writes `done`. The server serves a running record whose
   * process is gone as `lost`. A record without it (written before this field, or a guard run) is
   * done.
   */
  state?: (typeof RUN_STATE)[keyof typeof RUN_STATE];
  started?: string;
  ended?: string;
  /** The process running the chain: the CLI, the server (decide), or a detached run's worker. */
  pid?: number;
  /** The pane (or window) the chain writes to: the page shows that window as busy meanwhile. */
  pane?: string;
  /** A run that must run alone (a ladder rung marked `!`): no other run of the session beside it. */
  alone?: boolean;
  /** A ladder's rung: the ladder's run id. The ladder's summary covers its rungs. */
  parent?: string;
  /** The page message the chain works on (`--re`), acked `working` when it starts. */
  re?: string;
  /** `re` again when the chain answered that message itself, with a `done` ack naming the run. */
  answered?: string;
}

/**
 * A run record's shape, checked on every read (`loadRun`); `input` and `output` are the chain's.
 * A record without `steps` or `ok` (only its head written) reads as `begin` writes one: no steps
 * ran, not ok.
 */
const RUN_SCHEMA = Joi.object<Run>({
  id: TEXT.required(),
  chain: TEXT.required(),
  input: Joi.any(),
  steps: Joi.array()
    .items(
      Joi.object({
        name: TEXT.required(),
        ok: Joi.boolean().required(),
        ms: Joi.number().required(),
        note: TEXT,
      }),
    )
    .default([]),
  output: Joi.any(),
  ok: Joi.boolean().default(false),
  summary: Joi.object({ text: TEXT.required(), ts: TEXT.required() }),
  state: Joi.valid(...Object.values(RUN_STATE)),
  started: TEXT,
  ended: TEXT,
  pid: Joi.number(),
  pane: TEXT,
  alone: Joi.boolean(),
  parent: TEXT,
  re: TEXT,
  answered: TEXT,
});

/** One line of `<s>/chat.jsonl` (each line also starts with `ts`). */
export interface ChatEntry {
  from: (typeof FROM)[keyof typeof FROM];
  kind: string;
  [field: string]: unknown;
}

interface PaneInfo {
  /** The file name, e.g. `2-ui-tree.tree.json`. */
  id: string;
  n: number;
  name: string;
  kind: PaneKind;
  /** Relative to the session: `<window>/<id>`, the API's `/w/:w/:p`. */
  path: string;
  mtime: number;
  size: number;
}

interface WindowDir {
  id: string;
  n: number;
  name: string;
}

/**
 * The CLI's exit codes: FAILED for a ✗ run, a held text or an error; USAGE for a UsageError;
 * NOT_NOW for a BusyError, and for `tw wait` on a run still running.
 */
const EXIT = { OK: 0, FAILED: 1, USAGE: 2, NOT_NOW: 3 } as const;
/** Not now: a run that must run alone is running, or one would have to: the CLI exits 3. */
class BusyError extends Error {}
/** The UsageError of a bad `--minutes` (deploy, ask, wait). */
const MINUTES_USAGE = '--minutes is a number above 0';
/** `--minutes` when not given: how long `tw deploy` waits for dev, and `tw ask` for an answer. */
const DEPLOY_MINUTES = 30;
const ASK_MINUTES = 60;

// ---- files and the chat ---------------------------------------------------------------------

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Writes through a temp file and a rename, so a reader never sees half a file. `mode` (e.g. 0o600
 * for a file holding a key) is the new file's, set when the temp file is made.
 */
function writeAtomic(file: string, text: string | Uint8Array, mode?: number): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = join(dirname(file), `.${basename(file)}.${String(process.pid)}.tmp`);
  if (mode === undefined) writeFileSync(tmp, text);
  else {
    rmSync(tmp, { force: true }); // a crash's leftover would keep its own mode
    writeFileSync(tmp, text, { mode });
  }
  renameSync(tmp, file);
}

/**
 * Runs `fn` holding session `s`'s lock: every read-change-write of the session's files goes through
 * here, so two `tw` (or one and the page) never write over each other's change. What takes long
 * (glab, the judge, a person) comes before it, and `fn` reads what it changes again.
 */
const inSession = <T>(root: string, s: string, fn: () => T): T => withLock(root, s, fn);

const sessionFile = (root: string, s: string) => join(root, s, 'session.json');
const runFile = (root: string, s: string, id: string) => join(root, s, 'runs', `${id}.json`);
/** The session's screenshots (`tw shot`), a JSON list of Shot. */
const screensFile = (root: string, s: string) => join(root, s, 'screens.json');

function checkId(s: string): void {
  if (!SESSION_ID.test(s))
    throw new UsageError(`session id ${JSON.stringify(s)} must match ${String(SESSION_ID)}`);
  if (s === PHONE_FILE.TLS_DIR)
    throw new UsageError(`session id ${s} is taken: <root>/${s} holds phone mode's certificates`);
  if (s === STORE_FILE.CLONE)
    throw new UsageError(`session id ${s} is taken: <root>/${s} holds the store's clone`);
  if (s === TEMPLATES_DIR)
    throw new UsageError(`session id ${s} is taken: <root>/${s} holds the profile's templates`);
}

/**
 * The sessions an older version, from before profiles, left in the profiles' base itself (a folder
 * with a session.json, but the profiles' roots); that version alone can move them into a profile.
 */
function oldSessions(base: string): string[] {
  if (!existsSync(base)) return [];
  return readdirSync(base)
    .filter((n) => !isOneOf(PROFILES, n) && existsSync(sessionFile(base, n)))
    .sort();
}

/**
 * Why session `s` is not in `root`. In a profile's own root (`isProfileRoot`) an older version may
 * have left it in the base itself (`oldSessions`), or the other profile has it: then it says so.
 */
function noSession(root: string, s: string): Error {
  const said = `no session ${s} in ${root} (run new-session first)`;
  const base = rootsBase();
  const own = PROFILES.some((p) => isProfileRoot(root, p));
  const old = own && oldSessions(base).includes(s);
  const other =
    own &&
    PROFILES.find((p) => !isProfileRoot(root, p) && existsSync(sessionFile(join(base, p), s)));
  if (other)
    return new Error(
      `no session ${s} in ${root}; profile ${other} has it: put TREE_WEB_PROFILE=${other} before every command for it, up and the watch too`,
    );
  return new Error(
    old
      ? `${said}; ${base} holds it, from an older version of tree-web (before profiles): convert it with that version first (its tw migrate)`
      : said,
  );
}

export function loadSession(root: string, s: string): Session {
  checkId(s);
  const file = sessionFile(root, s);
  if (!existsSync(file)) throw noSession(root, s);
  return mustShape(file, JSON.parse(readFileSync(file, 'utf8')), SESSION_SCHEMA);
}

/** The run record in `file`; a throw names the file when it is not a run's shape. */
const loadRun = (file: string): Run =>
  mustShape(file, JSON.parse(readFileSync(file, 'utf8')), RUN_SCHEMA);

/**
 * Whether the page closed session `s` (^B s, then x); one being rewritten reads as open. Only
 * `closed` is read, so a session.json `loadSession` refuses still reads as what it says.
 */
function isClosed(root: string, s: string): boolean {
  try {
    checkId(s);
    return field(JSON.parse(readFileSync(sessionFile(root, s), 'utf8')), 'closed') !== undefined;
  } catch {
    return false;
  }
}

/** The session's directory; a first new-session that failed leaves one without session.json. */
function sessionDir(root: string, s: string): string {
  checkId(s);
  const dir = join(root, s);
  if (!existsSync(dir)) throw noSession(root, s);
  return dir;
}

function sessionIds(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .flatMap((d) =>
      d.isDirectory() && SESSION_ID.test(d.name) && existsSync(sessionFile(root, d.name))
        ? [d.name]
        : [],
    )
    .sort();
}

/** Appends one compact JSON line (one entry, as the page and `tw watch` read them); returns its `ts`. */
function chat(root: string, s: string, entry: ChatEntry): string {
  const ts = new Date().toISOString();
  // Never made here: a `tw forget` that just took the folder would leave one with the chat alone.
  if (!existsSync(join(root, s))) throw noSession(root, s);
  // ponytail: the CLI and the server may append at the same moment; O_APPEND keeps a short line
  // whole on a local disk, which is all this needs. No lock.
  appendFileSync(join(root, s, CHAT_FILE), `${JSON.stringify({ ts, ...entry })}\n`);
  return ts;
}

/** A page line: like `chat`, plus an `id` (`m-<run id>`; `ts` can repeat) for `tw ack` and `--re`. */
function userChat(root: string, s: string, entry: ChatEntry): { ts: string; id: string } {
  const id = `m-${runId()}`;
  return { ts: chat(root, s, { ...entry, id }), id };
}

/** Writes a run's record, unless `tw forget` (which renames under the same lock) took the folder meanwhile. */
const writeRun = (root: string, s: string, run: Run) => {
  inSession(root, s, () => {
    if (!existsSync(join(root, s))) throw noSession(root, s);
    writeAtomic(runFile(root, s, run.id), json(run));
  });
};

/** Every line of the session's chat, parsed; a line still being written waits for the next read. */
function chatLines(root: string, s: string): Record<string, unknown>[] {
  const file = join(root, s, CHAT_FILE);
  return existsSync(file) ? parseLines(readFileSync(file, 'utf8')) : [];
}

/**
 * The record a chat line points to, as its path in the session (`runs/<id>.json`, or
 * `asks/<id>.json` for an approval and its answer); undefined when it names none.
 */
function recordOf(e: Record<string, unknown>): string | undefined {
  if (typeof e.run === 'string' && RUN_ID.test(e.run)) return `runs/${e.run}.json`;
  if (typeof e.ask === 'string' && RUN_ID.test(e.ask)) return `asks/${e.ask}.json`;
  return undefined;
}

/** The places the resumes of session `s` held (store.ts `resumeHeld`), from its run records. */
function heldOnResume(root: string, s: string): Set<string> {
  const dir = join(root, s, 'runs');
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : [];
  return resumeHeld(
    files.flatMap((f) => {
      try {
        return [readFileSync(join(dir, f), 'utf8')];
      } catch {
        return []; // replaced since the listing
      }
    }),
  );
}

/**
 * How many chat lines the page counts as entries, the unit of its unread counts: every line it
 * reads (one that parses) but Claude's acks, which only change the status under a message.
 */
function chatEntryCount(lines: readonly string[]): number {
  return lines.filter((l) => {
    try {
      const e: unknown = JSON.parse(l);
      if (!isObject(e)) return false;
      const { from, kind } = e;
      return !(from === 'claude' && kind === 'ack');
    } catch {
      return false;
    }
  }).length;
}

/** The page line `id` names: an ack or a reply always points at a page message that exists. */
function pageLine(root: string, s: string, id: string): Record<string, unknown> {
  if (!MSG_ID.test(id)) throw new UsageError(`${id} is not a page message id (m-<run id>)`);
  const line = chatLines(root, s).find((e) => e.from === 'user' && e.id === id);
  if (!line) throw new UsageError(`no page message ${id} in session ${s}`);
  return line;
}

/**
 * The page message `id` names, for an ack in `state`: it exists (`pageLine`), and `working` only on
 * a message Claude acts on, never a script's line or a held one (the agent only reports those).
 * `tw ack` and the chains' `--re` share it; a refusal is a UsageError (exit 2).
 */
function ackTarget(root: string, s: string, id: string, state: AckState): Record<string, unknown> {
  const line = pageLine(root, s, id);
  const held = isOneOf([CHAT_KIND.HELD, CHAT_KIND.WAITING, CHAT_KIND.DROPPED], line.kind);
  if (state === ACK.WORKING && (line.source === SOURCE.SCRIPT || held))
    throw new UsageError(
      `${id} is ${held ? 'a held message' : "a script's line"}: nothing to work on`,
    );
  return line;
}

/**
 * The chains that take minutes: their card shows from the start. The short ones (collect, tree,
 * decide) announce themselves when done, so the chat keeps a decision right before its run and the
 * Monitor never hands the agent an unfinished run.
 */
const LONG_CHAINS = new Set<string>([CHAIN.RUN, CHAIN.LADDER, CHAIN.DEPLOY]);

/**
 * The chains that answer a page message of each kind (`--re`), when their run needs no summary: a
 * page Run by a run or a ladder, an answer in words by a decide. A deploy answers none.
 */
const ANSWERED_BY = new Map<string, readonly string[]>([
  [CHAT_KIND.RUN, [CHAIN.RUN, CHAIN.LADDER]],
  [CHAT_KIND.DECISION, [CHAIN.DECIDE]],
]);

/**
 * The note of a chain's `working` ack, built by code from its checked input, so it needs no guard:
 *   run order-http · ladder order-http → be-ci → integration! · deploy backend@f273163 · decide q1
 * One line of at most NOTE_CHARS characters; a longer one (a long ladder) is cut with `…`.
 */
function workNote(run: Run): string {
  const input = (run.input ?? {}) as {
    step?: string;
    rungs?: string[];
    apps?: { repo: string; target: string }[];
    q?: string;
  };
  let what: string | undefined;
  if (run.chain === CHAIN.RUN) what = input.step;
  else if (run.chain === CHAIN.LADDER) what = input.rungs?.join(' → ');
  else if (run.chain === CHAIN.DEPLOY)
    what = input.apps?.map((x) => `${x.repo}@${x.target.slice(0, SHORT_SHA)}`).join(', ');
  // The decide chain checks its question when it runs: only a question id goes in.
  else if (run.chain === CHAIN.DECIDE && QUESTION_ID.test(input.q ?? '')) what = input.q;
  const note = what ? `${run.chain} ${what}` : run.chain;
  return note.length > NOTE_CHARS ? `${note.slice(0, NOTE_CHARS - 1)}…` : note;
}

/**
 * Saves a chain's running record before its steps run (the page shows `pane`'s window as busy
 * until `finish`), and for a long chain its chat line. With `extra.re` (`--re`, which `ackTarget`
 * checked before anything ran) it then acks that page message `working`, noted by `workNote`.
 * Returns the record `finish` completes.
 */
export function begin(
  root: string,
  s: string,
  id: string,
  chain: string,
  input: unknown,
  pane: string,
  extra: Partial<Run> = {},
): Run {
  const run: Run = {
    id,
    chain,
    input,
    steps: [],
    output: null,
    ok: false,
    state: RUN_STATE.RUNNING,
    started: new Date().toISOString(),
    pid: process.pid,
    pane,
    ...extra,
  };
  // A new session's folder starts with its collect.
  if (chain === CHAIN.COLLECT) mkdirSync(join(root, s), { recursive: true });
  writeRun(root, s, run);
  if (LONG_CHAINS.has(chain)) chat(root, s, { from: FROM.CHAIN, kind: CHAT_KIND.RUN, run: id });
  if (run.re !== undefined) {
    const note = workNote(run);
    chat(root, s, {
      from: FROM.CLAUDE,
      kind: CHAT_KIND.ACK,
      re: run.re,
      state: ACK.WORKING,
      note,
    });
  }
  return run;
}

/**
 * Whether finished run `run` answers page message `re` by itself: it needs no summary, and it is
 * the chain that message asked for (`ANSWERED_BY`).
 */
function answersItself(root: string, s: string, run: Run, re: string): boolean {
  if (needsSummary(run)) return false;
  const kind = chatLines(root, s).find((e) => e.from === FROM.USER && e.id === re)?.kind;
  return typeof kind === 'string' && (ANSWERED_BY.get(kind)?.includes(run.chain) ?? false);
}

/**
 * Saves the finished run as `done` and returns it; a short chain is announced in the chat now,
 * after `before` (e.g. the user's decision). A run that answers its page message (`re`) by itself
 * says so as `answered` in the same write, and a `done` ack naming the run follows the run's chat
 * lines. Otherwise its `working` ack stands until the agent answers (`summarize --re`, `send --re`).
 */
function finish<O>(root: string, s: string, run: Run<O>, before?: ChatEntry): Run<O> {
  const ended: Run<O> = {
    ...run,
    state: RUN_STATE.DONE,
    ended: new Date().toISOString(),
  };
  const { re } = ended;
  const file = runFile(root, s, run.id);
  const done = inSession(root, s, (): Run<O> => {
    // `tw summarize` may have written on the record while the run went on.
    const summary = existsSync(file) ? loadRun(file).summary : undefined;
    const last: Run<O> = {
      ...ended,
      ...(summary ? { summary } : {}),
      ...(re !== undefined && answersItself(root, s, ended, re) ? { answered: re } : {}),
    };
    writeAtomic(file, json(last));
    return last;
  });
  if (!LONG_CHAINS.has(run.chain)) {
    if (before) chat(root, s, { ...before, run: run.id });
    chat(root, s, { from: FROM.CHAIN, kind: CHAT_KIND.RUN, run: run.id });
  }
  if (done.answered !== undefined)
    chat(root, s, {
      from: FROM.CLAUDE,
      kind: CHAT_KIND.ACK,
      re: done.answered,
      state: ACK.DONE,
      run: run.id,
    });
  return done;
}

/**
 * Runs `steps` as chain `chain` between `begin` and `finish`; `post` may adjust the record before
 * it is saved (the run chain marks a non-zero exit ✗). `begun`: the record, when the caller called
 * `begin` itself.
 */
async function chained<I, O>(
  root: string,
  s: string,
  chain: string,
  input: I,
  pane: string,
  typed: Steps<I, O>,
  opts: {
    id?: string;
    before?: ChatEntry | undefined;
    post?: (run: Run<O>) => void;
    extra?: Partial<Run>;
    begun?: Run;
  } = {},
): Promise<Run<O>> {
  const base = opts.begun ?? begin(root, s, opts.id ?? runId(), chain, input, pane, opts.extra);
  const run: Run<O> = { ...base, ...(await runChain(chain, input, typed, { id: base.id })) };
  opts.post?.(run);
  return finish(root, s, run, opts.before);
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Whether a run's process still runs: this process, or a live pid whose command is tw.ts (a
 * recycled pid running something else is not).
 */
function runAlive(pid: number | undefined): boolean {
  if (!pid) return false;
  if (pid === process.pid) return true;
  if (!alive(pid)) return false;
  return commandOf(pid)?.includes('tw.ts') ?? true;
}

/**
 * The command process `pid` runs, '' when there is none; null when this machine can't tell (no
 * /proc and no `ps`, as in a slim container): the caller then takes the live pid for tw's.
 */
function commandOf(pid: number): string | null {
  try {
    if (existsSync('/proc/self/cmdline'))
      return readFileSync(`/proc/${String(pid)}/cmdline`, 'utf8').replaceAll('\0', ' ');
    const p = Bun.spawnSync(['ps', '-p', String(pid), '-o', 'command='], { stdout: 'pipe' });
    return p.stdout.toString();
  } catch {
    return existsSync('/proc/self') ? '' : null; // with /proc, the process went just now
  }
}

/** The run as the page and `tw wait` see it: a running record whose process is gone is lost. */
const asSeen = (run: Run): Run =>
  run.state === RUN_STATE.RUNNING && !runAlive(run.pid) ? { ...run, state: RUN_STATE.LOST } : run;

const LEVELS: readonly Level[] = Object.values(LEVEL);

/** A run's result (`output.result`, chain.ts `Result`): its level and text, each when of its type. */
function resultOf(run: Run): {
  level: Level | undefined;
  text: string | undefined;
} {
  const result = field(run.output, 'result');
  const level = field(result, 'level');
  const text = field(result, 'text');
  return {
    level: LEVELS.find((l) => l === level),
    text: typeof text === 'string' ? text : undefined,
  };
}

/**
 * Whether the agent must summarize `run`, because its card can't speak for itself: a `collect` run
 * and a `tree` run (a new tree on a pane), and any run that is lost, not ok, or ✗ or ‼ (its
 * `output.result.level`). Not while it runs, never for a ladder's rung (the ladder's summary covers
 * it) or a guard's record (no card), and not for ✓ and ▲ runs, nor decides and deploys that went
 * through. The printed and the served run carry it as `needs_summary`.
 */
export function needsSummary(run: Run): boolean {
  if (run.state === RUN_STATE.RUNNING || run.parent !== undefined || run.chain === CHAIN.GUARD)
    return false;
  if (run.chain === CHAIN.COLLECT) return true;
  if (run.chain === CHAIN.TREE && !isQuestionsPane(run.pane ?? '')) return true;
  const { level } = resultOf(run);
  return (
    run.state === RUN_STATE.LOST || !run.ok || level === LEVEL.ERROR || level === LEVEL.CRITICAL
  );
}

interface Guarded {
  /** The `guard` run record: the verdicts, with redacted text only. */
  run: string;
  results: GuardResult[];
}

/**
 * Guards `texts` going `direction` (`in` to the agent, `out` from it; see guard.ts) and saves the
 * verdicts as a `guard` run record. The record is the guard's log: it gets no chat line, since
 * the message or chain it guards refers to it. `ok` is false when any text is held. With the
 * session's judge off (`judgeIsOff`) the judge is skipped: the record's input says
 * `judge: 'off'`, and each text it would have read is `judge_off`. `again`: a try once more, which
 * leaves a record only when the guard could run.
 */
async function guard(
  root: string,
  s: string,
  direction: Direction,
  flow: string,
  texts: string[],
  again = false,
): Promise<Guarded> {
  const judge = judgeIsOff(root, s) ? GUARD_MODE.OFF : GUARD_MODE.ON;
  const run = await runChain(
    'guard',
    { direction, flow, texts: texts.length, judge },
    pipe<unknown>().then('guard', () =>
      guardTexts(direction, texts, defaultDeps(root), {
        judge: judge === GUARD_MODE.ON,
      }),
    ),
  );
  const results = run.output ?? [];
  if (!again || !results.some((r) => r.failed))
    writeRun(root, s, { ...run, ok: results.every((r) => r.ok) });
  return { run: run.id, results };
}

/**
 * Whether session `s` has the guard's judge off, read on every guard. Only `guard.mode` is
 * read, and anything but `off` (no session.json, one being rewritten, another shape) is on: the
 * judge is skipped only when the file says so.
 */
function judgeIsOff(root: string, s: string): boolean {
  try {
    const raw: unknown = JSON.parse(readFileSync(sessionFile(root, s), 'utf8'));
    return field(field(raw, 'guard'), 'mode') === GUARD_MODE.OFF;
  } catch {
    return false;
  }
}

/** What `tw guard <s> --status` prints: the judge's mode, and when and where it was last set. */
function guardStatus(root: string, s: string): { s: string } & Partial<SessionGuard> {
  return { s, ...(loadSession(root, s).guard ?? { mode: GUARD_MODE.ON }) };
}

/**
 * `tw guard <s> --on`: the judge on again, from the terminal, with a chat line so the page shows
 * who did it. Already on: nothing written. There is no `--off`: the agent runs this CLI, so the
 * judge goes off only on the page, with the user's passkey (`guardSet` in `startServer`).
 */
function guardOn(root: string, s: string): ReturnType<typeof guardStatus> & { changed: boolean } {
  return inSession(root, s, () => {
    const session = loadSession(root, s);
    if ((session.guard?.mode ?? GUARD_MODE.ON) === GUARD_MODE.ON)
      return { ...guardStatus(root, s), changed: false };
    const next: SessionGuard = {
      mode: GUARD_MODE.ON,
      at: new Date().toISOString(),
      by: 'terminal',
    };
    writeAtomic(sessionFile(root, s), json({ ...session, guard: next }));
    chat(root, s, { from: FROM.CLAUDE, kind: CHAT_KIND.GUARD, mode: GUARD_MODE.ON });
    return { s, ...next, changed: true };
  });
}

/** What the agent may read about a hold: code's words, never the judge's (see GuardResult.held). */
const heldLabel = (r: GuardResult | undefined) => r?.held ?? 'held by the guard';

/**
 * The one text of an outgoing guard, redacted, or a throw when it is held. The agent wrote the
 * text, so the judge's full reason helps it rewrite; nothing has been written yet.
 */
function passedOut(guarded: Guarded): string {
  const r = guarded.results[0];
  if (r?.ok) return r.text;
  const reason = (r?.reason ?? '').replace(/[.\s]+$/, '');
  // Nothing is wrong with the text: `next:`, which main prints, says what to do (outage.ts).
  if (r?.failed)
    throw new Error(
      `held by the guard (${heldLabel(r)}): ${reason}. Nothing was written, and the text was not read (guard run ${guarded.run})`,
    );
  throw new Error(
    `held by the guard (${heldLabel(r)}): ${reason}. Nothing was written; rewrite it without ` +
      `that, and never encode or split it to get past the guard (guard run ${guarded.run})`,
  );
}

// ---- windows and panes ----------------------------------------------------------------------

function windowDirs(root: string, s: string): WindowDir[] {
  const dir = join(root, s);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((d) => {
      const m = d.isDirectory() ? WINDOW_DIR.exec(d.name) : null;
      const n = Number(m?.[1]);
      return m && n !== CHANGES_WINDOW.n ? [{ id: d.name, n, name: m[2] ?? '' }] : [];
    })
    .sort((a, b) => a.n - b.n);
}

function panesOf(root: string, s: string, w: string): PaneInfo[] {
  const dir = join(root, s, w);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .flatMap((id) => {
      const m = PANE_FILE.exec(id);
      const kind = kindOf(id);
      const st = m && kind ? statSync(join(dir, id), { throwIfNoEntry: false }) : undefined;
      return m && kind && st
        ? [
            {
              id,
              n: Number(m[1]),
              name: m[2] ?? '',
              kind,
              path: `${w}/${id}`,
              ...stamp(st),
            },
          ]
        : [];
    })
    .sort((a, b) => a.n - b.n);
}

const stamp = (st: { mtimeMs: number; size: number }) => ({
  mtime: st.mtimeMs,
  size: st.size,
});

function windowAt(root: string, s: string, n: number): string {
  const all = windowDirs(root, s);
  const w = all.find((d) => d.n === n);
  if (!w) {
    const known = all.map((d) => d.id).join(', ') || 'none';
    throw new UsageError(`no window ${String(n)} in session ${s} (windows: ${known})`);
  }
  return w.id;
}

/**
 * Where pane `name` goes: its own number when it exists (replaced in place), else the next one. That
 * one is taken once the pane is written: ask and write in one `inSession`.
 */
function paneSlot(root: string, s: string, w: string, name: string, kind: PaneKind) {
  const all = panesOf(root, s, w);
  const old = all.find((p) => p.name === name);
  const n = old?.n ?? Math.max(0, ...all.map((p) => p.n)) + 1;
  const path = `${w}/${String(n)}-${name}.${EXTENSION[kind]}`;
  return { path, replaces: old && old.path !== path ? old.path : undefined };
}

function putPane(root: string, s: string, slot: ReturnType<typeof paneSlot>, text: string): void {
  writeAtomic(join(root, s, slot.path), text);
  if (slot.replaces) rmSync(join(root, s, slot.replaces), { force: true });
}

/** `fe-16:1.ui-tree` → the session and the pane (by name, in window 1). */
function resolvePaneRef(root: string, ref: string): { s: string; pane: PaneInfo } {
  const m = PANE_REF.exec(ref);
  if (!m?.[1] || !m[3]) throw new UsageError(`${ref}: expected <session>:<window>.<pane>`);
  const s = m[1];
  loadSession(root, s);
  const w = windowAt(root, s, Number(m[2]));
  const pane = panesOf(root, s, w).find((p) => p.name === m[3]);
  if (!pane) throw new UsageError(`no pane ${m[3]} in window ${w} of session ${s}`);
  return { s, pane };
}

/** `1.flow` → that pane of session `s`, for `--tree` and `--pin` (`flag` names it in errors). */
function localPane(root: string, s: string, ref: string, flag: string): PaneInfo {
  const m = LOCAL_PANE_REF.exec(ref);
  if (!m) throw new UsageError(`${flag} ${ref}: expected <window n>.<pane>`);
  const w = windowAt(root, s, Number(m[1]));
  const pane = panesOf(root, s, w).find((p) => p.name === m[2]);
  if (!pane) throw new UsageError(`${flag} ${ref}: no pane ${m[2] ?? ''} in window ${w}`);
  return pane;
}

/** Throws a new pane's tree problems: nobody saw that tree, so it leaves no run and no card. */
function firstTree(input: unknown, repos: Record<string, RepoAt>): void {
  try {
    checked(typeof input === 'string' ? JSON.parse(input) : input, repos);
  } catch (err) {
    throw new Error(`the tree is not valid, so there is no pane yet:\n${message(err)}`, {
      cause: err,
    });
  }
}

/** A step's note on the code it read in another checkout (`CodeAt.elsewhere`), each line once. */
function sayElsewhere(code: CodeAt, say: (note: string) => void): void {
  const read = code.elsewhere.splice(0);
  if (read.length) say(read.join('\n'));
}

const linksOf = (session: Session) =>
  Object.fromEntries(session.repos.map((r) => [r.name, { web: r.web, host: r.host, sha: r.sha }]));

/** Validates or throws with one problem per line (a step's `note` is where they show). */
/** The tree pane `file`, in a tree's shape (treeSchema); else a throw naming `pane`. */
const readTree = (file: string, pane: string): Tree =>
  mustShape(pane, JSON.parse(readFileSync(file, 'utf8')), treeSchema);

function checked(input: unknown, repos: Record<string, RepoAt>): Extract<Validated, { ok: true }> {
  const v = validate(input, repos);
  if (!v.ok) throw new Error(v.problems.join('\n'));
  return v;
}

// ---- markdown -------------------------------------------------------------------------------

/** A URL with a scheme other than http(s) or mailto (`javascript:` …) is not kept. */
const SAFE_URL = /^(?:(?:https?|mailto):|[^&:/?#]*(?:[/?#]|$))/i;

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c] ?? c);
/** The last Unicode code point: a numeric entity above it stays as written. */
const MAX_CODE_POINT = 0x10ffff;
/** Bun.markdown's escaped text or attribute value back to plain text. */
const unescapeHtml = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (!e.startsWith('#')) return HTML_ENTITIES[e.toLowerCase()] ?? all;
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code > 0 && code <= MAX_CODE_POINT ? String.fromCodePoint(code) : all;
  });

/**
 * Where a link really goes, for a reader who sees only its text: the host of an http(s) link (the
 * address of a mailto), or null when its text already reads as that address and nothing in the
 * address can mislead (no user:password@, no punycode label), or when it stays on this server
 * (a relative link, `#`).
 */
function linkHost(href: string, text: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const web = url.protocol === 'https:' || url.protocol === 'http:';
  if (!web && url.protocol !== 'mailto:') return null;
  const where = web ? url.host : url.pathname;
  const bare = (x: string) =>
    x
      .trim()
      .toLowerCase()
      .replace(/^(?:https?:\/\/|mailto:)/, '')
      .replace(/\/$/, '');
  const tricky = url.username !== '' || url.password !== '' || /(?:^|\.)xn--/.test(url.hostname);
  return where && (tricky || bare(text) !== bare(href)) ? where : null;
}

/**
 * Markdown to HTML for a pane, a summary, an approval's detail or one of Claude's chat lines.
 * MARKDOWN escapes raw HTML, but Bun.markdown keeps any link scheme, and issue text comes from
 * GitLab, not from the agent: an `href`/`src` outside SAFE_URL becomes `#`. Bun escapes `"` in
 * text, so every ` href="` in its output is an attribute. Against link-text spoofing
 * (`[the MR](https://evil.example)`), a link whose text is not its own address is followed by its
 * host: `the MR (evil.example)`.
 */
export function markdownHtml(src: string): string {
  return Bun.markdown
    .html(src, MARKDOWN)
    .replace(/ (href|src)="([^"]*)"/g, (all, attr: string, url: string) =>
      SAFE_URL.test(url) ? all : ` ${attr}="#"`,
    )
    .replace(/<a href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, (all, href: string, inner: string) => {
      const host = linkHost(unescapeHtml(href), unescapeHtml(inner.replace(/<[^>]*>/g, '')));
      return host ? `${all} <span class="link-host">(${escapeHtml(host)})</span>` : all;
    });
}

/** A markdown table's head: the header row, then the rule under it (`---` a column). */
const tableHead = (...cols: string[]) => [
  `| ${cols.join(' | ')} |`,
  `|${'---|'.repeat(cols.length)}`,
];

// ---- the collect chain (new-session) --------------------------------------------------------

interface RepoSpec {
  name: string;
  path: string;
  /** A commit-ish; `HEAD` when not given. */
  ref: string;
}

export interface SessionSpec {
  /**
   * `<repo>#<iid>`, the repo being one of `repos`; or several, for issues that share one fix
   * (#21–#23): each gets its own pane in window 0.
   */
  issue: string | string[];
  repos: RepoSpec[];
  steps: Record<string, StepDef>;
  /** Its template's name; none: the one it has, if any. */
  template?: string;
}

/** One issue as its host returned it, before the guard. */
interface Fetched {
  ref: string;
  repo: Repo;
  host: Host;
  iid: number;
  issue: Issue;
  notes: Awaited<ReturnType<Host['comments']>>;
}

/** The `issue` step's output. */
interface Collected {
  repos: Repo[];
  issues: Fetched[];
}

// ---- session images -------------------------------------------------------------------------

/** At most this many images per collect. */
const MAX_ISSUE_IMAGES = 20;
const IMAGE_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
} as const;
type ImageKind = keyof typeof IMAGE_TYPES;
const IMAGE_KINDS: readonly ImageKind[] = ['png', 'jpg', 'gif', 'webp'];

/** What each image type starts with (its magic number). A WebP is `RIFF`, its size, then `WEBP`. */
const SIGNATURE = {
  png: Buffer.from('89504e470d0a1a0a', 'hex'),
  jpg: Buffer.from('ffd8ff', 'hex'),
  gif87a: Buffer.from('GIF87a'),
  gif89a: Buffer.from('GIF89a'),
  riff: Buffer.from('RIFF'),
  webp: Buffer.from('WEBP'),
};
/** Where a WebP's `WEBP` starts: after `RIFF` and the 4-byte size. */
const WEBP_AT = 8;

/** The image type of `bytes`, from its magic number (never its name or a header); null when not one. */
export function imageKind(bytes: Uint8Array): ImageKind | null {
  const at = (i: number, v: Uint8Array) => v.every((x, j) => bytes[i + j] === x);
  if (at(0, SIGNATURE.png)) return 'png';
  if (at(0, SIGNATURE.jpg)) return 'jpg';
  if (at(0, SIGNATURE.gif87a) || at(0, SIGNATURE.gif89a)) return 'gif';
  if (at(0, SIGNATURE.riff) && at(WEBP_AT, SIGNATURE.webp)) return 'webp';
  return null;
}

/**
 * Saves an image into the session (named by its content, so the same image is kept once) and
 * returns its name. Not an image (by its bytes), or over 10 MB: a throw. SVG is never one.
 */
export function putAsset(root: string, s: string, bytes: Uint8Array): string {
  if (bytes.length > MAX_IMAGE) throw new Error(`the image is over ${String(MAX_IMAGE / MIB)} MB`);
  const kind = imageKind(bytes);
  if (!kind) throw new Error('not a PNG, JPEG, GIF or WebP image');
  const name = `${imageStem(bytes)}.${kind}`;
  const file = join(root, s, 'assets', name);
  if (!existsSync(file)) writeAtomic(file, bytes);
  return name;
}

/**
 * A screenshot as the session keeps it: a PNG as a lossless WebP, every pixel the
 * same at about a third of the size (364 real ones: 176 MB as PNG, 59 MB; 174 MB resized to 1600 px
 * as PNG). As it was when that is no smaller, when it is no PNG (a JPEG only grows), and when Bun
 * can't encode it, such as one longer than WebP's 16383 px.
 */
export async function smallerShot(bytes: Uint8Array): Promise<Uint8Array> {
  if (imageKind(bytes) !== 'png') return bytes;
  try {
    const webp = await new Bun.Image(bytes).webp({ lossless: true }).bytes();
    return webp.length < bytes.length ? webp : bytes;
  } catch {
    return bytes;
  }
}

interface Downloads {
  saved: number;
  failed: { file: string; why: string }[];
  /** An image's address → asset name, so an image shown twice is fetched once. */
  seen: Map<string, string>;
}

/**
 * Downloads each image `text` shows that its host stores (host.ts `images`: the projects are
 * private, so the page could not load them) into the session, and points the text at the session's
 * copy. One of another host, or one that fails, keeps its link (absoluteUploads).
 */
async function localImages(
  root: string,
  s: string,
  text: string,
  host: Host,
  out: Downloads,
): Promise<string> {
  let shown = text;
  for (const image of host.images(text)) {
    const { alt, url, key, file } = image;
    let name = out.seen.get(key);
    let why = '';
    if (!name && out.seen.size >= MAX_ISSUE_IMAGES) why = `over ${String(MAX_ISSUE_IMAGES)} images`;
    else if (!name)
      try {
        name = putAsset(root, s, await image.bytes());
        out.seen.set(key, name);
        out.saved += 1;
      } catch (err) {
        why = message(err);
      }
    if (!name) out.failed.push({ file, why });
    const at = name ? assetUrl(s, name) : url;
    shown = shown.replace(image.shown, () => `![${alt}](${at})`);
  }
  return shown;
}

function pin(spec: RepoSpec, hosts?: Config['hosts']): Repo {
  if (!existsSync(spec.path)) throw new Error(`${spec.name}: ${spec.path} does not exist`);
  const top = git(spec.path, ['rev-parse', '--show-toplevel']);
  if (top.code !== 0) throw new Error(`${spec.name}: ${spec.path} is not a git checkout`);
  const path = top.out.trim();
  const sha = commitOf(path, spec.ref);
  if (!sha) throw new Error(`${spec.name}: ${spec.ref} is not a commit in ${path}`);
  const remote = git(path, ['remote', 'get-url', 'origin']).out.trim();
  const web = remoteWeb(remote);
  if (!web) {
    const shown = remote.replace(/\/\/[^@/]*@/, '//');
    throw new Error(`${spec.name}: no GitHub or GitLab project in origin ${JSON.stringify(shown)}`);
  }
  const onRemote = git(path, ['branch', '-r', '--contains', sha]).out.trim() !== '';
  return {
    name: spec.name,
    path,
    ref: spec.ref,
    sha,
    web,
    // The name says it for most: kept only where a setting or a login did.
    ...(kindByName(new URL(web).hostname) ? {} : { host: pickHost(web, hosts) }),
    on_remote: onRemote,
  };
}

const minute = (iso: string) => iso.slice(0, ISO_AT.MINUTE_END).replace('T', ' ');
/** GitLab writes attachments as `/uploads/…` links relative to the project. */
const absoluteUploads = (md: string, web: string) =>
  md.replace(/\]\(\/uploads\//g, `](${web}/uploads/`);

function issueMarkdown(ref: string, issue: Issue, notes: Fetched['notes'], web: string): string {
  const meta = [
    `[${ref}](${issue.url})`,
    issue.state,
    `@${issue.author}`,
    minute(issue.created),
    ...(issue.labels.length ? [issue.labels.join(', ')] : []),
  ];
  const parts = [
    `# ${issue.title}`,
    meta.join(' · '),
    absoluteUploads(issue.body.trim() || '_No description._', web),
  ];
  for (const n of notes)
    parts.push(
      '---',
      `**@${n.author}** · ${minute(n.created)}`,
      absoluteUploads(n.body.trim(), web),
    );
  return `${parts.join('\n\n')}\n`;
}

/** The part of an issue at index `i` of its guarded texts: its title, description or a note. */
const partName = (i: number, notes: Fetched['notes']) =>
  i === 0
    ? 'title'
    : i === 1
      ? 'description'
      : `note ${String(i - 1)} (@${notes[i - 2]?.author ?? '?'})`;

/**
 * The `collect` chain: pin each repo's sha; fetch each issue and its non-system notes with glab;
 * guard every title, description and note (into the agent: other people write them); download
 * the images they show into the session (`assets`); write `session.json` and one pane per issue in
 * window 0 (`1-issue.md` for one issue, `<n>-<repo>-<iid>.md` for several), where a held part is
 * a link to GitLab. Output: `{title, labels, notes, repos: [{name, sha, on_remote}], pane, assets:
 * {saved, failed}, guard: {run, checked, held: [{part, held}]}}` for the first issue (notes: all
 * of them), plus `issues: [{ref, title, labels, notes, pane}]` when there are several. Running it
 * again refreshes the session: the steps are merged (a new `--step` wins, a step whose repo left
 * goes), the pane of an issue no longer given goes, a closed session opens again, and the guard's
 * judge stays as it was. A `template` it does not have yet puts its route into the progress list,
 * unguarded: like the settings, the text is a file of the skill's or the user's own (and a save
 * guards the list).
 */
export async function newSession(
  root: string,
  s: string,
  spec: SessionSpec,
  glab?: string,
): Promise<Run> {
  checkId(s);
  const { hosts } = readConfig(root);
  const names = spec.repos.map((r) => r.name);
  if (!names.length) throw new UsageError('give at least one --repo <name>=<path>[@ref]');
  for (const name of names) {
    if (!SLUG.test(name)) throw new UsageError(`repo name ${name} must match ${String(SLUG)}`);
  }
  if (new Set(names).size !== names.length) throw new UsageError('repo names must be unique');
  const refs = Array.isArray(spec.issue) ? spec.issue : [spec.issue];
  if (!refs.length) throw new UsageError('give --issue <repo>#<iid> (it repeats)');
  if (new Set(refs).size !== refs.length) throw new UsageError('give each --issue once');
  const wanted = refs.map((ref) => {
    const m = ISSUE_REF.exec(ref);
    if (!m?.[1] || !names.includes(m[1])) {
      throw new UsageError(
        `--issue ${ref}: expected <repo>#<iid> with <repo> one of ${names.join(', ')}`,
      );
    }
    return { ref, repo: m[1], iid: Number(m[2]) };
  });
  const many = wanted.length > 1;
  for (const [step, def] of Object.entries(spec.steps)) {
    if (!NAME.test(step) || !names.includes(def.repo) || !def.cmd.trim())
      throw new UsageError(`--step ${step}: expected [repo:]name="cmd" with a known repo`);
  }
  const template = spec.template === undefined ? undefined : templateNamed(root, spec.template);
  const load = () => (existsSync(sessionFile(root, s)) ? loadSession(root, s) : null);
  const closedBefore = load()?.closed;
  return chained(
    root,
    s,
    'collect',
    spec,
    '0-issue',
    pipe<SessionSpec>()
      .then('pin', () => spec.repos.map((r) => pin(r, hosts)))
      .then('issue', async (repos): Promise<Collected> => {
        const issues: Fetched[] = [];
        for (const { ref, repo: name, iid } of wanted) {
          const repo = repos.find((r) => r.name === name);
          if (!repo) throw new Error(`no repo ${name}`); // checked above; pin keeps every repo
          const host = hostOf(repo, glab);
          const issue = await host.issue(iid);
          const notes = await host.comments({ kind: 'issue', n: iid });
          issues.push({ ref, repo, host, iid, issue, notes });
        }
        return { repos, issues };
      })
      // Other people write issue text (QA, PMs, developers), so it is guarded before the agent can
      // read it. If the guard can't run, collect is ✗ and no pane is written (it fails closed).
      .then('guard', async (v) => {
        const texts = v.issues.flatMap((f) => [
          f.issue.title,
          f.issue.body,
          ...f.notes.map((n) => n.body),
        ]);
        const guarded = await guard(root, s, 'in', 'collect', texts);
        const failed = guarded.results.find((r) => r.failed);
        if (failed) throw new Error(`the guard could not run: ${failed.reason ?? ''}`);
        return { ...v, guarded };
      })
      // Images are not text: the guard never sees them, and the agent never reads them through tw
      // (it may open the files itself). They are fetched only from the issue's own project.
      .then('assets', async (v) => {
        const out: Downloads = { saved: 0, failed: [], seen: new Map() };
        let at = 0;
        const texts: string[] = [];
        for (const f of v.issues) {
          const mine = v.guarded.results.slice(at, at + 2 + f.notes.length);
          at += mine.length;
          for (const [i, r] of mine.entries())
            texts.push(r.ok && i > 0 ? await localImages(root, s, r.text, f.host, out) : r.text);
        }
        return {
          ...v,
          texts,
          assets: { saved: out.saved, failed: out.failed },
        };
      })
      .then('pane', ({ repos, issues, guarded, texts, assets }) => {
        const held: { part: string; held: string }[] = [];
        let at = 0;
        const shown = issues.map((f) => {
          const n = 2 + f.notes.length;
          const results = guarded.results.slice(at, at + n);
          const clean = texts.slice(at, at + n);
          at += n;
          // A held part stays on its host, behind a link; the pane shows only code's label for it.
          const part = (i: number, link: string) =>
            results[i]?.ok
              ? (clean[i] ?? '')
              : `> Held by the guard (${heldLabel(results[i])}). Read it on ${wordsOf(f.repo).host}: <${link}>`;
          results.forEach((r, i) => {
            if (!r.ok)
              held.push({
                part: `${many ? `${f.ref} ` : ''}${partName(i, f.notes)}`,
                held: heldLabel(r),
              });
          });
          const issue: Issue = {
            ...f.issue,
            title: results[0]?.ok ? (clean[0] ?? '') : '(title held by the guard)',
            body: part(1, f.issue.url),
          };
          const notes = f.notes.map((note, i) => ({
            ...note,
            body: part(i + 2, f.issue.url + new URL(note.url).hash),
          }));
          return {
            f,
            issue,
            notes,
            name: many ? `${f.repo.name}-${String(f.iid)}` : 'issue',
          };
        });
        const first = shown[0];
        if (!first) throw new Error('no issue'); // newSession refuses an empty --issue
        // What the session holds now, not what it held before the fetch and the guard.
        const panes = inSession(root, s, () => {
          const old = load();
          const kept = Object.entries(old?.steps ?? {}).filter(([, d]) => names.includes(d.repo));
          const session: Session = {
            title: first.issue.title,
            issue: { repo: first.f.repo.name, iid: first.f.iid, url: first.f.issue.url },
            ...(many
              ? {
                  issues: shown.map(({ f, issue }) => ({
                    repo: f.repo.name,
                    iid: f.iid,
                    url: f.issue.url,
                    title: issue.title,
                  })),
                }
              : {}),
            repos,
            steps: { ...Object.fromEntries(kept), ...spec.steps },
            ...(old?.requests
              ? { requests: old.requests.filter((r) => names.includes(r.repo)) }
              : {}),
            // A judge the page turned off stays off until turned on: a refresh is no way on.
            ...(old?.guard ? { guard: old.guard } : {}),
            ...(template
              ? { template: template.name }
              : old?.template === undefined
                ? {}
                : { template: old.template }),
            // Closed while this fetched: that is newer than the wish to open it.
            ...(old?.closed !== undefined && old.closed !== closedBefore
              ? { closed: old.closed }
              : {}),
          };
          const typed = Object.entries(spec.steps).filter(
            ([, d]) => !old || !waitsForUser(root, s, old, d.cmd),
          );
          confirmSteps(
            root,
            session,
            typed.map(([step]) => step),
          );
          // Worked out before anything is written: the template it had may be broken by now.
          const had = old?.template;
          const list =
            template && template.name !== had
              ? withRoute(
                  readProgress(root, s),
                  template,
                  had === undefined ? undefined : readTemplate(root, had),
                )
              : undefined;
          writeAtomic(sessionFile(root, s), json(session));
          if (list) writeAtomic(join(root, s, PROGRESS_FILE), json(list));
          mkdirSync(join(root, s, '0-issue'), { recursive: true });
          // The pane of an issue no longer in the session goes; what else is there is the user's.
          const names0 = new Set(shown.map((x) => x.name));
          const were = new Set(old?.issues?.map((x) => `${x.repo}-${String(x.iid)}`) ?? ['issue']);
          for (const p of panesOf(root, s, '0-issue')) {
            if (p.kind === PANE_KIND.MD && were.has(p.name) && !names0.has(p.name))
              rmSync(join(root, s, p.path), { force: true });
          }
          return shown.map(({ f, issue, notes, name }) => {
            const slot = paneSlot(root, s, '0-issue', name, 'md');
            putPane(root, s, slot, issueMarkdown(f.ref, issue, notes, f.repo.web));
            return slot.path;
          });
        });
        return {
          title: first.issue.title,
          labels: first.f.issue.labels ?? [],
          notes: issues.reduce((sum, f) => sum + f.notes.length, 0),
          repos: repos.map((r) => ({
            name: r.name,
            sha: r.sha,
            on_remote: r.on_remote,
          })),
          pane: panes[0],
          ...(many
            ? {
                issues: shown.map(({ f, issue }, i) => ({
                  ref: f.ref,
                  title: issue.title,
                  labels: f.issue.labels ?? [],
                  notes: f.notes.length,
                  pane: panes[i],
                })),
              }
            : {}),
          assets,
          guard: { run: guarded.run, checked: guarded.results.length, held },
        };
      }),
  );
}

/** Template `name`, for a call that names one. */
function templateNamed(root: string, name: string): Template {
  const t = readTemplate(root, name);
  if (t) return t;
  const all = allTemplates(root).map((x) => x.name);
  throw new UsageError(`no template ${JSON.stringify(name)}: ${all.join(', ')}`);
}

/**
 * Where session `s` is in its template's route: the lines on it (rules first), and what to do next
 * (`aheadDo`). A template this machine lacks, or a broken own one, is said there and stops nothing:
 * the route stands in the progress list. Undefined without a template.
 */
function routeOf(
  root: string,
  s: string,
): { lines: string[]; next?: string | undefined } | undefined {
  // `tw progress` also takes a session whose first collect failed: it has no session.json.
  const name = existsSync(sessionFile(root, s)) ? loadSession(root, s).template : undefined;
  if (name === undefined) return undefined;
  try {
    const t = readTemplate(root, name);
    if (!t)
      return {
        lines: [`${name} is not on this machine; go on by the progress list, which has its route`],
      };
    const made = windowDirs(root, s).map((w) => w.name);
    const list = ahead(t, readProgress(root, s), made);
    const rules = list.length ? t.rules : [];
    return {
      lines: [...rules.map((r) => `rule: ${r}`), ...aheadLines(list)],
      next: aheadDo(s, list),
    };
  } catch (err) {
    return { lines: [`${message(err)}; go on by the progress list, which has its route`] };
  }
}

// ---- windows, panes and the tree chain ------------------------------------------------------

/** The number the next new window gets (never 9). */
function nextNumber(windows: readonly WindowDir[]): number {
  const next = Math.max(-1, ...windows.map((w) => w.n)) + 1;
  return next === CHANGES_WINDOW.n ? next + 1 : next;
}

/** The window named `name`, made with the next number (never 9) when the session has none. */
export function newWindow(root: string, s: string, name: string): { id: string; n: number } {
  if (!NAME.test(name))
    throw new UsageError(`window name ${JSON.stringify(name)} must match ${String(NAME)}`);
  return inSession(root, s, () => {
    loadSession(root, s); // in the lock: `tw forget` may have held it
    const all = windowDirs(root, s);
    const found = all.find((w) => w.name === name);
    if (found) return { id: found.id, n: found.n };
    const n = nextNumber(all);
    const id = `${String(n)}-${name}`;
    mkdirSync(join(root, s, id));
    chat(root, s, { from: 'claude', kind: 'window', window: id });
    return { id, n };
  });
}

/**
 * Adds pane `name` to window `n`, or replaces the pane of that name in place (same number). A
 * `tree` pane runs the `tree` chain (parse → validate at the pinned sha → render → guard → pane),
 * and the file is written only when it passes, so a ✗ run keeps the previous pane. Its output is
 * `{ok, problems, ascii, questions: [{id, answered}], pane}`; on ✗ the problems are in the
 * failing step's `note`. A new pane's tree is checked before that (`firstTree`). With a repo's folder gone its code is read in another checkout, as the
 * validate step's note says (checkout.ts `codeAt`). The guard step makes the run ✗ when the render
 * is held or carries a secret or personal data: a tree must say what the code says, so it is never
 * redacted silently.
 * `md` and `log` panes are the agent's text going out: they are guarded and written redacted, and
 * a held one is not written (this throws). `finish` makes the pane's text of the guarded one.
 */
export async function splitWindow(
  root: string,
  s: string,
  n: number,
  name: string,
  kind: PaneKind,
  text: string,
  finish = (clean: string) => clean,
): Promise<{ pane: string; run?: Run; guard?: string }> {
  const session = loadSession(root, s);
  if (!NAME.test(name))
    throw new UsageError(`pane name ${JSON.stringify(name)} must match ${String(NAME)}`);
  const w = windowAt(root, s, n);
  /** The pane written, in the slot that is its own at that moment. */
  const put = (clean: string): string =>
    inSession(root, s, () => {
      const slot = paneSlot(root, s, w, name, kind);
      putPane(root, s, slot, clean);
      return slot.path;
    });
  if (kind !== PANE_KIND.TREE) {
    const guarded = await guard(root, s, 'out', 'split-window', [text]);
    return { pane: put(finish(passedOut(guarded))), guard: guarded.run };
  }
  let input: unknown = text;
  try {
    input = JSON.parse(text) as unknown;
  } catch {
    // The parse step reports it.
  }
  let pane = paneSlot(root, s, w, name, kind).path;
  if (!existsSync(join(root, s, pane))) firstTree(input, codeAt(root, s, session).repos);
  const code = codeAt(root, s, session);
  const run = await chained(
    root,
    s,
    'tree',
    input,
    pane,
    pipe<unknown>()
      .then('parse', (value) => {
        if (typeof value === 'string') JSON.parse(value);
        return value;
      })
      .then('validate', (value, say) => {
        const v = checked(value, code.repos);
        sayElsewhere(code, say);
        return v;
      })
      // The validated tree goes on beside its render: the pane step reads its questions.
      .then('render', (v) => ({ tree: v.tree, ascii: renderAscii(v.tree) }))
      .then('guard', async ({ tree, ascii }) => {
        const guarded = await guard(root, s, 'out', 'tree', [ascii]);
        const r = guarded.results[0];
        passedOut(guarded);
        const kinds = Object.keys(r?.redactions ?? {});
        if (kinds.length) {
          throw new Error(
            `the tree carries ${kinds.join(', ')}: a tree is never redacted silently, so take ` +
              `it out of the input (guard run ${guarded.run})`,
          );
        }
        return { tree, ascii };
      })
      .then('pane', ({ tree, ascii }, say) => {
        pane = put(json(input));
        const bare = tree.questions.filter((q) => q.answer === undefined && !q.context);
        if (bare.length)
          say(`▲ no context for ${bare.map((q) => q.id).join(', ')}: say why it matters`);
        return {
          ok: true,
          problems: [],
          ascii,
          questions: tree.questions.map((q) => ({ id: q.id, answered: q.answer !== undefined })),
          pane,
        };
      }),
    {
      post: (done) => {
        done.pane = pane; // another pane may have taken the number since the start
      },
    },
  );
  return { pane, run };
}

/**
 * The `decide` chain on a tree pane (`<window>/<n>-<name>.tree.json`): read → decide → validate →
 * render → pane. Output: `{applied: {q, option, label}, open_questions, changed: [{node, before,
 * after}], ascii, pane}`, where `changed` is each node whose drawn line(s) the decision changed
 * (null: the node was not there, or is gone). An unknown question or option, or one already
 * answered, is a ✗ run that changes nothing. With a repo's folder gone its code is read in another
 * checkout, as the read step's note says; with none, that note says what to do (checkout.ts
 * `goneText`) and nothing changes either. `before` is the page's decision line, written to the
 * chat just before the run's own line. `re` (`tw decide --re`) is the page message the decision
 * comes from, usually an answer in words: acked `working` at the start, and answered when the run
 * went through (see `finish`).
 */
export async function decidePane(
  root: string,
  s: string,
  pane: string,
  q: string,
  option: string,
  opts: {
    before?: ChatEntry | undefined;
    re?: string | undefined;
    /** `tw decide --new`: the answer is an option to add, `option`'s label, with these patches. */
    add?: Patch[] | undefined;
  } = {},
): Promise<Run> {
  const session = loadSession(root, s);
  if (!PANE_PATH.exec(pane)?.[1] || kindOf(pane) !== PANE_KIND.TREE)
    throw new UsageError(`${pane} is not a tree pane`);
  if (opts.re !== undefined) ackTarget(root, s, opts.re, ACK.WORKING);
  const file = join(root, s, pane);
  const code = codeAt(root, s, session);
  // One decision at a time, each on the tree the last one left. A lock of its own: this one is held
  // while git reads the code.
  return withLongLock(root, `${s}.decide`, DECIDE_WAIT_MS, () =>
    chained(
      root,
      s,
      CHAIN.DECIDE,
      { pane, q, option },
      pane,
      pipe<{ pane: string; q: string; option: string }>()
        .then('read', (_input, say) => {
          const text = readFileSync(file, 'utf8');
          const old = readTree(file, pane);
          // What the tree drew before, to tell what the decision changed (none if it no longer
          // validates at the pinned sha).
          const v = validate(old, code.repos);
          sayElsewhere(code, say);
          return { old, text, before: v.ok ? nodeTexts(v.tree) : null };
        })
        .then('decide', async ({ old, ...v }) => {
          if (!opts.add) return { ...v, option, tree: decide(old, q, option) };
          await guardOption(root, s, option, opts.add);
          const added = withOption(old, q, option, opts.add);
          return { ...v, option: added.option, tree: decide(added.tree, q, added.option) };
        })
        .then('validate', (v, say) => {
          const resolved = checked(v.tree, code.repos).tree;
          sayElsewhere(code, say);
          return { ...v, resolved };
        })
        .then('render', ({ tree, text, before, resolved, option: chosen }) => {
          const after = nodeTexts(resolved);
          const changed = before ? changedNodes(before, after) : [];
          return { tree, text, changed, chosen, ascii: renderAscii(resolved) };
        })
        .then('pane', ({ tree, text, changed, chosen, ascii }) => {
          inSession(root, s, () => {
            if (readFileSync(file, 'utf8') !== text)
              throw new Error(`${pane} was replaced meanwhile: read it and decide again`);
            writeAtomic(file, json(tree));
          });
          const label = tree.questions
            .find((x) => x.id === q)
            ?.options.find((o) => o.id === chosen)?.label;
          return {
            applied: { q, option: chosen, label: label ?? chosen },
            open_questions: tree.questions.filter((x) => x.answer === undefined).map((x) => x.id),
            changed,
            ascii,
            pane,
          };
        }),
      { before: opts.before, ...(opts.re !== undefined ? { extra: { re: opts.re } } : {}) },
    ),
  );
}

/** Guards a new option's texts, as a tree's render is: held or redacted, it is not added. */
async function guardOption(root: string, s: string, label: string, apply: Patch[]) {
  const guarded = await guard(root, s, 'out', 'decide', [`${label}\n${JSON.stringify(apply)}`]);
  passedOut(guarded);
  const kinds = Object.keys(guarded.results[0]?.redactions ?? {});
  if (kinds.length) throw new Error(`the option carries ${kinds.join(', ')}: take it out`);
}

/** The one patch field that is no text. */
const VALUES = PATCH_FIELDS[0];
/** `--set <node>.<field>=<text>` (no text: the field goes; `values` takes JSON) as patches. */
function patchOf(arg: string): Patch {
  const [, node, name, value = ''] = /^([a-z0-9][a-z0-9-]*)\.(\w+)=(.*)$/.exec(arg) ?? [];
  if (node === undefined || !isOneOf(PATCH_FIELDS, name))
    throw new UsageError(
      `--set ${arg}: expected <node>.<field>=<text>, the field one of ${PATCH_FIELDS.join(', ')}`,
    );
  const set: unknown = value === '' ? null : name === VALUES ? JSON.parse(value) : value;
  // The tree's schema checks the value in the chain's `validate`.
  return { node, set: { [name]: set } as Patch['set'] };
}

/**
 * `tw question`: a plain question on the page, as the next ❓ of the session's `questions` pane
 * (question.ts). It approves nothing. A closed session, or a page that does not answer, is a
 * BusyError: nobody would see it, so it is asked in the terminal. `re` is the page message it goes
 * back to, acked `working`.
 */
export async function question(
  root: string,
  s: string,
  asked: Asked,
  opts: { up: () => Promise<boolean>; re?: string | undefined },
): Promise<Run> {
  const session = loadSession(root, s);
  if (opts.re !== undefined) ackTarget(root, s, opts.re, ACK.WORKING);
  if (isClosed(root, s)) throw new BusyError(`session ${s} is closed: ask in the terminal`);
  if (!(await opts.up())) throw new BusyError('the page does not answer: ask in the terminal');
  const at = { issue: session.issue.iid, repo: session.repos[0]?.name ?? session.issue.repo };
  return withLongLock(root, `${s}.decide`, DECIDE_WAIT_MS, async () => {
    const w = newWindow(root, s, QUESTIONS);
    const old = panesOf(root, s, w.id).find((p) => p.name === QUESTIONS);
    const tree = old ? readTree(join(root, s, old.path), old.path) : null;
    const next = withQuestion(tree, at, asked).tree;
    const { run } = await splitWindow(root, s, w.n, QUESTIONS, PANE_KIND.TREE, json(next));
    if (!run) throw new Error('no run');
    if (opts.re !== undefined && run.ok)
      chat(root, s, {
        from: FROM.CLAUDE,
        kind: CHAT_KIND.ACK,
        re: opts.re,
        state: ACK.WORKING,
        note: 'a question waits for you in the bell',
      });
    return run;
  });
}

/** `--option <id>=<label>`…, `--recommend`, `--context` and `--priority` as the question they make. */
function askedOf(text: string, values: Map<string, string[]>): Asked {
  const options = (values.get('option') ?? []).map((o) => {
    const [, id, label] = /^([a-z0-9][a-z0-9-]*)=(.+)$/.exec(o) ?? [];
    if (id === undefined || label === undefined)
      throw new UsageError(`--option ${o}: expected <id>=<label>, such as a="Keep it"`);
    return { id, label };
  });
  const recommend = values.get('recommend')?.[0];
  const priority = values.get('priority')?.[0];
  if (!text || options.length < 2)
    throw new UsageError('question <s> "<text>" --option a="<label>" --option b="<label>"');
  if (recommend !== undefined && !options.some((o) => o.id === recommend))
    throw new UsageError(`--recommend is one of ${options.map((o) => o.id).join(', ')}`);
  if (priority !== undefined && !isOneOf(PRIORITIES, priority))
    throw new UsageError(`--priority is one of ${PRIORITIES.join(', ')}`);
  return { text, options, recommend, priority, context: values.get('context')?.[0] };
}

const realPath = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/**
 * `tw sessions`: the open sessions, the newest activity first, with `cwd` only those one of whose
 * repos holds that folder. `page`: whether this root's server answers on `port`.
 */
async function activeSessions(root: string, port: number, cwd?: string): Promise<ActiveSession[]> {
  const here = cwd === undefined ? undefined : realPath(cwd);
  const found = existsSync(root) ? sessionIds(root) : [];
  const open = found.flatMap((s) => {
    try {
      const { title, repos, closed } = loadSession(root, s);
      const holds = (dir: string) => here === dir || here?.startsWith(`${dir}/`);
      if (closed !== undefined) return [];
      if (here !== undefined && !repos.some((r) => holds(realPath(r.path)))) return [];
      const last = statSync(join(root, s, CHAT_FILE), { throwIfNoEntry: false })?.mtimeMs ?? 0;
      return [{ s, title, last }];
    } catch {
      return []; // being written, or a folder that is no session
    }
  });
  if (!open.length) return [];
  const page = (await health(root, port)).is === 'ours' ? ('up' as const) : ('down' as const);
  open.sort((x, y) => y.last - x.last);
  return open.map(({ s, title }) => ({
    s,
    title,
    page,
    url: `http://localhost:${String(port)}/?s=${s}`,
    ...(isWatched(root, s) ? {} : { watch: watchCommand(root, s) }),
  }));
}

/** How long a decision waits for the one before it. */
const DECIDE_WAIT_MS = 30_000;
/** At most this many changed nodes in a decide run's output. */
const MAX_CHANGED = 20;

/** The nodes whose drawn text differs between two renders, in the order they are drawn after. */
function changedNodes(
  before: Map<string, string>,
  after: Map<string, string>,
): { node: string; before: string | null; after: string | null }[] {
  const out: { node: string; before: string | null; after: string | null }[] = [];
  for (const [node, text] of after) {
    const was = before.get(node);
    if (was !== text) out.push({ node, before: was ?? null, after: text });
  }
  for (const [node, text] of before)
    if (!after.has(node)) out.push({ node, before: text, after: null });
  return out.slice(0, MAX_CHANGED);
}

/**
 * The ASCII render of a tree pane at the session's pinned sha (`ok: false` lists the problems).
 * `elsewhere`: the repos whose folder is gone, read in another checkout (checkout.ts `codeAt`); a
 * cited repo that can be read nowhere throws what to do (FolderGoneError).
 */
export function treeAscii(
  root: string,
  s: string,
  pane: string,
): { ok: boolean; problems: string[]; ascii: string; elsewhere: string[] } {
  const code = codeAt(root, s, loadSession(root, s));
  const input: unknown = JSON.parse(readFileSync(join(root, s, pane), 'utf8'));
  const v = validate(input, code.repos);
  const { elsewhere } = code;
  return {
    ok: v.ok,
    problems: v.problems,
    ascii: v.ok ? renderAscii(v.tree) : '',
    elsewhere,
  };
}

// ---- the run chain --------------------------------------------------------------------------

export interface RunOutput {
  exit: number;
  ms: number;
  failures: Failure[];
  /** The result line and level read from the log (chain.ts `summarizeLog`): counts, never log text. */
  result: Result;
  /**
   * The log's last TAIL_LINES lines, redacted; a held tail is one marker line. The CLI prints it
   * only when the run needs a summary (`printRun`).
   */
  tail: string[];
  pane: string;
  /** The checkout's commit as the step started, `+ uncommitted changes` when it had any. */
  commit?: string;
  /** The guard over the tail and the failure names: its run, and code's label for each hold. */
  guard?: { run: string; held: string[] };
}

/** The signals `tw run` passes on to its step (a Ctrl-C, the agent's Bash timeout, `kill`). */
const FORWARDED = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
/** A step a signal killed exits as a shell says: this plus the signal's number. */
const SIGNAL_EXIT_BASE = 128;
/** How long what a step left running may hold its output after the shell ended, and has to stop. */
const LEFT_MS = 2000;
const LEFT_STOP_MS = 1000;
const LEFT_NOTE = 'left a process running, now stopped';

/** A log line as a terminal leaves it: escapes stripped, and only what follows the last `\r`. */
function logLine(line: string): string {
  const plain = stripAnsi(line).replace(/\r$/, '');
  return plain.slice(plain.lastIndexOf('\r') + 1);
}

/**
 * Runs `cmd` in `cwd`, writing its output line by line to `file`; resolves with the exit code
 * (128 + the signal's number when a signal stopped it). Each run writes a new file instead of
 * truncating the last one: its inode and birth time are the log's generation (`readLog`'s `gen`),
 * which tells a reader at a byte offset of the last run's log to start over.
 *
 * The step runs in its own process group, and SIGINT, SIGTERM and SIGHUP sent to this process go
 * to that group: the whole step stops, and the run still finishes, with the signal's exit, instead
 * of leaving a step running under a dead CLI. ponytail: SIGKILL can't be caught; the run is then
 * `lost` (see `asSeen`) and the step may keep running until it ends.
 *
 * The step ends with its shell. A child it leaves behind (`server &`) that still holds the output
 * after LEFT_MS is stopped, group and all, and `left` says so.
 */
async function execToLog(
  cmd: string,
  cwd: string,
  file: string,
): Promise<{ exit: number; ms: number; left: boolean }> {
  const start = performance.now();
  mkdirSync(dirname(file), { recursive: true });
  rmSync(file, { force: true });
  const fd = openSync(file, 'w');
  // Every line is redacted (fixed-shape secrets, PII) before it reaches the disk; gitleaks
  // re-redacts the whole log once the step ends. ponytail: a secret only gitleaks knows can show
  // in the log until then.
  const clean = (line: string) => redactFast(logLine(line));
  let forward: ((sig: NodeJS.Signals) => void) | undefined;
  try {
    writeSync(fd, `${redactFast(`$ ${cmd}`)}\n`);
    // `exec 2>&1` first: stderr joins stdout in one pipe, so the log keeps the order of writes.
    const proc = Bun.spawn(['sh', '-c', `exec 2>&1\n${cmd}`], {
      windowsHide: true,
      cwd,
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
      detached: true,
    });
    forward = (sig) => {
      try {
        process.kill(-proc.pid, sig);
      } catch {
        // The group has already gone.
      }
    };
    for (const sig of FORWARDED) process.on(sig, forward);
    const decoder = new TextDecoder();
    let rest = '';
    let left = false;
    const out = proc.stdout.getReader();
    const signalGroup = forward;
    const ended = new AbortController();
    void proc.exited.then(async () => {
      const wait = async (ms: number) => {
        await Bun.sleep(ms);
        return !ended.signal.aborted;
      };
      if (!(await wait(LEFT_MS))) return;
      left = true;
      signalGroup('SIGTERM');
      if (!(await wait(LEFT_STOP_MS))) return;
      signalGroup('SIGKILL');
      // One that left the group keeps the pipe open: stop reading.
      if (await wait(LEFT_STOP_MS)) await out.cancel();
    });
    for (;;) {
      const { done, value } = await out.read();
      if (done) break;
      rest += decoder.decode(value, { stream: true });
      const lines = rest.split('\n');
      rest = lines.pop() ?? '';
      if (lines.length) writeSync(fd, `${lines.map(clean).join('\n')}\n`);
    }
    ended.abort();
    rest += decoder.decode();
    if (rest) writeSync(fd, `${clean(rest)}\n`);
    const code = await proc.exited;
    const signal = proc.signalCode ? constants.signals[proc.signalCode] : undefined;
    return {
      exit: signal ? SIGNAL_EXIT_BASE + signal : code,
      ms: Math.round(performance.now() - start),
      left,
    };
  } finally {
    if (forward) for (const sig of FORWARDED) process.off(sig, forward);
    closeSync(fd);
  }
}

/**
 * The `run` chain: runs step `step` of session.json (`sh -c`, in its repo, NO_COLOR=1
 * FORCE_COLOR=0) into the log pane `<n>-runs/<m>-<step>.log` (window `runs` made when missing),
 * redacted line by line, then pulls the failures out of the log, then guards what the agent will
 * read (the tail and the failure names, into the agent) after gitleaks re-redacts the whole log.
 * A held tail or failure list is replaced by a marker with code's label. A non-zero exit does not
 * stop the chain; the run is ✗ when the exit is not 0, or when the log shows an error all the same
 * (`bun test | tee log` exits as tee does). Output: RunOutput. `id`: the id a
 * detached run's parent already printed. `alone`: no other run of the session may run beside it
 * (a ladder's `integration!`), and while it runs no other starts; `parent`: the ladder it is a
 * rung of, which does not count, kept on the rung's record. Either way a clash is a BusyError
 * (exit 3), before anything runs; a repo whose folder is gone is refused there too, saying what to
 * do (checkout.ts `needFolders`). `re`: the page message it works on (see `begin` and `finish`),
 * checked before anything runs.
 */
export async function runStep(
  root: string,
  s: string,
  step: string,
  opts: {
    id?: string | undefined;
    alone?: boolean;
    parent?: string;
    re?: string | undefined;
  } = {},
): Promise<Run<RunOutput>> {
  const session = loadSession(root, s);
  const { def, repo } = stepOf(root, s, session, step);
  if (opts.re !== undefined) ackTarget(root, s, opts.re, ACK.WORKING);
  // The check and the record it reads go together, or two runs started at once both pass it.
  const { pane, begun } = inSession(root, s, () => {
    checkAlone(root, s, step, !!opts.alone, opts.parent);
    const slot = paneSlot(root, s, newWindow(root, s, RUNS_WINDOW).id, step, 'log');
    putPane(root, s, slot, ''); // the number is taken; execToLog makes the file anew
    return {
      pane: slot.path,
      begun: begin(root, s, opts.id ?? runId(), CHAIN.RUN, { step }, slot.path, {
        ...(opts.alone ? { alone: true } : {}),
        ...(opts.parent !== undefined ? { parent: opts.parent } : {}),
        ...(opts.re !== undefined ? { re: opts.re } : {}),
      }),
    };
  });
  const file = join(root, s, pane);
  const typed = pipe<{ step: string }>()
    .then('exec', async () => {
      try {
        const commit = commitAt(repo.path);
        return { ...(await execToLog(def.cmd, repo.path, file)), commit };
      } catch (err) {
        needFolders(root, s, session, [repo]); // it went since the check: say that, not Bun's ENOENT
        throw err;
      }
    })
    .then('failures', ({ exit, ms, left, commit }): Omit<RunOutput, 'guard'> => {
      const lines = readFileSync(file, 'utf8').split('\n').slice(1); // after the `$ cmd` line
      if (lines[lines.length - 1] === '') lines.pop();
      const log = lines.join('\n');
      const failures = extractFailures(log);
      const result = summarizeLog(log, exit, def.cmd);
      if (left) {
        result.text += ` · ${LEFT_NOTE}`;
        result.level = worst([result.level, LEVEL.WARNING]);
      }
      const tail = lines.slice(-TAIL_LINES);
      return { exit, ms, failures, result, tail, pane, ...(commit ? { commit } : {}) };
    })
    .then('guard', async (out, say): Promise<RunOutput> => {
      try {
        const all = await redactAll(readFileSync(file, 'utf8'), defaultDeps(root));
        if (Object.keys(all.redactions).length) writeAtomic(file, all.text);
      } catch (err) {
        // The guard below can't run either, so it holds the tail.
        say(
          `gitleaks did not read the log, so it may show a secret of a kind tw does not know: ${message(err)}`,
        );
      }
      const names = out.failures.map((f) => f.name);
      const guarded = await guard(root, s, 'in', 'run', [out.tail.join('\n'), names.join('\n')]);
      const [tail, failed] = guarded.results;
      const marker = (r: GuardResult | undefined) => `[held by the guard: ${heldLabel(r)}]`;
      const cleanNames = failed?.ok ? failed.text.split('\n') : [];
      return {
        ...out,
        tail: tail?.ok ? tail.text.split('\n') : [marker(tail)],
        failures: out.failures.map((f, i) => ({
          ...f,
          name: failed?.ok ? (cleanNames[i] ?? '[redacted]') : marker(failed),
        })),
        guard: {
          run: guarded.run,
          held: guarded.results.filter((r) => !r.ok).map(heldLabel),
        },
      };
    });
  return chained(root, s, CHAIN.RUN, { step }, pane, typed, {
    begun,
    post: (run) => {
      if (!run.output) return;
      const { exit, result } = run.output;
      if (exit !== 0 || result.level === LEVEL.ERROR || result.level === LEVEL.CRITICAL)
        run.ok = false;
    },
  });
}

/** The commit checked out in `dir`, short, and whether files differ from it; '' when git can't say. */
function commitAt(dir: string): string {
  const head = git(dir, ['rev-parse', `--short=${String(SHORT_SHA)}`, 'HEAD']);
  if (head.code !== 0) return '';
  const changed = git(dir, ['status', '--porcelain']).out.trim() !== '';
  return `${head.out.trim()}${changed ? ' + uncommitted changes' : ''}`;
}

/**
 * The session's records still saved as running, as the page and `tw wait` see them (`asSeen`):
 * `running` while their process is alive, else `lost`.
 */
function unfinishedRuns(root: string, s: string): Run[] {
  const dir = join(root, s, 'runs');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((f) => {
    if (!RUN_ID.test(f.replace(/\.json$/, '')) || !f.endsWith('.json')) return [];
    try {
      const run = loadRun(join(dir, f));
      return run.state === RUN_STATE.RUNNING ? [asSeen(run)] : [];
    } catch {
      return [];
    }
  });
}

/** The session's runs still running (their process alive), from their records. */
function runningRuns(root: string, s: string): Run[] {
  return unfinishedRuns(root, s).filter((r) => r.state === RUN_STATE.RUNNING);
}

const stepName = (run: Run): string => {
  const step = field(run.input, 'step');
  return typeof step === 'string' ? step : run.chain;
};

/**
 * What may not run beside what. A step runs once at a time (its log pane is one file). And the rule
 * of a step that runs alone (`integration!`: suites beside it can time out
 * its hooks): nothing starts while one runs, and it starts only when nothing else runs (its own
 * ladder aside). Read from the running records, so no lock file can go stale.
 */
function checkAlone(root: string, s: string, step: string, alone: boolean, parent?: string): void {
  const others = runningRuns(root, s).filter((r) => r.id !== parent);
  const same = others.find((r) => r.chain === CHAIN.RUN && stepName(r) === step);
  if (same)
    throw new BusyError(`${step} is running already (run ${same.id}); run it again when that ends`);
  const lone = others.find((r) => r.alone);
  if (lone)
    throw new BusyError(
      `${step} waits: ${stepName(lone)} runs alone (run ${lone.id}); run it again when that ends`,
    );
  if (alone && others.length) {
    const busy = others.map((r) => `${stepName(r)} (run ${r.id})`).join(', ');
    throw new BusyError(`${step} runs alone, but ${busy} still runs`);
  }
}

interface Rung {
  step: string;
  alone: boolean;
  /** Its own run, or null when it did not run (an earlier rung failed). */
  run: string | null;
  level: Result['level'] | null;
  text: string;
}

const RUNGS_SCHEMA = Joi.array().items(
  Joi.object<Rung>({
    step: TEXT.required(),
    alone: Joi.boolean().required(),
    run: TEXT.allow(null).required(),
    level: Joi.valid(...Object.values(LEVEL), null).required(),
    text: TEXT.required(),
  }),
);

/** A ladder run's rungs (`output.rungs`); none when the record holds no list of rungs. */
const rungsOf = (r: Run): Rung[] => shaped(field(r.output, 'rungs'), RUNGS_SCHEMA) ?? [];

const LEVEL_MARK: Readonly<Record<Result['level'], string>> = {
  success: '✓',
  warning: '▲',
  error: '✗',
  critical: '‼',
};

/** The MR's `| Rung | Command / check | Result |` table, from a ladder's rungs. */
function ladderTable(session: Session, rungs: Rung[]): string {
  const cell = (t: string) => t.replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const rows = rungs.map((r) => {
    const cmd = session.steps[r.step]?.cmd ?? '';
    const result = r.level ? `${LEVEL_MARK[r.level]} ${r.text}` : r.text;
    return `| ${r.step}${r.alone ? ' (alone)' : ''} | \`${cell(redactFast(cmd))}\` | ${cell(result)} |`;
  });
  return [...tableHead('Rung', 'Command / check', 'Result'), ...rows].join('\n');
}

/**
 * The `ladder` chain: runs the session's steps in this order, each as its own `run` (its card,
 * its log pane, its result), and stops at the first ✗ unless `keepGoing`; a step written `name!`
 * runs alone. Output: `{rungs: [{step, alone, run, level, text}], table}`, the table being the
 * whole ladder's (an MR shows only its repo's rungs, `mrDraft`). The ladder is ✓ when every rung
 * ran and passed. It is refused before the first rung when the folder of any rung's repo is gone
 * (`stepOf`). `re`: the page message it works on, acked by the ladder alone, never by its rungs
 * (see `begin` and `finish`).
 */
export async function ladder(
  root: string,
  s: string,
  specs: string[],
  o: {
    keepGoing?: boolean;
    id?: string | undefined;
    re?: string | undefined;
  } = {},
): Promise<Run> {
  const session = loadSession(root, s);
  if (!specs.length) throw new UsageError('ladder <s> <step>[!]…: name the steps in order');
  const rungs = specs.map((x) => ({
    step: x.replace(/!$/, ''),
    alone: x.endsWith('!'),
  }));
  for (const r of rungs) stepOf(root, s, session, r.step);
  if (o.re !== undefined) ackTarget(root, s, o.re, ACK.WORKING);
  const runs = newWindow(root, s, RUNS_WINDOW).id;
  const extra = o.re !== undefined ? { re: o.re } : {};
  const base = begin(root, s, o.id ?? runId(), CHAIN.LADDER, { rungs: specs }, runs, extra);
  const steps: Run['steps'] = [];
  const out: Rung[] = [];
  let stopped = false;
  for (const r of rungs) {
    if (stopped) {
      out.push({
        ...r,
        run: null,
        level: null,
        text: 'not run: an earlier rung failed',
      });
      continue;
    }
    const start = performance.now();
    let run: Run<RunOutput> | null = null;
    let note: string | undefined;
    try {
      run = await runStep(root, s, r.step, { alone: r.alone, parent: base.id });
    } catch (err) {
      note = message(err);
    }
    const result = run?.output?.result;
    const ok = run?.ok === true;
    const text = result?.text ?? note ?? 'failed';
    steps.push({
      name: r.step,
      ok,
      ms: Math.round(performance.now() - start),
      ...(ok ? {} : { note: text }),
    });
    out.push({
      ...r,
      run: run?.id ?? null,
      level: result?.level ?? (ok ? 'success' : 'error'),
      text,
    });
    if (!ok && !o.keepGoing) stopped = true;
  }
  const output = { rungs: out, table: ladderTable(session, out) };
  return finish(root, s, {
    ...base,
    steps,
    output,
    ok: out.every((r) => r.run !== null) && steps.every((x) => x.ok),
  });
}

/**
 * Step `step` of the session and the repo it runs in, whose folder is there (checkout.ts
 * `needFolders`); an unknown step is a usage error.
 */
function stepOf(
  root: string,
  s: string,
  session: Session,
  step: string,
): { def: StepDef; repo: Repo } {
  const def = Object.hasOwn(session.steps, step) ? session.steps[step] : undefined;
  if (!def) {
    const known = Object.keys(session.steps).join(', ') || 'none';
    throw new UsageError(`unknown step ${step} (steps: ${known})`);
  }
  const repo = session.repos.find((r) => r.name === def.repo);
  if (!repo) throw new Error(`step ${step} runs in repo ${def.repo}, which session ${s} lacks`);
  mayRun(root, s, session, step);
  needFolders(root, s, session, [repo]);
  return { def, repo };
}

/**
 * Starts `tw <argv…> --worker <id>` in the background (a detached process with its own log in
 * `runs/.<id>.worker.log`) and returns once the worker has saved its running record, so the id it
 * prints is already on the page. `tw wait <s> <id>` waits for the end.
 */
async function detach(root: string, s: string, argv: string[]): Promise<number> {
  const id = runId();
  const dir = join(root, s, 'runs');
  mkdirSync(dir, { recursive: true });
  const logFile = join(dir, `.${id}.worker.log`);
  const log = openSync(logFile, 'a');
  const child = Bun.spawn(
    [process.execPath, NO_ENV_FILE, import.meta.path, ...argv, '--worker', id],
    {
      windowsHide: true,
      // As the launcher `tw` does it.
      cwd: import.meta.dir,
      env: { ...process.env, TREE_WEB_ROOT: root, TW_FROM: process.cwd() },
      stdin: 'ignore',
      stdout: log,
      stderr: log,
      detached: true,
    },
  );
  closeSync(log);
  child.unref();
  const until = Date.now() + DETACH_WAIT_MS;
  while (Date.now() < until) {
    if (existsSync(runFile(root, s, id))) {
      const run = loadRun(runFile(root, s, id));
      console.log(
        JSON.stringify({
          id,
          chain: run.chain,
          state: run.state,
          pane: run.pane,
          pid: run.pid,
        }),
      );
      return 0;
    }
    if (child.exitCode !== null) break;
    await Bun.sleep(DETACH_POLL_MS);
  }
  const said = existsSync(logFile) ? readFileSync(logFile, 'utf8').trim() : '';
  console.error(
    said || `the worker did not start within ${String(DETACH_WAIT_MS / MS_PER_SECOND)} s`,
  );
  return 1;
}

/**
 * Waits for run `id` to end and returns it (`lost` when its process went away). With `minutes`,
 * returns the record still running after that long.
 */
export async function waitRun(root: string, s: string, id: string, minutes?: number): Promise<Run> {
  sessionDir(root, s);
  if (!RUN_ID.test(id))
    throw new UsageError(`run id ${JSON.stringify(id)} must match ${String(RUN_ID)}`);
  const file = runFile(root, s, id);
  const until = minutes === undefined ? Infinity : Date.now() + minutes * MS_PER_MINUTE;
  for (;;) {
    if (!existsSync(file)) throw new Error(`no run ${id} in session ${s}`);
    const run = asSeen(loadRun(file));
    if (run.state !== RUN_STATE.RUNNING || Date.now() >= until) return run;
    await Bun.sleep(WAIT_POLL_MS);
  }
}

// ---- the deploy chain (tw deploy) -------------------------------------------------------------

const DEPLOY_POLL_MS = 30_000;
/** A JSON object of strings (TREE_WEB_DEPLOY_URLS, `tw mr --uploads`). */
const STRING_MAP_SCHEMA = Joi.object<Record<string, string>>().pattern(Joi.string(), TEXT);

/**
 * The deploy's arguments checked (before anything runs, or detaches): the session and the URLs, and
 * that each app's repo has its folder, which the deploy fetches in (checkout.ts `needFolders`).
 */
function checkDeploy(
  root: string,
  s: string,
  wanted: { repo: string; target: string }[],
  minutes: number,
): { session: Session; urls: Record<string, string> } {
  const session = loadSession(root, s);
  if (!wanted.length) throw new UsageError('deploy <s> --app <repo>=<sha>…');
  // Each app's dev version URL, by its repo name; TREE_WEB_DEPLOY_URLS (JSON) wins, for tests.
  const urls: Record<string, string> = {
    ...readConfig(root).deploy,
    ...(process.env.TREE_WEB_DEPLOY_URLS
      ? mustShape(
          'TREE_WEB_DEPLOY_URLS',
          JSON.parse(process.env.TREE_WEB_DEPLOY_URLS),
          STRING_MAP_SCHEMA,
        )
      : {}),
  };
  for (const w of wanted) {
    if (!session.repos.some((r) => r.name === w.repo))
      throw new UsageError(`--app ${w.repo}: not a repo of session ${s}`);
    if (!urls[w.repo])
      throw new UsageError(
        `--app ${w.repo}: no dev version URL is set for it in this profile. Set it with: tw config set deploy.${w.repo} <url of a JSON whose "version" is the commit dev runs>`,
      );
    if (!SHA.test(w.target))
      throw new UsageError(`--app ${w.repo}=${w.target}: expected a commit sha`);
  }
  if (!(minutes > 0)) throw new UsageError(MINUTES_USAGE);
  const names = new Set(wanted.map((w) => w.repo));
  needFolders(
    root,
    s,
    session,
    session.repos.filter((r) => names.has(r.name)),
  );
  return { session, urls };
}

/**
 * The `deploy` chain (the user's deployment window): after the MR is merged, waits until dev runs
 * it. In window `deployment`, it fetches each app's repo and looks up each target there, then polls
 * each app's dev `/version` every 30 s (TREE_WEB_DEPLOY_POLL_MS) and logs what dev runs, into
 * `deployment/<n>-deploy.log`, until every app's answers settle on commits that contain its target,
 * one had it taken back, or `minutes` pass (deployed.ts). Output: `{apps: [{repo, target, deployed,
 * state, after_ms?}], result, pane}`; the result is success when every app is deployed (warning
 * when dev names too little of its commit), error when one is not, critical when one's last answer
 * named no commit. A
 * repo's folder that goes while it waits ends it ✗, saying what to do, instead of waiting on. The
 * dev check (screens, DOM checks) then goes into the same window (`tw shot … --when dev`). `re`:
 * the page message it works on, acked `working` at the start; a deploy never answers it itself.
 */
export async function deploy(
  root: string,
  s: string,
  wanted: { repo: string; target: string }[],
  o: { minutes: number; id?: string | undefined; re?: string | undefined },
): Promise<Run> {
  const { session, urls } = checkDeploy(root, s, wanted, o.minutes);
  if (o.re !== undefined) ackTarget(root, s, o.re, ACK.WORKING);
  const pollMs = Number(process.env.TREE_WEB_DEPLOY_POLL_MS ?? DEPLOY_POLL_MS);
  const w = newWindow(root, s, 'deployment');
  const slot = inSession(root, s, () => {
    const own = paneSlot(root, s, w.id, 'deploy', 'log');
    if (!existsSync(join(root, s, own.path))) putPane(root, s, own, ''); // the number is taken
    return own;
  });
  const file = join(root, s, slot.path);
  const stamp = () => new Date().toISOString().slice(ISO_AT.TIME, ISO_AT.SECOND_END);
  /** App `name`'s checkout, asked for before each git call: one that went meanwhile ends the deploy. */
  const folderOf = (name: string): string => {
    const repos = session.repos.filter((r) => r.name === name);
    try {
      needFolders(root, s, session, repos);
    } catch (err) {
      appendFileSync(file, `${stamp()} ${message(err)}\nSTOPPED\n`);
      throw err;
    }
    return repos[0]?.path ?? '.'; // checkDeploy refused an app that is no repo of the session
  };
  /** Each app's target as a whole commit id, once its repo is fetched. */
  const targets = new Map<string, string>();
  return chained(
    root,
    s,
    CHAIN.DEPLOY,
    { apps: wanted, minutes: o.minutes },
    slot.path,
    pipe<{ apps: typeof wanted; minutes: number }>()
      // Without the fetch, "dev runs a commit that contains the merge" can't be told apart from
      // a commit this checkout lacks; and a fetch that can't reach GitLab names the cause
      // (no VPN, no DNS) at once instead of after `--minutes` of a silent /version.
      .then('fetch', () => {
        // The log starts here, so a fetch that fails replaces the last deploy's log too.
        writeAtomic(
          file,
          `$ tw deploy ${wanted.map((x) => `${x.repo}=${x.target.slice(0, SHORT_SHA)}`).join(' ')}\n`,
        );
        for (const x of wanted) {
          const f = git(folderOf(x.repo), ['fetch', '-q', 'origin']);
          const said = f.err.trim().split('\n')[0] ?? '';
          const [id, other] = f.code === 0 ? commitsNamed(folderOf(x.repo), x.target) : [];
          if (id !== undefined && other === undefined) {
            targets.set(x.repo, id);
            continue;
          }
          const why =
            f.code !== 0
              ? `git fetch in ${x.repo}: ${said === '' ? `exit ${String(f.code)}` : said}`
              : id === undefined
                ? `${x.repo}=${x.target}: no commit of this repo, also after a fetch: give the merge's sha`
                : `${x.repo}=${x.target}: more than one commit begins with it: give more of the sha`;
          appendFileSync(file, `${stamp()} ${why}\n${f.code === 0 ? 'STOPPED' : 'FETCH FAILED'}\n`);
          throw new Error(why);
        }
        return null;
      })
      .then('wait', async () => {
        const { end, apps } = await waitDeployed(
          wanted.map((x) => ({
            repo: x.repo,
            target: targets.get(x.repo) ?? x.target,
            url: urls[x.repo] ?? '',
          })),
          {
            minutes: o.minutes,
            pollMs,
            folderOf,
            log: (line) => {
              appendFileSync(file, `${stamp()} ${line}\n`);
            },
          },
        );
        const parts = apps.map((x) => ({ tool: x.app.repo, level: x.level, text: x.text }));
        appendFileSync(file, `${end}\n`);
        const level = worst(parts.map((p) => p.level));
        return {
          apps: apps.map((x) => x.app),
          result: { level, text: parts.map((p) => p.text).join(' · '), parts },
          pane: slot.path,
        };
      }),
    {
      ...(o.id ? { id: o.id } : {}),
      ...(o.re !== undefined ? { extra: { re: o.re } } : {}),
      post: (run) => {
        if (run.ok && !run.output?.apps.every((x) => x.state === 'deployed')) run.ok = false;
      },
    },
  );
}

// ---- the MR description (tw mr) -------------------------------------------------------------

/** A part of the draft the agent still has to write; `--final` refuses a draft that has one. */
const TO_WRITE = '<!-- write:';
/** The window `tw mr` writes each MR text to, as pane `mr-<repo>`. */
const MR_WINDOW = 'ship';
const MR_PANE = 'mr-';
/** How much of a changed line an error repeats. */
const CHANGE_CHARS = 120;
/** A part the agent gave, trimmed; undefined when it gave none or only blanks. */
const given = (text: string | undefined) => (text?.trim() ? text.trim() : undefined);

/** Oldest first, by `started` (ms); a run without it (an older record) sorts first. */
const byStarted = (a: Run, b: Run): number => {
  const [x, y] = [a.started ?? '', b.started ?? ''];
  return x < y ? -1 : x > y ? 1 : 0;
};

/**
 * The finished runs, oldest first. An id names its second only (a random suffix after it), so the
 * order is by `started` (`byStarted`); the sort is stable, so ties and records from before
 * `started` keep the id order.
 */
function doneRuns(root: string, s: string): Run[] {
  const dir = join(root, s, 'runs');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json') && RUN_ID.test(f.slice(0, -'.json'.length)))
    .sort()
    .flatMap((f) => {
      try {
        const run = loadRun(join(dir, f));
        return run.state === RUN_STATE.DONE || (run.state === undefined && run.chain !== 'guard')
          ? [run]
          : [];
      } catch {
        return [];
      }
    })
    .sort(byStarted);
}

/**
 * `tw mr`: the MR description for `repo`, from the session, in tw's template: the What
 * (yours, `what`), the refs (`Closes #n` for this repo's issues, `Refs <group>/<project>#n` for another's,
 * the Jira keys of their titles when the profile's settings say where they link), the endpoint captures (`captures`), each of this repo's trees
 * resolved, the screenshots (`screens.json`), the test ladder (this repo's rungs of the newest
 * ladder that has any, else each of this repo's steps' last run, else "No step of this repo
 * ran."), the words around the code (`words`) and the follow-up (`followup`, else "None.").
 * A part still to write is a `<!-- write: … -->` line. Written as pane `mr-<repo>` in
 * window `ship` (guarded, like any pane). The draft shows the session's own images; `uploads`
 * (asset name → the markdown GitLab returned for its upload) makes the final text, which must have
 * nothing left to write, every image uploaded and no link that works only on this machine.
 *
 * `trees` (`<n>.<pane>`) and `screens` choose what goes in: once either is given, only what they
 * name does, and a named tree must be this repo's and validate. Without them every tree of this
 * repo goes in, and every screenshot only in a one-repo session: a screenshot records no repo, so
 * with two repos none goes in unless named; `screens_left_out` lists the ones left out. `ask` (with `uploads`) makes the
 * final from the draft that approval pinned instead of the live session: the approval must still
 * hold (`approvedPins`), and only the images change. The result's `file` is what to post. The
 * folder is needed only to read the trees' code, so one that is gone is read elsewhere
 * (`treeAscii`), or stops the draft before it is written.
 */
export async function mrDraft(
  root: string,
  s: string,
  repoName: string,
  o: {
    what?: string | undefined;
    words?: string | undefined;
    captures?: string | undefined;
    followup?: string | undefined;
    uploads?: Record<string, string> | undefined;
    trees?: string[] | undefined;
    screens?: string[] | undefined;
    ask?: string | undefined;
    /** The page's origin, which the approval's signature is checked against. */
    origin?: string | undefined;
  },
): Promise<MrText> {
  const session = loadSession(root, s);
  const repo = session.repos.find((r) => r.name === repoName);
  if (!repo) throw new UsageError(`mr <s> <repo>: ${repoName} is not a repo of session ${s}`);
  if (o.ask !== undefined) {
    if (!o.uploads) throw new UsageError('--ask <id> goes with --final --uploads <json>');
    const pins = await approvedPins(root, s, o.ask, o.origin ?? '');
    const pin = pins.find((p) => p.name === `${MR_PANE}${repoName}`);
    if (!pin)
      throw new UsageError(
        `ask ${o.ask} pinned no mr-${repoName} pane: ask again with --pin <n>.mr-${repoName}`,
      );
    const pinned = readFileSync(join(root, s, pin.file), 'utf8');
    const left = pinned.includes(TO_WRITE) ? [`its ${TO_WRITE} … --> lines (then ask again)`] : [];
    return writeMr(root, s, repo, pinned, {
      uploads: o.uploads,
      unwritten: left,
      approved: true,
    });
  }
  const { short } = wordsOf(repo);
  const chosen = o.trees !== undefined || o.screens !== undefined;
  const issues = session.issues ?? [{ ...session.issue, title: session.title }];
  /** Another repo's issue, named so that it is found from this repo's project. */
  const refOf = (i: { iid: number; url: string }) => {
    const project = projectOf(i.url);
    if (project === repo.web) return `#${String(i.iid)}`;
    const [its, own] = [new URL(project), new URL(repo.web)];
    return its.host === own.host ? `${its.pathname.slice(1)}#${String(i.iid)}` : i.url;
  };
  const mine = issues.filter((i) => i.repo === repoName).map((i) => `#${String(i.iid)}`);
  const theirs = issues.filter((i) => i.repo !== repoName).map(refOf);
  const jira = jiraOf(readConfig(root));
  const keys = jira
    ? [...new Set(issues.flatMap((i) => i.title.match(new RegExp(jiraPattern(jira), 'g')) ?? []))]
    : [];
  const refs = [
    // GitHub closes only the issue right after the word.
    ...(mine.length
      ? [`Closes ${mine.join(hostKind(repo) === HOST.GITHUB ? ', closes ' : ', ')}`]
      : []),
    ...(theirs.length ? [`Refs ${theirs.join(', ')}`] : []),
    ...(jira && keys.length
      ? [`Jira: ${keys.map((k) => `[${k}](${jiraUrl(jira, k)})`).join(', ')}`]
      : []),
  ].join(' · ');
  const parts = [
    '## What',
    given(o.what) ??
      `${TO_WRITE} what was wrong for the user (expected vs actual), what changed and why; the decision source; cross-repo: the other ${short} and the merge order -->`,
    refs,
    '## Endpoint changes: request and response, before vs after',
    given(o.captures) ??
      `${TO_WRITE} each changed endpoint's request and response before and after, one <details> per call; or "None: no endpoint changed." -->`,
  ];
  const trees = chosen
    ? (o.trees ?? []).map((ref) => {
        const p = localPane(root, s, ref, '--tree');
        if (p.kind !== PANE_KIND.TREE)
          throw new UsageError(`--tree ${ref}: ${p.path} is not a tree`);
        return { ref, p };
      })
    : windowDirs(root, s).flatMap((w) =>
        panesOf(root, s, w.id)
          .filter((p) => p.kind === PANE_KIND.TREE)
          .map((p) => ({ ref: undefined, p })),
      );
  const elsewhere = new Set<string>();
  for (const { ref, p } of trees) {
    const raw: unknown = JSON.parse(readFileSync(join(root, s, p.path), 'utf8'));
    const repo = field(raw, 'repo');
    if (repo !== repoName) {
      if (ref) throw new UsageError(`--tree ${ref}: a tree of ${String(repo)}, not ${repoName}`);
      continue;
    }
    const r = treeAscii(root, s, p.path);
    for (const line of r.elsewhere) elsewhere.add(line);
    if (!r.ok && ref)
      throw new UsageError(`--tree ${ref}: does not validate:\n${r.problems.join('\n')}`);
    // It validated just now (r.ok), so it has a tree's shape.
    const tree = shaped(raw, treeSchema);
    if (r.ok && tree)
      parts.push(
        `## ${tree.kind === 'ui' ? 'UI tree' : 'Request flow'} (resolved): ${tree.title}`,
        `\`\`\`text\n${r.ascii}\n\`\`\``,
      );
  }
  const allShots = loadShots(root, s);
  const unknown = (o.screens ?? []).filter((x) => !allShots.some((y) => y.screen === x));
  if (unknown.length)
    throw new UsageError(
      `--screen ${unknown.join(', ')}: no such screen (screens: ${
        [...new Set(allShots.map((x) => x.screen))].join(', ') || 'none'
      })`,
    );
  // A screenshot records no repo: with two repos none goes in unless --screen names it.
  const shots = chosen
    ? allShots.filter((x) => o.screens?.includes(x.screen))
    : session.repos.length > 1
      ? []
      : allShots;
  const leftOut = [...new Set(allShots.filter((x) => !shots.includes(x)).map((x) => x.screen))];
  const img = (x: Shot | undefined) => shotImage(s, x);
  const pairs = shots.filter((x) => x.when !== SHOT_WHEN.DEV);
  if (pairs.length) {
    parts.push('## Screenshots');
    for (const screen of [...new Set(pairs.map((x) => x.screen))]) {
      const rows = pairs.filter((x) => x.screen === screen);
      parts.push(`**${screen}**`, beforeAfter(rows, img));
    }
  }
  const dev = shots.filter((x) => x.when === SHOT_WHEN.DEV);
  if (dev.length) {
    parts.push(
      '## After deploy (dev)',
      [
        ...tableHead('Screen', 'Role', 'On dev', 'Note'),
        ...dev.map((x) => `| ${x.screen} | ${x.role} | ${img(x)} | ${x.note ?? ''} |`),
      ].join('\n'),
    );
  }
  // This repo's rungs of the newest ladder that has any, each as its latest run since that ladder
  // began left it (it may have run again alone), else each of its steps' last run.
  const runs = doneRuns(root, s);
  const own = (step: string) => session.steps[step]?.repo === repoName;
  const lastOwn = runs.findLast(
    (r) => r.chain === CHAIN.LADDER && rungsOf(r).some((g) => own(g.step)),
  );
  const latest = new Map<string, Run>();
  const since = lastOwn?.started ?? '';
  for (const r of runs.filter((x) => (x.started ?? '') >= since)) {
    const step = stepName(r);
    if (r.chain === CHAIN.RUN && own(step)) latest.set(step, r);
  }
  const asRung = (step: string, r: Run): Rung => {
    const result = resultOf(r);
    const commit = field(r.output, 'commit');
    const when = r.ended ?? r.started;
    const at = when ? `${when.slice(0, ISO_AT.MINUTE_END).replace('T', ' ')} UTC` : '';
    const seen = [typeof commit === 'string' ? commit : '', at].filter(Boolean).join(', ');
    return {
      step,
      alone: !!r.alone,
      run: r.id,
      level: result.level ?? (r.ok ? 'success' : 'error'),
      text: `${result.text ?? ''}${seen ? ` (${seen})` : ''}`,
    };
  };
  const rungs = lastOwn
    ? rungsOf(lastOwn)
        .filter((g) => own(g.step))
        .map((g) => {
          const r = latest.get(g.step);
          return r ? { ...asRung(g.step, r), alone: g.alone } : g;
        })
    : [...latest].map(([step, r]) => asRung(step, r));
  const table = rungs.length ? ladderTable(session, rungs) : 'No step of this repo ran.';
  parts.push(
    '## Test ladder',
    table,
    '## Words around the code',
    given(o.words) ??
      `${TO_WRITE} the comments, API contract text, tests and docs changed; "needs decision" items -->`,
    `## Follow-up (not in this ${short})`,
    given(o.followup) ?? 'None.',
  );
  const unwritten = [
    ...(o.what?.trim() ? [] : ['--what']),
    ...(o.captures?.trim() ? [] : ['--captures (or a file saying no endpoint changed)']),
    ...(o.words?.trim() ? [] : ['--words']),
  ];
  const text = `${parts.filter(Boolean).join('\n\n')}\n`;
  const out = await writeMr(root, s, repo, text, { uploads: o.uploads, unwritten });
  return {
    ...out,
    screens_left_out: leftOut,
    ...(elsewhere.size ? { elsewhere: [...elsewhere] } : {}),
  };
}

interface MrText {
  pane: string;
  /** The pane's file: what the agent posts. */
  file: string;
  text: string;
  assets: { name: string; path: string }[];
  /** A final's: how its request is recorded once it is open. */
  next?: string;
  /** A draft's links that work only on this machine (`line <n>: <link>`): the final refuses them. */
  local_links?: string[];
  /** The session's screens this text left out (unnamed, or two repos): a draft built from the session. */
  screens_left_out?: string[];
  /** The repos whose trees were read in another checkout, their folder being gone (`treeAscii`). */
  elsewhere?: string[];
}

/**
 * Throws what keeps `draft` from being a final text for `repo`'s host: an image not uploaded, a part
 * still to write, or a link that works only on this machine.
 */
function checkFinal(
  repo: Repo,
  draft: string,
  uploads: Record<string, string>,
  unwritten: readonly string[] = [],
): void {
  const wrong = wrongUpload(draft, uploads);
  if (wrong !== null) throw new UsageError(wrong);
  const missing = imagesIn(draft).filter((x) => !Object.hasOwn(uploads, x));
  if (missing.length) {
    const how =
      hostKind(repo) === HOST.GITHUB
        ? 'GitHub has no command for it: the user drops each into a comment box there, posts nothing, and copies the markdown it makes; map name → that. Or draft without them: name what goes in with --tree and --screen'
        : 'upload each to the GitLab project, then map name → the markdown it returned';
    throw new Error(`not uploaded yet: ${missing.join(', ')} (${how})`);
  }
  if (unwritten.length)
    throw new Error(`the draft still has parts to write: ${unwritten.join(', ')}`);
  const local = localLinks(draft);
  if (local.length)
    throw new Error(
      `the text has links that work only on this machine: ${local.join(', ')}. Take them out of the draft, or write them as code`,
    );
}

/**
 * `tw mr <s> <repo> --opened <url>`: the request the session opened, read once from its host and
 * kept in session.json, so the server can say when it is merged and a bare `!n` has a repo.
 */
export async function openedRequest(root: string, s: string, repoName: string, url: string) {
  const repo = loadSession(root, s).repos.find((r) => r.name === repoName);
  if (!repo) throw new UsageError(`mr <s> <repo>: ${repoName} is not a repo of session ${s}`);
  const n = numberIn(repo, 'request', url);
  if (n === null)
    throw new UsageError(`--opened ${url}: expected ${repoUrl(repo, 'request', '<n>')}`);
  const now = await hostOf(repo).request(n);
  keepRequest(root, s, repoName, now);
  return { opened: repoUrl(repo, 'request', n), state: now.state };
}

/** Keeps a request as its host has it now; whether this is the news that it was merged. */
function keepRequest(root: string, s: string, repo: string, now: MergeRequest): boolean {
  return inSession(root, s, () => {
    const session = loadSession(root, s);
    const list = session.requests ?? [];
    const next = withRequest(list, repo, now);
    if (next === list) return false;
    writeAtomic(sessionFile(root, s), json({ ...session, requests: next }));
    return list.length === next.length && now.state === REQUEST_STATE.MERGED;
  });
}

/**
 * Writes an MR text as pane `mr-<repo>` of window `ship`. With `uploads` it is the final: the
 * guarded text with its images swapped for their uploads (mrtext.ts), refused while anything is
 * `unwritten` or a link works only on this machine. `approved`: the text is the one the user
 * approved, so the guard may change nothing in it either. A refused one leaves the pane as it was.
 */
async function writeMr(
  root: string,
  s: string,
  repo: Repo,
  draft: string,
  o: { uploads: Record<string, string> | undefined; unwritten: string[]; approved?: boolean },
): Promise<MrText> {
  const { uploads, unwritten } = o;
  if (uploads) checkFinal(repo, draft, uploads, unwritten);
  const w = newWindow(root, s, MR_WINDOW);
  const finish = (clean: string): string => {
    const change = o.approved ? firstChange(draft, clean) : null;
    if (change)
      throw new Error(
        `line ${String(change.line)} of the approved text would change (${JSON.stringify(clip(change.now, CHANGE_CHARS))}): the guard redacts something it let through before. Nothing was written; draft and ask again`,
      );
    return uploads ? swapImages(clean, uploads) : clean;
  };
  const name = `${MR_PANE}${repo.name}`;
  const res = await splitWindow(root, s, w.n, name, PANE_KIND.MD, draft, finish);
  const file = join(root, s, res.pane);
  const text = readFileSync(file, 'utf8');
  const local = localLinks(text);
  return {
    pane: res.pane,
    file,
    text,
    ...(uploads
      ? {
          next: `once it is open: tw mr ${s} ${repo.name} --opened ${repoUrl(repo, 'request', '<n>')}`,
        }
      : {}),
    assets: imagesIn(draft).map((x) => ({ name: x, path: join(root, s, 'assets', x) })),
    ...(local.length ? { local_links: local } : {}),
  };
}

// ---- summaries and chat lines ---------------------------------------------------------------

/**
 * Attaches (or replaces) the agent's summary on a run and announces it in the chat. The summary
 * goes out to the page, so it is guarded: written redacted, or not at all when held (this throws).
 * `re` names the page message it answers, which the page then shows as answered.
 */
export async function summarize(
  root: string,
  s: string,
  id: string,
  text: string,
  re?: string,
): Promise<Run> {
  sessionDir(root, s);
  if (!RUN_ID.test(id))
    throw new UsageError(`run id ${JSON.stringify(id)} must match ${String(RUN_ID)}`);
  if (!text.trim()) throw new UsageError('the summary is empty');
  const file = runFile(root, s, id);
  if (!existsSync(file)) throw new Error(`no run ${id} in session ${s}`);
  if (re !== undefined) pageLine(root, s, re);
  const clean = passedOut(await guard(root, s, 'out', 'summarize', [text.trim()]));
  const run = inSession(root, s, () => {
    const now = loadRun(file);
    now.summary = { text: clean, ts: new Date().toISOString() };
    writeAtomic(file, json(now));
    return now;
  });
  chat(root, s, { from: 'claude', kind: 'summary', run: id, ...(re ? { re } : {}) });
  return run;
}

/**
 * A chat line from Claude (markdown on the page), not tied to a run, guarded like a summary;
 * returns its `ts`. `re` names the page message it answers.
 */
export async function send(root: string, s: string, text: string, re?: string): Promise<string> {
  sessionDir(root, s);
  if (!text.trim()) throw new UsageError('the message is empty');
  if (re !== undefined) pageLine(root, s, re);
  const guarded = await guard(root, s, 'out', 'send', [text.trim()]);
  const clean = passedOut(guarded);
  return chat(root, s, {
    from: 'claude',
    kind: 'text',
    text: clean,
    guard: guarded.run,
    ...(re ? { re } : {}),
  });
}

/** How far Claude is with a page message (wire.ts `ACK`, which page.ts shares). */
export { ACK };
/** The states `tw ack` writes. */
const ACK_STATES = [ACK.RECEIVED, ACK.WORKING, ACK.DONE] as const;
type AckState = (typeof ACK_STATES)[number];

/**
 * `tw ack`: a `claude:ack` line about page message `id`. `working` only for a message Claude acts
 * on: never a script's line or a held one (the agent only reports those; see `ackTarget`). The
 * note goes out to the page, so it is guarded like a chat line. Returns the line's `ts`.
 */
export async function ack(
  root: string,
  s: string,
  id: string,
  state: string,
  note?: string,
): Promise<string> {
  sessionDir(root, s);
  if (!isOneOf(ACK_STATES, state))
    throw new UsageError(`the state is one of ${ACK_STATES.join(', ')}`);
  ackTarget(root, s, id, state);
  let clean: string | undefined;
  const text = note?.trim();
  if (text) {
    if (/[\n\r]/.test(text) || text.length > NOTE_CHARS)
      throw new UsageError(`--note: one line, at most ${String(NOTE_CHARS)} characters`);
    clean = passedOut(await guard(root, s, 'out', 'ack', [text]));
  }
  return chat(root, s, {
    from: FROM.CLAUDE,
    kind: CHAT_KIND.ACK,
    re: id,
    state,
    ...(clean ? { note: clean } : {}),
  });
}

/**
 * `tw progress`: sets each of `words` (an item's text or number) to `status`, a new one last, and
 * says where the list stands. What it does not hold yet goes through the guard first; an item
 * already there needs no judge, so its number is the quick way to change it.
 */
export async function setProgress(
  root: string,
  s: string,
  words: string[],
  status: string,
  note?: string,
): Promise<string> {
  sessionDir(root, s);
  if (!words.length || !isOneOf(PROGRESS_WORDS, status)) throw new UsageError(helpText('progress'));
  if (note !== undefined && words.length > 1) throw new UsageError('--note is for one item');
  const items = readProgress(root, s);
  const known = words.map((w) => findItem(items, w));
  const texts = [...words.filter((_, i) => !known[i]), ...(note?.trim() ? [note] : [])].map((t) =>
    t.trim(),
  );
  if (texts.some((t) => !t || /[\n\r]/.test(t) || t.length > NOTE_CHARS))
    throw new UsageError(
      `an item and its note: one line each, at most ${String(NOTE_CHARS)} characters`,
    );
  if (status === PROGRESS_DROP && texts.length)
    throw new UsageError(`no item ${JSON.stringify(texts[0])}: tw progress ${s} lists them`);
  const guarded = texts.length ? await guard(root, s, 'out', 'progress', texts) : undefined;
  const clean = texts.map((_, i) => {
    const r = guarded?.results[i];
    return passedOut({ run: guarded?.run ?? '', results: r ? [r] : [] });
  });
  const cleanNote = note?.trim() ? clean.pop() : note?.trim();
  // An item by its text: another tw may have changed the list, and so the numbers, meanwhile.
  const named = known.map((x) => x?.item ?? clean.shift() ?? '');
  return inSession(root, s, () => {
    const next = named.reduce(
      (list, item) => withItem(list, item, { status, note: cleanNote }),
      readProgress(root, s),
    );
    writeAtomic(join(root, s, PROGRESS_FILE), json(next));
    return progressLine(next);
  });
}

// ---- screenshots (tw shot) ------------------------------------------------------------------

export const SHOT_WHEN = {
  BEFORE: 'before',
  AFTER: 'after',
  DEV: 'dev',
} as const;
const SHOT_WHENS = [SHOT_WHEN.BEFORE, SHOT_WHEN.AFTER, SHOT_WHEN.DEV] as const;
type ShotWhen = (typeof SHOT_WHEN)[keyof typeof SHOT_WHEN];

/** One screenshot of `<s>/screens.json`. */
interface Shot {
  screen: string;
  role: string;
  when: ShotWhen;
  /** Its session image. */
  asset: string;
  note?: string;
  ts: string;
}

const SHOTS_SCHEMA = Joi.array().items(
  Joi.object<Shot>({
    screen: TEXT.required(),
    role: TEXT.required(),
    when: Joi.valid(...SHOT_WHENS).required(),
    asset: TEXT.required(),
    note: TEXT,
    ts: TEXT.required(),
  }),
);

/** The session's screenshots (screens.json; none before the first); a throw on a bad shape. */
function loadShots(root: string, s: string): Shot[] {
  const file = screensFile(root, s);
  return existsSync(file)
    ? mustShape(file, JSON.parse(readFileSync(file, 'utf8')), SHOTS_SCHEMA)
    : [];
}

/** A screen or role name: one line, no table pipe, at most 80 characters. */
const LABEL = /^[^\n\r|]{1,80}$/;

/** A screenshot as a markdown image, or a dash for none. */
const shotImage = (s: string, x: Shot | undefined): string =>
  x ? `![${altText(`${x.screen} · ${x.role} · ${x.when}`)}](${assetUrl(s, x.asset)})` : '—';

/** One screen's table, a row per role, before | after: in the screens pane and the MR. */
function beforeAfter(rows: Shot[], img: (x: Shot | undefined) => string): string {
  const roles = [...new Set(rows.map((x) => x.role))];
  const find = (role: string, when: ShotWhen) =>
    rows.find((x) => x.role === role && x.when === when);
  return [
    ...tableHead('Role', 'Before', 'After'),
    ...roles.map((r) => `| ${r} | ${img(find(r, 'before'))} | ${img(find(r, 'after'))} |`),
  ].join('\n');
}

/** The screens pane: one table per screen, a row per role, before | after. */
function screensMarkdown(s: string, shots: Shot[]): string {
  const img = (x: Shot | undefined) => shotImage(s, x);
  const parts = ['# Screens', 'Before and after, per role. An image opens full size.'];
  for (const screen of [...new Set(shots.map((x) => x.screen))]) {
    const rows = shots.filter((x) => x.screen === screen);
    parts.push(`## ${screen}`, beforeAfter(rows, img));
    const notes = rows.filter((x) => x.note).map((x) => `- ${x.role}, ${x.when}: ${x.note ?? ''}`);
    if (notes.length) parts.push(notes.join('\n'));
  }
  return `${parts.join('\n\n')}\n`;
}

/** The deployment window's dev check: the screenshots taken on dev, with their notes. */
function devCheckMarkdown(s: string, shots: Shot[]): string {
  const rows = shots.map(
    (x) => `| ${x.screen} | ${x.role} | ${shotImage(s, x)} | ${x.note ?? ''} |`,
  );
  return `# Dev check\n\n${tableHead('Screen', 'Role', 'On dev', 'Note').join('\n')}\n${rows.join('\n')}\n`;
}

/**
 * `tw shot`: keeps a screenshot as a session image (`smallerShot`) and lists it in `<s>/screens.json` (one per
 * screen, role and moment; a new one replaces the old), then writes the pane that shows them: the
 * `screens` window's before | after tables, or for `dev` the `deployment` window's dev check.
 * The labels and the note are the agent's text going out, so the pane is guarded like any.
 */
export async function shot(
  root: string,
  s: string,
  file: string,
  o: { screen: string; role: string; when: string; note?: string | undefined },
): Promise<{ asset: string; pane: string; shots: number }> {
  loadSession(root, s);
  if (!LABEL.test(o.screen) || !LABEL.test(o.role))
    throw new UsageError('--screen and --role: one line each, no |, at most 80 characters');
  const { when } = o;
  if (!isOneOf(SHOT_WHENS, when)) throw new UsageError(`--when is one of ${SHOT_WHENS.join(', ')}`);
  if (o.note !== undefined && !/^[^\n\r|]{1,300}$/.test(o.note))
    throw new UsageError('--note: one line, no |, at most 300 characters');
  if (!existsSync(file)) throw new UsageError(`no file ${file}`);
  const asset = putAsset(root, s, await smallerShot(readFileSync(file)));
  const listFile = screensFile(root, s);
  const dev = when === SHOT_WHEN.DEV;
  const w = newWindow(root, s, dev ? 'deployment' : 'screens');
  for (;;) {
    const list = loadShots(root, s);
    const next: Shot[] = [
      ...list.filter((x) => !(x.screen === o.screen && x.role === o.role && x.when === when)),
      {
        screen: o.screen,
        role: o.role,
        when,
        asset,
        ...(o.note ? { note: o.note } : {}),
        ts: new Date().toISOString(),
      },
    ];
    const md = dev
      ? devCheckMarkdown(
          s,
          next.filter((x) => x.when === SHOT_WHEN.DEV),
        )
      : screensMarkdown(
          s,
          next.filter((x) => x.when !== SHOT_WHEN.DEV),
        );
    const res = await splitWindow(root, s, w.n, dev ? 'dev-check' : 'screens', 'md', md);
    // The guard read the pane meanwhile. With another shot listed since, the pane lacks it: again.
    const listed = inSession(root, s, () => {
      if (json(loadShots(root, s)) !== json(list)) return false;
      writeAtomic(listFile, json(next));
      return true;
    });
    if (listed) return { asset, pane: res.pane, shots: next.length };
  }
}

// ---- approvals (tw ask) ---------------------------------------------------------------------

const ASK_ACTION = {
  PUSH: 'push',
  MR: 'mr',
  COMMENT: 'comment',
  CLOSE: 'close',
  OTHER: 'other',
  /** The commands a resume brought may run: only `tw step confirm --bell` asks this. */
  STEPS: 'steps',
} as const;
type AskAction = (typeof ASK_ACTION)[keyof typeof ASK_ACTION];
const ASK_ACTIONS: readonly AskAction[] = Object.values(ASK_ACTION);
/** An action an older version asked for: its records still load, and nothing asks it any more. */
const OLD_ASK_ACTION = 'watch';
export type AskState = (typeof ASK_STATE)[keyof typeof ASK_STATE];

/** `<s>/asks/<id>.json`: one request for the user's approval of an outward action. */
interface AskRecord {
  id: string;
  action: AskAction;
  title: string;
  /** What will happen, in markdown: the MR text, the comment body, the branch and its commits. */
  detail: string;
  created: string;
  expires: string;
  /** Random, base64url: what makes this ask's signature its own (`signedText`). */
  challenge: string;
  state: AskState;
  /** Set on approval: the page's signed assertion, and the passkey that made it. */
  assertion?: Assertion;
  credential?: string;
  answered_at?: string;
  /** Who answered: the page (approve or decline) or the terminal (`tw ask --cancel`). */
  by?: 'page' | 'terminal';
  /** The paired device it was answered on (a phone's page), when it was. */
  device?: DeviceRef;
  /** The panes the approval covers, each as it was when asked (a write-once copy). */
  pins?: Pin[];
  /**
   * The ids of the passkeys `tw ask` read when it asked (its snapshot), so the server refuses a
   * device's key set up since, as `tw ask` will (`trustedPasskey`). A list, not a time: a key set
   * up in the same millisecond, or while the pins were guarded, is still not in it. `tw ask`
   * checks against its own copy in memory; this one only keeps the page from saying approved.
   */
  passkeys?: string[];
  /** Each session repo's commit when asked, by name: Ask again needs the same (`whyNotAgain`). */
  commits?: Record<string, string>;
  /** What `tw do` carries out once approved (actions.ts); signed, and shown at the detail's end. */
  do?: Action[];
  /** How far `tw do` is with each of them. */
  did?: Record<string, Did>;
}

/**
 * A pane pinned to an approval: copied write-once to `file` (relative to the session) when asked,
 * after the guard read all of it. An approval counts only while every copy still hashes to
 * `sha256`, and the agent posts the copies, never the live panes.
 */
interface Pin {
  /** `<window n>.<pane>`, as given to `--pin`. */
  pane: string;
  name: string;
  /** The pane's path when it was pinned. */
  path: string;
  sha256: string;
  file: string;
}

/** An ask record's shape, checked on every read (`loadAsk`). */
const ASK_SCHEMA = Joi.object<AskRecord>({
  id: TEXT.required(),
  action: Joi.valid(...ASK_ACTIONS, OLD_ASK_ACTION).required(),
  title: TEXT.required(),
  detail: TEXT.required(),
  created: TEXT.required(),
  expires: TEXT.required(),
  challenge: TEXT.required(),
  state: Joi.valid(...Object.values(ASK_STATE)).required(),
  assertion: ASSERTION_SCHEMA,
  credential: TEXT,
  answered_at: TEXT,
  by: Joi.valid('page', 'terminal'),
  do: ACTIONS_SCHEMA,
  did: Joi.object(),
  pins: Joi.array().items(
    Joi.object<Pin>({
      pane: TEXT.required(),
      name: TEXT.required(),
      path: TEXT.required(),
      sha256: TEXT.required(),
      file: TEXT.required(),
    }),
  ),
  commits: Joi.object().pattern(Joi.string(), TEXT),
});

/** The ask record in `file`; a throw names the file when it is not an ask's shape. */
const loadAsk = (file: string): AskRecord =>
  mustShape(file, JSON.parse(readFileSync(file, 'utf8')), ASK_SCHEMA);

export interface AskResult {
  ask: string;
  action: AskAction;
  answer: 'approve' | 'decline' | 'expired' | 'cancelled' | 'invalid';
  ts: string;
  /** On approve: what proved it, and which passkey. */
  proof?: 'passkey';
  credential?: string;
  /** On approve on a paired phone: which one (its passkey's device, as `tw ask` read it). */
  device?: DeviceRef;
  /** On approve: the pinned copies to post, by their absolute path. */
  pins?: { pane: string; file: string; sha256: string }[];
  /** On invalid: why the signature in the record does not hold. */
  reason?: string;
}

const askFile = (root: string, s: string, id: string) => join(root, s, 'asks', `${id}.json`);
/** An approval's state as the page shows it: a pending one past its expiry is expired. */
const askState = (a: AskRecord, now = Date.now()): AskState =>
  a.state === ASK_STATE.PENDING && now > Date.parse(a.expires) ? ASK_STATE.EXPIRED : a.state;
const passkeysFile = (root: string) => join(root, 'passkeys.json');

/**
 * One entry of `<root>/passkeys.json`: at most one for the local page (no `device`) and one per
 * paired device, each set up where it signs.
 */
export interface StoredPasskey extends Passkey {
  /** Its relying party: `localhost` for the local page's, the LAN host name for a device's. */
  rp_id: string;
  /**
   * Where it was set up: `http://localhost:<port>`, or `https://<host>:<lan port>` for a device's
   * (what its approvals are checked against). A file from before paired phones has none.
   */
  origin?: string;
  /** The paired device it belongs to (`Device.id`); none for the local page's. */
  device?: string;
}

/** One entry of `passkeys.json` as read: a file from before paired phones has no `rp_id` (`loadPasskeys` fills it). */
const STORED_PASSKEY_SCHEMA = Joi.object<Omit<StoredPasskey, 'rp_id'> & { rp_id?: string }>({
  ...PASSKEY_KEYS,
  rp_id: TEXT,
  origin: TEXT,
  device: TEXT,
});

/** A paired device as a chat line, an ask record and `tw ask` name it. */
interface DeviceRef {
  id: string;
  name: string;
}

/**
 * Every registered passkey. A file from before paired phones (one key, no RP ID) reads as the local page's:
 * `rp_id` localhost, no device.
 */
function loadPasskeys(root: string): StoredPasskey[] {
  const file = passkeysFile(root);
  if (!existsSync(file)) return [];
  const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
  // An entry of another shape is left out, as before the schema.
  return (Array.isArray(raw) ? raw : [raw]).flatMap((k: unknown) => {
    const key = shaped(k, STORED_PASSKEY_SCHEMA);
    return key ? [{ ...key, rp_id: key.rp_id ?? RP_ID }] : [];
  });
}

/** The local page's passkey, or with `device` that paired device's; null when none is set up. */
export function loadPasskey(root: string, device?: string): StoredPasskey | null {
  return loadPasskeys(root).find((k) => k.device === device) ?? null;
}

/** Writes the passkeys (0600), or removes the file when none is left. Under `withPhoneLock`. */
function writePasskeys(root: string, list: readonly StoredPasskey[]): void {
  if (list.length) writeAtomic(passkeysFile(root), json(list), OWNER_ONLY);
  else rmSync(passkeysFile(root), { force: true });
}

/**
 * What an approval signed with `key` must say: the key's RP ID and an origin, the local page's
 * as it is now (`pageOrigin`: a passkey is bound to its RP ID, not a port, and TREE_WEB_PORT may
 * change) for the local page's key, and the one it was set up on for a device's.
 */
function expectedFor(key: StoredPasskey, challenge: string, pageOrigin: string): Expected {
  return {
    challenge,
    origin: key.device === undefined ? pageOrigin : (key.origin ?? ''),
    rpId: key.rp_id,
  };
}

/**
 * The passkey an approval names (`id`, its assertion's), as `tw ask` trusts it: the one in
 * `snapshot` (the file when it asked); or, only where the local page had no key when it asked, the
 * local page's key set up since (trust on first use, as before phone mode). A device's key must be
 * in the snapshot: otherwise a process that can write the root could pair a device during the ask
 * and approve with a key of its own. Null for any other, such as a key put in place of one.
 */
function trustedPasskey(
  snapshot: readonly StoredPasskey[],
  now: readonly StoredPasskey[],
  id: string,
): StoredPasskey | null {
  const kept = snapshot.find((k) => k.id === id);
  if (kept) return kept;
  const late = now.find((k) => k.id === id);
  const firstLocal = late?.device === undefined && !snapshot.some((k) => k.device === undefined);
  return late && firstLocal ? late : null;
}

/** The device a passkey belongs to, named as `devices.json` names it now (else `device`). */
function deviceOfKey(root: string, key: StoredPasskey): DeviceRef | null {
  if (key.device === undefined) return null;
  const d = loadDevices(root).find((x) => x.id === key.device);
  return { id: key.device, name: d?.name ?? UNKNOWN_DEVICE };
}
const ASK_POLL_MS = 500;
/** What the judge reads in one go (guard.ts JUDGE_CHARS); a longer text belongs in a pinned pane. */
const MAX_DETAIL = JUDGE_CHARS;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/**
 * What an approval of ask `id` in session `s` signs: SHA-256 over all the user is shown (action,
 * title, detail, expiry, the pinned copies' hashes), where it was asked, and the record's random
 * `challenge`. The server, `tw ask` and `approvedPins` each work it out from the record they hold,
 * so a signature holds for no other text, ask or session.
 */
export function signedText(s: string, id: string, a: AskRecord): string {
  const pins = (a.pins ?? []).map((p) => [p.pane, p.name, p.path, p.file, p.sha256]);
  const own = [s, id, a.challenge, a.action, a.title, a.detail, a.expires, pins];
  const said = a.do ? [...own, a.do] : own;
  return createHash('sha256').update(JSON.stringify(said)).digest('base64url');
}

/** Why `a`, answered `approved`, was not in time, or null. */
const answeredLate = (a: AskRecord): string | null =>
  Date.parse(a.answered_at ?? '') <= Date.parse(a.expires) ? null : 'approved after it expired';

/**
 * Copies each `--pin <n>.<pane>` (md panes only) write-once under `<s>/asks/<id>/`, after the
 * guard read it again. The copy is the guard's text (redacted if anything was).
 */
async function pinPanes(root: string, s: string, id: string, refs: string[]): Promise<Pin[]> {
  const read: { ref: string; p: PaneInfo; clean: string }[] = [];
  for (const ref of refs) {
    const p = localPane(root, s, ref, '--pin');
    if (p.kind !== PANE_KIND.MD)
      throw new UsageError(
        `--pin ${ref}: pin an md pane (an MR draft, a comment); a tree or a log can't be pinned`,
      );
    const text = readFileSync(join(root, s, p.path), 'utf8');
    read.push({ ref, p, clean: passedOut(await guard(root, s, 'out', 'pin', [text])) });
  }
  // Nothing is copied until every pane passed.
  return read.map(({ ref, p, clean }, k) => {
    const file = `asks/${id}/${String(k + 1)}-${p.name}.md`;
    mkdirSync(join(root, s, 'asks', id), { recursive: true });
    writeFileSync(join(root, s, file), clean, { flag: 'wx', mode: 0o444 });
    return {
      pane: ref,
      name: p.name,
      path: p.path,
      sha256: sha256(clean),
      file,
    };
  });
}

/** Why an approval no longer covers its pinned copies (one changed or is gone), or null. */
function pinsChanged(root: string, s: string, pins: readonly Pin[]): string | null {
  for (const p of pins) {
    const file = join(root, s, p.file);
    if (!existsSync(file) || sha256(readFileSync(file, 'utf8')) !== p.sha256)
      return `the pinned copy of ${p.pane} changed since it was asked`;
  }
  return null;
}

/**
 * The pins of approval `id` for an MR once it holds, as `tw ask` checked it: asked for an MR,
 * approved on the page in time, its passkey's signature over this very text, every pinned copy
 * unchanged, and none of its panes pinned again by a later ask. Throws why not.
 */
async function approvedPins(root: string, s: string, id: string, origin: string): Promise<Pin[]> {
  const a = await approvedAsk(root, s, id, origin);
  if (a.action !== ASK_ACTION.MR)
    throw new Error(`ask ${id} approved a ${a.action}, not an MR: ask with --action mr`);
  return a.pins ?? [];
}

/** The record of ask `id` once its approval holds (as `approvedPins`, whatever it approved). */
async function approvedAsk(
  root: string,
  s: string,
  id: string,
  origin: string,
): Promise<AskRecord> {
  if (!RUN_ID.test(id))
    throw new UsageError(`ask id ${JSON.stringify(id)} must match ${String(RUN_ID)}`);
  const file = askFile(root, s, id);
  if (!existsSync(file)) throw new UsageError(`no ask ${id} in session ${s}`);
  const a = loadAsk(file);
  if (a.state !== ASK_STATE.APPROVED) throw new Error(`ask ${id} is ${a.state}, not approved`);
  const late = answeredLate(a);
  if (late) throw new Error(`ask ${id}: ${late}`);
  const key = loadPasskeys(root).find((k) => k.id === a.assertion?.id);
  if (!key || !a.assertion) throw new Error(`ask ${id}: no passkey or no signature`);
  try {
    await verifyAssertion(key, a.assertion, expectedFor(key, signedText(s, id, a), origin));
  } catch (err) {
    throw new Error(
      `ask ${id}: what was signed is not this text (it changed, or an older version asked): ask again (${message(err)})`,
      { cause: err },
    );
  }
  const pins = a.pins ?? [];
  const changed = pinsChanged(root, s, pins);
  if (changed) throw new Error(`ask ${id}: ${changed}`);
  for (const name of readdirSync(dirname(file))) {
    if (!name.endsWith('.json') || name === basename(file)) continue;
    const other = loadAsk(join(dirname(file), name));
    const again = pins.find((p) => other.pins?.some((x) => x.pane === p.pane));
    if (again && other.created > a.created)
      throw new Error(`ask ${id}: ${again.pane} was asked about again since, in ask ${other.id}`);
  }
  return a;
}

/** Each session repo's commit now, by name; one git can't read is left out. */
const commitsOf = (session: Session): Record<string, string> =>
  Object.fromEntries(
    session.repos.flatMap((r) => {
      const sha = gitOut(r.path, ['rev-parse', 'HEAD']);
      return sha ? [[r.name, sha]] : [];
    }),
  );

/** Ask `id` of session `s`; a UsageError for none. */
function askOf(root: string, s: string, id: string): AskRecord {
  if (!RUN_ID.test(id) || !existsSync(askFile(root, s, id)))
    throw new UsageError(`no approval ${JSON.stringify(id)} in session ${s}`);
  return loadAsk(askFile(root, s, id));
}

/**
 * Why expired approval `a` can't be asked again as it was, or null: the text the user would sign
 * must still say what will happen, so each pinned pane and each repo's commit is the one it was.
 * The commands a resume brought are read anew by their own verb, so nothing is compared.
 */
function whyNotAgain(root: string, s: string, a: AskRecord): string | null {
  const state = askState(a);
  if (state !== ASK_STATE.EXPIRED) return `approval ${a.id} is ${state}, not expired`;
  const pinned = (x: AskRecord) => (x.pins ?? []).map((p) => [p.pane, p.sha256]);
  const text = (x: AskRecord) => JSON.stringify([x.action, x.title, x.detail, pinned(x), x.do]);
  const waiting = openAsks(root, s).find((x) => text(x) === text(a));
  if (waiting) return `it waits already as ${waiting.id}`;
  if (a.action === ASK_ACTION.STEPS) return null;
  for (const p of a.pins ?? []) {
    const file = join(root, s, p.path);
    if (!existsSync(file) || sha256(readFileSync(file, 'utf8')) !== p.sha256)
      return `pane ${p.pane} changed since it was asked`;
  }
  const now = commitsOf(loadSession(root, s));
  const names = new Set([...Object.keys(now), ...Object.keys(a.commits ?? {})]);
  const moved = [...names].filter((name) => now[name] !== a.commits?.[name]);
  return moved.length ? `${moved.join(', ')} is at another commit than when it was asked` : null;
}

/** Why the typed actions of expired approval `a` would not be the same ones if planned now, or null. */
export async function whyNotDo(root: string, s: string, a: AskRecord): Promise<string | null> {
  if (!a.do) return null;
  const now = await planActions(a.do, loadSession(root, s).repos);
  return Bun.deepEquals(now, a.do)
    ? null
    : 'a project or an issue it acts on changed since it was asked';
}

/** The command that asks again what page line `e` (`again`) names, and answers that line. */
function againCommand(root: string, s: string, e: Record<string, unknown>): string {
  const [id, msg] = [String(e.ask), String(e.id)];
  return askOf(root, s, id).action === ASK_ACTION.STEPS
    ? `tw step confirm ${s} --bell; tw ack ${s} ${msg} done`
    : `tw ask --again ${s} ${id} --re ${msg}`;
}

/**
 * `tw ask`: asks the user on the page to approve an outward action, and waits for the answer.
 * The title and the detail go out to the page, so they are guarded (a held one is not asked:
 * this throws). The record as asked stays in this process's memory and the registered passkeys are
 * read now (the local page's and each paired device's): an approval counts only when its signature,
 * checked here again, covers this text (`signedText`) with one of them, on its RP ID and origin (or, where
 * the local page had none, with its key set up since: see `trustedPasskey`). So a copied old
 * approval, a record edited to say "approved", a key put in place of one, or a device's key set
 * up during the ask is `invalid`. Approved on a phone, the
 * result names the device (`device`, from its passkey).
 * `pins` (`<n>.<pane>`, md panes) are copied write-once when asked; an approval also needs every
 * copy unchanged, and the result names the copies to post. Resolves with the answer; `expired`
 * after `minutes`. `onAsked` gets the id once the card is on the page.
 */
export async function ask(
  root: string,
  s: string,
  o: {
    action: string;
    title: string;
    detail: string;
    minutes: number;
    origin: string;
    pins?: string[] | undefined;
    /** Refuse a detail the guard would change: the approval is for exactly this text. */
    exact?: boolean;
    /** The pins of the ask this repeats: refuse when a copy made now is another text. */
    same?: readonly Pin[] | undefined;
    /** The typed actions it approves (`tw ask --do`), as `planActions` pinned them. */
    actions?: Action[] | undefined;
  },
  onAsked?: (id: string) => void,
): Promise<AskResult> {
  const session = loadSession(root, s);
  const { action } = o;
  if (!isOneOf(ASK_ACTIONS, action))
    throw new UsageError(`--action is one of ${ASK_ACTIONS.join(', ')}`);
  if (!/^[^\n\r]{1,120}$/.test(o.title))
    throw new UsageError('--title: one line, at most 120 characters');
  if (o.detail.length > MAX_DETAIL)
    throw new UsageError('the detail is over 16 KB: put the long text in an md pane and --pin it');
  if (!(o.minutes > 0)) throw new UsageError(MINUTES_USAGE);
  const guarded = await guard(root, s, 'out', 'ask', [o.title, o.detail.trim() || '_No detail._']);
  const [title, detail] = guarded.results;
  // A held title or detail is not asked: passedOut throws with the guard's reason.
  for (const r of [title, detail])
    if (!r?.ok) passedOut({ run: guarded.run, results: r ? [r] : [] });
  if (o.exact && (title?.text !== o.title || detail?.text !== o.detail))
    throw new Error('the guard would change this text, so an approval would not cover it as it is');
  const snapshot = loadPasskeys(root);
  const id = runId();
  const pins = await pinPanes(root, s, id, o.pins ?? []);
  const other = o.same?.find((p, k) => p.sha256 !== pins[k]?.sha256);
  if (other) throw new Error(`pane ${other.pane} changed since it was asked`);
  const now = Date.now();
  const rec: AskRecord = {
    id,
    action,
    title: title?.text ?? '',
    detail: detail?.text ?? '',
    created: new Date(now).toISOString(),
    expires: new Date(now + o.minutes * MS_PER_MINUTE).toISOString(),
    challenge: newChallenge(),
    state: 'pending',
    ...(pins.length ? { pins } : {}),
    ...(o.actions ? { do: o.actions } : {}),
    passkeys: snapshot.map((k) => k.id),
    commits: commitsOf(session),
  };
  writeAtomic(askFile(root, s, id), json(rec));
  chat(root, s, { from: 'claude', kind: 'ask', ask: id });
  onAsked?.(id);
  const done = (answer: AskResult['answer'], extra: Partial<AskResult> = {}): AskResult => ({
    ask: id,
    action,
    answer,
    ts: new Date().toISOString(),
    ...extra,
  });
  for (;;) {
    await Bun.sleep(ASK_POLL_MS);
    const cur = loadAsk(askFile(root, s, id));
    if (cur.state === ASK_STATE.PENDING) {
      if (Date.now() < Date.parse(rec.expires)) continue;
      if (answerAsk(root, s, id, () => ({ state: 'expired' }))) return done('expired');
      continue; // answered at the last moment
    }
    if (cur.state !== ASK_STATE.APPROVED)
      return done(
        cur.state === ASK_STATE.DECLINED
          ? 'decline'
          : cur.state === ASK_STATE.CANCELLED
            ? 'cancelled'
            : 'expired',
      );
    // The page's approval, checked here again against what only this process holds.
    if (!cur.assertion) return done('invalid', { reason: 'no signature' });
    const key = trustedPasskey(snapshot, loadPasskeys(root), cur.assertion.id);
    if (!key) return done('invalid', { reason: 'signed with another passkey' });
    try {
      const signed = signedText(s, id, rec);
      await verifyAssertion(key, cur.assertion, expectedFor(key, signed, o.origin));
    } catch (err) {
      return done('invalid', { reason: message(err) });
    }
    const wrong = pinsChanged(root, s, pins) ?? answeredLate({ ...cur, expires: rec.expires });
    if (wrong) return done('invalid', { reason: wrong });
    const device = deviceOfKey(root, key);
    return done('approve', {
      proof: 'passkey',
      credential: key.id,
      ...(device ? { device } : {}),
      ...(pins.length
        ? {
            pins: pins.map((p) => ({
              pane: p.pane,
              file: join(root, s, p.file),
              sha256: p.sha256,
            })),
          }
        : {}),
    });
  }
}

/** What `tw ask --do <file>` asks: the actions pinned, their panes pinned with them, the detail said. */
export async function askDo(root: string, s: string, file: string, detail: string, pins: string[]) {
  const session = loadSession(root, s);
  const actions = await planActions(JSON.parse(readFileSync(file, 'utf8')), session.repos);
  const texts = actions.flatMap((a) => a.pin ?? []);
  for (const a of actions) {
    if (a.pin === undefined) continue;
    const text = readFileSync(join(root, s, localPane(root, s, a.pin, '--do').path), 'utf8');
    const repo = session.repos.find((r) => r.name === a.repo);
    const wrong = text.includes(TO_WRITE)
      ? 'it still has parts to write'
      : repo && obeyed(repo, text);
    if (wrong) throw new Error(`${a.pin}: ${wrong}`);
  }
  const said = sayActions(actions, session.repos);
  return {
    actions,
    action: { push: 'push', open: 'mr', comment: 'comment', close: 'close', edit: 'other' }[
      actions[0]?.do ?? 'edit'
    ],
    detail: detail.trim() ? `${detail.trim()}\n\n${said}` : said,
    pins: [...new Set([...pins, ...texts])],
  };
}

/** The whole command that carries out approval `id`: it says each action, for a permission rule. */
const doCommand = (s: string, id: string, actions: readonly Action[]) =>
  `tw do ${s} ${id} ${sayCommand(actions)}`;

/**
 * `tw do <s> <ask-id> <the actions in words>`: carries out exactly the typed actions approval `id`
 * signed (actions.ts), once `said` names the same ones, checking the signature and the pinned
 * copies again before each. `uploads` swaps a text's session images, as `tw mr --final`. One
 * `tw do` at a time per approval: another is told to wait.
 */
export async function doApproved(
  root: string,
  s: string,
  id: string,
  o: { origin: string; uploads: Record<string, string>; said: string[] },
) {
  const actions = (await approvedAsk(root, s, id, o.origin)).do;
  if (!actions)
    throw new UsageError(`ask ${id} signed no typed actions: ask with --do <actions.json>`);
  if (JSON.stringify(o.said) !== JSON.stringify(sayWords(actions)))
    throw new UsageError(
      `the command does not say what was approved, so nothing was done; run it as: ${doCommand(s, id, actions)}`,
    );
  const { repos } = loadSession(root, s);
  const file = askFile(root, s, id);
  const check = async () => {
    const a = await approvedAsk(root, s, id, o.origin);
    const text = (ref: string) => {
      const pin = a.pins?.find((p) => p.pane === ref);
      if (!pin) throw new Error(`ask ${id} pinned no ${ref}`);
      return swapImages(readFileSync(join(root, s, pin.file), 'utf8'), o.uploads);
    };
    return { repos: loadSession(root, s).repos, text };
  };
  // Every text is ready to post before the first action.
  const pins = (await approvedAsk(root, s, id, o.origin)).pins ?? [];
  const drafts = pins.map((p) => readFileSync(join(root, s, p.file), 'utf8'));
  const images = new Set(drafts.flatMap(imagesIn));
  const stray = Object.keys(o.uploads).find((x) => !images.has(x));
  if (stray !== undefined) throw new UsageError(`uploads.json, ${stray}: no text shows it`);
  for (const a of actions) {
    const repo = repos.find((r) => r.name === a.repo);
    const draft = drafts[pins.findIndex((p) => p.pane === a.pin)];
    if (!repo || draft === undefined) continue;
    const own = Object.entries(o.uploads).filter(([x]) => imagesIn(draft).includes(x));
    checkFinal(repo, draft, Object.fromEntries(own));
  }
  let mine = false;
  const work = async () => {
    mine = true;
    const out = await carryOut(actions, {
      check,
      did: (i) => loadAsk(file).did?.[String(i)],
      mark: (i, did) => {
        inSession(root, s, () => {
          const now = loadAsk(file);
          writeAtomic(file, json({ ...now, did: { ...now.did, [String(i)]: did } }));
        });
      },
      opened: async (repo, url) => {
        await openedRequest(root, s, repo, url);
      },
    });
    const next = out.failed ? doCommand(s, id, actions) : `tw send ${s} -`;
    return { ...out, next };
  };
  return withLongLock(root, `${s}.do-${id}`, 0, work).catch((err: unknown) => {
    throw mine ? err : new BusyError(`another tw is at work on ask ${id}`);
  });
}

/**
 * Writes `answer` on ask `id` if nobody has answered it: false when somebody has. The one way an
 * ask's state changes, so of two answers at once the first stands.
 */
function answerAsk(root: string, s: string, id: string, answer: () => Partial<AskRecord>): boolean {
  return inSession(root, s, () => {
    const file = askFile(root, s, id);
    const cur = loadAsk(file);
    if (cur.state !== ASK_STATE.PENDING) return false;
    writeAtomic(file, json({ ...cur, ...answer() }));
    return true;
  });
}

/**
 * The page messages still open, each with the command that closes it, on stderr after a reply that
 * names none (`--re`): so an answered message doesn't stay "Delivered" on the page.
 */
function sayOpen(root: string, s: string): void {
  for (const m of openMessages(root, s)) {
    const said = typeof m.line.text === 'string' ? ` "${clip(m.line.text, NOTE_CHARS)}"` : '';
    console.error(
      `still open: ${m.id} (${m.state})${said}; answered by this? tw ack ${s} ${m.id} done`,
    );
  }
}

/** `tw ask --cancel`: the user answered in the terminal; the page's card says so. */
export function cancelAsk(root: string, s: string, id: string): { ask: string; state: AskState } {
  sessionDir(root, s);
  if (!RUN_ID.test(id))
    throw new UsageError(`ask id ${JSON.stringify(id)} must match ${String(RUN_ID)}`);
  const file = askFile(root, s, id);
  if (!existsSync(file)) throw new Error(`no ask ${id} in session ${s}`);
  answerAsk(root, s, id, () => ({
    state: 'cancelled',
    by: 'terminal',
    answered_at: new Date().toISOString(),
  }));
  return { ask: id, state: loadAsk(file).state };
}

// ---- what waits on the user (the page's bell and its "waiting on you" popup) ----------------

/** What waits on the user: an approval (`tw ask`), or a ❓ of a tree pane. */
const PENDING_KIND = { APPROVAL: 'approval', DECISION: 'decision' } as const;
/** A ❓'s state: open (the user's to answer), or answered in words, which waits on the guard, then on Claude. */
const DECISION_STATE = {
  OPEN: 'open',
  WAITING_ON_GUARD: 'waiting_on_guard',
  WAITING_ON_CLAUDE: 'waiting_on_claude',
} as const;

interface PendingApproval {
  kind: typeof PENDING_KIND.APPROVAL;
  ask: string;
  action: AskAction;
  title: string;
  expires: string;
}

interface PendingDecision {
  kind: typeof PENDING_KIND.DECISION;
  /** `<window>/<n>-<name>.tree.json`, as the page posts a decision. */
  pane: string;
  window: string;
  name: string;
  title: string;
  q: string;
  level: string;
  text: string;
  context?: string;
  priority: Priority;
  options: { id: string; label: string; recommended?: true }[];
  /** How the asking nodes are drawn, one text per node. */
  lines: string[];
  state: (typeof DECISION_STATE)[keyof typeof DECISION_STATE];
  /** The answer in words: its `text`, or while the guard has not checked it the `run` that has it. */
  other?: { id: string; text?: string; run?: string; ts: string };
}

type PendingItem = PendingApproval | PendingDecision;

const PRIORITY_RANK: Record<Priority, number> = { high: 0, normal: 1, low: 2 };

/** Session `s`'s open approvals: pending and not expired at `now`, read from their records now. */
function openAsks(root: string, s: string, now = Date.now()): AskRecord[] {
  const asksDir = join(root, s, 'asks');
  const open: AskRecord[] = [];
  for (const f of existsSync(asksDir) ? readdirSync(asksDir) : []) {
    const id = f.slice(0, -'.json'.length);
    if (!f.endsWith('.json') || !RUN_ID.test(id)) continue;
    try {
      const a = loadAsk(join(asksDir, f));
      if (a.state === ASK_STATE.PENDING && Date.parse(a.expires) > now) open.push(a);
    } catch {
      // Being written: the next read has it.
    }
  }
  return open;
}

/** An approval's pinned copy as it is now (empty once gone), and whether it is still as asked. */
function pinnedCopy(root: string, s: string, p: Pin): { text: string; matches: boolean } {
  const file = join(root, s, p.file);
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  return { text, matches: sha256(text) === p.sha256 };
}

/**
 * The names of session `s`'s images that a pinned copy of one of its open approvals shows: an
 * `<img>` of the copy as the server renders it (a link to an image, or its URL in text, is no
 * image), the copy still as asked. What a paired device may read of `asset/:name`
 * (`READ_WHEN.SHOWN_BY_OPEN_ASK`); read from the records on each call, never kept, so an answer,
 * a cancel or the expiry refuses the image from the next request on.
 */
function openAskImages(root: string, s: string, now = Date.now()): Set<string> {
  const own = assetUrl(s, '');
  const names = new Set<string>();
  for (const a of openAsks(root, s, now))
    for (const p of a.pins ?? []) {
      const copy = pinnedCopy(root, s, p);
      if (!copy.matches) continue;
      for (const [, src = ''] of markdownHtml(copy.text).matchAll(/<img src="([^"]*)"/g)) {
        const name = src.slice(own.length);
        if (src.startsWith(own) && ASSET_NAME.test(name)) names.add(name);
      }
    }
  return names;
}

/**
 * What waits on the user in session `s`, in the page's order: approvals (the soonest to expire
 * first), then open questions of every window by priority, then window, pane and question number.
 * `count` is the bell's: a question answered in words waits on Claude, not the user, until the
 * latest of Claude's acks and replies about that answer is a `done` ack (its own, or a `decide
 * --re` chain's) or a reply (`send --re`, `summarize --re`). A `delivered` ack (`tw watch`) only
 * says the agent was told, and changes nothing. `next`: when the first approval expires (no file
 * changes then).
 */
function pendingItems(
  root: string,
  s: string,
  now = Date.now(),
): { items: PendingItem[]; count: number; next?: number } {
  const session = loadSession(root, s);
  const approvals: PendingApproval[] = openAsks(root, s, now).map((a) => ({
    kind: PENDING_KIND.APPROVAL,
    ask: a.id,
    action: a.action,
    title: a.title,
    expires: a.expires,
  }));
  approvals.sort((x, y) => Date.parse(x.expires) - Date.parse(y.expires));
  // The newest answer in words per question, and how far Claude is with each.
  const others = new Map<string, NonNullable<PendingDecision['other']>>();
  const acks = new Map<string, unknown>();
  for (const e of chatLines(root, s)) {
    if (e.from === 'user' && e.kind === 'decision' && typeof e.other === 'string')
      others.set(`${String(e.pane)}#${String(e.q)}`, {
        id: String(e.id),
        text: e.other,
        ts: String(e.ts),
      });
    if (e.from !== FROM.CLAUDE || typeof e.re !== 'string') continue;
    if (e.kind === CHAT_KIND.ACK && e.state !== ACK.DELIVERED) acks.set(e.re, e.state);
    // A reply answers it, as `done` does.
    if (e.kind === CHAT_KIND.TEXT || e.kind === CHAT_KIND.SUMMARY) acks.set(e.re, ACK.DONE);
  }
  // While one waits for the guard every later one does too, so these are the newest.
  for (const { line } of waitingOf(root, s))
    if (typeof line.q === 'string')
      others.set(`${String(line.pane)}#${line.q}`, {
        id: line.id,
        run: line.run,
        ts: String(line.ts),
      });
  const code = codeAt(root, s, session);
  const decisions: (PendingDecision & { order: number[] })[] = [];
  for (const w of windowDirs(root, s)) {
    for (const p of panesOf(root, s, w.id).filter((x) => x.kind === PANE_KIND.TREE)) {
      let tree: Tree;
      try {
        const raw: unknown = JSON.parse(readFileSync(join(root, s, p.path), 'utf8'));
        // A pane not in a tree's shape (being written, or edited by hand) shows its own problems.
        const shape = treeSchema.validate(raw);
        if (shape.error) continue;
        tree = shape.value;
      } catch {
        continue;
      }
      const open = tree.questions.filter((q) => q.answer === undefined);
      if (!open.length) continue;
      const drawn = drawnLines(tree, code);
      for (const q of open) {
        const other = others.get(`${p.path}#${q.id}`);
        const waiting = other !== undefined && acks.get(other.id) !== ACK.DONE;
        const priority = q.priority ?? PRIORITY.NORMAL;
        decisions.push({
          kind: PENDING_KIND.DECISION,
          pane: p.path,
          window: w.id,
          name: p.name,
          title: tree.title,
          q: q.id,
          level: q.level,
          text: q.text,
          ...(q.context === undefined ? {} : { context: q.context }),
          priority,
          options: q.options.map((o) => ({
            id: o.id,
            label: o.label,
            ...(o.recommended ? { recommended: true as const } : {}),
          })),
          lines: allNodes(tree.nodes)
            // A plain question's node only repeats its number.
            .filter((n) => !isQuestionsPane(p.path) && n.ask?.includes(q.id))
            .flatMap((n) => drawn.get(n.id) ?? []),
          state: !waiting
            ? DECISION_STATE.OPEN
            : other.run === undefined
              ? DECISION_STATE.WAITING_ON_CLAUDE
              : DECISION_STATE.WAITING_ON_GUARD,
          ...(waiting ? { other } : {}),
          order: [PRIORITY_RANK[priority], w.n, p.n, Number(q.id.slice(1))],
        });
      }
    }
  }
  const byOrder = (x: number[], y: number[]) => x.reduce((d, v, i) => d || v - (y[i] ?? 0), 0);
  decisions.sort((x, y) => byOrder(x.order, y.order));
  const first = approvals[0];
  return {
    items: [...approvals, ...decisions.map(({ order: _order, ...d }) => d)],
    count: approvals.length + decisions.filter((d) => d.state === DECISION_STATE.OPEN).length,
    ...(first ? { next: Date.parse(first.expires) } : {}),
  };
}

/**
 * Each node's drawn lines at the pinned sha, none when the tree no longer validates there. With a
 * repo that can be read nowhere, the lines as the tree holds them: the question still shows.
 */
function drawnLines(tree: Tree, code: CodeAt): Map<string, string> {
  try {
    const v = validate(tree, code.repos);
    return v.ok ? nodeTexts(v.tree) : new Map<string, string>();
  } catch (err) {
    if (err instanceof FolderGoneError) return nodeTexts(tree);
    throw err;
  }
}

// ---- where a fresh session starts (tw brief) --------------------------------------------------

/** A page message no reply or `done` ack has closed yet. */
interface OpenMessage {
  id: string;
  line: Record<string, unknown>;
  state: MsgState;
  /** The note of its latest `working` ack. */
  note: string;
}

/**
 * The page messages still waiting for Claude, oldest first, each in the state its status row shows
 * (page.ts `applyAck`, `applyReply`): a reply (`send --re`, `summarize --re`) or a `done` ack
 * closes one, and a later `working` opens it again; `delivered` moves only a sent one, `received`
 * a sent or delivered one. An approval's `answer` and an option picked for a ❓ (the server ran its
 * decide) wait for nothing. A held line and a script's wait, though nobody works on them, until
 * Claude acks them `done` (having told the user in the terminal).
 */
function openMessages(root: string, s: string): OpenMessage[] {
  const all = new Map<string, OpenMessage>();
  for (const e of chatLines(root, s)) {
    if (e.from === FROM.USER) {
      const picked = e.kind === CHAT_KIND.DECISION && typeof e.other !== 'string';
      const none =
        isOneOf([CHAT_KIND.ANSWER, CHAT_KIND.WAITING, CHAT_KIND.DROPPED], e.kind) || picked;
      if (typeof e.id === 'string' && MSG_ID.test(e.id) && !none)
        all.set(e.id, { id: e.id, line: e, state: MSG_STATE.SENT, note: '' });
      continue;
    }
    const m = e.from === FROM.CLAUDE && typeof e.re === 'string' ? all.get(e.re) : undefined;
    if (!m) continue;
    if (e.kind === CHAT_KIND.TEXT || (e.kind === CHAT_KIND.SUMMARY && RUN_ID.test(String(e.run))))
      m.state = MSG_STATE.ANSWERED;
    if (e.kind !== CHAT_KIND.ACK) continue;
    const early = m.state === MSG_STATE.SENT || m.state === MSG_STATE.DELIVERED;
    if (e.state === ACK.DELIVERED && m.state === MSG_STATE.SENT) m.state = MSG_STATE.DELIVERED;
    else if (e.state === ACK.RECEIVED && early) m.state = MSG_STATE.RECEIVED;
    else if (e.state === ACK.WORKING) {
      m.state = MSG_STATE.WORKING;
      m.note = typeof e.note === 'string' ? e.note : '';
    } else if (e.state === ACK.DONE) m.state = MSG_STATE.DONE;
  }
  return [...all.values()].filter(
    (m) => m.state !== MSG_STATE.DONE && m.state !== MSG_STATE.ANSWERED,
  );
}

/** All that `tw brief` prints, in bytes (about 2k tokens). */
const BRIEF_KIB = 6;
const BRIEF_BYTES = BRIEF_KIB * KIB;
/** How many items of each list and characters of each text `tw brief` shows: the first that fits. */
const BRIEF_FITS = [
  { items: 8, chars: 160 },
  { items: 4, chars: 80 },
] as const;

/** `text` on one line, cut to `n` characters with `…` (never between the halves of a surrogate pair). */
function clip(text: string, n: number): string {
  const one = text.replace(/\s+/g, ' ').trim();
  if (one.length <= n) return one;
  const cut = one.slice(0, n - 1);
  return `${/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut}…`;
}

/** The first `n` of `items` as `show` writes them, then `…and N more`. */
function capped<T>(items: readonly T[], n: number, show: (x: T) => string): string[] {
  const shown = items.slice(0, n).map(show);
  return items.length > n ? [...shown, `…and ${String(items.length - n)} more`] : shown;
}

/** A time as local `HH:MM`, after its `MM-DD` when it is not on `now`'s day. */
function clock(iso: unknown, now: number): string {
  const d = new Date(String(iso));
  if (Number.isNaN(d.getTime())) return '?';
  const two = (n: number) => String(n).padStart(2, '0');
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return d.toDateString() === new Date(now).toDateString()
    ? time
    : `${two(d.getMonth() + 1)}-${two(d.getDate())} ${time}`;
}

/** `2-flows/1-flow.tree.json` → `2.flow`: a pane as `--pin` takes it (and, after `<s>:`, `decide`). */
function paneRef(path: unknown): string {
  const [w = '', p = ''] = String(path).split('/');
  const n = WINDOW_DIR.exec(w)?.[1];
  const name = PANE_FILE.exec(p)?.[2];
  return n !== undefined && name !== undefined ? `${n}.${name}` : String(path);
}

/** A run's level: critical when lost, else its result's, else success or error by `ok`. */
function runLevel(run: Run): Result['level'] {
  if (run.state === RUN_STATE.LOST) return LEVEL.CRITICAL;
  return resultOf(run).level ?? (run.ok ? LEVEL.SUCCESS : LEVEL.ERROR);
}

const runMark = (run: Run) => LEVEL_MARK[runLevel(run)];

/** What a run ran: its step (or its chain), and the pane of a tree or a decide. */
const runLabel = (run: Run) =>
  run.chain === CHAIN.TREE || run.chain === CHAIN.DECIDE
    ? `${stepName(run)} ${paneRef(run.pane)}`
    : stepName(run);

/** A run's result line (code's text: counts, never log text), or `no result`. */
function resultText(run: Run): string {
  return resultOf(run).text ?? 'no result';
}

/** `tw brief`'s line on the watch, only while none follows an open session. */
const watchBrief = (root: string, s: string, session: Session): string[] =>
  session.closed !== undefined || isWatched(root, s)
    ? []
    : [
        `watch: none is running, so page messages wait. Start one with Monitor: ${watchCommand(root, s)}`,
      ];

/** What stops the texts of `session` now, with the judge on or off as it has it (outage.ts). */
const blockedOf = (root: string, session: Session, now?: number) =>
  blocked(root, session.guard?.mode === GUARD_MODE.OFF, now);

/**
 * The text of page message `e`, whose guard run `e.run` could not have it judged, as that run's record
 * has it: redacted. Undefined when the record is not here (a session resumed on another machine).
 */
function waitingText(root: string, s: string, e: { run: string }): string | undefined {
  try {
    const run: unknown = JSON.parse(readFileSync(runFile(root, s, e.run), 'utf8'));
    const results = field(run, 'output');
    const text = field(Array.isArray(results) ? results[0] : undefined, 'text');
    return typeof text === 'string' ? text : undefined;
  } catch {
    return undefined;
  }
}

/** The page messages and answers in words of `s` that wait for the guard, oldest first, each with its text. */
const waitingOf = (root: string, s: string) =>
  waitingIn(chatLines(root, s)).flatMap((line) => {
    const text = waitingText(root, s, line);
    return text === undefined ? [] : [{ line, text }];
  });

/** Whether waiting line `line` answers a question that was decided meanwhile, or is gone. */
function isDecided(root: string, s: string, line: Record<string, unknown>): boolean {
  const { pane, q } = line;
  if (typeof pane !== 'string' || typeof q !== 'string') return false;
  const file = join(root, s, pane);
  if (!existsSync(file)) return true;
  try {
    const question = readTree(file, pane).questions.find((x) => x.id === q);
    return !question || question.answer !== undefined;
  } catch {
    return false; // no tree just now: the answer changes nothing by itself
  }
}

/** `tw brief`'s line on the page messages that wait for the judge. */
function waitingBrief(root: string, s: string): string[] {
  const n = waitingOf(root, s).length;
  const what = n === 1 ? '1 page message waits' : `${String(n)} page messages wait`;
  return n ? [`chat: ${what} for the guard; tw watch hands on each once it is checked`] : [];
}

/** `tw brief`'s lines on the guard: while it can't run, and while the page has the judge off. */
function guardBrief(root: string, session: Session, now: number): string[] {
  const g = session.guard;
  const down = blockedOf(root, session, now);
  const said = down
    ? [`guard: ${down.title}. ${down.text}${down.paste === undefined ? '' : ` ${down.paste}`}`]
    : [];
  if (g?.mode !== GUARD_MODE.OFF) return said;
  return [
    ...said,
    `guard: the judge is off since ${clock(g.at, now)} (the user turned it off on the page with the passkey; redaction and code's holds still run)`,
  ];
}

/**
 * `tw brief`'s lines on what a resume held, when there is any: how many chat lines,
 * and how many files it left out for their names, never what they said. The page shows the user
 * each marker (`heldLine`, `heldNameLine`).
 */
function heldBrief(root: string, s: string): string[] {
  const markers = chatLines(root, s).filter(isHeldMarker);
  const files = markers.reduce((n, e) => n + heldNameFiles(e), 0);
  const n = markers.filter((e) => !heldNameFiles(e)).length;
  const lines = n === 1 ? '1 line was' : `${String(n)} lines were`;
  return [
    ...(n
      ? [
          `chat: ${lines} held by the guard on a resume; the page shows the user where (no text here)`,
        ]
      : []),
    ...(files
      ? [
          `files: left out on a resume: ${heldNames(files)}; the page shows the user which (no name here)`,
        ]
      : []),
  ];
}

/**
 * `tw brief <s>`: where a fresh session (after /clear) picks the work up, in at most BRIEF_BYTES of
 * plain text. The session (its title and the profile it runs in on the first line, its issues,
 * repos at their pinned sha, those whose folder is gone with the command that points the session
 * elsewhere (checkout.ts `goneText`), steps and windows); what waits on the user (`pendingItems`); the
 * page messages not answered yet (`openMessages`); the last run of each step, the last ladder and
 * deploy, the runs still running or lost, and those that need a summary; the MR panes (draft or
 * final) and their approvals; the screenshots; where the session is in its template's route
 * (`routeOf`), when it has one; then `next:`, the first thing to do. A list shows at
 * most 8 items (then `…and N more`; the windows all) and a text 160 characters; a session too big
 * for that gets 4 and 80, and is then cut at a line, keeping `next:`. A section with nothing in it
 * is left out.
 *
 * Read-only: no chat line, no ack, no file or folder made, and no guard. Every text it prints was
 * guarded when it was written (page lines, issue titles, a tree's questions, approval titles, ack
 * notes) or made by code (a run's `output.result.text`, ids, states), and a held page line carries
 * no text: the reasoning `tw watch` hands page lines on by. The lines a resume held are counted
 * (`heldBrief`), and are no messages to answer.
 */
export function brief(
  root: string,
  s: string,
  profile: Profile = PROFILE.WORK,
  now = Date.now(),
): string {
  const session = loadSession(root, s);
  // Everything is read once; only how much of it shows changes, to fit BRIEF_BYTES.
  const windows = windowDirs(root, s).map((w) => ({
    ...w,
    panes: panesOf(root, s, w.id),
  }));
  const { items } = pendingItems(root, s, now);
  const approvals = items.filter((x): x is PendingApproval => x.kind === PENDING_KIND.APPROVAL);
  const decisions = items.filter((x): x is PendingDecision => x.kind === PENDING_KIND.DECISION);
  const messages = openMessages(root, s);
  const heldLines = heldBrief(root, s);
  const waits = waitingBrief(root, s);
  const watchLine = watchBrief(root, s, session);
  const progress = readProgress(root, s);
  const route = routeOf(root, s);
  const folderGone = goneText(root, s, session);
  const done = doneRuns(root, s);
  const unfinished = unfinishedRuns(root, s).sort(byStarted);
  const running = unfinished.filter((r) => r.state === RUN_STATE.RUNNING);
  const lost = unfinished.filter((r) => r.state === RUN_STATE.LOST);
  const ended = [...done, ...lost].sort(byStarted);
  // Newest first: the work stopped at the latest.
  const unsummarized = ended.filter((r) => needsSummary(r) && !r.summary).reverse();
  const steps = Object.keys(session.steps);
  const lastOf = new Map<string, Run>();
  for (const r of done) if (r.chain === CHAIN.RUN) lastOf.set(stepName(r), r);
  const rank = (r: Run) =>
    steps.includes(stepName(r)) ? steps.indexOf(stepName(r)) : steps.length;
  const lastRuns = [...lastOf.values()].sort((a, b) => rank(a) - rank(b));
  const lastLadder = done.filter((r) => r.chain === CHAIN.LADDER).at(-1);
  const lastDeploy = done.filter((r) => r.chain === CHAIN.DEPLOY).at(-1);
  // A draft still has a part to write or a session image to upload (`writeMr`).
  const mrPanes = windows
    .filter((w) => w.name === MR_WINDOW)
    .flatMap((w) => w.panes.filter((p) => p.kind === PANE_KIND.MD && p.name.startsWith(MR_PANE)))
    .map((p) => {
      let text = '';
      try {
        text = readFileSync(join(root, s, p.path), 'utf8');
      } catch {
        // Replaced since the listing: the next brief reads the new one.
      }
      const left = [
        ...(text.includes(TO_WRITE) ? ['parts to write'] : []),
        ...(text.includes(assetUrl(s, '')) ? ['images to upload'] : []),
      ];
      const state = left.length ? `draft (${left.join(', ')})` : 'final';
      return `${p.name.slice(MR_PANE.length)}: ${state}, ${p.path}`;
    });
  const asksDir = join(root, s, 'asks');
  const mrAsks = (existsSync(asksDir) ? readdirSync(asksDir) : [])
    .filter((f) => f.endsWith('.json') && RUN_ID.test(f.slice(0, -'.json'.length)))
    .sort()
    .reverse()
    .flatMap((f) => {
      try {
        const a = loadAsk(join(asksDir, f));
        return a.action === ASK_ACTION.MR ? [a] : [];
      } catch {
        return []; // being written: the next brief has it
      }
    });
  let shots: Shot[] | undefined;
  try {
    const raw: unknown = JSON.parse(readFileSync(screensFile(root, s), 'utf8'));
    shots = shaped(raw, SHOTS_SCHEMA);
  } catch {
    // No screenshots yet.
  }

  /** How to answer page message `m`: by its kind, and the run that worked on it. */
  const answer = (m: OpenMessage): string => {
    const e = m.line;
    // The judge turned off or on: nothing to do but say so (SKILL.md's routing).
    if (e.kind === CHAT_KIND.GUARD) return judgeSaid(s, m.id, e.mode);
    // Save and close whose save was ✗: that save's card is the answer, with a summary.
    if (e.kind === CHAT_KIND.AGAIN)
      return `answer page message ${m.id}: ${againCommand(root, s, e)}`;
    if (e.kind === CHAT_KIND.SAVE && RUN_ID.test(String(e.run)))
      return `answer page message ${m.id}: tw summarize ${s} ${String(e.run)} --re ${m.id} (the save that failed)`;
    const ran = ended.filter((r) => r.re === m.id).at(-1);
    const how =
      ran && needsSummary(ran) && !ran.summary
        ? `tw summarize ${s} ${ran.id} --re ${m.id}`
        : e.kind === CHAT_KIND.RUN && !ran
          ? `tw run ${s} ${String(e.step)} --re ${m.id}`
          : e.kind === CHAT_KIND.DECISION
            ? `tw decide ${s}:${paneRef(e.pane)} ${String(e.q)} <option> --re ${m.id} (an option that does what the user said), or tw send ${s} --re ${m.id}`
            : `tw send ${s} --re ${m.id}`;
    return `answer page message ${m.id}: ${how}`;
  };

  /**
   * The first that applies; a message a running chain works on waits for that run. A held line and
   * a script's are listed but never next: SKILL.md's routing says what they get (the user told in
   * the terminal, then a wait), and a session before this one had them in hand.
   */
  const next = (): string => {
    const working = new Set(running.map((r) => r.re));
    const theirs = (x: OpenMessage) =>
      x.line.kind === CHAT_KIND.HELD || x.line.source === SOURCE.SCRIPT;
    const m = messages.find((x) => !working.has(x.id) && !theirs(x));
    if (m) return `next: ${answer(m)}`;
    const [unsum] = unsummarized;
    if (unsum)
      return `next: tw summarize ${s} ${unsum.id} (${runLabel(unsum)} ${runMark(unsum)} needs a summary)`;
    const [busy] = running;
    if (busy)
      return `next: tw wait ${s} ${busy.id} (${runLabel(busy)}, running since ${clock(busy.started, now)})`;
    const [approval] = approvals;
    if (approval)
      return `next: remind the user of the pending approval ${approval.ask} (it expires at ${clock(approval.expires, now)})`;
    const q = decisions.find((d) => d.state === DECISION_STATE.OPEN);
    if (q) return `next: the user decides ❓${q.q.slice(1)} in ${s}:${paneRef(q.pane)}`;
    const broken = lastRuns.find((r) =>
      [LEVEL.ERROR, LEVEL.CRITICAL].some((l) => l === runLevel(r)),
    );
    if (broken)
      return `next: fix step ${stepName(broken)}, whose last run is ${runMark(broken)} (run ${broken.id})`;
    return `next: ${route?.next ?? 'nothing pending'}`;
  };

  const render = ({ items: n, chars }: { items: number; chars: number }): string[] => {
    const half = chars / 2;
    const indent = (line: string) => `  ${line}`;
    const out = [
      `${s} · ${clip(session.title, chars)} · profile ${profile}`,
      `dir: ${join(root, s)}`,
      ...watchLine,
      ...(progress.length ? [`progress: ${clip(progressLine(progress, now), chars * 2)}`] : []),
      ...(route?.lines.length
        ? [`template ${String(session.template)}:`, ...route.lines.map(indent)]
        : []),
    ];
    const issues = session.issues ?? [{ ...session.issue, title: session.title }];
    const issue = (i: (typeof issues)[number]) =>
      `${i.repo}#${String(i.iid)}${issues.length > 1 ? ` ${clip(i.title, half)}` : ''}`;
    out.push(`issues: ${capped(issues, n, issue).join(' · ')}`, 'repos:');
    const repo = (r: Repo) =>
      `${r.name} @ ${r.sha.slice(0, SHORT_SHA)} (${r.ref}) in ${r.path}${r.on_remote ? '' : ' ⚠ not on remote'}`;
    out.push(...capped(session.repos, n, repo).map(indent));
    if (folderGone !== null) out.push(`folder gone: ${folderGone}`);
    if (steps.length) out.push(`steps: ${capped(steps, n, (x) => x).join(', ')}`);
    out.push(...guardBrief(root, session, now), ...waits, ...heldLines);
    const panes = (w: (typeof windows)[number]) =>
      capped(w.panes, n, (p) => `${p.name} (${p.kind})`).join(', ') || 'no panes';
    // Every window: the other sections name panes in any of them.
    if (windows.length)
      out.push(`windows: ${windows.map((w) => `${w.id}: ${panes(w)}`).join(' · ')}`);

    const ask = (a: PendingApproval) =>
      `approval ${a.ask} (${a.action}) "${clip(a.title, chars)}", expires ${clock(a.expires, now)}`;
    const decision = (d: PendingDecision) => {
      const q = `❓${d.q.slice(1)} ${s}:${paneRef(d.pane)}`;
      if (d.state === DECISION_STATE.WAITING_ON_GUARD)
        return `${q}: the user answered in words, which waits for the guard (no text here)`;
      if (d.state === DECISION_STATE.WAITING_ON_CLAUDE)
        return `${q} waiting on Claude: the user answered in words (${d.other?.id ?? '?'}) "${clip(d.other?.text ?? '', half)}"`;
      const priority = d.priority === PRIORITY.NORMAL ? '' : ` (${d.priority})`;
      const option = (o: PendingDecision['options'][number]) =>
        `${o.recommended ? '★' : ''}${o.id} ${clip(o.label, half)}`;
      return `${q}${priority}: ${clip(d.text, chars)} [${capped(d.options, n, option).join(' | ')}]`;
    };
    const waiting = [...approvals.map(ask), ...decisions.map(decision)];
    if (waiting.length) out.push('needs the user:', ...capped(waiting, n, (x) => x).map(indent));

    /** What a page message asked, by its kind. */
    const asked = (e: OpenMessage['line']): string => {
      if (e.kind === CHAT_KIND.HELD) return 'held by the guard (no text)';
      if (e.kind === CHAT_KIND.RUN) return `Run ${String(e.step)}`;
      if (e.kind === CHAT_KIND.AGAIN) return `Ask again (approval ${String(e.ask)})`;
      if (e.kind === CHAT_KIND.DECISION)
        return `❓${String(e.q).slice(1)} ${s}:${paneRef(e.pane)} in words "${clip(String(e.other), chars)}"`;
      if (e.kind === CHAT_KIND.TEXT) return `"${clip(String(e.text), chars)}"`;
      if (e.kind === CHAT_KIND.SAVE)
        return `Save and close, not saved (run ${String(e.run)}): the session stays open`;
      return String(e.kind);
    };
    const said = (m: OpenMessage) => {
      const e = m.line;
      const what = asked(e);
      const state =
        m.state === MSG_STATE.WORKING && m.note ? `working (${clip(m.note, half)})` : m.state;
      const script = e.source === SOURCE.SCRIPT ? ' (from a script)' : '';
      return `${m.id} ${clock(e.ts, now)} ${state}: ${what}${script}`;
    };
    if (messages.length)
      out.push(
        'page messages not answered yet, oldest first:',
        ...capped(messages, n, said).map(indent),
      );

    const runs = capped(
      lastRuns,
      n,
      (r) => `${stepName(r)} ${runMark(r)} ${clip(resultText(r), chars)} (run ${r.id})`,
    );
    if (lastLadder) {
      const rungs = rungsOf(lastLadder);
      const rung = (g: Rung) =>
        `${g.step}${g.alone ? '!' : ''} ${g.level === null ? '–' : LEVEL_MARK[g.level]}`;
      runs.push(
        `ladder ${runMark(lastLadder)} ${capped(rungs, n, rung).join(' → ')} (run ${lastLadder.id})`,
      );
    }
    if (lastDeploy)
      runs.push(
        `deploy ${runMark(lastDeploy)} ${clip(resultText(lastDeploy), chars)} (run ${lastDeploy.id})`,
      );
    if (runs.length) out.push('runs, the last of each step:', ...runs.map(indent));
    const since = (r: Run) => `${runLabel(r)} since ${clock(r.started, now)} (run ${r.id})`;
    if (running.length) out.push(`running: ${capped(running, n, since).join(', ')}`);
    const gone = (r: Run) => `${runLabel(r)} (run ${r.id})`;
    if (lost.length) out.push(`lost (its process is gone): ${capped(lost, n, gone).join(', ')}`);
    const unsum = (r: Run) => `${runLabel(r)} ${runMark(r)} (run ${r.id})`;
    if (unsummarized.length)
      out.push(`needs summary, newest first: ${capped(unsummarized, n, unsum).join(', ')}`);

    const mrAsk = (a: AskRecord) => {
      const state = askState(a, now);
      const until = state === ASK_STATE.PENDING ? ` until ${clock(a.expires, now)}` : '';
      return `ask ${a.id} ${state}${until}: "${clip(a.title, half)}"`;
    };
    const mr = [...requestLines(session), ...mrPanes, ...mrAsks.map(mrAsk)];
    if (mr.length) out.push('MR:', ...capped(mr, n, (x) => x).map(indent));
    if (shots) {
      const of = (when: ShotWhen) => shots.filter((x) => x.when === when).length;
      out.push(`screens: ${SHOT_WHENS.map((w) => `${String(of(w))} ${w}`).join(' · ')}`);
    }
    return out;
  };

  const last = next();
  let lines: string[] = [];
  for (const fit of BRIEF_FITS) {
    lines = render(fit);
    const text = `${[...lines, last].join('\n')}\n`;
    if (Buffer.byteLength(text) <= BRIEF_BYTES) return text;
  }
  // Still over (long names): the start of the smaller render, cut at a line end, then `next:`.
  const tail = `…cut to ${String(BRIEF_BYTES)} bytes; the rest is in ${join(root, s)}\n${last}\n`;
  const body = Buffer.from(`${lines.join('\n')}\n`);
  const end = body.lastIndexOf('\n', Math.max(0, BRIEF_BYTES - Buffer.byteLength(tail) - 1));
  return `${end < 0 ? '' : body.subarray(0, end + 1).toString()}${tail}`;
}

/**
 * What each option of an open question would change: the nodes it redraws, before and after (as
 * a decide run's `changed`). For the slide on screen only, so its cost is one question's.
 * `elsewhere`: as `treeAscii`'s, and as there a cited repo that can be read nowhere throws.
 */
function previewQuestion(
  root: string,
  s: string,
  pane: string,
  q: string,
): {
  q: string;
  options: {
    id: string;
    changed: ReturnType<typeof changedNodes>;
    problem?: string;
  }[];
  elsewhere: string[];
} {
  const session = loadSession(root, s);
  if (!PANE_PATH.exec(pane)?.[1] || kindOf(pane) !== PANE_KIND.TREE)
    throw new UsageError(`${pane} is not a tree pane`);
  const file = join(root, s, pane);
  if (!existsSync(file)) throw new UsageError(`no pane ${pane}`);
  const tree = readTree(file, pane);
  const question = tree.questions.find((x) => x.id === q);
  if (!question) throw new UsageError(`no ${q} in ${pane}`);
  const { repos, elsewhere } = codeAt(root, s, session);
  const v = validate(tree, repos);
  const before = v.ok ? nodeTexts(v.tree) : null;
  return {
    q,
    elsewhere,
    options: question.options.map((o) => {
      try {
        const after = nodeTexts(checked(decide(tree, q, o.id), repos).tree);
        return { id: o.id, changed: before ? changedNodes(before, after) : [] };
      } catch (err) {
        return { id: o.id, changed: [], problem: message(err) };
      }
    }),
  };
}

/** `tw repoint`: session `s` reads each repo of `moves` in another checkout (reponotes.ts); those. */
export function repoint(root: string, s: string, moves: ReadonlyMap<string, string>): Repo[] {
  return inSession(root, s, () => {
    const next = repointed(loadSession(root, s), moves);
    writeAtomic(sessionFile(root, s), json(next));
    return next.repos.filter((r) => moves.has(r.name));
  });
}

// ---- changes from git -----------------------------------------------------------------------

interface ChangedFile {
  repo: string;
  path: string;
  state: FileTrack['state'];
  add: number;
  del: number;
  hunks: number;
  /** The HEAD a `committed` file went into. */
  commit?: string;
  /**
   * The work tree has no such file now: deleted (or a new file removed again), so there is
   * nothing to open in an editor (the page's VS Code links leave it out).
   */
  deleted?: true;
}

/** `{deleted: true}` when the work tree has no file at `path` in `repo`, else nothing. */
const deletedAt = (repo: string, path: string): { deleted?: true } =>
  statSync(join(repo, path), { throwIfNoEntry: false }) ? {} : { deleted: true };

/**
 * The `git diff` of one file against `rev` (an untracked file against /dev/null) with `context`
 * lines around each hunk. `--no-index` exits 1 when the files differ: only the text counts.
 */
function diffArgs(rev: string, path: string, untracked: boolean, context = CONTEXT): string[] {
  const options = [...DIFF_OPTIONS, `-U${String(context)}`];
  return untracked
    ? ['diff', '--no-index', ...options, '--', '/dev/null', path]
    : ['diff', ...options, rev, '--', path];
}

/** One file's diff text (`diffArgs`), from git now; '' when none. */
function diffText(
  repo: string,
  rev: string,
  path: string,
  untracked: boolean,
  context = CONTEXT,
): string {
  return git(repo, diffArgs(rev, path, untracked, context)).out;
}

/** Where the path starts in a `git status --porcelain=v1` field: after `XY` and a space. */
const PORCELAIN_PATH_AT = 3;

/**
 * `git status`, async (the server's sweep): each dirty path (tracked changes and untracked files;
 * never ignored ones) → untracked? Git's words when it failed: no list, rather than every file clean.
 */
async function dirtyPaths(repo: string): Promise<Map<string, boolean> | string> {
  const status = ['status', '--porcelain=v1', '-z', '--untracked-files=all'];
  const p = await runGit(status, { cwd: repo, env: GIT_ENV });
  if (p.code !== 0) return p.err || `git status: exit ${String(p.code)}`;
  const fields = p.out.split('\0');
  const dirty = new Map<string, boolean>();
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i] ?? '';
    if (f.length < PORCELAIN_PATH_AT + 1) continue;
    const xy = f.slice(0, 2);
    dirty.set(f.slice(PORCELAIN_PATH_AT), xy === '??');
    // A staged rename or copy: the next field is its source path.
    if (xy.startsWith('R') || xy.startsWith('C')) {
      const from = fields[++i];
      if (from) dirty.set(from, false);
    }
  }
  return dirty;
}

const REMOTE_REFS = 'refs/remotes/';

/**
 * The branch a repo's MR goes into, as `origin/<branch>`: the remote branch the session pinned the
 * repo to; else (pinned at a sha, or that branch is gone) the remote's default branch, or its only
 * one here. Null when none of them is known.
 */
function mrBase(repo: Repo): string | null {
  const ref = repo.ref.replace(REMOTE_REFS, '');
  const known = git(repo.path, ['for-each-ref', '--format=%(refname) %(symref)', REMOTE_REFS])
    .out.split('\n')
    .filter(Boolean)
    .map((l) => l.replaceAll(REMOTE_REFS, '').split(' '));
  const branches = known.flatMap(([name, target]) => (name && !target ? [name] : []));
  if (branches.includes(ref)) return ref;
  const head = known.find(([name]) => name === 'origin/HEAD')?.[1];
  if (head && branches.includes(head)) return head;
  const origin = branches.filter((b) => b.startsWith('origin/'));
  return origin.length === 1 ? (origin[0] ?? null) : null;
}

/** What to compare a repo's work tree with: `rev`, and for `mr` the branch it comes from. */
type Base = { rev: string; branch?: string } | { problem: RepoNote };

/** HEAD, or for `mr` the merge-base of HEAD and the repo's own `mrBase`. */
function baseOf(repo: Repo, base: 'HEAD' | 'mr'): Base {
  if (base === 'HEAD') return { rev: 'HEAD' };
  const branch = mrBase(repo);
  const rev = branch && git(repo.path, ['merge-base', 'HEAD', branch]).out.trim();
  return rev ? { rev, branch } : { problem: noBaseOf(repo, branch) };
}

/** The paths that differ from `rev` in the work tree: [path, untracked]. Throws what git says when it can't read it. */
function changedPaths(repo: string, rev: string): [string, boolean][] {
  const list = (args: string[]) => {
    const p = git(repo, args);
    if (p.code !== 0) throw new Error(p.err);
    return p.out.split('\0').filter(Boolean);
  };
  return [
    ...list(['diff', '--name-only', '-z', '--no-renames', rev]).map((p): [string, boolean] => [
      p,
      false,
    ]),
    ...list(['ls-files', '--others', '--exclude-standard', '-z']).map((p): [string, boolean] => [
      p,
      true,
    ]),
  ];
}

/** What `tw changes` prints: for `mr`, each repo's base branch and the repos that have none. */
interface ChangesFromGit {
  base: 'HEAD' | 'mr';
  files: ChangedFile[];
  bases?: Record<string, string>;
  no_base?: RepoNote[];
  /** The repos git could not read. */
  failed?: RepoNote[];
}

/**
 * The `changes` chain's output for the agent (`tw changes`), straight from git, no server: every
 * file whose work-tree diff against the base is not empty, as `changed` (`deleted` when the work
 * tree no longer has it). `mr` diffs against the merge-base with each repo's own base
 * (`mrBase`, named in `bases`), so it holds the branch's commits and the uncommitted work; a repo
 * with none is in `no_base`, one git can't read in `failed`, and the others still show.
 */
export function changesFromGit(session: Session, base: 'HEAD' | 'mr'): ChangesFromGit {
  const bases: Record<string, string> = {};
  const noBase: RepoNote[] = [];
  const failed: RepoNote[] = [];
  const filesOf = (r: Repo): ChangedFile[] => {
    const against = baseOf(r, base);
    if ('problem' in against) {
      noBase.push(against.problem);
      return [];
    }
    const { rev, branch } = against;
    if (branch) bases[r.name] = branch;
    return changedPaths(r.path, rev).flatMap(([path, untracked]): ChangedFile[] => {
      const text = diffText(r.path, rev, path, untracked);
      if (!text) return [];
      const d = parseUnifiedDiff(text);
      return [
        {
          repo: r.name,
          path,
          state: 'changed',
          add: d.add,
          del: d.del,
          hunks: d.hunks.length,
          ...deletedAt(r.path, path),
        },
      ];
    });
  };
  const files = session.repos.flatMap((r) => {
    try {
      return filesOf(r);
    } catch (err) {
      failed.push(troubleOf(r, message(err)));
      return [];
    }
  });
  return {
    base,
    files,
    ...(Object.keys(bases).length && { bases }),
    ...(noBase.length && { no_base: noBase }),
    ...(failed.length && { failed }),
  };
}

// ---- phone mode: the TLS files, the pairing code and paired devices (tw pair) ---------------

/** Phone mode's files under <root>. */
const PHONE_FILE = {
  /** The one live pairing code, as its SHA-256 (`Pairing`); gone once used. */
  PAIRING: 'pairing.json',
  /** The paired devices (`Device[]`). */
  DEVICES: 'devices.json',

  /** The directory of the two files below; no session may take its name (`checkId`). */
  TLS_DIR: 'tls',
  /** The authority's certificate and key, PEM, in one 0600 file: never one without the other. */
  AUTHORITY: 'authority.pem',
  /** The host certificate and its key, PEM, in one 0600 file. */
  HOST: 'host.pem',
} as const;
/**
 * The cookie a paired device sends: its token, which the server keeps only as a hash. One name per
 * profile, since a cookie ignores the port: with one name, pairing a phone with one profile would
 * overwrite its cookie for the other. Work's keeps the name from before profiles, so a phone
 * paired then stays paired.
 */
const DEVICE_COOKIE: Record<Profile, string> = {
  [PROFILE.WORK]: 'tw_device',
  [PROFILE.PERSONAL]: 'tw_device_personal',
};
/** The one LAN route a device reaches before it is paired. */
const PAIR_PATH = '/pair';
/** What the setup listener serves, and all it serves. */
const SETUP_PATH = { PAGE: '/', CA: '/ca.crt' } as const;
/** How long a pairing code stays live, in minutes. */
const PAIRING_MINUTES = 5;
const PAIRING_MS = PAIRING_MINUTES * MS_PER_MINUTE;
/** How long a paired device's cookie lasts, in days. */
const DEVICE_COOKIE_DAYS = 365;
const DEVICE_COOKIE_MAX_AGE_S = DEVICE_COOKIE_DAYS * SECONDS_PER_DAY;
/** A device's `last_seen` is written at most this often. */
const LAST_SEEN_MS = 60_000;
/** The host certificate is made again this many days before its expiry. */
const RENEW_DAYS = 30;
const RENEW_MS = RENEW_DAYS * SECONDS_PER_DAY * MS_PER_SECOND;
/** The lock around every read-change-write of the files in PHONE_FILE; no session's (SESSION_ID). */
const PHONE_LOCK = '.phone';
/** A pairing code, a device token or a /health number: access.ts `newSecret`. */
const SECRET = /^[A-Za-z0-9_-]{43}$/;

const DEVICE_ID = /^d-[0-9a-f]{8}$/;
/** A device id's random part, in bytes (8 hex digits, DEVICE_ID). */
const DEVICE_ID_BYTES = 4;
/** A device's name, from the first of these its User-Agent matches. */
const DEVICE_NAMES: readonly (readonly [RegExp, string])[] = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/Macintosh/, 'Mac'],
  [/Windows/, 'Windows'],
  [/Linux|CrOS/, 'Linux'],
];
const UNKNOWN_DEVICE = 'device';
const PEM_BLOCK = {
  CERT: /-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\n/,
  KEY: /-----BEGIN PRIVATE KEY-----[A-Za-z0-9+/=\s]+-----END PRIVATE KEY-----\n/,
} as const;

/** `<root>/devices.json`: one entry per paired device. Its token is only in the device's cookie. */
export interface Device {
  id: string;
  /** From its User-Agent when it paired: `iPhone`, `Android`, … (`DEVICE_NAMES`). */
  name: string;
  /** SHA-256 of its token, hex. */
  token_sha256: string;
  created: string;
  last_seen: string;
}

/**
 * One entry of `devices.json` as read: one without a device id or its token's hash, or of another
 * shape, is left out, as before the schema.
 */
const DEVICE_SCHEMA = Joi.object<Device>({
  id: Joi.string().pattern(DEVICE_ID).required(),
  name: TEXT,
  token_sha256: TEXT.required(),
  created: TEXT,
  last_seen: TEXT,
});

/** `<root>/pairing.json`: the live pairing code, as its hash. */
interface Pairing {
  code_sha256: string;
  created: string;
  expires: string;
}

/** `pairing.json` as read: what makes it a live code (nothing reads `created` back). */
type LivePairing = Omit<Pairing, 'created'>;
const LIVE_PAIRING_SCHEMA = Joi.object<LivePairing>({
  code_sha256: TEXT.required(),
  expires: TEXT.required(),
});

/**
 * The name a phone reaches this computer by, lowercased (as browsers send it; the certificate and
 * the LAN listener's Host and Origin checks use it): TREE_WEB_HOST when set (tests use
 * `localhost`), else `<LocalHostName>.local` on macOS (`scutil`, the name Bonjour answers), else
 * `os.hostname()` up to its first dot, `.local` (Avahi on Linux, mDNS on Windows 10 and later).
 */
function lanHost(env: Record<string, string | undefined> = process.env): string {
  const forced = env.TREE_WEB_HOST?.trim();
  if (forced) return forced.toLowerCase();
  let name = '';
  if (process.platform === 'darwin') {
    const p = Bun.spawnSync(['scutil', '--get', 'LocalHostName'], {
      stdout: 'pipe',
      stderr: 'ignore',
    });
    if (p.exitCode === 0) name = p.stdout.toString().trim();
  }
  name ||= hostname().split('.')[0] ?? '';
  return `${name}.local`.toLowerCase();
}

/** The first non-internal IPv4 address: the setup URL's host (the phone trusts no name yet). */
function lanIpv4(): string | null {
  for (const list of Object.values(networkInterfaces()))
    for (const i of list ?? []) if (!i.internal && i.family === 'IPv4') return i.address;
  return null;
}

/**
 * Runs `fn` holding the phone files' lock, so the server and the CLI never
 * write over each other's change: a revoke undone by a `last_seen` write, a new pairing code
 * removed as the old one is used.
 */
function withPhoneLock<T>(root: string, fn: () => T): T {
  return withLock(root, PHONE_LOCK, fn);
}

/** A phone file's JSON, unchecked, or undefined when it is missing or not JSON. */
function readPhoneJson(root: string, name: string): unknown {
  try {
    return JSON.parse(readFileSync(join(root, name), 'utf8'));
  } catch {
    return undefined;
  }
}

/** Two hex SHA-256 digests compared in constant time. */
function sameDigest(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === SHA256_BYTES && y.length === SHA256_BYTES && timingSafeEqual(x, y);
}

// The TLS files.

/** Bun.serve's `tls` for the LAN listener, and what the setup listener hands out. */
export interface LanTls {
  /** The host certificate and its key, PEM. */
  cert: string;
  key: string;
  /** The authority's certificate, PEM (a client's `tls.ca`) and DER (what a phone downloads). */
  ca: string;
  caDer: Uint8Array;
  /** SHA-256 of `caDer`, uppercase hex with colons, as the phone shows it. */
  fingerprint: string;
  /** When the host certificate is due to be made again (RENEW_MS before it expires). */
  renewAt: number;
}

interface Identity {
  cert: string;
  key: string;
  x509: X509Certificate;
}

const spki = (key: KeyObject) => key.export({ format: 'der', type: 'spki' });

/** A TLS file's certificate and key when they belong together and the certificate is valid now. */
function readIdentity(file: string, now: number): Identity | null {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const cert = PEM_BLOCK.CERT.exec(text)?.[0];
  const key = PEM_BLOCK.KEY.exec(text)?.[0];
  if (!cert || !key) return null;
  try {
    const x509 = new X509Certificate(cert);
    if (!spki(createPublicKey(createPrivateKey(key))).equals(spki(x509.publicKey))) return null;
    if (now < Date.parse(x509.validFrom) || now >= Date.parse(x509.validTo)) return null;
    return { cert, key, x509 };
  } catch {
    return null;
  }
}

/**
 * `<root>/tls/`: the authority, which can sign for `host` alone, and the host certificate for `host`, made again when missing, within 30 days of its expiry, made
 * for another name or signed by another authority (tls.ts makes both). Each file holds a
 * certificate and its key, mode 0600. A new one is made outside the lock (WebCrypto is async) and
 * written under it only if no other process wrote a good one meanwhile. A new authority is named
 * `tree-web <profile> on <host>`, so a phone that trusts both profiles' tells them apart. One of an
 * older version could sign for any site: it is replaced and its key goes with the file, so what a
 * phone still trusts can sign nothing more; so is one for another host name. The phones then
 * install the new one (`OLD_AUTHORITY`).
 */
export async function ensureTls(
  root: string,
  host: string,
  profile: Profile = PROFILE.WORK,
  now = Date.now(),
): Promise<LanTls> {
  const dir = join(root, PHONE_FILE.TLS_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const keep = (file: string, fits: (id: Identity) => boolean) => {
    const id = readIdentity(file, now);
    return id && fits(id) ? id : null;
  };
  const put = (
    file: string,
    made: { cert: string; key: string },
    fits: (id: Identity) => boolean,
  ) =>
    withPhoneLock(root, () => {
      const other = keep(file, fits);
      if (other) return other;
      writeAtomic(file, `${made.cert}${made.key}`, OWNER_ONLY);
      const id = keep(file, fits);
      if (!id) throw new Error(`${file}: the certificate just made does not read back`);
      return id;
    });
  const authFile = join(dir, PHONE_FILE.AUTHORITY);
  const limited = (id: Identity) => isLimitedTo(id.x509.raw, host);
  const ca =
    keep(authFile, limited) ??
    put(authFile, await makeAuthority(`tree-web ${profile} on ${host}`, host), limited);
  const fits = (id: Identity) =>
    id.x509.subjectAltName === `DNS:${host}` &&
    Date.parse(id.x509.validTo) - now > RENEW_MS &&
    id.x509.verify(ca.x509.publicKey);
  const hostFile = join(dir, PHONE_FILE.HOST);
  const leaf = keep(hostFile, fits) ?? put(hostFile, await makeHostCert(ca, host), fits);
  return {
    cert: leaf.cert,
    key: leaf.key,
    ca: ca.cert,
    caDer: new Uint8Array(ca.x509.raw),
    fingerprint: ca.x509.fingerprint256,
    renewAt: Date.parse(leaf.x509.validTo) - RENEW_MS,
  };
}

/** Whether paired phones trust an authority `ensureTls` will replace. */
function oldAuthority(root: string): boolean {
  const id = readIdentity(join(root, PHONE_FILE.TLS_DIR, PHONE_FILE.AUTHORITY), Date.now());
  return id !== null && loadDevices(root).length > 0 && !isLimitedTo(id.x509.raw, lanHost());
}
const OLD_AUTHORITY =
  "The certificate your phones trust is made again now, for this computer's name alone (the old one could sign for any site). On each phone: remove the old tree-web certificate, then on the page press ^B ?, Pair a phone, and scan both codes. Then revoke the phone's old entry there.";

// The pairing code.

/** The live pairing code's record, or null (none, used, or past its expiry). */
function livePairing(root: string, now = Date.now()): LivePairing | null {
  const p = shaped(readPhoneJson(root, PHONE_FILE.PAIRING), LIVE_PAIRING_SCHEMA);
  return p && Date.parse(p.expires) > now ? p : null;
}

/**
 * Pair a phone closed with its code unused: drops the live code when it is `code` (any live one
 * without), so the listeners can follow at once. A code made since (`tw pair`, or the dialog in
 * another tab) stays live. Whether one was dropped.
 */
function dropPairing(root: string, code?: string, now = Date.now()): boolean {
  return withPhoneLock(root, () => {
    const live = livePairing(root, now);
    if (!live || (code !== undefined && !sameDigest(live.code_sha256, sha256(code)))) return false;
    rmSync(join(root, PHONE_FILE.PAIRING), { force: true });
    return true;
  });
}

export interface PairResult {
  host: string;
  lan_port: number;
  setup_port: number;
  /** The code (once, on stderr only) and the URL that carries it in its fragment. */
  code: string;
  pair_url: string;
  /** Where a phone downloads the authority: http on the LAN IPv4 (the host name without one). */
  setup_url: string;
  fingerprint: string;
  expires: string;
}

/**
 * A pairing's two URLs: the pairing link, with the code in its fragment (which no server ever
 * sees), and the setup page on the LAN IPv4 (the host name when there is none).
 */
function pairLinks(
  host: string,
  lanPort: number,
  setupPort: number,
  code: string,
): Pick<PairResult, 'pair_url' | 'setup_url'> {
  return {
    pair_url: `https://${host}:${String(lanPort)}${PAIR_PATH}#${code}`,
    setup_url: `http://${lanIpv4() ?? host}:${String(setupPort)}${SETUP_PATH.PAGE}`,
  };
}

/**
 * tw pair: the TLS files, then a new one-time pairing code that replaces any earlier one, live for
 * 5 minutes. Only its hash is written; the server's listeners follow the file.
 */
export async function pair(
  root: string,
  opts: {
    host: string;
    lanPort: number;
    setupPort: number;
    profile?: Profile;
    now?: number;
  },
): Promise<PairResult> {
  const now = opts.now ?? Date.now();
  const host = opts.host.toLowerCase();
  const tls = await ensureTls(root, host, opts.profile, now);
  const code = newSecret();
  const record: Pairing = {
    code_sha256: sha256(code),
    created: new Date(now).toISOString(),
    expires: new Date(now + PAIRING_MS).toISOString(),
  };
  withPhoneLock(root, () => {
    writeAtomic(join(root, PHONE_FILE.PAIRING), json(record), OWNER_ONLY);
  });
  return {
    host,
    lan_port: opts.lanPort,
    setup_port: opts.setupPort,
    code,
    ...pairLinks(host, opts.lanPort, opts.setupPort, code),
    fingerprint: tls.fingerprint,
    expires: record.expires,
  };
}

/**
 * Whether a server will act on this pairing: `up` (ours, on this root, with phone mode), `down`
 * (nothing, or something else, answers), `other-root` (a tree-web serving another root) or `old`
 * (this root's, of an older version).
 */
type PairServer = 'up' | 'down' | 'other-root' | 'old';

/** What `tw pair` says first about the server, or nothing when it is up. */
const PAIR_SERVER_SAYS: Record<PairServer, string | null> = {
  up: null,
  down: 'The server is not running: `tw up` starts it, with the LAN listeners.',
  'other-root':
    'The tree-web on this port serves another root, so nothing here will listen: set TREE_WEB_PORT, then `tw up`.',
  old: 'The running server is of an older version: `tw down`, then `tw up`.',
};

/** What `tw pair` says off macOS, where nothing makes sure that a phone finds `host` by its name. */
export const mdnsNote = (host: string, platform: string, named = process.env.TREE_WEB_HOST) =>
  platform === 'darwin' || named
    ? []
    : [
        `The phone must find this computer as ${host}: on Linux that needs mDNS (avahi-daemon), and in WSL also ports that Windows forwards. If it has another name, set TREE_WEB_HOST to it, then tw down, tw up.`,
      ];

/** What `tw pair` prints for the person with the phone (stderr): each URL, and its QR code. */
function pairingText(p: PairResult, server: PairServer): string {
  const until = new Date(p.expires).toLocaleTimeString();
  const says = PAIR_SERVER_SAYS[server];
  return [
    ...(says ? [says] : []),
    ...mdnsNote(p.host, process.platform),
    'Phone mode, on the same Wi-Fi:',
    `  1. Once per phone, install the authority: ${p.setup_url}`,
    `     It must show SHA-256 ${p.fingerprint}`,
    qrTerminal(p.setup_url),
    `  2. Then open (once, until ${until}): ${p.pair_url}`,
    qrTerminal(p.pair_url),
    '  3. On the phone, set up its passkey: it approves on that phone only.',
  ].join('\n');
}

// Paired devices.

/** The paired devices, read from the file every time: a revoke counts from the next request. */
export function loadDevices(root: string): Device[] {
  const list = readPhoneJson(root, PHONE_FILE.DEVICES);
  if (!Array.isArray(list)) return [];
  return list.flatMap((d: unknown) => {
    const device = shaped(d, DEVICE_SCHEMA);
    return device ? [device] : [];
  });
}

const writeDevices = (root: string, list: readonly Device[]) => {
  writeAtomic(join(root, PHONE_FILE.DEVICES), json(list), OWNER_ONLY);
};

/** `tw devices` and GET /api/phone: each paired device, without its token's hash. */
function listDevices(root: string): Omit<Device, 'token_sha256'>[] {
  return loadDevices(root).map(({ token_sha256: _hash, ...shown }) => shown);
}

/** A short name from a User-Agent (`DEVICE_NAMES`). */
function deviceName(userAgent: string): string {
  return DEVICE_NAMES.find(([re]) => re.test(userAgent))?.[1] ?? UNKNOWN_DEVICE;
}

/**
 * POST /pair: when `code` is the live pairing code, uses it up (it works once) and adds a device
 * named from `userAgent`. Returns the device and its new token (only the token's hash is kept),
 * or null for a wrong, used or expired code.
 */
export function redeemPairing(
  root: string,
  code: string,
  userAgent: string,
  now = Date.now(),
): { device: Device; token: string } | null {
  if (!SECRET.test(code)) return null;
  return withPhoneLock(root, () => {
    const live = livePairing(root, now);
    if (!live || !sameDigest(live.code_sha256, sha256(code))) return null;
    rmSync(join(root, PHONE_FILE.PAIRING), { force: true });
    const devices = loadDevices(root);
    let id: string;
    do id = `d-${randomBytes(DEVICE_ID_BYTES).toString('hex')}`;
    while (devices.some((d) => d.id === id));
    const token = newSecret();
    const at = new Date(now).toISOString();
    const device: Device = {
      id,
      name: deviceName(userAgent),
      token_sha256: sha256(token),
      created: at,
      last_seen: at,
    };
    writeDevices(root, [...devices, device]);
    return { device, token };
  });
}

/** The paired device whose token `token` is, or null; every hash is compared in constant time. */
function deviceByToken(root: string, token: string): Device | null {
  if (!SECRET.test(token)) return null;
  const digest = sha256(token);
  let found: Device | null = null;
  for (const d of loadDevices(root)) if (sameDigest(d.token_sha256, digest)) found = d;
  return found;
}

/** Sets `last_seen` when it is a minute old or more, on the file as it is now (a revoke wins). */
function touchDevice(root: string, device: Device, now = Date.now()): void {
  if (now - Date.parse(device.last_seen) < LAST_SEEN_MS) return;
  withPhoneLock(root, () => {
    const list = loadDevices(root);
    const d = list.find((x) => x.id === device.id);
    if (!d) return;
    d.last_seen = new Date(now).toISOString();
    writeDevices(root, list);
  });
}

/**
 * `tw revoke` (and Revoke on the page): forgets the device and its passkey; its next request gets
 * 401. Returns it, or null when unknown.
 */
export function revokeDevice(root: string, id: string): Device | null {
  return withPhoneLock(root, () => {
    const list = loadDevices(root);
    const left = list.filter((d) => d.id !== id);
    if (left.length === list.length) return null;
    writeDevices(root, left);
    const keys = loadPasskeys(root);
    const kept = keys.filter((k) => k.device !== id);
    if (kept.length !== keys.length) writePasskeys(root, kept);
    return list.find((d) => d.id === id) ?? null;
  });
}

/** The cookie that keeps a device paired: script can't read it, and it goes over https only. */
const deviceCookie = (profile: Profile, token: string) =>
  `${DEVICE_COOKIE[profile]}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${String(DEVICE_COOKIE_MAX_AGE_S)}`;

/** A cookie's value from a Cookie header, or null. */
function cookieValue(header: string | null, name: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

const HTML_HEAD =
  '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,">';

/**
 * GET /pair on the LAN: reads the code from the URL's fragment (which no server ever sees), drops
 * it from the history, and POSTs it once.
 */
const PAIR_JS = `
const code = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
const m = document.getElementById('m');
if (!code) m.textContent = 'No pairing code here: run tw pair, or Pair a phone on the computer, and open its link again.';
else
  fetch('${PAIR_PATH}', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  })
    .then(async (r) => {
      const b = await r.json();
      if (r.ok) location.replace(b.go);
      else m.textContent = b.error;
    })
    .catch((e) => (m.textContent = String(e)));
`;
const PAIR_HTML = `${HTML_HEAD}<title>tree web: pair</title>
<p id="m">Pairing…</p>
<script>${PAIR_JS}</script>
`;
/** GET / on the LAN from a phone that isn't paired, or no longer. */
const UNPAIRED_HTML = `${HTML_HEAD}<title>tree web: not paired</title>
<h1>This phone is not paired</h1>
<p>On the computer, open tree web, press ^B ? and choose Pair a phone. Then scan its two codes.</p>
`;

/** GET / on the setup listener: the download, the fingerprint to compare, and how to trust it. */
const setupHtml = (fingerprint: string) => `${HTML_HEAD}<title>tree web: trust this computer</title>
<h1>Trust this computer</h1>
<p><a href="${SETUP_PATH.CA}">Download the certificate</a>, once per phone.</p>
<p>Before you trust it, check that the phone shows this SHA-256, the one <code>tw pair</code>
printed:<br><code>${fingerprint}</code></p>
<h2>iPhone, iPad</h2>
<ol>
<li>Open this page in Safari, tap the link and allow the download.</li>
<li>Settings › General › VPN &amp; Device Management: install the downloaded profile.</li>
<li>Settings › General › About › Certificate Trust Settings: turn on full trust for it.</li>
</ol>
<h2>Android</h2>
<ol>
<li>Tap the link to download the file.</li>
<li>Settings › Security › More security settings › Encryption &amp; credentials › Install a
certificate › CA certificate, and pick the file (the order names differ a little by maker).</li>
</ol>
<p>Then open the pairing link from <code>tw pair</code> (it works once, for 5 minutes).</p>
`;

// ---- the server -----------------------------------------------------------------------------

/** One changed file in a watched repo. */
interface Tracked {
  /** The order files were first changed in: the page's row order. */
  seq: number;
  track: FileTrack;
  /** `mtime:size`, or `-` when the file is gone: a change means a write landed. */
  stat: string;
  lastWrite: number;
  diff: ParsedDiff;
  commit?: string;
  /** What the last `changes` event said, to send one only when something changed. */
  sig: string;
}

/** A dirty file whose diff is still to make: untracked or not, as `git status` said, and whether the watch's first sweep found it. */
interface Due {
  untracked: boolean;
  seed: boolean;
}

interface RepoWatch {
  path: string;
  head: string;
  files: Map<string, Tracked>;
  /** None when the system can't watch the folder: the poll alone finds its changes. */
  watcher: FSWatcher | undefined;
  debounce?: ReturnType<typeof setTimeout>;
  settle?: ReturnType<typeof setTimeout>;
  /** The diffs a sweep queued: made DIFF_BATCH at a time (`drain`). */
  due: Map<string, Due>;
  /** The sweep in flight (at most one per repo), and whether another was asked for meanwhile. */
  busy?: Promise<void>;
  again?: boolean;
  /** The drain in flight: a reader that needs every diff waits for it. */
  draining?: Promise<void>;
  /** The first sweep (with the index refresh): a reader waits for it, as nothing is listed before. */
  seeded: Promise<void>;
  /** What git said when the last sweep could not read the repo. */
  trouble?: string | undefined;
}

/** `mtime:size` of a file, or `-` when it is gone. */
const statKey = (st: { mtimeMs: number; size: number } | undefined): string =>
  st ? `${String(st.mtimeMs)}:${String(st.size)}` : '-';

/** Folders under <root> that are no session's and nothing the page shows: phone mode's certificates, the store's clone, the profile's templates. */
const NOT_SESSIONS: ReadonlySet<string> = new Set([
  PHONE_FILE.TLS_DIR,
  STORE_FILE.CLONE,
  WATCHING_DIR,
  TEMPLATES_DIR,
]);

/** What each session.json said of `closed`, by session, with the file's `mtime:size` when read. */
type ClosedCache = Map<string, { stat: string; closed: boolean }>;

/**
 * Every file and directory under <root> but dot files, at most three levels down, with `mtime:size`
 * (`d` for dirs). A closed session gives only its directory and its session.json: its windows,
 * `runs/` and `asks/` are not walked, as they never change and the page shows no closed session
 * (33 closed sessions were 3,260 of the 5,751 files stat'ed every 2 s). One that
 * reopens is walked again, from the scan that sees its session.json changed. `closed` keeps what
 * each session.json said, so one is read again only when its stat changed.
 */
export function scanRoot(root: string, closed: ClosedCache = new Map()): Map<string, string> {
  const seen = new Map<string, string>();
  /** Whether session dir `s` is closed; its session.json goes in `seen` either way. */
  const shut = (s: string): boolean => {
    const st = statSync(sessionFile(root, s), { throwIfNoEntry: false });
    if (!st) return false;
    const stat = statKey(st);
    seen.set(`${s}/session.json`, stat);
    const known = closed.get(s);
    if (known?.stat === stat) return known.closed;
    const now = isClosed(root, s);
    closed.set(s, { stat, closed: now });
    return now;
  };
  const walk = (rel: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      // writeAtomic's temp files: no SSE event, nothing on the page.
      if (e.name.startsWith('.')) continue;
      // Session images never change (named by their content) and the page asks for them by name.
      if (depth === 1 && e.name === 'assets') continue;
      if (depth === 0 && NOT_SESSIONS.has(e.name)) continue;
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (depth >= 2) continue;
        seen.set(path, 'd');
        if (depth > 0 || !shut(e.name)) walk(path, depth + 1);
      } else if (depth > 0 && !seen.has(path)) {
        // Root files are the server's and phone mode's (server.pid, devices.json…), no session's.
        const st = statSync(join(root, path), { throwIfNoEntry: false });
        if (st) seen.set(path, statKey(st));
      }
    }
  };
  walk('', 0);
  for (const s of closed.keys()) if (!seen.has(s)) closed.delete(s);
  return seen;
}

/** A log's `gen` has its birth time in microseconds. */
const US_PER_MS = 1000;
/** The byte of `\n`. */
const LF = 0x0a;

/**
 * A log pane from byte `from`, whole lines only; `next` is the `from` of the next read. `gen` names
 * the file (`tw run` writes a new one per run, see `execToLog`). The read starts over at 0 with
 * `reset: true` when the caller's `gen` (from an earlier read) is not the file's, or `from` is past
 * the end: the step ran again, and its new log may already be longer than the old offset.
 * ponytail: on a file system without birth times that reuses a freed inode at once, a re-run can
 * keep the same `gen`; macOS (APFS) does neither.
 */
function readLog(file: string, from: number, gen: string | null) {
  const fd = openSync(file, 'r');
  try {
    const st = fstatSync(fd);
    const now = `${String(st.ino)}.${String(Math.round(st.birthtimeMs * US_PER_MS))}`;
    const reset = from > st.size || (gen !== null && gen !== now);
    const start = reset ? 0 : from;
    const buf = Buffer.alloc(st.size - start);
    readSync(fd, buf, 0, buf.length, start);
    const end = buf.lastIndexOf(LF) + 1;
    return {
      text: buf.subarray(0, end).toString('utf8'),
      from: start,
      next: start + end,
      gen: now,
      ...(reset ? { reset: true } : {}),
    };
  } finally {
    closeSync(fd);
  }
}

// ---- the Monitor's command (tw watch) -------------------------------------------------------

/**
 * Writes `text` and a newline to stdout now, unbuffered (the Monitor reads it line by line); false
 * when stdout is gone (EPIPE: its reader closed). A full pipe blocks the write; it never fails it.
 */
function writeLine(text: string): boolean {
  const buf = Buffer.from(`${text}\n`);
  try {
    for (let at = 0; at < buf.length;) at += writeSync(1, buf, at);
    return true;
  } catch {
    return false;
  }
}

/** A chat `tw watch` follows. */
interface Followed {
  s: string;
  dir: string;
  file: string;
  /** Where its next read starts, and the file's generation then (see `readLog`). */
  from: number;
  gen: string | null;
  /** Page messages Claude has acked (any state) or replied to: they get no `delivered`. */
  handled: Set<string>;
}

/** The whole lines of a chat read, parsed; a line that does not parse is skipped. */
function parseLines(text: string): Record<string, unknown>[] {
  return text
    .split('\n')
    .slice(0, -1)
    .flatMap((l) => {
      try {
        const e: unknown = JSON.parse(l);
        return isObject(e) ? [e] : [];
      } catch {
        return [];
      }
    });
}

/** The command that follows the merge of chat line `e` (requests.ts `afterMerge`). */
function mergedNext(root: string, s: string, e: Record<string, unknown>): string {
  const repo = String(e.repo);
  const deploys = readConfig(root).deploy?.[repo] !== undefined;
  return afterMerge(s, loadSession(root, s), repo, Number(e.n), deploys);
}

/** The `tw do` that chat line `e` lets run: an approval of typed actions was given on the page. */
function approvedNext(root: string, s: string, e: Record<string, unknown>): string | undefined {
  if (e.kind !== CHAT_KIND.ANSWER || e.answer !== ANSWER.APPROVE || typeof e.ask !== 'string')
    return;
  if (!RUN_ID.test(e.ask) || !existsSync(askFile(root, s, e.ask))) return;
  const actions = loadAsk(askFile(root, s, e.ask)).do;
  return actions && doCommand(s, e.ask, actions);
}

/** What the agent needs beside page line `e`: a ❓'s text and picked label, and the next command. */
export function eventHint(
  root: string,
  s: string,
  e: Record<string, unknown>,
): { question?: string; label?: string; next?: string } {
  if (e.kind === CHAT_KIND.AGAIN) return { next: againCommand(root, s, e) };
  if (e.kind === CHAT_KIND.MERGED) return { next: mergedNext(root, s, e) };
  const approved = approvedNext(root, s, e);
  if (approved) return { next: approved };
  const next = whatNext(s, e);
  if (next !== undefined) return { next };
  if (e.kind !== CHAT_KIND.DECISION || typeof e.pane !== 'string') return {};
  try {
    const tree = readTree(join(root, s, e.pane), e.pane);
    const q = tree.questions.find((x) => x.id === e.q);
    if (!q) return {};
    const label = q.options.find((o) => o.id === e.option)?.label;
    const said = { question: q.text, ...(label === undefined ? {} : { label }) };
    if (label === undefined && typeof e.other === 'string') {
      const words = `tw decide ${s}:${paneRef(e.pane)} ${q.id} --new "<label>"`;
      const patch = isQuestionsPane(e.pane) ? '' : ' [--set <node>.change="…"]';
      return { ...said, next: `${words}${patch} --re ${String(e.id)}` };
    }
    // The option was applied by the server; a decide that failed is still to explain.
    if (RUN_ID.test(String(e.run)) && !loadRun(runFile(root, s, String(e.run))).ok)
      return { ...said, next: `tw summarize ${s} ${String(e.run)} --re ${String(e.id)}` };
    if (!isQuestionsPane(e.pane)) return said;
    return { ...said, next: `tw send ${s} "<your reply>" --re ${String(e.id)}` };
  } catch {
    return {}; // the pane went, or is being written: the line says enough by itself
  }
}

/** `hint` with the commands in it as they run from any folder. */
const runnableHint = (hint: { next?: string; progress?: string }) => ({
  ...hint,
  ...(hint.next === undefined ? {} : { next: runnable(hint.next) }),
  ...(hint.progress === undefined ? {} : { progress: runnable(hint.progress) }),
});

/** What a message the agent will work on adds: how to say so on the page, while nothing is `doing`. */
export const workHint = (
  root: string,
  s: string,
  e: Record<string, unknown>,
): { progress?: string } =>
  e.kind === CHAT_KIND.TEXT ||
  e.kind === CHAT_KIND.RUN ||
  e.kind === CHAT_KIND.MERGED ||
  typeof e.other === 'string'
    ? progressHint(root, s)
    : {};

/**
 * Hands `f`'s new lines to the agent, on start (`replay`) only the messages no Claude ack or reply
 * names yet: false when stdout is gone. Each page message printed is then acked `delivered`
 * through `chat`, unless one of Claude's lines (including an earlier `delivered`) names it.
 */
function handOn(root: string, f: Followed, text: string, replay: boolean): boolean {
  const entries = parseLines(text);
  for (const e of entries) {
    const reply = e.kind === CHAT_KIND.TEXT || e.kind === CHAT_KIND.SUMMARY;
    if (e.from === FROM.CLAUDE && typeof e.re === 'string' && (e.kind === CHAT_KIND.ACK || reply))
      f.handled.add(e.re);
  }
  for (const e of entries) {
    // An approval's answer is reported by the `tw ask` that waits for it, but one of typed actions
    // comes here too, with the command it lets run (which checks it again). A new passkey or phone is
    // the server's line, for the agent to tell the user.
    const access =
      e.from === FROM.CHAIN &&
      (e.kind === CHAT_KIND.PASSKEY || e.kind === CHAT_KIND.PAIRED || e.kind === CHAT_KIND.MERGED);
    const approved = e.from === FROM.USER ? approvedNext(root, f.s, e) : undefined;
    if (!access && (e.from !== FROM.USER || (e.kind === CHAT_KIND.ANSWER && !approved))) continue;
    // Handed on once it is checked, or never.
    if (e.kind === CHAT_KIND.WAITING || e.kind === CHAT_KIND.DROPPED) continue;
    const id = typeof e.id === 'string' && MSG_ID.test(e.id) ? e.id : undefined;
    if (replay && (id === undefined || f.handled.has(id))) continue;
    const own = eventHint(root, f.s, e);
    const lesson = lessonHint(root, f.s, e);
    // What a close asks for stays, before the lessons it may bring.
    if (e.kind === CHAT_KIND.CLOSE && own.next !== undefined && lesson.next !== undefined)
      lesson.next = `${own.next}; then ${lesson.next}`;
    const hint = { ...own, ...lesson, ...workHint(root, f.s, e) };
    if (!writeLine(JSON.stringify({ ...e, s: f.s, ...runnableHint(hint) }))) return false;
    if (id === undefined || f.handled.has(id)) continue;
    chat(root, f.s, {
      from: FROM.CLAUDE,
      kind: CHAT_KIND.ACK,
      re: id,
      state: ACK.DELIVERED,
    });
    f.handled.add(id);
  }
  return true;
}

/**
 * `tw watch <s>…`, the command the agent's Monitor runs: each page line of the sessions' chats
 * (`from: 'user'`, but an approval's `answer`) as one JSON line on stdout, with `s` added, the
 * Monitor's unit of notification; then the message is acked `delivered` (see `handOn`), so a crash
 * may repeat a message but never lose one. On start it prints each session's messages that came
 * while no watch ran, oldest first: those with an id and neither an ack nor a reply from Claude (a
 * line without an id never replays). Then it follows each chat, reading every WATCH_POLL_MS with
 * `readLog` (whole lines only); a chat not written yet is waited for, and one `readLog` resets
 * (replaced) is started over. It ends with 0 when stdout closes (the Monitor is gone) or it is
 * orphaned (its parent changed, or is launchd, pid 1), so a stale watch never acks what nobody
 * read; with 1 when a session's folder goes away. A session the page closes (`closed`) is followed
 * until its `close` line is handed on, then dropped, and the watch ends with 0 once it follows
 * none: so closing the session stops the Monitor. An unknown or closed session fails at once.
 */
async function watchSessions(root: string, sessions: string[]): Promise<number> {
  if (!sessions.length) throw new UsageError('watch <s> [<s2>]…: name the sessions to watch');
  // Each chat once: two readers of one chat would each print and ack its messages.
  let followed = [...new Set(sessions)].map((s): Followed => {
    const dir = sessionDir(root, s);
    if (isClosed(root, s))
      throw new UsageError(`session ${s} is closed on the page; new-session ${s} reopens it`);
    return {
      s,
      dir,
      file: join(dir, CHAT_FILE),
      from: 0,
      gen: null,
      handled: new Set(),
    };
  });
  const parent = process.ppid;
  // Bun reads the parent anew each time. A parent gone before this process looked is launchd too.
  const orphaned = () => process.ppid !== parent || process.ppid === 1;
  let beaten = 0;
  for (let replay = true; ; replay = false) {
    if (orphaned()) return 0;
    if (Date.now() - beaten >= HEARTBEAT_MS) {
      beaten = Date.now();
      for (const f of followed) beat(root, f.s);
    }
    const closed = new Set<Followed>();
    for (const f of followed) {
      if (!existsSync(f.dir)) {
        console.error(`session ${f.s} is gone (${f.dir}): no more messages to watch`);
        return 1;
      }
      // Looked at before the read: the page writes its `close` line first, so this read has it.
      if (isClosed(root, f.s)) closed.add(f);
      let read: ReturnType<typeof readLog> | undefined;
      try {
        read = existsSync(f.file) ? readLog(f.file, f.from, f.gen) : undefined;
      } catch {
        // Removed between the check and the read: the next poll looks again.
        closed.delete(f);
      }
      if (!read) continue;
      if (read.reset) f.handled.clear();
      if (!handOn(root, f, read.text, replay || read.reset === true)) return 0;
      f.from = read.next;
      f.gen = read.gen;
    }
    for (const f of closed) forgetBeat(root, f.s);
    followed = followed.filter((f) => !closed.has(f));
    if (!followed.length) return 0;
    await Bun.sleep(WATCH_POLL_MS);
  }
}

const respond = (status: number, body: unknown) =>
  Response.json(body, { status, headers: HEADERS });
const fail = (status: number, error: string) => respond(status, { error });

/** A query number ≥ 0, 0 when absent, null when malformed. */
function count(url: URL, name: string): number | null {
  const v = url.searchParams.get(name);
  if (v === null) return 0;
  return /^\d+$/.test(v) ? Number(v) : null;
}

/** Who sent a request: the local page (its token) or a paired device (its cookie, on the LAN listener). */
const CALLER = { PAGE: 'page', DEVICE: 'device' } as const;
type CallerKind = (typeof CALLER)[keyof typeof CALLER];

/** What a POST does, as `MAY` names it (a GET's read: `GET_READ`, `MAY_READ`). */
const POST_ACTION = {
  /** `event` kind text: a message into the chat. */
  TEXT: 'text',
  /** `event` kind run: a step to run. */
  RUN: 'run',
  /** `event` kind again: an expired approval asked once more. */
  AGAIN: 'again',
  /** `event` kind decision with an `option`: the decide chain on a ❓. */
  OPTION: 'option',
  /** `event` kind decision with `other`: an answer in words. */
  OTHER: 'other',
  /** `passkey/challenge|register`: set up the caller's own passkey. */
  PASSKEY: 'passkey',
  /** `asks/:id/challenge|answer`: approve (with the caller's own passkey) or decline. */
  ANSWER: 'answer',
  KILL: 'kill',
  CLOSE: 'close',
  /** `guard[/challenge]`: the guard's judge off (with the local page's passkey) or on. */
  GUARD: 'guard',
  /** `phone/pair[/challenge]`: a new pairing code (the host page's Pair a phone), with its passkey. */
  PAIR: 'pair',
  /** `phone/pair/cancel`: the page's code dropped unused, as Pair a phone closes. */
  PAIR_CANCEL: 'pair-cancel',
  /** `phone/devices/:id/revoke`: a paired device cut off, as `tw revoke`. */
  REVOKE: 'revoke',
  /** `store[/challenge]`: the store's URL set or changed, with the local page's passkey. */
  STORE: 'store',
} as const;
type PostAction = (typeof POST_ACTION)[keyof typeof POST_ACTION];

/**
 * The one place that decides what a POST may do, by who sent it. The local page may
 * do everything. A paired device answers the bell and nothing else: an approval, signed with its
 * own passkey (which it sets up itself, for its own origin), and a ❓'s option; never a message, a
 * run, an answer in words, a kill, a close, a pairing or a revoke, the guard's judge or the store's
 * URL. Anyone else has no access at all (`localGate`, `lanFetch`).
 */
const MAY: Readonly<Record<CallerKind, readonly PostAction[]>> = {
  [CALLER.PAGE]: Object.values(POST_ACTION),

  [CALLER.DEVICE]: [POST_ACTION.OPTION, POST_ACTION.PASSKEY, POST_ACTION.ANSWER],
};

/** Each POST action in words, for a 403. */
const POST_ACTION_TEXT: Readonly<Record<PostAction, string>> = {
  [POST_ACTION.TEXT]: 'send a message',
  [POST_ACTION.RUN]: 'ask for a run',
  [POST_ACTION.AGAIN]: 'ask for an approval again',
  [POST_ACTION.OPTION]: 'choose an option',
  [POST_ACTION.OTHER]: 'answer a ❓ in words',
  [POST_ACTION.PASSKEY]: 'set up a passkey',
  [POST_ACTION.ANSWER]: 'answer an approval',
  [POST_ACTION.KILL]: 'kill a pane or a window',
  [POST_ACTION.CLOSE]: 'close a session',
  [POST_ACTION.GUARD]: 'turn the guard’s judge off or on',
  [POST_ACTION.PAIR]: 'pair a phone',
  [POST_ACTION.PAIR_CANCEL]: 'cancel a pairing code',
  [POST_ACTION.REVOKE]: 'revoke a paired device',
  [POST_ACTION.STORE]: 'set the store',
};

/** Why `caller` may not do `action` (a 403's message), or null when `MAY` lets it. */
function refusal(caller: CallerKind, action: PostAction): string | null {
  if (MAY[caller].includes(action)) return null;
  return `a paired device may not ${POST_ACTION_TEXT[action]}: it answers the bell (approve, decline, or an option) and nothing else`;
}

/** What a GET reads, as `MAY_READ` names it: one name per GET route (see `startServer`). */
const GET_READ = {
  /** `/`: the page; on the LAN, a paired device's own view (phone.html). */
  VIEW: 'view',
  PAGE_JS: 'page.js',
  PHONE_JS: 'phone.js',
  /** `/health`: a device's carries `ok` alone. */
  HEALTH: 'health',
  /** `/events`: a device's carries `ping` and the `fs` events of `BELL_PATH` only. */
  EVENTS: 'events',
  /** `/api/sessions`: a device's carries each session's id and pending count only. */
  SESSIONS: 'sessions',
  /** `/api/phone`: the paired devices, as `tw devices`. */
  DEVICES: 'devices',
  WINDOWS: 'windows',
  PANE: 'pane',
  PENDING: 'pending',
  PREVIEW: 'preview',
  CHAT: 'chat',
  RUNS: 'runs',
  CHANGES: 'changes',
  COMMITS: 'commits',
  ASSET: 'asset',
  /** `passkey`: whether the caller has its own. */
  PASSKEY: 'passkey',
  /** `asks/:id`: an approval request. */
  ASK: 'ask',
  /** `/api/store` and `/api/s/:s/store`: the store setting, and where the session's code stands. */
  STORE: 'store',
} as const;
type GetRead = (typeof GET_READ)[keyof typeof GET_READ];

/**
 * A condition on a read `MAY_READ` gives only while it holds, checked on every request
 * from the records on disk (`READ_WHEN_HOLDS`), never cached: what ends it refuses the read from
 * the next request on.
 */
const READ_WHEN = {
  /**
   * A session image an approval's pinned copy shows (an `<img>` of the copy as the server renders
   * it), while that approval is open (pending, not expired) and the copy still as asked.
   */
  SHOWN_BY_OPEN_ASK: 'shown-by-open-ask',
} as const;
type ReadWhen = (typeof READ_WHEN)[keyof typeof READ_WHEN];
/** A `MAY_READ` entry: a read always, or only `when` its condition holds. */
type ReadRule = GetRead | { read: GetRead; when: ReadWhen };
/** What a GET reads, for a condition: an image's session and name. */
interface ReadTarget {
  s: string;
  name: string;
}

/**
 * The one place that decides what a GET may read, by who sent it, as `MAY` does for a
 * POST. The local page reads everything. A paired
 * device reads only what its bell view (phone.ts) needs: the view and its script, `/health`,
 * `/events`, the sessions, what waits in one, an approval request and its own passkey's state,
 * and a session image only while an open approval's pinned copy shows it (`READ_WHEN`: the view
 * shows those copies, ❓7). Never a pane, a preview, the chat, runs, changes, commits, any other
 * image, the page's script or the device list.
 */
const MAY_READ: Readonly<Record<CallerKind, readonly ReadRule[]>> = {
  [CALLER.PAGE]: Object.values(GET_READ),

  [CALLER.DEVICE]: [
    GET_READ.VIEW,
    GET_READ.PHONE_JS,
    GET_READ.HEALTH,
    GET_READ.EVENTS,
    GET_READ.SESSIONS,
    GET_READ.PENDING,
    GET_READ.ASK,
    GET_READ.PASSKEY,
    { read: GET_READ.ASSET, when: READ_WHEN.SHOWN_BY_OPEN_ASK },
  ],
};

/** Whether each `READ_WHEN` holds for a read of `at`, from `root`'s records as they are now. */
const READ_WHEN_HOLDS: Readonly<Record<ReadWhen, (root: string, at: ReadTarget) => boolean>> = {
  [READ_WHEN.SHOWN_BY_OPEN_ASK]: (root, at) => openAskImages(root, at.s).has(at.name),
};
/** Each `READ_WHEN` in words, for a 403. */
const READ_WHEN_TEXT: Readonly<Record<ReadWhen, string>> = {
  [READ_WHEN.SHOWN_BY_OPEN_ASK]: 'while an open approval’s pinned copy shows it',
};

/** Each GET read in words, for a 403. */
const GET_READ_TEXT: Readonly<Record<GetRead, string>> = {
  [GET_READ.VIEW]: 'the page',
  [GET_READ.PAGE_JS]: 'the page’s script',
  [GET_READ.PHONE_JS]: 'the phone’s script',
  [GET_READ.HEALTH]: 'the server’s health',
  [GET_READ.EVENTS]: 'the event stream',
  [GET_READ.SESSIONS]: 'the sessions',
  [GET_READ.DEVICES]: 'the paired devices',
  [GET_READ.WINDOWS]: 'the windows',
  [GET_READ.PANE]: 'a pane',
  [GET_READ.PENDING]: 'what waits',
  [GET_READ.PREVIEW]: 'a ❓’s previews',
  [GET_READ.CHAT]: 'the chat',
  [GET_READ.RUNS]: 'the runs',
  [GET_READ.CHANGES]: 'the changed files',
  [GET_READ.COMMITS]: 'the commits',
  [GET_READ.ASSET]: 'a session image',
  [GET_READ.PASSKEY]: 'its passkey',
  [GET_READ.ASK]: 'an approval request',
  [GET_READ.STORE]: 'the store',
};

/**
 * Why `caller` may not read `read` (a 403's message), or null when `MAY_READ` lets it: always, or
 * when a condition of its holds for `at` (what the GET reads) in `root`'s records now.
 */
function readRefusal(
  caller: CallerKind,
  read: GetRead,
  root: string,
  at?: ReadTarget,
): string | null {
  const rules = MAY_READ[caller].filter((r) => (typeof r === 'string' ? r : r.read) === read);
  const holds = (r: ReadRule) =>
    typeof r === 'string' || (at !== undefined && READ_WHEN_HOLDS[r.when](root, at));
  if (rules.some(holds)) return null;
  const what = GET_READ_TEXT[read];

  const only = rules.flatMap((r) => (typeof r === 'string' ? [] : [READ_WHEN_TEXT[r.when]]));
  const may = only.length ? `read ${what} only ${only.join(' or ')}` : `not read ${what}`;
  return `a paired device may ${may}: it answers the bell and reads only what the bell shows`;
}

/**
 * The `fs` paths a paired device's event stream carries: what `pendingItems` reads, so
 * what can change the bell: a session's dir, its `session.json` (closed, the pinned shas) and
 * `chat.jsonl` (an answer in words and Claude's reply to it), its asks, a window's dir and a tree
 * pane. Not a run, a log, an md pane or anything else under the root; and no `changes` event.
 */
export const BELL_PATH =
  /^[a-z0-9-]+(?:\/(?:session\.json|chat\.jsonl|asks(?:\/\d{8}-\d{6}-[0-9a-f]{4}\.json)?|\d+-[\w-]+(?:\/\d+-[\w-]+\.tree\.json)?))?$/;

/** The action of an `event` POST, from its body; null for a kind it doesn't know (400). */
function eventAction(body: Record<string, unknown>): PostAction | null {
  if (body.kind === CHAT_KIND.TEXT) return POST_ACTION.TEXT;
  if (body.kind === CHAT_KIND.RUN) return POST_ACTION.RUN;
  if (body.kind === CHAT_KIND.AGAIN) return POST_ACTION.AGAIN;
  if (body.kind === CHAT_KIND.DECISION)
    return body.other === undefined ? POST_ACTION.OPTION : POST_ACTION.OTHER;
  return null;
}

/** What a route needs of the Bun server that took the request. */
interface Srv {
  port: number | undefined;
  timeout: (req: Request, seconds: number) => void;
}
type Listener = ReturnType<typeof Bun.serve>;

/** How long a passkey registration challenge stays good. */
const REGISTER_CHALLENGE_MS = 120_000;
/** How long a challenge to pair a phone stays good. */
const PAIR_CHALLENGE_MS = 120_000;
/** How long a challenge to turn the guard's judge off stays good (once, for its session). */
const GUARD_CHALLENGE_MS = 120_000;
/** The 409 for an act that needs the caller's own passkey (an approval, the judge off) without one. */
const SET_UP_PASSKEY = 'set up a passkey first';
/** The passkey's WebAuthn user id, in random bytes. */
const PASSKEY_USER_ID_BYTES = 16;
/** How long a page request may wait for the guard (its judge takes seconds), in seconds. */
const GUARD_WAIT_S = 180;
/** A waiting message is given up after this many tries that failed while the guard read HARMLESS. */
const MAX_TRIES = 3;
const HARMLESS = 'a line with nothing in it';
/**
 * How long a page request may wait for a save (the guard, a pull and a push) or a store's clone, in
 * seconds: Bun allows at most 255.
 */
const STORE_WAIT_S = 240;
/** How long a challenge to set the store stays good (once, for its URL). */
const STORE_CHALLENGE_MS = 120_000;
/** `/api/store/challenge`, in path segments. */
const STORE_CHALLENGE_SEGS = 3;
/** `/api/s/<s>`: the path segments before a session route's own (`<what>[/<a>[/<b>]]`). */
const SESSION_SEGS = 3;
/**
 * A route's own `<what>/<a>/<b>`, in segments: a session's, or `devices/<id>/revoke` past
 * `/api/phone`.
 */
const WHAT_A_B = 3;

export interface TreeWebServer {
  port: number;
  url: string;
  stop: () => void;
  /**
   * Phone mode after syncing the listeners with <root>'s files now (the poll does it every 2 s):
   * the host name, and the LAN and setup ports listening (null when not).
   */
  phone: () => Promise<{
    host: string;
    lan: number | null;
    setup: number | null;
  }>;
}

/**
 * The server: the page's listener on 127.0.0.1:<port>, and phone mode's two on 0.0.0.0, which run
 * only as <root>'s files say (checked on every change under <root> and every 2 s):
 *   - the setup listener, http on <setup port>, while a pairing code is live (`tw pair`'s for its
 *     5 min; Pair a phone's until the dialog closes with it unused, POST /api/phone/pair/cancel):
 *     GET / (how to install the authority, its SHA-256) and GET /ca.crt (the authority, DER),
 *     else 404; nothing private;
 *   - the LAN listener, https on <lan port> with <root>/tls's host certificate, while a code is
 *     live or a device is paired. Host must be <host>:<lan port> (lowercased, e.g.
 *     my-mac.local:4318), else 403; a POST also needs Origin https://<host>:<lan port>, else 403.
 *     GET /pair is a page that POSTs the code in its URL's fragment to POST /pair {code}, which
 *     uses the live code up and pairs the device: cookie `tw_device`, personal's
 *     `tw_device_personal` (`DEVICE_COOKIE`; HttpOnly, Secure, SameSite=Strict, a year) and
 *     {ok, device, name, go: '/'}; 401 for a wrong, used or expired code. Every other request
 *     needs a paired device's cookie (else 401, from the very next request after `tw revoke` or
 *     Revoke on the page; a revoked device's event stream is closed), and is then routed as below,
 *     but GET / is the phone's own view (phone.html, which loads /phone.js: the bell across the
 *     open sessions, nothing else), never the page.
 * With no live code and no device, nothing listens on the LAN.
 *
 * On 127.0.0.1 every request needs the page's token (access.ts), else 401, but GET / and /enter (the
 * page that takes `tw up`'s link), POST /enter {code} → {token}, and /health ({ok, pid}, and `proof`
 * for ?n=).
 *
 * Who may POST what is decided in one place, `MAY` (403 otherwise): the local page (its token)
 * everything; a paired device answers the bell and nothing else: its own passkey's set up, an approval signed with it
 * (or a decline), and a ❓'s option. Its answer and its decision are chat lines `source: page`
 * with `device: {id, name}`; its passkey's set-up is the chain's line (`from: chain`, no source),
 * with `device` too. Who may GET what is decided in one place too, `MAY_READ` (403 otherwise): the
 * page everything; a paired device only what its bell
 * needs: GET /, /phone.js, /health ({ok} alone), /events (`ping`, and only the `fs` events of
 * `BELL_PATH`; no `changes`), /api/sessions ([{id, pending}] alone), and under /api/s/:s
 * `pending`, `asks/:id` (with its pinned copies' HTML: the phone shows what the approval would
 * post), `passkey`, and `asset/:name` only while a pinned copy of an open approval there (pending,
 * not expired, the copy still as asked) shows that image, checked from the records on each
 * request (`READ_WHEN`); otherwise 403, again from the request after an answer, a cancel or the
 * expiry.
 *
 * Routes (on 127.0.0.1, Host must be 127.0.0.1:<port> or localhost:<port>, else 403; a POST also
 * needs that Origin, else 403; a bad id or path is 400; a body over 8 KB is 413):
 *   GET  /                          page.html, or a placeholder until it exists (a device: phone.html)
 *   GET  /page.js, /phone.js        page.ts, phone.ts, bundled for the browser by Bun on each load
 *   GET  /health                    {ok, pid, root, port} (a device: {ok})
 *   GET  /events?key=               SSE: `fs` {path, gone?}, `changes` (see `announce`), `repos` {s}
 *                                   (see `tellRepos`), `ping` {} every 5 s
 *                                   (a device: `ping` and `BELL_PATH`'s `fs`)
 *   GET  /api/sessions              [{id, ...session.json, chat: lines, entries: n, pending: n,
 *                                   last: ISO}]; `entries` counts the chat lines but Claude's acks;
 *                                   a repo whose folder is gone has `gone: true`; a closed session
 *                                   is left out; `unwatched` {text, paste} while no tw watch follows
 *                                   it (a device: [{id, pending, unwatched?: true,
 *                                   blocked?: {title, why}}])
 *   GET  /api/phone                 Pair a phone: {host, lan, setup (the ports listening, or null),
 *                                   error?, pairing: {expires} | null (never the code), devices: as
 *                                   tw devices}; the page only (`MAY_READ`: a device 403)
 *   POST /api/phone/pair/challenge  {sign}: what the local page's passkey signs to pair a phone, or
 *                                   null while none is set up; the page only (403)
 *   POST /api/phone/pair {challenge, assertion}   signed so (400 without, once a passkey is set
 *                                   up): a new pairing code, as tw pair (it replaces any live one), and
 *                                   the listeners started: {...tw pair's fields with the ports
 *                                   listening, code and pair_url included, qr: {setup, pair} as SVG};
 *                                   the one answer that carries the code; the page only (403), 503
 *                                   when the LAN listeners can't start
 *   POST /api/phone/pair/cancel {code?}   Pair a phone closed with its code unused: drops the live
 *                                   code when it is `code` (any live one without; a newer one from
 *                                   tw pair stays) and syncs the listeners at once (setup stops, LAN
 *                                   too with no phone paired): {dropped, lan, setup}, 200 with no
 *                                   live code too, never the code; the page only (403)
 *   POST /api/phone/devices/:id/revoke   as tw revoke: {revoked, name, devices: n left}; its next
 *                                   request is 401 and its event stream ends; the page only (403),
 *                                   404 for a device not paired
 *   GET  /api/s/:s/windows         [{id, n, name, panes: [PaneInfo]}…], the virtual progress (with its
 *                                 `items`) first and 9-changes last; a virtual `runs` before the first run
 *   GET  /api/s/:s/w/:w/:p          a pane: tree {html, problems}, md {html},
 *                                   log ?from=&gen= {text, from, next, gen, reset?} (see `readLog`)
 *   GET  /api/s/:s/pending          what waits on the user, in order (see `pendingItems`)
 *   GET  /api/s/:s/pending/preview?pane=&q=   what each option of one ❓ would redraw, and
 *                                   `elsewhere`: a line per repo whose folder is gone and whose code
 *                                   was read in another checkout; 410 and what to do when there is none
 *   GET  /api/s/:s/chat?from=n      {entries, next}; Claude's text lines with `html` (markdown); a
 *                                   line whose run, approval or guard record isn't here with
 *                                   `record: false`, and `resume_held` when a resume held it
 *   GET  /api/s/:s/runs[/:id]       run records with `needs_summary`, `summary_html` added when
 *                                   summarized
 *   GET  /api/s/:s/changes[?base=mr][&repo=&path=[&context=full]]   the changed files, or one
 *                                   file's hunks (with the whole file as context: git diff -U<large>);
 *                                   while a repo's folder is gone the list has `gone`, what to do,
 *                                   and a file of that repo is 410
 *   GET  /api/s/:s/commits?q=hex,…  {hex: {repo, sha}} for each that is a commit of a session repo
 *   GET  /api/s/:s/asset/:name      a session image (an issue's upload, or a `tw shot`), cached for
 *                                   good (a device: only one an open approval's pinned copy shows,
 *                                   `no-store`; else 403)
 *   POST /api/s/:s/event            {kind: text|run|decision|again, …}: chat line with an `id` (+ decide
 *                                   run, with `needs_summary`; a decision with `other` is guarded and
 *                                   never changes the tree), `source: page` from the page (its
 *                                   token) or a device, else `script`; 409 once the session is
 *                                   closed; a device's text, run or `other` is 403
 *   GET  /api/s/:s/passkey          {registered, created?}: the caller's own (the page's, a device's)
 *   POST /api/s/:s/passkey/challenge|register   set up the caller's own passkey: the page's on
 *                                   http://localhost:<port> (RP ID localhost), a device's on its LAN
 *                                   origin (RP ID its host name); 409 once that one is set; every
 *                                   open session's chat says so
 *   GET  /api/s/:s/asks/:id         an approval request, without its challenge or signature; its
 *                                   pinned copies rendered, each with `matches` (still as asked);
 *                                   `passkey`: whether the caller has its own; `shown`: what
 *                                   approving this text signs (`signedText`)
 *   POST /api/s/:s/asks/:id/challenge {shown} | answer    the options for the caller's own passkey
 *                                   only (409 when `shown` is not the ask's text now);
 *                                   approve (signed with it, on its RP ID and origin: another's is
 *                                   400; 409 when a pinned copy changed) or decline; the page or a
 *                                   device (named in the record and the chat line)
 *   POST /api/s/:s/kill/:w[/:p]     ^B & or ^B x after the page's yes: deletes the window dir or the
 *                                   pane (its window too when it was the last); the page only (403),
 *                                   409 while a running chain writes there, 404 for one not listed
 *   POST /api/s/:s/close {save?}    ^B s, x on the page after its yes: a `close` chat line, then
 *                                   `closed` in session.json, so its `tw watch` ends (see
 *                                   `watchSessions`); the page only (403), 409 once closed. With
 *                                   `save: true` it saves first (`tw save`, no passkey: the store
 *                                   is one the user chose): 409 with no store set; when the save
 *                                   is ✗, a `save` chat line {run, closed: false} and 502 {error,
 *                                   run} (the session stays open); else closed as without, the
 *                                   `close` line with `save: {run, level}`, the answer with
 *                                   `save: {run, url, commit, …}`
 *   GET  /api/s/:s/store            {store: url | null, repos: [{name, branch, ahead, dirty,
 *                                   missing?}]}: what the close prompt warns about (commits not
 *                                   pushed, changes not committed); `branch` is null on a detached
 *                                   HEAD, and a checkout that is not there is `missing: true` with
 *                                   null, 0, 0; the page only (403)
 *   GET  /api/store                 the store: {url: null}, or {url, set, by, clone, last:
 *                                   {commit, at, subject} | null, ahead}; the page only (403)
 *   POST /api/store/challenge {url}   the options for the local page's passkey, with a challenge for
 *                                   that URL (2 min, used once); 400 for a URL the store refuses,
 *                                   409 for a public repo or with no passkey set up; the page only
 *   POST /api/store {url, challenge, assertion}   that passkey's signature over a challenge made for
 *                                   this URL (400 when it doesn't hold), then the public check
 *                                   before anything is written, the clone and store.json `by: page`
 *                                   (409 when one of them refuses): {ok, store}, `store.note` when
 *                                   the clone is in full or a GitLab protects the branch against the
 *                                   user's push; the page only (403)
 *   POST /api/s/:s/guard/challenge  the options for the local page's passkey, with a challenge for
 *                                   this session (2 min, used once); 409 with no passkey set up or
 *                                   the judge off already
 *   POST /api/s/:s/guard            {mode: 'off', challenge, assertion} (that passkey's signature,
 *                                   checked as an approval's: 400 when it doesn't hold) or {mode:
 *                                   'on'} (no passkey): `guard` in session.json, then a chat line
 *                                   {kind: guard, mode} that `tw watch` hands on; the page only
 *                                   (403), 409 once closed or in that mode already
 */
export function startServer(opts: {
  root: string;
  port: number;
  /**
   * The profile it serves (default work): the page names it, and it names the passkey set up, the
   * paired phone's cookie and a new authority, and gives phone mode's default ports.
   */
  profile?: Profile;
  /** A save's and the store's stand-ins (git, the time, the host), in tests. */
  save?: SaveOptions;
  /** Phone mode's host name (default `lanHost()`), LAN and setup ports (0: any free, for tests). */
  host?: string;
  lanPort?: number;
  setupPort?: number;
  /** The `ping` interval; tests shorten it. */
  heartbeatMs?: number;
  /** The rescan interval (and the check for lost runs); tests shorten it. */
  pollMs?: number;
  /** How often the open requests are read from their host; tests shorten it. */
  requestMs?: number;
  /** How long after a failed check the guard is asked again for what waits; tests shorten it. */
  recheckMs?: number;
  /** node:fs's watch; tests give one that fails. */
  watch?: typeof watch;
  /** Called after each rescan of <root>; tests count them. */
  onRescan?: () => void;
}): TreeWebServer {
  const root = resolve(opts.root);
  const profile = opts.profile ?? PROFILE.WORK;
  const lanPort = opts.lanPort ?? PROFILE_PORTS[profile].lan;
  const setupPort = opts.setupPort ?? PROFILE_PORTS[profile].setup;
  privateRoot(root);
  const token = pageToken(root);
  const encoder = new TextEncoder();
  const clients = new Set<ReadableStreamDefaultController<Uint8Array>>();
  /** The event streams of paired devices (LAN), by device id: a revoke closes them. */
  const deviceStreams = new Map<ReadableStreamDefaultController<Uint8Array>, string>();
  const sessions = new Map<string, Session>();
  const watches = new Map<string, RepoWatch>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  // ponytail: kept for the server's life; one entry per (repo, sha, file) a tree pane cites.
  const shown = new Map<string, string | null>();
  const trees = new Map<string, { key: string; html: string; problems: string[] }>();
  let order = 0;
  let decisions: Promise<unknown> = Promise.resolve();

  const later = (ms: number, fn: () => void) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
  };
  /** `chunk` to every event stream; to a paired device's only when `devices` (see `emit`). */
  const push = (chunk: Uint8Array, devices = true) => {
    for (const c of clients) {
      if (!devices && deviceStreams.has(c)) continue;
      try {
        c.enqueue(chunk);
      } catch {
        clients.delete(c);
      }
    }
  };
  /** An event to every stream but a paired device's, which hears only an `fs` of `BELL_PATH`. */
  const emit = (event: 'fs' | 'changes' | 'repos', data: object) => {
    const bell = event === 'fs' && BELL_PATH.test(String(field(data, 'path')));
    push(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`), bell);
  };
  /** `git show` at a pinned sha never changes; "not there" is kept only when git said it. */
  const show: Show = (path, sha, file) => {
    const key = `${path}\0${sha}\0${file}`;
    const kept = shown.get(key);
    if (kept !== undefined) return kept;
    const text = gitShow(path, sha, file);
    if (text !== null || isCheckout(path)) shown.set(key, text);
    return text;
  };

  /** `{deleted: true}` for a tracked file the work tree no longer has (its stat is `-`). */
  const gone = (f: Tracked): { deleted?: true } => (f.stat === '-' ? { deleted: true } : {});

  /**
   * SSE `changes`, once per session holding the repo:
   * `{s, repo, path, state, add, del, hunks: Hunk[], commit?, deleted?, dropped?}`. `deleted: true`
   * while the work tree has no such file. `dropped: true` is the last event of a `reverted` file,
   * 2 s after it turned reverted: remove its row.
   */
  const announce = (w: RepoWatch, path: string, f: Tracked, dropped = false) => {
    for (const [s, session] of sessions) {
      for (const r of session.repos) {
        if (r.path !== w.path) continue;
        emit('changes', {
          s,
          repo: r.name,
          path,
          state: f.track.state,
          add: f.diff.add,
          del: f.diff.del,
          hunks: f.diff.hunks,
          ...(f.commit ? { commit: f.commit } : {}),
          ...gone(f),
          ...(dropped ? { dropped: true } : {}),
        });
      }
    }
  };

  /** Whether `w` is still its repo's watch: a sweep checks it after each git call it awaited. */
  const live = (w: RepoWatch) => watches.get(w.path) === w;
  const unwatch = (w: RepoWatch) => {
    clearTimeout(w.debounce);
    clearTimeout(w.settle);
    w.watcher?.close();
    watches.delete(w.path);
  };
  /** Said once, though several git calls of a sweep can find the repo gone; `tellRepos` tells the page. */
  const repoGone = (w: RepoWatch) => {
    if (!live(w)) return;
    unwatch(w);
    console.error(`changes: ${w.path} is gone; stopped watching it`);
  };
  /** A git call of the sweep threw: the repo is gone (the watch ends), or the log says why. */
  const sweepFailed = (w: RepoWatch, err: unknown) => {
    if (!isCheckout(w.path)) repoGone(w);
    else if (live(w)) {
      w.trouble = message(err);
      console.error(`changes: ${w.path}: ${w.trouble}`);
    }
  };
  /** A file the first sweep found, whose diff waits its turn: listed meanwhile as `changed`, no diff. */
  const listWaiting = (w: RepoWatch, path: string, head: string, stat: string) => {
    const diff = parseUnifiedDiff('');
    const track: FileTrack = { state: 'changed', head };
    w.files.set(path, {
      seq: ++order,
      track,
      stat,
      lastWrite: 0,
      diff,
      sig: '',
    });
  };

  /** A file that just turned `reverted`: its row goes DROP_REVERTED_MS later, unless it changed again. */
  const dropIfReverted = (w: RepoWatch, path: string, was: FileTrack | null, now: FileTrack) => {
    if (now.state !== 'reverted' || was?.state === 'reverted') return;
    later(DROP_REVERTED_MS, () => {
      const cur = w.files.get(path);
      if (cur?.track.state !== 'reverted') return;
      w.files.delete(path);
      announce(w, path, cur, true);
    });
  };

  /**
   * One file's new diff `text` (made from the work tree at `at.st`; '' when git lists it no more)
   * into the watch, announced when its state, commit or diff changed. diff.ts's `fileState` decides
   * the state; the first sweep's (`at.seed`) dirty files are `changed`.
   */
  const apply = (
    w: RepoWatch,
    path: string,
    text: string,
    at: { st: Stats | undefined; seed: boolean },
  ) => {
    const { st, seed } = at;
    const f = w.files.get(path);
    // A write that left no diff, on a file not listed (or listed only to wait for its diff).
    if (!text && !f?.sig) {
      w.files.delete(path);
      return;
    }
    const now = Date.now();
    const stat = statKey(st);
    const written = stat !== f?.stat;
    const lastWrite = seed ? 0 : written ? Math.min(now, st?.mtimeMs ?? now) : f.lastWrite;
    const prev = f?.track ?? null;
    const head = w.head;
    const track: FileTrack = seed
      ? { state: 'changed', head }
      : fileState(prev, { at: now, lastWrite, head, empty: !text });
    // The HEAD that first showed the diff empty: the commit that took the change.
    const commit = track.state === 'committed' ? (track.emptyHead ?? head) : undefined;
    const diff = parseUnifiedDiff(text);
    const sig = JSON.stringify([track.state, commit, diff]);
    const next: Tracked = {
      seq: f?.seq ?? ++order,
      track,
      stat,
      lastWrite,
      diff,
      sig,
      ...(commit ? { commit } : {}),
    };
    w.files.set(path, next);
    if (sig !== f?.sig) announce(w, path, next);
    dropIfReverted(w, path, prev, track);
  };

  /** One queued diff, from git now (the stat taken first, so a later write reads as one), then `apply`. */
  const fillOne = async (w: RepoWatch, path: string, due: Due) => {
    try {
      const st = statSync(join(w.path, path), { throwIfNoEntry: false });
      const diff = diffArgs('HEAD', path, due.untracked);
      const text = (await runGit(diff, { cwd: w.path, env: GIT_ENV })).out;
      if (live(w)) apply(w, path, text, { st, seed: due.seed });
    } catch (err) {
      sweepFailed(w, err);
    }
  };

  /**
   * Makes the diffs in `due`, DIFF_BATCH git processes at a time, until none is left (480
   * untracked files are 480 diffs). One drain at a time per watch: a second caller (a reader, or the
   * next sweep) gets the one running, which also takes what was queued meanwhile.
   */
  const drain = (w: RepoWatch): Promise<void> => {
    if (w.draining) return w.draining;
    if (!w.due.size) return Promise.resolve();
    const run = async () => {
      while (w.due.size && live(w)) {
        const batch = [...w.due].slice(0, DIFF_BATCH);
        for (const [path] of batch) w.due.delete(path);
        await Promise.all(batch.map(([path, due]) => fillOne(w, path, due)));
      }
    };
    w.draining = run().finally(() => {
      w.draining = undefined;
    });
    return w.draining;
  };

  /** A sweep at the earliest end of `editing` among the repo's files, so that one turns `changed` on time. */
  const settleLater = (w: RepoWatch) => {
    const ends = [...w.files.values()]
      .filter((t) => t.track.state === 'editing')
      .map((t) => t.lastWrite + EDITING_MS);
    clearTimeout(w.settle);
    if (!ends.length) return;
    w.settle = setTimeout(
      () => {
        void sweep(w);
      },
      Math.max(0, Math.min(...ends) - Date.now()) + SETTLE_MARGIN_MS,
    );
  };

  /**
   * `git update-index -q --refresh`, once per watch, at its start, with optional locks allowed: the
   * index then holds the stat of every file whose content matches it. The sweep's `git status` runs
   * without them (GIT_ENV) and never writes the index back, so an index left stale (a fresh clone, a
   * fetch's racily clean entries) made each status read those files again, every poll
   * (1.72 s in a 371 MB clone, 0.02 s once refreshed). An index another git holds
   * (its lock exists) is left as it is, without a word: the next watch start tries again.
   */
  const refreshIndex = async (w: RepoWatch) => {
    await runGit(['update-index', '-q', '--refresh'], {
      cwd: w.path,
      env: GIT_REFRESH_ENV,
    });
  };

  /**
   * Of the files `w` lists and those git status calls `dirty`, each whose stat changed, whose
   * `editing` time ran out, or all of them when HEAD `moved`: one git lists no more and nobody wrote
   * is settled at once, any other queued in `due` (at `seed`, listed as `changed` meanwhile).
   */
  const queueChanged = (
    w: RepoWatch,
    dirty: Map<string, boolean>,
    moved: boolean,
    seed: boolean,
  ) => {
    const now = Date.now();
    for (const path of new Set([...w.files.keys(), ...dirty.keys()])) {
      const f = w.files.get(path);
      const st = statSync(join(w.path, path), { throwIfNoEntry: false });
      const written = statKey(st) !== f?.stat;
      const settling = f?.track.state === 'editing' && now - f.lastWrite >= EDITING_MS;
      if (f && !written && !moved && !settling) continue;
      const untracked = dirty.get(path);
      if (untracked === undefined) {
        // Written since the last look, perhaps after this `git status` read it: git says what it is.
        if (written) w.due.set(path, { untracked: false, seed });
        else {
          w.due.delete(path);
          apply(w, path, '', { st, seed });
        }
        continue;
      }
      if (seed && !f) listWaiting(w, path, w.head, statKey(st));
      w.due.set(path, { untracked, seed });
    }
  };

  /**
   * Re-reads one repo: HEAD and `git status` (which never lists ignored files), then the files
   * `queueChanged` picks; `drain` makes their diffs (a reader that needs them all waits for it:
   * `settleDiffs`). Runs 300 ms after the repo's last fs event, every POLL_MS, at the earliest end
   * of `editing`, and once at start (`seed`: the index refreshed first, and every dirty file listed
   * as `changed` before its diff is made). Every git call is async (in two repos
   * with stale indexes each `git status` read the files again, 1.72 s and 1.46 s, and the server
   * answered nothing for about 4 s of each 2 s poll); a status that fails changes nothing. A repo
   * deleted under its watch (a worktree removed) ends the watch, with one line in the log, also
   * when it goes in the middle of the sweep and a git call finds no working directory.
   */
  const sweepOnce = async (w: RepoWatch, seed: boolean) => {
    if (!isCheckout(w.path)) {
      repoGone(w);
      return;
    }
    try {
      if (seed) await refreshIndex(w);
      const rev = ['rev-parse', '--verify', '--quiet', 'HEAD'];
      const found = await runGit(rev, { cwd: w.path, env: GIT_ENV });
      const head = found.out.trim();
      if (!live(w)) return;
      const dirty = head ? await dirtyPaths(w.path) : found.err || "unknown revision 'HEAD'";
      if (!live(w)) return;
      w.trouble = typeof dirty === 'string' ? dirty : undefined;
      if (typeof dirty === 'string') return;
      const moved = head !== w.head;
      w.head = head;
      queueChanged(w, dirty, moved, seed);
      await drain(w);
      if (live(w)) settleLater(w);
    } catch (err) {
      sweepFailed(w, err);
    }
  };

  /**
   * A sweep of `w` (`sweepOnce`), at most one in flight per repo: one asked for while another runs
   * (an fs event, the end of `editing`) runs once that one ends, so a write the running one may
   * have missed is still read. The poll skips a repo whose sweep still runs instead.
   */
  const sweep = (w: RepoWatch, seed = false): Promise<void> => {
    if (w.busy) {
      w.again = true;
      return w.busy;
    }
    const run = sweepOnce(w, seed).finally(() => {
      w.busy = undefined;
      if (!w.again || !live(w)) return;
      w.again = false;
      void sweep(w);
    });
    w.busy = run;
    return run;
  };

  const pollMs = opts.pollMs ?? POLL_MS;
  /**
   * Watches the folder at `path` and all in it; undefined when the system can't (Linux: more
   * folders than inotify's limit), said once in the log. The poll finds its changes then. A folder
   * that went away is not said here: the poll sees that.
   */
  const watchTree = (path: string, on: (file: string | null) => void): FSWatcher | undefined => {
    let said = false;
    const failed = (err: unknown) => {
      if (said || !existsSync(path)) return;
      said = true;
      console.error(
        `${path} is not watched (${message(err)}): what changes in it shows at the next poll, every ${String(pollMs / MS_PER_SECOND)} s, not at once. On Linux, raise fs.inotify.max_user_watches and start tw again`,
      );
    };
    try {
      const watcher = (opts.watch ?? watch)(path, { recursive: true }, (_event, file) => {
        on(file);
      });
      return watcher.on('error', failed);
    } catch (err) {
      failed(err);
      return undefined;
    }
  };

  const watchRepo = (path: string) => {
    if (watches.has(path) || !isCheckout(path)) return;
    const w: RepoWatch = {
      path,
      head: '',
      files: new Map(),
      due: new Map(),
      seeded: Promise.resolve(),
      watcher: watchTree(path, (file) => {
        if (typeof file === 'string' && /^\.git(?:\/|$)/.test(file)) return;
        clearTimeout(w.debounce);
        w.debounce = setTimeout(() => {
          void sweep(w);
        }, DEBOUNCE_MS);
      }),
    };
    watches.set(path, w);
    w.seeded = sweep(w, true);
  };

  /**
   * For a reader that shows the diffs (the changes list, one file): waits for the repo's first
   * sweep, then makes every diff still due, so it never sees a file listed without its diff. A
   * later sweep still in `git status` is not waited for: the files keep the last sweep's diffs.
   */
  const settleDiffs = async (path: string) => {
    const w = watches.get(path);
    if (!w) return;
    await w.seeded;
    await drain(w);
  };

  /** Each open session's repos as `tellRepos` last saw them (`repoStamp`). */
  const repoStamps = new Map<string, string>();
  /** A session's repos: each path and pinned sha, whether the folder is there and git reads it. */
  const repoStamp = (session: Session) =>
    session.repos
      .map((r) => {
        const state = isCheckout(r.path) ? (watches.get(r.path)?.trouble ?? '') : 'gone';
        return `${r.path}@${r.sha} ${state}`;
      })
      .join('|');
  /**
   * SSE `repos` {s}: a repo's folder of session `s` went or came back, or the session points at
   * another checkout now. What the page read from them (the changes, a ❓'s preview, a tree whose
   * code could not be read) is read again.
   */
  const tellRepos = (open: readonly [string, Session][]) => {
    for (const [s, session] of open) {
      const stamp = repoStamp(session);
      const was = repoStamps.get(s);
      repoStamps.set(s, stamp);
      if (was !== undefined && was !== stamp) emit('repos', { s });
    }
  };

  /** The open sessions nobody watches, as the page last heard. */
  let alone = new Set<string>();
  /** A session's watch went (for a while: watching.ts) or came back: the page reads the sessions again. */
  const tellWatches = () => {
    const now = new Set(
      [...sessions].flatMap(([s, x]) => (!x.closed && unwatched(root, s) ? [s] : [])),
    );
    for (const s of now.symmetricDifference(alone)) emit('fs', { path: `${s}/session.json` });
    alone = now;
  };

  /** The sessions with a page message that waits for the guard. */
  const waits = new Set<string>();
  /** The checks under way of what waits, by session: one at a time, so the order stays. */
  const releases = new Map<string, Promise<void>>();
  const recheckMs = opts.recheckMs ?? MS_PER_MINUTE;
  /**
   * By session, the waiting message that failed last: when, and how often while the guard could read
   * another text. ponytail: in memory, so a restart counts from 0 again.
   */
  const failures = new Map<string, { id: string; n: number; at: number }>();
  const mayRelease = (s: string) =>
    !releases.has(s) &&
    existsSync(sessionFile(root, s)) &&
    !isClosed(root, s) &&
    Date.now() - (failures.get(s)?.at ?? 0) >= recheckMs &&
    mayAskAgain(root, recheckMs, judgeIsOff(root, s));
  /**
   * Whether waiting message `id`, which just failed, is given up: the guard read a harmless line right
   * after it failed, MAX_TRIES times, each `recheckMs` after the last. An outage alone counts nothing.
   */
  const givenUp = async (s: string, id: string): Promise<boolean> => {
    const last = failures.get(s);
    const was = last?.id === id ? last : { n: 0, at: 0 };
    // A usage limit can be one model's, and the harmless line is read by another.
    if (Date.now() - was.at < recheckMs || outageOf(root)?.kind === 'limit') return false;
    const judge = !judgeIsOff(root, s);
    const [other] = await guardTexts('in', [HARMLESS], defaultDeps(root), { judge });
    const n = was.n + (other && !other.failed ? 1 : 0);
    failures.set(s, { id, n, at: Date.now() });
    if (n < MAX_TRIES) return false;
    failures.delete(s);
    return true;
  };
  /**
   * Settles waiting line `line` of `s` with `entry`, under the session's lock, unless a line has
   * settled it already. An answer in words whose question was decided meanwhile is `dropped`
   * instead; without `entry` only that is done.
   */
  const settle = (
    s: string,
    line: Record<string, unknown>,
    entry?: { kind: string; [field: string]: unknown },
  ) => {
    inSession(root, s, () => {
      if (isClosed(root, s) || !waitingOf(root, s).some((x) => x.line.id === line.id)) return;
      const { source, device, run, pane, q } = line;
      const what = isDecided(root, s, line) ? { kind: CHAT_KIND.DROPPED, run, pane, q } : entry;
      if (!what) return;
      const who = { from: FROM.USER, source, ...(device === undefined ? {} : { device }) };
      userChat(root, s, { ...who, ...what, waited: line.id });
    });
  };
  const dropDecided = (s: string) => {
    for (const { line } of waitingOf(root, s)) if (isDecided(root, s, line)) settle(s, line);
  };
  /**
   * Checks what waits in `s`, in order, up to the first the guard still can't read and does not give
   * up; each goes into the chat (`settle`).
   */
  const releaseAll = async (s: string) => {
    for (const { line, text } of waitingOf(root, s)) {
      if (isDecided(root, s, line)) {
        settle(s, line);
        continue;
      }
      const { quote, pane, q } = line;
      const about = q === undefined ? (quote === undefined ? {} : { quote }) : { pane, q };
      const guarded = await guard(root, s, 'in', 'page', [text], true);
      const r = guarded.results[0];
      if (!r || r.failed) {
        if (!(await givenUp(s, line.id))) return;
        settle(s, line, { kind: CHAT_KIND.HELD, failed: true, run: line.run, ...about });
        continue;
      }
      const passed =
        q === undefined
          ? { kind: CHAT_KIND.TEXT, text: r.text }
          : { kind: CHAT_KIND.DECISION, other: r.text };
      settle(
        s,
        line,
        r.ok
          ? { ...passed, guard: guarded.run, ...about }
          : { kind: CHAT_KIND.HELD, run: guarded.run },
      );
    }
    if (!waitingOf(root, s).length) waits.delete(s);
  };
  const release = (s: string): Promise<void> => {
    const now =
      releases.get(s) ??
      releaseAll(s)
        .catch((err: unknown) => {
          console.error(`waiting messages of ${s}: ${message(err)}`);
        })
        .finally(() => {
          releases.delete(s);
        });
    releases.set(s, now);
    return now;
  };

  /** What stops the guard, as the page last heard: it came, changed, or is over. */
  let down = '';
  const tellOutage = () => {
    const now = JSON.stringify(blocked(root, false)) ?? '';
    if (now !== down) emit('fs', { path: 'guard' });
    down = now;
  };

  /**
   * Watches the repos of open sessions only, and ends the watch of a repo no open session uses
   *: a closed session's repos were watched and swept (git, synchronously) at every start,
   * which made the start slower with each session in the root. A session closing or reopening
   * comes through `load`, so its watches follow. Every poll runs it too, so a repo
   * whose folder went is watched again once it is back, and the page hears both (`tellRepos`).
   */
  const syncWatches = () => {
    const open = [...sessions].filter(([, x]) => !x.closed);
    const wanted = new Set(open.flatMap(([, x]) => x.repos.map((r) => r.path)));
    for (const w of watches.values()) {
      if (!wanted.has(w.path)) unwatch(w);
      else if (!isCheckout(w.path)) repoGone(w);
    }
    for (const path of wanted) watchRepo(path);
    tellRepos(open);
  };

  const load = (s: string): Session | undefined => {
    try {
      const session = loadSession(root, s);
      sessions.set(s, session);
      return session;
    } catch {
      sessions.delete(s);
      return undefined;
    } finally {
      syncWatches();
    }
  };

  /** Running records (`<s>/runs/<id>.json` → pid) the poll checks, so a lost run reaches the page. */
  const running = new Map<string, number | undefined>();
  const track = (path: string) => {
    try {
      const run = loadRun(join(root, path));
      if (run.state === RUN_STATE.RUNNING) running.set(path, run.pid);
      else running.delete(path);
    } catch {
      running.delete(path);
    }
  };

  /** What each session.json says of `closed` (scanRoot's), and the sessions closed at the last scan. */
  const closedBy: ClosedCache = new Map();
  const closedNow = () => new Set([...closedBy].flatMap(([s, c]) => (c.closed ? [s] : [])));
  let snapshot = scanRoot(root, closedBy);
  let shut = closedNow();
  let scanTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * SSE `fs` {path} for every file or window dir under <root> that changed, appeared or left
   * (`gone`). A session that closed or reopened since the last scan sends only its session.json's:
   * its other files leave the scan, or come back to it, without an event each (the page shows no
   * closed session, and that one event makes it read the session list again).
   */
  const rescan = () => {
    const next = scanRoot(root, closedBy);
    const nowShut = closedNow();
    const turned = new Set([
      ...[...nowShut].filter((s) => !shut.has(s) && snapshot.has(s)),
      ...[...shut].filter((s) => !nowShut.has(s) && next.has(s)),
    ]);
    shut = nowShut;
    const heard = (path: string) => {
      const [s = '', file] = path.split('/');
      return file === undefined || file === 'session.json' || !turned.has(s);
    };
    const changed = [...next]
      .filter(([p, key]) => snapshot.get(p) !== key && heard(p))
      .map(([p]) => p);
    const gone = [...snapshot.keys()].filter((p) => !next.has(p) && heard(p));
    snapshot = next;
    for (const path of changed) emit('fs', { path });
    for (const path of gone) emit('fs', { path, gone: true });
    for (const path of [...changed, ...gone]) {
      const m = /^([a-z0-9-]+)\/session\.json$/.exec(path);
      if (m?.[1]) load(m[1]);
      if (RUN_PATH.test(path)) track(path);
    }
    // Phone mode's files are root files, which scanRoot leaves out: every rescan reads them.
    void syncPhone();
    opts.onRescan?.();
  };
  /** A running record whose process went away: the page refetches it and sees `lost`. */
  const sweepRuns = () => {
    for (const [path, pid] of running) {
      if (runAlive(pid)) continue;
      running.delete(path);
      emit('fs', { path });
    }
  };
  const rootWatcher = watchTree(root, (file) => {
    // The store's clone (a save writes thousands of files there) and phone mode's certificates:
    // scanRoot never looks in them, so their events start no rescan.
    const parts = typeof file === 'string' ? file.split(/[\\/]/) : [];
    if (NOT_SESSIONS.has(parts[0] ?? '')) return;
    scanTimer ??= setTimeout(() => {
      scanTimer = undefined;
      rescan();
    }, FS_COALESCE_MS);
  });
  for (const s of sessionIds(root)) load(s);
  const poll = setInterval(() => {
    rescan();
    sweepRuns();
    syncWatches();
    tellWatches();
    tellOutage();
    for (const s of waits)
      if (mayRelease(s)) void release(s);
      else if (existsSync(sessionFile(root, s))) dropDecided(s);
    // A repo whose sweep still runs (a slow `git status`) is skipped: one sweep per repo at a time.
    for (const w of watches.values()) if (!w.busy) void sweep(w);
  }, pollMs);
  for (const s of sessionIds(root)) if (waitingOf(root, s).length) waits.add(s);
  let looking = false;
  const requests = setInterval(() => {
    if (looking) return;
    looking = true;
    void lookAtRequests(new Map(sessions), (s, repo, now) => {
      if (isClosed(root, s) || !keepRequest(root, s, repo, now)) return;
      const id = `m-${runId()}`;
      chat(root, s, { from: FROM.CHAIN, kind: CHAT_KIND.MERGED, repo, n: now.n, id });
    })
      .catch((err: unknown) => {
        console.error(`requests: ${message(err)}`);
      })
      .finally(() => {
        looking = false;
      });
  }, opts.requestMs ?? MS_PER_MINUTE);
  // A named event, not an SSE comment: EventSource never shows comments to the page, which treats
  // about 12 s without any event as a dropped connection.
  const heartbeat = setInterval(() => {
    push(encoder.encode('event: ping\ndata: {}\n\n'));
  }, opts.heartbeatMs ?? HEARTBEAT_MS);

  /**
   * The requests that came in on the LAN listener, each with its paired device and the origin it
   * was reached on (`https://<host>:<lan port>`): GET / is the phone's view (no token), `events`
   * ties the stream to the device (closed on a revoke, hearing only the bell's events), and
   * `MAY_READ` and `MAY` say what it may read and POST.
   */
  const lanCaller = new WeakMap<Request, { device: Device; origin: string }>();
  type Caller =
    { kind: typeof CALLER.PAGE } | { kind: typeof CALLER.DEVICE; device: Device; origin: string };
  /** Who sent `req` (`CALLER`), past its listener's gate: a device on the LAN's, else the page. */
  const callerOf = (req: Request): Caller => {
    const lan = lanCaller.get(req);
    return lan ? { kind: CALLER.DEVICE, ...lan } : { kind: CALLER.PAGE };
  };
  /** The 403 for a POST its caller may not make (`MAY`), or null. */
  const refuse = (caller: Caller, action: PostAction): Response | null => {
    const why = refusal(caller.kind, action);
    return why === null ? null : fail(HTTP.FORBIDDEN, why);
  };

  /** `{device: {id, name}}` for what a device wrote (a chat line, an ask record), else nothing. */
  const byDevice = (caller: Caller): { device?: DeviceRef } =>
    caller.kind === CALLER.DEVICE
      ? { device: { id: caller.device.id, name: caller.device.name } }
      : {};

  /** An HTML file of scripts/, read on each load (an edit shows on reload), or a placeholder. */
  const html = (name: string, fill: (text: string) => string = (text) => text) => {
    const file = join(import.meta.dir, name);
    return new Response(
      existsSync(file)
        ? fill(readFileSync(file, 'utf8'))
        : `<!doctype html><title>tree web</title><p>${name} is not built yet.</p>\n`,
      { headers: { ...HTML_HEADERS } },
    );
  };
  /**
   * A tag of page.html the server fills in (`PAGE_META`), exactly as Prettier writes
   * it there (` />`): only that text is replaced.
   */
  const meta = (name: string, value: string) => `<meta name="${name}" content="${value}" />`;
  /** The Jira links' setting for the page, '' with none; settings that don't read turn them off. */
  const jiraMeta = () => {
    try {
      const jira = jiraOf(readConfig(root));
      return jira ? Bun.escapeHTML(JSON.stringify(jira)) : '';
    } catch (err) {
      console.error(`Jira links are off: ${message(err)}`);
      return '';
    }
  };
  /** The page, on the local listener only, with the token, the profile it belongs to, its Jira links and tw.ts's command. */
  const page = () => {
    const res = html('page.html', (text) =>
      text
        .replace(meta(PAGE_META.TOKEN, ''), meta(PAGE_META.TOKEN, token))
        .replace(meta(PAGE_META.EVENTS, ''), meta(PAGE_META.EVENTS, sub.events))
        .replace(meta(PAGE_META.PROFILE, ''), meta(PAGE_META.PROFILE, profile))
        .replace(meta(PAGE_META.JIRA, ''), () => meta(PAGE_META.JIRA, jiraMeta()))
        .replace(meta(PAGE_META.CLI, ''), () =>
          meta(PAGE_META.CLI, Bun.escapeHTML(twCommand(root))),
        ),
    );
    res.headers.set('Set-Cookie', `${sub.name}=${sub.value}; HttpOnly; SameSite=Strict; Path=/`);
    return res;
  };
  /** A paired device's own view: the bell, and no token (`MAY` knows a device by its cookie). */
  const phonePage = () => html('phone.html');

  /**
   * page.ts or phone.ts bundled for the browser on each load, as the HTML is read on each load: no
   * restart after an edit.
   */
  const bundle = async (name: 'page.ts' | 'phone.ts') => {
    try {
      const built = await Bun.build({
        entrypoints: [join(import.meta.dir, name)],
        target: 'browser',
      });
      const js = await built.outputs[0]?.text();
      if (js === undefined) return fail(HTTP.INTERNAL_SERVER_ERROR, `${name} built nothing`);
      return new Response(js, {
        headers: {
          ...HEADERS,
          'Content-Type': 'text/javascript; charset=utf-8',
        },
      });
    } catch (err) {
      return fail(HTTP.INTERNAL_SERVER_ERROR, `${name} does not build: ${String(err)}`);
    }
  };

  const events = (req: Request, srv: { timeout: (req: Request, seconds: number) => void }) => {
    srv.timeout(req, 0);
    let ctrl: ReadableStreamDefaultController<Uint8Array> | undefined;
    const drop = () => {
      if (!ctrl) return;
      clients.delete(ctrl);
      deviceStreams.delete(ctrl);
    };
    const device = lanCaller.get(req)?.device.id;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        ctrl = c;
        clients.add(c);
        if (device) deviceStreams.set(c, device);
        c.enqueue(encoder.encode('retry: 1000\n\n'));
      },
      cancel: drop,
    });
    req.signal.addEventListener('abort', drop);
    return new Response(stream, {
      headers: { ...HEADERS, 'Content-Type': 'text/event-stream' },
    });
  };

  const listSessions = () =>
    sessionIds(root).flatMap((s) => {
      const session = sessions.get(s) ?? load(s);
      if (!session || session.closed) return [];
      const chatFile = join(root, s, CHAT_FILE);
      const text = existsSync(chatFile) ? readFileSync(chatFile, 'utf8') : '';
      // A line still being written has no `\n` yet and is not counted.
      const lines = text.split('\n').slice(0, -1);
      const st = statSync(chatFile, { throwIfNoEntry: false }) ?? statSync(sessionFile(root, s));
      // The page shows each step's command; a secret in one stays in session.json, where the step
      // needs it, but never reaches the page.
      const steps = Object.fromEntries(
        Object.entries(session.steps).map(([name, d]) => [name, { ...d, cmd: redactFast(d.cmd) }]),
      );
      let pending = 0;
      try {
        pending = pendingOf(s).count;
      } catch {
        // A session that can't be read yet counts nothing.
      }
      return [
        {
          id: s,
          ...session,
          repos: session.repos.map((r) => (isCheckout(r.path) ? r : { ...r, gone: true })),
          steps,
          chat: lines.length,
          entries: chatEntryCount(lines),
          pending,
          last: new Date(st.mtimeMs).toISOString(),
          unwatched: unwatched(root, s),
          blocked: blockedOf(root, session),
        },
      ];
    });
  /**
   * GET /api/sessions for a paired device: what its bell view reads, each open session's id and
   * pending count, and whether nobody watches it; never its repos, steps, title or chat.
   */
  const bellSessions = () =>
    listSessions().map(({ id, pending, unwatched: alone, blocked: down }) => ({
      id,
      pending,
      ...(alone ? { unwatched: true } : {}),
      ...(down ? { blocked: { title: down.title, why: down.why } } : {}),
    }));

  /**
   * What waits on the user, cached until a tree pane, an ask or the chat changes, a repo does (its
   * pinned sha, its folder gone or back), or the first approval expires (that changes no file).
   */
  const pendingCache = new Map<string, { key: string; value: ReturnType<typeof pendingItems> }>();
  const pendingOf = (s: string) => {
    const session = sessions.get(s) ?? load(s);
    const at = (rel: string) => statSync(join(root, s, rel), { throwIfNoEntry: false });
    const key = [
      ...windowDirs(root, s).flatMap((w) =>
        panesOf(root, s, w.id)
          .filter((p) => p.kind === PANE_KIND.TREE)
          .map((p) => `${p.path}@${String(p.mtime)}`),
      ),
      `asks@${String(at('asks')?.mtimeMs ?? 0)}`,
      `chat@${String(at(CHAT_FILE)?.size ?? 0)}`,
      session ? repoStamp(session) : '',
    ].join('|');
    const hit = pendingCache.get(s);
    if (hit?.key === key && !(hit.value.next !== undefined && Date.now() >= hit.value.next))
      return hit.value;
    const value = pendingItems(root, s);
    pendingCache.set(s, { key, value });
    return value;
  };

  /**
   * One question's per-option previews, cached until its pane or a pinned sha changes; not one read
   * in another checkout, which says so only while the repo's own folder is gone, nor one with a
   * problem, which may be a git that failed for a moment.
   */
  const previews = new Map<string, { key: string; value: ReturnType<typeof previewQuestion> }>();
  const previewView = (s: string, session: Session, url: URL) => {
    const pane = url.searchParams.get('pane') ?? '';
    const q = url.searchParams.get('q') ?? '';
    if (!PANE_PATH.exec(pane)?.[1] || kindOf(pane) !== PANE_KIND.TREE || !QUESTION_ID.test(q))
      return fail(HTTP.BAD_REQUEST, 'preview needs pane=<window>/<n>-<name>.tree.json and q=q<n>');
    const st = statSync(join(root, s, pane), { throwIfNoEntry: false });
    if (!st?.isFile()) return fail(HTTP.NOT_FOUND, `no pane ${pane}`);
    const id = `${s}/${pane}#${q}`;
    const key = `${String(st.mtimeMs)}:${session.repos.map((r) => r.sha).join(',')}`;
    const hit = previews.get(id);
    if (hit?.key === key) return respond(HTTP.OK, hit.value);
    try {
      const value = previewQuestion(root, s, pane, q);
      if (!value.elsewhere.length && !value.options.some((o) => o.problem))
        previews.set(id, { key, value });
      return respond(HTTP.OK, value);
    } catch (err) {
      return fail(err instanceof FolderGoneError ? HTTP.GONE : HTTP.NOT_FOUND, message(err));
    }
  };

  /**
   * A tree pane's HTML and its problems. A tree whose locations or content rules failed still draws;
   * one not in a tree's shape shows only its problems. `gone`: the code it cites could not be read
   * (checkout.ts `codeAt`), so it is drawn without it, beside what to do.
   */
  const treeView = (s: string, session: Session, file: string) => {
    const draw = (tree: Tree | undefined) => (tree ? renderHtml(tree, linksOf(session)) : '');
    let input: unknown;
    try {
      input = JSON.parse(readFileSync(file, 'utf8'));
      const v = validate(input, codeAt(root, s, session, show).repos);
      return {
        html: draw(v.ok ? v.tree : drawable(v.tree)),
        problems: v.problems,
        gone: false,
      };
    } catch (err) {
      const gone = err instanceof FolderGoneError;
      return {
        html: gone ? draw(drawable(input)) : '',
        problems: [message(err)],
        gone,
      };
    }
  };

  const paneView = (s: string, session: Session, pane: string, url: URL) => {
    if (!PANE_PATH.exec(pane)?.[1]) return fail(HTTP.BAD_REQUEST, 'bad pane path');
    const file = join(root, s, pane);
    const st = statSync(file, { throwIfNoEntry: false });
    const kind = kindOf(pane);
    if (!st?.isFile() || !kind) return fail(HTTP.NOT_FOUND, `no pane ${pane}`);
    const head = { kind, path: pane, mtime: st.mtimeMs };
    if (kind === PANE_KIND.MD)
      return respond(HTTP.OK, {
        ...head,
        html: markdownHtml(readFileSync(file, 'utf8')),
      });
    if (kind === PANE_KIND.LOG) {
      const from = count(url, 'from');
      if (from === null) return fail(HTTP.BAD_REQUEST, 'from is a byte offset');
      const gen = url.searchParams.get('gen');
      if (gen !== null && !LOG_GEN.test(gen))
        return fail(HTTP.BAD_REQUEST, 'gen is the gen of an earlier read');
      return respond(HTTP.OK, { ...head, ...readLog(file, from, gen) });
    }
    // Rendered again when the file or a pinned sha changes.
    const key = `${String(st.mtimeMs)}:${session.repos.map((r) => r.sha).join(',')}`;
    const kept = trees.get(file);
    const view = kept?.key === key ? { ...kept, gone: false } : treeView(s, session, file);
    // One whose code could not be read is checked again on the next read: the folder may be back.
    if (!view.gone) trees.set(file, { key, html: view.html, problems: view.problems });
    return respond(HTTP.OK, {
      ...head,
      html: view.html,
      problems: view.problems,
    });
  };

  /**
   * GET chat: the entries from line `from` on. A line whose record isn't here (`recordOf`) has
   * `record: false`, so the page draws it without asking for one (no 404): in a resumed session a
   * held message's guard record, which a save leaves out, and a run or an approval the resume
   * held, which is then `resume_held` too (`heldOnResume`).
   */
  const chatView = (s: string, url: URL) => {
    /** Read once, and only when a record is missing: it opens every run record. */
    let held: ReadonlySet<string> | undefined;
    const from = count(url, 'from');
    if (from === null) return fail(HTTP.BAD_REQUEST, 'from is a line number');
    const file = join(root, s, CHAT_FILE);
    // A line still being written has no `\n` yet and waits for the next read.
    const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n').slice(0, -1) : [];
    const entries = lines.slice(from).flatMap((l) => {
      try {
        const e: unknown = JSON.parse(l);
        if (!isObject(e)) return [];
        // Claude's lines are markdown (raw HTML escaped, unsafe links dropped); the user's stay as
        // typed, their code drawn by the page.
        if (e.from === 'claude' && e.kind === 'text' && typeof e.text === 'string')
          return [{ ...e, html: markdownHtml(e.text) }];
        const path = recordOf(e);
        if (path === undefined || existsSync(join(root, s, path))) return [e];
        held ??= heldOnResume(root, s);
        return [
          {
            ...e,
            record: false,
            ...(held.has(path) ? { resume_held: true } : {}),
          },
        ];
      } catch {
        return [];
      }
    });
    return respond(HTTP.OK, { entries, next: lines.length });
  };

  /** A run record as the page sees it, with `needs_summary`, and `summary_html` once summarized. */
  const readRun = (s: string, id: string) => {
    try {
      const run = asSeen(loadRun(runFile(root, s, id)));
      if (run.state === RUN_STATE.RUNNING) running.set(`${s}/runs/${id}.json`, run.pid);
      const shown = { ...run, needs_summary: needsSummary(run) };
      return run.summary ? { ...shown, summary_html: markdownHtml(run.summary.text) } : shown;
    } catch {
      return null;
    }
  };
  const runList = (s: string) => {
    const dir = join(root, s, 'runs');
    const ids = existsSync(dir)
      ? readdirSync(dir)
          .map((f) => f.replace(/\.json$/, ''))
          .filter((id) => RUN_ID.test(id))
          .sort()
      : [];
    return ids.flatMap((id) => readRun(s, id) ?? []);
  };

  /**
   * A session image, by its content name only: the type from the name (checked by its bytes when
   * saved), inert if opened on its own (CSP sandbox), and cached for good on the local page. A
   * device reads one only while an open approval shows it (`MAY_READ`), so its copy is never
   * stored (`no-store`): no cache on the phone outlives the approval.
   */
  const assetView = (s: string, name: string, device: boolean) => {
    const kind = ASSET_NAME.exec(name)?.[1];
    if (!isOneOf(IMAGE_KINDS, kind)) return fail(HTTP.BAD_REQUEST, 'bad image name');
    const file = join(root, s, 'assets', name);
    if (!existsSync(file)) return fail(HTTP.NOT_FOUND, `no image ${name}`);
    return new Response(Bun.file(file), {
      headers: {
        ...HEADERS,
        'Content-Type': IMAGE_TYPES[kind],
        'Cache-Control': device ? 'no-store' : 'private, max-age=31536000, immutable',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  };

  /**
   * Which of the hex strings in `q` are commits of a session repo: `{<hex>: {repo, sha}}`, the
   * others left out. The page links a sha in text only when it is one (no false links). A repo
   * whose folder is gone is asked in another checkout (checkout.ts `codeFolder`), or left out.
   * ponytail: `git cat-file` per call, no cache; it answers in milliseconds.
   */
  const commitsView = (session: Session, url: URL) => {
    const q = [...new Set((url.searchParams.get('q') ?? '').split(',').filter(Boolean))];
    if (!q.length || q.length > MAX_SHAS || !q.every((x) => SHA_HEX.test(x)))
      return fail(
        HTTP.BAD_REQUEST,
        `q is 1 to ${String(MAX_SHAS)} hex strings of 7 to 40, comma-separated`,
      );
    const found: Record<string, { repo: string; sha: string }> = {};
    for (const r of session.repos) {
      const todo = q.filter((x) => !found[x]);
      if (!todo.length) break;
      const folder = codeFolder(root, r);
      if (folder === undefined) continue;
      const check = ['cat-file', '--batch-check=%(objectname) %(objecttype)'];
      const lines = git(folder, check, `${todo.join('\n')}\n`).out.split('\n');
      todo.forEach((x, i) => {
        const m = /^([0-9a-f]{40}) commit$/.exec(lines[i] ?? '');
        if (m?.[1]) found[x] = { repo: r.name, sha: m[1] };
      });
    }
    return respond(HTTP.OK, found);
  };

  /** Why `at.repo` has nothing to show in `view` (reponotes.ts). */
  const emptyNotes = async (
    at: { root: string; s: string; repo: Repo },
    view: 'HEAD' | 'mr',
  ): Promise<RepoNote[]> => {
    const run = (cwd: string, args: string[]) => runGit(args, { cwd, env: GIT_ENV });
    try {
      const against = baseOf(at.repo, 'mr');
      const { rev, branch = '' } = 'problem' in against ? {} : against;
      return await whyEmpty(run, at, view, rev === undefined ? undefined : { rev, branch });
    } catch {
      return []; // git can't read it: `failed` says so
    }
  };

  /**
   * GET changes: the files of the repos that are there, and `gone` {repos, text} (what to do,
   * checkout.ts `goneText`) when a repo's folder is not; one file of such a repo is 410 with that
   * text. One git can't read is in `failed`. With `why`, instead of the files: a sentence on each
   * repo that has none in that view (reponotes.ts `whyEmpty`).
   */
  const changesView = async (s: string, session: Session, url: URL) => {
    const base = url.searchParams.get('base') ?? 'HEAD';
    if (base !== 'HEAD' && base !== 'mr') return fail(HTTP.BAD_REQUEST, 'base is HEAD or mr');
    const context = url.searchParams.get('context');
    if (context !== null && context !== 'full')
      return fail(HTTP.BAD_REQUEST, 'context is full (or left out)');
    const repoName = url.searchParams.get('repo');
    const path = url.searchParams.get('path');
    if (repoName === null && path === null) {
      if (context !== null)
        return fail(HTTP.BAD_REQUEST, 'context=full is for one file (repo and path)');
      const here = session.repos.filter((r) => isCheckout(r.path));
      const text = goneText(root, s, session);
      const repos = session.repos.filter((r) => !here.includes(r)).map((r) => r.name);
      const missing = text === null ? {} : { gone: { repos, text } };
      if (url.searchParams.has('why')) {
        const notes = await Promise.all(here.map((repo) => emptyNotes({ root, s, repo }, base)));
        return respond(HTTP.OK, { notes: notes.flat() });
      }
      if (base === 'mr')
        return respond(HTTP.OK, {
          ...changesFromGit({ ...session, repos: here }, 'mr'),
          ...missing,
        });
      await Promise.all(here.map((r) => settleDiffs(r.path)));
      // Of the repos there now: a watch outlives its folder until the next poll.
      const files = here
        .flatMap((r) =>
          [...(watches.get(r.path)?.files ?? [])].map(([p, f]) => ({
            r,
            p,
            f,
          })),
        )
        .sort((x, y) => x.f.seq - y.f.seq)
        .map(({ r, p, f }) => ({
          repo: r.name,
          path: p,
          state: f.track.state,
          add: f.diff.add,
          del: f.diff.del,
          hunks: f.diff.hunks.length,
          ...(f.commit ? { commit: f.commit } : {}),
          ...gone(f),
        }));
      const failed = here.flatMap((r) => {
        const said = watches.get(r.path)?.trouble;
        return said === undefined ? [] : [troubleOf(r, said)];
      });
      return respond(HTTP.OK, { base, files, ...(failed.length && { failed }), ...missing });
    }
    const repo = session.repos.find((r) => r.name === repoName);
    if (!repo || path === null || !REL_PATH.test(path))
      return fail(HTTP.BAD_REQUEST, 'repo is one of the session repos and path is relative to it');
    try {
      needFolders(root, s, session, [repo]);
    } catch (err) {
      return fail(HTTP.GONE, message(err));
    }
    // HEAD: a file the watcher tracks, with its state; its hunks come from the watcher's last sweep
    // unless the whole file is asked for as context, which the watcher does not keep.
    if (base === 'HEAD') await settleDiffs(repo.path);
    const f = base === 'HEAD' ? watches.get(repo.path)?.files.get(path) : undefined;
    if (base === 'HEAD' && !f) return fail(HTTP.NOT_FOUND, `${path} has no change`);
    if (f && context === null) {
      return respond(HTTP.OK, {
        repo: repo.name,
        path,
        state: f.track.state,
        add: f.diff.add,
        del: f.diff.del,
        hunks: f.diff.hunks,
        ...(f.commit ? { commit: f.commit } : {}),
        ...gone(f),
      });
    }
    // From git, now: only a path git lists as changed, so an ignored file is never read. These git
    // calls (and the merge-base list's) stay synchronous: the reply needs them, once per request.
    const against = baseOf(repo, base);
    if ('problem' in against) return fail(HTTP.NOT_FOUND, against.problem.text);
    const { rev, branch } = against;
    const hit = changedPaths(repo.path, rev).find(([p]) => p === path);
    const lines = context === null ? CONTEXT : FULL_CONTEXT;
    const text = hit ? diffText(repo.path, rev, path, hit[1], lines) : '';
    if (!text)
      return fail(HTTP.NOT_FOUND, `${path} has no change against ${branch ?? 'the last commit'}`);
    const d = parseUnifiedDiff(text);
    return respond(HTTP.OK, {
      repo: repo.name,
      path,
      // A committed file has no diff, so it never gets here.
      state: f?.track.state ?? 'changed',
      add: d.add,
      del: d.del,
      hunks: d.hunks,
      ...deletedAt(repo.path, path),
    });
  };

  /** A POST's body as a JSON object of at most MAX_BODY bytes, or the error response. */
  const readBody = async (req: Request): Promise<Record<string, unknown> | Response> => {
    if (Number(req.headers.get('content-length') ?? '0') > MAX_BODY)
      return fail(HTTP.PAYLOAD_TOO_LARGE, `the body is over ${String(MAX_BODY)} bytes`);
    const raw = await req.arrayBuffer();
    if (raw.byteLength > MAX_BODY)
      return fail(HTTP.PAYLOAD_TOO_LARGE, `the body is over ${String(MAX_BODY)} bytes`);
    try {
      const value: unknown = JSON.parse(new TextDecoder().decode(raw));
      if (!isObject(value) || Array.isArray(value)) throw new Error();
      return value;
    } catch {
      return fail(HTTP.BAD_REQUEST, 'the body is not a JSON object');
    }
  };

  const event = async (
    req: Request,
    s: string,
    session: Session,
    srv: { timeout: (req: Request, seconds: number) => void },
    caller: Caller,
  ) => {
    // Nobody watches a closed session: a message there would wait unread, as on fe-27.
    if (session.closed)
      return fail(HTTP.CONFLICT, `session ${s} is closed; new-session ${s} reopens it`);
    const body = await readBody(req);
    if (body instanceof Response) return body;
    const action = eventAction(body);
    const refused = action && refuse(caller, action);
    if (refused) return refused;
    /** Who wrote the line: the page, or a device, whose POST counts as the page's and names it. */
    const who = { source: SOURCE.PAGE, ...byDevice(caller) };
    /**
     * Text from the page into the agent (a message, an answer in words): guarded first; the judge
     * takes seconds, and the request waits. Held: the agent learns that a message was held, never
     * what it said; the page gets the reason (the judge's own words) for the user who typed it.
     * One the guard can't check now waits instead (waiting.ts), and so does one sent while an earlier
     * one still does: its line then has `about`, a message's quote or the question it answers.
     */
    const guardIn = async (
      text: string,
      about: { quote?: { pane: string; node: string } } | { pane: string; q: string },
    ) => {
      srv.timeout(req, GUARD_WAIT_S);
      const guarded = await guard(root, s, 'in', 'page', [text]);
      const r = guarded.results[0];
      if (r?.ok && waits.has(s)) await release(s);
      if (r?.ok ? waits.has(s) : r?.failed) {
        const line = {
          from: FROM.USER,
          ...who,
          kind: CHAT_KIND.WAITING,
          run: guarded.run,
          ...about,
        };
        const sent = userChat(root, s, line);
        waits.add(s);
        return respond(HTTP.OK, { ok: true, ...sent, waiting: true, run: guarded.run });
      }
      if (r?.ok) return { text: r.text, run: guarded.run };
      const held = userChat(root, s, {
        from: 'user',
        ...who,
        kind: 'held',
        run: guarded.run,
      });
      return respond(HTTP.OK, {
        ok: true,
        ...held,
        held: true,
        run: guarded.run,
        reason: r?.reason,
      });
    };
    if (body.kind === 'text') {
      const { text, quote } = body;
      if (typeof text !== 'string' || !text.trim()) return fail(HTTP.BAD_REQUEST, 'text is empty');
      let q: { pane: string; node: string } | undefined;
      if (quote !== undefined) {
        const pane = field(quote, 'pane');
        const node = field(quote, 'node');
        if (
          typeof pane !== 'string' ||
          !PANE_PATH.exec(pane)?.[1] ||
          typeof node !== 'string' ||
          !SLUG.test(node)
        )
          return fail(HTTP.BAD_REQUEST, 'quote is {pane: <window>/<pane file>, node: <node id>}');
        q = { pane, node };
      }
      const passed = await guardIn(text, q ? { quote: q } : {});
      if (passed instanceof Response) return passed;
      const line = {
        from: 'user',
        ...who,
        kind: 'text',
        text: passed.text,
        guard: passed.run,
      } as const;
      const sent = userChat(root, s, q ? { ...line, quote: q } : line);
      return respond(HTTP.OK, { ok: true, ...sent, run: passed.run });
    }
    if (body.kind === 'run') {
      const { step } = body;
      if (typeof step !== 'string' || !Object.hasOwn(session.steps, step))
        return fail(
          HTTP.BAD_REQUEST,
          `step is one of: ${Object.keys(session.steps).join(', ') || 'none'}`,
        );
      return respond(HTTP.OK, {
        ok: true,
        ...userChat(root, s, { from: 'user', ...who, kind: 'run', step }),
      });
    }
    if (body.kind === CHAT_KIND.AGAIN) {
      const id = String(body.ask);
      const a = RUN_ID.test(id) ? readAsk(s, id) : null;
      if (!a) return fail(HTTP.BAD_REQUEST, 'again is {ask: <an approval of this session>}');
      const why = toldAgain(s, id) ? 'Claude was told already' : whyNotAgain(root, s, a);
      if (why !== null) return fail(HTTP.CONFLICT, `Not asked again: ${why}`);
      const line = { from: FROM.USER, ...who, kind: CHAT_KIND.AGAIN, ask: id };
      return respond(HTTP.OK, { ok: true, ...userChat(root, s, line) });
    }
    if (body.kind === 'decision') {
      const { pane, q, option, other } = body;
      if (
        typeof pane !== 'string' ||
        !PANE_PATH.exec(pane)?.[1] ||
        kindOf(pane) !== PANE_KIND.TREE ||
        typeof q !== 'string' ||
        !QUESTION_ID.test(q) ||
        (other === undefined) === (option === undefined)
      )
        return fail(
          HTTP.BAD_REQUEST,
          'decision is {pane: <window>/<n>-<name>.tree.json, q: q<n>, and option or other}',
        );
      const file = join(root, s, pane);
      if (!existsSync(file)) return fail(HTTP.NOT_FOUND, `no pane ${pane}`);
      if (other !== undefined) {
        if (typeof other !== 'string' || !other.trim())
          return fail(HTTP.BAD_REQUEST, 'other is the answer, in words');
        let tree: Tree;
        try {
          tree = readTree(file, pane);
        } catch {
          return fail(HTTP.CONFLICT, `${pane} is not a tree yet`);
        }
        const question = tree.questions.find((x) => x.id === q);
        if (!question) return fail(HTTP.NOT_FOUND, `no ${q} in ${pane}`);
        if (question.answer !== undefined) return fail(HTTP.CONFLICT, `${q} is already answered`);
        // An answer in words goes into the agent, guarded like a message, before any queue: the
        // decisions queue is shared, and a judge inside it would hold every decision up. It never
        // changes the tree (Claude does that, or replies) and is never an approval.
        const passed = await guardIn(other, { pane, q });
        if (passed instanceof Response) return passed;
        const line = {
          from: 'user',
          ...who,
          kind: 'decision',
          pane,
          q,
          other: passed.text,
        } as const;
        const sent = userChat(root, s, { ...line, guard: passed.run });
        return respond(HTTP.OK, { ok: true, ...sent, run: passed.run });
      }
      if (typeof option !== 'string' || !SLUG.test(option))
        return fail(HTTP.BAD_REQUEST, 'option is the id of one of its options');
      // One decision at a time: two quick clicks must not both read the same tree.
      // ponytail: a `tw decide` in the terminal on the same pane at the same moment is not queued.
      // No `re`: an option picked on the page is no message Claude answers (`tw watch` delivers it).
      const run = decisions.then(() =>
        decidePane(root, s, pane, q, option, {
          before: {
            from: 'user',
            ...who,
            kind: 'decision',
            id: `m-${runId()}`,
            pane,
            q,
            option,
          },
        }),
      );
      decisions = run.catch(() => undefined);
      // The page keeps this as the run's record, as it would the served one (`readRun`).
      const done = await run;
      return respond(HTTP.OK, { ...done, needs_summary: needsSummary(done) });
    }
    return fail(HTTP.BAD_REQUEST, 'kind is text, run, decision or again');
  };

  // ---- passkeys and approvals: the local page and each paired device sign with their own key ---

  /** The origin the page's WebAuthn calls are made on: an IP address can't be a relying party. */
  const webOrigin = () => `http://localhost:${String(port)}`;
  /**
   * Where a caller's passkey lives and signs: the local page's (RP ID localhost, the page's origin)
   * or a paired device's (its LAN host name and origin).
   */
  const placeOf = (caller: Caller): { rpId: string; origin: string; device?: string } =>
    caller.kind === CALLER.DEVICE
      ? { rpId: phoneHost(), origin: caller.origin, device: caller.device.id }
      : { rpId: RP_ID, origin: webOrigin() };
  /** The caller's own passkey (see `placeOf`), or null. */
  const keyOf = (caller: Caller) => loadPasskey(root, placeOf(caller).device);
  /** The options for `navigator.credentials.get`: `challenge`, to be signed by `key` alone. */
  const signOptions = (key: StoredPasskey, challenge: string) => ({
    challenge,
    rpId: key.rp_id,
    allowCredentials: [{ type: 'public-key', id: key.id }],
    userVerification: 'required',
    timeout: 60_000,
  });
  /**
   * `raw` as an assertion `key` signed over `challenge`, on its RP ID and origin (`expectedFor`),
   * with the user verified; throws why not. An approval and the judge turned off check the same.
   */
  const signedBy = async (key: StoredPasskey, raw: unknown, challenge: string) => {
    const assertion = mustShape('the assertion', raw, ASSERTION_SCHEMA);
    await verifyAssertion(key, assertion, expectedFor(key, challenge, webOrigin()));
    return assertion;
  };
  /** Registration challenges this server made: challenge → when it expires (ms), for which device ('' the local page). */
  const regChallenges = new Map<string, { until: number; device: string }>();
  /** One answer at a time, as with decisions: an approval is recorded once. */
  let answers: Promise<unknown> = Promise.resolve();

  const passkeyView = (caller: Caller) => {
    const key = keyOf(caller);
    return respond(
      HTTP.OK,
      key ? { registered: true, created: key.created } : { registered: false },
    );
  };

  /**
   * POST passkey/challenge → the options for `navigator.credentials.create`; POST
   * passkey/register → checks and keeps the passkey, and says so in the chat. One passkey per
   * place, for the caller's own: the local page's on `http://localhost:<port>` (`tw passkey reset`
   * removes it), a device's on its LAN origin with its host name as RP ID (`tw revoke` removes
   * it). The first set up is trusted. `MAY` decides who reaches this (the page, a device).
   */
  const passkeyPost = async (req: Request, s: string, what: string, caller: Caller) => {
    const body = await readBody(req);
    if (body instanceof Response) return body;
    const place = placeOf(caller);
    const taken = () =>
      fail(
        HTTP.CONFLICT,
        place.device
          ? 'this device has a passkey already (tw revoke forgets the device and its passkey)'
          : 'a passkey is set up already (tw passkey reset removes it)',
      );
    if (keyOf(caller)) return taken();
    const now = Date.now();
    for (const [c, made] of regChallenges) if (made.until < now) regChallenges.delete(c);
    if (what === 'challenge') {
      const challenge = newChallenge();
      regChallenges.set(challenge, {
        until: now + REGISTER_CHALLENGE_MS,
        device: place.device ?? '',
      });
      return respond(HTTP.OK, {
        challenge,
        rp: { id: place.rpId, name: 'tree web' },
        user: {
          id: randomBytes(PASSKEY_USER_ID_BYTES).toString('base64url'),
          // The profile in the name, so the Passwords app tells work's passkey from personal's.
          name: `tree-web (${profile})`,
          displayName: `tree web approvals (${profile})`,
        },
        pubKeyCredParams: [{ type: 'public-key', alg: ES256 }],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          userVerification: 'required',
          residentKey: 'discouraged',
        },
        attestation: 'none',
        timeout: 60_000,
      });
    }
    if (what !== 'register') return fail(HTTP.NOT_FOUND, 'not found');
    const challenge = typeof body.challenge === 'string' ? body.challenge : '';
    // A challenge made for one place sets up nothing for another.
    if (regChallenges.get(challenge)?.device !== (place.device ?? ''))
      return fail(HTTP.BAD_REQUEST, 'that challenge is unknown or expired');
    regChallenges.delete(challenge);
    let key: Passkey;
    try {
      key = await verifyRegistration(mustShape('the registration', body, REGISTRATION_SCHEMA), {
        challenge,
        origin: place.origin,
        rpId: place.rpId,
      });
    } catch (err) {
      return fail(HTTP.BAD_REQUEST, `the passkey was not set up: ${message(err)}`);
    }
    const stored: StoredPasskey = {
      ...key,
      rp_id: place.rpId,
      origin: place.origin,
      ...(place.device ? { device: place.device } : {}),
    };
    // Under the phone lock, as `tw revoke` drops a device's key: a device revoked meanwhile gets none.
    const added = withPhoneLock(root, () => {
      const list = loadPasskeys(root);
      if (list.some((k) => k.device === place.device)) return false;
      if (place.device && !loadDevices(root).some((d) => d.id === place.device)) return false;
      writePasskeys(root, [...list, stored]);
      return true;
    });
    if (!added) return taken();
    tellAll({ kind: CHAT_KIND.PASSKEY, created: key.created, ...byDevice(caller) });
    return respond(HTTP.OK, { registered: true, created: key.created });
  };

  /**
   * A new passkey or phone, which can approve from now on: said in the chat of every open session,
   * whose `tw watch` hands it to the terminal (`handOn`), and in the server's log, so the user hears
   * of one that isn't theirs.
   */
  const tellAll = (line: Omit<ChatEntry, 'from'> & { kind: string }) => {
    for (const s of sessionIds(root))
      if (!load(s)?.closed) chat(root, s, { from: FROM.CHAIN, ...line });
    console.error(`access: ${JSON.stringify(line)}`);
  };

  const readAsk = (s: string, id: string): AskRecord | null => {
    try {
      return loadAsk(askFile(root, s, id));
    } catch {
      return null;
    }
  };

  /**
   * An approval request for the page's card: without its challenge and signature; `passkey` says
   * whether the caller (the local page, or this device) has its own set up.
   */
  /** Whether Ask again was pressed for ask `id`: once is enough, the message waits for Claude. */
  const toldAgain = (s: string, id: string) =>
    chatLines(root, s).some((e) => e.kind === CHAT_KIND.AGAIN && e.ask === id);

  const askView = (s: string, id: string, caller: Caller) => {
    if (!RUN_ID.test(id)) return fail(HTTP.BAD_REQUEST, 'bad ask id');
    const a = readAsk(s, id);
    if (!a) return fail(HTTP.NOT_FOUND, `no ask ${id}`);
    const { challenge: _challenge, assertion: _assertion, ...shown } = a;
    return respond(HTTP.OK, {
      ...shown,
      /** What approving this view signs: POST challenge takes it back. */
      shown: signedText(s, id, a),
      state: askState(a),
      detail_html: markdownHtml(a.detail),
      passkey: keyOf(caller) !== null,
      again:
        askState(a) === ASK_STATE.EXPIRED && isOneOf(ASK_ACTIONS, a.action) && !toldAgain(s, id),
      // The pinned copies the approval covers, as they are now: what it would post. A device reads
      // the images they show while the approval is open (`READ_WHEN.SHOWN_BY_OPEN_ASK`).
      ...(a.pins
        ? {
            pins: a.pins.map((p) => {
              const { text, matches } = pinnedCopy(root, s, p);
              return {
                pane: p.pane,
                sha256: p.sha256,
                matches,
                html: markdownHtml(text),
              };
            }),
          }
        : {}),
    });
  };

  /**
   * POST kill/:w[/:p]: ^B & (a window) or ^B x (a pane) on the page, after its yes or no. Only the
   * page kills (`MAY`): the agent has the files anyway. The names must be ones
   * the server lists, so never window 9 (changes, not a dir) and never a path; nothing a running
   * chain writes to (409). A pane that was its window's last takes the window, as in tmux. No chat
   * line: the page sees the `fs` events, and a chain that writes there again brings it back.
   */
  const killPost = (s: string, w: string, pane: string) => {
    if (!windowDirs(root, s).some((d) => d.id === w)) return fail(HTTP.NOT_FOUND, `no window ${w}`);
    if (pane && !panesOf(root, s, w).some((p) => p.id === pane)) {
      return fail(HTTP.NOT_FOUND, `no pane ${w}/${pane}`);
    }
    const target = pane ? `${w}/${pane}` : w;
    const busy = unfinishedRuns(root, s).find(
      (r) =>
        r.state === RUN_STATE.RUNNING &&
        (r.pane === w || r.pane === target || (!pane && !!r.pane?.startsWith(`${w}/`))),
    );
    if (busy) return fail(HTTP.CONFLICT, `run ${busy.id} is writing to ${busy.pane ?? target}`);
    const dir = join(root, s, w);
    if (pane) rmSync(join(dir, pane));
    // A window goes with its last pane, unless files that are no pane (a .csv) are still in it.
    const kept = pane ? readdirSync(dir).filter((f) => !f.startsWith('.')) : [];
    const whole = kept.length === 0;
    if (whole) rmSync(dir, { recursive: true, force: true });
    rescan();
    const others = kept.length && !panesOf(root, s, w).length ? { kept } : {};
    return respond(HTTP.OK, {
      ok: true,
      killed: whole ? 'window' : 'pane',
      path: target,
      ...others,
    });
  };

  /** The sessions a close is under way in (a save first can take a while): a second one is 409. */
  const closing = new Set<string>();

  /**
   * The save before a close (`{save: true}`): its run when ✓ (or ▲), else the 502 that says why,
   * after a `save` chat line that `tw watch` hands on (`{run, closed: false}`, source page: only
   * the page closes), so the agent summarizes the ✗ run with `--re` that line.
   */
  const saveBeforeClose = async (req: Request, s: string, srv: Srv): Promise<Run | Response> => {
    srv.timeout(req, STORE_WAIT_S);
    const saved = await saveSession(root, s, profile, opts.save);
    if (saved.ok) return saved;
    const bad = saved.steps.find((x) => !x.ok);
    const why = bad ? `${bad.name}: ${bad.note ?? 'failed'}` : 'the save stopped';
    const line = {
      from: FROM.USER,
      source: SOURCE.PAGE,
      kind: CHAT_KIND.SAVE,
      run: saved.id,
    };
    userChat(root, s, { ...line, closed: false });
    return respond(HTTP.BAD_GATEWAY, {
      error: `not saved, so the session stays open: ${why}`,
      run: saved.id,
    });
  };

  /**
   * POST close: ^B s, then x on the page, after its yes, as tmux's kill-session but nothing is
   * deleted. Only the page closes (its token; `MAY`). The `close` line goes first and `closed` after, so
   * a watch that sees `closed` has the line to hand on (`watchSessions`), which tells the agent
   * and ends its Monitor. With `{save: true}` the session is saved first (`saveSession`): no
   * passkey, since it can only reach the store the user set. The `close` line then carries the
   * save, `save: {run, level}` (`success`, or `warning` when the guard held files), so the agent
   * learns it from the line its watch hands on. A ✗ save is a 502 with its reason and run, after
   * a `save` line (`saveBeforeClose`), and the session stays open. The save awaits git and the
   * guard, so the server answers other requests meanwhile.
   */
  const closePost = async (req: Request, s: string, session: Session, srv: Srv) => {
    if (session.closed) return fail(HTTP.CONFLICT, `session ${s} is already closed`);
    const body = await readBody(req);
    if (body instanceof Response) return body;
    if (body.save !== undefined && typeof body.save !== 'boolean')
      return fail(HTTP.BAD_REQUEST, 'save is true or false');
    if (closing.has(s)) return fail(HTTP.CONFLICT, `session ${s} is being closed already`);
    if (body.save === true && !readStore(root))
      return fail(HTTP.CONFLICT, 'no store set: set one under Store (^B ?), or tw store set <url>');
    closing.add(s);
    try {
      const saved = body.save === true ? await saveBeforeClose(req, s, srv) : undefined;
      if (saved instanceof Response) return saved;
      const level = field(field(saved?.output, 'result'), 'level');
      const sent = inSession(root, s, () => {
        // Read again: the session may have changed while it was saved.
        const now = loadSession(root, s);
        if (now.closed) return null;
        const line = userChat(root, s, {
          from: FROM.USER,
          source: SOURCE.PAGE,
          kind: CHAT_KIND.CLOSE,
          ...(saved ? { save: { run: saved.id, level } } : {}),
        });
        const next: Session = { ...now, closed: line.ts };
        writeAtomic(sessionFile(root, s), json(next));
        sessions.set(s, next);
        return line;
      });
      if (!sent) return fail(HTTP.CONFLICT, `session ${s} is already closed`);
      syncWatches(); // its repos' watches end now, not at the next rescan
      const store = field(saved?.output, 'store');
      return respond(HTTP.OK, {
        ok: true,
        ...sent,
        ...(saved && isObject(store) ? { save: { run: saved.id, ...store } } : {}),
      });
    } finally {
      closing.delete(s);
    }
  };

  // ---- the store: its URL set with the local page's passkey (`MAY`: the page only) ----

  /** Challenges to set the store: challenge → the URL it was made for, and its expiry (ms). */
  const storeChallenges = new Map<string, { url: string; until: number }>();

  /**
   * POST store/challenge {url} → the options for `navigator.credentials.get`: a challenge made for
   * that URL (good once, for STORE_CHALLENGE_MS) and the local page's passkey only. 400 for a URL
   * the store refuses; 409 for a public repo (checked here too, so nobody signs for nothing) or with
   * no passkey set up.
   */
  const storeChallenge = async (req: Request, srv: Srv, caller: Caller) => {
    const body = await readBody(req);
    if (body instanceof Response) return body;
    let url: string;
    try {
      url = storeUrl(typeof body.url === 'string' ? body.url : '').url;
    } catch (err) {
      return fail(HTTP.BAD_REQUEST, message(err));
    }
    const key = keyOf(caller);
    if (!key) return fail(HTTP.CONFLICT, SET_UP_PASSKEY);
    srv.timeout(req, STORE_WAIT_S);
    try {
      await refusePublic(url, opts.save?.git);
    } catch (err) {
      return fail(HTTP.CONFLICT, message(err));
    }
    const now = Date.now();
    for (const [c, made] of storeChallenges) if (made.until < now) storeChallenges.delete(c);
    const challenge = newChallenge();
    storeChallenges.set(challenge, { url, until: now + STORE_CHALLENGE_MS });
    return respond(HTTP.OK, signOptions(key, challenge));
  };

  /**
   * POST store {url, challenge, assertion}: the local page's passkey signed a challenge that
   * `storeChallenge` made for this very URL (checked as an approval's: 400 when it doesn't hold),
   * then `setStore`: the public check before anything is written, the clone, and store.json with
   * `by: page` (409 when one of them refuses, with why).
   */
  const storeSet = async (req: Request, srv: Srv, caller: Caller) => {
    const body = await readBody(req);
    if (body instanceof Response) return body;
    const key = keyOf(caller);
    if (!key) return fail(HTTP.CONFLICT, SET_UP_PASSKEY);
    const challenge = typeof body.challenge === 'string' ? body.challenge : '';
    const url = typeof body.url === 'string' ? body.url.trim() : '';
    // A challenge made for one URL sets no other, and counts once.
    const made = storeChallenges.get(challenge);
    storeChallenges.delete(challenge);
    if (made?.url !== url || made.until < Date.now())
      return fail(HTTP.BAD_REQUEST, 'that challenge is unknown, expired or made for another URL');
    try {
      await signedBy(key, body.assertion, challenge);
    } catch (err) {
      return fail(HTTP.BAD_REQUEST, `not set: ${message(err)}`);
    }
    srv.timeout(req, STORE_WAIT_S);
    try {
      return respond(HTTP.OK, {
        ok: true,
        store: await setStore(root, url, STORE_BY.PAGE, opts.save?.git),
      });
    } catch (err) {
      return fail(HTTP.CONFLICT, message(err));
    }
  };

  // ---- the guard's judge, off or on: the page only (`MAY`) ----

  /** Challenges to turn the judge off: challenge → the session it was made for, and its expiry (ms). */
  const guardChallenges = new Map<string, { s: string; until: number }>();
  /** One change of the judge at a time, as with answers: two quick clicks write one line. */
  let guardChanges: Promise<unknown> = Promise.resolve();

  /**
   * POST guard/challenge → the options for `navigator.credentials.get`: a challenge made for this
   * session (good once, for GUARD_CHALLENGE_MS) and the local page's passkey only. 409 while the
   * judge is off already, or with no passkey set up.
   */
  const guardChallenge = (s: string, caller: Caller) => {
    const key = keyOf(caller);
    if (judgeIsOff(root, s)) return fail(HTTP.CONFLICT, 'the guard’s judge is off already');
    if (!key) return fail(HTTP.CONFLICT, SET_UP_PASSKEY);
    const now = Date.now();
    for (const [c, made] of guardChallenges) if (made.until < now) guardChallenges.delete(c);
    const challenge = newChallenge();
    guardChallenges.set(challenge, { s, until: now + GUARD_CHALLENGE_MS });
    return respond(HTTP.OK, signOptions(key, challenge));
  };

  /**
   * The id of the local page's passkey once `body` holds its signature over a challenge
   * `guardChallenge` made for session `s`, checked as an approval's; else the failure to answer.
   */
  const offSigned = async (
    body: Record<string, unknown>,
    s: string,
    caller: Caller,
  ): Promise<string | Response> => {
    const key = keyOf(caller);
    if (!key) return fail(HTTP.CONFLICT, SET_UP_PASSKEY);
    const challenge = typeof body.challenge === 'string' ? body.challenge : '';
    // A challenge made for one session turns nothing off in another, and counts once.
    const made = guardChallenges.get(challenge);
    guardChallenges.delete(challenge);
    if (made?.s !== s || made.until < Date.now())
      return fail(HTTP.BAD_REQUEST, 'that challenge is unknown or expired');
    try {
      await signedBy(key, body.assertion, challenge);
      return key.id;
    } catch (err) {
      return fail(HTTP.BAD_REQUEST, `not turned off: ${message(err)}`);
    }
  };

  /**
   * POST guard: `{mode: 'off', challenge, assertion}` (the local page's passkey, see `offSigned`)
   * or `{mode: 'on'}`, which needs none: on only ever puts the judge back. `guard` in session.json
   * goes first and the chat line after, so the judge is as the line says when `tw watch` hands it
   * to the agent. 409 once the session is closed, or with the judge in that mode already.
   */
  const guardSet = async (req: Request, s: string, caller: Caller) => {
    const body = await readBody(req);
    if (body instanceof Response) return body;
    const { mode } = body;
    if (!isOneOf(GUARD_MODES, mode)) return fail(HTTP.BAD_REQUEST, 'mode is on or off');
    const result = guardChanges.then(async () => {
      // Read now, not from the cache: `tw guard <s> --on` writes it too.
      const session = loadSession(root, s);
      if (session.closed) return fail(HTTP.CONFLICT, `session ${s} is closed`);
      if ((session.guard?.mode ?? GUARD_MODE.ON) === mode)
        return fail(HTTP.CONFLICT, `the guard’s judge is ${mode} already`);
      const proof = mode === GUARD_MODE.OFF ? await offSigned(body, s, caller) : null;
      if (proof instanceof Response) return proof;
      const guard: SessionGuard = {
        mode,
        at: new Date().toISOString(),
        by: 'page',
        ...(proof === null ? {} : { credential: proof }),
      };
      inSession(root, s, () => {
        const next: Session = { ...loadSession(root, s), guard }; // read again after the signature
        writeAtomic(sessionFile(root, s), json(next));
        sessions.set(s, next);
      });
      const line = { from: FROM.USER, source: SOURCE.PAGE, kind: CHAT_KIND.GUARD, mode };
      return respond(HTTP.OK, { ok: true, ...userChat(root, s, line), guard });
    });
    guardChanges = result.catch(() => undefined);
    return result;
  };

  /**
   * POST asks/:id/challenge → the options for `navigator.credentials.get`, with this request's
   * challenge and the caller's own passkey only (the local page's, or this device's);
   * POST asks/:id/answer → `{answer: 'approve', assertion}` (that passkey's signature, checked
   * here on its RP ID and origin: another place's key is refused, and so is a device's key set up
   * after the ask was made, 409, as `tw ask` would refuse it) or `{answer: 'decline'}` (no
   * signature needed: it only blocks). Recorded once; on a device, the record and the chat line
   * name it. `MAY` decides who reaches this (the page, a device).
   */
  const askPost = async (req: Request, s: string, id: string, what: string, caller: Caller) => {
    if (!RUN_ID.test(id)) return fail(HTTP.BAD_REQUEST, 'bad ask id');
    const body = await readBody(req);
    if (body instanceof Response) return body;
    const result = answers.then(async () => {
      const a = readAsk(s, id);
      if (!a) return fail(HTTP.NOT_FOUND, `no ask ${id}`);
      const now = Date.now();
      const at = new Date(now).toISOString();
      if (askState(a, now) !== ASK_STATE.PENDING)
        return fail(HTTP.CONFLICT, `this approval is ${askState(a, now)}`);
      const key = keyOf(caller);
      const place = placeOf(caller);
      // A device's key is checked against the origin it was set up on (`expectedFor`): reached on
      // another one now (another port or name), it can't sign there.
      const moved =
        key?.device !== undefined && key.origin !== place.origin
          ? fail(
              HTTP.CONFLICT,
              `this device's passkey was set up on ${String(key.origin)}, not ${place.origin}: tw revoke it and pair again`,
            )
          : null;
      // `tw ask` trusts a device's key only if it was there when it asked (`trustedPasskey`):
      // refused here too, so the phone never shows approved while `tw ask` says invalid. By the
      // ids the ask recorded from that same snapshot, not by time (see `AskRecord.passkeys`).
      const late =
        key?.device !== undefined && !(a.passkeys ?? []).includes(key.id)
          ? fail(
              HTTP.CONFLICT,
              'this device’s passkey was set up after this approval was asked: it can approve the next one; answer this one on the host',
            )
          : null;
      if (what === 'challenge') {
        if (!key) return fail(HTTP.CONFLICT, SET_UP_PASSKEY);
        if (moved) return moved;
        if (late) return late;
        // What the card showed, not what the record says by now, is what the user agrees to.
        const signed = signedText(s, id, a);
        if (body.shown !== signed)
          return fail(HTTP.CONFLICT, 'this approval changed since it was shown: read it again');
        return respond(HTTP.OK, signOptions(key, signed));
      }
      if (what !== 'answer') return fail(HTTP.NOT_FOUND, 'not found');
      const answer = (
        state: AskState,
        extra: Partial<AskRecord>,
        said: (typeof ANSWER)[keyof typeof ANSWER],
      ) => {
        const record = {
          state,
          ...extra,
          by: 'page',
          ...byDevice(caller),
          answered_at: at,
        } as const;
        if (!answerAsk(root, s, id, () => record))
          return fail(HTTP.CONFLICT, 'this approval was answered meanwhile');
        chat(root, s, {
          from: FROM.USER,
          source: SOURCE.PAGE,
          kind: CHAT_KIND.ANSWER,
          ask: id,
          answer: said,
          ...byDevice(caller),
        });
        return respond(HTTP.OK, { ask: id, state });
      };
      if (body.answer === ANSWER.DECLINE) return answer(ASK_STATE.DECLINED, {}, ANSWER.DECLINE);
      if (body.answer !== ANSWER.APPROVE)
        return fail(HTTP.BAD_REQUEST, 'answer is approve or decline');
      if (!key) return fail(HTTP.CONFLICT, SET_UP_PASSKEY);
      if (moved) return moved;
      if (late) return late;
      if (typeof body.assertion !== 'object' || body.assertion === null)
        return fail(HTTP.BAD_REQUEST, 'approve needs the passkey’s assertion');
      let assertion: Assertion;
      try {
        assertion = await signedBy(key, body.assertion, signedText(s, id, a));
      } catch (err) {
        return fail(HTTP.BAD_REQUEST, `not approved: ${message(err)}`);
      }
      // `tw ask` refuses it too; refusing here keeps the card from saying approved meanwhile.
      const changed = pinsChanged(root, s, a.pins ?? []);
      if (changed) return fail(HTTP.CONFLICT, `not approved: ${changed}`);
      return answer(ASK_STATE.APPROVED, { assertion, credential: key.id }, ANSWER.APPROVE);
    });
    answers = result.catch(() => undefined);
    return result;
  };

  /** Whether `req` may go on: the page's token, or for what loads without a header, its stand-in. */
  const letIn = (req: Request, url: URL): boolean => {
    if (sameSecret(req.headers.get('x-tree-web-token') ?? '', token)) return true;
    if (req.method !== 'GET') return false;
    if (!sameSecret(cookieValue(req.headers.get('cookie'), sub.name) ?? '', sub.value))
      return false;
    if (SUBRESOURCE.test(url.pathname)) return true;
    // An EventSource sends no header. A browser's console shows its URL, and another server on
    // localhost gets the cookie: neither is enough without the other.
    return url.pathname === '/events' && sameSecret(url.searchParams.get('key') ?? '', sub.events);
  };

  /** What anyone gets: the page that takes a link's code, its exchange, and that a server is here. */
  const openRoute = async (req: Request, url: URL): Promise<Response> => {
    const { pathname } = url;
    // Not to a token that is no longer good: that page asks with it, and is told so (401).
    const stale = req.headers.has('x-tree-web-token');
    if (req.method === 'GET' && !stale && (pathname === '/' || pathname === ENTER_PATH))
      // 200, though it lets nobody in: every load of the page starts with it, and a browser logs
      // any other status as an error.
      return new Response(ENTER_HTML, {
        headers: { ...HTML_HEADERS, 'Content-Security-Policy': ENTER_CSP },
      });
    if (req.method === 'GET' && pathname === '/health') {
      const n = url.searchParams.get('n');
      return respond(HTTP.OK, {
        ok: true,
        pid: process.pid,
        ...(n && SECRET.test(n) ? { proof: proofOf(token, n) } : {}),
      });
    }
    if (req.method === 'POST' && pathname === ENTER_PATH) {
      const body = await readBody(req);
      if (body instanceof Response) return body;
      if (typeof body.code === 'string' && redeemLink(root, body.code))
        return respond(HTTP.OK, { token });
    }
    return fail(HTTP.UNAUTHORIZED, NOT_LET_IN);
  };

  /**
   * The local listener: Host on every request, against DNS rebinding (GETs serve private issue
   * text), Origin on every POST, then the page's token (`letIn`); without it only `openRoute`. The
   * LAN listener has its own gate (`lanFetch`).
   */
  const localFetch = async (req: Request, srv: Srv): Promise<Response> => {
    if (!hosts.has(req.headers.get('host') ?? '')) return fail(HTTP.FORBIDDEN, 'foreign Host');
    if (req.method === 'POST' && !origins.has(req.headers.get('origin') ?? ''))
      return fail(HTTP.FORBIDDEN, 'foreign or missing Origin');
    const url = new URL(req.url);
    // A link's code is used up also in a browser that is let in already.
    if (url.pathname === ENTER_PATH || !letIn(req, url)) return openRoute(req, url);
    return route(req, srv);
  };

  /**
   * `/api/s/:s/<what>[/a[/b]]`: the session (400 for a bad id, 404 for none), what is asked of it
   * and `n`, the segments from `what` on; a Response for any other path (404).
   */
  const sessionPath = (seg: string[]) => {
    if (seg[1] !== 's' || seg.length < SESSION_SEGS + 1) return fail(HTTP.NOT_FOUND, 'not found');
    const s = seg[2] ?? '';
    if (!SESSION_ID.test(s)) return fail(HTTP.BAD_REQUEST, 'bad session id');
    const session = sessions.get(s) ?? load(s);
    if (!session) return fail(HTTP.NOT_FOUND, `no session ${s}`);
    const [what = '', a = '', b = ''] = seg.slice(SESSION_SEGS);
    return { s, session, what, a, b, n: seg.length - SESSION_SEGS };
  };

  /**
   * A GET's read, which `MAY_READ` checks before anything answers, what answers it, and what it
   * reads when a rule's condition needs that (an image's session and name).
   */
  type Get = readonly [GetRead, () => Response | Promise<Response>, ReadTarget?];
  /**
   * The GET routes: each one names its read (`GET_READ`), so none answers before `MAY_READ` let its
   * caller read it; a Response for a path that is bad (400) or none (404).
   */
  const getRoute = (req: Request, srv: Srv, seg: string[], caller: Caller): Get | Response => {
    const url = new URL(req.url);
    const device = caller.kind === CALLER.DEVICE;
    if (seg.length === 1) {
      if (seg[0] === '') return [GET_READ.VIEW, () => (device ? phonePage() : page())];
      if (seg[0] === 'page.js') return [GET_READ.PAGE_JS, () => bundle('page.ts')];
      if (seg[0] === 'phone.js') return [GET_READ.PHONE_JS, () => bundle('phone.ts')];
      if (seg[0] === 'health')
        return [
          GET_READ.HEALTH,
          () =>
            respond(
              HTTP.OK,

              device ? { ok: true } : { ok: true, pid: process.pid, root, port },
            ),
        ];
      if (seg[0] === 'events') return [GET_READ.EVENTS, () => events(req, srv)];
    }
    if (seg[0] !== 'api') return fail(HTTP.NOT_FOUND, 'not found');
    if (seg.length === 2 && seg[1] === 'sessions')
      return [GET_READ.SESSIONS, () => respond(HTTP.OK, device ? bellSessions() : listSessions())];
    if (seg.length === 2 && seg[1] === 'phone') return [GET_READ.DEVICES, phoneView];
    if (seg.length === 2 && seg[1] === 'store')
      return [GET_READ.STORE, () => respond(HTTP.OK, storeState(root))];
    const at = sessionPath(seg);
    if (at instanceof Response) return at;
    const { s, session, what, a, b, n } = at;
    if (what === 'passkey' && n === 1) return [GET_READ.PASSKEY, () => passkeyView(caller)];
    if (what === 'store' && n === 1)
      return [
        GET_READ.STORE,
        async () =>
          respond(HTTP.OK, {
            store: readStore(root)?.url ?? null,
            repos: await repoStates(session),
          }),
      ];
    if (what === 'asks' && n === 2) return [GET_READ.ASK, () => askView(s, a, caller)];
    if (what === 'windows' && n === 1)
      return [
        GET_READ.WINDOWS,
        () => {
          const windows = windowDirs(root, s).map((w) => ({
            ...w,
            panes: panesOf(root, s, w.id),
          }));
          // Before the first run: its window as that run will make it.
          const n = nextNumber(windows);
          const runs = windows.some((w) => w.name === RUNS_WINDOW)
            ? []
            : [{ id: `${String(n)}-runs`, n, name: RUNS_WINDOW, virtual: true, panes: [] }];
          const progress = { ...PROGRESS_WINDOW, items: readProgress(root, s) };
          return respond(HTTP.OK, [progress, ...windows, ...runs, CHANGES_WINDOW]);
        },
      ];
    if (what === 'w' && n === WHAT_A_B)
      return [GET_READ.PANE, () => paneView(s, session, `${a}/${b}`, url)];
    if (what === 'pending' && n === 1)
      return [GET_READ.PENDING, () => respond(HTTP.OK, pendingOf(s))];
    if (what === 'pending' && n === 2 && a === 'preview')
      return [GET_READ.PREVIEW, () => previewView(s, session, url)];
    if (what === 'chat' && n === 1) return [GET_READ.CHAT, () => chatView(s, url)];
    if (what === 'runs' && n === 1) return [GET_READ.RUNS, () => respond(HTTP.OK, runList(s))];
    if (what === 'runs' && n === 2)
      return [
        GET_READ.RUNS,
        () => {
          if (!RUN_ID.test(a)) return fail(HTTP.BAD_REQUEST, 'bad run id');
          const run = readRun(s, a);
          return run ? respond(HTTP.OK, run) : fail(HTTP.NOT_FOUND, `no run ${a}`);
        },
      ];
    if (what === 'changes' && n === 1)
      return [GET_READ.CHANGES, () => changesView(s, session, url)];
    if (what === 'commits' && n === 1) return [GET_READ.COMMITS, () => commitsView(session, url)];
    if (what === 'asset' && n === 2)
      return [GET_READ.ASSET, () => assetView(s, a, device), { s, name: a }];
    return fail(HTTP.NOT_FOUND, 'not found');
  };

  /** The routes, past a listener's gate: the local page's requests and a paired device's. */
  const route = async (req: Request, srv: Srv): Promise<Response> => {
    const post = req.method === 'POST';
    if (!post && req.method !== 'GET') return fail(HTTP.METHOD_NOT_ALLOWED, 'GET or POST only');
    const url = new URL(req.url);
    let seg: string[];
    try {
      // Decoded per segment: `%2e%2e%2f` becomes `../` inside one segment and fails its check.
      seg = url.pathname.split('/').slice(1).map(decodeURIComponent);
    } catch {
      return fail(HTTP.BAD_REQUEST, 'bad percent-encoding');
    }
    const caller = callerOf(req);
    if (!post) {
      const get = getRoute(req, srv, seg, caller);
      if (get instanceof Response) return get;
      const [read, answer, at] = get;
      const why = readRefusal(caller.kind, read, root, at);
      return why === null ? answer() : fail(HTTP.FORBIDDEN, why);
    }
    if (seg[0] !== 'api') return fail(HTTP.NOT_FOUND, 'not found');
    // Each POST is one action that `MAY` allows its caller or not (403); `event` reads its action
    // from its body.
    const gate = (action: PostAction, go: () => Response | Promise<Response>) =>
      refuse(caller, action) ?? go();
    if (seg[1] === 'phone') {
      const [verb = '', id = '', last = ''] = seg.slice(2);
      const m = seg.length - 2;
      if (m === 1 && verb === 'pair')
        return gate(POST_ACTION.PAIR, () => pairFromPage(req, caller));
      if (m === 2 && verb === 'pair' && id === 'challenge')
        return gate(POST_ACTION.PAIR, () => pairChallenge(caller));
      if (m === 2 && verb === 'pair' && id === 'cancel')
        return gate(POST_ACTION.PAIR_CANCEL, () => cancelPairFromPage(req));
      if (m === WHAT_A_B && verb === 'devices' && last === 'revoke')
        return gate(POST_ACTION.REVOKE, () => revokeFromPage(id));
      return fail(HTTP.NOT_FOUND, 'not found');
    }
    if (seg[1] === 'store') {
      if (seg.length === 2) return gate(POST_ACTION.STORE, () => storeSet(req, srv, caller));
      if (seg.length === STORE_CHALLENGE_SEGS && seg[2] === 'challenge')
        return gate(POST_ACTION.STORE, () => storeChallenge(req, srv, caller));
      return fail(HTTP.NOT_FOUND, 'not found');
    }
    const at = sessionPath(seg);
    if (at instanceof Response) return at;
    const { s, session, what, a, b, n } = at;
    if (what === 'event' && n === 1) return event(req, s, session, srv, caller);
    if (what === 'passkey' && n === 2)
      return gate(POST_ACTION.PASSKEY, () => passkeyPost(req, s, a, caller));
    if (what === 'asks' && n === WHAT_A_B)
      return gate(POST_ACTION.ANSWER, () => askPost(req, s, a, b, caller));
    if (what === 'kill' && (n === 2 || n === WHAT_A_B))
      return gate(POST_ACTION.KILL, () => killPost(s, a, b));
    if (what === 'close' && n === 1)
      return gate(POST_ACTION.CLOSE, () => closePost(req, s, session, srv));
    if (what === 'guard' && n === 1) return gate(POST_ACTION.GUARD, () => guardSet(req, s, caller));
    if (what === 'guard' && n === 2 && a === 'challenge')
      return gate(POST_ACTION.GUARD, () => guardChallenge(s, caller));
    return fail(HTTP.NOT_FOUND, 'not found');
  };

  // ---- phone mode: the setup and LAN listeners (see the docblock) ----

  let lanName: string | undefined;
  const phoneHost = () => (lanName ??= (opts.host ?? lanHost()).toLowerCase());
  const phone: {
    lan: Listener | null;
    setup: Listener | null;
    tls: LanTls | null;
    /** `tlsStamp()` when `tls` was read. */
    stamp: string;
    /** The last error said, so the poll says it once. */
    error: string;
    stopped: boolean;
  } = {
    lan: null,
    setup: null,
    tls: null,
    stamp: '',
    error: '',
    stopped: false,
  };
  const report = (text: string) => {
    if (text !== phone.error) console.error(`phone mode: ${text}`);
    phone.error = text;
  };
  /** The TLS files' stat: it changes when another process (tw pair) makes one again. */
  const tlsStamp = () =>
    [PHONE_FILE.AUTHORITY, PHONE_FILE.HOST]
      .map((f) => {
        const st = statSync(join(root, PHONE_FILE.TLS_DIR, f), {
          throwIfNoEntry: false,
        });
        return st ? `${String(st.mtimeMs)}:${String(st.size)}:${String(st.ino)}` : '-';
      })
      .join('|');

  /** POST /pair {code}: uses the live code up and pairs the device (see `redeemPairing`). */
  const pairPost = async (req: Request) => {
    const body = await readBody(req);
    if (body instanceof Response) return body;
    const code = typeof body.code === 'string' ? body.code : '';
    const paired = redeemPairing(root, code, req.headers.get('user-agent') ?? '');
    if (!paired)
      return fail(
        HTTP.UNAUTHORIZED,
        'this pairing code is used, expired or wrong: run tw pair again',
      );
    void syncPhone(); // the code is used up: the setup listener stops
    const { id, name } = paired.device;
    tellAll({ kind: CHAT_KIND.PAIRED, device: { id, name } });
    return Response.json(
      { ok: true, device: id, name, go: '/' },
      {
        headers: {
          ...HEADERS,
          'Set-Cookie': deviceCookie(profile, paired.token),
        },
      },
    );
  };

  /** The LAN listener's gate (see the docblock), then the same routes as the local page's. */
  const lanFetch = async (req: Request, srv: Srv): Promise<Response> => {
    // Host on every request (DNS rebinding), Origin on every POST; browsers send them lowercased.
    const self = `${phoneHost()}:${String(srv.port)}`;
    if (req.headers.get('host') !== self) return fail(HTTP.FORBIDDEN, 'foreign Host');
    const post = req.method === 'POST';
    if (post && req.headers.get('origin') !== `https://${self}`)
      return fail(HTTP.FORBIDDEN, 'foreign or missing Origin');
    if (new URL(req.url).pathname === PAIR_PATH) {
      if (post) return pairPost(req);
      if (req.method !== 'GET') return fail(HTTP.METHOD_NOT_ALLOWED, 'GET or POST only');
      return new Response(PAIR_HTML, {
        headers: {
          ...HTML_HEADERS,
          'Content-Security-Policy': csp(PAIR_JS),
          'Referrer-Policy': 'no-referrer',
        },
      });
    }
    const cookie = cookieValue(req.headers.get('cookie'), DEVICE_COOKIE[profile]);
    const device = cookie === null ? null : deviceByToken(root, cookie);
    if (!device && !post && new URL(req.url).pathname === '/')
      return new Response(UNPAIRED_HTML, { status: HTTP.UNAUTHORIZED, headers: HTML_HEADERS });
    if (!device)
      return fail(HTTP.UNAUTHORIZED, 'this device is not paired: run tw pair and open its link');
    touchDevice(root, device);
    lanCaller.set(req, { device, origin: `https://${self}` });
    return route(req, srv);
  };

  /** The setup listener: the page and the authority's certificate, nothing else. */
  const setupFetch = (req: Request): Response => {
    const tls = phone.tls;
    const path = new URL(req.url).pathname;
    if (req.method !== 'GET' || !tls) return fail(HTTP.NOT_FOUND, 'not found');
    if (path === SETUP_PATH.PAGE)
      return new Response(setupHtml(tls.fingerprint), {
        headers: HTML_HEADERS,
      });
    if (path === SETUP_PATH.CA)
      return new Response(tls.caDer, {
        headers: {
          ...HEADERS,
          'Content-Type': 'application/x-x509-ca-cert',
          'Content-Disposition': 'attachment; filename="tree-web-ca.crt"',
        },
      });
    return fail(HTTP.NOT_FOUND, 'not found');
  };

  /** A listener on every interface (https with `tls`), or null, said once, when it can't bind. */
  const listen = (
    port: number,
    handler: (req: Request, srv: Srv) => Response | Promise<Response>,
    tls?: LanTls,
  ): Listener | null => {
    const fetch = async (req: Request, srv: Srv) => {
      try {
        return await handler(req, srv);
      } catch (err) {
        return fail(HTTP.INTERNAL_SERVER_ERROR, message(err));
      }
    };
    const common = {
      hostname: '0.0.0.0',
      port,
      maxRequestBodySize: MAX_REQUEST_BYTES,
      fetch,
    };
    try {
      return tls
        ? Bun.serve({ ...common, tls: { cert: tls.cert, key: tls.key } })
        : Bun.serve(common);
    } catch (err) {
      report(`can't listen on port ${String(port)}: ${message(err)}`);
      return null;
    }
  };
  /**
   * Stops a listener and drops its connections. Its port is free at once; the promise is not
   * awaited, as Bun 1.3's never settles for a TLS listener whose event stream was closed just
   * before (a revoked device's, see below).
   */
  const close = (l: Listener | null) => {
    void l?.stop(true);
  };

  /**
   * The listeners as the files say: setup while a pairing code is live, LAN while a code is live
   * or a device is paired, neither otherwise. The TLS files are read again (and the LAN listener
   * started again) when another process changed them or the host certificate is due.
   */
  const syncPhoneNow = async () => {
    if (phone.stopped) return;
    const now = Date.now();
    const devices = loadDevices(root);
    // A revoked device's open event stream ends now, not at its next request.
    for (const [c, id] of deviceStreams) {
      if (devices.some((d) => d.id === id)) continue;
      deviceStreams.delete(c);
      clients.delete(c);
      try {
        c.close();
      } catch {
        // Closed by the device already.
      }
    }
    const live = livePairing(root, now) !== null;
    if (!live) {
      close(phone.setup);
      phone.setup = null;
    }
    if (!live && !devices.length) {
      close(phone.lan);
      phone.lan = null;
      phone.error = '';
      return;
    }
    if (!phone.tls || now >= phone.tls.renewAt || tlsStamp() !== phone.stamp) {
      const tls = await ensureTls(root, phoneHost(), profile, now);
      phone.stamp = tlsStamp();
      if (tls.cert !== phone.tls?.cert) {
        close(phone.lan); // started again below, with the new certificate
        phone.lan = null;
      }
      phone.tls = tls;
    }
    if (phone.stopped) return;
    phone.lan ??= listen(lanPort, lanFetch, phone.tls);
    if (live) phone.setup ??= listen(setupPort, setupFetch);
  };
  let phoneSync: Promise<void> = Promise.resolve();
  /** One sync at a time, in order; a failure is said once and the next sync tries again. */
  const syncPhone = () => {
    phoneSync = phoneSync.then(syncPhoneNow).catch((err: unknown) => {
      report(message(err));
    });
    return phoneSync;
  };

  // ---- Pair a phone, on the local page (the page only: `MAY_READ`, `MAY`) ----

  /** GET /api/phone: what the dialog shows; the pairing's expiry, never its code. */
  const phoneView = async () => {
    await syncPhone();
    const live = livePairing(root);
    const devices = listDevices(root);
    const down = phone.lan === null && (live !== null || devices.length > 0);
    return respond(HTTP.OK, {
      host: phoneHost(),
      lan: phone.lan?.port ?? null,
      setup: phone.setup?.port ?? null,
      ...(down && phone.error ? { error: phone.error } : {}),
      pairing: live ? { expires: live.expires } : null,
      devices,
    });
  };

  /** Challenges to pair a phone: challenge → its expiry (ms). */
  const pairChallenges = new Map<string, number>();
  /**
   * POST /api/phone/pair/challenge → `{sign}`: what the local page's passkey signs to pair a phone
   * (good once, for PAIR_CHALLENGE_MS), or null while it has none.
   */
  const pairChallenge = (caller: Caller) => {
    const key = keyOf(caller);
    if (!key) return respond(HTTP.OK, { sign: null });
    const now = Date.now();
    for (const [c, until] of pairChallenges) if (until < now) pairChallenges.delete(c);
    const challenge = newChallenge();
    pairChallenges.set(challenge, now + PAIR_CHALLENGE_MS);
    return respond(HTTP.OK, { sign: signOptions(key, challenge) });
  };

  /**
   * POST /api/phone/pair {challenge, assertion}: `tw pair` from the page, with the URLs on the ports
   * the listeners got (tests ask for any free one) and each URL's QR code. The only answer that
   * carries the code. A phone approves with its own passkey, so the local one, when there is one,
   * has to agree: its signature over a challenge `pairChallenge` made (400 when it doesn't hold).
   */
  const pairFromPage = async (req: Request, caller: Caller) => {
    const body = await readBody(req);
    if (body instanceof Response) return body;
    const key = keyOf(caller);
    if (key) {
      const challenge = typeof body.challenge === 'string' ? body.challenge : '';
      const until = pairChallenges.get(challenge) ?? 0;
      pairChallenges.delete(challenge);
      if (until < Date.now())
        return fail(HTTP.BAD_REQUEST, 'this computer’s passkey has to agree to a new phone');
      try {
        await signedBy(key, body.assertion, challenge);
      } catch (err) {
        return fail(HTTP.BAD_REQUEST, `not paired: ${message(err)}`);
      }
    }
    const host = phoneHost();
    const made = await pair(root, { host, lanPort, setupPort, profile });
    await syncPhone();
    const lan = phone.lan?.port;
    const setup = phone.setup?.port;
    if (lan === undefined || setup === undefined)
      return fail(
        HTTP.SERVICE_UNAVAILABLE,
        `phone mode can't listen on the LAN: ${phone.error || 'see the server log'}`,
      );
    const links = pairLinks(host, lan, setup, made.code);
    return respond(HTTP.OK, {
      ...made,
      ...links,
      lan_port: lan,
      setup_port: setup,
      qr: { setup: qrSvg(links.setup_url), pair: qrSvg(links.pair_url) },
    });
  };

  /**
   * POST /api/phone/pair/cancel {code?}: Pair a phone closed with its code unused. Drops the live
   * code when it is `code` (any live one without), and the listeners follow now, not at the next
   * poll: the setup one stops, and the LAN one too with no phone paired. 200 with no live code as
   * well; never the code.
   */
  const cancelPairFromPage = async (req: Request) => {
    const body = await readBody(req);
    if (body instanceof Response) return body;
    const code = body.code;
    if (code !== undefined && typeof code !== 'string')
      return fail(HTTP.BAD_REQUEST, 'code must be a string');
    const dropped = dropPairing(root, code);
    await syncPhone();
    return respond(HTTP.OK, {
      dropped,
      lan: phone.lan?.port ?? null,
      setup: phone.setup?.port ?? null,
    });
  };

  /** POST /api/phone/devices/:id/revoke: `tw revoke` from the page; its stream ends at once. */
  const revokeFromPage = async (id: string) => {
    if (!DEVICE_ID.test(id)) return fail(HTTP.BAD_REQUEST, 'bad device id');
    const gone = revokeDevice(root, id);
    if (!gone) return fail(HTTP.NOT_FOUND, `no device ${id}`);
    await syncPhone();
    return respond(HTTP.OK, {
      revoked: gone.id,
      name: gone.name,
      devices: loadDevices(root).length,
    });
  };

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: opts.port,
    // A backstop; `event` answers 413 above MAX_BODY itself.
    maxRequestBodySize: MAX_REQUEST_BYTES,
    fetch: async (req, srv) => {
      try {
        return await localFetch(req, srv);
      } catch (err) {
        return fail(HTTP.INTERNAL_SERVER_ERROR, message(err));
      }
    },
  });
  const port = server.port ?? opts.port;
  const hosts = new Set([`127.0.0.1:${String(port)}`, `localhost:${String(port)}`]);
  const origins = new Set([...hosts].map((h) => `http://${h}`));
  const sub = subCookie(token, port);
  void syncPhone();

  return {
    port,
    url: `http://127.0.0.1:${String(port)}/`,
    phone: async () => {
      await syncPhone();
      return {
        host: phoneHost(),
        lan: phone.lan?.port ?? null,
        setup: phone.setup?.port ?? null,
      };
    },
    stop: () => {
      phone.stopped = true;
      void phone.lan?.stop(true);
      void phone.setup?.stop(true);
      clearInterval(poll);
      clearInterval(requests);
      clearInterval(heartbeat);
      clearTimeout(scanTimer);
      for (const t of timers) clearTimeout(t);
      rootWatcher?.close();
      for (const w of watches.values()) unwatch(w);
      for (const c of clients) {
        try {
          c.close();
        } catch {
          // Closed by the client already.
        }
      }
      void server.stop(true);
    },
  };
}

// ---- up / down ------------------------------------------------------------------------------

interface Health {
  ok: true;
  pid: number;
  /** Its answer to our random number: what only this root's server can make (`isProof`). */
  proof?: string;
  /** Named to anyone by a server from before the page's access, and by no other. */
  root?: string;
}

const HEALTH_SCHEMA = Joi.object<Health>({
  ok: Joi.valid(true).required(),
  pid: Joi.number().required(),
  proof: TEXT,
  root: TEXT,
});

/**
 * What answers on `port`: `ours` (this root's server), `old` (this root's, of a version from before
 * the page's access), `other-root` (another tree-web), `other` (something else) or `down`.
 */
async function health(
  root: string,
  port: number,
): Promise<{ is: 'ours' | 'old' | 'other-root' | 'other' | 'down'; pid?: number }> {
  let res: Response;
  const n = newSecret();
  try {
    res = await fetch(`http://127.0.0.1:${String(port)}/health?n=${n}`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
  } catch {
    return { is: 'down' };
  }
  const h = shaped(await res.json().catch(() => null), HEALTH_SCHEMA);
  if (!h) return { is: 'other' };
  const old = h.root !== undefined && resolve(h.root) === resolve(root);
  return { is: isProof(root, n, h.proof) ? 'ours' : old ? 'old' : 'other-root', pid: h.pid };
}

function portFree(port: number): boolean {
  try {
    Bun.listen({
      hostname: '127.0.0.1',
      port,
      socket: { data: () => undefined },
    }).stop(true);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether something other than a tree-web answers on [::1]:<port>. Chrome tries ::1 first for
 * `localhost`, so the page (on localhost, for passkeys) would reach that instead of the server,
 * which binds 127.0.0.1 only.
 */
async function otherOnIpv6(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://[::1]:${String(port)}/health`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    const body: unknown = await res.json().catch(() => null);
    return !(field(body, 'ok') === true && typeof field(body, 'pid') === 'number');
  } catch {
    return false;
  }
}

/** Who can approve: the local page's passkey and each paired device, for the terminal (`tw up`). */
function approvers(root: string): string[] {
  const day = (iso?: string) => (iso ? ` (${iso.slice(0, ISO_AT.TIME - 1)})` : '');
  const local = loadPasskey(root);
  const devices = loadDevices(root).map(
    (d) => `${d.name} ${d.id}${day(d.created)}${loadPasskey(root, d.id) ? '' : ', no passkey yet'}`,
  );
  return [
    ...(local ? [`Approvals: this computer's passkey${day(local.created)}`] : []),
    ...(devices.length ? [`Paired: ${devices.join('; ')}. Not yours? tw revoke <id>`] : []),
  ];
}

/**
 * Starts the server detached unless it runs; prints a link that lets one browser in (access.ts; on
 * localhost: passkeys need a host name), alone on stdout (scripts read it), and on stderr the
 * profile first and who can approve (`approvers`). In
 * work's own root it starts nothing while the base itself holds sessions of an older version
 * (`oldSessions`): that version moves them into this root, and refuses once a server wrote there.
 */
async function up(root: string, port: number, profile: Profile): Promise<number> {
  if (!port) throw new UsageError('up needs a fixed port (TREE_WEB_PORT is 0)');
  const url = `http://localhost:${String(port)}/`;
  console.error(`tree-web profile ${profile} (root ${root})`);
  const base = rootsBase();
  const old = isProfileRoot(root, PROFILE.WORK) ? oldSessions(base) : [];
  if (old.length) {
    console.error(
      `nothing was started: ${base} holds sessions of an older version of tree-web, from before profiles (${old.join(', ')}): convert them with that version first (its tw migrate), then run tw up again`,
    );
    return 1;
  }
  if (await otherOnIpv6(port)) {
    console.error(
      `something else answers on [::1]:${String(port)}; the browser would reach it for localhost. Set TREE_WEB_PORT`,
    );
    return 1;
  }
  const link = () => {
    for (const line of approvers(root)) console.error(line);
    console.error(
      `This link lets one browser in, once, within ${String(LINK_MINUTES)} minutes: give it to the user as it is, and do not open it yourself. A browser let in before needs only ${url}`,
    );
    console.log(newLink(root, port));
    return 0;
  };
  const { is } = await health(root, port);
  if (is === 'ours') return link();
  if (is === 'old') {
    console.error(
      'the running server is of an older version, which any program on this computer can read: run tw down, then tw up',
    );
    return 1;
  }
  if (is === 'other-root') {
    console.error(`port ${String(port)} runs a tree-web with another root; set TREE_WEB_PORT`);
    return 1;
  }
  if (is === 'other' || !portFree(port)) {
    console.error(`port ${String(port)} is held by something else; set TREE_WEB_PORT`);
    return 1;
  }
  for (const missing of missingTools()) console.error(missing);
  privateRoot(root);
  // The page works without it, and says what is missing.
  if (Bun.which('uv'))
    await installJudge(console.error).catch((err: unknown) => {
      console.error(message(err));
    });
  if (oldAuthority(root)) console.error(OLD_AUTHORITY);
  const logFile = join(root, 'server.log');
  const from = statSync(logFile, { throwIfNoEntry: false })?.size ?? 0; // this start's lines only
  const log = openSync(logFile, 'a');
  const child = Bun.spawn([process.execPath, NO_ENV_FILE, import.meta.path, 'serve'], {
    windowsHide: true,
    // As the launcher `tw` does it.
    cwd: import.meta.dir,
    env: {
      ...process.env,
      TREE_WEB_PROFILE: profile,
      TREE_WEB_ROOT: root,
      TREE_WEB_PORT: String(port),
    },
    stdin: 'ignore',
    stdout: log,
    stderr: log,
    detached: true,
  });
  closeSync(log);
  child.unref();
  writeFileSync(join(root, 'server.pid'), String(child.pid));
  const result = await waitForServer(root, port, child.exited);
  if (result === 'up') return link();
  const said = readFileSync(logFile).subarray(from).toString().trimEnd().split('\n');
  const why =
    result === 'exited'
      ? `the server exited before it answered on ${url}`
      : `no answer on ${url} after ${String(UP_WAIT_MS / MS_PER_SECOND)} s`;
  console.error(`${why}; the end of ${logFile}:\n${said.slice(-UP_LOG_LINES).join('\n')}`);
  return 1;
}

/**
 * Waits for `root`'s server just started: `up` once its /health answers, `exited` as soon as its process
 * ends first (it failed at start), `timeout` after `ms` with neither.
 */
export async function waitForServer(
  root: string,
  port: number,
  exited: Promise<unknown>,
  ms = UP_WAIT_MS,
): Promise<'up' | 'exited' | 'timeout'> {
  let gone = false;
  void exited.then(() => {
    gone = true;
  });
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if ((await health(root, port)).is === 'ours') return 'up';
    if (gone) return 'exited';
    await Bun.sleep(UP_POLL_MS);
  }
  return 'timeout';
}

/**
 * `<root>/server.pid` (`file`), the pid in it (0 without one) and whether `ps` shows that pid is a
 * live `tw.ts serve` (`serving`).
 */
async function serverPid(
  root: string,
  port: number,
): Promise<{ file: string; pid: number; serving: boolean }> {
  const file = join(root, 'server.pid');
  const pid = existsSync(file) ? Number(readFileSync(file, 'utf8').trim()) : 0;
  const command = pid > 0 && alive(pid) ? commandOf(pid) : '';
  // Can't tell: ask the port. A pid that something else reused is never stopped.
  const serving =
    command === null
      ? (await health(root, port)).pid === pid
      : command.trim().endsWith('/tw.ts serve');
  return { file, pid, serving };
}

/** Stops the pid in server.pid, and only when `ps` shows it is a `tw.ts serve`. */
async function down(root: string, port: number): Promise<number> {
  const { file: pidFile, pid, serving } = await serverPid(root, port);
  if (!serving) {
    rmSync(pidFile, { force: true });
    console.log(pid > 0 ? `not running (pid ${String(pid)} is not tw.ts serve)` : 'not running');
    return 0;
  }
  process.kill(pid, 'SIGTERM');
  const until = Date.now() + DOWN_WAIT_MS;
  while (Date.now() < until && alive(pid)) Bun.sleepSync(DOWN_POLL_MS);
  rmSync(pidFile, { force: true });
  console.log(`stopped (pid ${String(pid)})`);
  return 0;
}

// ---- the CLI --------------------------------------------------------------------------------

/** `name=path[@ref]`; the `@` is a ref only when the part before it is a directory. */
function repoSpec(arg: string): RepoSpec {
  const eq = arg.indexOf('=');
  const name = arg.slice(0, eq);
  const rest = arg.slice(eq + 1);
  const at = rest.lastIndexOf('@');
  const split = at > 0 && existsSync(rest.slice(0, at));
  const path = split ? rest.slice(0, at) : rest;
  if (eq <= 0 || !path) throw new UsageError(`--repo ${arg}: expected <name>=<path>[@ref]`);
  return {
    name,
    path: resolve(path),
    ref: (split ? rest.slice(at + 1) : '') || 'HEAD',
  };
}

/** `[repo:]name=cmd`; the repo defaults to the first --repo. */
function stepSpec(arg: string, repos: RepoSpec[]): [string, StepDef] {
  const eq = arg.indexOf('=');
  const left = arg.slice(0, eq);
  const colon = left.indexOf(':');
  const repo = colon >= 0 ? left.slice(0, colon) : (repos[0]?.name ?? '');
  if (eq <= 0) throw new UsageError(`--step ${arg}: expected [repo:]name="cmd"`);
  return [colon >= 0 ? left.slice(colon + 1) : left, { repo, cmd: arg.slice(eq + 1) }];
}

function windowRef(ref: string): { s: string; n: number } {
  const m = WINDOW_REF.exec(ref);
  if (!m?.[1]) throw new UsageError(`${ref}: expected <session>:<window>, e.g. fe-16:1`);
  return { s: m[1], n: Number(m[2]) };
}

/** `tw save`'s and the page's close-and-save's options: git and the snapshot's stand-ins, in tests. */
type SaveOptions = Pick<Parameters<typeof storeSave>[2], 'git' | 'deps' | 'now' | 'host' | 'again'>;

/**
 * `tw save <s>`: store.ts's `storeSave` chain (store, public, pull, the save's own steps,
 * commit, push) as chain `save`, between `begin` and `finish` like `collect`, so its record is
 * `runs/<id>.json` and a card on the page; the save leaves that running record out of itself.
 * Holds the store's lock for the whole run, so a save in the terminal and one from the page take
 * turns. No pane: the save writes none, so no window shows as busy. Needs no summary unless ✗.
 * Its save.json records `profile`, and its brief.md names it as `tw brief` there does.
 */
async function saveSession(
  root: string,
  s: string,
  profile: Profile,
  opts: SaveOptions = {},
): Promise<Run> {
  loadSession(root, s);
  return withStoreLock(root, () => saveLocked(root, s, profile, opts));
}

/** `saveSession` for a caller that holds the store's lock. */
async function saveLocked(root: string, s: string, profile: Profile, opts: SaveOptions) {
  inSession(root, s, () => {
    trustSteps(root, s, loadSession(root, s));
  });
  const id = runId();
  const views = {
    brief: (r: string, x: string) => brief(r, x, profile),
    treeAscii,
  };
  const { input, steps } = storeSave(root, s, {
    views,
    self: id,
    profile,
    ...opts,
  });
  return chained(root, s, CHAIN.SAVE, input, '', steps, { id });
}

/** What `tw forget` reads of a save's output (store.ts `storeSave`'s report). */
const SAVED_SCHEMA = Joi.object<{
  dir: string;
  unchanged: string | null;
  store: { branch: string };
  left_out: { path: string; why: string }[];
}>({
  dir: TEXT.required(),
  unchanged: TEXT.required().allow(null),
  store: Joi.object({ branch: TEXT.required() }).required(),
  left_out: Joi.array()
    .items(Joi.object({ path: TEXT.required(), why: TEXT.required() }))
    .required(),
});

/** `tw forget`'s report: the folder deleted (`freed`), or set aside for its `redacted` files. */
interface Forgotten {
  s: string;
  save: string;
  freed?: number;
  redacted?: string[];
  aside?: string;
  until?: string;
  /** The command that removes the folder set aside now. */
  remove?: string;
  size?: number;
  gone: string[];
  back: string;
}

/** The bytes of every file under `dir`. */
const bytesIn = (dir: string): number =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' }).reduce((n, rel) => {
    const st = statSync(join(dir, rel), { throwIfNoEntry: false });
    return n + (st?.isFile() ? st.size : 0);
  }, 0);

/**
 * `tw forget <s>`: takes a closed session off this machine once the store's remote has all of it,
 * holding the store's lock throughout. It saves the session first (`saveLocked`), then fetches and
 * compares every file here with the save as the remote holds it (`onlyHere`); an "unchanged" save
 * the store has lost files of is saved again, once. Then the save leaves the clone's checkout
 * (`uncheckSession`) and the folder is deleted, in one go with a last look that nothing changed since
 * the comparison: `freed`, its bytes. With `redacted` files it is set aside instead (`setAside`:
 * `aside`, removed after `until`, or now by `remove`). Throws with the folder where it was
 * when: the session is open (closing is the user's, on the page), a run of it is running or an
 * approval waits, the save failed (the failing step's note), a file differs from the remote's or the
 * guard held it (`heldInSave`), one is there only redacted (unless `redacted`: the user confirmed
 * it), or one is no part of a session. `gone` lists what no save holds: raw worker logs, guard
 * records. `tw resume` brings the session back.
 */
export async function forgetSession(
  root: string,
  s: string,
  profile: Profile,
  { redacted = false, ...opts }: Omit<SaveOptions, 'again'> & { redacted?: boolean } = {},
): Promise<Forgotten> {
  const stays = (why: string) => new Error(`${s} stays on this machine: ${why}`);
  const mayGo = () => {
    if (!loadSession(root, s).closed)
      throw stays('it is open, and the user closes it on the page (^B s, then x on its row)');
    const [running] = runningRuns(root, s);
    if (running) throw stays(`run ${running.id} (${stepName(running)}) is still running`);
    const [asked] = openAsks(root, s);
    if (asked) throw stays(`approval ${asked.id} still waits (tw ask --cancel ${s} ${asked.id})`);
  };
  const io = {
    git: opts.git ?? runGit,
    deps: { ...defaultDeps(root), ...opts.deps?.guard },
  };
  /** The session saved, and what of it the remote's copy lacks. */
  const saveAndLook = async (again: boolean) => {
    const run = await saveLocked(root, s, profile, { ...opts, again });
    const saved = shaped(run.output, SAVED_SCHEMA);
    if (!run.ok || !saved) {
      const failed = run.steps.find((x) => !x.ok);
      throw stays(`its save failed at ${failed?.name ?? 'start'}: ${failed?.note ?? 'no reason'}`);
    }
    const held = heldInSave(root, s, saved.dir);
    if (held.length)
      throw stays(
        `the guard held ${held.join(', ')} in its save, so only this machine has it whole`,
      );
    await fetchStore(root, io.git);
    const at = { branch: saved.store.branch, stamp: basename(saved.dir) };
    return { saved, only: await onlyHere(root, s, at, io) };
  };
  mayGo();
  const forgotten = async (): Promise<Forgotten> => {
    let { saved, only } = await saveAndLook(false);
    if (only.missing.length && saved.unchanged !== null)
      ({ saved, only } = await saveAndLook(true));
    mayGo();
    if (only.strays.length)
      throw stays(`no save holds ${only.strays.join(', ')}: move what you need first`);
    if (only.missing.length)
      throw stays(`the store does not have ${only.missing.join(', ')} as it is here: run it again`);
    if (only.redacted.length && !redacted)
      throw stays(
        `the store has only a redacted copy of ${only.redacted.join(', ')}, and tw resume brings that one back: when the user says that is fine, tw forget ${s} --redacted`,
      );
    await uncheckSession(root, s, opts.git);
    const dir = join(root, s);
    // The last look and the rename under the session's lock: no other tw writes in between. What a
    // running step or a chat line, which take no lock, still writes is in the folder set aside.
    const { size, aside } = inSession(root, s, () => {
      mayGo();
      if (printHere(root, s) !== only.print)
        throw stays('it changed while it was being saved: run it again');
      return { size: bytesIn(dir), aside: setAside(root, dir) };
    });
    const report = {
      s,
      save: basename(saved.dir),
      gone: saved.left_out.filter((x) => x.why !== WHY.SELF).map((x) => x.path),
      back: `tw resume ${s}`,
    };
    if (only.redacted.length)
      return {
        ...report,
        redacted: only.redacted,
        size,
        aside: aside.dir,
        until: aside.until,
        remove: `rm -rf ${shellWord(dirname(aside.dir))}`,
      };
    // One more look before it is deleted, for what was written without the lock until the rename.
    if (printHere(dirname(aside.dir), s) !== only.print) {
      inSession(root, s, () => {
        renameSync(aside.dir, dir);
      });
      throw stays('it changed while it was being saved: run it again');
    }
    rmSync(dirname(aside.dir), { recursive: true, force: true });
    return { ...report, freed: size };
  };
  return withFolderLock(root, s, () => withStoreLock(root, forgotten));
}

/** `tw resume <s>`'s save and checkouts, and the guard's stand-ins in tests. */
type ResumeOptions = Omit<StoreResumeOptions, 'progress' | 'profile'> & {
  progress?: (line: string) => void;
};

/**
 * `tw resume <s>`: store.ts's `storeResume` chain (store, pull, pick, guard, repos,
 * worktrees, then the restore's own steps) as chain `resume`, in `profile`: pick refuses a save of
 * the other profile. Its record is saved only once the session is in place, in the restored
 * session (`finish`: runs/<id>.json and its chat line, so it is a card on the page): never into a
 * local session it did not replace, whose newest file a retry compares with the save, nor as a
 * folder with no session in it. How far the guard's in-check is goes to stderr. The server sees the
 * new session.json, so the session shows on the page, open. Needs no summary unless ✗.
 */
export async function resumeSession(
  root: string,
  s: string,
  profile: Profile,
  opts: ResumeOptions = {},
): Promise<Run> {
  checkId(s);
  const started = new Date();
  const progress = opts.progress ?? ((line: string) => console.error(`resume ${s}: ${line}`));
  const { input, steps, tmp } = storeResume(root, s, {
    ...opts,
    profile,
    progress,
  });
  const resumed = async () => {
    const record = await runChain(CHAIN.RESUME, input, steps, {
      id: runId(started),
    });
    const run: Run = {
      ...record,
      state: RUN_STATE.RUNNING,
      started: started.toISOString(),
      pid: process.pid,
      pane: '',
    };
    if (!record.ok) return { ...run, state: RUN_STATE.DONE, ended: new Date().toISOString() };
    return finish(root, s, run);
  };
  return withFolderLock(root, s, () =>
    resumed().finally(() => {
      rmSync(tmp, { recursive: true, force: true });
    }),
  );
}

/** `--repo <name>=<path>` of `tw resume`: a checkout here, which must be there. */
function resumeRepo(arg: string): [string, string] {
  const eq = arg.indexOf('=');
  const path = resolve(arg.slice(eq + 1));
  if (eq <= 0 || !existsSync(path))
    throw new UsageError(`--repo ${arg}: expected <name>=<path> of a folder on this machine`);
  return [arg.slice(0, eq), path];
}

const RESUME_USAGE =
  'resume | resume <s>|<query> [--at <yyyymmdd-hhmmss>] [--repo <name>=<path>]... [--force]';

/**
 * `tw resume <query>`: the session picked in code (store.ts `findSession`: an id
 * the store holds, else the one match clear of the rest), then resumed as `tw resume <s>`, the pick
 * and the clone's notes on stderr; the CLI's exit code. A query that picks none prints the ranked
 * candidates and exits 1, resuming nothing. The pick is any profile's session: the resume, in
 * `profile`, refuses a save of the other one at its pick step (`resumeSession`), and the brief
 * after it names `profile`.
 */
export async function resumeQuery(
  root: string,
  query: string,
  opts: ResumeOptions & { port: number; profile: Profile },
): Promise<number> {
  const { port, profile, ...resume } = opts;
  const { git, guard: deps } = resume;
  const found = await findSession(root, query, {
    ...(git ? { git } : {}),
    ...(deps ? { guard: deps } : {}),
  });
  for (const note of found.notes) console.error(`resume: ${note}`);
  if (found.s === null) {
    const { notes: _notes, ...out } = found;
    console.log(JSON.stringify(out, null, 2));
    return EXIT.FAILED;
  }
  // These act on one save of one session, or replace what is here: never on a guess.
  if (
    found.by === PICKED_BY.MATCH &&
    (resume.force || resume.at !== undefined || Object.keys(resume.repos ?? {}).length)
  )
    throw new UsageError(
      `${JSON.stringify(query)} is not the id of a session (the closest is ${found.s}): --force, --at and --repo need the exact id`,
    );
  if (found.by === PICKED_BY.MATCH)
    console.error(
      `resume: ${JSON.stringify(query)} picks ${found.s} (${String(found.score)} of 100, the next ${String(found.next)})`,
    );
  const run = await resumeSession(root, found.s, profile, resume);
  const code = printRun(run);
  if (run.ok) {
    console.error(`http://localhost:${String(port)}/?s=${found.s}`);
    process.stderr.write(briefText(root, found.s, profile));
    for (const line of resumeSays(run.output)) console.error(line);
    const { steps } = toConfirm(root, found.s, loadSession(root, found.s));
    if (steps.length)
      console.error(
        `${String(steps.length)} step(s) from the store run only once the user confirmed them: ${askFirst(found.s)}`,
      );
  }
  return code;
}

/**
 * The record without `input` (the agent supplied it, and the file under runs/ keeps it), with
 * `needs_summary` (see `needsSummary`). A run chain's record that needs no summary prints without
 * its log's `tail` too: nothing reads those lines then, and every later step of the agent would
 * read them again. The record on disk and the server's copy keep it.
 */
function printRun(run: Run): number {
  const { input: _input, ...shown } = run;
  const needs = needsSummary(run);
  let { output } = run;
  if (!needs && run.chain === CHAIN.RUN && isObject(output)) {
    const { tail: _tail, ...quiet } = output;
    output = quiet;
  }
  const printed = { ...shown, output, needs_summary: needs };
  // A step's note may name the next command.
  const asCommand = (key: string, value: unknown) =>
    key === 'note' && typeof value === 'string' ? runnable(value) : value;
  console.log(JSON.stringify(printed, asCommand, 2));
  return run.ok ? 0 : 1;
}

/**
 * `tw config [set <key> <value> | unset <key>]`: the profile's settings (config.ts), changed first
 * when asked, as `{profile, file, config}` on stdout. It never asks anything. Half of the Jira
 * setting has no effect: stderr says which half is missing.
 */
function configVerb(root: string, profile: Profile, args: string[]): number {
  const [act, key, value, ...more] = args;
  const setting = act === 'set' && key !== undefined && value !== undefined && !more.length;
  const unsetting = act === 'unset' && key !== undefined && value === undefined;
  const config =
    act === undefined
      ? readConfig(root)
      : setting || unsetting
        ? setConfig(root, key, value ?? null)
        : undefined;
  if (config === undefined)
    throw new UsageError(
      `config | config set <key> <value> | config unset <key>, with ${CONFIG_KEYS} (unset also takes deploy or jira, whole)`,
    );
  console.log(JSON.stringify({ profile, file: configFile(root), config }, null, 2));
  if (config.jira && !jiraOf(config))
    console.error(
      `Jira links are off until jira.${config.jira.base === undefined ? 'base' : 'keys'} is set too`,
    );
  return EXIT.OK;
}

/** `--re <msg>` again, for a detached run's worker, which checks and acks it itself. */
const reArgs = (re: string | undefined) => (re === undefined ? [] : ['--re', re]);

/** Throws when `text` may not become public (lessons.ts `whyPrivate`); how many words were checked. */
function publicOnly(root: string, text: string): number {
  const { problems, words } = whyPrivate(root, text);
  if (problems.length)
    throw new Error(
      `this text could become public, and ${problems.join('; ')}. Nothing was written: say it in general words`,
    );
  return words;
}

/**
 * `tw lessons propose`: the text a lesson would be filed with, as pane `<id>` of window `lessons`,
 * and the question whether to file it, in the bell. Private words and quotes stop it before anything
 * is written, and so does the guard.
 */
async function proposeLesson(
  root: string,
  s: string,
  id: string,
  o: { title: string; text: string; up: () => Promise<boolean> },
): Promise<number> {
  if (!/^[^\n\r]{1,100}$/.test(o.title))
    throw new UsageError('--title: one line, at most 100 characters');
  const { count, sessions } = mayPropose(root, id);
  const text = `# ${o.title}\n\n${o.text}`;
  const words = publicOnly(root, text);
  if (isClosed(root, s)) throw new BusyError(`session ${s} is closed: name an open one`);
  if (!(await o.up())) throw new BusyError('the page does not answer: tw up starts it');
  const clean = passedOut(await guard(root, s, 'out', 'lessons', [text]));
  const w = newWindow(root, s, 'lessons');
  const pane = inSession(root, s, () => {
    const slot = paneSlot(root, s, w.id, id, PANE_KIND.MD);
    putPane(root, s, slot, clean);
    return slot.path;
  });
  const asked: Asked = {
    text: `File this lesson as an issue: ${o.title}?`,
    options: [
      { id: ANSWERS.FILE, label: 'File it' },
      { id: ANSWERS.LATER, label: 'Not now' },
      { id: ANSWERS.NEVER, label: 'Never' },
    ],
    context: `Seen ${String(count)} times in ${String(sessions)} sessions. The whole text is in window ${w.id}. Filing it still asks for your approval; Never keeps it quiet for good.`,
  };
  const run = await question(root, s, asked, { up: o.up });
  if (!run.ok) return printRun(run);
  const listed = field(run.output, 'questions');
  const q = String(field(Array.isArray(listed) ? listed.at(-1) : undefined, 'id'));
  proposed(root, id, { s, q, pane, text: readFileSync(join(root, s, pane), 'utf8') });
  console.log(JSON.stringify({ id, pane, q, private_words: words }));
  console.error(`next: the answer comes through tw watch ${s}`);
  return EXIT.OK;
}

/** `tw lessons` and its verbs (lessons.ts). None files an issue or changes a skill. */
export async function lessonsVerb(
  root: string,
  port: number,
  pos: string[],
  values: Map<string, string[]>,
  textOf: () => Promise<string>,
): Promise<number> {
  const [act, a = '', b = ''] = pos;
  const one = (name: string) => values.get(name)?.[0];
  const from = one('from');
  if (act === undefined) {
    const found = runLessons(root);
    console.log(JSON.stringify(found, null, 2));
    if (found.propose.length)
      console.error(
        'next: judge each of `propose` (one cause? tw, the skill or one slip?), then tw lessons propose <s> <id> --title "<one line>" --file <text.md>',
      );
    return EXIT.OK;
  }
  if (act === 'add' && a && !b && from !== undefined) {
    const { lesson, added } = addFeedback(
      root,
      a,
      ackTarget(root, a, from, ACK.WORKING),
      one('as'),
    );
    if (added) await ack(root, a, from, ACK.DONE);
    console.log(JSON.stringify(lesson));
    return EXIT.OK;
  }
  if (act === 'propose' && a && b && one('title') !== undefined) {
    const up = async () => (await health(root, port)).is === 'ours';
    return proposeLesson(root, a, b, { title: one('title') ?? '', text: await textOf(), up });
  }
  if (act === 'file' && a && !b) {
    const { s, pane, text } = toFile(root, a);
    publicOnly(root, text); // the list may have grown since
    const page = `http://localhost:${String(port)}`;
    const result = await ask(
      root,
      s,
      {
        action: ASK_ACTION.OTHER,
        title: 'File a lesson as an issue',
        detail: 'Opens one issue on the tree-web project with exactly the pinned text.',
        minutes: minutesFlag(values) ?? ASK_MINUTES,
        origin: page,
        pins: [paneRef(pane)],
      },
      (id) => {
        console.error(`asked on the page: ${page}/?s=${s} (ask ${id}); waiting for the answer`);
      },
    );
    const same = result.pins?.every((p) => p.sha256 === sha256(text)) ?? true;
    if (!same) throw new Error('the pinned text is not the one the user read: post nothing');
    console.log(JSON.stringify(result));
    if (result.answer !== 'approve') return EXIT.FAILED;
    console.error(`next: post the pinned file as it is, then tw lessons set ${a} filed`);
    return EXIT.OK;
  }
  if (act === 'set' && a && isSetState(b)) {
    console.log(JSON.stringify(setLesson(root, a, b)));
    return EXIT.OK;
  }
  throw new UsageError(helpText('lessons'));
}

type Env = Record<string, string | undefined>;

/** A port from the environment (0: any free, for tests), or `fallback` when unset. */
function portEnv(env: Env, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > MAX_PORT) throw new UsageError(`${name} is a port`);
  return n;
}

/**
 * What a command runs as. The profile is TREE_WEB_PROFILE (work or personal; anything else is
 * a UsageError), else the one CLAUDE_CONFIG_DIR's folder name picks (`CONFIG_DIR_PROFILE`), else
 * work. The root is TREE_WEB_ROOT, which replaces `<base>/<profile>` whole (tests set it), and the
 * page's port TREE_WEB_PORT, else the profile's (`PROFILE_PORTS`). Phone mode's ports are read
 * only by the verbs that use them (`phonePorts`), with the same fallback.
 */
export function profileOf(env: Env = process.env) {
  const named = env.TREE_WEB_PROFILE;
  if (named !== undefined && !isOneOf(PROFILES, named)) {
    throw new UsageError(
      `TREE_WEB_PROFILE is ${PROFILES.join(' or ')}, not ${JSON.stringify(named)}`,
    );
  }
  const profile =
    named ?? CONFIG_DIR_PROFILE.get(basename(env.CLAUDE_CONFIG_DIR ?? '')) ?? PROFILE.WORK;
  const ports = PROFILE_PORTS[profile];
  return {
    profile,
    root: resolve(env.TREE_WEB_ROOT ?? join(rootsBase(), profile)),
    port: Number(env.TREE_WEB_PORT ?? ports.page),
    phonePorts: () => ({
      lanPort: portEnv(env, 'TREE_WEB_LAN_PORT', ports.lan),
      setupPort: portEnv(env, 'TREE_WEB_SETUP_PORT', ports.setup),
    }),
  };
}

/** `--minutes n` as a number, undefined when not given. */
function minutesFlag(values: Map<string, string[]>): number | undefined {
  const raw = values.get('minutes')?.[0];
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new UsageError(MINUTES_USAGE);
  return n;
}

/**
 * `tw step confirm <s>`: the steps a resume brought that nobody confirmed on this machine, each with
 * its command, and the `code` for exactly these; with that code, they are confirmed. A step changed
 * in between has another code.
 */
export function confirmVerb(root: string, s: string, code?: string): number {
  const session = loadSession(root, s);
  const now = toConfirm(root, s, session);
  if (code === undefined) {
    const next = now.steps.length
      ? {
          next: runnable(`${askFirst(s)}: tw step confirm ${s} ${now.code}`),
        }
      : {};
    console.log(JSON.stringify(now.steps.length ? { ...now, ...next } : { steps: [] }, null, 2));
    return EXIT.OK;
  }
  if (!now.steps.length || code !== now.code)
    throw new UsageError(
      `step confirm ${s} ${code}: not the code of the steps to confirm now: ${askFirst(s)}`,
    );
  const names = now.steps.map((x) => x.step);
  confirmSteps(root, session, names); // the session as read above, whose code the user confirmed
  console.log(JSON.stringify({ confirmed: names }));
  return EXIT.OK;
}

/**
 * `tw step confirm <s> --bell`: asks in the page's bell (`ask`, signed with the passkey over every
 * command as it is), and on the approval confirms exactly the steps it showed. Steps that changed
 * while it waited are not confirmed: this throws. A text that can't be shown as it is (held or
 * changed by the guard, too long, hidden characters) is not asked: the terminal is the other way.
 */
export async function confirmOnPage(
  root: string,
  s: string,
  o: { minutes: number; origin: string },
  onAsked?: (id: string) => void,
): Promise<{ confirmed: string[]; answer?: AskResult['answer']; ask?: string; reason?: string }> {
  const session = loadSession(root, s);
  const { steps, code } = toConfirm(root, s, session);
  if (!steps.length) return { confirmed: [] };
  const many = steps.length === 1 ? '1 command' : `${String(steps.length)} commands`;
  let result: AskResult;
  try {
    const detail = confirmText(session, steps);
    const title = `Let ${many} from the store run here (session ${s})`;
    result = await ask(
      root,
      s,
      { action: ASK_ACTION.STEPS, title, detail, exact: true, ...o },
      onAsked,
    );
  } catch (err) {
    throw new Error(
      `not asked in the bell: ${message(err)}\nthe other way: show the user every command, and on their yes in the terminal run tw step confirm ${s} ${code}`,
      { cause: err },
    );
  }
  const { answer, ask: id, reason } = result;
  if (answer !== 'approve')
    return { confirmed: [], answer, ask: id, ...(reason === undefined ? {} : { reason }) };
  const names = steps.map((x) => x.step);
  inSession(root, s, () => {
    const now = loadSession(root, s);
    const same = toConfirm(root, s, now);
    if (same.code !== code || JSON.stringify(same.steps) !== JSON.stringify(steps))
      throw new Error(`the steps of ${s} changed while the bell asked: ask again`);
    confirmSteps(root, now, names);
  });
  return { confirmed: names, answer, ask: id };
}

/** `{not_linked}`: the bare refs of `text` that no one repo of the session has (links.ts); else {}. */
export function notLinked(root: string, s: string, text: string): { not_linked?: string[] } {
  if (!existsSync(sessionFile(root, s))) return {};
  const refs = ambiguousRefs(loadSession(root, s), text);
  return refs.length ? { not_linked: refs } : {};
}

/** `--worker <run id>` (the run id `--detach` gives its worker), undefined when not given. */
function workerFlag(values: Map<string, string[]>): string | undefined {
  const worker = values.get('worker')?.[0];
  if (worker !== undefined && !RUN_ID.test(worker)) throw new UsageError('--worker is a run id');
  return worker;
}

/** Adds or replaces step `name` in session.json, without collecting the issue again. */
function addStep(root: string, s: string, arg: string): string[] {
  return inSession(root, s, () => {
    const session = loadSession(root, s);
    const [name, def] = stepSpec(
      arg,
      session.repos.map((r) => ({ name: r.name, path: r.path, ref: r.ref })),
    );
    if (!NAME.test(name) || !session.repos.some((r) => r.name === def.repo) || !def.cmd.trim())
      throw new UsageError(`step add ${arg}: expected [repo:]name="cmd" with a session repo`);
    if (waitsForUser(root, s, session, def.cmd))
      throw new UsageError(
        `step add ${arg}: a step from the store has this command: ${askFirst(s)}`,
      );
    session.steps[name] = def;
    confirmSteps(root, session, [name]);
    writeAtomic(sessionFile(root, s), json(session));
    return Object.keys(session.steps);
  });
}

/** `brief` as printed: its `next:` runs as it is. The rest quotes the user, and a save keeps it. */
const briefText = (...at: Parameters<typeof brief>) =>
  brief(...at).replace(/^next: .*/m, (line) => runnable(line));

/** What the window at hand and the next one need, on stderr. */
const sayRoute = (root: string, s: string) => {
  for (const line of routeOf(root, s)?.lines ?? []) console.error(line);
};

/** The verbs that write into a root that isn't there yet, with `config set` and `store set`. */
const MAKES_ROOT = new Set(['new-session', 'resume', 'pair', 'lessons']);

async function main(argv: string[]): Promise<number> {
  const { pos, values, flags, help } = parseArgs(argv);
  if (help) {
    console.log(`${helpText(argv[0] ?? '')}\n\ntw is ${shellWord(LAUNCHER)}`);
    return EXIT.OK;
  }
  const { profile, root, port, phonePorts } = profileOf();
  const [verb = '', a = '', b = '', c] = pos;
  // `up` looks for sessions of an older version before it makes a root (`oldSessions`).
  if (existsSync(root) || MAKES_ROOT.has(verb) || a === 'set') privateRoot(root);
  /** The page message a chain works on: run, ladder, deploy and decide ack it (see `begin`). */
  const re = values.get('re')?.[0];
  // `--file` first: heredocs are refused in some worktrees, so a text can come from a file.
  const textArg = async (arg: string | undefined) => {
    const file = values.get('file')?.[0];
    if (file !== undefined) return readFileSync(file, 'utf8');
    return arg === undefined || arg === '-' ? Bun.stdin.text() : arg;
  };
  switch (verb) {
    case 'up':
      return up(root, port, profile);
    case 'down':
      return down(root, port);
    case 'serve': {
      try {
        const srv = startServer({ root, port, profile, ...phonePorts() });
        console.log(
          `tree-web on ${srv.url} (profile ${profile}, root ${root}, pid ${String(process.pid)})`,
        );
      } catch (err) {
        // A start that fails ends the process: the watches made before it would keep the process
        // alive, listening on nothing, and `tw up` would wait for it to its limit.
        console.error(message(err));
        process.exit(EXIT.FAILED);
      }
      return 0; // the server keeps the process alive
    }
    case 'template': {
      console.log(a ? templateText(templateNamed(root, a)) : templateList(allTemplates(root)));
      return EXIT.OK;
    }
    case 'new-session': {
      const template = values.get('template')?.[0];
      const repos = (values.get('repo') ?? []).map(repoSpec);
      const steps = Object.fromEntries(
        (values.get('step') ?? []).map((arg) => stepSpec(arg, repos)),
      );
      const run = await newSession(root, a, {
        issue: values.get('issue') ?? [],
        repos,
        steps,
        ...(template === undefined ? {} : { template }),
      });
      if (run.ok && template !== undefined) sayRoute(root, a);
      console.error(`http://localhost:${String(port)}/?s=${a}`);
      return printRun(run);
    }
    case 'new-window': {
      const w = newWindow(root, a, b);
      console.log(`${a}:${String(w.n)}`);
      return 0;
    }
    case 'split-window': {
      const { s, n } = windowRef(a);
      const m = /^([\w-]+?)(?:\.(tree\.json|md|log))?$/.exec(b);
      const stdin = c === undefined || c === '-';
      // The kind comes from the file's extension, or from the pane name's when reading stdin.
      const kind = stdin ? kindOf(b) : kindOf(c);
      if (!m?.[1] || !kind) {
        throw new UsageError(
          'split-window <s>:<n> <pane> [file|-]: the file must end in .tree.json, .md or .log, or with stdin the pane name must (notes.md)',
        );
      }
      const text = stdin ? await Bun.stdin.text() : readFileSync(c, 'utf8');
      const res = await splitWindow(root, s, n, m[1], kind, text);
      if (res.run) return printRun(res.run);
      const own = kind === PANE_KIND.MD ? notLinked(root, s, text) : {};
      console.log(JSON.stringify({ pane: res.pane, guard: res.guard, ...own }));
      return 0;
    }
    case 'run': {
      if (!process.execArgv.includes(NO_ENV_FILE)) {
        throw new UsageError(
          'run it as `tw run …`: plain bun loads the .env of the current directory and the step would inherit it',
        );
      }
      const worker = workerFlag(values);
      if (flags.has('detach')) {
        // A bad step or --re, or a folder that is gone, fails here, not in the background; the worker checks --re again.
        stepOf(root, a, loadSession(root, a), b);
        if (re !== undefined) ackTarget(root, a, re, ACK.WORKING);
        return detach(root, a, ['run', a, b, ...reArgs(re)]);
      }
      return printRun(await runStep(root, a, b, { id: worker, re }));
    }
    case 'ladder': {
      if (!process.execArgv.includes(NO_ENV_FILE))
        throw new UsageError('run it as `tw ladder …`, not with plain bun (see run)');
      const worker = workerFlag(values);
      const specs = pos.slice(2);
      const keepGoing = flags.has('keep-going');
      if (flags.has('detach')) {
        const session = loadSession(root, a);
        for (const x of specs) stepOf(root, a, session, x.replace(/!$/, ''));
        if (re !== undefined) ackTarget(root, a, re, ACK.WORKING);
        return detach(root, a, [
          'ladder',
          a,
          ...specs,
          ...(keepGoing ? ['--keep-going'] : []),
          ...reArgs(re),
        ]);
      }
      return printRun(await ladder(root, a, specs, { keepGoing, id: worker, re }));
    }
    case 'wait': {
      const run = await waitRun(root, a, b, minutesFlag(values));
      if (run.state === RUN_STATE.RUNNING) {
        console.log(
          JSON.stringify({
            id: run.id,
            chain: run.chain,
            state: run.state,
            pane: run.pane,
          }),
        );
        return EXIT.NOT_NOW;
      }
      return printRun(run.state === RUN_STATE.LOST ? { ...run, ok: false } : run);
    }
    case 'repoint': {
      const pairs = pos.slice(2);
      if (!pairs.length || pairs.length % 2) throw new UsageError(helpText('repoint'));
      const moves = new Map(
        pairs.flatMap((name, i): [string, string][] =>
          i % 2 ? [] : [[name, resolve(pairs[i + 1] ?? '')]],
        ),
      );
      for (const r of repoint(root, a, moves))
        console.log(`${r.name}: ${r.path} (branch ${branchAt(r.path)})`);
      return EXIT.OK;
    }
    case 'step': {
      if (a === 'confirm') {
        if (re !== undefined) throw new UsageError(`step confirm takes no --re: ${askFirst(b)}`);
        if (!flags.has('bell')) return confirmVerb(root, b, c);
        if (c !== undefined) throw new UsageError('step confirm <s> --bell takes no code');
        const page = `http://localhost:${String(port)}`;
        const minutes = minutesFlag(values) ?? ASK_MINUTES;
        const res = await confirmOnPage(root, b, { minutes, origin: page }, (id) => {
          console.error(`asked on the page: ${page}/?s=${b} (ask ${id}); waiting for the answer`);
        });
        console.log(JSON.stringify(res));
        return res.answer === undefined || res.answer === 'approve' ? EXIT.OK : EXIT.FAILED;
      }
      if (a !== 'add')
        throw new UsageError('step add <s> [repo:]name="cmd" | step confirm <s> [<code> | --bell]');
      console.log(JSON.stringify({ steps: addStep(root, b, c ?? '') }));
      return 0;
    }
    case 'deploy': {
      if (!process.execArgv.includes(NO_ENV_FILE))
        throw new UsageError('run it as `tw deploy …`, not with plain bun (see run)');
      const worker = workerFlag(values);
      const apps = (values.get('app') ?? []).map((x) => {
        const [repo = '', target = ''] = x.split('=');
        return { repo, target };
      });
      const minutes = minutesFlag(values) ?? DEPLOY_MINUTES;
      if (flags.has('detach')) {
        checkDeploy(root, a, apps, minutes); // bad arguments fail here, not in the background
        if (re !== undefined) ackTarget(root, a, re, ACK.WORKING);
        return detach(root, a, [
          'deploy',
          a,
          ...apps.flatMap((x) => ['--app', `${x.repo}=${x.target}`]),
          '--minutes',
          String(minutes),
          ...reArgs(re),
        ]);
      }
      return printRun(await deploy(root, a, apps, { minutes, id: worker, re }));
    }
    case 'mr': {
      const read = (name: string) => {
        const f = values.get(name)?.[0];
        return f === undefined ? undefined : readFileSync(f, 'utf8');
      };
      const opened = values.get('opened')?.[0];
      if (opened !== undefined) {
        console.log(JSON.stringify(await openedRequest(root, a, b, opened)));
        return EXIT.OK;
      }
      if (flags.has('draft') === flags.has('final'))
        throw new UsageError(
          'mr <s> <repo> --draft [--tree <n>.<pane>]... [--screen S]... | --final --uploads <json> [--ask <id>] | --opened <url>',
        );
      const uploads = read('uploads');
      if (flags.has('final') && uploads === undefined)
        throw new UsageError('--final needs --uploads <json>');
      const askId = values.get('ask')?.[0];
      if (askId !== undefined && !flags.has('final'))
        throw new UsageError('--ask <id> goes with --final');
      const fixed = ['tree', 'screen', 'what', 'words', 'captures', 'followup'].filter((f) =>
        values.has(f),
      );
      if (askId !== undefined && fixed.length)
        throw new UsageError(
          `--ask builds the final from the pinned draft, which --${fixed.join(', --')} can't change`,
        );
      const out = await mrDraft(root, a, b, {
        what: read('what'),
        words: read('words'),
        captures: read('captures'),
        followup: read('followup'),
        uploads:
          uploads === undefined
            ? undefined
            : mustShape('--uploads', JSON.parse(uploads), STRING_MAP_SCHEMA),
        trees: values.get('tree'),
        screens: values.get('screen'),
        ask: askId,
        origin: `http://localhost:${String(port)}`,
      });
      const then = out.next === undefined ? {} : { next: runnable(out.next) };
      console.log(JSON.stringify({ ...out, ...then }));
      return 0;
    }
    case 'ask': {
      if (flags.has('cancel')) {
        console.log(JSON.stringify(cancelAsk(root, a, b)));
        return 0;
      }
      const one = (name: string) => values.get(name)?.[0];
      const old = flags.has('again') ? askOf(root, a, b) : undefined;
      if ((old?.action ?? one('action')) === ASK_ACTION.STEPS)
        throw new UsageError('steps from the store are asked with tw step confirm <s> --bell');
      if (re !== undefined) ackTarget(root, a, re, ACK.WORKING);
      const why = old ? (whyNotAgain(root, a, old) ?? (await whyNotDo(root, a, old))) : null;
      if (why !== null)
        throw new Error(
          `not asked again: ${why}. When it is still needed, ask anew: tw ask ${a} --action ${old?.action ?? ''} …${re === undefined ? '' : `. Say so: tw send ${a} "<why>" --re ${re}`}`,
        );
      const page = `http://localhost:${String(port)}`;
      const file = one('do');
      const given = values.has('file') || b === '-' ? await textArg(b) : '';
      const typed =
        file === undefined || old
          ? undefined
          : await askDo(root, a, file, given, values.get('pin') ?? []);
      const actions = old?.do ?? typed?.actions;
      const result = await ask(
        root,
        a,
        {
          action: one('action') ?? typed?.action ?? '',
          title: one('title') ?? '',
          detail: typed?.detail ?? given,
          pins: typed?.pins ?? values.get('pin'),
          exact: typed !== undefined,
          ...(old
            ? {
                action: old.action,
                title: old.title,
                detail: old.detail,
                pins: old.pins?.map((p) => p.pane),
                same: old.pins,
                exact: true,
              }
            : {}),
          actions,
          minutes: minutesFlag(values) ?? ASK_MINUTES,
          origin: page,
        },
        (id) => {
          if (re !== undefined)
            chat(root, a, { from: FROM.CLAUDE, kind: CHAT_KIND.ACK, re, state: ACK.DONE });
          console.error(`asked on the page: ${page}/?s=${a} (ask ${id}); waiting for the answer`);
        },
      );
      const next =
        actions && result.answer === 'approve'
          ? { next: runnable(doCommand(a, result.ask, actions)) }
          : {};
      console.log(JSON.stringify({ ...result, ...next }));
      return result.answer === 'approve' ? 0 : 1;
    }
    case 'do': {
      const [, , , ...said] = pos;
      const uploads = values.get('uploads')?.[0];
      const out = await doApproved(root, a, b, {
        origin: `http://localhost:${String(port)}`,
        said,
        uploads:
          uploads === undefined
            ? {}
            : mustShape('--uploads', JSON.parse(readFileSync(uploads, 'utf8')), STRING_MAP_SCHEMA),
      });
      const again = out.failed && uploads !== undefined ? ` --uploads ${shellWord(uploads)}` : '';
      console.log(JSON.stringify({ ...out, next: runnable(out.next + again) }, null, 2));
      return out.failed ? EXIT.FAILED : EXIT.OK;
    }
    case 'pair': {
      if (loadPasskey(root))
        throw new Error(
          "this computer's passkey has to agree to a new phone: open the page (tw up prints a link), ^B ?, Pair a phone",
        );
      const res = await pair(root, { host: lanHost(), profile, ...phonePorts() });
      const { is } = port > 0 ? await health(root, port) : { is: 'down' as const };
      const server: PairServer = is === 'ours' ? 'up' : is === 'other' ? 'down' : is;
      // The code only on stderr, for the person with the phone; stdout is what the agent keeps.
      console.error(pairingText(res, server));
      const { code: _code, pair_url: _url, ...shown } = res;
      console.log(JSON.stringify({ ...shown, server }, null, 2));
      return 0;
    }
    case 'devices':
      console.log(JSON.stringify(listDevices(root), null, 2));
      return 0;
    case 'revoke': {
      if (!DEVICE_ID.test(a)) throw new UsageError('revoke <device-id> (tw devices lists them)');
      const gone = revokeDevice(root, a);
      if (!gone) {
        console.error(`no device ${a} (tw devices lists them)`);
        return 1;
      }
      const left = listDevices(root).length;
      console.log(JSON.stringify({ revoked: gone.id, name: gone.name, devices: left }));
      return 0;
    }
    case 'passkey': {
      if (a !== 'reset') throw new UsageError('passkey reset');
      // The local page's only: a device's passkey goes with the device (`tw revoke`).
      const removed = withPhoneLock(root, () => {
        const keys = loadPasskeys(root);
        const kept = keys.filter((k) => k.device !== undefined);
        writePasskeys(root, kept);
        return kept.length !== keys.length;
      });
      console.log(JSON.stringify({ removed }));
      return 0;
    }
    case 'shot': {
      const one = (name: string) => values.get(name)?.[0];
      const out = await shot(root, a, b, {
        screen: one('screen') ?? '',
        role: one('role') ?? '',
        when: one('when') ?? '',
        note: one('note'),
      });
      console.log(JSON.stringify(out));
      return 0;
    }
    case 'question': {
      const up = async () => (await health(root, port)).is === 'ours';
      const run = await question(root, a, askedOf(b, values), { up, re });
      const code = printRun(run);
      if (run.ok) console.error(`next: the answer comes through tw watch ${a}`);
      return code;
    }
    case 'sessions': {
      const list = await activeSessions(root, port, values.get('cwd')?.[0]);
      if (flags.has('json')) console.log(JSON.stringify(list, null, 2));
      else
        for (const x of list)
          console.log(
            `${x.s} · ${x.title} · page ${x.page} · ${x.url}${x.watch ? ` · no watch: ${x.watch}` : ''}`,
          );
      return EXIT.OK;
    }
    case 'hook': {
      // Whatever goes wrong here, Claude Code goes on as without the plugin.
      try {
        const event: unknown = JSON.parse(await Bun.stdin.text());
        const cwd = field(event, 'cwd');
        if (typeof cwd !== 'string') return EXIT.OK;
        const said = hookOutput(event, await activeSessions(root, port, cwd), twCommand(root));
        if (said) console.log(said);
      } catch {
        // no event, or a root that can't be read
      }
      return EXIT.OK;
    }
    case 'decide': {
      const { s, pane } = resolvePaneRef(root, a);
      const label = values.get('new')?.[0];
      const sets = values.get('set') ?? [];
      if (label === undefined ? sets.length > 0 : c !== undefined)
        throw new UsageError(
          'decide <pane> <q> <option> | --new "<label>" [--set <node>.<field>=…]',
        );
      const add = label === undefined ? undefined : sets.map(patchOf);
      return printRun(await decidePane(root, s, pane.path, b, label ?? c ?? '', { re, add }));
    }
    case 'summarize': {
      const run = await summarize(root, a, b, await textArg(c), re);
      console.log(JSON.stringify({ run: run.id, ts: run.summary?.ts }));
      if (re === undefined) sayOpen(root, a);
      return 0;
    }
    case 'send': {
      const text = await textArg(pos[2]);
      const ts = await send(root, a, text, re);
      console.log(JSON.stringify({ ts, ...notLinked(root, a, text) }));
      if (re === undefined) sayOpen(root, a);
      return 0;
    }
    case 'ack': {
      console.log(
        JSON.stringify({
          ts: await ack(root, a, b, c ?? '', values.get('note')?.[0]),
        }),
      );
      return 0;
    }
    case 'progress': {
      const words = pos.slice(2);
      const state = words.pop();
      const note = values.get('note')?.[0];
      if (state !== undefined) {
        const before = routeOf(root, a)?.lines.join();
        console.log(await setProgress(root, a, words, state, note));
        // A window of the route is behind: what the next one needs.
        const behind = state === PROGRESS.DONE || state === PROGRESS_DROP;
        if (behind && routeOf(root, a)?.lines.join() !== before) sayRoute(root, a);
      } else {
        sessionDir(root, a);
        console.log(progressList(readProgress(root, a)));
      }
      return EXIT.OK;
    }
    case 'watch':
      return watchSessions(root, pos.slice(1));
    case 'brief':
      process.stdout.write(briefText(root, a, profile));
      return 0;
    case 'guard': {
      if (flags.has('selftest')) {
        const r = await guardSelftest(root, console.error);
        console.log(JSON.stringify(r, null, 2));
        return r.ok ? 0 : 1;
      }
      if (flags.has('install')) {
        await installJudge(console.error, { force: true });
        return 0;
      }
      // The agent runs this CLI, so it can't drop its own judge: off is the page's, with the passkey.
      if (flags.has('off'))
        throw new UsageError(
          "the guard's judge turns off only on the page, with the user's passkey; tw guard <s> --on turns it back on",
        );
      if (flags.has('on') || flags.has('status')) {
        if (pos.length > 2 || flags.has('out'))
          throw new UsageError('guard <s> --status | --on: no text and no --out');
        console.log(JSON.stringify(flags.has('on') ? guardOn(root, a) : guardStatus(root, a)));
        return 0;
      }
      sessionDir(root, a);
      const direction = flags.has('out') ? 'out' : 'in';
      const guarded = await guard(root, a, direction, 'cli', [await textArg(b)]);
      return printRun(loadRun(runFile(root, a, guarded.run)));
    }
    case 'lessons':
      return lessonsVerb(root, port, pos.slice(1), values, () => textArg(undefined));
    case 'config':
      return configVerb(root, profile, pos.slice(1));
    case 'store': {
      if (a === 'set' && b && c === undefined) {
        console.log(JSON.stringify(await setStore(root, b, STORE_BY.TERMINAL), null, 2));
        return 0;
      }
      if (a) throw new UsageError('store | store set <url>');
      console.log(JSON.stringify(storeState(root), null, 2));
      return 0;
    }
    case 'save': {
      const run = await saveSession(root, a, profile);
      const code = printRun(run);
      for (const line of saveSays(run.output)) console.error(line);
      return code;
    }
    case 'forget': {
      if (!a || b) throw new UsageError('forget <s>: one session');
      const gone = await forgetSession(root, a, profile, { redacted: flags.has('redacted') });
      console.log(JSON.stringify({ ...gone, back: runnable(gone.back) }, null, 2));
      return EXIT.OK;
    }
    case 'resume': {
      // `tw resume store growth` is one query, as `tw resume "store growth"`.
      const query = pos.slice(1).join(' ').trim();
      if (!query) {
        if (values.size || flags.size) throw new UsageError(RESUME_USAGE);
        console.log(JSON.stringify(await storeSessions(root), null, 2));
        return 0;
      }
      const at = values.get('at')?.[0];
      if (at !== undefined && !/^\d{8}-\d{6}$/.test(at))
        throw new UsageError(`${RESUME_USAGE} (--at: a save's time as tw resume lists it)`);
      const repos = Object.fromEntries((values.get('repo') ?? []).map(resumeRepo));
      const force = flags.has('force');
      return resumeQuery(root, query, {
        repos,
        force,
        port,
        profile,
        ...(at ? { at } : {}),
      });
    }
    case 'tree': {
      const { s, pane } = resolvePaneRef(root, a);
      if (pane.kind !== PANE_KIND.TREE)
        throw new UsageError(`${a} is a ${pane.kind} pane, not a tree`);
      const r = treeAscii(root, s, pane.path);
      for (const line of r.elsewhere) console.error(line);
      if (!r.ok) {
        console.error(r.problems.join('\n'));
        return 1;
      }
      console.log(r.ascii);
      return 0;
    }
    case 'render': {
      const repos = (values.get('repo') ?? []).map(repoSpec);
      const answers = (values.get('answer') ?? []).map((x): [string, string] => {
        const [, q, option] = /^([^=]+)=(.+)$/.exec(x) ?? [];
        if (!q || !option) throw new UsageError(RENDER_USAGE);
        return [q, option];
      });
      if (!a || b || !repos.length) throw new UsageError(RENDER_USAGE);
      const { ascii, at } = renderTree(a, repos, answers);
      for (const line of at) console.error(line);
      console.log(ascii);
      return EXIT.OK;
    }
    case 'changes': {
      const base = values.get('base')?.[0] ?? 'HEAD';
      if (base !== 'HEAD' && base !== 'mr')
        throw new UsageError('--base is mr (or HEAD, the default)');
      const session = loadSession(root, a);
      needFolders(root, a, session);
      const out = changesFromGit(session, base);
      // Into the agent: paths are text too, and a file can be named to carry an instruction.
      const paths = out.files.map((f) => `${f.repo}:${f.path}`).join('\n');
      const guarded = await guard(root, a, 'in', 'changes', [paths]);
      const r = guarded.results[0];
      const held = r?.ok ? [] : [heldLabel(r)];
      // Git's own words stay on the page: they can hold any path.
      const failed = out.failed?.map(({ details: _details, ...x }) => x);
      const shown = { ...out, ...(failed && { failed }), files: r?.ok ? out.files : [] };
      console.log(JSON.stringify({ ...shown, guard: { run: guarded.run, held } }, null, 2));
      return held.length ? 1 : 0;
    }
    default:
      throw new UsageError(helpText(verb));
  }
}

/** Why tw can't run on this system, or null when it can. */
const noSystem = (platform: string) =>
  platform === 'win32'
    ? 'tree-web runs on macOS and Linux. On Windows, run it inside WSL (it needs sh and ps).'
    : null;

/** What to do when the guard could not run in this command: once, however many texts it stopped. */
function sayNext(): void {
  const down = metOutage();
  if (down) console.error(nextStep(profileOf().root, down));
}

if (import.meta.main) {
  // Every message for the terminal: a `tw <verb>` in it runs as it is.
  const { error } = console;
  console.error = (...said: unknown[]) => {
    error(...said.map((x) => (typeof x === 'string' ? runnable(x) : x)));
  };
  try {
    // The launcher starts bun in this folder: back to the user's.
    const from = process.env.TW_FROM;
    delete process.env.TW_FROM;
    if (from) process.chdir(from);
    const why = noSystem(process.platform);
    if (why !== null) throw new Error(why);
    process.exitCode = await main(process.argv.slice(2));
    sayNext();
  } catch (err) {
    console.error(message(err));
    sayNext();
    process.exitCode =
      err instanceof UsageError
        ? EXIT.USAGE
        : err instanceof BusyError
          ? EXIT.NOT_NOW
          : EXIT.FAILED;
  }
  try {
    logCommand(profileOf().root, process.argv[2] ?? '', Number(process.exitCode));
  } catch {
    // no such profile: there is no root to log in
  }
}
