/**
 * The page's script (it was page.html's inline script). tw.ts serves it at /page.js,
 * bundled by Bun on each load, as page.html is read on each load: an edit shows on reload.
 * Browser code only: what it imports is bundled into the page (wire.ts holds constants only,
 * narrow.ts plain checks; client.ts what this page and phone.ts, a paired phone's view, share).
 */
import {
  call,
  createPasskey,
  fill,
  h,
  HttpError,
  isAnswered,
  isAskChallenge,
  isAskView,
  isDeviceRef,
  isPasskeyOptions,
  isPasskeyStatus,
  isPendingList,
  kidsOf,
  newTabLinks,
  ownImagesOnly,
  pad2,
  pinFolds,
  post,
  askSig,
  remaining,
  safeHttp,
  signWithPasskey,
  type AskAnswer,
  type AskChallenge,
  type AskView,
  type Assertion,
  type Attrs,
  type DeviceRef,
  type EventBody,
  type Kid,
  type Kids,
  type PasskeyOptions,
  type PasskeyRegistration,
  type PasskeyStatus,
  type PendingApproval,
  type PendingDecision,
  type PendingItem,
  type PendingList,
} from './client';
import {
  arrayOf,
  both,
  either,
  field,
  isBoolean,
  isKeyOf,
  isLiteral,
  isNumber,
  isObject,
  isPartial,
  isShape,
  isString,
  opt,
  orNull,
  recordOf,
  type Guard,
  type Spec,
} from './narrow';
import {
  ASK_STATE,
  CHAT_FILE,
  FROM,
  GUARD_MODE,
  HTTP,
  MAX_BODY,
  MAX_SHAS,
  MS_PER_MINUTE,
  MS_PER_SECOND,
  MSG_ID,
  MSG_STATE,
  PAGE_META,
  PANE_FILE,
  PROGRESS,
  RUN_ID,
  SECONDS_PER_DAY,
  SECONDS_PER_HOUR,
  SECONDS_PER_MINUTE,
  SHORT_SHA,
  SOURCE,
  WINDOW_DIR,
  isQuestionsPane,
  jiraPattern,
  jiraUrl,
  splitCommand,
  type GuardMode,
  type Jira,
  type MsgState,
  type Blocked,
  type ProgressItem,
} from './wire';
import {
  BARE_REF,
  WORDS,
  kindOf,
  repoOfRef,
  repoUrl,
  whyLoose,
  wordsOf,
  type HostKind,
} from './links';

declare global {
  interface Window {
    openInVsCode: (href: string) => void;
    // The link rule's functions, for evals/page_checks.js (see "open in VS Code").
    vscodeTarget: typeof vscodeTarget;
    checkoutOf: typeof checkoutOf;
    treeLocations: typeof treeLocations;
    relativeTo: typeof relativeTo;
  }
}

// ---- types --------------------------------------------------------------------------------------
// What the server sends (tw.ts `startServer`, its routes listed there), as the page reads it, and
// the page's own records. tw.ts's types can't be imported: it is Bun code, and this is the browser.

/** A run's result level (chain.ts LEVEL), worst last. */
type Level = 'success' | 'warning' | 'error' | 'critical';
type PaneKind = 'tree' | 'md' | 'log';

/** A session repo (session.json `repos`). */
interface Repo {
  name: string;
  /** The checkout's top level. */
  path: string;
  ref: string;
  /** `ref` resolved by the last new-session: code checks and links use it. */
  sha: string;
  /** The project's web URL, and which host it is on. */
  web: string;
  host?: HostKind;
  /** Whether a remote branch contains `sha`; its links 404 when none does. */
  on_remote: boolean;
  /** Its folder is not there any more: nothing of it opens in an editor. */
  gone?: true;
}
interface IssueRef {
  repo: string;
  iid: number;
  url: string;
}
interface StepDef {
  repo: string;
  cmd: string;
}
/** session.json `guard`: the guard's LLM judge, and when and where it was last set. */
interface SessionGuard {
  mode: GuardMode;
  at: string;
  by: 'page' | 'terminal';
  /** Off: the passkey that signed it. */
  credential?: string;
}
/** POST guard: off with the passkey's signature over a guard challenge, on with nothing. */
type GuardBody =
  | { mode: typeof GUARD_MODE.OFF; challenge: string; assertion: Assertion }
  | { mode: typeof GUARD_MODE.ON };
/** GET /api/sessions: one session (session.json, its step commands redacted) with its counts. */
interface SessionInfo {
  id: string;
  title: string;
  /** The (first) issue. */
  issue: IssueRef;
  /** Every issue, when the session has more than one. */
  issues?: (IssueRef & { title: string })[];
  repos: Repo[];
  steps: Record<string, StepDef>;
  requests?: { repo: string; n: number }[];
  closed?: string;
  /** The guard's judge; none: on. */
  guard?: SessionGuard;
  /** Its chat lines. */
  chat: number;
  /** Its chat lines but Claude's acks: what "seen" counts. */
  entries: number;
  /** What waits on the user: the bell's count. */
  pending: number;
  /** ISO: when its chat last changed. */
  last: string;
  /** Nobody watches it: what the page says, and what to paste into Claude Code. */
  unwatched?: { text: string; paste: string };
  /** The guard can't run: what is blocked, until when, and what the user can do (outage.ts). */
  blocked?: Blocked;
}

/** A pane of a window, as GET windows lists it. */
interface PaneInfo {
  /** The file name, e.g. `2-ui-tree.tree.json`. */
  id: string;
  n: number;
  name: string;
  kind: PaneKind;
  /** `<window>/<id>`. */
  path: string;
  mtime: number;
  size: number;
}
/** GET /api/s/:s/windows: a window with its panes. */
interface WindowInfo {
  id: string;
  n: number;
  name: string;
  panes: PaneInfo[];
  /** Made by the server: window 9, progress, and `runs` before the first run. */
  virtual?: boolean;
  /** The progress window's: what the work consists of. */
  items?: ProgressItem[];
}

/** GET /api/s/:s/w/:w/:p: a pane, by its kind. */
interface TreePaneView {
  kind: 'tree';
  path: string;
  mtime: number;
  html: string;
  problems: string[];
}
interface MdPaneView {
  kind: 'md';
  path: string;
  mtime: number;
  html: string;
}
/** A log from byte `from`, whole lines; `next` is the next read's `from`, `gen` names the file. */
interface LogPaneView {
  kind: 'log';
  path: string;
  mtime: number;
  text: string;
  from: number;
  next: number;
  gen: string;
  /** The read started over at 0: the step ran again. */
  reset?: true;
}
type PaneView = TreePaneView | MdPaneView | LogPaneView;

/** A pane's node a line quotes. */
interface Quoted {
  pane: string;
  node: string;
}
/** One line of the chat (GET chat `entries`); Claude's text lines come with `html`. */
interface ChatEntry {
  /** When it was written; `''` on a marker whose line had no valid time. */
  ts: string;
  from: (typeof FROM)[keyof typeof FROM];
  kind: string;
  id?: string;
  /** The `waiting` line this one settles. */
  waited?: string;
  /** `held`: only because the guard could not run. */
  failed?: boolean;
  source?: (typeof SOURCE)[keyof typeof SOURCE];
  text?: string;
  html?: string;
  /** The page message a line answers or acks. */
  re?: string;
  run?: string;
  /** An ack's state. */
  state?: string;
  quote?: Quoted;
  /** A Run request's step (`user:run`). */
  step?: string;
  /** An answered ❓ (`user:decision`): its pane, the ❓, and the option picked or the answer in words. */
  pane?: string;
  q?: string;
  option?: string;
  other?: string;
  /** The paired device that made it (a decision, an approval's answer, a passkey set up). */
  device?: DeviceRef;
  /** What the guard's judge was turned to (`user:guard`, `claude:guard`). */
  mode?: GuardMode;
  /**
   * The line's run, approval or guard record is not on this machine (the server says so), so the
   * page asks for none: in a resumed session, a guard record (a save leaves them out), or a
   * run or an approval the resume held (`resume_held`).
   */
  record?: false;
  resume_held?: true;
  /**
   * The marker of a line a resume held (`guard:held`): who wrote that line, and its place in the
   * output of the guard record `run`. `files`: the marker is of a name instead, and that many files
   * were left out for it.
   */
  was?: Exclude<ChatEntry['from'], 'guard'>;
  n?: number;
  files?: number;
  [field: string]: unknown;
}
/** GET /api/s/:s/chat?from=n. */
interface ChatSlice {
  entries: ChatEntry[];
  /** The `from` of the next read: the chat's line count. */
  next: number;
}

/** A hex string that is a commit of a session repo (GET commits). */
interface ShaHit {
  repo: string;
  sha: string;
}

interface StepRecord {
  name: string;
  ok: boolean;
  ms: number;
  /** The error message of the step that threw. */
  note?: string;
}
interface ResultPart {
  tool: string;
  level: Level;
  text: string;
}
/** A run's result (chain.ts `summarizeLog`): one part per command, the worst level, one line. */
interface RunResult {
  level: Level;
  text: string;
  /** A run's and a deploy's: one per tool. A save's and a resume's have none. */
  parts?: ResultPart[];
}
interface Failure {
  kind: 'test' | 'ts' | 'prettier' | 'eslint';
  file?: string;
  line?: number;
  name: string;
}
interface Rung {
  step: string;
  alone: boolean;
  run: string | null;
  level: Level | null;
  text: string;
}
/** A node a decision redraws: its line(s) before and after (null: not there). */
interface ChangedNode {
  node: string;
  before: string | null;
  after: string | null;
}
/**
 * A run's output, the fields of every chain in one (the page reads them by `chain`): run
 * (exit … pane), tree (questions, pane), decide (applied, open_questions, changed, pane), ladder
 * (rungs), deploy (result), collect (title, notes, repos, issues, assets, pane), save (result,
 * and `assets` as {linked, written}: the images it links and those the session's shared folder did
 * not have yet) and resume (result, and `assets` as a count of images).
 */
interface RunOutput {
  exit?: number;
  ms?: number;
  failures?: Failure[];
  result?: RunResult;
  pane?: string;
  questions?: { id: string; answered: boolean }[];
  applied?: { q: string; option: string; label: string };
  open_questions?: string[];
  changed?: ChangedNode[];
  rungs?: Rung[];
  title?: string;
  notes?: number;
  repos?: Pick<Repo, 'name' | 'sha' | 'on_remote'>[];
  issues?: { ref: string; title: string; notes: number; pane?: string }[];
  assets?: { saved: number } | { linked: number; written: number } | number;
}
/** One text's verdict in a guard run's output. */
interface GuardVerdict {
  ok: boolean;
  text: string;
  reason?: string;
  held?: string;
}
/** A guard run's output, one verdict per text: an array, so none of RunOutput's fields. */
type GuardOutput = GuardVerdict[] & { [K in keyof RunOutput]?: undefined };
/** A run's input, the fields of every chain in one. */
interface RunInput {
  step?: string;
  pane?: string;
  q?: string;
  option?: string;
  title?: string;
  /** collect's `<repo>#<iid>` (or several); a tree's (the tree.json itself) is its iid. */
  issue?: string | string[] | number;
  rungs?: string[];
  apps?: { repo: string; target: string }[];
}
/** GET /api/s/:s/runs[/:id]: a run record. */
interface Run {
  /** `YYYYMMDD-HHMMSS-xxxx`: ids sort by time. */
  id: string;
  chain: string;
  input: RunInput | null;
  steps: StepRecord[];
  /** The last step's output, or null when a step threw. */
  output: RunOutput | GuardOutput | null;
  ok: boolean;
  /** Left out: done. `lost`: the server found its process gone. */
  state?: 'running' | 'done' | 'lost';
  started?: string;
  ended?: string;
  pid?: number;
  /** The pane (or window) the chain writes to. */
  pane?: string;
  alone?: boolean;
  /** A ladder's rung: the ladder's run id. */
  parent?: string;
  re?: string;
  answered?: string;
  summary?: { text: string; ts: string };
  needs_summary: boolean;
  summary_html?: string;
}

/**
 * GET pending/preview: what each option of one ❓ would redraw; `elsewhere`, a line per repo whose
 * folder is gone and whose code was read in another checkout.
 */
interface PendingPreview {
  q: string;
  options: { id: string; changed: ChangedNode[]; problem?: string }[];
  elsewhere: string[];
}

/**
 * POST event's answer: the chat line written (`held` when the guard held it, with its reason), or
 * for a decision with an option, its decide run.
 */
interface EventResult extends Partial<Run> {
  ok: boolean;
  ts?: string;
  held?: boolean;
  /** Kept until the guard can check it; Claude gets it then. */
  waiting?: boolean;
  reason?: string;
}

/** A changed file's state (diff.ts). */
type FileState = 'editing' | 'changed' | 'committed' | 'reverted';
type ChangesBase = 'HEAD' | 'mr';
interface DiffLine {
  kind: ' ' | '+' | '-';
  text: string;
}
interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
  lines: DiffLine[];
}
/** GET changes: a changed file of the list (`hunks` counted). */
interface ChangedFile {
  repo: string;
  path: string;
  state: FileState;
  add: number;
  del: number;
  hunks: number;
  /** The HEAD a committed file went into. */
  commit?: string;
  /** The work tree has no such file now. */
  deleted?: true;
}
interface ChangesList {
  base: ChangesBase;
  files: ChangedFile[];
  gone?: GoneRepos;
  /** Against the merge-base: each repo's base branch by its name, and the repos that have none. */
  bases?: Record<string, string>;
  no_base?: RepoNote[];
  /** The repos git could not read. */
  failed?: RepoNote[];
}
/** A repo with no base branch to compare with, and what to do. */
interface RepoNote {
  repo: string;
  text: string;
  /** To paste in a terminal. */
  command?: string;
  /** git's own words. */
  details?: string;
  /** The view that has something to show instead. */
  view?: 'HEAD' | 'mr';
}
/** The session repos whose folder is gone, so their changes can't be listed, and what to do. */
interface GoneRepos {
  repos: string[];
  text: string;
}
/** GET changes?repo=&path=: one file's diff. */
interface FileChanges extends Omit<ChangedFile, 'hunks'> {
  hunks: Hunk[];
}
/** GET changes' query for one file's hunks; `context: 'full'`: the whole file as context. */
interface FileChangesQuery {
  repo: string;
  path: string;
  base?: 'mr' | undefined;
  context?: 'full';
}
/** The list (no `path`), or one file's hunks. */
interface ChangesApi {
  (s: string, params: FileChangesQuery): Promise<FileChanges>;
  (s: string, params?: { base?: 'mr' }): Promise<ChangesList>;
}
/** SSE `fs` (GET /events): a path under the sessions dir changed; `gone`: it was removed. */
interface FsEvent {
  path: string;
  gone?: true;
}
/**
 * SSE `changes` (tw.ts `announce`): one file of session `s` with its whole hunk list; `dropped`: the
 * last event of a reverted file, whose row goes.
 */
interface ChangesEvent extends FileChanges {
  s: string;
  dropped?: true;
}

/** A paired device (GET /api/phone `devices`), as `tw devices` lists it. */
interface PairedDevice {
  id: string;
  /** From its User-Agent when it paired: `iPhone`, `Android`, … */
  name: string;
  created: string;
  last_seen: string;
}
/** GET /api/phone: what Pair a phone shows (the page only); a live pairing's expiry, never its code. */
interface PhoneState {
  host: string;
  /** The LAN and setup listeners' ports, null when not listening. */
  lan: number | null;
  setup: number | null;
  /** Why the LAN listener is down while it should listen. */
  error?: string;
  pairing: { expires: string } | null;
  devices: PairedDevice[];
}
/** GET /api/store: the git repo sessions are saved to (url null when none is set). */
interface StoreState {
  url: string | null;
  set?: string;
  /** Who set it: `tw store set` or this page. */
  by?: string;
  /** The clone's newest commit: the last save there, this machine's or one pulled. */
  last?: { commit: string; at: string; subject: string } | null;
  /** The clone's commits not pushed yet (a save whose push failed). */
  ahead?: number;
}
/** POST /api/store: the store set; `note`: a clone in full, or a branch the user's push can't reach. */
interface StoreSet {
  ok: true;
  store: { note?: string };
}
/** A session repo's code for the close prompt (GET /api/s/:s/store): what a save would leave behind. */
interface RepoState {
  name: string;
  /** Null on a detached HEAD, or when the checkout is `missing`. */
  branch: string | null;
  /** Commits not pushed (a branch never pushed counts them all): the other device won't get them. */
  ahead: number;
  /** Files changed, staged or untracked: they stay on this machine too. */
  dirty: number;
  missing?: true;
}
/** GET /api/s/:s/store: the store's URL (null when none is set) and each repo's code. */
interface SessionStore {
  store: string | null;
  repos: RepoState[];
}
/** POST /api/s/:s/close: the close's chat line, and with `{save: true}` the save that came first. */
type Closed = { ok: true; save?: { run: string; url: string } } & Partial<ChatEntry>;
/** POST /api/phone/pair: a new one-time code (as tw pair), its two URLs and their QR codes (SVG). */
interface PairStart {
  host: string;
  lan_port: number;
  setup_port: number;
  code: string;
  pair_url: string;
  setup_url: string;
  /** The authority's SHA-256, as the phone shows it before it trusts it. */
  fingerprint: string;
  expires: string;
  qr: { setup: string; pair: string };
}

/** The server's routes the page calls (tw.ts `startServer`). */
interface Api {
  sessions: () => Promise<SessionInfo[]>;
  windows: (s: string) => Promise<WindowInfo[]>;
  pane: (
    s: string,
    path: string,
    from: number | undefined,
    gen: string | null | undefined,
  ) => Promise<PaneView>;
  changes: ChangesApi;
  whyEmpty: (s: string, base: ChangesBase) => Promise<{ notes: RepoNote[] }>;
  chat: (s: string, from: number) => Promise<ChatSlice>;
  commits: (s: string, shas: string[]) => Promise<Partial<Record<string, ShaHit>>>;
  runs: (s: string) => Promise<Run[]>;
  run: (s: string, id: string) => Promise<Run>;
  pending: (s: string) => Promise<PendingList>;
  preview: (s: string, pane: string, q: string) => Promise<PendingPreview>;
  event: (s: string, body: EventBody) => Promise<EventResult>;
  ask: (s: string, id: string) => Promise<AskView>;
  askChallenge: (s: string, id: string, shown: string) => Promise<AskChallenge>;
  answer: (
    s: string,
    id: string,
    body: AskAnswer,
  ) => Promise<{ ask: string; state: AskView['state'] }>;
  passkey: (s: string) => Promise<PasskeyStatus>;
  passkeyChallenge: (s: string) => Promise<PasskeyOptions>;
  passkeyRegister: (s: string, body: PasskeyRegistration) => Promise<PasskeyStatus>;
  kill: (s: string, path: string) => Promise<{ ok: true; killed: 'window' | 'pane'; path: string }>;
  close: (s: string, save?: boolean) => Promise<Closed>;
  guardChallenge: (s: string) => Promise<AskChallenge>;
  guard: (s: string, body: GuardBody) => Promise<{ ok: true; guard: SessionGuard }>;
  phone: () => Promise<PhoneState>;
  pairChallenge: () => Promise<{ sign: AskChallenge | null }>;
  pair: (body: { challenge?: string; assertion?: Assertion }) => Promise<PairStart>;
  cancelPair: (
    code: string,
  ) => Promise<{ dropped: boolean; lan: number | null; setup: number | null }>;
  revoke: (id: string) => Promise<{ revoked: string; name: string; devices: number }>;
  store: () => Promise<StoreState>;
  sessionStore: (s: string) => Promise<SessionStore>;
  storeChallenge: (url: string) => Promise<AskChallenge>;
  setStore: (body: { url: string; challenge: string; assertion: Assertion }) => Promise<StoreSet>;
}

/** A pane on screen (see "panes"). */
interface Pane {
  path: string;
  w: string;
  info: PaneInfo;
  kind: PaneKind;
  el: HTMLElement;
  body: HTMLElement;
  meta: HTMLElement;
  status: HTMLElement;
  zoomBtn: HTMLButtonElement;
  /** What the body last drew from: a tree's html and problems, an md's html. */
  sig: string | null;
  /** A tree's lines by key, with their text: what changed since is marked. */
  lines: Map<string, string | null> | null;
  /** A tree's current line. */
  lineKey: string | null;
  logNext: number;
  logGen: string | null;
  logPre: HTMLPreElement | null;
  /** The handle on its right edge (paneHandle), from the first time a pane followed it in its row. */
  handle?: RszHandle;
}
/** What a resize handle moves, measured now in px; `set` applies at once, `save` keeps it (see paneSize). */
interface HandleMeasure {
  total: number;
  size: number;
  min: number;
  max: number;
  set: (px: number) => void;
  save: () => void;
  reset: () => void;
}
/** A resize handle (`.rsz`, role=separator), with what it moves (wireHandle). */
interface RszHandle extends HTMLDivElement {
  size: () => HandleMeasure | null;
}
/** A handle's axis: a width ('x') or a height ('y'). */
type Axis = 'x' | 'y';
/** The arrow keys that move a handle on each axis, and which way. */
type AxisKeys = Record<Axis, Partial<Record<string, number>>>;
/** A drag of a handle in progress (wireHandle). */
interface HandleDrag {
  id: number;
  from: number;
  start: number;
  m: HandleMeasure;
  moved: boolean;
}
/** The shares of a window's panes: `w`, of its row by pane path; `h`, of the height by a row's first pane. */
interface PaneSizes {
  w: Record<string, number>;
  h: Record<string, number>;
}
/** A window's `.panes` element, with its rows as laid out (see "pane rows and resizing"). */
interface WindowEl extends HTMLDivElement {
  rows: Pane[][];
  rowEls: HTMLElement[];
  rowHandles: HTMLElement[];
  sizes: PaneSizes;
}
/** A way ^B ← ↓ ↑ → (or h j k l) moves to another pane (see "active pane, picker and zoom"). */
type PaneDir = 'left' | 'right' | 'up' | 'down';
/** What the kill prompt asks about (askKill): a pane or window (`whole`: the window goes), or a session. */
type Killing =
  | {
      path: string;
      w: string;
      whole: boolean;
      target: HTMLElement | null | undefined;
      session?: undefined;
    }
  | {
      session: string;
      target: HTMLElement | null | undefined;
      path?: undefined;
      w?: undefined;
      whole?: undefined;
    };
/** A timeline entry that keeps its line's time (a run card, an approval). */
interface TimelineLi extends HTMLLIElement {
  ts?: string;
}
/** A run card's entry (see "run cards"): `filled` once its run arrived, drawn for `cardState`. */
interface RunCardLi extends TimelineLi {
  ts: string;
  filled?: boolean;
  cardState?: NonNullable<Run['state']>;
}
/** A failed send's Retry (setStatus); `isRun`: a Run request's, which leaves the message box valid. */
type RetryFn = (() => Promise<void>) & { isRun?: boolean };
/** A code block's Copy button, with the timer that puts its label back (see "Copy on code blocks"). */
interface CopyButton extends HTMLButtonElement {
  copiedTimer?: ReturnType<typeof setTimeout>;
}
/** A copy from one pane, as PANE_CLIP carries it (see "copy from a pane, paste into the chat"). */
interface PaneClip {
  s: string;
  window: string;
  pane: string;
  text: string;
}
/** The status row under one of your lines (see "message status"). */
interface MsgStatus {
  id: string;
  row: HTMLElement;
  held: boolean;
  state: MsgState;
  note: string;
  /** Claude's line (`el`), or the run whose card answers (`chain`: the run itself). */
  reply: { el?: HTMLElement; run?: string; chain?: boolean } | null;
  /** The chat slice that drew it. */
  batch: number;
  key: string;
}
/** The tree line a message quotes. */
interface Quote {
  pane: string;
  node: string;
  label: string;
  line: string;
}
/** The bell's count and Waiting on you's items (see "waiting on you"). */
interface PendingState {
  items: PendingItem[];
  count: number;
  next: number | null;
  loaded: boolean;
}
/** An item's place in Waiting on you: still on you, decided, answered in words (on Claude), or gone. */
type WaitStatus = 'open' | 'answered' | 'waiting' | 'gone';
/** An item of Waiting on you's frozen order; `chosen`: the option a decide applied. */
interface WaitEntry<I extends PendingItem = PendingItem> {
  key: string;
  it: I;
  status: WaitStatus;
  chosen?: { id: string; label: string };
}
/** What you chose or typed for a ❓, kept until sent. */
interface WaitDraft {
  option: string | null;
  other: boolean;
  text: string;
}
/** What each option of a ❓ would redraw (GET pending/preview), as fetched. */
type WaitPreview =
  | { state: 'loading' }
  | ({ state: 'done' } & Pick<PendingPreview, 'options' | 'elsewhere'>)
  | { state: 'error'; error: string; gone: boolean };
/** The line under a ❓'s options; `since`: when the guard's check started. */
interface WaitNote {
  text: string;
  error: boolean;
  since: string | null;
}
/** Waiting on you, the dialog (see "waiting on you"). */
interface WaitState {
  list: WaitEntry[];
  at: number;
  dir: number;
  shown: string | null;
  opener: HTMLElement | null;
  home: { pane: string; q: string } | null;
  restore: boolean;
  drafts: Map<string, WaitDraft>;
  previews: Map<string, WaitPreview>;
  notes: Map<string, WaitNote>;
  busy: Set<string>;
  seq: number;
}
/** openWaiting's options: at the ❓ `q` of `pane`, focus back to `opener`; `byKey`: ^B b. */
interface OpenWaitingOpts {
  pane?: string | null;
  q?: string | null;
  opener?: HTMLElement | null;
  byKey?: boolean;
}
/** A row of window 9's list. */
interface ChangeRow {
  key: string;
  repo: string;
  path: string;
  state: FileState;
  add: number;
  del: number;
  commit: string | null;
  deleted: boolean;
  /** The `changes` event that wrote it (0: the list). */
  rev?: number;
  /** A reverted row on its way out. */
  leaving?: boolean;
}
/** A hunk on screen. */
interface DiffSlot {
  hunk: Hunk;
  el: HTMLElement;
}
/** The diff view of one file (see "changes window", openFile). */
interface DiffView {
  id: number;
  key: string;
  repo: string;
  path: string;
  base: ChangesBase;
  /** undefined until the first answer; null when the file has no change. */
  data: FileChanges | null | undefined;
  slots: DiffSlot[];
  gaps: Map<string, HTMLElement>;
  expanded: Set<string>;
  /** HEAD-side line → text, from context=full. */
  baseLines: Map<number, string> | null;
  follow: boolean;
  pending: number;
  /** The slot (its element) of the newest change. */
  newest: HTMLElement | null | undefined;
  rev: number;
  lastTop: number;
}
/** Window 9 (see "changes window"). */
interface ChangesState {
  base: ChangesBase;
  live: Map<string, ChangeRow>;
  mr: Map<string, ChangeRow>;
  loaded: boolean;
  error: string | null;
  bases: Record<string, string>;
  noBase: RepoNote[];
  /** The repos git could not read. */
  failed: RepoNote[];
  /** Why the view `base` is empty, once asked; null: ask. */
  why: { base: ChangesBase; notes: RepoNote[] | null } | null;
  mrLoaded: boolean;
  mrError: string | null;
  mrStale: boolean;
  gone: GoneRepos | null;
  rev: number;
  last: Map<string, { add: number; del: number }>;
  open: DiffView | null;
}
type ConnState = 'connecting' | 'live' | 'reconnecting' | 'stopped';
type ComposerState = 'idle' | 'sending' | 'sent' | 'failed';
/** A request single() runs for one key; `again`: one more pass after it. */
interface Flight {
  again: boolean;
  promise: Promise<void> | null;
}
/** The way back from ^B : or ^B [ (see "keys"): `at` is the chat box or the conversation. */
interface ChatBack {
  at: HTMLElement & { disabled?: boolean };
  from: HTMLElement | null;
  zoom: string | null;
  close: boolean;
}
/** The page's state (see "state"). */
interface PageState {
  gen: number;
  sessions: SessionInfo[];
  s: string | null;
  windows: WindowInfo[];
  w: string | null;
  activity: Set<string>;
  levels: Map<string, Level>;
  shas: Map<string, ShaHit | null>;
  windowEls: Map<string, WindowEl>;
  panes: Map<string, Pane>;
  active: string | null;
  leftAt: Map<string, number>;
  numbers: boolean;
  /** null, 'window' (chat hidden), or a pane path (that pane alone). */
  zoom: string | null;
  chatNext: number;
  chatEntries: number;
  chatBatch: number;
  msgs: Map<string, MsgStatus>;
  runs: Map<string, Run>;
  asks: Map<string, { record: AskView | null; li: TimelineLi }>;
  pending: PendingState;
  cards: Map<string, RunCardLi>;
  openCards: Set<string>;
  quote: Quote | null;
  conn: ConnState;
  lastEvent: number;
  armed: boolean;
  unseen: number;
  chatLoaded: boolean;
  chatOpen: boolean;
  composer: ComposerState;
  ch: ChangesState;
}

// ---- checking what the server sends -------------------------------------------------------------
// A guard per response shape above, checked where the response enters (`call`, the SSE handlers),
// so the code past it reads the types as declared. A body not in its shape fails there as a failed
// request does.

const isLevel = isKeyOf<Level>({ success: true, warning: true, error: true, critical: true });
const isRepo = isShape<Repo>({
  name: isString,
  path: isString,
  ref: isString,
  sha: isString,
  web: isString,
  host: opt(isKeyOf<HostKind>({ gitlab: true, github: true })),
  on_remote: isBoolean,
  gone: opt(isLiteral(true)),
});
const isIssueRef = isShape<IssueRef>({ repo: isString, iid: isNumber, url: isString });
const isGuardMode = isKeyOf<GuardMode>({ on: true, off: true });
const isSessionGuard = isShape<SessionGuard>({
  mode: isGuardMode,
  at: isString,
  by: isKeyOf<SessionGuard['by']>({ page: true, terminal: true }),
  credential: opt(isString),
});
const isSessionInfo = isShape<SessionInfo>({
  id: isString,
  title: isString,
  issue: isIssueRef,
  issues: opt(arrayOf(both(isIssueRef, isShape<{ title: string }>({ title: isString })))),
  repos: arrayOf(isRepo),
  steps: recordOf(isShape<StepDef>({ repo: isString, cmd: isString })),
  requests: opt(arrayOf(isShape<{ repo: string; n: number }>({ repo: isString, n: isNumber }))),
  closed: opt(isString),
  guard: opt(isSessionGuard),
  chat: isNumber,
  entries: isNumber,
  pending: isNumber,
  last: isString,
  unwatched: opt(isShape<{ text: string; paste: string }>({ text: isString, paste: isString })),
  blocked: opt(
    isShape<Blocked>({
      title: isString,
      text: isString,
      why: isString,
      until: opt(isString),
      paste: opt(isString),
      judge: opt(isLiteral(true)),
    }),
  ),
});
const isPaneInfo = isShape<PaneInfo>({
  id: isString,
  n: isNumber,
  name: isString,
  kind: isKeyOf<PaneKind>({ tree: true, md: true, log: true }),
  path: isString,
  mtime: isNumber,
  size: isNumber,
});
const isWindowInfo = isShape<WindowInfo>({
  id: isString,
  n: isNumber,
  name: isString,
  panes: arrayOf(isPaneInfo),
  virtual: opt(isBoolean),
  items: opt(
    arrayOf(
      isShape<ProgressItem>({
        item: isString,
        status: isKeyOf({ todo: true, doing: true, done: true }),
        note: opt(isString),
        started: opt(isString),
        ended: opt(isString),
      }),
    ),
  ),
});
const isPaneView = either(
  either(
    isShape<TreePaneView>({
      kind: isLiteral('tree'),
      path: isString,
      mtime: isNumber,
      html: isString,
      problems: arrayOf(isString),
    }),
    isShape<MdPaneView>({ kind: isLiteral('md'), path: isString, mtime: isNumber, html: isString }),
  ),
  isShape<LogPaneView>({
    kind: isLiteral('log'),
    path: isString,
    mtime: isNumber,
    text: isString,
    from: isNumber,
    next: isNumber,
    gen: isString,
    reset: opt(isLiteral(true)),
  }),
);

const chatEntryFields: Spec<ChatEntry> = {
  ts: isString,
  from: isKeyOf<ChatEntry['from']>({ user: true, chain: true, claude: true, guard: true }),
  kind: isString,
  id: opt(isString),
  waited: opt(isString),
  failed: opt(isBoolean),
  source: opt(isKeyOf<NonNullable<ChatEntry['source']>>({ page: true, script: true })),
  text: opt(isString),
  html: opt(isString),
  re: opt(isString),
  run: opt(isString),
  state: opt(isString),
  quote: opt(isShape<Quoted>({ pane: isString, node: isString })),
  step: opt(isString),
  pane: opt(isString),
  q: opt(isString),
  option: opt(isString),
  other: opt(isString),
  device: opt(isDeviceRef),
  mode: opt(isGuardMode),
  record: opt(isLiteral(false)),
  resume_held: opt(isLiteral(true)),
  was: opt(isKeyOf<NonNullable<ChatEntry['was']>>({ user: true, chain: true, claude: true })),
  n: opt(isNumber),
  files: opt(isNumber),
};
const isChatSlice = isShape<ChatSlice>({
  entries: arrayOf(isShape(chatEntryFields)),
  next: isNumber,
});

const isChangedNode = isShape<ChangedNode>({
  node: isString,
  before: orNull(isString),
  after: orNull(isString),
});
const isRunOutput = isShape<RunOutput>({
  exit: opt(isNumber),
  ms: opt(isNumber),
  failures: opt(
    arrayOf(
      isShape<Failure>({
        kind: isKeyOf<Failure['kind']>({ test: true, ts: true, prettier: true, eslint: true }),
        file: opt(isString),
        line: opt(isNumber),
        name: isString,
      }),
    ),
  ),
  result: opt(
    isShape<RunResult>({
      level: isLevel,
      text: isString,
      parts: opt(arrayOf(isShape<ResultPart>({ tool: isString, level: isLevel, text: isString }))),
    }),
  ),
  pane: opt(isString),
  questions: opt(
    arrayOf(
      isShape<NonNullable<RunOutput['questions']>[number]>({ id: isString, answered: isBoolean }),
    ),
  ),
  applied: opt(
    isShape<NonNullable<RunOutput['applied']>>({ q: isString, option: isString, label: isString }),
  ),
  open_questions: opt(arrayOf(isString)),
  changed: opt(arrayOf(isChangedNode)),
  rungs: opt(
    arrayOf(
      isShape<Rung>({
        step: isString,
        alone: isBoolean,
        run: orNull(isString),
        level: orNull(isLevel),
        text: isString,
      }),
    ),
  ),
  title: opt(isString),
  notes: opt(isNumber),
  repos: opt(
    arrayOf(
      isShape<NonNullable<RunOutput['repos']>[number]>({
        name: isString,
        sha: isString,
        on_remote: isBoolean,
      }),
    ),
  ),
  issues: opt(
    arrayOf(
      isShape<NonNullable<RunOutput['issues']>[number]>({
        ref: isString,
        title: isString,
        notes: isNumber,
        pane: opt(isString),
      }),
    ),
  ),
  assets: opt(
    either(
      isShape<{ saved: number }>({ saved: isNumber }),
      either(
        isShape<{ linked: number; written: number }>({ linked: isNumber, written: isNumber }),
        isNumber,
      ),
    ),
  ),
});
const isGuardOutput = arrayOf(
  isShape<GuardVerdict>({
    ok: isBoolean,
    text: isString,
    reason: opt(isString),
    held: opt(isString),
  }),
);
const runFields: Spec<Run> = {
  id: isString,
  chain: isString,
  input: orNull(
    isShape<RunInput>({
      step: opt(isString),
      pane: opt(isString),
      q: opt(isString),
      option: opt(isString),
      title: opt(isString),
      issue: opt(either(either(isString, isNumber), arrayOf(isString))),
      rungs: opt(arrayOf(isString)),
      apps: opt(
        arrayOf(
          isShape<NonNullable<RunInput['apps']>[number]>({ repo: isString, target: isString }),
        ),
      ),
    }),
  ),
  steps: arrayOf(
    isShape<StepRecord>({ name: isString, ok: isBoolean, ms: isNumber, note: opt(isString) }),
  ),
  output: orNull(either(isGuardOutput, isRunOutput)),
  ok: isBoolean,
  state: opt(isKeyOf<NonNullable<Run['state']>>({ running: true, done: true, lost: true })),
  started: opt(isString),
  ended: opt(isString),
  pid: opt(isNumber),
  pane: opt(isString),
  alone: opt(isBoolean),
  parent: opt(isString),
  re: opt(isString),
  answered: opt(isString),
  summary: opt(isShape<NonNullable<Run['summary']>>({ text: isString, ts: isString })),
  needs_summary: isBoolean,
  summary_html: opt(isString),
};
const isRun = isShape(runFields);

const isPendingPreview = isShape<PendingPreview>({
  q: isString,
  options: arrayOf(
    isShape<PendingPreview['options'][number]>({
      id: isString,
      changed: arrayOf(isChangedNode),
      problem: opt(isString),
    }),
  ),
  elsewhere: arrayOf(isString),
});
const isEventResult = both(
  isPartial(runFields),
  isShape<Pick<EventResult, 'ok' | 'ts' | 'held' | 'waiting' | 'reason'>>({
    ok: isBoolean,
    ts: opt(isString),
    held: opt(isBoolean),
    waiting: opt(isBoolean),
    reason: opt(isString),
  }),
);

const changedFileFields = {
  repo: isString,
  path: isString,
  state: isKeyOf<FileState>({ editing: true, changed: true, committed: true, reverted: true }),
  add: isNumber,
  del: isNumber,
  commit: opt(isString),
  deleted: opt(isLiteral(true)),
};
const fileChangesFields: Spec<FileChanges> = {
  ...changedFileFields,
  hunks: arrayOf(
    isShape<Hunk>({
      oldStart: isNumber,
      oldLines: isNumber,
      newStart: isNumber,
      newLines: isNumber,
      header: isString,
      lines: arrayOf(
        isShape<DiffLine>({
          kind: isKeyOf<DiffLine['kind']>({ ' ': true, '+': true, '-': true }),
          text: isString,
        }),
      ),
    }),
  ),
};
const isFileChanges = isShape(fileChangesFields);
const isRepoNote = isShape<RepoNote>({
  repo: isString,
  text: isString,
  command: opt(isString),
  details: opt(isString),
  view: opt(isKeyOf({ HEAD: true, mr: true })),
});
const isChangesList = isShape<ChangesList>({
  base: isKeyOf<ChangesBase>({ HEAD: true, mr: true }),
  files: arrayOf(isShape<ChangedFile>({ ...changedFileFields, hunks: isNumber })),
  gone: opt(isShape<GoneRepos>({ repos: arrayOf(isString), text: isString })),
  bases: opt(recordOf(isString)),
  no_base: opt(arrayOf(isRepoNote)),
  failed: opt(arrayOf(isRepoNote)),
});
const isReposEvent = isShape<{ s: string }>({ s: isString });
const isFsEvent = isShape<FsEvent>({ path: isString, gone: opt(isLiteral(true)) });
const isChangesEvent = isShape<ChangesEvent>({
  ...fileChangesFields,
  s: isString,
  dropped: opt(isLiteral(true)),
});

// ---- helpers ------------------------------------------------------------------------------------

const $ = <E extends Element = HTMLElement>(sel: string, root: ParentNode = document) =>
  root.querySelector<E>(sel);
const $$ = <E extends Element = HTMLElement>(sel: string, root: ParentNode = document) => [
  ...root.querySelectorAll<E>(sel),
];
const enc = encodeURIComponent;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const narrowMq = matchMedia('(max-width: 1099.98px)');
const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
/** In a crossfade or a slide, the old content leaves in this share of the time the new one comes in. */
const LEAVE_SHARE = 0.75;
/** When the old content goes even if its fade never ends (a timeline the browser throttles). */
const DROP_AFTER_MS = 400;
const CHANGES = '9-changes';
/** The progress window: the first tab, without a number (^B t). */
const PROGRESS_ID = 'progress';
/** A window the page draws itself: no panes to lay out. */
const isDrawn = (w: string | null) => w === CHANGES || w === PROGRESS_ID;
const SILENCE_MS = 12000;
/** The highest digit key: ^B 0 to 9 picks a window, 1 to 9 a waiting item. */
const MAX_DIGIT = 9;
/** A count badge (the bell, the chat's unseen) shows `99+` above this. */
const MAX_COUNT_SHOWN = 99;
/**
 * The ARIA attributes the page sets, reads or removes through the DOM. As an h() prop
 * ('aria-label': …) a name stays written out, as in markup.
 */
const ARIA = {
  BUSY: 'aria-busy',
  CHECKED: 'aria-checked',
  CONTROLS: 'aria-controls',
  CURRENT: 'aria-current',
  DESCRIBED_BY: 'aria-describedby',
  DISABLED: 'aria-disabled',
  EXPANDED: 'aria-expanded',
  INVALID: 'aria-invalid',
  KEY_SHORTCUTS: 'aria-keyshortcuts',
  LABEL: 'aria-label',
  LIVE: 'aria-live',
  PRESSED: 'aria-pressed',
  SELECTED: 'aria-selected',
  VALUE_MAX: 'aria-valuemax',
  VALUE_MIN: 'aria-valuemin',
  VALUE_NOW: 'aria-valuenow',
  VALUE_TEXT: 'aria-valuetext',
} as const;
/** Matches a popover that is showing (`pop.matches(POPOVER_OPEN)`). */
const POPOVER_OPEN = ':popover-open';
/** The `rel` of a link that opens in a new tab. */
const NEW_TAB_REL = 'noopener noreferrer';
/** A button that reads as a link (page.html's .link-btn), with the press feedback. */
const LINK_BTN = 'link-btn press';
/** What a passkey's status line says while the Mac asks for Touch ID (set up, approve, judge off). */
const WAITING_FOR_TOUCH_ID = 'Waiting for Touch ID…';

/** Below this many seconds a duration shows a tenth (`4.2 s`). */
const TENTHS_BELOW_S = 10;
function clock(value: string | number | Date) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function ago(iso: string) {
  const d = new Date(iso);
  const s = (Date.now() - d.getTime()) / MS_PER_SECOND;
  if (Number.isNaN(s)) return '';
  if (s < SECONDS_PER_MINUTE) return 'just now';
  if (s < SECONDS_PER_HOUR) return `${Math.floor(s / SECONDS_PER_MINUTE)} min ago`;
  if (s < SECONDS_PER_DAY) return `${Math.floor(s / SECONDS_PER_HOUR)} h ago`;
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const askMark = (q: string | null | undefined) => `❓${String(q ?? '').replace(/^q/, '')}`;
function duration(ms: number | undefined) {
  const n = Number(ms) || 0;
  if (n < MS_PER_SECOND) return `${Math.round(n)} ms`;
  if (n < MS_PER_MINUTE)
    return `${(n / MS_PER_SECOND).toFixed(n < TENTHS_BELOW_S * MS_PER_SECOND ? 1 : 0)} s`;
  return `${Math.floor(n / MS_PER_MINUTE)}m ${pad2(Math.round((n % MS_PER_MINUTE) / MS_PER_SECOND))}s`;
}
const firstLine = (text: string | null | undefined) => String(text ?? '').split('\n')[0];
const sha7 = (sha: string | null | undefined) => String(sha ?? '').slice(0, SHORT_SHA);
// ---- result levels, tooltips and links ----------------------------------------------------------

const LEVEL_GLYPH = { success: '✓', warning: '▲', error: '✗', critical: '‼' };
const LEVEL_WORD = {
  success: 'passed',
  warning: 'passed with warnings',
  error: 'failed',
  critical: 'did not finish',
};
const LEVEL_HELP = {
  success: 'Success: exit 0, nothing flagged.',
  warning: 'Warning: exit 0, with lint warnings or skipped or todo tests.',
  error: 'Error: a normal failure: failing tests, type or lint errors, a failed build.',
  critical:
    "Critical: it didn't run or didn't finish: killed (137 is likely out of memory), command not found, no tests ran, an error outside any test, or its process went away.",
};

/** A finished run's level: its result's (the run chain), else ✓/✗; null while it runs. */
function levelOf(run: Run | null | undefined): Level | null {
  if (!run || run.state === 'running') return null;
  if (run.state === 'lost') return 'critical';
  return run.output?.result?.level ?? (run.ok ? 'success' : 'error');
}
/** The level as a chip: glyph, then the text; `fresh` plays the settle once (the run just ended). */
function levelChip(level: Level, text: string | null | undefined, fresh = false) {
  return h(
    'span',
    { class: `lvl${fresh ? ' fresh' : ''}`, 'data-level': level, 'data-tip': LEVEL_HELP[level] },
    h('span', { class: 'lvl-g', 'aria-hidden': 'true' }, LEVEL_GLYPH[level]),
    h('span', { class: 'sr' }, `${LEVEL_WORD[level]}: `),
    text ? h('span', { class: 'lvl-t' }, text) : null,
  );
}
/** The pane (or window) a run writes to, and its window. Older records only have output.pane. */
const runPane = (run: Run | null | undefined) => {
  const p = run?.pane ?? run?.output?.pane;
  return typeof p === 'string' ? p : null;
};
const runWindow = (run: Run | null | undefined) => runPane(run)?.split('/')[0] ?? null;
/** `1:42` since an ISO time. */
function elapsed(since: string | undefined) {
  // No `since`: an Invalid Date, so NaN, and ''.
  const s = Math.max(
    0,
    Math.floor((Date.now() - new Date(since ?? NaN).getTime()) / MS_PER_SECOND),
  );
  return Number.isNaN(s)
    ? ''
    : `${Math.floor(s / SECONDS_PER_MINUTE)}:${pad2(s % SECONDS_PER_MINUTE)}`;
}
/** `running · 1:42`, kept current by tickRunning() through `data-since`. */
const runningText = (since: string | undefined) =>
  h('span', { class: 'running-t', 'data-since': since ?? '' }, `running · ${elapsed(since)}`);
setInterval(() => {
  for (const el of $$('[data-since]')) el.textContent = `running · ${elapsed(el.dataset.since)}`;
  for (const el of $$('[data-tick]')) el.textContent = elapsed(el.dataset.tick);
  for (const el of $$('[data-ago]')) el.textContent = ago(el.dataset.ago!);
}, MS_PER_SECOND);

/**
 * The guard reading a message or an answer in words, since `since` (ISO): the shield, `text`, the
 * time so far (out of the live region, so it isn't read out every second), and why it waits.
 */
const guardingEl = (text: string, since: string) => [
  h(
    'span',
    { class: 'guarding' },
    text,
    h('time', { 'data-tick': since, 'aria-hidden': 'true' }, elapsed(since)),
  ),
  h('span', { class: 'guard-why' }, 'Claude reads it once it passes.'),
];

/** What each chain and step does, for its tooltip on a run card. */
const CHAIN_HELP = {
  collect:
    'Collects the issue: pins each repo, fetches the issue and its notes, checks them, writes window 0.',
  tree: 'Checks a tree.json against the code at the pinned commit and draws it.',
  decide:
    'Applies your answer to a ❓: its option’s changes go into the tree, which is drawn again.',
  run: 'Runs one step of the session in its repo and reads the result from its log.',
  ladder:
    'Runs the session’s steps in order, each as its own run; a step marked ! runs alone. It stops at the first failure.',
  deploy:
    'Waits until dev runs the merge: polls each app’s /version until it contains the commit, or time runs out.',
};
const STEP_HELP: Record<string, string> = {
  'collect:pin':
    'Fixes each repo to a commit and checks a remote branch has it, so the code links open on its host.',
  'collect:issue': 'Fetches the issue and its comments from GitLab (glab) or GitHub (gh).',
  'collect:guard':
    'Checks the title, the description and each note for prompt injection, and redacts secrets and personal data, before Claude reads them.',
  'collect:pane': 'Writes the issue as markdown into window 0.',
  'tree:parse': 'Reads the tree.json Claude wrote.',
  'tree:validate':
    'Checks the schema, and that every code location matches exactly one line at the pinned commit.',
  'tree:render': 'Draws the ASCII tree with its code links and ❓ markers.',
  'tree:guard':
    'Checks the drawing for secrets, personal data and injected text before it reaches this page.',
  'tree:pane': 'Writes the tree pane.',
  'decide:read': 'Reads the tree pane.',
  'decide:decide': 'Records your answer and applies its option’s changes to the tree.',
  'decide:validate': 'Checks the changed tree at the pinned commit.',
  'decide:render': 'Draws the tree again.',
  'decide:pane': 'Writes the tree pane.',
  'run:exec': 'Runs the step’s command in its repo, streaming the log into its pane.',
  'run:failures':
    'Reads the failing tests, the type and lint errors and the result line from the log.',
  'run:guard': 'Checks the end of the log and the failure names before Claude reads them.',
  'deploy:fetch':
    'Fetches each app’s repo, so the merge commit can be found in what dev runs. When the host can’t be reached (no VPN), the deploy stops here and says why.',
  'deploy:wait':
    'Asks each app’s dev /version every 30 s and logs what dev runs, until ten answers in a row, 2 s apart, contain the merge. It stops when dev is rolled back or runs the merge’s revert.',
};
const stepHelp = (chain: string, step: string) => STEP_HELP[`${chain}:${step}`] ?? null;

/** Text inside these is never linked: links, a link's host, code, and the controls the page made. */
const NO_LINK =
  'a, .loose-ref, .link-host, code, pre:not(.tree), button, .redacted, .lvl, .sha, kbd';

/** A repo of the session by its name, or by its project's last path segment. */
function repoNamed(name: string | undefined) {
  return (
    (current()?.repos ?? []).find(
      (r) =>
        r.name === name ||
        String(r.web ?? '')
          .replace(/\/+$/, '')
          .endsWith(`/${name}`),
    ) ?? null
  );
}
function autoA(href: string, text: string | null, title?: string) {
  return h('a', { class: 'auto-link', href, target: '_blank', rel: NEW_TAB_REL, title }, text);
}
/** `#21` / `!113` in `repo` → its issue's or its request's link; null when it has no web address. */
function refLink(repo: Repo, text: string, mark: string, n: string) {
  const issue = mark === '#';
  const href = repo.web ? safeHttp(repoUrl(repo, issue ? 'issue' : 'request', n)) : null;
  const { short, mark: requestMark } = wordsOf(repo);
  const [what, sign] = issue ? ['issue', mark] : [short, requestMark];
  return href ? autoA(href, text, `${repo.name} ${what} ${sign}${n}`) : null;
}
/** A bare ref that links nowhere: its tooltip says why. Null for one that is not ambiguous. */
function looseRef(ref: string) {
  const s = current();
  const why = s ? whyLoose(s, ref) : null;
  return why === null
    ? null
    : h('span', { class: 'loose-ref', 'data-tip': why, tabindex: '0' }, ref);
}

/**
 * Makes links of the plain text under `root`: http(s) URLs, `shop-backend#21`,
 * `frontend!113`, a bare `#21` or `!113` (in `ctxRepo`, the pane's repo; with none, the one repo
 * that has it, links.ts `repoOfRef`, else it stays text whose tooltip says why), Jira keys, and
 * commit-like hex, which stays text (`span.sha`) until the server confirms a session repo has
 * that commit (resolveShas). Text nodes only: nothing is parsed as HTML.
 */
function autolink<R extends ParentNode>(root: R, ctxRepo?: string): R {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const hits: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n instanceof Text && !n.parentElement?.closest(NO_LINK) && /[:#!\d]/.test(n.nodeValue!))
      hits.push(n);
  }
  const s = current();
  const repoOf = (mark: string, n: string) =>
    repoNamed(ctxRepo ?? (s ? (repoOfRef(s, mark, Number(n)) ?? undefined) : undefined));
  for (const n of hits) {
    const text = n.nodeValue!;
    const out: (string | Node)[] = [];
    let at = 0;
    for (const m of text.matchAll(LINKABLE)) {
      const g = m.groups!;
      let raw = m[0];
      let node: HTMLElement | null = null;
      if (g.url) {
        raw = raw.replace(/[.,;:!?'"]+$/, '');
        // A closing paren belongs to the URL only when it opened one: `(see https://x/y)`.
        while (
          raw.endsWith(')') &&
          (raw.match(/\(/g) ?? []).length < (raw.match(/\)/g) ?? []).length
        )
          raw = raw.slice(0, -1);
        const href = safeHttp(raw);
        node = href ? autoA(href, raw) : null;
      } else if (g.xref) {
        const [, name, mark = '', num = ''] = /^(.+?)([#!])(\d+)$/.exec(raw) ?? [];
        const repo = repoNamed(name);
        node = repo ? refLink(repo, raw, mark, num) : null;
      } else if (g.ref) {
        const [mark, num] = [raw.charAt(0), raw.slice(1)];
        const ctx = repoOf(mark, num);
        node = ctx ? refLink(ctx, raw, mark, num) : ctxRepo ? null : looseRef(raw);
      } else if (g.jira && PAGE_JIRA) {
        node = autoA(jiraUrl(PAGE_JIRA, raw), raw, `Jira ${raw}`);
      } else if (g.sha) {
        node = h('span', { class: 'sha', 'data-sha': raw }, raw);
      }
      if (!node) continue;
      if (m.index > at) out.push(text.slice(at, m.index));
      out.push(node);
      at = m.index + raw.length;
    }
    if (!out.length) continue;
    if (at < text.length) out.push(text.slice(at));
    n.replaceWith(...out);
  }
  resolveShas(root);
  return root;
}

/** Turns each `span.sha` under `root` into a commit link once the server names its repo. */
function resolveShas(root: ParentNode) {
  const spans = $$('span.sha[data-sha]', root);
  if (!spans.length || !state.s) return;
  // A span may still be in its template (a known sha links before the pane is inserted): a node
  // there is replaced just the same.
  const link = () => {
    for (const span of spans) {
      const hit = state.shas.get(span.dataset.sha!);
      if (!hit) continue;
      const repo = repoNamed(hit.repo);
      const href = repo ? safeHttp(repoUrl(repo, 'commit', hit.sha)) : null;
      if (href) span.replaceWith(autoA(href, span.textContent, `${hit.repo} commit ${hit.sha}`));
    }
  };
  const unknown = [...new Set(spans.map((x) => x.dataset.sha!))]
    .filter((x) => !state.shas.has(x))
    .slice(0, MAX_SHAS);
  if (!unknown.length) {
    link();
    return;
  }
  const s = state.s;
  api
    .commits(s, unknown)
    .then((found) => {
      if (state.s !== s) return;
      for (const sha of unknown) state.shas.set(sha, found?.[sha] ?? null);
      link();
    })
    .catch(noteFetchError);
}

/** The shared tooltip on `[data-tip]`: 400 ms on the first hover, at once while one was just open. */
const TIP_DELAY_MS = 400;
/** How long after a tip hides the next one still shows at once. */
const TIP_WARM_MS = 600;
const TIP_GAP_PX = 6; // between the tip and its element
const TIP_MARGIN_PX = 8; // kept clear at the viewport's edges
const tip = $('#tip')!;
const tipState: { el: HTMLElement | null; timer: number; warmUntil: number } = {
  el: null,
  timer: 0,
  warmUntil: 0,
};
function placeTip(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  const t = tip.getBoundingClientRect();
  const above = r.top - t.height - TIP_MARGIN_PX >= TIP_MARGIN_PX;
  const top = above ? r.top - t.height - TIP_GAP_PX : r.bottom + TIP_GAP_PX;
  const left = Math.max(
    TIP_MARGIN_PX,
    Math.min(r.left + r.width / 2 - t.width / 2, innerWidth - t.width - TIP_MARGIN_PX),
  );
  tip.style.top = `${Math.round(top)}px`;
  tip.style.left = `${Math.round(left)}px`;
  tip.style.transformOrigin = `${Math.round(r.left + r.width / 2 - left)}px ${above ? 'bottom' : 'top'}`;
}
/** The tooltip describes `el` while it shows, after what already does (an approval's changed copy). */
function tipDescribes(el: HTMLElement, on: boolean) {
  const ids = (el.getAttribute(ARIA.DESCRIBED_BY) ?? '')
    .split(/\s+/)
    .filter((id) => id && id !== 'tip');
  if (on) ids.push('tip');
  if (ids.length) el.setAttribute(ARIA.DESCRIBED_BY, ids.join(' '));
  else el.removeAttribute(ARIA.DESCRIBED_BY);
}
function showTip(el: HTMLElement) {
  const text = el.dataset.tip;
  if (!text || !el.isConnected) return;
  if (tipState.el && tipState.el !== el) tipDescribes(tipState.el, false);
  tipState.el = el;
  tip.textContent = text;
  tip.toggleAttribute('data-instant', Date.now() < tipState.warmUntil);
  tipDescribes(el, true);
  if (!tip.matches(POPOVER_OPEN)) tip.showPopover();
  placeTip(el);
}
function hideTip() {
  clearTimeout(tipState.timer);
  if (tipState.el) tipDescribes(tipState.el, false);
  if (tip.matches(POPOVER_OPEN)) {
    tip.hidePopover();
    tipState.warmUntil = Date.now() + TIP_WARM_MS;
  }
  tipState.el = null;
}
document.addEventListener('pointerover', (e) => {
  const el = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-tip]') : null;
  if (el === tipState.el) return;
  clearTimeout(tipState.timer);
  if (!el) {
    hideTip();
    return;
  }
  const warm = tip.matches(POPOVER_OPEN) || Date.now() < tipState.warmUntil;
  tipState.timer = setTimeout(() => showTip(el), warm ? 0 : TIP_DELAY_MS);
});
document.addEventListener('focusin', (e) => {
  const target = e.target instanceof Element ? e.target : null;
  const el = target?.closest<HTMLElement>('[data-tip]');
  if (el && target?.matches(':focus-visible')) showTip(el);
  else if (tipState.el) hideTip();
});
document.addEventListener('focusout', () => tipState.el && hideTip());
document.addEventListener('keydown', (e) => e.key === 'Escape' && tipState.el && hideTip());
addEventListener('scroll', () => tipState.el && hideTip(), { capture: true, passive: true });

/** Lands the eye on `el` with one flash (a still outline until the next press, under reduced motion). */
function arrive(el: HTMLElement | null) {
  if (!el) return;
  el.classList.remove('arrive');
  void el.offsetWidth;
  el.classList.add('arrive');
  if (reduceMotion.matches) {
    const off = () => el.classList.remove('arrive');
    addEventListener('pointerdown', off, { once: true, capture: true });
    addEventListener('keydown', off, { once: true, capture: true });
  } else {
    el.addEventListener('animationend', () => el.classList.remove('arrive'), { once: true });
  }
}

/** `FE #16` for frontend, `BE #7` for backend, else the repo name; `BE #21 +2` for three issues. */
function issueTag(sess: SessionInfo) {
  const repo = sess.issue?.repo;
  const name = repo === 'frontend' ? 'FE' : repo === 'backend' ? 'BE' : String(repo ?? '?');
  const more = (sess.issues?.length ?? 1) - 1;
  return `${name} #${sess.issue?.iid ?? '?'}${more > 0 ? ` +${more}` : ''}`;
}
/**
 * A session by its id, then its issue: `be-44 · BE #44`, as two
 * sessions can share an issue. The same in the session list, the top bar and the browser tab's title.
 */
const sessionTag = (sess: SessionInfo) => `${sess.id} · ${issueTag(sess)}`;
/** `sessionTag` in its two parts: where there is no room for it, the issue is cut first, the id last. */
const sessionTagParts = (sess: SessionInfo) => [
  h('span', { class: 'tag-id' }, sess.id),
  h('span', { class: 'tag-issue' }, ` · ${issueTag(sess)}`),
];
/** `1-plan/2-ui-tree.tree.json` → its window, name and kind. */
function splitPane(path: string) {
  const [w = '', file = ''] = String(path).split('/');
  const m = PANE_FILE.exec(file);
  return { w, name: m ? m[2]! : file, kind: m ? (m[3] === 'tree.json' ? 'tree' : m[3]!) : '' };
}
function windowLabel(id: string) {
  const m = WINDOW_DIR.exec(String(id));
  return m ? `${m[1]} ${m[2]}` : String(id);
}
function paneLabel(path: string) {
  const { w, name, kind } = splitPane(path);
  return `${windowLabel(w)} › ${name} · ${kind}`;
}
/** How close to its end a scroller counts as at the bottom (and keeps following). */
const NEAR_BOTTOM_PX = 24;
const nearBottom = (el: Element) =>
  el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
const inTextField = (el: EventTarget | null) =>
  !!(el as Partial<Element> | null)?.closest?.(
    'textarea, select, [contenteditable=""], [contenteditable="true"], ' +
      'input:not([type=radio]):not([type=checkbox]):not([type=button]):not([type=submit])',
  );

/** localStorage, which a private window or blocked storage may refuse. */
const store = {
  /** The value kept at `key` when `guard` holds; undefined when none is kept, or one not in that shape. */
  get<T>(key: string, guard: Guard<T>): T | undefined {
    try {
      const raw = localStorage.getItem(`tree-web:${key}`);
      const value: unknown = raw === null ? undefined : JSON.parse(raw);
      return guard(value) ? value : undefined;
    } catch {
      return undefined;
    }
  },
  set(key: string, value: unknown) {
    try {
      localStorage.setItem(`tree-web:${key}`, JSON.stringify(value));
    } catch {
      // Not kept: the page still works, it only forgets.
    }
  },
  del(key: string) {
    try {
      localStorage.removeItem(`tree-web:${key}`);
    } catch {
      // Nothing was kept, or nothing can be: either way it is gone.
    }
  },
};

/**
 * One request per key at a time; a call while one runs asks for one more pass after it, so a burst
 * of SSE events costs at most two fetches.
 */
const flights = new Map<string, Flight>();
function single(key: string, fn: () => Promise<unknown>): Promise<void> {
  const running = flights.get(key);
  if (running) {
    running.again = true;
    return running.promise!;
  }
  const flight: Flight = { again: false, promise: null };
  flight.promise = (async () => {
    try {
      do {
        flight.again = false;
        await fn();
      } while (flight.again);
    } finally {
      flights.delete(key);
    }
  })();
  flights.set(key, flight);
  return flight.promise;
}

/** Keeps focus on the same keyed child while `render` replaces a container's children. */
function keepFocus(box: HTMLElement, render: () => void) {
  const active = document.activeElement;
  const key =
    active instanceof HTMLElement && box.contains(active) ? active.dataset.key : undefined;
  render();
  if (key !== undefined) $(`[data-key="${CSS.escape(key)}"]`, box)?.focus({ preventScroll: true });
}

/**
 * Updates a container's keyed children in place (focus and scroll survive), in `items` order; each
 * child is a `kind` (HTMLLIElement, …) that `create` made.
 */
function reconcile<T, E extends HTMLElement>(
  box: HTMLElement,
  kind: abstract new () => E,
  items: readonly T[],
  keyOf: (item: T) => string,
  create: (item: T) => E,
  update: (node: E, item: T) => void,
) {
  const keys = new Set<string | undefined>(items.map(keyOf));
  // The gone ones first, so the ones that stay never move: a move replays @starting-style.
  for (const n of [...box.children])
    if (!(n instanceof kind && keys.has(n.dataset.key))) n.remove();
  const old = new Map<string | undefined, E>();
  for (const n of box.children) if (n instanceof kind) old.set(n.dataset.key, n);
  items.forEach((item, i) => {
    const key = keyOf(item);
    let node = old.get(key);
    if (node) old.delete(key);
    else {
      node = create(item);
      node.dataset.key = key;
    }
    update(node, item);
    if (box.children[i] !== node) box.insertBefore(node, box.children[i] ?? null);
  });
}

/** Puts `nodes` in `box` in order; the ones already there never move (their animations go on). */
function arrange(box: Element, nodes: readonly Element[]) {
  const want = new Set(nodes);
  for (const n of [...box.children]) if (!want.has(n)) n.remove();
  nodes.forEach((n, i) => {
    if (box.children[i] !== n) box.insertBefore(n, box.children[i] ?? null);
  });
}

// ---- the API ------------------------------------------------------------------------------------

/** A caught error's message (what was thrown, as text, when it is not an Error). */
const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));
const sPath = (s: string) => `/api/s/${enc(s)}`;
/** A tag of page.html the server fills in (`PAGE_META`), '' when it did not. */
const pageMeta = (name: string) =>
  document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content ?? '';

/** The profile the server runs in (work or personal), named in the bar and the tab's title. */
const PAGE_PROFILE = pageMeta(PAGE_META.PROFILE);
const isJira = isShape<Jira>({ base: isString, keys: arrayOf(isString) });
/** The profile's Jira links, null when none are set: then a Jira key stays plain text. */
const PAGE_JIRA = ((): Jira | null => {
  const text = pageMeta(PAGE_META.JIRA);
  const value: unknown = text === '' ? null : JSON.parse(text);
  return isJira(value) ? value : null;
})();
/** URLs, cross-project and bare issue (#n) and MR (!n) refs, Jira keys, and commit-like hex. */
const LINKABLE = new RegExp(
  [
    String.raw`(?<url>https?:\/\/[^\s<>"'\x60]+)`,
    String.raw`(?<xref>\b[a-z0-9][a-z0-9-]*[#!]\d+\b)`,
    BARE_REF,
    ...(PAGE_JIRA ? [`(?<jira>${jiraPattern(PAGE_JIRA)})`] : []),
    String.raw`(?<sha>\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b)`,
  ].join('|'),
  'g',
);
/** `?a=1&b=2` from the params that are set, or ''. */
function query(params: Readonly<Record<string, string | number | null | undefined>>) {
  const q = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) q.set(key, String(value));
  }
  const text = String(q);
  return text ? `?${text}` : '';
}
/** GET changes: the list (no `path`), or one file's hunks. */
function getChanges(s: string, params: FileChangesQuery): Promise<FileChanges>;
function getChanges(s: string, params?: { base?: 'mr' }): Promise<ChangesList>;
function getChanges(
  s: string,
  params: FileChangesQuery | { base?: 'mr' } = {},
): Promise<FileChanges | ChangesList> {
  const url = `${sPath(s)}/changes${query({ ...params })}`;
  return 'path' in params ? call(url, isFileChanges) : call(url, isChangesList);
}
const isKilled = isShape<Awaited<ReturnType<Api['kill']>>>({
  ok: isLiteral(true),
  killed: isKeyOf<'window' | 'pane'>({ window: true, pane: true }),
  path: isString,
});
const isPairedDevice = isShape<PairedDevice>({
  id: isString,
  name: isString,
  created: isString,
  last_seen: isString,
});
const isPhoneState = isShape<PhoneState>({
  host: isString,
  lan: orNull(isNumber),
  setup: orNull(isNumber),
  error: opt(isString),
  pairing: orNull(isShape<NonNullable<PhoneState['pairing']>>({ expires: isString })),
  devices: arrayOf(isPairedDevice),
});
const isPairStart = isShape<PairStart>({
  host: isString,
  lan_port: isNumber,
  setup_port: isNumber,
  code: isString,
  pair_url: isString,
  setup_url: isString,
  fingerprint: isString,
  expires: isString,
  qr: isShape<PairStart['qr']>({ setup: isString, pair: isString }),
});
const isPairCancelled = isShape<Awaited<ReturnType<Api['cancelPair']>>>({
  dropped: isBoolean,
  lan: orNull(isNumber),
  setup: orNull(isNumber),
});
const isRevoked = isShape<Awaited<ReturnType<Api['revoke']>>>({
  revoked: isString,
  name: isString,
  devices: isNumber,
});
const isStoreSet = isShape<StoreSet>({
  ok: isLiteral(true),
  store: isShape<StoreSet['store']>({ note: opt(isString) }),
});
const isStoreState = isShape<StoreState>({
  url: orNull(isString),
  set: opt(isString),
  by: opt(isString),
  last: opt(orNull(isShape({ commit: isString, at: isString, subject: isString }))),
  ahead: opt(isNumber),
});
const isSessionStore = isShape<SessionStore>({
  store: orNull(isString),
  repos: arrayOf(
    isShape<RepoState>({
      name: isString,
      branch: orNull(isString),
      ahead: isNumber,
      dirty: isNumber,
      missing: opt(isLiteral(true)),
    }),
  ),
});
const api: Api = {
  sessions: () => call('/api/sessions', arrayOf(isSessionInfo)),
  windows: (s) => call(`${sPath(s)}/windows`, arrayOf(isWindowInfo)),
  // A log is read from a byte offset; `gen` (of the last read) makes the server start over at 0 when
  // the step ran again since (a new file), however long the new log already is.
  pane: (s, path, from, gen) =>
    call(`${sPath(s)}/w/${path.split('/').map(enc).join('/')}${query({ from, gen })}`, isPaneView),
  // The changed files (base HEAD: the watcher's list, `mr`: from git), or one file's hunks.
  changes: getChanges,
  // Why that list is empty: a sentence on each repo with nothing in it.
  whyEmpty: (s, base) =>
    call(
      `${sPath(s)}/changes${query({ base, why: 1 })}`,
      isShape<{ notes: RepoNote[] }>({ notes: arrayOf(isRepoNote) }),
    ),
  chat: (s, from) => call(`${sPath(s)}/chat?from=${from}`, isChatSlice),
  // Which of these hex strings are commits of the session's repos: {sha: {repo, sha}}.
  commits: (s, shas) =>
    call(
      `${sPath(s)}/commits?q=${shas.map(enc).join(',')}`,
      recordOf(isShape<ShaHit>({ repo: isString, sha: isString })),
    ),
  runs: (s) => call(`${sPath(s)}/runs`, arrayOf(isRun)),
  run: (s, id) => call(`${sPath(s)}/runs/${enc(id)}`, isRun),
  // What waits on the user, in order; and what each option of one ❓ would redraw.
  pending: (s) => call(`${sPath(s)}/pending`, isPendingList),
  preview: (s, pane, q) =>
    call(`${sPath(s)}/pending/preview${query({ pane, q })}`, isPendingPreview),
  event: (s, body) => post(`${sPath(s)}/event`, isEventResult, body),
  // Approvals: the request (no challenge in it), its passkey options, the answer; the passkey.
  ask: (s, id) => call(`${sPath(s)}/asks/${enc(id)}`, isAskView),
  askChallenge: (s, id, shown) =>
    post(`${sPath(s)}/asks/${enc(id)}/challenge`, isAskChallenge, { shown }),
  answer: (s, id, body) => post(`${sPath(s)}/asks/${enc(id)}/answer`, isAnswered, body),
  passkey: (s) => call(`${sPath(s)}/passkey`, isPasskeyStatus),
  passkeyChallenge: (s) => post(`${sPath(s)}/passkey/challenge`, isPasskeyOptions, {}),
  passkeyRegister: (s, body) => post(`${sPath(s)}/passkey/register`, isPasskeyStatus, body),
  // ^B x and ^B &: a pane (`w/p`) or a window (`w`), after the dialog's Yes.
  kill: (s, path) => post(`${sPath(s)}/kill/${path.split('/').map(enc).join('/')}`, isKilled, {}),
  // ^B s, x: closes a session (its watch ends), after the dialog's Yes; saved first with `save`.
  close: (s, save = false) =>
    post(
      `${sPath(s)}/close`,
      both(
        isShape<Pick<Closed, 'ok' | 'save'>>({
          ok: isLiteral(true),
          save: opt(isShape({ run: isString, url: isString })),
        }),
        isPartial(chatEntryFields),
      ),
      save ? { save: true } : {},
    ),
  // The guard's judge: off signs a challenge made for it with the passkey; on needs nothing.
  guardChallenge: (s) => post(`${sPath(s)}/guard/challenge`, isAskChallenge, {}),
  guard: (s, body) =>
    post(
      `${sPath(s)}/guard`,
      isShape<{ ok: true; guard: SessionGuard }>({ ok: isLiteral(true), guard: isSessionGuard }),
      body,
    ),
  phone: () => call('/api/phone', isPhoneState),
  // Pair a phone: this computer's passkey agrees to it, once one is set up (`sign` is null before).
  pairChallenge: () =>
    post('/api/phone/pair/challenge', isShape({ sign: orNull(isAskChallenge) }), {}),
  pair: (body) => post('/api/phone/pair', isPairStart, body),
  // Pair a phone closed with this code unused: dropped, unless a newer one (tw pair) replaced it.
  cancelPair: (code) => post('/api/phone/pair/cancel', isPairCancelled, { code }),
  revoke: (id) => post(`/api/phone/devices/${enc(id)}/revoke`, isRevoked, {}),
  // The store: setting it signs a challenge made for that URL with the passkey.
  store: () => call('/api/store', isStoreState),
  // The close prompt's: whether a store is set, and what a save of this session would leave behind.
  sessionStore: (s) => call(`${sPath(s)}/store`, isSessionStore),
  storeChallenge: (url) => post('/api/store/challenge', isAskChallenge, { url }),
  setStore: (body) => post('/api/store', isStoreSet, body),
};

// ---- state --------------------------------------------------------------------------------------

const state: PageState = {
  gen: 0, // bumped per session open; stale fetches compare it and stop
  sessions: [],
  s: null,
  windows: [],
  w: null,
  activity: new Set(),
  levels: new Map(), // window id → the level of its last run that ended while you were elsewhere
  shas: new Map(), // hex seen in text → {repo, sha} when a session repo has that commit, else null
  windowEls: new Map(), // window id → its .panes element, kept after the first visit
  panes: new Map(), // pane path → pane record
  active: null, // the active pane: ^B o, ^B z, and the one shown when narrow
  leftAt: new Map(), // pane path → when it was last left: ^B ; and a tie of ^B ← → ↑ ↓ take the latest
  numbers: false, // ^B q: the panes' numbers show, and typing one goes to that pane
  zoom: null, // null | 'window' (chat hidden) | a pane path (that pane alone, chat hidden)
  chatNext: 0,
  chatEntries: 0, // the chat lines read that are entries (all but Claude's acks): the unread unit
  chatBatch: 0, // bumped per slice of chat lines read
  msgs: new Map(), // your line's id → its status row (see "message status")
  runs: new Map(),
  asks: new Map(), // ask id → {record, li} (approvals Claude asked for)
  pending: freshPending(), // what waits on you: the bell's count and Waiting on you's items
  cards: new Map(), // run id → its timeline entry
  openCards: new Set(),
  quote: null,
  conn: 'connecting',
  lastEvent: 0,
  armed: false,
  unseen: 0, // chat activity while the chat is out of sight
  chatLoaded: false, // the session's chat has been read once (only then is it "seen")
  chatOpen: false, // narrow: the timeline is open above the composer
  composer: 'idle',
  ch: freshChanges(), // window 9 (see "changes window")
};

const current = () => state.sessions.find((x) => x.id === state.s) ?? null;
const windowInfo = (w: string | null) => state.windows.find((x) => x.id === w) ?? null;
const panesIn = (w: string) => [...state.panes.values()].filter((p) => p.w === w);

// ---- session bar --------------------------------------------------------------------------------

function renderBar() {
  const sess = current();
  fill(
    $('#sess-label')!,
    sess ? sessionTagParts(sess) : state.sessions.length ? 'No session' : 'No sessions',
  );
  const title = $('#title')!;
  title.textContent = sess?.title ?? '';
  title.title = sess?.title ?? '';
  $('#repos')!.replaceChildren(...(sess?.repos ?? []).map(repoLink));
  bell.hidden = !sess;
  const profile = $('#profile')!;
  profile.textContent = PAGE_PROFILE;
  profile.hidden = !PAGE_PROFILE;
  document.title = [sess ? sessionTag(sess) : '', 'tree web', PAGE_PROFILE]
    .filter((part) => part)
    .join(' · ');
  const seen = store.get('seen', recordOf(isNumber)) ?? {};
  $('#trigger-dot')!.hidden = !state.sessions.some(
    (x) => x.id !== state.s && entriesOf(x) > (seen[x.id] ?? 0),
  );
  renderGuard(sess);
  renderUnwatched();
}

/**
 * A session's chat entries (the server's count of its lines without Claude's acks, which only
 * change the status under a message): what "seen" counts, so an ack is never unread.
 */
const entriesOf = (sess: SessionInfo) => Number(sess?.entries ?? sess?.chat) || 0;

function repoLink(repo: Repo) {
  const label = `${repo.name}@${sha7(repo.sha)}`;
  const href = repo.web ? safeHttp(repoUrl(repo, 'commit', repo.sha)) : null;
  const link = href
    ? h(
        'a',
        {
          class: 'repo-link',
          href,
          target: '_blank',
          rel: NEW_TAB_REL,
          title: `${repo.name} at ${repo.sha}, on ${wordsOf(repo).host}`,
        },
        label,
        h('span', { 'aria-hidden': 'true' }, ' ↗'),
      )
    : h('span', {}, label);
  const unpushed =
    repo.on_remote === false
      ? h(
          'span',
          {
            class: 'unpushed',
            title: `No remote branch has this commit yet: its ${wordsOf(repo).host} links 404 until it is pushed.`,
          },
          'not pushed',
        )
      : null;
  return h('span', { class: 'repo' }, link, unpushed);
}

function setConn(next: ConnState) {
  if (state.conn === next) return;
  state.conn = next;
  const box = $('#conn')!;
  box.dataset.state = next;
  $('.conn-dot', box)!.textContent =
    ({ live: '●', stopped: '○' } as Partial<Record<ConnState, string>>)[next] ?? '◌';
  $('.conn-text', box)!.textContent =
    (
      { live: 'live', reconnecting: 'reconnecting', stopped: 'server stopped' } as Partial<
        Record<ConnState, string>
      >
    )[next] ?? 'connecting';
  renderComposer();
}

function touchConnTime() {
  const t = $<HTMLTimeElement>('.conn-time')!;
  const now = new Date();
  t.textContent = clock(now);
  t.dateTime = now.toISOString();
  t.title = `Last update from the server at ${now.toLocaleTimeString()}`;
}

// ---- sessions popover ---------------------------------------------------------------------------

const sessPop = $('#sessions')!;
const keysPop = $('#keys')!;
/** The list in the sessions popover (^B s, ^B w). */
const SESS_LIST = '#sess-list';

const PX_PER_REM = 16;
const POP_GAP_PX = 6; // between a popover and its trigger
const POP_MARGIN_PX = 12; // kept clear at the viewport's sides
/** The popovers' widths: the sessions list, the keys. */
const SESS_POP_REM = 26;
const KEYS_POP_REM = 21;

/** Puts a popover under its trigger (top layer, fixed), with its transform origin at the trigger. */
function place(pop: HTMLElement, trigger: HTMLElement, align: 'start' | 'end', widthRem: number) {
  const r = trigger.getBoundingClientRect();
  const width = Math.min(widthRem * PX_PER_REM, innerWidth - 2 * POP_MARGIN_PX);
  const left = Math.max(
    POP_MARGIN_PX,
    Math.min(align === 'end' ? r.right - width : r.left, innerWidth - width - POP_MARGIN_PX),
  );
  pop.style.width = `${width}px`;
  pop.style.left = `${left}px`;
  pop.style.top = `${r.bottom + POP_GAP_PX}px`;
  pop.style.transformOrigin = `${Math.round(r.left + r.width / 2 - left)}px top`;
}

// ^B w (the list's popover gets `data-tree`): each session with its windows under it, as tmux's
// choose-tree; the other sessions' windows are fetched as it opens. ^B s: the sessions alone. A
// session's row starts with its id and its issue (`sessionTag`), a window's with its number. Every
// row shows its key, (0) to (9) then (a) to (z) but x, as there: that key picks it. x closes the
// highlighted session or kills the highlighted window, through ^B &'s prompt (killFromList).
const ROW_KEYS = `0123456789${'abcdefghijklmnopqrstuvwyz'}`;
const treeWindows = new Map<string, WindowInfo[]>(); // another session's id → its windows, for ^B w
let treeGen = 0;

function chooseTree(tree: boolean) {
  sessPop.toggleAttribute('data-tree', tree);
  if (tree) loadTreeWindows();
  if (!sessPop.matches(POPOVER_OPEN)) sessPop.showPopover();
  else {
    renderSessionList();
    focusChoice();
  }
}

async function loadTreeWindows() {
  const gen = ++treeGen;
  const others = state.sessions.filter((x) => x.id !== state.s);
  const lists = await Promise.all(others.map((x) => api.windows(x.id).catch(() => [])));
  if (gen !== treeGen) return;
  others.forEach((x, i) => treeWindows.set(x.id, lists[i]!));
  if (sessPop.matches(POPOVER_OPEN) && sessPop.hasAttribute('data-tree')) {
    keepFocus($(SESS_LIST)!, renderSessionList);
  }
}

/** On open: this window's row (^B w), else this session's. */
const focusChoice = () =>
  (
    $('.win[aria-current="true"]', sessPop) ??
    $('.sess[aria-current="true"]', sessPop) ??
    $('.sess', sessPop)
  )?.focus();

/** A window row of ^B w: that window, in its session. */
function goToWindow(s: string, w: WindowInfo) {
  sessPop.hidePopover();
  if (s !== state.s) return openSession(s, { history: 'push', w: w.n });
  showWindow(w.id);
}

function renderSessionList() {
  const seen = store.get('seen', recordOf(isNumber)) ?? {};
  const list = $(SESS_LIST)!;
  if (!state.sessions.length) {
    list.replaceChildren(
      h('li', {}, h('p', { class: 'sess-empty' }, 'No sessions on this server yet.')),
    );
    return;
  }
  const tree = sessPop.hasAttribute('data-tree');
  const rows: HTMLLIElement[] = [];
  const row = (attrs: Attrs<HTMLButtonElement>, ...kids: Kids) => {
    const key = ROW_KEYS[rows.length] ?? null;
    rows.push(
      h(
        'li',
        {},
        h(
          'button',
          { type: 'button', ...attrs, 'aria-keyshortcuts': key },
          h('span', { class: 'sess-n', 'aria-hidden': 'true' }, key ? `(${key})` : ''),
          ...kids,
        ),
      ),
    );
  };
  for (const sess of state.sessions) {
    const unread = sess.id === state.s ? 0 : Math.max(0, entriesOf(sess) - (seen[sess.id] ?? 0));
    // This session's count is the bell's (fresher); the others' come with the list.
    const waiting =
      sess.id === state.s && state.pending.loaded ? state.pending.count : Number(sess.pending) || 0;
    row(
      {
        class: 'sess press-wide press',
        'data-s': sess.id,
        'data-key': sess.id,
        'aria-current': sess.id === state.s ? 'true' : null,
        onclick: () => {
          sessPop.hidePopover();
          if (sess.id !== state.s) openSession(sess.id, { history: 'push' });
        },
      },
      h('span', { class: 'sess-tag' }, sessionTagParts(sess)),
      h('span', { class: 'sess-name', title: sess.title }, sess.title ?? sess.id),
      waiting || unread
        ? h(
            'span',
            { class: 'sess-counts' },
            waiting
              ? h(
                  'span',
                  { class: 'sess-wait', title: `${waiting} waiting on you` },
                  bellIcon(),
                  String(waiting),
                  h('span', { class: 'sr' }, ' waiting on you,'),
                )
              : null,
            unread
              ? h(
                  'span',
                  { class: 'badge', title: `${plural(unread, 'new chat entry')}` },
                  String(unread),
                )
              : null,
          )
        : null,
      h(
        'span',
        { class: 'sess-repos' },
        (sess.repos ?? []).map((r) => `${r.name}@${sha7(r.sha)}`).join('  '),
      ),
      h(
        'time',
        {
          class: 'sess-last',
          datetime: sess.last,
          title: new Date(sess.last).toLocaleString(),
        },
        ago(sess.last),
      ),
    );
    if (!tree) continue;
    const wins = sess.id === state.s ? state.windows : (treeWindows.get(sess.id) ?? []);
    wins.forEach((w, i) =>
      row(
        {
          class: 'sess win press-wide press',
          'data-s': sess.id,
          'data-w': w.id,
          'data-key': `${sess.id}/${w.id}`,
          'aria-current': sess.id === state.s && w.id === state.w ? 'true' : null,
          onclick: () => goToWindow(sess.id, w),
        },
        h(
          'span',
          { class: 'sess-tag' },
          `${i === wins.length - 1 ? '└─>' : '├─>'}${w.n < 0 ? '' : ` ${w.n}:`}`,
        ),
        h('span', { class: 'sess-name' }, w.name),
      ),
    );
  }
  list.replaceChildren(...rows);
}

sessPop.addEventListener('beforetoggle', (e) => {
  const open = e.newState === 'open';
  $('#trigger')!.setAttribute(ARIA.EXPANDED, String(open));
  if (!open) return;
  place(sessPop, $('#trigger')!, 'start', SESS_POP_REM);
  renderSessionList();
  scheduleSessions(0);
});
sessPop.addEventListener('toggle', (e) => {
  if (e.newState === 'open') focusChoice();
  else sessPop.removeAttribute('data-tree');
});
// ↑ ↓ Home End move the highlight at once (keyboard moves never animate). From no row, ↓ takes the
// first and ↑ the last. While the keys drive the list, the row under the pointer is not lit. A
// row's key, (0) to (z), picks it.
sessPop.addEventListener('keydown', (e) => {
  const rows = $$('.sess', sessPop);
  if (!rows.length) return;
  const row = document.activeElement?.closest?.<HTMLElement>('.sess');
  if (e.key === 'x' && !e.ctrlKey && !e.altKey && !e.metaKey) {
    e.preventDefault();
    if (row) killFromList(row.dataset.s!, row.dataset.w);
    return;
  }
  const k =
    e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey ? ROW_KEYS.indexOf(e.key) : -1;
  if (k >= 0) {
    e.preventDefault();
    rows[k]?.click();
    return;
  }
  const active = document.activeElement;
  const i = active instanceof HTMLElement ? rows.indexOf(active) : -1;
  let j: number | null = null;
  if (e.key === 'ArrowDown') j = i < 0 ? 0 : (i + 1) % rows.length;
  else if (e.key === 'ArrowUp') j = i < 0 ? rows.length - 1 : (i - 1 + rows.length) % rows.length;
  else if (e.key === 'Home') j = 0;
  else if (e.key === 'End') j = rows.length - 1;
  if (j === null) return;
  e.preventDefault();
  $(SESS_LIST)!.setAttribute('data-keys', '');
  rows[j]!.focus();
});
$(SESS_LIST)!.addEventListener('pointermove', () => $(SESS_LIST)!.removeAttribute('data-keys'));
keysPop.addEventListener('beforetoggle', (e) => {
  if (e.newState !== 'open') return;
  place(keysPop, $('#keys-btn')!.offsetParent ? $('#keys-btn')! : $('#conn')!, 'end', KEYS_POP_REM);
  renderPasskeyRow();
  openKeysStore();
  openKeysDevices();
});

/** In the keys popover: whether approvals have a passkey yet, and the way to set one up now. */
async function renderPasskeyRow() {
  const row = $('#passkey-row')!;
  if (!state.s) return;
  let status: PasskeyStatus;
  try {
    status = await api.passkey(state.s);
  } catch (err) {
    noteFetchError(err);
    return;
  }
  if (status.registered) {
    fill(
      row,
      `✓ A passkey is set up (${new Date(status.created!).toLocaleDateString()}). Claude asks here before a push, a merge or pull request, a comment or closing an issue.`,
    );
    return;
  }
  const note = h('span', { class: 'ask-status', role: 'status' });
  fill(
    row,
    onLocalhost()
      ? h(
          'button',
          {
            type: 'button',
            class: 'btn press',
            onclick: (ev) =>
              setUpPasskey(ev.currentTarget, note, null).then(
                (ok): unknown => ok && renderPasskeyRow(),
              ),
          },
          'Set up Touch ID for approvals',
        )
      : h(
          'a',
          { class: 'btn press', href: localhostUrl() },
          'Open on localhost to set up Touch ID',
        ),
    ' ',
    note,
  );
}

// ---- the guard's judge ------------------------------------------------------------------
// Every text into and out of Claude passes the guard; its LLM judge is the slow, costly step. The
// switch under ^B ? turns it off for this session with the passkey (the same check as an approval)
// and on again without one; while it is off, the bar shows "guard off", which opens the switch.
// Redaction and code's holds run either way. session.json `guard` is the truth: the bar and the
// switch follow it on every sessions read, so a `tw guard --on` in the terminal shows here too.

/** The classes of a fold, and of its words, as a held line's. */
const HELD_FOLD = 'pin held-fold';
const HELD_NOTE = 'held-note';
const guardBadge = $<HTMLButtonElement>('#guard-badge')!;
const guardSwitch = $<HTMLButtonElement>('#guard-switch')!;
const guardStatus = $('#guard-status')!;

/** The bar's "guard off" badge and the switch, as session `sess` has its judge now. */
function renderGuard(sess: SessionInfo | null) {
  const g = sess?.guard;
  const off = g?.mode === GUARD_MODE.OFF;
  const since = g ? `since ${clock(g.at)}` : '';
  guardBadge.hidden = !off;
  guardBadge.title = off
    ? `The guard’s LLM judge is off in this session ${since}: redaction and code’s holds still run. Turn it on under The guard (^B ?).`
    : '';
  guardSwitch.setAttribute(ARIA.CHECKED, String(!off));
  guardSwitch.disabled = !sess;
  $('#guard-note')!.textContent = off
    ? `Off ${since}, with your passkey: texts pass on redaction and code’s holds alone. On needs no passkey.`
    : 'An LLM judge reads every text into and out of Claude in this session. Off needs your passkey; redaction and code’s holds stay.';
}

/**
 * The switch: off signs a challenge the server made for this session with this Mac's passkey (Touch
 * ID), on needs none. Once the server says so, the sessions are read again, and the bar follows.
 */
async function toggleGuard() {
  const s = state.s;
  if (!s || guardSwitch.getAttribute(ARIA.BUSY)) return;
  const on = current()?.guard?.mode !== GUARD_MODE.OFF;
  guardSwitch.setAttribute(ARIA.BUSY, 'true');
  guardStatus.classList.remove('is-error');
  guardStatus.textContent = '';
  try {
    if (on) await guardOff(s);
    else await api.guard(s, { mode: GUARD_MODE.ON });
    guardStatus.textContent = '';
  } catch (err) {
    guardStatus.classList.add('is-error');
    guardStatus.textContent = webauthnError(err);
  } finally {
    guardSwitch.removeAttribute(ARIA.BUSY);
    await refreshSessions();
  }
}

/** The judge off: this Mac's passkey signs the server's challenge for it. Throws why not. */
async function guardOff(s: string) {
  if (!onLocalhost())
    throw new Error(
      'A passkey works on localhost only: open this page on localhost to turn it off.',
    );
  if (!(await api.passkey(s)).registered)
    throw new Error('Turning the judge off needs your passkey: set up Touch ID under Approvals.');
  guardStatus.textContent = WAITING_FOR_TOUCH_ID;
  const options = await api.guardChallenge(s);
  const assertion = await signWithPasskey(options);
  guardStatus.textContent = 'Checking…';
  await api.guard(s, { mode: GUARD_MODE.OFF, challenge: options.challenge, assertion });
}

guardSwitch.addEventListener('click', () => void toggleGuard());
function openGuard() {
  if (!keysPop.matches(POPOVER_OPEN)) keysPop.showPopover();
  guardSwitch.focus();
}
guardBadge.addEventListener('click', openGuard);

// ---- ^B ?'s Store ---------------------------------------------------------------------------
// The private git repo a session is saved to when it closes (`tw save`), read from GET /api/store each
// time ^B ? opens. Set or Change opens a URL field; setting it signs a challenge the server made for
// that very URL with this Mac's passkey, as the guard's switch does. The server refuses a public repo
// (when the challenge is made, and again before anything is written), then clones it; what it notes
// (a clone in full, a protected branch the user can't push to) follows the ✓.

const storeNote = $('#store-note')!;
const storeEdit = $<HTMLButtonElement>('#store-edit')!;
const storeForm = $<HTMLFormElement>('#store-form')!;
const storeField = $<HTMLInputElement>('#store-url')!;
const storeSet = $<HTMLButtonElement>('#store-set')!;
const storeStatus = $('#store-status')!;
let storeNow: StoreState | null = null;

/** Opening ^B ?: the field closed, no status left from last time, the store read again. */
function openKeysStore() {
  showStoreForm(false);
  storeStatus.classList.remove('is-error');
  storeStatus.textContent = '';
  void loadStore();
}

async function loadStore() {
  try {
    storeNow = await api.store();
  } catch (err) {
    noteFetchError(err);
    return;
  }
  renderStore();
}

/** The note: the URL, who set it and when, the last save and any commits not pushed; or none set. */
function renderStore() {
  const st = storeNow;
  if (!st) return;
  storeEdit.textContent = st.url ? 'Change…' : 'Set…';
  if (!st.url) {
    storeNote.textContent =
      'No store set. Closing a session can save it to a private git repo you choose, to go on with it on another machine.';
    return;
  }
  const when = st.set ? ` on ${new Date(st.set).toLocaleDateString()}` : '';
  const by = st.by === 'page' ? 'here' : 'in the terminal';
  const last = st.last
    ? `Last save: ${st.last.subject.replace(/^save /, '')}, ${new Date(st.last.at).toLocaleString()}.`
    : 'No save yet.';
  const ahead = st.ahead ? ` ${plural(st.ahead, 'commit')} not pushed yet.` : '';
  fill(storeNote, 'Saves go to ', h('code', {}, st.url), ` (set ${by}${when}). ${last}${ahead}`);
}

function showStoreForm(open: boolean) {
  storeForm.hidden = !open;
  storeEdit.setAttribute(ARIA.EXPANDED, String(open));
  if (!open) return;
  storeField.value = storeNow?.url ?? '';
  storeField.focus();
  storeField.select();
}

/** Set: the passkey signs the server's challenge for the URL typed; the note is read again after. */
async function setStoreUrl() {
  const url = storeField.value.trim();
  if (!url || storeSet.getAttribute(ARIA.BUSY)) return;
  storeSet.setAttribute(ARIA.BUSY, 'true');
  storeStatus.classList.remove('is-error');
  try {
    if (!onLocalhost())
      throw new Error('A passkey works on localhost only: open this page on localhost to set it.');
    storeStatus.textContent = 'Checking the repo…';
    const options = await api.storeChallenge(url);
    storeStatus.textContent = WAITING_FOR_TOUCH_ID;
    const assertion = await signWithPasskey(options);
    storeStatus.textContent = 'Cloning…';
    const { note } = (await api.setStore({ url, challenge: options.challenge, assertion })).store;
    storeStatus.textContent = `✓ Set: closing a session can save it there.${note ? ` Note: ${note}.` : ''}`;
    showStoreForm(false);
    storeEdit.focus();
    await loadStore();
  } catch (err) {
    storeStatus.classList.add('is-error');
    const why = webauthnError(err);
    storeStatus.textContent = /set up a passkey first/.test(why)
      ? 'Setting the store needs your passkey: set up Touch ID under Approvals.'
      : why;
  } finally {
    storeSet.removeAttribute(ARIA.BUSY);
  }
}

storeEdit.addEventListener('click', () => showStoreForm(storeForm.hidden));
$('#store-cancel')!.addEventListener('click', () => {
  showStoreForm(false);
  storeEdit.focus();
});
storeForm.addEventListener('submit', (e) => {
  e.preventDefault();
  void setStoreUrl();
});

/** A burst of fs events costs one sessions fetch. */
const SESSIONS_DEBOUNCE_MS = 250;
let sessionsTimer: number | undefined;
function scheduleSessions(ms = SESSIONS_DEBOUNCE_MS) {
  clearTimeout(sessionsTimer);
  sessionsTimer = setTimeout(refreshSessions, ms);
}
async function refreshSessions() {
  let list: SessionInfo[];
  try {
    list = await api.sessions();
  } catch (err) {
    noteFetchError(err);
    return;
  }
  state.sessions = list;
  renderBar();
  renderRunButtons();
  if (sessPop.matches(POPOVER_OPEN)) keepFocus($(SESS_LIST)!, renderSessionList);
  if (!state.s && list.length) openSession(latestSession()!.id, { history: 'replace' });
  else if (state.s && !current()) {
    // The session shown was closed (^B s x here, or Claude, or another page): its windows, changes
    // and chat go with it, and as tmux the latest session shows, or the page says none is left
    // (openSession drops the closed session's ?s=).
    openSession(latestSession()?.id ?? null, { history: 'replace' });
  }
}
const latestSession = () =>
  [...state.sessions].sort((a, b) => String(b.last).localeCompare(String(a.last)))[0] ?? null;

function stepSession(delta: number) {
  if (!state.sessions.length) return;
  const i = state.sessions.findIndex((x) => x.id === state.s);
  const next = state.sessions[(i + delta + state.sessions.length) % state.sessions.length];
  if (next && next.id !== state.s) openSession(next.id, { history: 'push' });
}

// ---- opening a session --------------------------------------------------------------------------

function writeUrl(mode: 'push' | 'replace') {
  const params = new URLSearchParams();
  if (state.s) params.set('s', state.s);
  const w = windowInfo(state.w);
  if (w) params.set('w', w.n < 0 ? w.id : String(w.n));
  const query = params.size ? `?${params}` : '';
  const next = `${location.pathname}${query}`;
  if (next === `${location.pathname}${location.search}`) return;
  history[mode === 'push' ? 'pushState' : 'replaceState'](null, '', next);
}

function resetSession() {
  if (chatVisible()) markSeen(); // the session being left, with its own entry count
  state.gen += 1;
  for (const el of state.windowEls.values()) el.remove();
  state.windowEls.clear();
  state.panes.clear();
  Object.assign(state, {
    s: null,
    chatLoaded: false,
    windows: [],
    w: null,
    active: null,
    zoom: null,
    chatNext: 0,
    chatEntries: 0,
    quote: null,
    unseen: 0,
    pending: freshPending(),
  });
  resetWaiting();
  state.msgs.clear();
  state.leftAt.clear(); // pane paths repeat across sessions
  state.activity.clear();
  state.levels.clear();
  state.shas.clear();
  state.runs.clear();
  state.asks.clear();
  state.cards.clear();
  state.openCards.clear();
  $('#timeline')!.replaceChildren();
  $('#asks-bar')!.hidden = true;
  chatEmpty.hidden = false;
  resetChanges();
  $('#changes')!.hidden = true;
  $('#progress')!.hidden = true;
  $('#windows')!.hidden = false;
  renderQuote();
  renderTabs();
  renderPicker();
  applyZoom();
  renderBadges();
}

async function openSession(
  s: string | null,
  opts: { history?: 'push' | 'replace'; w?: string | number | null } = {},
) {
  resetSession();
  state.s = s;
  const gen = state.gen;
  renderBar();
  renderRunButtons();
  renderComposer();
  if (!current()) {
    // Not an open session: one that closed, or a closed or unknown one's ?s= on a fresh load or
    // back/forward. As when a session closes in front of you, the latest session shows, or
    // none, and the address drops this one.
    const latest = latestSession();
    if (latest) return openSession(latest.id, { history: 'replace' });
    state.s = null;
    writeUrl('replace');
    renderNoSession();
    return;
  }
  writeUrl(opts.history ?? 'push');
  showStageMessage(
    h('div', { class: 'skel', 'aria-label': 'Loading' }, h('i'), h('i'), h('i'), h('i')),
  );
  try {
    // current() found it: `s` is a session's id.
    const [windows, chat, runs] = await Promise.all([
      api.windows(s!),
      api.chat(s!, 0),
      api.runs(s!),
    ]);
    if (state.gen !== gen) return;
    state.windows = windows;
    for (const run of runs) state.runs.set(run.id, run);
    renderTabs(); // the windows a chain is writing to now
    state.chatNext = chat.next;
    state.chatLoaded = true;
    appendEntries(chat.entries, true);
    loadPending(); // the bell, on every window
    loadChanges(); // the session bar's summary needs it on every window
    showWindow(pickWindow(opts.w), { history: 'replace' });
  } catch (err) {
    if (state.gen !== gen) return;
    showStageMessage(
      quietBox('Could not load this session', [
        h('p', {}, errorMessage(err)),
        h(
          'button',
          {
            type: 'button',
            class: 'btn press',
            onclick: () => openSession(s, { history: 'replace' }),
          },
          'Try again',
        ),
      ]),
    );
    noteFetchError(err);
  }
}

function pickWindow(param: string | number | null | undefined) {
  const byN =
    param !== null && param !== undefined
      ? state.windows.find((w) => String(w.n) === String(param) || w.id === param)
      : null;
  const stored = windowInfo(store.get(`window:${state.s}`, isString) ?? null);
  const listed = state.windows.find((w) => w.items?.length);
  const first =
    listed ?? state.windows.find((w) => !w.virtual && w.panes.length) ?? state.windows[0];
  return (byN ?? stored ?? first)?.id ?? null;
}

function quietBox(title: string, kids: Kids) {
  return h('div', { class: 'quiet-box' }, h('h2', { class: 'quiet-h' }, title), ...kids);
}
function showStageMessage(node: Node) {
  const box = $('#stage-msg')!;
  box.replaceChildren(node);
  box.hidden = false;
  $('#windows')!.hidden = true;
  $('#changes')!.hidden = true;
  $('#progress')!.hidden = true;
}
function hideStageMessage() {
  $('#stage-msg')!.hidden = true;
}

/** `tw <args>` as a command that runs as it is in any terminal: there is no `tw` on its PATH. */
const twCommand = (args: string) => `${pageMeta(PAGE_META.CLI)} ${args}`;

function renderNoSession() {
  const command = `${twCommand('new-session fe-16')} \\\n  --issue frontend#16 --repo frontend=<path>`;
  showStageMessage(
    quietBox('No sessions yet', [
      h('p', {}, 'Start one from the terminal. It shows up here by itself:'),
      h('pre', {}, command),
    ]),
  );
}

// ---- window tabs --------------------------------------------------------------------------------

/** Each window a chain is writing to now (its running record's `pane`), with that run. */
function busyWindows() {
  const busy = new Map<string, Run>();
  for (const run of state.runs.values()) {
    const w = run.state === 'running' ? runWindow(run) : null;
    if (w) busy.set(w, run);
  }
  return busy;
}

/** Tabs, pane headers and the narrow picker show what is running and how the last runs ended. */
function renderBusy() {
  renderTabs();
  for (const p of state.panes.values()) renderPaneStatus(p);
  renderPicker();
  renderProgress();
}

function renderTabs() {
  const busy = busyWindows();
  reconcile(
    $('#tabs')!,
    HTMLButtonElement,
    state.windows,
    (w) => w.id,
    (w) =>
      h(
        'button',
        {
          type: 'button',
          role: 'tab',
          class: 'tab',
          'aria-controls': 'stage',
          onclick: () => showWindow(w.id),
        },
        h('span', { class: 'tab-n' }),
        h('span', { class: 'tab-name' }),
        h('span', { class: 'tab-count' }),
        h('span', { class: 'tab-panes', 'aria-hidden': 'true' }),
        h('span', { class: 'sr tab-panes-t' }),
        h('span', { class: 'sr tab-busy' }, ', running'),
        h(
          'span',
          { class: 'tab-dot' },
          h('span', { 'aria-hidden': 'true' }, '•'),
          h('span', { class: 'sr tab-dot-t' }, ', new activity'),
        ),
      ),
    (node, w) => {
      const selected = w.id === state.w;
      const run = busy.get(w.id);
      const level = state.levels.get(w.id);
      node.setAttribute(ARIA.SELECTED, String(selected));
      node.tabIndex = selected ? 0 : -1;
      node.toggleAttribute('data-busy', !!run);
      node.setAttribute(ARIA.BUSY, String(!!run));
      const key = w.n < 0 ? 't' : w.n <= MAX_DIGIT ? w.n : null;
      const keys = `${w.n < 0 ? 'Progress' : `Window ${w.n}`}${key === null ? '' : ` (^B ${key})`}`;
      node.title = run ? `${keys} · ${run.chain} running` : keys;
      $('.tab-n', node)!.textContent = w.n < 0 ? '' : String(w.n);
      $('.tab-n', node)!.hidden = w.n < 0;
      $('.tab-count', node)!.textContent = w.items?.length ? doneOf(w.items) : '';
      $('.tab-count', node)!.hidden = !w.items?.length;
      $('.tab-name', node)!.textContent = w.name;
      // Of one pane there is nothing to say; the windows the page draws itself have none.
      const panes = w.panes.length > 1 ? w.panes.length : 0;
      $('.tab-panes', node)!.textContent = panes ? `(${panes})` : '';
      $('.tab-panes', node)!.hidden = !panes;
      $('.tab-panes-t', node)!.textContent = panes ? `, ${panes} panes` : '';
      $('.tab-busy', node)!.hidden = !run;
      const dot = $('.tab-dot', node)!;
      dot.hidden = !state.activity.has(w.id);
      if (level) dot.dataset.level = level;
      else delete dot.dataset.level;
      $('.tab-dot-t', node)!.textContent = level
        ? `, last run ${LEVEL_WORD[level]}`
        : ', new activity';
    },
  );
  // The strip scrolls sideways when narrow (and beside window 9's base toggle): keep the current tab
  // in it.
  selectedInView($('#tabs')!);
}

/**
 * Scrolls a sideways strip (the window tabs; the pane picker, narrow) just enough to show its
 * selected item whole, edges measured to the fraction of a pixel. Only the strip moves, never the
 * page, and at once: a switch never animates. The strips' ResizeObserver calls it too, so a strip
 * made narrower (the browser, the base toggle beside the tabs) or shown (the picker) keeps it.
 */
function selectedInView(box: HTMLElement) {
  const item = $('[aria-selected="true"]', box);
  if (!item || !box.clientWidth) return;
  const left = box.getBoundingClientRect().left + box.clientLeft;
  const right = left + box.clientWidth;
  const r = item.getBoundingClientRect();
  if (r.left < left || r.width > box.clientWidth) box.scrollLeft -= Math.ceil(left - r.left);
  else if (r.right > right) box.scrollLeft += Math.ceil(r.right - right);
}

/** A dot on window `w`'s tab until you open it; `level`: a run there just ended so (the dot's colour). */
function markActivity(w: string, level?: Level | null) {
  if (w === state.w) return;
  const same = state.activity.has(w) && (!level || state.levels.get(w) === level);
  state.activity.add(w);
  if (level) state.levels.set(w, level);
  if (!same) renderTabs();
}

function showWindow(w: string | null, opts: { history?: 'push' | 'replace' } = {}) {
  if (!w || !windowInfo(w)) return;
  if (state.zoom && state.zoom !== 'window') state.zoom = null;
  state.w = w;
  state.activity.delete(w);
  state.levels.delete(w);
  store.set(`window:${state.s}`, w);
  writeUrl(opts.history ?? 'replace');
  hideStageMessage();
  const isChanges = w === CHANGES;
  $('#changes')!.hidden = !isChanges;
  $('#progress')!.hidden = w !== PROGRESS_ID;
  $('#windows')!.hidden = isDrawn(w);
  if (isChanges) renderChanges();
  else if (w === PROGRESS_ID) renderProgress();
  else syncPanes(w);
  renderBaseToggle();
  for (const [id, el] of state.windowEls) el.hidden = id !== w;
  if (!isDrawn(w)) layoutPanes(w); // now that it shows, at its real width
  ensureActive();
  renderTabs();
  renderPicker();
  applyZoom();
}

function stepWindow(delta: number) {
  if (!state.windows.length) return;
  const i = state.windows.findIndex((x) => x.id === state.w);
  showWindow(state.windows[(i + delta + state.windows.length) % state.windows.length]!.id);
}

const WINDOWS_DEBOUNCE_MS = 60;
let windowsTimer: number | undefined;
function scheduleWindows() {
  clearTimeout(windowsTimer);
  windowsTimer = setTimeout(loadWindows, WINDOWS_DEBOUNCE_MS);
}
function loadWindows() {
  const s = state.s;
  const gen = state.gen;
  if (!s) return Promise.resolve();
  return single(`${gen}:windows`, async () => {
    const windows = await api.windows(s);
    if (state.gen !== gen) return;
    const known = new Set(state.windows.map((w) => w.id));
    const was = windowInfo(state.w);
    state.windows = windows;
    renderProgress();
    // `runs` before the first run has the next free number, until a new window takes it.
    const moved = was?.virtual && !windowInfo(was.id) && windows.find((w) => w.name === was.name);
    if (moved) showWindow(moved.id);
    for (const w of windows) if (!known.has(w.id)) markActivity(w.id);
    for (const [id, el] of state.windowEls) {
      if (windowInfo(id)) syncPanes(id);
      else {
        for (const p of panesIn(id)) state.panes.delete(p.path);
        el.remove();
        state.windowEls.delete(id);
        store.del(sizesKey(id)); // its panes are gone, and their sizes with them
      }
    }
    renderTabs();
    if (state.w && !windowInfo(state.w)) {
      showStageMessage(
        quietBox(`Window ${windowLabel(state.w)} is gone`, [
          h(
            'p',
            {},
            'Claude or a page closed it, or the session was made again. Pick a window above.',
          ),
        ]),
      );
    } else if (isDrawn(state.w)) {
      // No panes: what the page draws there keeps itself current.
    } else if (state.w) {
      ensureActive();
      renderPicker();
      applyZoom();
    }
  }).catch(noteFetchError);
}

// ---- progress -----------------------------------------------------------------------------------
// The first window of every session, drawn from what the server has: the items of `tw progress` (they
// come with the window list), the runs, and what waits on you. Top first: what is being done now and
// for how long, whether something waits for you, what is next; then every item, and the last runs.

const NOTHING_RAN = 'Nothing has run yet.';
const RUNS_HERE = 'The log of each step shows here once it runs.';
/** The runs that are work on the project; the others (a tree drawn, a save) are cards in the chat. */
const WORK_CHAINS = new Set(['run', 'ladder', 'deploy']);
const ITEM_GLYPH = { [PROGRESS.TODO]: '○', [PROGRESS.DOING]: '●', [PROGRESS.DONE]: '✓' };

const doneOf = (items: ProgressItem[]) =>
  `${items.filter((x) => x.status === PROGRESS.DONE).length}/${items.length}`;
const agoEl = (iso: string) =>
  h('time', { datetime: iso, title: new Date(iso).toLocaleString(), 'data-ago': iso }, ago(iso));

/** A run's name: its step, or its chain. */
const runName = (run: Run) => (run.chain === 'run' && run.input?.step) || run.chain;

/** The last run of each step, of the ladders and of the deploys, the newest first. */
function lastRuns(): Run[] {
  const last = new Map<string, Run>();
  for (const run of [...state.runs.values()].sort((a, b) => (a.id < b.id ? -1 : 1)))
    if (WORK_CHAINS.has(run.chain)) last.set(`${run.chain} ${runName(run)}`, run);
  return [...last.values()].sort((a, b) => (a.id < b.id ? 1 : -1));
}

/** A run: its name opens its log, or its window. */
function runRow(run: Run) {
  const level = levelOf(run);
  const pane = runPane(run);
  const w = runWindow(run);
  const open = () => {
    showWindow(w);
    if (pane && state.panes.has(pane)) goToPane(pane);
  };
  const props = { type: 'button', class: LINK_BTN, 'data-key': `run:${run.id}`, onclick: open };
  return h(
    'li',
    { class: 'pg-row' },
    h(
      'span',
      { class: 'pg-run' },
      windowInfo(w) ? h('button', props, runName(run)) : runName(run),
      ...[level ? gist(run) : runningText(run.started)].flat(),
    ),
    level && run.ended ? h('span', { class: 'pg-when' }, agoEl(run.ended)) : null,
  );
}

function itemRow(x: ProgressItem) {
  const when =
    x.status === PROGRESS.DOING && x.started
      ? ['started ', agoEl(x.started)]
      : x.status === PROGRESS.DONE && x.ended
        ? ['done ', agoEl(x.ended)]
        : ['to do'];
  return h(
    'li',
    { class: 'pg-row', 'data-status': x.status },
    h('span', { class: 'pg-g', 'aria-hidden': 'true' }, ITEM_GLYPH[x.status]),
    h('span', { class: 'pg-item' }, x.item),
    h('span', { class: 'pg-when' }, ...when),
    x.note ? h('span', { class: 'pg-note' }, x.note) : null,
  );
}

/** What is being done now: the items `doing` and what runs, or why nothing is. */
function nowLines(items: ProgressItem[], running: Run[]): Node[] {
  const doing = items.filter((x) => x.status === PROGRESS.DOING);
  const now = [
    ...doing.map((x) =>
      h(
        'p',
        {},
        h('strong', {}, x.item),
        x.started ? h('span', { class: 'pg-when' }, ' started ', agoEl(x.started)) : null,
        x.note ? h('span', { class: 'pg-note' }, x.note) : null,
      ),
    ),
    ...running.map((r) => h('p', {}, h('strong', {}, runName(r)), ' ', runningText(r.started))),
  ];
  if (now.length) return now;
  const left = items.filter((x) => x.status !== PROGRESS.DONE).length;
  const why = !items.length
    ? 'Claude has not listed its steps yet.'
    : left
      ? 'Nothing is being worked on.'
      : 'Nothing: every step is done.';
  return [h('p', {}, why)];
}

/** Whether something waits for you: the first of it, how much more, and the way there. */
function yoursLine(): Node {
  if (!state.pending.loaded) return h('p', {}, 'Looking…');
  const [first] = state.pending.items.filter(onYou);
  if (!first) return h('p', {}, 'Nothing waits for you.');
  const approval = first.kind === 'approval';
  const more = state.pending.count - 1;
  return h(
    'p',
    { class: 'pg-yours' },
    h('strong', {}, approval ? first.title : first.text),
    more > 0 ? ` and ${more} more` : null,
    ' ',
    h(
      'button',
      {
        type: 'button',
        class: 'btn press',
        'data-key': 'yours',
        onclick: () => openWaiting({ opener: $<HTMLElement>('.pg-yours .btn')! }),
      },
      approval ? 'Review' : 'Answer',
    ),
  );
}

/** Drawn again only when what it shows changes: the times tick by themselves. */
function renderProgress() {
  const box = $('#progress')!;
  if (box.hidden) return;
  const items = windowInfo(PROGRESS_ID)?.items ?? [];
  const runs = lastRuns();
  const busy = [...state.runs.values()].filter(
    (r) => r.state === 'running' && WORK_CHAINS.has(r.chain),
  );
  const running = busy.filter((r) => !busy.some((x) => x.parent === r.id)); // a ladder: its rung
  const yours = state.pending.items.filter(onYou).map(itemKey);
  const key = JSON.stringify([
    state.s,
    items,
    [...runs, ...running].map((r) => [r.id, r.state]),
    yours,
    state.pending.loaded,
  ]);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  const next = items.find((x) => x.status === PROGRESS.TODO);
  const row = (name: string, ...what: Node[]) => [h('dt', {}, name), h('dd', {}, ...what)];
  keepFocus(box, () =>
    box.replaceChildren(
      h('h2', { class: 'sr', id: 'progress-h' }, 'Progress'),
      h(
        'dl',
        { class: 'pg-top' },
        ...row('Now', ...nowLines(items, running)),
        ...row('For you', yoursLine()),
        ...(next ? row('Next', h('p', {}, next.item)) : []),
      ),
      ...(items.length
        ? [
            h('h3', { class: 'pg-h' }, `Steps: ${doneOf(items).replace('/', ' of ')} done`),
            h('ol', { class: 'pg-list' }, ...items.map(itemRow)),
          ]
        : []),
      h('h3', { class: 'pg-h' }, 'Last runs'),
      runs.length
        ? h('ul', { class: 'pg-list' }, ...runs.map(runRow))
        : h('p', { class: 'pg-none' }, NOTHING_RAN),
    ),
  );
}

// ---- panes --------------------------------------------------------------------------------------

/**
 * Window `w`'s element: its rows of panes, with what "pane rows and resizing" keeps on it (the rows
 * as laid out, their elements and handles, and the sizes you gave them).
 */
function windowEl(w: string) {
  let el = state.windowEls.get(w);
  if (!el) {
    el = Object.assign(h('div', { class: 'panes', 'data-w': w }), {
      rows: [],
      rowEls: [],
      rowHandles: [],
      sizes: loadSizes(w),
    });
    state.windowEls.set(w, el);
    $('#windows')!.append(el);
  }
  return el;
}

/** Makes window `w`'s pane elements match the server's list; fetches new or changed panes. */
function syncPanes(w: string) {
  const info = windowInfo(w);
  const el = windowEl(w);
  const want = info?.panes ?? [];
  const keep = new Set(want.map((p) => p.path));
  for (const p of panesIn(w)) {
    if (!keep.has(p.path)) {
      p.el.remove();
      state.panes.delete(p.path);
    }
  }
  dropSizes(w, keep);
  $('.pane-empty', el)?.remove();
  for (const pi of want) {
    let p = state.panes.get(pi.path);
    if (!p) {
      p = createPane(pi, w);
      state.panes.set(pi.path, p);
      renderPaneStatus(p);
      refreshPane(pi.path);
    } else if (p.info.mtime !== pi.mtime || p.info.size !== pi.size) {
      refreshPane(pi.path);
    }
    p.info = pi;
  }
  layoutPanes(w);
  if (!want.length && info?.virtual) {
    el.append(h('div', { class: 'pane-empty' }, h('p', {}, NOTHING_RAN), h('p', {}, RUNS_HERE)));
  } else if (!want.length) {
    const s = state.s ?? '<s>';
    el.append(
      h(
        'div',
        { class: 'pane-empty' },
        h('p', {}, `Window ${windowLabel(w)} has no panes yet. Claude adds one with`),
        h('pre', { class: 'log' }, `tw split-window ${s}:${info?.n ?? '<n>'} <pane> <file>`),
      ),
    );
  }
}

function createPane(info: PaneInfo, w: string) {
  const id = `pane-${info.path.replace(/[^\w-]/g, '-')}`;
  // The run state (running, or the last result) beside the pane's own meta (problems, written at).
  const status = h('span', { class: 'pane-status' });
  const extra = h('span', { class: 'pane-extra' });
  const meta = h('span', { class: 'pane-meta' }, status, extra);
  const zoomBtn = h(
    'button',
    {
      type: 'button',
      class: 'icon-btn press',
      'aria-pressed': 'false',
      'aria-label': `Zoom ${info.name}`,
      title: 'Zoom this pane (^B z)',
      onclick: () => toggleZoom(info.path),
    },
    '⤢',
  );
  const head = h(
    'header',
    { class: 'pane-h' },
    h(
      'h2',
      { class: 'pane-t', id: `${id}-t` },
      h('span', { class: 'pane-name' }, info.name),
      ` · ${info.kind}`,
    ),
    meta,
    zoomBtn,
  );
  const body = h(
    'div',
    {
      class: 'pane-body',
      // Trees hold their own tab stop (the current line); md and logs are scroll regions.
      tabindex: info.kind === 'tree' ? '-1' : '0',
      'aria-labelledby': `${id}-t`,
    },
    h('div', { class: 'skel', 'aria-label': 'Loading' }, h('i'), h('i'), h('i')),
  );
  const el = h(
    'article',
    { class: 'pane', id, 'data-path': info.path, 'data-kind': info.kind },
    head,
    body,
  );
  const p: Pane = {
    path: info.path,
    w,
    info,
    kind: info.kind,
    el,
    body,
    meta: extra,
    status,
    zoomBtn,
    sig: null,
    lines: null,
    lineKey: null,
    logNext: 0,
    logGen: null,
    logPre: null,
  };
  el.addEventListener('pointerdown', () => setActive(p.path));
  el.addEventListener('focusin', () => setActive(p.path));
  if (info.kind === 'tree') wireTree(p);
  return p;
}

function refreshPane(path: string) {
  const s = state.s;
  const gen = state.gen;
  return single(`${gen}:pane:${path}`, async () => {
    const p = state.panes.get(path);
    if (!p || state.gen !== gen) return;
    try {
      const log = p.kind === 'log';
      const data = await api.pane(
        s!,
        path,
        log ? p.logNext : undefined,
        log ? p.logGen : undefined,
      );
      if (state.panes.get(path) !== p || state.gen !== gen) return;
      if (data.kind === 'tree') renderTree(p, data);
      else if (data.kind === 'md') renderMd(p, data);
      else if (data.kind === 'log') renderLog(p, data);
      renderPaneMeta(p, data);
    } catch (err) {
      if (state.panes.get(path) !== p) return;
      if (err instanceof HttpError) renderPaneError(p, err);
      noteFetchError(err);
    }
  });
}

/**
 * The pane header's run state: `running · 1:42` while a chain writes this pane (or its window,
 * for collect), else the last run of a log pane as a level chip (the chip settles in when that
 * run has just ended here). A ladder names its window too, but its rungs mark their own panes.
 */
function renderPaneStatus(p: Pane) {
  let running = null;
  let last = null;
  for (const run of state.runs.values()) {
    const target = runPane(run);
    if (target !== p.path && !(target === p.w && run.chain === 'collect')) continue;
    if (run.state === 'running') {
      if (!running || run.id > running.id) running = run;
    } else if (
      (run.chain === 'run' || run.chain === 'deploy') &&
      target === p.path &&
      (!last || run.id > last.id)
    )
      last = run;
  }
  $('.pane-h', p.el)!.toggleAttribute('data-busy', !!running);
  p.el.setAttribute(ARIA.BUSY, String(!!running));
  const box = p.status;
  if (running) {
    if (box.dataset.key === `run:${running.id}`) return;
    box.dataset.key = `run:${running.id}`;
    box.dataset.state = 'running';
    box.removeAttribute('title');
    fill(box, runningText(running.started));
    return;
  }
  const level = levelOf(last);
  if (!last || !level) {
    if (box.dataset.key) fill(box);
    delete box.dataset.key;
    delete box.dataset.state;
    return;
  }
  const key = `done:${last.id}:${level}`;
  if (box.dataset.key === key) return;
  const fresh = box.dataset.state === 'running';
  const failed = (last.steps ?? []).find((x) => !x.ok);
  const text =
    last.output?.result?.text ??
    (last.state === 'lost'
      ? 'its process went away'
      : last.output?.exit !== undefined || !failed
        ? `exit ${last.output?.exit ?? '?'}`
        : `${failed.name} failed`);
  box.dataset.key = key;
  box.dataset.state = 'done';
  box.title = text;
  fill(box, levelChip(level, shortResult(text), fresh));
}

/** A result line for a pane header: the counts, without calls, totals and durations' company. */
const shortResult = (text: string) =>
  String(text)
    .split(' · ')
    .filter((d) => !/expect\(\) calls$|^Ran |^\d+ tests? in \d+ files?$/.test(d))
    .join(' · ');

function renderPaneMeta(p: Pane, data: { mtime: number; problems?: string[] }) {
  const problems = data.problems?.length ?? 0;
  fill(
    p.meta,
    problems
      ? h('span', {}, h('span', { class: 'x' }, '✗'), ` ${plural(problems, 'problem')}`)
      : null,
    h(
      'time',
      {
        datetime: new Date(data.mtime).toISOString(),
        title: `Written at ${new Date(data.mtime).toLocaleString()}`,
      },
      clock(data.mtime),
    ),
  );
}

/** A pane, or the diff, that could not load. */
const PANE_ERROR = 'pane-error';
function renderPaneError(p: Pane, err: Error) {
  p.sig = null;
  p.lines = null;
  p.logPre = null;
  p.logNext = 0;
  p.logGen = null;
  p.body.replaceChildren(
    h(
      'div',
      { class: PANE_ERROR, role: 'alert' },
      h('p', {}, h('span', { class: 'x' }, '✗'), ` Could not load ${p.info.name}: ${err.message}`),
      h(
        'button',
        { type: 'button', class: 'btn press', onclick: () => refreshPane(p.path) },
        'Try again',
      ),
    ),
  );
}

/** The guard's marker for a value it removed. */
const REDACTED = /\[REDACTED:([\w-]+)\]/g;

/**
 * Text with the guard's `[REDACTED:kind]` markers as chips, as children for h() (text only). A chip
 * keeps its marker, which a code block's Copy puts back.
 */
function withChips(text: string) {
  const parts: (string | HTMLElement)[] = [];
  let at = 0;
  for (const m of text.matchAll(REDACTED)) {
    if (m.index > at) parts.push(text.slice(at, m.index));
    parts.push(
      h(
        'span',
        { class: 'redacted', title: 'Removed by the guard', 'data-marker': m[0] },
        `redacted · ${m[1]}`,
      ),
    );
    at = m.index + m[0].length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

/**
 * What you typed, as text with its code drawn as code: a fenced block (``` or ~~~, up to three
 * spaces in, its info string dropped; unclosed, it runs to the end) becomes a code block with Copy,
 * and `inline code` a code span. Nothing else of markdown applies, and the redaction chips show in
 * code too. Children for h(); nothing is parsed as HTML.
 */
function typedKids(text: string) {
  return fencedParts(text).flatMap((part) =>
    part.code === null
      ? inlineCode(part.text)
      : [codeBox(h('pre', {}, h('code', {}, ...withChips(part.code))))],
  );
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
/** `text` cut into prose ({text, code: null}) and fenced blocks ({code}), in order. */
function fencedParts(text: string) {
  const parts: ({ text: string; code: null } | { code: string })[] = [];
  let prose: string[] = [];
  let block: { mark: string; lines: string[] } | null = null; // {mark, lines} while inside a fence
  for (const line of text.split('\n')) {
    if (block) {
      const close = FENCE_CLOSE.exec(line);
      if (close && close[1]![0] === block.mark[0] && close[1]!.length >= block.mark.length) {
        parts.push({ code: block.lines.join('\n') });
        block = null;
      } else block.lines.push(line);
      continue;
    }
    const open = FENCE_OPEN.exec(line);
    // A backtick fence's info string has no backtick, so ```x``` on one line is inline code.
    if (open && !(open[1]![0] === '`' && open[2]!.includes('`'))) {
      if (prose.length) parts.push({ text: prose.join('\n'), code: null });
      prose = [];
      block = { mark: open[1]!, lines: [] };
      continue;
    }
    prose.push(line);
  }
  if (block) parts.push({ code: block.lines.join('\n') });
  if (prose.length) parts.push({ text: prose.join('\n'), code: null });
  return parts;
}

/** Prose with its code spans as `code`: a run of backticks, closed by the next run as long. */
function inlineCode(text: string) {
  const runs = [...text.matchAll(/`+/g)];
  const out: (string | HTMLElement)[] = [];
  let at = 0;
  for (let i = 0; i < runs.length; i += 1) {
    const open = runs[i]!;
    const j = runs.findIndex((r, k) => k > i && r[0].length === open[0].length);
    if (j < 0) continue;
    const close = runs[j]!;
    let code = text.slice(open.index + open[0].length, close.index);
    // One space each side is padding (`` `x` `` shows `x`), unless it is all spaces.
    if (/^ [\s\S]*[^ ][\s\S]* $/.test(code)) code = code.slice(1, -1);
    if (open.index > at) out.push(...withChips(text.slice(at, open.index)));
    out.push(h('code', {}, ...withChips(code)));
    at = close.index + close[0].length;
    i = j;
  }
  if (at < text.length) out.push(...withChips(text.slice(at)));
  return out;
}

/** A code block in its box, with Copy in the band across its top (see "Copy on code blocks"). */
function codeBox(pre: Element) {
  const box = h('div', { class: 'code' });
  pre.replaceWith(box);
  box.append(pre, copyButton());
  return box;
}

function copyButton() {
  return h(
    'button',
    { type: 'button', class: 'copy press', 'aria-label': 'Copy code', title: 'Copy this code' },
    h('span', { class: 'copy-idle' }, 'Copy'),
    h('span', { class: 'copy-done', 'aria-hidden': 'true' }, 'Copied'),
  );
}

/**
 * A message's text, then the command it ends with, if any, as a code block to copy (wire.ts
 * `splitCommand`): what a repo whose folder is gone says, wherever it shows. The block is a `div`,
 * so it goes in no `p`.
 */
function withCommandBox(text: string): [string, HTMLElement | null] {
  const { said, command } = splitCommand(text);
  return [said, command === null ? null : codeBox(h('pre', { class: 'paste' }, command))];
}

/** A folder that is gone, as a failed request says it (410): what is wrong and what to do, no retry. */
const isGone = (err: unknown) => err instanceof HttpError && err.status === HTTP.GONE;

/** The same in parsed server HTML: a text node with a marker is split into text and chips. */
function chipify(root: Node) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const hits: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n instanceof Text && n.nodeValue!.includes('[REDACTED:')) hits.push(n);
  }
  for (const n of hits) n.replaceWith(...withChips(n.nodeValue!));
  return root;
}

/**
 * The repo a pane's bare `#n` and `!n` belong to: an issue pane's own (`1-backend-21.md`) or an MR
 * description's (`1-mr-backend.md`), as on its host; none for any other (`autolink` picks).
 */
function paneRepo(p: Pane) {
  const name = p?.info?.name ?? '';
  const m = /^mr-(.+)$/.exec(name) ?? /^([a-z0-9][a-z0-9-]*)-\d+$/.exec(name);
  return m && repoNamed(m[1]) ? m[1] : undefined;
}

/**
 * Server HTML, parsed in an inert template: redaction chips and links made, each code block boxed
 * with its Copy, and images swapped for links before anything loads.
 */
function serverHtml(html: string, ctxRepo?: string) {
  const t = document.createElement('template');
  t.innerHTML = html;
  chipify(t.content);
  autolink(t.content, ctxRepo);
  newTabLinks(t.content);
  for (const pre of t.content.querySelectorAll('pre:not(.tree)')) codeBox(pre);
  // Only this session's own images load, as on a paired phone (client.ts): the page makes no
  // external request.
  ownImagesOnly(t.content, state.s);
  return t.content;
}

function renderMd(p: Pane, data: MdPaneView) {
  if (p.sig === data.html) return;
  const top = p.body.scrollTop;
  const div = h('div', { class: 'md' });
  div.append(serverHtml(data.html, paneRepo(p)));
  p.body.replaceChildren(div);
  p.body.scrollTop = top;
  p.sig = data.html;
}

/**
 * Appends a log chunk; follows the end only while you are at the bottom. `reset` (the server saw
 * another generation than the one this page last read, or an offset past the end) starts over.
 */
function renderLog(p: Pane, data: LogPaneView) {
  const body = p.body;
  const first = !p.logPre;
  const follow = first || nearBottom(body);
  p.logGen = data.gen ?? null;
  if (!p.logPre || data.reset) {
    p.logPre = h('pre', { class: 'log' });
    body.replaceChildren(p.logPre);
  }
  let text = String(data.text ?? '');
  if (data.from === 0 && text.startsWith('$ ')) {
    const end = text.indexOf('\n') + 1 || text.length;
    p.logPre.append(h('span', { class: 'cmd' }, text.slice(0, end)));
    text = text.slice(end);
  }
  if (text) p.logPre.append(text);
  p.logNext = data.next;
  if (follow) body.scrollTop = body.scrollHeight;
}

// ---- open in VS Code ----------------------------------------------------------------------------
// Code opens in the session repo's own checkout (repos[].path), in VS Code:
// `vscode://file<checkout>/<file>[:<line>]`, each path segment URI-encoded. These links are made
// only from structured session data (a tree location's data-repo, -file and -line, a changed file,
// a hunk, a run failure), never from markdown or text: markdownHtml keeps refusing vscode:, since
// an extension's URI handler can act on what a link carries. Refused: a repo not in the session, a
// file that is absolute or has a `..` segment or a control character (NUL, CR, LF), a line that is
// not a positive integer. A link opens in this tab, which VS Code takes while the page stays.

/** No NUL, CR, LF nor any other control character. */
// eslint-disable-next-line no-control-regex -- matching control characters is the point: they are refused
const PLAIN_PATH = /^[^\u0000-\u001f\u007f]+$/;
/** `/abs`, `C:\abs` or `\\host\share`: a path not relative to anything. */
const ABS_PATH = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/;
const LINE_NO = /^[1-9]\d{0,8}$/;
const SVG_NS = 'http://www.w3.org/2000/svg';
/** The GitLab tanuki, GitHub's branch and merge, and `</>` (code in an editor), drawn as the page's other line icons are. */
const ICON = {
  gitlab: ['M8 14 1.75 9.25 3.5 2.25 5.4 6.5h5.2l1.9-4.25 1.75 7Z'],
  github: [
    'M4.5 5.5v5M11.5 10.5V7a2 2 0 0 0-2-2H7.5',
    'M4.5 2.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3ZM4.5 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3ZM11.5 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z',
  ],
  code: ['M5.25 4.5 1.75 8l3.5 3.5', 'm10.75 4.5 3.5 3.5-3.5 3.5', 'm9.25 2.75-2.5 10.5'],
};

/** A 16-unit line icon (1.4 stroke, round), hidden from screen readers: its link carries the name. */
function lineIcon(paths: readonly string[]) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  const attrs = {
    viewBox: '0 0 16 16',
    'aria-hidden': 'true',
    focusable: 'false',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.4',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

/** A session repo's checkout as an absolute path without a trailing `/`, or null (also once its folder is gone). */
function checkoutOf(repoName: string | null | undefined) {
  const repo = (current()?.repos ?? []).find((r) => r.name === repoName);
  if (repo?.gone) return null;
  const top = String(repo?.path ?? '').replace(/\/+$/, '');
  return top.startsWith('/') && PLAIN_PATH.test(top) ? top : null;
}

/**
 * Where `file` (relative to session repo `repoName`) opens in VS Code, at `line` when given:
 * `{href, path}` (`path`, the absolute path with its line, for a tooltip), or null when refused
 * (see the section comment). `./` and empty segments are dropped.
 */
function vscodeTarget(
  repoName: string | null | undefined,
  file: string | null | undefined,
  line: string | number | null = null,
) {
  const top = checkoutOf(repoName);
  const rel = String(file ?? '');
  if (!top || !rel || !PLAIN_PATH.test(rel) || ABS_PATH.test(rel)) return null;
  // `..` split at `\` too: an editor on Windows reads it as a separator.
  if (rel.split(/[\\/]/).includes('..')) return null;
  const parts = rel.split('/').filter((x) => x && x !== '.');
  const at = line === null || line === undefined || line === '' ? '' : String(line);
  if (!parts.length || (at && !LINE_NO.test(at))) return null;
  const segments = [...top.split('/'), ...parts];
  const suffix = at ? `:${at}` : '';
  return {
    href: `vscode://file${segments.map(encodeURIComponent).join('/')}${suffix}`,
    path: `${segments.join('/')}${suffix}`,
  };
}

/** An absolute `file` inside session repo `repoName`'s checkout, relative to it; else null. */
function relativeTo(repoName: string | null | undefined, file: string | null | undefined) {
  const top = checkoutOf(repoName);
  const abs = String(file ?? '');
  return top && abs.startsWith(`${top}/`) ? abs.slice(top.length + 1) : null;
}

// The link rule's functions, for evals/page_checks.js, which calls them inside the page: a
// module's functions are not globals, so they are put on `window` (see openInVsCode).
Object.assign(window, { vscodeTarget, checkoutOf, treeLocations, relativeTo });

/** "Open src/a.ts line 4 in VS Code". */
const vscodeLabel = (file: string | null | undefined, line?: string | number | null) =>
  `Open ${file}${line ? ` line ${line}` : ''} in VS Code`;

/** A link (`kids` its content) that opens `file` at `line` in VS Code, or null when refused. */
function vscodeLink(
  repoName: string | null | undefined,
  file: string | null | undefined,
  line: string | number | null,
  kids: Kid | readonly Kid[],
  cls = '',
) {
  const to = vscodeTarget(repoName, file, line);
  if (!to) return null;
  return h(
    'a',
    {
      class: cls ? `vsc ${cls}` : 'vsc',
      href: to.href,
      'aria-label': vscodeLabel(file, line),
      title: `Open in VS Code: ${to.path}`,
    },
    kids,
  );
}

/**
 * Hands a vscode: link to VS Code from this tab, which stays where it is. On `window`, so
 * evals/page_checks.js can record the links instead of opening them.
 */
window.openInVsCode = (href) => {
  location.assign(href);
};

// A ⌘-, Ctrl-, Shift- or middle click would open a vscode: link in a new tab or window, which
// would stay blank: VS Code takes it from this tab instead. A plain click is the link's own.
const vscodeAt = (e: MouseEvent) =>
  e.target instanceof Element ? e.target.closest('a.vsc[href^="vscode:"]') : null;
document.addEventListener('click', (e) => {
  const a = vscodeAt(e);
  if (!a || e.defaultPrevented || !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return;
  e.preventDefault();
  window.openInVsCode(a.getAttribute('href')!);
});
document.addEventListener('auxclick', (e) => {
  const a = vscodeAt(e);
  if (!a || e.defaultPrevented || e.button !== 1) return;
  e.preventDefault();
  window.openInVsCode(a.getAttribute('href')!);
});

/**
 * A tree's code locations open in VS Code at their line, in the local checkout (which may have
 * moved on from the pinned sha). A location with a GitLab link keeps that link as an icon after it,
 * which opens the pinned version in a new tab: a drawing with no text, out of the selection, so the
 * tree's lines copy as they read. A location VS Code can't take stays as the server drew it.
 */
function treeLocations(pre: ParentNode) {
  for (const loc of $$('.loc[data-file]', pre)) {
    const { repo, file, line } = loc.dataset;
    const link = vscodeLink(repo, file, line ?? null, loc.textContent, 'loc');
    if (!link) continue;
    Object.assign(link.dataset, { repo, file }, line === undefined ? {} : { line });
    const web = loc.matches('a[href]') ? safeHttp(loc.getAttribute('href')) : null;
    // The lines the host's link shows (`#L4-9`, GitHub's `#L4-L9`), else the first one.
    const lines = /#L(\d+(?:-L?\d+)?)$/.exec(web ?? '')?.[1]?.replace('L', '') ?? line;
    const its = (current()?.repos ?? []).find((r) => r.name === repo);
    const sha = sha7(its?.sha);
    const kind = its ? kindOf(its) : 'gitlab';
    const name = `${file}${lines ? `:${lines}` : ''} on ${WORDS[kind].host}${sha ? ` at ${sha}` : ''}`;
    const gitlab = web
      ? h(
          'a',
          {
            class: 'loc-gl',
            href: web,
            target: '_blank',
            rel: NEW_TAB_REL,
            'aria-label': name,
            title: name,
          },
          lineIcon(ICON[kind]),
        )
      : null;
    loc.replaceWith(...kidsOf([link, gitlab]));
  }
}

// ---- tree panes ---------------------------------------------------------------------------------

/** Re-renders a tree in place: keeps the scroll and the focus, and marks the lines that changed. */
function renderTree(p: Pane, data: TreePaneView) {
  const problems = Array.isArray(data.problems) ? data.problems : [];
  // With the repos whose folder is gone: their lines have no VS Code link then.
  const gone = (current()?.repos ?? []).filter((r) => r.gone).map((r) => r.name);
  const sig = [data.html, ...problems, ...gone].join('\u0000');
  if (p.sig === sig) return;
  const body = p.body;
  const oldPre = $('pre.tree', body);
  const keep = { top: body.scrollTop, left: oldPre?.scrollLeft ?? 0, focus: focusKey(p) };
  const frag = document.createDocumentFragment();
  if (problems.length) {
    frag.append(
      h(
        'div',
        { class: 'problems', role: 'alert' },
        h(
          'h3',
          {},
          h('span', { class: 'x' }, '✗'),
          ` ${plural(problems.length, 'problem')} in this tree`,
        ),
        h('ul', {}, ...problems.map((x) => h('li', {}, ...withCommandBox(String(x))))),
      ),
    );
  }
  if (data.html) frag.append(serverHtml(data.html));
  body.replaceChildren(frag);
  const pre = $('pre.tree', body);
  const lines = pre ? enhanceTree(p, pre) : new Map<string, HTMLElement>();
  decorateQuestions(p);
  if (p.lines) {
    for (const [key, span] of lines) {
      if (p.lines.get(key) === span.textContent) continue;
      span.dataset.changed = '';
      span.classList.add('flash');
      span.addEventListener('animationend', () => span.classList.remove('flash'), { once: true });
    }
  }
  p.lines = new Map([...lines].map(([key, span]) => [key, span.textContent]));
  p.sig = sig;
  body.scrollTop = keep.top;
  if (pre) pre.scrollLeft = keep.left;
  restoreFocus(p, keep.focus);
}

/**
 * In the Tab order a tree is its current line (a roving tabindex: that line is 0, the others -1),
 * then that line's links and ❓ buttons, as in a treegrid's row; → and ← reach them from their line
 * too, and the other lines' links and buttons are -1. Code locations open VS Code
 * (treeLocations). A ❓, and Decide on its status line under the tree, open Waiting on you at that
 * question (wireTree).
 */
function enhanceTree(p: Pane, pre: HTMLElement) {
  pre.setAttribute(
    ARIA.LABEL,
    `Tree ${p.info.name}. Up and down move between lines, Enter quotes one; Tab or the right arrow reaches a line's links.`,
  );
  treeLocations(pre);
  for (const n of pre.querySelectorAll<HTMLElement>('a, button')) n.tabIndex = -1;
  const lines = new Map<string, HTMLElement>();
  const seen = new Map<string, number>();
  for (const span of pre.querySelectorAll<HTMLElement>('span.ln')) {
    const node = span.dataset.node ?? '';
    const k = seen.get(node) ?? 0;
    seen.set(node, k + 1);
    const key = `${node}#${k}`;
    span.dataset.k = key;
    span.tabIndex = -1;
    lines.set(key, span);
  }
  const currentLine =
    (lines as Map<string | null, HTMLElement>).get(p.lineKey) ?? lines.values().next().value;
  if (currentLine) rove(currentLine, true);
  for (const b of p.body.querySelectorAll<HTMLElement>(
    'button.ask[data-q], .qlist button.decide[data-q]',
  )) {
    b.title = `Decide ${askMark(b.dataset.q)} in Waiting on you`;
    if (b.classList.contains('decide')) b.classList.add('btn', 'press');
  }
  return lines;
}

/**
 * Marks the status line of each ❓ answered in words: it waits on Claude, who changes the tree or
 * replies, so the bell leaves it out. Its Decide still opens it, to choose an option or answer again.
 */
function decorateQuestions(p: Pane) {
  for (const li of p.body.querySelectorAll<HTMLElement>('.qlist li[data-q]')) {
    const it = pendingDecision(p.path, li.dataset.q);
    const words: { text?: string } | null = it && it.state !== 'open' ? (it.other ?? {}) : null;
    li.toggleAttribute('data-waiting', !!words);
    let tag = $('.q-wait', li);
    if (!words) {
      tag?.remove();
      continue;
    }
    if (!tag) {
      tag = h('span', { class: 'q-wait' });
      const decide = $('button.decide', li);
      if (decide) decide.before(tag);
      else li.append(tag);
    }
    const unchecked = it?.state === 'waiting_on_guard';
    tag.textContent = `◌ answered in words · waiting ${unchecked ? 'for the guard' : 'on Claude'}`;
    tag.title = unchecked
      ? 'Claude gets your answer once the guard has checked it'
      : `You answered: ${String(words.text ?? '')}`;
  }
}

/** Every tree pane's status lines, once what waits on you is known again. */
function decorateAllQuestions() {
  for (const p of state.panes.values()) if (p.kind === 'tree') decorateQuestions(p);
}

/** A tree line as the tree's Tab stop, with its links and ❓ after it (`on`), or out of the Tab order. */
function rove(line: HTMLElement, on: boolean) {
  line.tabIndex = on ? 0 : -1;
  for (const n of line.querySelectorAll<HTMLElement>('a, button')) n.tabIndex = on ? 0 : -1;
}

function setCurrentLine(p: Pane, span: HTMLElement, focus: boolean) {
  for (const n of p.body.querySelectorAll<HTMLElement>('pre.tree span.ln[tabindex="0"]'))
    rove(n, false);
  rove(span, true);
  p.lineKey = span.dataset.k ?? null;
  if (focus) span.focus();
}

/** One flash on a tree line you were sent to (a quoted node, or Show in tree). */
function flashLine(line: HTMLElement) {
  line.classList.remove('flash');
  void line.offsetWidth;
  line.classList.add('flash');
}

function focusKey(p: Pane) {
  const a = document.activeElement;
  if (!a || !p.body.contains(a)) return null;
  const q = a.closest<HTMLElement>('.qlist li[data-q]')?.dataset.q;
  if (q) return { q };
  const line = a.closest<HTMLElement>('span.ln');
  if (line) return { line: line.dataset.k };
  return { body: true };
}

function restoreFocus(p: Pane, key: ReturnType<typeof focusKey>) {
  if (!key) return;
  let target: HTMLElement | null = null;
  if (key.line) target = $(`span.ln[data-k="${CSS.escape(key.line)}"]`, p.body);
  if (key.q) target = statusLineTarget(p, key.q);
  (target ?? p.body).focus({ preventScroll: true });
}

/** A ❓'s status line as a place for focus: its Decide button, or the line itself once answered. */
function statusLineTarget(p: Pane, q: string) {
  const li = $(`.qlist li[data-q="${CSS.escape(q)}"]`, p.body);
  if (!li) return null;
  const decide = $('button.decide', li);
  if (decide) return decide;
  li.tabIndex = -1;
  return li;
}

function wireTree(p: Pane) {
  const body = p.body;
  body.addEventListener('click', (e) => {
    if (!(e.target instanceof Element)) return;
    const opener = e.target.closest<HTMLElement>(
      'button.ask[data-q], .qlist button.decide[data-q]',
    );
    if (opener) {
      e.preventDefault();
      openWaiting({ pane: p.path, q: opener.dataset.q, opener });
      return;
    }
    if (e.target.closest('a')) return; // a code location opens VS Code, its icon GitLab
    const line = e.target.closest<HTMLElement>('pre.tree span.ln');
    if (!line) return;
    const sel = getSelection();
    if (sel && !sel.isCollapsed && line.closest('pre')!.contains(sel.anchorNode)) return; // selecting text
    setCurrentLine(p, line, false);
    quoteLine(p, line);
  });
  body.addEventListener('keydown', (e) => onTreeKey(p, e));
}

function onTreeKey(p: Pane, e: KeyboardEvent) {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const t = e.target;
  if (!(t instanceof HTMLElement)) return;
  const pre = t.closest('pre.tree');
  const line = t.closest<HTMLElement>('span.ln');
  if (!pre || !line) return;
  const lines = $$('span.ln', pre);
  const i = lines.indexOf(line);
  if (t === line) {
    let next: HTMLElement | undefined;
    if (e.key === 'ArrowDown') next = lines[i + 1];
    else if (e.key === 'ArrowUp') next = lines[i - 1];
    else if (e.key === 'Home') next = lines[0];
    else if (e.key === 'End') next = lines.at(-1);
    else if (e.key === 'Enter') {
      e.preventDefault();
      quoteLine(p, line);
      return;
    } else if (e.key === 'ArrowRight') {
      const inner = $('a, button', line);
      if (inner) {
        e.preventDefault();
        inner.focus();
      }
      return;
    } else return;
    e.preventDefault();
    if (next) setCurrentLine(p, next, true);
    return;
  }
  // On a code link or a ❓ inside the line.
  const items = $$('a, button', line);
  const j = items.indexOf(t);
  if (e.key === 'ArrowRight') {
    e.preventDefault();
    items[j + 1]?.focus();
  } else if (e.key === 'ArrowLeft' || e.key === 'Escape') {
    e.preventDefault();
    (e.key === 'Escape' ? line : (items[j - 1] ?? line)).focus();
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const next = lines[i + (e.key === 'ArrowDown' ? 1 : -1)];
    if (next) setCurrentLine(p, next, true);
  }
}

/**
 * Quotes a line's node in the composer as `ui-tree › description`: the pane and the node id, which
 * is what the message carries (the same chip shows in the chat); the line's text is the tooltip.
 */
function quoteLine(p: Pane, line: HTMLElement) {
  const node = line.dataset.node;
  if (!node) return;
  const first = $(`span.ln[data-node="${CSS.escape(node)}"]`, line.closest('pre')!) ?? line;
  const text = first.textContent!.replace(/^[\s│├└─]+/, '');
  state.quote = {
    pane: p.path,
    node,
    label: `${p.info.name} › ${node}`,
    line: text.split(/\s{2,}/)[0] || text,
  };
  renderQuote();
  if (state.conn !== 'stopped') $('#msg')!.focus();
}

/** Shows a tree pane: its window, the pane active (the chat closed when narrow), loaded. */
async function showTreePane(pane: string) {
  const { w } = splitPane(pane);
  if (!windowInfo(w)) return null;
  showWindow(w);
  if (!state.panes.has(pane)) return null;
  setActive(pane);
  if (narrowMq.matches) setChatOpen(false);
  const p = state.panes.get(pane)!;
  if (!p.sig) await refreshPane(pane);
  return state.panes.get(pane) === p ? p : null;
}

/** Shows a node quoted in a message: its window, its pane, its line. */
async function revealNode(pane: string, node: string) {
  const p = await showTreePane(pane);
  const line = p && $(`pre.tree span.ln[data-node="${CSS.escape(node)}"]`, p.body);
  if (!line) return;
  setCurrentLine(p!, line, true);
  flashLine(line);
}

/**
 * Show in tree, from Waiting on you: the line that asks `q`, in the middle of its pane, focused and
 * flashed once. A question no line asks any more (answered) lands on its status line instead.
 */
async function revealQuestion(pane: string, q: string) {
  const p = await showTreePane(pane);
  if (!p) return false;
  const ask = $(`pre.tree button.ask[data-q="${CSS.escape(q)}"]`, p.body);
  const line = ask?.closest<HTMLElement>('span.ln');
  if (line) {
    ask!.scrollIntoView({ block: 'center', inline: 'nearest' });
    setCurrentLine(p, line, false);
    line.focus({ preventScroll: true });
    flashLine(line);
    return true;
  }
  const target = statusLineTarget(p, q);
  if (!target) return false;
  target.scrollIntoView({ block: 'nearest' });
  target.focus({ preventScroll: true });
  arrive(target.closest('li'));
  return true;
}

/**
 * Shows a run's pane, from its card's button. It always lands somewhere you can see: the pane
 * scrolls into view and its header flashes, also when it was showing already (which used to look
 * like nothing happened). A pane the session no longer has says so beside the button.
 */
function revealPane(path: string, btn?: HTMLElement | null) {
  const { w } = splitPane(path);
  if (!windowInfo(w)?.panes?.some((x) => x.path === path)) {
    if (btn && !btn.nextElementSibling?.classList.contains('gone-note')) {
      btn.after(
        h('span', { class: 'dim gone-note' }, ' — that pane is gone (the session was made again)'),
      );
    }
    return;
  }
  showWindow(w);
  if (narrowMq.matches) setChatOpen(false);
  const p = state.panes.get(path);
  if (!p) return;
  setActive(path, { focus: true });
  p.el.scrollIntoView({ block: 'nearest', behavior: reduceMotion.matches ? 'auto' : 'smooth' });
  arrive(narrowMq.matches ? p.body : $('.pane-h', p.el));
}

// ---- active pane, picker and zoom ---------------------------------------------------------------

// Each window keeps its active pane, as tmux's does: per session in localStorage, so a window you
// come back to, or the page after a reload, shows the pane you left it on. ponytail: a gone
// window's entry stays; it names a pane that is gone too, so nothing reads it.
const activeKey = () => `active:${state.s}`;

/**
 * A window opens on the pane last active in it, else on its first pane as shown (the top left one;
 * the first in the narrow picker).
 */
function ensureActive() {
  const list = panesShown(state.w);
  if (!list.some((p) => p.path === state.active)) {
    const kept = (store.get(activeKey(), recordOf(isString)) ?? {})[state.w!];
    state.active = (list.find((p) => p.path === kept) ?? list[0])?.path ?? null;
  }
  for (const p of state.panes.values()) p.el.classList.toggle('is-active', p.path === state.active);
}

function setActive(path: string, opts: { focus?: boolean } = {}) {
  const p = state.panes.get(path);
  if (!p) return;
  if (state.active !== path) {
    if (state.active) state.leftAt.set(state.active, performance.now());
    state.active = path;
    store.set(activeKey(), { ...store.get(activeKey(), recordOf(isString)), [p.w]: path });
    for (const x of state.panes.values()) x.el.classList.toggle('is-active', x.path === path);
    if (state.zoom && state.zoom !== 'window') state.zoom = path;
    renderPicker();
    applyZoom();
  }
  if (opts.focus) {
    const target =
      p.kind === 'tree' ? ($('pre.tree span.ln[tabindex="0"]', p.body) ?? p.body) : p.body;
    target.focus({ preventScroll: p.kind !== 'tree' });
  }
}

/**
 * Goes to a pane from the keyboard: active, focused and in view, at once. The keys that step from
 * pane to pane scroll only as far as it takes to show it; ^B q puts its top at the top (`start`).
 */
function goToPane(path: string, block: ScrollLogicalPosition = 'nearest') {
  setActive(path, { focus: true });
  state.panes.get(path)?.el.scrollIntoView({ block });
}

/** ^B ← ↓ ↑ → and, as in vim, ^B h j k l. */
const PANE_KEYS = new Map<string, PaneDir>([
  ['ArrowLeft', 'left'],
  ['ArrowDown', 'down'],
  ['ArrowUp', 'up'],
  ['ArrowRight', 'right'],
  ['h', 'left'],
  ['j', 'down'],
  ['k', 'up'],
  ['l', 'right'],
]);

/**
 * px of give in selectPane's geometry: an overlap must be wider (a shared edge is none), a pane this
 * far behind still counts as ahead, and panes this close to the nearest tie.
 */
const NAV_SLOP_PX = 2;
/**
 * ^B ← → ↑ ↓, as tmux's select-pane: the nearest pane that way which overlaps the active one
 * across the move, of several the one you left last; past the edge it wraps to the far side. With
 * one pane at a time (narrow, or a pane zoomed), ← ↑ go to the previous pane and → ↓ to the next,
 * in the order ^B o goes.
 */
function selectPane(dir: PaneDir) {
  const list = panesShown(state.w);
  const i = list.findIndex((p) => p.path === state.active);
  if (i < 0 || list.length < 2) return;
  const back = dir === 'left' || dir === 'up';
  if (narrowMq.matches || (state.zoom && state.zoom !== 'window')) {
    goToPane(list[(i + (back ? list.length - 1 : 1)) % list.length]!.path);
    return;
  }
  const a = list[i]!.el.getBoundingClientRect();
  const across = dir === 'left' || dir === 'right';
  const [lo, hi] = across ? (['top', 'bottom'] as const) : (['left', 'right'] as const);
  // `near`: a pane's side that faces the active one; `leave`: the active pane's side the move
  // crosses. Their distance is 0 or more for a pane ahead, less for one behind.
  const [near, leave] = {
    left: ['right', 'left'] as const,
    right: ['left', 'right'] as const,
    up: ['bottom', 'top'] as const,
    down: ['top', 'bottom'] as const,
  }[dir];
  const all = list
    .filter((p) => p !== list[i])
    .map((p) => ({ p, r: p.el.getBoundingClientRect() }))
    .filter(({ r }) => r.width > 0 && Math.min(r[hi], a[hi]) - Math.max(r[lo], a[lo]) > NAV_SLOP_PX)
    .map((x) => ({ ...x, d: (back ? -1 : 1) * (x.r[near] - a[leave]) }));
  const ahead = all.filter((x) => x.d > -NAV_SLOP_PX);
  const pool = ahead.length ? ahead : all; // wrapping: the farthest behind is nearest
  if (!pool.length) return;
  const best = Math.min(...pool.map((x) => x.d));
  const left = (x: { p: Pane }) => state.leftAt.get(x.p.path) ?? 0;
  const pick = pool
    .filter((x) => x.d < best + NAV_SLOP_PX)
    .reduce((m, x) => (left(x) > left(m) ? x : m));
  goToPane(pick.p.path);
}

/** ^B ;: back to the pane you left last in this window, as tmux's last-pane. */
function lastPane() {
  const left = panesShown(state.w).filter(
    (p) => p.path !== state.active && state.leftAt.has(p.path),
  );
  if (!left.length) return;
  const last = left.reduce((m, p) =>
    state.leftAt.get(p.path)! > state.leftAt.get(m.path)! ? p : m,
  );
  goToPane(last.path);
}

// ^B q, as tmux's display-panes: each pane's number, from 1 in the order ^B o goes, shows big in
// the pane (and, narrow, in the picker) for NUMBERS_MS; typing one goes to that pane. A digit that
// can still start a longer number (1, with 10 panes or more) leaves only the numbers it can become
// and waits PICK_WAIT_MS, or for Enter. Any other key, a click or the time hides them.
const NUMBERS_MS = 3000;
const PICK_WAIT_MS = 800;
let numbersTimer = 0;
let typedNumber = '';
function paneNumbers(on: boolean) {
  clearTimeout(numbersTimer);
  typedNumber = '';
  state.numbers = on;
  document.body.toggleAttribute('data-numbers', on);
  if (!on) return;
  showNumbers();
  numbersTimer = setTimeout(() => paneNumbers(false), NUMBERS_MS);
}

/** The numbers that start with what is typed; all of them before the first digit. */
function showNumbers() {
  const picks = $$('#picker .pick');
  panesShown(state.w).forEach((p, i) => {
    const n = String(i + 1);
    for (const el of [p.el, picks[i]]) {
      if (!el) continue;
      if (n.startsWith(typedNumber)) el.dataset.n = n;
      else delete el.dataset.n;
    }
  });
}

/** A key while the numbers show: true when it was theirs, false when it only hid them. */
function numberKey(e: KeyboardEvent): boolean {
  const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
  if (plain && e.repeat && typedNumber) return true; // a held 1 is not 11
  const list = panesShown(state.w);
  const typed = plain && /^\d$/.test(e.key) ? typedNumber + e.key : '';
  const path = list[Number(typed || typedNumber) - 1]?.path;
  const go = () => {
    paneNumbers(false);
    if (path) goToPane(path, 'start');
  };
  if (typed && path && Number(`${typed}0`) <= list.length) {
    typedNumber = typed;
    showNumbers();
    clearTimeout(numbersTimer);
    numbersTimer = setTimeout(go, PICK_WAIT_MS);
    return true;
  }
  // A second digit that makes no pane's number is still theirs: it goes nowhere.
  const theirs = typed ? !!path || !!typedNumber : plain && e.key === 'Enter' && !!typedNumber;
  if (theirs) go();
  else paneNumbers(false);
  return theirs;
}

// ^B x and ^B &, as tmux asks before kill-pane and kill-window: "Kill pane flow?  y/n", placed over
// the pane (or the window's panes), which turns oxide, with a line on what goes. No has the focus;
// y or Yes kills, n, Esc or No cancels. Yes posts kill/:w[/:p] and a refusal (a running chain
// writes there) stays in the prompt. A window goes with its last pane; when the one shown goes,
// the window before it shows. The panes and tabs follow the server's `fs` events. x in ^B s or
// ^B w comes here too (killFromList): a window row as ^B &, a session row as "Close session
// fe-27?" over the window shown; Yes posts close/ and the next session shows.
//
// Closing a session reads GET store/ first (Yes waits for it, a moment). With a store set it
// asks "Save session fe-27 to the store?": Save and close (s) posts close/ {save: true}, Close
// without saving (y) closes as Yes does, Cancel (n, Esc) has the focus; under it a line per repo
// whose commits are not pushed or whose files are not committed, which the other device won't get.
// While it saves (seconds to minutes) the buttons are off and the prompt says so; the save's card
// comes in the chat as any run's. A ✗ save (502) stays in the prompt with its run, the session
// open; a 409 (the store gone meanwhile) says so and asks again as with none. With no store set:
// the prompt as before, and a line on setting one under ^B ?.
const killDlg = $<HTMLDialogElement>('#kill')!;
const killNo = $<HTMLButtonElement>('#kill-no')!;
const killYes = $<HTMLButtonElement>('#kill-yes')!;
const killSave = $<HTMLButtonElement>('#kill-save')!;
const killStatus = $('#kill-status')!;
const killWarn = $('#kill-warn')!;
const killNote = $('#kill-note')!;
/** The prompt's line on what goes. */
const KILL_WHAT = '#kill-what';
/** How many of a window's panes the prompt names; the rest are `and N more`. */
const KILL_NAMES = 4;
/** On what the prompt would kill or close, while it asks: page.html turns it oxide. */
const DOOMED = 'data-doomed';
let killing: Killing | null = null; // {path, w, whole, target}, or {session, target}
/**
 * The last window shown, when ^B & or ^B x would take it (`whole`): as tmux, it goes only with the
 * session, so the prompt asks what ^B s, x asks.
 */
const lastWindow = (what: string, whole: boolean, w: WindowInfo | null) =>
  what !== 'session' && whole && state.windows.filter((x) => !x.virtual).length === 1 ? w : null;
/** What goes with the window shown: its element, or window 9's. */
const windowTarget = () => (state.w === CHANGES ? $('#changes') : state.windowEls.get(state.w!));
/** Whether the prompt saves now (Save and close posted, its answer still to come). */
let killSaving = false;
/** The close prompt's line on a last window, kept for asking again after a 409. */
let askedLast: string | null = null;
/** The buttons: off while it saves; Yes (and Save) also off until a close prompt knows the store. */
function killButtons(opts: { known: boolean; saving: boolean }) {
  killSaving = opts.saving;
  killNo.disabled = opts.saving;
  killYes.disabled = opts.saving || !opts.known;
  killSave.disabled = opts.saving || !opts.known;
  killSave.setAttribute('aria-busy', String(opts.saving));
  killDlg.setAttribute('aria-busy', String(!opts.known || opts.saving));
}
/** The prompt's buttons and keys, as the kill prompt, the close prompt, or the close with a store. */
function killMode(mode: 'kill' | 'close' | 'save') {
  const save = mode === 'save';
  killNo.textContent = save ? 'Cancel' : 'No';
  killYes.textContent = { kill: 'Yes, kill', close: 'Yes, close', save: 'Close without saving' }[
    mode
  ];
  // Beside Save and close, which keeps the session, closing without it is the plain choice.
  killYes.classList.toggle('btn-danger', !save);
  killSave.hidden = !save;
  $('#kill-keys')!.textContent = save ? 's/y/n' : 'y/n';
  killWarn.hidden = true;
  killNote.hidden = true;
  killStatus.textContent = '';
}
/** A repo's lines in the close prompt with a store: what the other device won't get. */
function leftBehind(r: RepoState): string[] {
  const on = `${r.name} on ${r.branch ?? 'a detached HEAD'}`;
  const tail = '; the other device won’t see them';
  return [
    ...(r.ahead > 0 ? [`${on}: ${plural(r.ahead, 'commit')} not pushed${tail}`] : []),
    ...(r.dirty > 0 ? [`${on}: ${plural(r.dirty, 'file')} not committed${tail}`] : []),
  ];
}
/**
 * The close prompt's words: ^B s, x on a session, or ^B & or ^B x on its `last` window; then, once
 * GET store/ answers (`closeStore`), with Save and close when a store is set.
 */
function askClose(last: WindowInfo | null) {
  const s = state.s!;
  const lastLine =
    last &&
    `Window ${last.n} ${last.name} is its last window: as in tmux, the session closes with it. `;
  askedLast = lastLine;
  closeWords(s, lastLine);
  killButtons({ known: false, saving: false });
  void closeStore(s, lastLine);
}
/** The close prompt without a store: "Close session fe-27?", No and Yes, close. */
function closeWords(s: string, lastLine: string | null) {
  $('#kill-q')!.textContent = `Close session ${s}?`;
  // Closing deletes nothing: the server marks it closed, so it leaves the session list, takes no
  // more messages, and its `tw watch` hands Claude a `close` line and ends (the Monitor stops).
  fill(
    $(KILL_WHAT)!,
    lastLine,
    'Ends Claude’s watch on it, so the Monitor in the terminal stops, and takes it off the ',
    'session list. Nothing is deleted: ',
    h('code', {}, `tw new-session ${s}`),
    ' reopens it.',
  );
  killMode('close');
}
/** The close prompt once the store is known (`askClose`; again after a 409 on Save and close). */
async function closeStore(s: string, lastLine: string | null) {
  const asked = killing;
  let view: SessionStore | null = null;
  let failed = '';
  try {
    view = await api.sessionStore(s);
  } catch (err) {
    failed = errorMessage(err);
  }
  // A prompt cancelled meanwhile, or another one opened, keeps its own words.
  if (killing !== asked || !killDlg.open) return;
  if (view?.store) {
    const lines = view.repos.flatMap(leftBehind);
    $('#kill-q')!.textContent = `Save session ${s} to the store?`;
    fill(
      $(KILL_WHAT)!,
      lastLine,
      'Either way it closes: Claude’s watch on it ends and it leaves the session list. Saved, ',
      h('code', {}, `tw resume ${s}`),
      ' picks it up on another machine. Store: ',
      // Last, with nothing after it: a URL longer than the line ends in … (its title shows it whole).
      h('code', { title: view.store }, view.store),
    );
    killMode('save');
    fill(killWarn, ...lines.map((x) => h('li', {}, x)));
    killWarn.hidden = !lines.length;
  } else {
    closeWords(s, lastLine);
    fill(
      killNote,
      ...(failed
        ? [`Can’t tell whether a store is set (${failed}), so this closes without saving.`]
        : ['Set a store under ', h('kbd', {}, '^B'), ' ', h('kbd', {}, '?'), ' to save sessions.']),
    );
    killNote.hidden = false;
  }
  killButtons({ known: true, saving: false });
  placeOver(killDlg, asked?.target);
}
function askKill(what: 'pane' | 'window' | 'session') {
  const w = windowInfo(state.w);
  const shown = panesShown(state.w);
  const p = shown.find((x) => x.path === state.active);
  if (what !== 'session' && (!w || w.virtual || (what === 'pane' && !p))) return;
  const whole = what === 'window' || shown.length === 1;
  const last = lastWindow(what, whole, w);
  const session = what === 'session' || !!last;
  // A session goes with every window: the one shown turns oxide (9 changes too).
  const target = what === 'pane' && !session ? p!.el : windowTarget();
  // A prompt Esc closed a moment ago may still wait for its close event (see below).
  killing?.target?.removeAttribute(DOOMED);
  killing = session
    ? { session: state.s!, target }
    : { path: what === 'pane' ? p!.path : w!.id, w: w!.id, whole, target };
  const back = 'A chain that writes there again brings it back.';
  // A pane's or a window's buttons; askClose turns them into the close prompt's.
  killMode('kill');
  killButtons({ known: true, saving: false });
  if (session) askClose(last);
  else if (what === 'pane') {
    $('#kill-q')!.textContent = `Kill pane ${p!.info.name}?`;
    fill(
      $(KILL_WHAT)!,
      'Deletes ',
      h('code', {}, p!.info.id),
      whole
        ? `, the last pane of window ${w!.n} ${w!.name}, so the window goes too. `
        : ` from window ${w!.n} ${w!.name}. `,
      back,
    );
  } else {
    const names = shown
      .slice(0, KILL_NAMES)
      .map((x) => x.info.name)
      .join(', ');
    const more = shown.length > KILL_NAMES ? ` and ${String(shown.length - KILL_NAMES)} more` : '';
    $('#kill-q')!.textContent = `Kill window ${w!.n}: ${w!.name}?`;
    fill(
      $(KILL_WHAT)!,
      `Deletes it and its ${plural(shown.length, 'pane')}: ${names}${more}. ${back}`,
    );
  }
  $('#kill-err')!.hidden = true;
  target?.setAttribute(DOOMED, '');
  killDlg.showModal();
  placeOver(killDlg, target);
}

// x in ^B s or ^B w, as tmux's choose-tree kills what the cursor is on: it opens the row's window
// (or session), then asks exactly as ^B & does (askKill). Never window 9, changes.
async function killFromList(s: string, wid: string | undefined) {
  const wins = s === state.s ? state.windows : (treeWindows.get(s) ?? []);
  const w = wid ? wins.find((x) => x.id === wid) : null;
  if (wid && (!w || w.virtual)) return;
  if (w) await goToWindow(s, w);
  else {
    sessPop.hidePopover();
    if (s !== state.s) await openSession(s, { history: 'push' });
  }
  // Only once it shows: a session that failed to load is not the one asked about.
  if (state.s === s && (!w || state.w === w.id)) askKill(w ? 'window' : 'session');
}

const DLG_MARGIN_PX = 8; // kept clear at the viewport's edges
/** Centres the open dialog over the part of `el` in view (over the viewport without one). */
function placeOver(dlg: HTMLElement, el: Element | null | undefined) {
  const r = el?.getBoundingClientRect() ?? {
    top: 0,
    bottom: innerHeight,
    left: 0,
    right: innerWidth,
  };
  const d = dlg.getBoundingClientRect();
  const mid = (a: number, b: number, size: number, room: number) =>
    Math.round(
      Math.min(
        Math.max((Math.max(a, 0) + Math.min(b, room) - size) / 2, DLG_MARGIN_PX),
        room - size - DLG_MARGIN_PX,
      ),
    );
  dlg.style.left = `${mid(r.left, r.right, d.width, innerWidth)}px`;
  dlg.style.top = `${mid(r.top, r.bottom, d.height, innerHeight)}px`;
}
/** A refusal in the prompt: the server's paths and run ids as code, each whole on its line. */
function killError(message: string, tail: string) {
  const parts = message.split(/(\S+\/\S+|\d{8}-\d{6}-[0-9a-f]{4})/);
  fill($('#kill-err')!, ...parts.map((x, i) => (i % 2 ? h('code', { title: x }, x) : x)), tail);
  $('#kill-err')!.hidden = false;
}
/** Why Save and close did not close: the server's words (a ✗ save names its run), or a 409's. */
function saveRefused(err: unknown) {
  const said = errorMessage(err);
  const run = err instanceof HttpError ? field(err.body, 'run') : undefined;
  // A ✗ save says "not saved, so the session stays open: <step>: <why>" itself.
  const text = /^not saved\b/.test(said) ? `N${said.slice(1)}` : `Not saved: ${said}`;
  killError(typeof run === 'string' ? `${text}. Its run ${run} is in the chat` : text, '.');
}
/** Yes or Save and close: the session closed (the next one shows), or the pane or window gone. */
async function killNow(k: Killing, save: boolean) {
  if (k.session) {
    await api.close(k.session, save);
    state.sessions = state.sessions.filter((x) => x.id !== k.session);
    killDlg.close();
    // As tmux, the next session shows; with none left, the page says so (refreshSessions).
    const next = state.sessions[0];
    if (next) openSession(next.id, { history: 'push' });
    scheduleSessions(0);
    return;
  }
  await api.kill(state.s!, k.path!);
  killDlg.close();
  if (k.whole && state.w === k.w) {
    const i = state.windows.findIndex((x) => x.id === k.w);
    const next = state.windows[i - 1] ?? state.windows[i + 1];
    if (next) showWindow(next.id);
  }
}
/** `killNow` refused, said in the prompt; true for a 409 on Save and close (the store is read again). */
function killRefused(k: Killing, save: boolean, err: unknown): boolean {
  const conflict = err instanceof HttpError && err.status === HTTP.CONFLICT;
  if (save) saveRefused(err);
  else {
    const later = conflict && !k.session ? ' Try again once it ends.' : '';
    killError(`${k.session ? 'Not closed: ' : 'Not killed: '}${errorMessage(err)}`, `.${later}`);
  }
  placeOver(killDlg, k.target);
  return save && conflict;
}
$('#kill-form')!.addEventListener('submit', async (e) => {
  e.preventDefault();
  const k = killing;
  const by = e.submitter === killSave ? killSave : killYes;
  if (!k || by.disabled || killSaving) return;
  const save = by === killSave && k.session !== undefined;
  killButtons({ known: true, saving: save });
  killYes.disabled = true;
  if (save)
    killStatus.textContent = `Saving ${k.session} to the store… A save takes seconds to minutes; its card comes in the chat.`;
  let again = false;
  try {
    await killNow(k, save);
  } catch (err) {
    again = killRefused(k, save, err);
  } finally {
    killStatus.textContent = '';
    killButtons({ known: true, saving: false });
    // Saving turned the focused button off, which sent the focus out of the prompt: back to
    // Cancel, so its keys (n, s, y) reach it again.
    if (killDlg.open && !killDlg.contains(document.activeElement)) killNo.focus();
    if (again && k.session && killing === k) void closeStore(k.session, askedLast);
  }
});
killNo.addEventListener('click', () => killDlg.close());
// While it saves, the prompt stays: Esc does nothing until the save answers.
killDlg.addEventListener('cancel', (e) => {
  if (killSaving) e.preventDefault();
});
killDlg.addEventListener('keydown', (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing || killSaving) return;
  const form = $<HTMLFormElement>('#kill-form')!;
  if (e.key === 'y') {
    e.preventDefault();
    form.requestSubmit(killYes);
  } else if (e.key === 's' && !killSave.hidden) {
    e.preventDefault();
    form.requestSubmit(killSave);
  } else if (e.key === 'n') {
    e.preventDefault();
    killDlg.close();
  }
});
// The close event comes a task after the dialog closes: keys sent at once (Esc, then ^B &) open the
// next prompt first, and that prompt's state stays.
killDlg.addEventListener('close', () => {
  if (killDlg.open) return;
  killing?.target?.removeAttribute(DOOMED);
  killing = null;
});

/** ^B o: the next pane in the order they show, wide and narrow. */
function nextPane() {
  const list = panesShown(state.w);
  if (!list.length) return;
  const i = list.findIndex((p) => p.path === state.active);
  goToPane(list[(i + 1) % list.length]!.path);
}

/** Narrow, one pane shows at a time: the picker lists them in the order the wide layout shows them. */
function renderPicker() {
  const list = isDrawn(state.w) ? [] : panesShown(state.w);
  const box = $('#picker')!;
  box.hidden = list.length < 1;
  reconcile(
    box,
    HTMLButtonElement,
    list,
    (p) => p.path,
    (p) =>
      h(
        'button',
        {
          type: 'button',
          role: 'tab',
          class: 'pick',
          'aria-controls': p.el.id,
          onclick: () => setActive(p.path),
        },
        h('span', { class: 'pick-name' }, p.info.name),
        h('span', { class: 'dim' }, ` · ${p.kind}`),
      ),
    (node, p) => {
      const selected = p.path === state.active;
      node.setAttribute(ARIA.SELECTED, String(selected));
      node.tabIndex = selected ? 0 : -1;
      // Narrow, the pane headers are hidden: the picker carries the busy dashes instead.
      node.toggleAttribute('data-busy', $('.pane-h', p.el)!.hasAttribute('data-busy'));
    },
  );
  selectedInView(box);
}

function toggleZoom(target: string) {
  state.zoom = state.zoom === target ? null : target;
  if (state.zoom && state.zoom !== 'window') setActive(state.zoom);
  applyZoom();
}

/** On the zoomed pane, and on its window while a pane in it is zoomed. */
const ZOOMED = 'data-zoomed';

function applyZoom() {
  const z = state.zoom;
  document.body.toggleAttribute('data-zoom', !!z);
  $('#zoom')!.setAttribute(ARIA.PRESSED, String(!!z));
  for (const p of state.panes.values()) {
    const on = z === p.path;
    p.el.toggleAttribute(ZOOMED, on);
    p.zoomBtn.setAttribute(ARIA.PRESSED, String(on));
  }
  for (const [id, el] of state.windowEls)
    el.toggleAttribute(ZOOMED, !!z && z !== 'window' && id === state.w);
  // A zoomed pane fills the window, whatever sizes its row had; they come back when it unzooms.
  for (const id of state.windowEls.keys()) applySizes(id);
  if (chatVisible()) clearUnseen();
  renderBadges();
}

// ---- pane rows and resizing ---------------------------------------------------------------------
// A window's panes sit in rows (`.prow`), worked out as flex-wrap would: in order, a row takes panes
// while their bases fit its width (a lone tree 47rem and the panes beside it 18rem, else 28rem).
// With two or more trees, the trees come first, side by side from 28rem each, and the md and log
// panes take rows of their own after them. Between two panes of a row, and between two rows, sits a
// handle (role=separator): a drag or an arrow key sets the width of the pane on its left (the panes
// after it share the rest, the ones before it keep theirs) or the height of the row above it (the
// rows below share the rest). The handle before the chat sets the chat's width. Home or a
// double-click puts one back to the automatic layout. Sizes are shares of their row (or of the
// window's height), kept per session and window; a pane that is gone drops its size. The chat's
// width is kept once, for every session. There are no handles narrow (one pane at a time) or while
// a pane is zoomed, which fills the window whatever the sizes. Nothing animates: the panes follow
// the pointer, and a reset is instant. A drag leaves the focus where it was.

const SEP = 1; // px a handle takes in the layout: the rule between two panes or two rows
const RSZ_STEP = 16; // px an arrow key moves a handle
const RSZ_STEP_BIG = 80; // with Shift
const DRAG_FROM = 2; // px the pointer moves before a press on a handle becomes a drag
const SHARE_SCALE = 1e4; // a saved share keeps 4 decimals
/** px a row may overflow by before the next pane starts a new row: sub-pixel rounding, not an overflow. */
const ROW_SLACK_PX = 0.5;
const PERCENT = 100;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const share = (px: number, total: number) => Math.round((px / total) * SHARE_SCALE) / SHARE_SCALE;
const isShare = (f: unknown): f is number => typeof f === 'number' && f > 0 && f <= 1;
const sizesKey = (w: string) => `sizes:${state.s}:${w}`;
const chatRsz = $<RszHandle>('#chat-rsz')!;

/** A length token of :root (`28rem`, `15rem`) in px. */
function tokenPx(name: string) {
  const root = getComputedStyle(document.documentElement);
  const raw = root.getPropertyValue(name).trim();
  const n = Number.parseFloat(raw);
  if (!Number.isFinite(n)) return 0;
  return raw.endsWith('rem') ? n * Number.parseFloat(root.fontSize) : n;
}

/** The sizes kept for window `w`: {w: {pane path: share of its row}, h: {a row's first pane: share of the height}}. */
function loadSizes(w: string): PaneSizes {
  const raw = store.get(sizesKey(w), isObject);
  const shares = (o: unknown) =>
    Object.fromEntries(
      Object.entries(isObject(o) ? o : {}).flatMap(([k, f]) =>
        isShare(f) ? [[k, f] as const] : [],
      ),
    );
  return { w: shares(raw?.w), h: shares(raw?.h) };
}
function saveSizes(w: string) {
  const el = state.windowEls.get(w);
  if (!el) return;
  if (Object.keys(el.sizes.w).length || Object.keys(el.sizes.h).length)
    store.set(sizesKey(w), el.sizes);
  else store.del(sizesKey(w));
}
/** A pane that is gone takes its width with it, and the height of the row it began. */
function dropSizes(w: string, keep: ReadonlySet<string>) {
  const el = state.windowEls.get(w);
  if (!el) return;
  let gone = false;
  for (const kept of [el.sizes.w, el.sizes.h]) {
    for (const path of Object.keys(kept)) {
      if (keep.has(path)) continue;
      Reflect.deleteProperty(kept, path);
      gone = true;
    }
  }
  if (gone) saveSizes(w);
}

/**
 * The panes `list` (in the window's order) in the groups their rows are made from, in the order they
 * show: with two or more trees, the trees and then the md and log panes; otherwise all of them, as
 * listed. Flat, it is the order of the narrow picker and of ^B o too (panesShown), so the narrow and
 * wide layouts agree.
 */
function paneGroups(list: Pane[]): Pane[][] {
  const trees = list.filter((p) => p.kind === 'tree');
  return trees.length > 1 ? [trees, list.filter((p) => p.kind !== 'tree')] : [list];
}

/** Window `w`'s panes in the order the window lists them. */
function windowPanes(w: string | null): Pane[] {
  return (windowInfo(w)?.panes ?? [])
    .map((pi) => state.panes.get(pi.path))
    .filter((p) => p !== undefined);
}
/** Window `w`'s panes in the order its layout shows them (paneGroups). */
function panesShown(w: string | null): Pane[] {
  return paneGroups(windowPanes(w)).flat();
}

/** The panes `list` in rows at `width` px (see "pane rows and resizing"). */
function paneRows(list: Pane[], width: number): Pane[][] {
  const trees = list.filter((p) => p.kind === 'tree');
  const side = trees.length > 1;
  const px = {
    pane: tokenPx('--pane-min'),
    tree: tokenPx('--tree-min'),
    beside: tokenPx('--pane-beside'),
  };
  const basis = (p: Pane) => {
    if (p.kind === 'tree') return side ? Math.min(px.pane, width) : px.tree;
    return trees.length === 1 ? px.beside : px.pane;
  };
  const rows: Pane[][] = [];
  for (const group of paneGroups(list)) {
    let row: Pane[] = [];
    let used = 0;
    for (const p of group) {
      const b = basis(p);
      if (row.length && used + SEP + b > width + ROW_SLACK_PX) {
        rows.push(row);
        row = [];
        used = 0;
      }
      used += (row.length ? SEP : 0) + b;
      row.push(p);
    }
    if (row.length) rows.push(row);
  }
  return rows;
}

/** Lays window `w`'s panes out in rows at its width now, then gives them their sizes. */
function layoutPanes(w: string) {
  const el = state.windowEls.get(w);
  if (!el) return;
  const list = windowPanes(w);
  const trees = list.filter((p) => p.kind === 'tree').length;
  if (trees > 1) el.dataset.trees = 'side';
  else if (trees === 1) el.dataset.trees = 'one';
  else delete el.dataset.trees;
  arrangeRows(el, list.length ? paneRows(list, el.clientWidth || $('#windows')!.clientWidth) : []);
  applySizes(w);
}

/**
 * Puts the panes in their rows, a handle between each two. A pane moved to another row would lose
 * its scroll, and the focus would leave anything moved (a pane's line, a handle): both are put back.
 */
function arrangeRows(el: WindowEl, rows: Pane[][]) {
  const moving = rows.flatMap((ps, r) =>
    ps.filter((p) => p.el.isConnected && p.el.parentElement !== el.rowEls[r]),
  );
  const scrolls = moving.map((p) => {
    const tree = $('pre.tree', p.body);
    return {
      p,
      top: p.body.scrollTop,
      left: p.body.scrollLeft,
      tree,
      treeLeft: tree?.scrollLeft ?? 0,
    };
  });
  const active = document.activeElement;
  const focus = active instanceof HTMLElement && el.contains(active) ? active : null;
  const nodes: HTMLElement[] = [];
  rows.forEach((ps, r) => {
    el.rowEls[r] ??= h('div', { class: 'prow' });
    arrange(
      el.rowEls[r],
      ps.flatMap((p, i) => (i < ps.length - 1 ? [p.el, paneHandle(p)] : [p.el])),
    );
    nodes.push(el.rowEls[r]);
    if (r === rows.length - 1) return;
    el.rowHandles[r] ??= resizeHandle('y', '', () => rowSize(el, r));
    el.rowHandles[r].setAttribute(
      ARIA.LABEL,
      `Height of row ${r + 1}: ${ps.map((p) => p.info.name).join(', ')}`,
    );
    el.rowHandles[r].setAttribute(ARIA.CONTROLS, ps.map((p) => p.el.id).join(' '));
    nodes.push(el.rowHandles[r]);
  });
  el.rowEls.length = rows.length;
  el.rowHandles.length = Math.max(0, rows.length - 1);
  el.rows = rows;
  arrange(el, nodes);
  for (const x of scrolls) {
    x.p.body.scrollTop = x.top;
    x.p.body.scrollLeft = x.left;
    if (x.tree) x.tree.scrollLeft = x.treeLeft;
  }
  if (focus?.isConnected && document.activeElement !== focus) focus.focus({ preventScroll: true });
}

/** The handle on pane `p`'s right edge (it has one while a pane follows it in its row). */
function paneHandle(p: Pane) {
  p.handle ??= resizeHandle('x', `Width of ${p.info.name}`, () => paneSize(p));
  p.handle.setAttribute(ARIA.CONTROLS, p.el.id);
  return p.handle;
}

/** Gives window `w`'s rows and panes the sizes kept for them: none while one of its panes is zoomed. */
function applySizes(w: string) {
  const el = state.windowEls.get(w);
  if (!el) return;
  const zoomed = el.hasAttribute(ZOOMED);
  const n = el.rows.length;
  let sizedH = false;
  el.rows.forEach((ps, r) => {
    const row = el.rowEls[r]!;
    // The last row and a row's last pane take what is left, so they keep no size of their own.
    const hs = zoomed || r === n - 1 ? undefined : el.sizes.h[ps[0]!.path];
    row.style.flex = hs ? `0 0 calc((100% - ${SEP * (n - 1)}px) * ${hs})` : '';
    if (hs) sizedH = true;
    let sized = false;
    ps.forEach((p, i) => {
      const ws = zoomed || i === ps.length - 1 ? undefined : el.sizes.w[p.path];
      p.el.style.flex = ws ? `0 1 calc((100% - ${SEP * (ps.length - 1)}px) * ${ws})` : '';
      if (ws) sized = true;
    });
    row.toggleAttribute('data-sized', sized);
  });
  el.toggleAttribute('data-sized-h', sizedH);
  for (const handle of $$<RszHandle>(':scope > .rsz, :scope > .prow > .rsz', el))
    syncHandle(handle);
}

/**
 * What a handle moves, measured now: {total, size, min, max} in px, `set(px)` (applied at once,
 * kept by `save()`), and `reset()` (back to the automatic layout, and kept). Null when it moves
 * nothing (its pane is a row's last, or it is no longer laid out).
 */
function paneSize(p: Pane): HandleMeasure | null {
  const el = state.windowEls.get(p.w);
  const r = el ? el.rows.findIndex((ps) => ps.includes(p)) : -1;
  const ps = r < 0 ? [] : el!.rows[r]!;
  const i = ps.indexOf(p);
  if (i < 0 || i === ps.length - 1) return null;
  const total = el!.rowEls[r]!.clientWidth - SEP * (ps.length - 1);
  const widths = ps.map((x) => x.el.getBoundingClientRect().width);
  const before = widths.slice(0, i).reduce((a, b) => a + b, 0);
  const floor = Math.min(tokenPx('--rsz-min-w'), total / ps.length);
  return {
    total,
    size: widths[i]!,
    min: floor,
    max: Math.max(floor, total - before - floor * (ps.length - 1 - i)),
    set(px) {
      // The panes before it keep the widths they have, so its left edge stays where it is.
      ps.slice(0, i).forEach((x, j) => (el!.sizes.w[x.path] = share(widths[j]!, total)));
      el!.sizes.w[p.path] = share(px, total);
      applySizes(p.w);
    },
    save: () => saveSizes(p.w),
    reset() {
      Reflect.deleteProperty(el!.sizes.w, p.path);
      applySizes(p.w);
      saveSizes(p.w);
    },
  };
}
function rowSize(el: WindowEl, r: number): HandleMeasure | null {
  const n = el.rows.length;
  if (r >= n - 1 || !el.rowEls[r]?.isConnected) return null;
  const w = el.dataset.w!;
  const total = el.clientHeight - SEP * (n - 1);
  const heights = el.rowEls.map((row) => row.getBoundingClientRect().height);
  const above = heights.slice(0, r).reduce((a, b) => a + b, 0);
  const floor = Math.min(tokenPx('--rsz-min-h'), total / n);
  return {
    total,
    size: heights[r]!,
    min: floor,
    // As far as the rows below keep their floor, so a drag shares the window's height rather than
    // growing past it.
    max: Math.max(floor, total - above - floor * (n - 1 - r)),
    set(px) {
      el.rows.slice(0, r).forEach((ps, j) => (el.sizes.h[ps[0]!.path] = share(heights[j]!, total)));
      el.sizes.h[el.rows[r]![0]!.path] = share(px, total);
      applySizes(w);
    },
    save: () => saveSizes(w),
    reset() {
      Reflect.deleteProperty(el.sizes.h, el.rows[r]![0]!.path);
      applySizes(w);
      saveSizes(w);
    },
  };
}
function chatSize(): HandleMeasure {
  const work = $('.work')!;
  const total = work.clientWidth;
  const min = tokenPx('--chat-min');
  return {
    total,
    size: $('#chat')!.getBoundingClientRect().width,
    min,
    max: Math.max(min, total - tokenPx('--pane-min')),
    set: (px) => work.style.setProperty('--chat-w', `${Math.round(px)}px`),
    save: () => store.set('chat-w', Number.parseFloat(work.style.getPropertyValue('--chat-w'))),
    reset() {
      work.style.removeProperty('--chat-w');
      store.del('chat-w');
    },
  };
}

/** A handle (role=separator) for a width ('x') or a height ('y'); `size()` is what it moves. */
function resizeHandle(axis: Axis, label: string, size: () => HandleMeasure | null) {
  const el = h('div', {
    class: 'rsz',
    role: 'separator',
    tabindex: '0',
    'aria-orientation': axis === 'x' ? 'vertical' : 'horizontal',
    'aria-label': label || null,
    title: `Drag, or ${axis === 'x' ? '← →' : '↑ ↓'} (⇧ for more); Home or a double-click resets it`,
  });
  const handle = Object.assign(el, { size });
  wireHandle(handle, axis, size, 1);
  return handle;
}

/**
 * A handle's drag (the pointer captured, so it may leave the handle; one pointer at a time), its
 * keys (arrows step it, Shift steps further, Home resets) and its double-click (resets). `dir` is
 * 1 when moving the handle right or down grows what it sizes, -1 when that shrinks it (the chat,
 * right of its handle).
 */
function wireHandle(handle: RszHandle, axis: Axis, size: () => HandleMeasure | null, dir: number) {
  handle.size = size;
  const at = (e: PointerEvent) => (axis === 'x' ? e.clientX : e.clientY);
  let drag: HandleDrag | null = null; // {id, from, start, m, moved}
  const end = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { m, moved } = drag;
    drag = null;
    handle.removeAttribute('data-drag');
    delete document.body.dataset.resizing;
    if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
    if (moved) m.save();
  };
  handle.addEventListener('pointerdown', (e) => {
    if (drag || e.button !== 0) return;
    const m = size();
    if (!m) return;
    // No text selection while it drags, and the focus stays where it was (the message box, say).
    e.preventDefault();
    drag = { id: e.pointerId, from: at(e), start: m.size, m, moved: false };
    handle.setPointerCapture(e.pointerId);
    handle.setAttribute('data-drag', '');
    document.body.dataset.resizing = axis;
  });
  handle.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const delta = (at(e) - drag.from) * dir;
    if (!drag.moved && Math.abs(delta) < DRAG_FROM) return;
    drag.moved = true;
    drag.m.set(clamp(drag.start + delta, drag.m.min, drag.m.max));
    syncHandle(handle);
  });
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
  handle.addEventListener('lostpointercapture', end);
  handle.addEventListener('dblclick', () => resetHandle(handle));
  handle.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Home') {
      e.preventDefault();
      resetHandle(handle);
      return;
    }
    const way = (
      { x: { ArrowLeft: -1, ArrowRight: 1 }, y: { ArrowUp: -1, ArrowDown: 1 } } as AxisKeys
    )[axis][e.key];
    if (!way) return;
    e.preventDefault();
    const m = size();
    if (!m) return;
    m.set(clamp(m.size + way * dir * (e.shiftKey ? RSZ_STEP_BIG : RSZ_STEP), m.min, m.max));
    m.save();
    syncHandle(handle);
  });
}
function resetHandle(handle: RszHandle) {
  handle.size()?.reset();
  syncHandle(handle);
}

/** A handle's value, for assistive tech: the share its pane, row or the chat has, in %. */
function syncHandle(handle: RszHandle | null) {
  if (!handle?.isConnected || !handle.offsetParent) return;
  const m = handle.size();
  if (!m?.total) return;
  const pct = (px: number) => Math.round((px / m.total) * PERCENT);
  const now = clamp(pct(m.size), pct(m.min), pct(m.max));
  handle.setAttribute(ARIA.VALUE_NOW, String(now));
  handle.setAttribute(ARIA.VALUE_MIN, String(pct(m.min)));
  handle.setAttribute(ARIA.VALUE_MAX, String(pct(m.max)));
  handle.setAttribute(ARIA.VALUE_TEXT, `${now}%`);
}

// ---- chat timeline ------------------------------------------------------------------------------

/** The chat's scrolling box, around the timeline. */
const TIMELINE_WRAP = '#timeline-wrap';

const chatVisible = () => !state.zoom && (!narrowMq.matches || state.chatOpen);

function loadChat() {
  const s = state.s;
  const gen = state.gen;
  if (!s) return Promise.resolve();
  return single(`${gen}:chat`, async () => {
    const res = await api.chat(s, state.chatNext);
    if (state.gen !== gen) return;
    if (res.next < state.chatNext) {
      // chat.jsonl was made again: start over.
      openSession(s, { history: 'replace' });
      return;
    }
    state.chatNext = res.next;
    appendEntries(res.entries, false);
  }).catch(noteFetchError);
}

// The chat follows its end, like a terminal, while you are at the end. Only scrolling up unpins it:
// a card grows after it is added (its run arrives, then its summary crossfades in), often before the
// scroll event of the jump to the end is delivered, and that event must not read the growth as you
// scrolling away. The end also stays in view when the timeline's box gets shorter (the approvals bar
// shows above it, or the chat is resized).
let chatPinned = true;
function followChatEnd() {
  const wrap = $(TIMELINE_WRAP)!;
  let lastTop = 0;
  wrap.addEventListener(
    'scroll',
    () => {
      chatPinned = nearBottom(wrap) || (chatPinned && wrap.scrollTop >= lastTop);
      lastTop = wrap.scrollTop;
    },
    { passive: true },
  );
  const follow = new ResizeObserver(() => {
    if (chatPinned) wrap.scrollTop = wrap.scrollHeight;
  });
  follow.observe($('#timeline')!);
  follow.observe(wrap);
}

function appendEntries(entries: ChatEntry[], initial: boolean) {
  const wrap = $(TIMELINE_WRAP)!;
  const list = $('#timeline')!;
  const stick = initial || chatPinned;
  if (initial) {
    // The history goes in silently and without motion; only what arrives later animates and is read out.
    list.classList.add('quiet');
    list.setAttribute(ARIA.LIVE, 'off');
  }
  // A status row made in this slice takes the state its acks give at once; one already on screen
  // crossfades to it.
  const batch = ++state.chatBatch;
  let activity = 0;
  for (const e of entries) {
    if (!e || typeof e !== 'object') continue;
    // Claude's ack is never an entry: it only moves the status under the line it names.
    if (e.from === FROM.CLAUDE && e.kind === 'ack') {
      applyAck(e, initial ? null : batch);
      continue;
    }
    state.chatEntries += 1;
    if (e.from !== FROM.USER) activity += 1;
    const node = entryEl(e);
    if (e.waited !== undefined && MSG_ID.test(e.waited))
      $(`#timeline > [data-id="${e.waited}"]`)?.remove();
    if (node) list.append(node);
    if (e.from === FROM.CLAUDE && typeof e.re === 'string')
      applyReply(e, node, initial ? null : batch);
  }
  chatEmpty.hidden = list.children.length > 0;
  if (stick) {
    chatPinned = true;
    wrap.scrollTop = wrap.scrollHeight;
  }
  if (initial) {
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        list.classList.remove('quiet');
        list.setAttribute(ARIA.LIVE, 'polite');
      }),
    );
  }
  if (!initial && activity && !chatVisible()) {
    state.unseen += activity;
    renderBadges();
  }
  if (chatVisible()) markSeen();
}

/** Remembers how many of this session's chat entries you have seen (the switcher's unread count). */
function markSeen() {
  if (!state.s || !state.chatLoaded || document.visibilityState !== 'visible') return;
  const seen = store.get('seen', recordOf(isNumber)) ?? {};
  if (seen[state.s] === state.chatEntries) return;
  seen[state.s] = state.chatEntries;
  store.set('seen', seen);
}

function clearUnseen() {
  markSeen();
  if (!state.unseen) return;
  state.unseen = 0;
  renderBadges();
}

/** The count of chat entries you have not seen: on the narrow Chat bar, and on ⤢ while zoom hides the chat. */
function renderBadges() {
  for (const b of $$('.chat-badge')) {
    b.hidden = state.unseen === 0 || (!!b.closest('#zoom') && !state.zoom);
    b.textContent = state.unseen > MAX_COUNT_SHOWN ? `${MAX_COUNT_SHOWN}+` : String(state.unseen);
    b.title = `${plural(state.unseen, 'new chat entry')}`;
  }
}

/** How a chat line is drawn, by `from:kind`; a guard line, from either side, by `guardEntry`. */
const ENTRY_DRAW: Readonly<Record<string, (e: ChatEntry) => HTMLElement | null>> = {
  'user:text': userText,
  'user:held': userHeld,
  'user:waiting': userWaiting,
  'user:dropped': userDropped,
  'user:run': userRun,
  'user:save': userSave,
  'user:again': userAgain,
  'user:decision': userDecision,
  'chain:run': runEntry,
  'chain:passkey': passkeyNote,
  'chain:paired': pairedNote,
  'chain:merged': mergedNote,
  'claude:text': claudeText,
  'claude:window': claudeWindow,
  'claude:ask': askEntry,
  'guard:held': resumeHeld,
};

function entryEl(e: ChatEntry): HTMLElement | null {
  if (!e || typeof e !== 'object') return null;
  const kind = `${e.from}:${e.kind}`;
  const draw = Object.hasOwn(ENTRY_DRAW, kind) ? ENTRY_DRAW[kind] : undefined;
  if (draw) return draw(e);
  if (e.kind === 'guard') return guardEntry(e);
  // An answer lands in its approval card; a summary in its run card. Without the record, the line
  // of that card says so already.
  if (e.record === false) return null;
  if (kind === 'user:answer' && RUN_ID.test(String(e.ask))) loadAsk(String(e.ask));
  if (kind === 'claude:summary' && RUN_ID.test(String(e.run))) loadRun(String(e.run));
  return null;
}

/** Who wrote an event: "You" from this page; "Script" when an older version let a script post it. */
function userWho(e: ChatEntry) {
  return e?.source === SOURCE.SCRIPT ? 'script' : 'you';
}
/** The paired device a line came from (`device` on an answer, a decision, a passkey), or null. */
function deviceOf(e: { device?: unknown }): DeviceRef | null {
  return isDeviceRef(e.device) ? { id: e.device.id, name: e.device.name } : null;
}
/** "on iPhone": where a line from a paired device was made, with the device's id as its tip. */
const onDevice = (d: DeviceRef) =>
  h(
    'span',
    { class: 'who-on', 'data-tip': `On the paired ${d.name} (${d.id}), not this page` },
    `on ${d.name}`,
  );

function meta(who: string, ts: string, device: DeviceRef | null = null) {
  const script = who === 'script';
  return h(
    'p',
    { class: 'meta' },
    h(
      'span',
      {
        class: `who${script ? ' script' : ''}`,
        'data-tip': script
          ? 'Posted to this session by a script, not this page, in an older version of tree web. Claude does not act on it without asking you.'
          : null,
      },
      who === 'you' ? 'You' : script ? 'Script' : who,
    ),
    device ? onDevice(device) : null,
    ts ? h('time', { datetime: ts, title: new Date(ts).toLocaleString() }, clock(ts)) : null,
  );
}

/** One of your lines: who and when, `kids`, then its status row when it has an id (old lines don't). */
function userLine(e: ChatEntry, cls: string, ...kids: Kids) {
  const id = MSG_ID.test(String(e.id ?? '')) ? String(e.id) : null;
  return h(
    'li',
    { class: cls, 'data-from': 'user', 'data-id': id },
    meta(userWho(e), e.ts, deviceOf(e)),
    ...kids,
    id ? statusRow(id, e) : null,
  );
}

function userText(e: ChatEntry) {
  return userLine(
    e,
    'entry',
    e.quote ? quoteChip(e.quote) : null,
    autolink(h('div', { class: 'text' }, ...typedKids(String(e.text ?? '')))),
  );
}

/**
 * A message the guard held. Claude got only the run id, never the text; the user who typed it
 * sees the text (redacted) and the guard's reason, both from the guard run. In a resumed session
 * that record stayed on the machine that saved it (`record: false`): the line says so, and
 * nothing is fetched.
 */
function userHeld(e: ChatEntry) {
  if (e.record === false) {
    return userLine(
      e,
      HELD_ENTRY,
      heldNote(
        "Held by the guard. Claude didn't read it. Its record, with the text and the guard's reason, stayed on the machine that saved this session.",
      ),
    );
  }
  const view = heldView((r) => r.text);
  view.load(String(e.run ?? ''), 0);
  // It waited, and was given up (`waited`): the reason in its record is only why it had to wait.
  if (e.failed && e.waited !== undefined) {
    const again: HTMLElement = h(
      'button',
      { type: 'button', class: LINK_BTN, onclick: () => editAgain(e, view.text, again) },
      'Edit and send again',
    );
    return userLine(
      e,
      HELD_ENTRY,
      aboutOf(e),
      view.text,
      heldNote(
        "Could not be checked: the guard tried several times and could read other texts, but not this one. Claude didn't get it. ",
        again,
      ),
    );
  }
  return userLine(
    e,
    HELD_ENTRY,
    view.text,
    heldNote(
      e.failed
        ? "Not checked: the guard could not run, so Claude didn't get it. Send it again once it runs."
        : "Held by the guard. Claude didn't read it; if it was you, confirm in the terminal.",
    ),
    view.why,
  );
}

/** What one of your lines that Claude did not get is about: the line it quotes, or its ❓. */
const aboutOf = (e: ChatEntry) =>
  e.quote
    ? quoteChip(e.quote)
    : e.q === undefined
      ? null
      : h(
          'p',
          { class: 'text' },
          h('span', { class: 'dim mono' }, `${splitPane(String(e.pane ?? '')).name} `),
          h('span', { class: 'qmark' }, askMark(e.q)),
          ' in words:',
        );

/**
 * Edit and send again: the text of line `e` back where it was typed, its ❓'s own words when that is
 * still open, else the message box, after what is typed there already.
 */
async function editAgain(e: ChatEntry, from: HTMLElement, opener: HTMLElement) {
  const run = state.runs.get(String(e.run));
  const out = Array.isArray(run?.output) ? (run.output as GuardVerdict[]) : [];
  const text = out[0]?.text ?? from.textContent;
  const { pane, q } = e;
  if (pane !== undefined && q !== undefined && pendingDecision(pane, q)) {
    Object.assign(draftOf(`${pane}#${q}`), { option: null, other: true, text });
    await openWaiting({ pane, q, opener });
    return;
  }
  msg.value = msg.value.trim() ? `${msg.value}\n\n${text}` : text;
  autosize();
  msg.focus();
}

/** An answer in words that still waited for the guard when its ❓ was decided. */
function userDropped(e: ChatEntry) {
  const says = heldNote(
    'Not sent: the question was decided, or is gone, before the guard could check this answer.',
  );
  if (e.record === false) return userLine(e, HELD_ENTRY, aboutOf(e), says);
  const view = heldView((r) => r.text);
  view.load(String(e.run ?? ''), 0);
  return userLine(e, HELD_ENTRY, aboutOf(e), view.text, says);
}

/** Until when a waiting message waits, as far as that is known. */
const waitWhen = () => {
  const until = current()?.blocked?.until;
  return until === undefined ? 'now; it is tried again every minute' : `until ${until}`;
};
const WAIT_WHEN = 'wait-when';

/**
 * A message or an answer in words the guard could not check yet: its text, that it waits and until when. The line
 * that settles it (`waited`) takes its place (`appendEntries`).
 */
function userWaiting(e: ChatEntry) {
  const says = (...what: Kids) =>
    h(
      'p',
      { class: HELD_NOTE, 'data-waits': '' },
      h('span', { 'aria-hidden': 'true' }, '… '),
      ...what,
    );
  if (e.record === false)
    return userLine(
      e,
      HELD_ENTRY,
      says('This message still waited for the guard when the session was saved. Send it again.'),
    );
  const view = heldView((r) => r.text);
  view.load(String(e.run ?? ''), 0);
  return userLine(
    e,
    HELD_ENTRY,
    aboutOf(e),
    view.text,
    says(
      'Waiting: the guard can’t check it ',
      h('span', { class: WAIT_WHEN }, waitWhen()),
      '. Claude gets it once it is checked.',
    ),
  );
}

const HELD_ENTRY = 'entry held';
const heldNote = (...says: Kids) =>
  h('p', { class: HELD_NOTE }, h('span', { class: 'x' }, '✗'), ' ', ...says);

/**
 * A held text and the guard's reason, empty until `load(id, n)` puts verdict `n` of guard run `id`
 * in them: from the runs read already, else fetched. `said`: the text to show of a verdict.
 */
function heldView(said: (r: GuardVerdict) => string, tag: 'div' | 'span' = 'div') {
  const text = h(tag, { class: 'text' }, '…');
  const why = h('p', { class: 'held-why' });
  const show = (run: Run, n: number) => {
    const r = Array.isArray(run.output) ? run.output[n] : undefined;
    fill(text, ...typedKids(r ? said(r) : ''));
    why.textContent = r?.reason ? `Why: ${r.reason}` : '';
  };
  const load = (id: string, n: number) => {
    const known = state.runs.get(id);
    const s = state.s;
    if (known) show(known, n);
    else if (RUN_ID.test(id) && s) {
      api
        .run(s, id)
        .then((run) => {
          if (state.s !== s) return;
          state.runs.set(id, run);
          show(run, n);
        })
        .catch(noteFetchError);
    }
  };
  return { text, why, load };
}

/** Who wrote a line a resume held, as its marker says (`was`). */
const WAS: Readonly<Record<NonNullable<ChatEntry['was']>, string>> = {
  user: 'you',
  chain: 'Chain',
  claude: 'Claude',
};

/** A chat line parsed, or null when it isn't JSON as code writes it: parsed, it could hide a key written twice. */
function asWritten(raw: string): Record<string, unknown> | null {
  try {
    const line: unknown = JSON.parse(raw);
    return isObject(line) && JSON.stringify(line) === raw ? line : null;
  } catch {
    return null;
  }
}

/**
 * What a held chat line said, for its marker `e`: its text as typed, then every other field but the
 * time and the writer when the marker shows them already. A line not written by code (`asWritten`)
 * shows as it is.
 */
function heldLineText(raw: string, e: ChatEntry): string {
  const line = asWritten(raw);
  if (!line) return raw;
  const { text, ...rest } = line;
  if (e.ts) delete rest.ts;
  if (e.was) delete rest.from;
  if (rest.kind === 'text') delete rest.kind;
  const said = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
  const fields = Object.entries(rest).map(([key, v]) => `${key}: ${said(v)}`);
  return [...(text === undefined ? [] : [said(text)]), ...fields].join('\n');
}

/** What the marker of a held line says, and of a name that kept `files` files out: closed, and gone. */
const HELD_SAYS = {
  closed: "Claude doesn't get it. Open it to read the text and why.",
  gone: "Claude doesn't get it. Its text and the guard's reason stayed on the machine that resumed it.",
};
const heldNameSays = (files: number): typeof HELD_SAYS => {
  const left =
    files === 1
      ? "A file was left out for its name, which Claude doesn't get."
      : `${String(files)} files were left out for a name, which Claude doesn't get.`;
  return {
    closed: `${left} Open it to read the name and why.`,
    gone: `${left} The name and the guard's reason stayed on the machine that resumed it.`,
  };
};

/**
 * The marker of a chat line the guard held on a resume, in that line's place, or
 * of a file or a window left out for its name, at the chat's end (`files`). Claude gets neither
 * its text nor the judge's reason; you open it to read both, from the resume's guard record. A save
 * leaves that record out, so after the next resume the marker stays and says its text is on another
 * machine (`record: false`), with nothing to open.
 */
function resumeHeld(e: ChatEntry) {
  const says = 'Held by the guard on resume';
  const said = e.files ? heldNameSays(e.files) : HELD_SAYS;
  const entry = (...kids: Kids) =>
    h(
      'li',
      { class: HELD_ENTRY, 'data-from': FROM.GUARD },
      meta(e.was ? WAS[e.was] : e.files ? 'The guard' : 'Unknown', e.ts),
      ...kids,
    );
  if (e.record === false) return entry(heldNote(`${says}. ${said.gone}`));
  const view = heldView((r) => heldLineText(r.text, e));
  const fold = h(
    'details',
    { class: HELD_FOLD },
    h(
      'summary',
      {},
      h('span', { class: 'pin-l' }, says),
      h('span', { class: 'pin-n' }, said.closed),
    ),
    h('div', { class: 'held-b' }, view.text, view.why),
  );
  fold.addEventListener('toggle', () => {
    if (fold.open) view.load(String(e.run ?? ''), e.n ?? 0);
  });
  return entry(fold);
}

/**
 * The one line in place of a run's or an approval's card whose record isn't here (`record: false`):
 * what it is, and why when a resume held it. Nothing is fetched, and there is nothing to press.
 */
const noRecord = (what: string, id: string, e: ChatEntry) =>
  h(
    'p',
    { class: 'text' },
    `${what} `,
    h('code', {}, id),
    e.resume_held ? ': held by the guard on resume' : ": its record isn't here",
    h('time', { datetime: e.ts, title: new Date(e.ts).toLocaleString() }, clock(e.ts)),
  );

function quoteChip(q: { pane: string; node: string }) {
  const { name } = splitPane(q.pane);
  return h(
    'button',
    {
      type: 'button',
      class: 'chip press',
      title: 'Show this line in its pane',
      onclick: () => revealNode(String(q.pane), String(q.node)),
    },
    h('span', { class: 'chip-t' }, `${name} › ${q.node}`),
  );
}

/** Your Run request: the step, and under it the status row, which follows Claude from Sent on. */
function userRun(e: ChatEntry) {
  return userLine(e, 'entry', h('p', { class: 'text' }, 'Run ', h('code', {}, String(e.step))));
}

/**
 * Your Save and close whose save was ✗: the session stayed open, and Claude, handed this
 * line by its watch, answers it with a summary in that save's card (the status row links it).
 */
function userSave(e: ChatEntry) {
  return userLine(
    e,
    'entry',
    h(
      'p',
      { class: 'text' },
      'Save and close: not saved, so the session stays open (run ',
      h('code', {}, String(e.run ?? '')),
      ')',
    ),
  );
}

/** Your Ask again on an expired approval; Claude's new card follows. */
function userAgain(e: ChatEntry) {
  const id = String(e.ask ?? '');
  const show = { type: 'button', class: LINK_BTN, onclick: () => reviewAsk(id) } as const;
  const text = h(
    'p',
    { class: 'text' },
    'Ask me again: ',
    h('button', show, 'the expired approval'),
  );
  return userLine(e, 'entry', text);
}

/**
 * The guard's judge turned off or on: your line, with the status row Claude's ack moves on
 * (`tw watch` hands it to Claude, who says so in the terminal); or Claude's note, for `tw guard --on`.
 */
function guardEntry(e: ChatEntry) {
  if (e.from === FROM.CLAUDE)
    return noteEntry(
      'claude',
      e.ts,
      'Claude turned the guard’s LLM judge back on from the terminal (',
      h('code', {}, 'tw guard --on'),
      '). ',
    );
  const said =
    e.mode === GUARD_MODE.OFF
      ? 'Turned the guard’s LLM judge off in this session, with your passkey. Redaction and code’s holds still run.'
      : 'Turned the guard’s LLM judge back on.';
  return userLine(e, 'entry guard-line', h('p', { class: 'text' }, said));
}

/**
 * A ❓ answered: `ui-tree ❓1 → b · its label` for an option (the label once its run is known), or
 * `ui-tree ❓1 in words: …` for an answer in words, which changes nothing until Claude acts on it.
 */
function userDecision(e: ChatEntry) {
  const pane = h('span', { class: 'dim mono' }, `${splitPane(String(e.pane ?? '')).name} `);
  const mark = h('span', { class: 'qmark' }, askMark(e.q));
  if (typeof e.other === 'string') {
    return userLine(
      e,
      'entry',
      autolink(h('div', { class: 'text' }, pane, mark, ' in words: ', ...typedKids(e.other))),
    );
  }
  const label = h('span', { class: 'dim', 'data-decision-run': String(e.run ?? '') });
  const applied = state.runs.get(e.run!)?.output?.applied?.label;
  if (applied) label.textContent = ` · ${applied}`;
  return userLine(
    e,
    'entry',
    h('p', { class: 'text' }, pane, mark, ` → ${String(e.option ?? '')}`, label),
  );
}

/** Claude's line: markdown, as the server rendered it (`html`); plain text from an older server. */
function claudeText(e: ChatEntry) {
  return h(
    'li',
    { class: 'entry', 'data-from': 'claude' },
    meta('Claude', e.ts),
    typeof e.html === 'string'
      ? h('div', { class: 'md say' }, serverHtml(e.html))
      : autolink(h('p', { class: 'text' }, ...withChips(String(e.text ?? '')))),
  );
}

// ---- message status -----------------------------------------------------------------------------
// Under each of your lines that has an id: how far Claude is with it. Three writers put
// `claude:ack` lines in the chat: `tw watch` (delivered: it handed the line to Claude's Monitor),
// `tw ack` (received, working with a note, done) and a chain Claude started with `--re` (working,
// its note naming the chain, then done with the `run` that answered the line). Claude also names
// your line in a reply (`send --re`, `summarize --re`). The chat comes in slices (?from=n), so the
// page applies each one to the row already on screen: Sent → Delivered → Read by Claude → Claude
// is working: <note> → Answered ↓ (↑ when the answer is above: a run's card, with its summary or
// the run itself), or Done when Claude finished without a reply. A held line shows no row while it
// is only sent. A late `delivered` or `received` never takes a row back, and a reply stays linked
// through a later `working`. The row is aria-live="off": the timeline is polite and would read
// every change out.

const STATUS_MS = 150;

function statusRow(id: string, e: ChatEntry) {
  const row = h('p', { class: 'mstat', 'aria-live': 'off' });
  const msg: MsgStatus = {
    id,
    row,
    held: e.kind === 'held' || e.kind === 'waiting' || e.kind === 'dropped',
    state: MSG_STATE.SENT,
    note: '',
    reply: null, // {el} Claude's line, or {run} the run whose card answers (chain: the run itself)
    batch: state.chatBatch, // the slice that drew it: acks in that same slice need no crossfade
    key: '',
  };
  state.msgs.set(id, msg);
  paintStatus(msg, false);
  return row;
}

/** An ack from Claude; `batch` is the slice it came in (null for the history, which never moves). */
function applyAck(e: ChatEntry, batch: number | null) {
  const msg = state.msgs.get(String(e.re ?? ''));
  if (!msg) return;
  if (e.state === MSG_STATE.DELIVERED) {
    if (msg.state !== MSG_STATE.SENT) return;
    msg.state = MSG_STATE.DELIVERED;
  } else if (e.state === MSG_STATE.RECEIVED) {
    if (msg.state !== MSG_STATE.SENT && msg.state !== MSG_STATE.DELIVERED) return;
    msg.state = MSG_STATE.RECEIVED;
  } else if (e.state === MSG_STATE.WORKING) {
    msg.state = MSG_STATE.WORKING;
    msg.note = typeof e.note === 'string' ? e.note : '';
  } else if (e.state === MSG_STATE.DONE) {
    // A chain that answered the line itself names its run: that run's card is the answer.
    if (RUN_ID.test(String(e.run ?? ''))) msg.reply = { run: String(e.run), chain: true };
    msg.state = msg.reply ? MSG_STATE.ANSWERED : MSG_STATE.DONE;
  } else return;
  paintStatus(msg, batch !== null && msg.batch !== batch);
}

/** A reply that names your line: Claude's line (`node`), or a summary in its run's card. */
function applyReply(e: ChatEntry, node: HTMLElement | null, batch: number | null) {
  const msg = state.msgs.get(String(e.re ?? ''));
  const reply =
    e.kind === 'summary'
      ? RUN_ID.test(String(e.run))
        ? { run: String(e.run) }
        : null
      : node
        ? { el: node }
        : null;
  if (!msg || !reply) return;
  msg.reply = reply;
  msg.state = MSG_STATE.ANSWERED;
  paintStatus(msg, batch !== null && msg.batch !== batch);
}

function paintStatus(msg: MsgStatus, animate: boolean) {
  const { row } = msg;
  const key = `${msg.state}\u0000${msg.note}`;
  row.dataset.state = msg.state;
  row.toggleAttribute('data-busy', msg.state === MSG_STATE.WORKING);
  // A held line says so itself; its row shows once Claude has been told (Delivered) or saw it.
  row.hidden = msg.held && msg.state === MSG_STATE.SENT;
  const next = h('span', { class: 'mstat-t' }, ...statusKids(msg));
  if (animate && key !== msg.key && row.isConnected && row.firstElementChild)
    crossfade(row, next, STATUS_MS);
  else row.replaceChildren(next);
  msg.key = key;
}

function statusKids(msg: MsgStatus) {
  const glyph = (g: string) => h('span', { class: 'mstat-g', 'aria-hidden': 'true' }, g);
  if (msg.state === MSG_STATE.DELIVERED) {
    return msg.held ? [glyph('✓'), 'Claude was told it was held'] : [glyph('✓✓'), 'Delivered'];
  }
  if (msg.state === MSG_STATE.RECEIVED) {
    return msg.held ? [glyph('✓'), 'Claude saw that it was held'] : [glyph('✓✓'), 'Read by Claude'];
  }
  if (msg.state === MSG_STATE.WORKING) {
    const note = msg.note ? [': ', h('span', { class: 'mstat-note' }, ...withChips(msg.note))] : [];
    return [glyph('◌'), 'Claude is working', ...note];
  }
  if (msg.state === MSG_STATE.DONE) return [glyph('✓✓'), 'Done'];
  if (msg.state === MSG_STATE.ANSWERED) {
    return [
      glyph('✓✓'),
      h(
        'button',
        {
          type: 'button',
          class: LINK_BTN,
          'aria-label': msg.reply?.chain
            ? 'Answered: show the run that answered it'
            : 'Answered: show Claude’s reply',
          onclick: () => showReply(msg),
        },
        'Answered',
        h('span', { 'aria-hidden': 'true' }, replyAbove(msg) ? ' ↑' : ' ↓'),
      ),
    ];
  }
  return [glyph('✓'), 'Sent'];
}

/** The reply's timeline entry: Claude's line, or the card of the run that summarized or answered it. */
function replyEntry(msg: MsgStatus) {
  if (msg.reply?.run) return state.cards.get(msg.reply.run) ?? null;
  return msg.reply?.el ?? null;
}

function replyAbove(msg: MsgStatus) {
  const li = msg.row.closest('li');
  const reply = replyEntry(msg);
  return Boolean(
    li?.isConnected &&
    reply?.isConnected &&
    li.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_PRECEDING,
  );
}

/** Answered: the reply (Claude's line, or the run's card) in view, flashed once and focused. */
function showReply(msg: MsgStatus) {
  const li = replyEntry(msg);
  if (!li?.isConnected) return;
  const target = msg.reply!.run ? ($('.card', li) ?? li) : li;
  // While the approvals bar shows, the reply lands a little under it rather than against its edge.
  target.style.scrollMarginTop = $('#asks-bar')!.hidden ? '' : 'var(--s2)';
  target.scrollIntoView({ block: 'nearest', behavior: reduceMotion.matches ? 'auto' : 'smooth' });
  arrive(target);
  target.tabIndex = -1;
  target.focus({ preventScroll: true });
}

function claudeWindow(e: ChatEntry) {
  const id = String(e.window ?? '');
  return noteEntry(
    'claude',
    e.ts,
    'Claude opened ',
    h('span', { class: 'mono' }, windowLabel(id)),
    ' — ',
    h('button', { type: 'button', class: LINK_BTN, onclick: () => showWindow(id) }, 'Open'),
  );
}

/** What happened on `device`, and how to undo it. */
const orRevoke = (what: string, device: DeviceRef) => [
  `${what} If that wasn’t you, revoke it in `,
  h(
    'button',
    { type: 'button', class: 'link-btn press', onclick: () => openPair() },
    'Pair a phone',
  ),
  ' or with ',
  h('code', {}, twCommand(`revoke ${device.id}`)),
  '.',
];

/** A phone paired: it can answer the bell, and set up a passkey that approves. */
function pairedNote(e: ChatEntry) {
  const device = deviceOf(e);
  return device
    ? noteEntry(
        'chain',
        e.ts,
        ...orRevoke(`${device.name} (${device.id}) was paired with this computer.`, device),
      )
    : null;
}

/** A request the session opened was merged: the host said so. */
function mergedNote(e: ChatEntry) {
  const repo = repoNamed(String(e.repo));
  const n = String(e.n);
  const link = repo && refLink(repo, `${repo.name}${wordsOf(repo).mark}${n}`, '!', n);
  return noteEntry('chain', e.ts, link ?? `${String(e.repo)}!${n}`, ' was merged.');
}

/** A passkey set up: this page's (`tw passkey reset` removes it) or a paired device's (Revoke). */
function passkeyNote(e: ChatEntry) {
  const device = deviceOf(e);
  const said = device
    ? orRevoke(
        `A passkey for approvals was set up on the paired ${device.name} (${device.id}).`,
        device,
      )
    : [
        'A passkey for approvals was set up on this server. If that wasn’t you, run ',
        h('code', {}, twCommand('passkey reset')),
        '.',
      ];
  return noteEntry('chain', e.ts, ...said);
}

const NOTE_ENTRY = 'entry note';
/** A note in the chat from Claude or a chain (no status row): what it says, then its time. */
function noteEntry(from: 'claude' | 'chain', ts: string, ...said: Kids) {
  return h(
    'li',
    { class: NOTE_ENTRY, 'data-from': from },
    h(
      'p',
      { class: 'text' },
      ...said,
      h('time', { datetime: ts, title: new Date(ts).toLocaleString() }, clock(ts)),
    ),
  );
}

// ---- approvals ----------------------------------------------------------------------------------
// Claude asks (tw ask) before an outward action: a push, an MR, a GitLab comment, closing an
// issue. Approve signs this one request with the passkey (Touch ID, or the Mac password), which
// the server checks and `tw ask` checks again; Decline needs no passkey. A text message is never
// an approval.

const ASK_LABEL: Partial<Record<string, string>> = {
  push: 'Push',
  mr: 'Merge request',
  comment: 'Comment',
  close: 'Close issue',
  other: 'Other action',
  watch: 'Stop watching',
  steps: 'Commands from the store',
};
const ASK_DONE: Partial<Record<AskView['state'], string>> = {
  approved: '✓ Approved with your passkey. Claude goes on.',
  declined: 'Declined. Claude won’t do it.',
  expired: 'Expired before an answer. Claude won’t do it without asking again.',
  cancelled: 'Answered in the terminal.',
};
/** An answered approval's line; one a paired device answered says on which. */
function askDone(a: AskView) {
  const on = a.device ? deviceOf(a) : null;
  if (on && a.state === ASK_STATE.APPROVED)
    return `✓ Approved on ${on.name} with its passkey. Claude goes on.`;
  if (on && a.state === ASK_STATE.DECLINED) return `Declined on ${on.name}. Claude won’t do it.`;
  return ASK_DONE[a.state] ?? a.state;
}
/** WebAuthn needs a host name: on 127.0.0.1 the page offers the same view on localhost. */
const onLocalhost = () => location.hostname === 'localhost';
const localhostUrl = () =>
  `${location.protocol}//localhost:${location.port}${location.pathname}${location.search}`;

function askEntry(e: ChatEntry) {
  const id = String(e.ask ?? '');
  const gone = e.record === false;
  const li: TimelineLi = h(
    'li',
    { class: gone ? NOTE_ENTRY : 'entry', 'data-from': 'claude', 'data-ask': id },
    gone
      ? noRecord('Approval', id, e)
      : h('p', { class: 'card-pending' }, `◌ loading approval ${id}`),
  );
  li.ts = e.ts;
  state.asks.set(id, { record: null, li });
  if (RUN_ID.test(id) && !gone) loadAsk(id);
  return li;
}

function loadAsk(id: string) {
  const s = state.s;
  const gen = state.gen;
  if (!s) return Promise.resolve();
  return single(`${gen}:ask:${id}`, async () => {
    const record = await api.ask(s, id);
    if (state.gen !== gen) return;
    const known = state.asks.get(id);
    if (!known) return;
    const before = known.record;
    known.record = record;
    // Drawn again when it was answered, its text changed, or a pinned copy stopped (or started)
    // being as asked.
    if (
      before?.state !== record.state ||
      askSig(before) !== askSig(record) ||
      !known.li.querySelector('.ask-card')
    )
      renderAsk(known.li, record, before?.state);
    renderAsksBar();
  }).catch(noteFetchError);
}

/**
 * One line pinned over the chat while approvals wait; Review scrolls to the first and flashes it.
 * The bar takes its height from the timeline's box, above it: when it comes or goes, what you were
 * reading stays where it was (followChatEnd keeps the end in view while the chat follows it).
 */
function renderAsksBar() {
  const bar = $('#asks-bar')!;
  const wrap = $(TIMELINE_WRAP)!;
  const before = bar.hidden ? 0 : bar.offsetHeight;
  const pending = [...state.asks.values()].filter((x) => x.record?.state === ASK_STATE.PENDING);
  bar.hidden = !pending.length;
  if (pending.length) {
    const first = pending[0]!;
    fill(
      bar,
      h(
        'span',
        {},
        `${plural(pending.length, 'approval')} waiting: `,
        h('strong', {}, first.record!.title),
      ),
      h(
        'button',
        { type: 'button', class: 'btn press', onclick: () => reviewAsk(first.record!.id) },
        'Review',
      ),
    );
  }
  const grew = (bar.hidden ? 0 : bar.offsetHeight) - before;
  if (grew && !chatPinned) wrap.scrollTop += grew;
}

/**
 * Review (the asks bar, or Review in chat in Waiting on you): the approval's card in the middle of
 * the chat, flashed once, its first answer focused. The chat shows first when zoom or a narrow
 * screen hides it. False when the card is not in the chat (yet).
 */
function reviewAsk(id: string) {
  const known = state.asks.get(id);
  const card = known && $('.ask-card', known.li);
  if (!card) return false;
  if (state.zoom) {
    state.zoom = null;
    applyZoom();
  }
  if (narrowMq.matches && !state.chatOpen) setChatOpen(true);
  card.scrollIntoView({ block: 'center', behavior: reduceMotion.matches ? 'auto' : 'smooth' });
  arrive(card);
  (
    $('.ask-approve, .ask-setup', card) ??
    $('.ask-actions a, .ask-actions button', card) ??
    card
  )?.focus({ preventScroll: true });
  return true;
}

/**
 * An approval's card: the action, expiry, title and detail; while it waits, what it would post
 * (its pinned copies folded, as on a paired phone: client.ts pinFolds) and its answers;
 * once answered, how. A redraw keeps the folds that were open open.
 */
function renderAsk(li: TimelineLi, a: AskView, was?: AskView['state']) {
  const pending = a.state === ASK_STATE.PENDING;
  const status = h('p', { class: 'ask-status', role: 'status', 'aria-live': 'polite' });
  const detail = h('div', { class: 'md' });
  detail.append(serverHtml(String(a.detail_html ?? '')));
  const pins = pending
    ? pinFolds(a.pins ?? [], (html) => serverHtml(html), $('.ask-card', li))
    : null;
  const actions = h('div', { class: 'ask-actions' });
  if (pending) {
    if (!onLocalhost()) {
      fill(
        actions,
        h(
          'a',
          { class: 'btn btn-solid press', href: localhostUrl() },
          'Open on localhost to approve',
        ),
        h(
          'button',
          { type: 'button', class: 'btn press', onclick: () => declineAsk(a.id, status) },
          'Decline',
        ),
      );
      status.textContent = 'A passkey works on localhost only (WebAuthn can’t use an IP address).';
    } else if (!a.passkey) {
      fill(
        actions,
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-solid press ask-setup',
            onclick: (ev) => setUpPasskey(ev.currentTarget, status, a.id),
          },
          'Set up Touch ID for approvals',
        ),
        h(
          'button',
          { type: 'button', class: 'btn press', onclick: () => declineAsk(a.id, status) },
          'Decline',
        ),
      );
      status.textContent = 'Once, on this Mac: approvals are signed with a passkey.';
    } else {
      fill(
        actions,
        h(
          'button',
          // A changed copy's line describes Approve: it can't count (the server refuses it, 409).
          {
            type: 'button',
            class: 'btn btn-solid press ask-approve',
            'data-tip': 'Touch ID, or your Mac password when Touch ID isn’t available',
            'aria-describedby': pins?.warns || null,
            onclick: (ev) => approveAsk(a, ev.currentTarget, status),
          },
          'Approve (Touch ID)',
        ),
        h(
          'button',
          { type: 'button', class: 'btn press', onclick: () => declineAsk(a.id, status) },
          'Decline',
        ),
      );
    }
  }
  if (a.again)
    fill(
      actions,
      h(
        'button',
        {
          type: 'button',
          class: 'btn press',
          'data-tip': 'Claude asks the same once more, if nothing it covers has changed',
          onclick: (ev) => askAgain(a.id, ev.currentTarget, status),
        },
        'Ask again',
      ),
    );
  const until = pending
    ? h(
        'time',
        {
          'data-until': a.expires,
          datetime: a.expires,
          title: `Expires at ${new Date(a.expires).toLocaleTimeString()}`,
        },
        `expires in ${remaining(a.expires)}`,
      )
    : h('time', { datetime: a.answered_at ?? a.created }, clock(a.answered_at ?? a.created));
  const card = h(
    'article',
    { class: 'ask-card', 'data-state': a.state, 'aria-label': `Approval: ${a.title}` },
    h(
      'p',
      { class: 'ask-h' },
      h('span', {}, `Approval · ${ASK_LABEL[a.action] ?? a.action}`),
      until,
    ),
    h('p', { class: 'ask-title' }, a.title),
    h('div', { class: 'ask-detail' }, detail),
    pins?.folds,
    pending ? null : h('p', { class: 'done' }, askDone(a)),
    pending || a.again ? [actions, status] : null,
  );
  if (was === ASK_STATE.PENDING && !pending) crossfade(li, card);
  else li.replaceChildren(card);
}

setInterval(() => {
  for (const el of $$('[data-until]'))
    el.textContent = `expires in ${remaining(el.dataset.until!)}`;
}, MS_PER_SECOND);

/** A WebAuthn refusal in plain words: a cancelled Touch ID prompt is "try again", not an error. */
function webauthnError(err: unknown) {
  if (field(err, 'name') === 'NotAllowedError')
    return 'Touch ID was cancelled or timed out. Try again.';
  if (field(err, 'name') === 'InvalidStateError')
    return 'This Mac has a passkey for tree web already.';
  return String(field(err, 'message') ?? err);
}

async function setUpPasskey(btn: HTMLButtonElement, status: HTMLElement, askId: string | null) {
  const s = state.s!;
  btn.setAttribute(ARIA.BUSY, 'true');
  status.classList.remove('is-error');
  status.textContent = WAITING_FOR_TOUCH_ID;
  try {
    await api.passkeyRegister(s, await createPasskey(await api.passkeyChallenge(s)));
    if (state.s === s && askId) await loadAskAgain(askId);
    return true;
  } catch (err) {
    btn.removeAttribute(ARIA.BUSY);
    status.classList.add('is-error');
    status.textContent = webauthnError(err);
    return false;
  }
}

/** Draws an ask again from the server (after the passkey is set up, or Ask again was pressed). */
async function loadAskAgain(id: string) {
  const known = state.asks.get(id);
  if (!known) return;
  known.record = await api.ask(state.s!, id);
  renderAsk(known.li, known.record);
  renderAsksBar();
  $('.ask-approve', known.li)?.focus();
}

/** Approves `a` as its card shows it: the server refuses when its text is another by now. */
async function approveAsk({ id, shown }: AskView, btn: HTMLButtonElement, status: HTMLElement) {
  const s = state.s!;
  btn.setAttribute(ARIA.BUSY, 'true');
  status.classList.remove('is-error');
  status.textContent = WAITING_FOR_TOUCH_ID;
  try {
    const assertion = await signWithPasskey(await api.askChallenge(s, id, shown));
    status.textContent = 'Checking…';
    await api.answer(s, id, { answer: 'approve', assertion });
    if (state.s === s) loadAsk(id);
  } catch (err) {
    btn.removeAttribute(ARIA.BUSY);
    status.classList.add('is-error');
    status.textContent = webauthnError(err);
    // As on a phone, a 409 reads the approval again: it may be news the card hasn't drawn (a pinned
    // copy changed, which no event announces). A card drawn again keeps the server's reason.
    if (err instanceof HttpError && err.status === HTTP.CONFLICT && state.s === s) {
      await loadAsk(id);
      const li = state.asks.get(id)?.li;
      const now = li ? $('.ask-status', li) : null;
      if (now && now !== status) {
        now.classList.add('is-error');
        now.textContent = status.textContent;
      }
    }
  }
}

/** Ask again on an expired approval: a line for Claude, or the server's reason why not (409). */
async function askAgain(id: string, btn: HTMLButtonElement, status: HTMLElement) {
  btn.setAttribute(ARIA.BUSY, 'true');
  status.classList.remove('is-error');
  try {
    await api.event(state.s!, { kind: 'again', ask: id });
    await loadAskAgain(id);
  } catch (err) {
    btn.removeAttribute(ARIA.BUSY);
    status.classList.add('is-error');
    status.textContent = errorMessage(err);
  }
}

async function declineAsk(id: string, status: HTMLElement) {
  try {
    await api.answer(state.s!, id, { answer: 'decline' });
    loadAsk(id);
  } catch (err) {
    status.classList.add('is-error');
    status.textContent = errorMessage(err);
  }
}

// ---- pair a phone -------------------------------------------------------------------------------
// `tw pair`, `tw devices` and `tw revoke` on the page, with the same files and rules (but this
// computer's passkey agrees to each phone, once it has one): a modal
// opened from the keys popover (^B ?) or a device's passkey note. Opening it makes a new one-time
// code (it replaces any live one, as tw pair does) and shows step 1, the setup page's QR with the
// authority's SHA-256 to compare, and step 2, the pairing link's QR with its expiry counting down;
// then the paired devices, each with Revoke (asked twice). While it is open it reads GET /api/phone
// every 2 s, so a phone that pairs shows at once. The code comes in POST pair's answer only. Closing
// it (Done, ×, Esc) drops its code when no phone used it (POST pair/cancel), so with no phone
// paired nothing listens on the LAN from then on, not for the rest of the code's 5 minutes.

const pairDlg = $<HTMLDialogElement>('#pair')!;
const pairBody = $('#pair-body')!;
const pairLive = $('#pair-live')!;
const PAIR_POLL_MS = 2000;

interface PairUi {
  /** The code this dialog made, or null while it comes or after an error. */
  made: PairStart | null;
  /** Its code, as soon as POST pair answers (`made` waits for the device list too): closing drops it. */
  code: string | null;
  /** The devices paired when it was made: one not in it is the phone that used the code. */
  before: Set<string>;
  /** The phone that used it, once one did. */
  usedBy: PairedDevice | null;
  state: PhoneState | null;
  error: string;
  /** Bumped per open and per new code: an answer for an older one is dropped. */
  gen: number;
  tick: number;
  poll: number;
  opener: HTMLElement | null;
}
const pairUi: PairUi = {
  made: null,
  code: null,
  before: new Set(),
  usedBy: null,
  state: null,
  error: '',
  gen: 0,
  tick: 0,
  poll: 0,
  opener: null,
};

/**
 * A list of paired devices, each with Revoke (asked twice). Pair a phone's and ^B ?'s Your phone
 * share one row and one revoke; each draws, reloads and reports in its own place.
 */
interface DevList {
  /** The device whose Revoke asks "sure?". */
  confirm: string | null;
  /** Holds its rows: the focus moves inside it. */
  box: HTMLElement;
  /** Says how a revoke went. */
  live: HTMLElement;
  draw: () => void;
  /** Reads the devices again after a revoke. */
  reload: () => Promise<void>;
  /** Takes the focus after a revoke. */
  next: () => HTMLElement | null;
}
const pairList: DevList = {
  confirm: null,
  box: pairBody,
  live: pairLive,
  draw: () => renderPairDevices(),
  reload: () => loadPhone(),
  next: () => $('.pair-new', pairBody),
};

/** Opens Pair a phone and makes a new code. */
function openPair(
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null,
) {
  if (pairDlg.open) return;
  if (keysPop.matches(':popover-open')) keysPop.hidePopover();
  Object.assign(pairUi, { state: null, opener });
  pairList.confirm = null;
  pairDlg.showModal();
  newPairing();
  pairUi.tick = setInterval(renderPairExpiry, MS_PER_SECOND);
  pairUi.poll = setInterval(loadPhone, PAIR_POLL_MS);
}

/** A new one-time code (POST pair), then the devices paired by then. */
async function newPairing() {
  const gen = ++pairUi.gen;
  Object.assign(pairUi, { made: null, usedBy: null, error: '' });
  renderPairSteps();
  try {
    const { sign } = await api.pairChallenge();
    if (sign && !onLocalhost())
      throw new Error('a passkey works on localhost only: open this page on localhost to pair.');
    if (sign) renderPairSteps(WAITING_FOR_TOUCH_ID);
    const made = await api.pair(
      sign ? { challenge: sign.challenge, assertion: await signWithPasskey(sign) } : {},
    );
    if (!pairDlg.open) {
      dropPairing(made.code); // closed while it came: nobody saw it
      return;
    }
    if (gen === pairUi.gen) pairUi.code = made.code;
    const state = await api.phone();
    if (gen !== pairUi.gen) return;
    Object.assign(pairUi, { made, state, before: new Set(state.devices.map((d) => d.id)) });
  } catch (err) {
    if (gen !== pairUi.gen || !pairDlg.open) return;
    pairUi.error = webauthnError(err);
  }
  renderPairSteps();
  renderPairDevices();
  $<HTMLButtonElement>('.pair-new', pairBody)?.focus();
}

/** GET /api/phone while the dialog is open: a phone that paired, a device revoked elsewhere. */
async function loadPhone() {
  const gen = pairUi.gen;
  let state: PhoneState;
  try {
    state = await api.phone();
  } catch (err) {
    noteFetchError(err);
    return;
  }
  if (gen !== pairUi.gen || !pairDlg.open) return;
  pairUi.state = state;
  const fresh = pairUi.made ? state.devices.find((d) => !pairUi.before.has(d.id)) : undefined;
  if (fresh && !pairUi.usedBy) {
    pairUi.usedBy = fresh;
    pairLive.textContent = `${fresh.name} paired. On it, set up Face ID or a fingerprint for approvals.`;
    renderPairSteps();
  }
  keepFocus(pairBody, renderPairDevices);
  renderPairExpiry();
}

const qrImg = (svg: string, alt: string) =>
  h('img', {
    class: 'pair-qr',
    src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
    alt,
    width: 160,
    height: 160,
  });

/** How fingerprintEl draws the authority's SHA-256 (32 bytes): in FP_LINES of FP_LINE_BYTES. */
const FP_LINES = 4;
const FP_LINE_BYTES = 8;

/** The authority's SHA-256 in four lines of eight bytes, as the phone lists it, to compare by eye. */
function fingerprintEl(fp: string) {
  const bytes = fp.split(':');
  const lines = [...Array(FP_LINES).keys()].map((k) =>
    bytes.slice(k * FP_LINE_BYTES, (k + 1) * FP_LINE_BYTES).join(':'),
  );
  return h(
    'code',
    { class: 'pair-fp', 'aria-label': `SHA-256 ${fp}` },
    ...lines.flatMap((l, i) => (i ? [h('br'), l] : [l])),
  );
}

/** Step 1 (trust this computer) and step 2 (the pairing link), or what stops them. */
function renderPairSteps(wait = 'Making a pairing code…') {
  const box = $('.pair-steps', pairBody) ?? pairBody.appendChild(h('ol', { class: 'pair-steps' }));
  const { made, error } = pairUi;
  if (error) {
    fill(
      box,
      h(
        'li',
        { class: 'pair-step pair-err', role: 'alert' },
        h('p', {}, `Pairing didn’t start: ${error}`),
        h(
          'button',
          { type: 'button', class: 'btn btn-solid press pair-new', onclick: () => newPairing() },
          'Try again',
        ),
      ),
    );
    return;
  }
  if (!made) {
    fill(box, h('li', { class: 'pair-step' }, h('p', { class: 'pair-wait' }, wait)));
    return;
  }
  fill(
    box,
    h(
      'li',
      { class: 'pair-step' },
      qrImg(made.qr.setup, 'QR code of the setup page'),
      h(
        'div',
        { class: 'pair-text' },
        h(
          'h3',
          { class: 'pair-h' },
          '1 · Trust this computer ',
          h('span', { class: 'pair-dim' }, 'once per phone'),
        ),
        h(
          'p',
          {},
          'Scan it with the phone’s camera, or open ',
          h('code', { class: 'pair-url' }, made.setup_url),
          ', and install the certificate it offers.',
        ),
        h('p', {}, 'Before you trust it, check the phone shows this SHA-256:'),
        fingerprintEl(made.fingerprint),
      ),
    ),
    h(
      'li',
      { class: 'pair-step', 'data-step': 'pair' },
      qrImg(made.qr.pair, 'QR code of the pairing link'),
      h('div', { class: 'pair-text' }, ...pairLinkKids(made)),
    ),
    h(
      'li',
      { class: 'pair-step pair-step-3' },
      h('h3', { class: 'pair-h' }, '3 · On the phone'),
      h(
        'p',
        {},
        'Tap “Set up Face ID / fingerprint for approvals”. Approvals asked before that are answered on this computer.',
      ),
    ),
  );
  renderPairExpiry();
}

/** Step 2's text: the link works once, until it expires; then who used it, or a new code. */
function pairLinkKids(made: PairStart) {
  const again = (label: string) =>
    h(
      'button',
      { type: 'button', class: 'btn press pair-new', onclick: () => newPairing() },
      label,
    );
  const head = h(
    'h3',
    { class: 'pair-h' },
    '2 · Pair ',
    h('span', { class: 'pair-dim' }, `works once, on the same Wi-Fi as ${made.host}`),
  );
  if (pairUi.usedBy) {
    return [
      head,
      h('p', { class: 'pair-ok' }, `✓ ${pairUi.usedBy.name} paired with this code.`),
      again('New code for another phone'),
    ];
  }
  return [
    head,
    h('p', {}, 'Then scan this one: it opens tree web on the phone and pairs it.'),
    h('p', { class: 'pair-exp' }, h('time', { id: 'pair-exp', datetime: made.expires }, '')),
    h('p', { class: 'pair-link' }, h('code', { class: 'pair-url' }, made.pair_url)),
    again('New code'),
  ];
}

/**
 * The countdown; once the code is gone (used, expired, or replaced by tw pair) it says so, and its
 * QR fades so nobody scans it.
 */
function renderPairExpiry() {
  const made = pairUi.made;
  const step = $('[data-step="pair"]', pairBody);
  if (!made || !step) return;
  const live = Date.parse(made.expires) > Date.now();
  const replaced =
    pairUi.state !== null && pairUi.state.pairing?.expires !== made.expires && !pairUi.usedBy;
  step.toggleAttribute('data-gone', !live || replaced || pairUi.usedBy !== null);
  const el = $('#pair-exp', step);
  const text = !live
    ? 'Expired: make a new code.'
    : replaced
      ? 'Replaced by a newer code (tw pair, or this dialog elsewhere).'
      : `Expires in ${remaining(made.expires)}`;
  if (el && el.textContent !== text) el.textContent = text;
}

/** The paired devices, each with Revoke; a revoke asks first, in the row. */
function renderPairDevices() {
  const box =
    $('.pair-devs', pairBody) ??
    pairBody.appendChild(h('section', { class: 'pair-devs', 'aria-labelledby': 'pair-devs-h' }));
  const st = pairUi.state;
  const list = st?.devices ?? [];
  fill(
    box,
    h(
      'h3',
      { class: 'pair-h', id: 'pair-devs-h' },
      'Paired devices ',
      h('span', { class: 'pair-dim' }, st ? String(list.length) : ''),
    ),
    st?.error
      ? h(
          'p',
          { class: 'pair-err', role: 'alert' },
          `Phones can’t reach this computer: ${st.error}`,
        )
      : null,
    !st
      ? h('p', { class: 'pair-dim' }, 'Loading…')
      : !list.length
        ? h('p', { class: 'pair-dim' }, 'None yet.')
        : h(
            'ul',
            { class: 'pair-list' },
            list.map((d) => deviceRow(d, pairList)),
          ),
  );
}

function deviceRow(d: PairedDevice, list: DevList) {
  const when = h(
    'span',
    { class: 'pair-when' },
    `paired ${ago(d.created)} · seen ${ago(d.last_seen)}`,
  );
  if (list.confirm === d.id) {
    return h(
      'li',
      { class: 'pair-dev', 'data-confirm': '' },
      h(
        'p',
        { class: 'pair-sure' },
        `Revoke ${d.name}? It is signed out at once and its passkey is forgotten; pair it again to use it.`,
      ),
      h(
        'span',
        { class: 'pair-btns' },
        h(
          'button',
          {
            type: 'button',
            class: 'btn press',
            'data-key': `keep:${d.id}`,
            onclick: () => setRevoke(list, null, d.id),
          },
          'Keep',
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-danger press',
            'data-key': `yes:${d.id}`,
            onclick: (ev) => revokePaired(list, d, ev.currentTarget),
          },
          `Revoke ${d.name}`,
        ),
      ),
    );
  }
  return h(
    'li',
    { class: 'pair-dev' },
    h('span', { class: 'pair-name' }, d.name),
    h('code', { class: 'pair-id' }, d.id),
    when,
    h(
      'button',
      {
        type: 'button',
        class: 'btn press',
        'data-key': `revoke:${d.id}`,
        onclick: () => setRevoke(list, d.id, d.id),
      },
      'Revoke',
    ),
  );
}

/** Shows or drops a row's "sure?", focusing what replaces the button pressed. */
function setRevoke(list: DevList, id: string | null, row: string) {
  list.confirm = id;
  list.draw();
  $(`[data-key="${CSS.escape(id ? `keep:${row}` : `revoke:${row}`)}"]`, list.box)?.focus();
}

async function revokePaired(list: DevList, d: PairedDevice, btn: HTMLButtonElement) {
  btn.setAttribute(ARIA.BUSY, 'true');
  try {
    await api.revoke(d.id);
    list.confirm = null;
    list.live.textContent = `${d.name} (${d.id}) revoked.`;
    await list.reload();
    list.next()?.focus();
  } catch (err) {
    btn.removeAttribute(ARIA.BUSY);
    list.live.textContent = `Not revoked: ${errorMessage(err)}`;
  }
}

/** Drops a code this dialog made and no phone used (nothing listens on the LAN for it). */
function dropPairing(code: string) {
  api.cancelPair(code).catch(noteFetchError);
}

pairDlg.addEventListener('close', () => {
  clearInterval(pairUi.tick);
  clearInterval(pairUi.poll);
  pairUi.gen++;
  // A phone that paired in the last 2 s, not yet in `usedBy`, used the code up: the server keeps
  // nothing then, so the drop changes nothing.
  if (pairUi.code && !pairUi.usedBy) dropPairing(pairUi.code);
  pairUi.code = null;
  pairLive.textContent = '';
  const o = pairUi.opener;
  if (o?.isConnected && o.getClientRects().length) o.focus({ preventScroll: true });
});
$('#pair-close')!.addEventListener('click', () => pairDlg.close());
$('#pair-done')!.addEventListener('click', () => pairDlg.close());
// From the keys popover, which closes: the focus goes back to its ? button.
$('#pair-open')!.addEventListener('click', () => openPair($<HTMLElement>('#keys-btn')));

// ---- ^B ?'s Your phone --------------------------------------------------------------------
// The paired phones, read from GET /api/phone each time ^B ? opens, as Approvals reads the passkey.
// A pairing is the server's, not a session's, and holds until it is revoked, so every session shows
// it. Reading makes no code: Pair a phone… stays the only way to make one.

const keysDevs = $('#keys-devs')!;
let keysDevices: PairedDevice[] | null = null;
const keysList: DevList = {
  confirm: null,
  box: keysDevs,
  live: $('#keys-devs-live')!,
  draw: () => renderKeysDevices(),
  reload: () => loadKeysDevices(),
  next: () => $('#pair-open'),
};

/** Opening ^B ?: drops a "sure?" left from last time and reads the devices again. */
function openKeysDevices() {
  keysList.confirm = null;
  keysList.live.textContent = '';
  loadKeysDevices();
}

async function loadKeysDevices() {
  try {
    keysDevices = (await api.phone()).devices;
  } catch (err) {
    noteFetchError(err);
    return;
  }
  renderKeysDevices();
}

function renderKeysDevices() {
  fill(
    keysDevs,
    !keysDevices
      ? null
      : !keysDevices.length
        ? h('p', { class: 'pop-note' }, 'No phone paired yet.')
        : h(
            'ul',
            { class: 'pair-list' },
            keysDevices.map((d) => deviceRow(d, keysList)),
          ),
  );
}

// ---- waiting on you -----------------------------------------------------------------------------
// The bell counts what waits on you in this session: approvals, then the open ❓ of every window,
// in the server's order (GET pending: high first, then window, pane and number). A ❓ answered in
// words waits on Claude, not on you, until Claude acks it done: it is listed, not counted. The bell,
// a ❓ in a tree or a status line's Decide opens "Waiting on you", a modal <dialog> that shows one
// item at a time. Its order is frozen while it is open: an item answered meanwhile keeps its place,
// marked, and a new one joins at the end. Later leaves the item waiting and shows the next one still
// on you, and after the last one closes; Esc and the close button close it at once.

const bell = $('#bell')!;
const waitDlg = $<HTMLDialogElement>('#waiting')!;
const waitForm = $<HTMLFormElement>('#wait-form')!;
const waitBody = $('#wait-body')!;
const COUNT_MS = 150; // the bell's count changing
const SLIDE_MS = 180; // the next item, after an answer
const SLIDE_PX = 4; // how far it slides in from, and the old one out to
/** A ❓'s answer in your words. */
const OTHER_TEXT = 'textarea.other-t';
/** The dialog's Review in chat and Later (or Close) buttons. */
const WAIT_REVIEW = '#wait-review';
const WAIT_LATER = '#wait-later';
/** A slide's note under its question. */
const SLIDE_NOTE = 'slide-note';

function freshPending(): PendingState {
  return { items: [], count: 0, next: null, loaded: false };
}
const itemKey = (it: PendingItem) =>
  it.kind === 'approval' ? `ask:${it.ask}` : `${it.pane}#${it.q}`;
/** On you: an approval, or a ❓ nobody answered (one answered in words is on Claude). */
const onYou = (it: PendingItem) => it.kind === 'approval' || it.state === 'open';
const pendingDecision = (pane: string, q: string | undefined): PendingDecision | null =>
  state.pending.items.find(
    (it): it is PendingDecision => it.kind === 'decision' && it.pane === pane && it.q === q,
  ) ?? null;
const bellIcon = () => $<SVGSVGElement>('svg', bell)!.cloneNode(true);

let pendingTimer = 0;
let pendingSoon = 0;
const PENDING_DEBOUNCE_MS = 120;
/** How long after the first approval expires the bell looks again. */
const EXPIRED_MARGIN_MS = 500;
/** setTimeout's longest delay, 2 ** 31 - 1 (a signed 32-bit int); a longer one fires at once. */
const MAX_TIMEOUT_MS = 2_147_483_647;
/** A burst of fs events (a decide writes its tree, then the chat) costs one fetch. */
function schedulePending() {
  clearTimeout(pendingSoon);
  pendingSoon = setTimeout(loadPending, PENDING_DEBOUNCE_MS);
}

function loadPending() {
  const s = state.s;
  const gen = state.gen;
  if (!s || !current()) return Promise.resolve();
  return single(`${gen}:pending`, async () => {
    const res = await api.pending(s);
    if (state.gen !== gen) return;
    const prev = state.pending;
    const items = Array.isArray(res?.items) ? res.items : [];
    state.pending = {
      items,
      count: Number(res?.count) || 0,
      next: Number(res?.next) || null,
      loaded: true,
    };
    // An approval that expires changes no file: look again just after the first one does.
    clearTimeout(pendingTimer);
    if (state.pending.next) {
      const ms = Math.max(0, state.pending.next - Date.now()) + EXPIRED_MARGIN_MS;
      pendingTimer = setTimeout(loadPending, Math.min(ms, MAX_TIMEOUT_MS));
    }
    if (prev.loaded && state.pending.count > prev.count) sayNew(prev.items, items);
    renderBell(prev.loaded);
    renderProgress();
    decorateAllQuestions();
    mergeWaiting();
    if (sessPop.matches(POPOVER_OPEN)) keepFocus($(SESS_LIST)!, renderSessionList);
  }).catch(noteFetchError);
}

/** The bell's count. A change crossfades in place, the new number from 0.97 (opacity only, reduced). */
function renderBell(animate: boolean) {
  const n = state.pending.count;
  bell.dataset.count = String(n);
  bell.setAttribute(ARIA.LABEL, n ? `${n} waiting on you` : 'Nothing waiting on you');
  const badge = $('.bell-n', bell)!;
  const text = n > MAX_COUNT_SHOWN ? `${MAX_COUNT_SHOWN}+` : n ? String(n) : '';
  const was = badge.dataset.text ?? '';
  if (text === was) return;
  badge.dataset.text = text;
  badge.hidden = !text;
  const next = text ? h('span', {}, text) : null;
  if (!next || !animate || !next.animate) {
    fill(badge, next);
    return;
  }
  const reduce = reduceMotion.matches;
  const from = reduce ? { opacity: 0 } : { opacity: 0, transform: 'scale(0.97)' };
  const to = reduce ? { opacity: 1 } : { opacity: 1, transform: 'none' };
  const prev = [...badge.children];
  if (was) badge.append(next);
  else fill(badge, next);
  (was ? next : badge).animate([from, to], { duration: COUNT_MS, easing: EASE_OUT });
  for (const old of was ? prev : []) {
    const out = old.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 100,
      easing: 'ease-out',
      fill: 'forwards',
    });
    const drop = () => old.remove();
    out.finished.then(drop, drop);
    setTimeout(drop, DROP_AFTER_MS); // a throttled timeline still ends with one number
  }
}

/** How long a live region stays empty before new text, so a screen reader reads it as new. */
const LIVE_AGAIN_MS = 60;
/** "1 new decision waiting": said once, politely, in the dialog while it is open (the rest is inert). */
function sayNew(before: PendingItem[], items: PendingItem[]) {
  const had = new Set(before.filter(onYou).map(itemKey));
  const fresh = items.filter((it) => onYou(it) && !had.has(itemKey(it)));
  if (!fresh.length) return;
  const d = fresh.filter((it) => it.kind === 'decision').length;
  const a = fresh.length - d;
  const what = [a ? plural(a, 'new approval') : null, d ? plural(d, 'new decision') : null]
    .filter(Boolean)
    .join(' and ');
  const live = waitDlg.open ? $('#wait-live')! : $('#bell-live')!;
  live.textContent = '';
  setTimeout(() => (live.textContent = `${what} waiting`), LIVE_AGAIN_MS);
}

const wait: WaitState = {
  list: [], // the frozen order: {key, it, status: open | answered | waiting | gone, chosen?}
  at: -1, // the item on screen; -1 when nothing is left (or there was nothing)
  dir: 1, // the way the last move went: the next item comes in from that side
  shown: null, // the key on screen, so drawing the same item again keeps its scroll
  opener: null, // what opened it: focus goes back there
  home: null, // {pane, q} it opened at: its status line takes focus when the opener is gone
  restore: true, // false when Show in tree or Review in chat put the focus somewhere else
  drafts: new Map(), // item key → {option, other, text}: what you chose or typed, kept until sent
  previews: new Map(), // item key → {state: loading | done | error, options?, error?}
  notes: new Map(), // item key → {text, error}: the line under its options
  busy: new Set(), // item keys whose answer is on its way
  seq: 0, // ids (and radio names) unique to each drawing
};
const statusOf = (it: PendingItem): WaitStatus =>
  it.kind === 'decision' && it.state !== 'open' ? 'waiting' : 'open';
const entryOf = (it: PendingItem): WaitEntry => ({ key: itemKey(it), it, status: statusOf(it) });
const liveItem = (x: WaitEntry | null | undefined): x is WaitEntry<PendingDecision> =>
  x?.it.kind === 'decision' && (x.status === 'open' || x.status === 'waiting');
function draftOf(key: string) {
  let d = wait.drafts.get(key);
  if (!d) wait.drafts.set(key, (d = { option: null, other: false, text: '' }));
  return d;
}
const chosen = (x: WaitEntry) => {
  const d = wait.drafts.get(x.key);
  return !!d && (d.other ? !!d.text.trim() : !!d.option);
};

function resetWaiting() {
  clearTimeout(pendingTimer);
  clearTimeout(pendingSoon);
  if (waitDlg.open) {
    wait.restore = false;
    waitDlg.close();
  }
  Object.assign(wait, { list: [], at: -1, shown: null, opener: null, home: null });
  for (const m of [wait.drafts, wait.previews, wait.notes, wait.busy]) m.clear();
  renderBell(false);
}

/**
 * Opens Waiting on you at the ❓ `q` of `pane` when given (a ❓ or a Decide), else at the first item;
 * `byKey` (^B b): at once, with no motion.
 */
async function openWaiting({
  pane = null,
  q = null,
  opener = null,
  byKey = false,
}: OpenWaitingOpts = {}) {
  if (!current() || waitDlg.open) return;
  const key = pane && q ? `${pane}#${q}` : null;
  wait.opener =
    opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  wait.home = key ? { pane: pane!, q: q! } : null;
  const known =
    state.pending.loaded && (!key || state.pending.items.some((it) => itemKey(it) === key));
  if (!known) await loadPending();
  if (waitDlg.open || !current()) return;
  wait.list = state.pending.items.filter((it) => onYou(it) || itemKey(it) === key).map(entryOf);
  const at = key ? wait.list.findIndex((x) => x.key === key) : -1;
  wait.at = at >= 0 ? at : nextOpen(-1);
  Object.assign(wait, { dir: 1, shown: null, restore: true });
  if (state.armed) arm(false);
  for (const pop of [sessPop, keysPop]) if (pop.matches(POPOVER_OPEN)) pop.hidePopover();
  hideTip();
  renderWaiting();
  waitDlg.toggleAttribute('data-key', byKey);
  waitDlg.showModal();
  focusSlide();
  if (known) loadPending(); // anything newer joins at the end
}

/** The next item still on you after `from` (around the end), or -1. */
function nextOpen(from: number) {
  const n = wait.list.length;
  for (let k = 1; k <= n; k++) {
    const i = (((from + k) % n) + n) % n;
    if (wait.list[i]!.status === 'open') return i;
  }
  return -1;
}

function goWaiting(i: number, how: 'swap' | 'next' = 'swap') {
  if (!Number.isInteger(i) || i < -1 || i >= wait.list.length) return;
  wait.dir = i === -1 || i > wait.at ? 1 : -1;
  wait.at = i;
  renderWaiting(how);
}

/** ← → or n p: the previous or next item, stopping at the ends; back from "nothing left": the last. */
function stepWaiting(delta: number) {
  const n = wait.list.length;
  if (!n) return;
  const j = wait.at === -1 ? (delta < 0 ? n - 1 : -1) : wait.at + delta;
  if (j >= 0 && j < n && j !== wait.at) goWaiting(j, 'swap');
}

/** Draws the header and the item on screen: `next` (after an answer) slides it in, else it swaps. */
function renderWaiting(how: 'swap' | 'next' = 'swap') {
  renderWaitHead();
  const x = wait.list[wait.at] ?? null;
  const a = document.activeElement;
  const inBody = waitBody.contains(a);
  const caret: [number, number] | null =
    a instanceof HTMLTextAreaElement && a.matches(OTHER_TEXT)
      ? [a.selectionStart, a.selectionEnd]
      : null;
  // The same item drawn again (its tree lines changed, say): the previews unfolded stay so.
  const unfolded =
    waitDlg.open && x?.key === wait.shown ? openPeeks().map(([btn]) => optionOf(btn)) : [];
  const slide = slideEl(x);
  if (how === 'next' && waitDlg.open && waitBody.firstElementChild) slideIn(slide, wait.dir);
  else waitBody.replaceChildren(slide);
  for (const btn of $$('.peek-btn', slide)) if (unfolded.includes(optionOf(btn))) togglePeek(btn);
  if ((x?.key ?? null) !== wait.shown) waitBody.scrollTop = 0;
  wait.shown = x?.key ?? null;
  renderWaitFoot();
  if (!waitDlg.open) return;
  // The same item drawn again while you type in Other: the text box keeps the focus and the caret.
  const text = caret && $<HTMLTextAreaElement>(OTHER_TEXT, slide);
  if (text) {
    text.focus({ preventScroll: true });
    text.setSelectionRange(caret[0], caret[1]);
    return;
  }
  const now = document.activeElement;
  if (
    how === 'next' ||
    inBody ||
    !waitDlg.contains(now) ||
    now === waitDlg ||
    now!.closest('[hidden]') ||
    ('disabled' in now! && now.disabled === true)
  ) {
    focusSlide();
  }
}

/**
 * The next item after an answer: the two share one cell for 180 ms, the new one from 4 px on the
 * side it comes from, with a 2 px blur bridging them; under reduced motion, opacity only.
 */
function slideIn(next: HTMLElement, dir: number) {
  const prev = [...waitBody.children].filter((n) => n instanceof HTMLElement);
  for (const n of prev) n.inert = true;
  waitBody.append(next);
  if (!next.animate) {
    prev.forEach((n) => n.remove());
    return;
  }
  const reduce = reduceMotion.matches;
  const off = (px: number) =>
    reduce ? { opacity: 0 } : { opacity: 0, transform: `translateX(${px}px)`, filter: 'blur(2px)' };
  const on = reduce ? { opacity: 1 } : { opacity: 1, transform: 'none', filter: 'blur(0px)' };
  next.animate([off(SLIDE_PX * dir), on], { duration: SLIDE_MS, easing: EASE_OUT });
  for (const n of prev) {
    const out = n.animate([on, off(-SLIDE_PX * dir)], {
      duration: Math.round(SLIDE_MS * LEAVE_SHARE),
      easing: 'ease-out',
      fill: 'forwards',
    });
    const drop = () => n.remove();
    out.finished.then(drop, drop);
    setTimeout(drop, DROP_AFTER_MS);
  }
}

/** Focus on the item on screen: its chosen (or first) option, Review in chat, or Later / Close. */
function focusSlide() {
  const x = wait.list[wait.at] ?? null;
  const slide = waitBody.lastElementChild!;
  let target: HTMLElement | null = null;
  if (liveItem(x)) {
    target =
      $('.opts input[type=radio]:checked:not(:disabled)', slide) ??
      $('.opts input[type=radio]:not(:disabled)', slide);
  } else if (x?.it.kind === 'approval') target = $(WAIT_REVIEW);
  (target ?? $(WAIT_LATER)!).focus({ preventScroll: true });
}

function renderWaitHead() {
  const n = wait.list.length;
  $('#wait-pos')!.textContent = wait.at >= 0 ? ` · ${wait.at + 1} of ${n}` : '';
  $('#wait-nav')!.hidden = !n;
  const box = $('#wait-chips')!;
  reconcile(
    box,
    HTMLLIElement,
    wait.list,
    (x) => x.key,
    () => h('li', {}, h('button', { type: 'button', class: 'wchip press' })),
    (li, x) => {
      const i = wait.list.indexOf(x);
      const chip = $<HTMLButtonElement>(':scope > button', li)!;
      chip.dataset.i = String(i);
      chip.dataset.status = x.status;
      chip.dataset.prio = x.it.kind === 'decision' ? String(x.it.priority ?? '') : '';
      chip.textContent =
        ({ answered: '✓', waiting: '◌', gone: '–' } as Partial<Record<WaitStatus, string>>)[
          x.status
        ] ?? String(i + 1);
      const label = `${i + 1} of ${n}: ${itemLabel(x)}`;
      chip.setAttribute(ARIA.LABEL, label);
      chip.title = label;
      if (i < MAX_DIGIT) chip.setAttribute(ARIA.KEY_SHORTCUTS, String(i + 1));
      else chip.removeAttribute(ARIA.KEY_SHORTCUTS);
      if (i === wait.at) chip.setAttribute(ARIA.CURRENT, 'step');
      else chip.removeAttribute(ARIA.CURRENT);
    },
  );
  // Many chips scroll sideways: keep the current one in view, at once (a swap never animates).
  const chip = $('.wchip[aria-current]', box);
  if (chip) {
    const left = chip.offsetLeft;
    const right = left + chip.offsetWidth;
    if (left < box.scrollLeft) box.scrollLeft = left;
    else if (right > box.scrollLeft + box.clientWidth) box.scrollLeft = right - box.clientWidth;
  }
  $<HTMLButtonElement>('#wait-prev')!.disabled = !(wait.at > 0 || (wait.at === -1 && n > 0));
  $<HTMLButtonElement>('#wait-next')!.disabled = !(wait.at >= 0 && wait.at < n - 1);
}

function itemLabel(x: WaitEntry) {
  const it = x.it;
  const what =
    it.kind === 'approval'
      ? `approval, ${ASK_LABEL[it.action] ?? it.action}`
      : `${askMark(it.q)} in ${it.name}${it.priority && it.priority !== 'normal' ? `, ${it.priority}` : ''}`;
  const now =
    (
      {
        answered: ', answered',
        waiting: ', answered in words',
        gone: ', no longer waiting',
      } as Partial<Record<WaitStatus, string>>
    )[x.status] ?? '';
  return `${what}${now}`;
}

/** The footer for the item on screen: Decide, Show in tree, Review in chat, and Later (or Close). */
function renderWaitFoot() {
  const x = wait.list[wait.at] ?? null;
  const live = liveItem(x);
  const busy = !!x && wait.busy.has(x.key);
  const decide = $<HTMLButtonElement>('#wait-decide')!;
  decide.hidden = !live;
  // While an answer is on its way Decide keeps the focus (aria-disabled), so it is never lost.
  decide.disabled = !live || (!busy && !chosen(x));
  decide.setAttribute(ARIA.BUSY, String(busy));
  decide.setAttribute(ARIA.DISABLED, String(busy));
  $('#wait-show')!.hidden = !x || !isDecisionEntry(x) || isQuestionsPane(x.it.pane);
  const review = $(WAIT_REVIEW)!;
  review.hidden = x?.it.kind !== 'approval';
  review.classList.toggle('btn-solid', x?.status === 'open');
  const later = $(WAIT_LATER)!;
  const skip = laterable(x);
  later.textContent = skip ? 'Later' : 'Close';
  if (!skip) later.removeAttribute('title');
  else if (openAfter(wait.at) < 0) later.title = 'Leave it waiting, and close';
  else later.title = 'Leave it waiting, and show the next one';
}

/** Later is for an item still to answer: a ❓ not answered yet, or an approval still pending. */
const laterable = (x: WaitEntry | null) =>
  liveItem(x) || (x?.it.kind === 'approval' && x.status === 'open');

/** The first item still on you after `from`, never around the end: -1 after the last one. */
function openAfter(from: number) {
  for (let i = from + 1; i < wait.list.length; i++) if (wait.list[i]!.status === 'open') return i;
  return -1;
}

/**
 * Later: the item on screen stays waiting (nothing is sent) and the next one still on you shows, at
 * once, as ← → do; after the last one it closes. On an item already done it reads Close.
 */
function laterWaiting() {
  const x = wait.list[wait.at] ?? null;
  const next = laterable(x) ? openAfter(wait.at) : -1;
  if (next < 0) waitDlg.close();
  else goWaiting(next, 'swap');
}

/** Whether an entry waits on an approval, or on a ❓. */
const isApprovalEntry = (x: WaitEntry): x is WaitEntry<PendingApproval> => x.it.kind === 'approval';
const isDecisionEntry = (x: WaitEntry): x is WaitEntry<PendingDecision> => x.it.kind === 'decision';

function slideEl(x: WaitEntry | null) {
  if (!x) return emptySlide();
  if (isApprovalEntry(x)) return approvalSlide(x);
  return isDecisionEntry(x) ? decisionSlide(x) : emptySlide();
}

/**
 * A ❓: where it is and what it asks, the tree lines that ask it, then its options (★ the one
 * recommended; −/+ what each would redraw, fetched when unfolded) and Other, an answer in words. A
 * plain question (`tw question`) changes no tree, so nothing here speaks of one.
 */
function decisionSlide(x: WaitEntry<PendingDecision>) {
  const it = x.it;
  const plain = isQuestionsPane(it.pane);
  const id = `ws${++wait.seq}`;
  const kids: Kid[] = [
    h(
      'p',
      { class: 'slide-where' },
      ...(plain
        ? ['Question from Claude']
        : [
            `${windowLabel(it.window)} › ${it.name} › `,
            h('span', { class: 'level' }, String(it.level ?? '')),
          ]),
    ),
    h(
      'h3',
      { class: 'slide-q', id: `${id}-q` },
      h('span', { class: 'qid' }, askMark(it.q)),
      ' ',
      it.priority && it.priority !== 'normal'
        ? [h('span', { class: 'prio', 'data-priority': it.priority }, it.priority), ' ']
        : null,
      String(it.text ?? ''),
    ),
    it.context ? h('p', { class: SLIDE_NOTE, id: `${id}-why` }, it.context) : null,
    it.lines?.length
      ? h(
          'pre',
          { class: 'slide-lines', 'aria-label': `The tree lines that ask ${askMark(it.q)}` },
          it.lines.join('\n'),
        )
      : null,
  ];
  if (x.status === 'waiting') {
    kids.push(
      h(
        'p',
        { class: SLIDE_NOTE },
        `You answered in words${it.other?.ts ? ` at ${clock(it.other.ts)}` : ''}: `,
        h('q', {}, ...answerWords(it)),
        h('br'),
        it.state === 'waiting_on_guard'
          ? 'It waits for the guard, and Claude gets it once it is checked. You can still choose an option: this answer is then not sent.'
          : `It waits on Claude, who ${plain ? 'replies' : 'changes the tree or replies'}. You can still choose an option, or answer again.`,
      ),
    );
  } else if (x.status === 'answered') {
    kids.push(
      h(
        'p',
        { class: SLIDE_NOTE },
        h('span', { class: 'ok' }, '✓'),
        ` Decided: ${x.chosen?.id ?? ''}${x.chosen?.label ? ` · ${x.chosen.label}` : ''}. ${plain ? 'Claude goes on with it.' : 'The tree is drawn again with it.'}`,
      ),
    );
  } else if (x.status === 'gone') {
    kids.push(
      h(
        'p',
        { class: SLIDE_NOTE },
        `${askMark(it.q)} is not open any more: it was answered in the terminal, or its tree changed.`,
      ),
    );
  }
  if (liveItem(x)) kids.push(optionsEl(x, id), statusEl(x));
  return h(
    'div',
    {
      class: 'slide',
      'data-kind': 'decision',
      tabindex: '-1',
      'aria-busy': String(wait.busy.has(x.key)),
    },
    ...kids,
  );
}

function optionsEl(x: WaitEntry<PendingDecision>, id: string) {
  const it = x.it;
  const plain = isQuestionsPane(it.pane);
  const d = draftOf(x.key);
  const name = `${id}-o`; // its own group: no other radio on the page shares it
  const box = h('fieldset', {
    class: 'opts',
    'aria-labelledby': `${id}-q`,
    'aria-describedby': it.context ? `${id}-why` : null,
    disabled: wait.busy.has(x.key),
  });
  for (const o of it.options ?? []) {
    const peek = `${id}-p-${o.id}`;
    box.append(
      h(
        'div',
        { class: 'opt', 'data-o': o.id },
        h(
          'label',
          { class: 'opt-l press-wide press' },
          h('input', { type: 'radio', name, value: o.id, checked: !d.other && d.option === o.id }),
          h('span', { class: 'oid' }, o.id),
          h('span', { class: 'opt-t' }, String(o.label ?? '')),
          o.recommended ? h('span', { class: 'rec' }, '★ recommended') : null,
        ),
        plain
          ? null
          : h(
              'button',
              {
                type: 'button',
                class: 'ghost peek-btn press',
                'aria-expanded': 'false',
                'aria-controls': peek,
                'aria-label': `What ${o.id} would change in the tree`,
                title: 'What this option would change in the tree',
              },
              h('span', { class: 'chev', 'aria-hidden': 'true' }, '▸'),
              h('span', { 'aria-hidden': 'true' }, ' −/+'),
            ),
        plain ? null : h('div', { class: 'peek', id: peek, hidden: true }),
      ),
    );
  }
  box.append(
    h(
      'div',
      { class: 'opt opt-other' },
      h(
        'label',
        { class: 'opt-l press-wide press' },
        h('input', { type: 'radio', name, value: '', 'data-other': '', checked: d.other }),
        h('span', { class: 'opt-t' }, 'Other: in your words'),
      ),
      h(
        'textarea',
        {
          class: 'other-t',
          rows: '2',
          'aria-label': `${askMark(it.q)} in your words`,
          placeholder: plain
            ? 'Claude reads it, then replies'
            : 'Claude reads it, then changes the tree or replies',
        },
        d.text,
      ),
    ),
  );
  return box;
}

function statusEl(x: WaitEntry) {
  const note = wait.notes.get(x.key);
  if (note?.error)
    return h(
      'div',
      { class: 'slide-status is-error', role: 'alert' },
      h('span', { class: 'x' }, '✗'),
      ' ',
      ...withCommandBox(note.text),
    );
  if (note?.since)
    return h(
      'p',
      { class: 'slide-status is-guarding', role: 'status' },
      guardingEl(note.text, note.since),
    );
  return h('p', { class: 'slide-status', role: 'status' }, note?.text ?? '');
}

/**
 * The line under the options: progress in place; an error replaces it as an alert, and the guard's
 * check (`since` given: when it started) as its pill.
 */
function setWaitNote(x: WaitEntry, text: string, error = false, since: string | null = null) {
  if (text) wait.notes.set(x.key, { text, error, since });
  else wait.notes.delete(x.key);
  if (!waitDlg.open || wait.list[wait.at] !== x) return;
  const old = $('.slide-status', waitBody.lastElementChild!);
  if (!old) return;
  if (!error && !since && !old.matches('.is-error, .is-guarding')) old.textContent = text ?? '';
  else {
    const next = statusEl(x);
    old.replaceWith(next);
    if (error) next.scrollIntoView({ block: 'nearest' });
  }
}

/** Whether `x`'s Decide failed for a folder that is gone: the line under the options says what to do. */
const saidGone = (x: WaitEntry) => {
  const note = wait.notes.get(x.key);
  return note?.error === true && splitCommand(note.text).command !== null;
};

/** An approval: what it is for, then Review in chat; its card there is the one place to answer it. */
function approvalSlide(x: WaitEntry<PendingApproval>) {
  const it = x.it;
  const open = x.status === 'open';
  return h(
    'div',
    { class: 'slide', 'data-kind': 'approval', tabindex: '-1' },
    h(
      'p',
      { class: 'slide-where' },
      `Approval · ${ASK_LABEL[it.action] ?? it.action}`,
      open
        ? [
            ' · ',
            h(
              'time',
              {
                'data-until': it.expires,
                datetime: it.expires,
                title: `Expires at ${new Date(it.expires).toLocaleTimeString()}`,
              },
              `expires in ${remaining(it.expires)}`,
            ),
          ]
        : null,
    ),
    h('h3', { class: 'slide-q' }, String(it.title ?? '')),
    h(
      'p',
      { class: SLIDE_NOTE },
      open
        ? 'Claude asks before it acts. Its card in the chat says what will happen: approve it there with your passkey, or decline it.'
        : 'It is not waiting any more: it was answered or declined, or it expired.',
    ),
  );
}

/** The words you answered `it` with: from the guard's run while they wait for it. */
function answerWords({ other }: PendingDecision): Kids {
  if (other?.run === undefined) return withChips(String(other?.text ?? ''));
  const view = heldView((r) => r.text, 'span');
  view.load(other.run, 0);
  return [view.text];
}

function emptySlide() {
  const inState = (at: PendingDecision['state']) =>
    state.pending.items.filter((it) => it.kind === 'decision' && it.state === at).length;
  const words = inState('waiting_on_claude');
  const unchecked = inState('waiting_on_guard');
  return h(
    'div',
    { class: 'slide wait-empty', tabindex: '-1' },
    h('h3', {}, 'Nothing is waiting on you'),
    h(
      'p',
      {},
      'A ❓ Claude asks in a tree, or an action it asks you to approve, shows up here and on the bell.',
    ),
    words
      ? h(
          'p',
          { class: 'dim' },
          `${plural(words, 'answer')} you gave in words ${words === 1 ? 'is' : 'are'} with Claude.`,
        )
      : null,
    unchecked
      ? h(
          'p',
          { class: 'dim' },
          `${plural(unchecked, 'answer')} you gave in words ${unchecked === 1 ? 'waits' : 'wait'} for the guard.`,
        )
      : null,
  );
}

/** Unfolds an option's −/+: what it would redraw, fetched once per item (all its options at once). */
function togglePeek(btn: HTMLElement) {
  const x = wait.list[wait.at];
  const box = document.getElementById(btn.getAttribute(ARIA.CONTROLS) ?? '');
  if (!x || !isDecisionEntry(x) || !box) return;
  const open = btn.getAttribute(ARIA.EXPANDED) !== 'true';
  btn.setAttribute(ARIA.EXPANDED, String(open));
  box.hidden = !open;
  if (!open) return;
  // Asked again when the code could not be read: another checkout may have it by now.
  const pv = wait.previews.get(x.key);
  if (!pv || (pv.state === 'error' && pv.gone)) loadPreview(x);
  fillPeek(box, x, optionOf(btn));
}

function fillPeek(box: HTMLElement, x: WaitEntry<PendingDecision>, option: string | undefined) {
  const pv = wait.previews.get(x.key);
  if (!pv || pv.state === 'loading') {
    fill(box, h('p', { class: 'awaiting' }, '◌ drawing what it changes'));
    return;
  }
  if (pv.state === 'error' && pv.gone && saidGone(x)) {
    // Decide has just said it in full, below: once is enough.
    fill(box, h('p', {}, h('span', { class: 'x' }, '✗'), " No preview: a repo's folder is gone."));
    return;
  }
  if (pv.state === 'error') {
    fill(
      box,
      h(
        'div',
        {},
        h('span', { class: 'x' }, '✗'),
        ' No preview: ',
        ...withCommandBox(pv.error),
        ' ',
        // Asking again finds no folder either: the server says when it is back (onRepos).
        pv.gone
          ? null
          : h(
              'button',
              { type: 'button', class: LINK_BTN, onclick: () => loadPreview(x) },
              'Try again',
            ),
      ),
    );
    return;
  }
  const o = pv.options.find((y) => y.id === option);
  const drawn = o?.problem
    ? h(
        'div',
        {},
        h('span', { class: 'x' }, '✗'),
        ' It would not check: ',
        ...withCommandBox(o.problem),
      )
    : o?.changed?.length
      ? treeDiff(o.changed, `What ${option} would change`)
      : h('p', { class: 'dim' }, 'No line of the drawing changes.');
  fill(box, drawn, ...pv.elsewhere.map((line) => h('p', { class: 'dim peek-from' }, line)));
}

function loadPreview(x: WaitEntry<PendingDecision>) {
  const s = state.s;
  const gen = state.gen;
  const key = x.key;
  wait.previews.set(key, { state: 'loading' });
  api
    .preview(s!, x.it.pane, x.it.q)
    .then(
      (res) =>
        state.gen === gen &&
        wait.previews.set(key, {
          state: 'done',
          options: Array.isArray(res?.options) ? res.options : [],
          elsewhere: res.elsewhere,
        }),
      (err: unknown) => {
        if (state.gen === gen)
          wait.previews.set(key, { state: 'error', error: errorMessage(err), gone: isGone(err) });
        noteFetchError(err);
      },
    )
    .then(() => {
      // Its code was read: the line of a Decide that could not is no longer so.
      if (wait.previews.get(key)?.state === 'done' && saidGone(x)) setWaitNote(x, '');
      fillOpenPeeks(x);
    });
}

/** Draws the previews unfolded for `x` again, while it is the item on screen. */
function fillOpenPeeks(x: WaitEntry<PendingDecision>) {
  const cur = wait.list[wait.at];
  if (!waitDlg.open || cur?.key !== x.key || !isDecisionEntry(cur)) return;
  for (const [btn, box] of openPeeks()) fillPeek(box, cur, optionOf(btn));
}

/** The option a −/+ button previews. */
const optionOf = (btn: HTMLElement) => btn.closest<HTMLElement>('.opt')?.dataset.o;

/** The previews unfolded on the slide on screen: each −/+ button and its box. */
const openPeeks = () =>
  $$('.peek-btn[aria-expanded="true"]', waitBody.lastElementChild ?? waitBody).flatMap(
    (btn): [HTMLElement, HTMLElement][] => {
      const box = document.getElementById(btn.getAttribute(ARIA.CONTROLS) ?? '');
      return box ? [[btn, box]] : [];
    },
  );

/**
 * A repo's folder went or came back: every preview is fetched again, the ones on screen now, and
 * what a Decide said of a folder goes.
 */
function reloadPreviews() {
  wait.previews.clear();
  for (const x of wait.list) if (saidGone(x)) setWaitNote(x, '');
  const cur = wait.list[wait.at];
  if (waitDlg.open && cur && isDecisionEntry(cur) && openPeeks().length) loadPreview(cur);
}

/** A tree changed: what its options would redraw is fetched again when next unfolded. */
function forgetPreviews(pane: string) {
  for (const key of [...wait.previews.keys()])
    if (key.startsWith(`${pane}#`)) wait.previews.delete(key);
}

/** Choosing Other: typing in its box, or clicking into it, chooses it too. */
function chooseOther(focusText: boolean) {
  const x = wait.list[wait.at];
  const slide = waitBody.lastElementChild;
  const radio = slide && $<HTMLInputElement>('.opt-other input[type=radio]', slide);
  if (!liveItem(x) || !radio || radio.disabled) return;
  radio.checked = true;
  draftOf(x.key).other = true;
  renderWaitFoot();
  if (focusText) $(OTHER_TEXT, slide!)?.focus();
}

/**
 * Decide: the option chosen (the server runs decide, which redraws the tree), or the answer in words
 * (guarded first; it changes nothing until Claude acts on it). Then on to the next item on you.
 */
async function answerWaiting(x: WaitEntry) {
  if (!isDecisionEntry(x)) return;
  const it = x.it;
  if (!liveItem(x) || wait.busy.has(x.key) || !chosen(x)) return;
  const d = wait.drafts.get(x.key)!;
  const words = d.other;
  const body: EventBody = words
    ? { kind: 'decision', pane: it.pane, q: it.q, other: d.text }
    : { kind: 'decision', pane: it.pane, q: it.q, option: d.option! };
  if (words && new TextEncoder().encode(JSON.stringify(body)).length > MAX_BODY) {
    setWaitNote(x, 'Over 8 KB. Say it in fewer words, or send the rest as a message.', true);
    return;
  }
  const s = state.s;
  wait.busy.add(x.key);
  // The guard reads an answer in words before Claude does, which takes a few seconds.
  if (words) setWaitNote(x, 'Checking your words with the guard…', false, new Date().toISOString());
  else setWaitNote(x, `Deciding ${askMark(it.q)} → ${d.option}…`);
  showBusy(x);
  let done = false;
  try {
    const res = await api.event(s!, body);
    if (state.s !== s) return;
    if (words && res?.held) {
      setWaitNote(x, notReadNote(res), true);
    } else if (words) {
      x.status = 'waiting';
      x.it = {
        ...it,
        state: res?.waiting ? 'waiting_on_guard' : 'waiting_on_claude',
        other: {
          id: String(res?.id ?? ''),
          text: d.text,
          ts: String(res?.ts ?? new Date().toISOString()),
        },
      };
      done = true;
    } else {
      if (isRun(res)) state.runs.set(res.id, res);
      if (!res?.ok) {
        const note = res?.steps?.find((st) => !st.ok)?.note ?? '';
        // A folder that is gone says what to paste on its last line: the whole note, then.
        const said = splitCommand(note).command === null ? firstLine(note) : note;
        throw new Error(said || 'the decision did not apply');
      }
      x.status = 'answered';
      x.chosen = (it.options ?? []).find((o) => o.id === d.option) ?? { id: d.option!, label: '' };
      done = true;
    }
    loadChat();
    loadPending();
    if (state.panes.has(it.pane)) refreshPane(it.pane);
  } catch (err) {
    if (state.s !== s) return;
    setWaitNote(x, `${words ? 'Not sent' : 'Not applied'}: ${errorMessage(err)}`, true);
    fillOpenPeeks(x);
    if (err instanceof HttpError && err.status === HTTP.CONFLICT) loadPending();
    noteFetchError(err);
  } finally {
    wait.busy.delete(x.key);
  }
  if (done) {
    wait.drafts.delete(x.key);
    wait.notes.delete(x.key);
  }
  if (!waitDlg.open || wait.list[wait.at] !== x) {
    if (waitDlg.open) renderWaitHead();
    return;
  }
  if (done) goWaiting(nextOpen(wait.at), 'next');
  else showBusy(x);
}

/** The item on screen while its answer is on its way: its options off, Decide busy. */
function showBusy(x: WaitEntry) {
  if (!waitDlg.open || wait.list[wait.at] !== x) return;
  const busy = wait.busy.has(x.key);
  const slide = waitBody.lastElementChild;
  slide?.setAttribute(ARIA.BUSY, String(busy));
  const opts = slide && $<HTMLFieldSetElement>('.opts', slide);
  if (opts) opts.disabled = busy;
  renderWaitFoot();
}

/** What waits on you changed while it is open: items update in place, new ones join at the end. */
function mergeWaiting() {
  if (!waitDlg.open) return;
  const now = new Map(state.pending.items.map((it) => [itemKey(it), it]));
  const cur = wait.list[wait.at] ?? null;
  const was = cur ? `${cur.status}\u0000${sigOf(cur.it)}` : null;
  for (const x of wait.list) {
    const it = now.get(x.key);
    if (it) {
      x.it = it;
      if (x.status !== 'answered') x.status = statusOf(it);
    } else if (x.status === 'open' || x.status === 'waiting') x.status = 'gone';
  }
  const known = new Set(wait.list.map((x) => x.key));
  for (const it of state.pending.items)
    if (onYou(it) && !known.has(itemKey(it))) wait.list.push(entryOf(it));
  if (!cur && wait.list.some((x) => x.status === 'open')) goWaiting(nextOpen(-1), 'next');
  else if (cur && !wait.busy.has(cur.key) && `${cur.status}\u0000${sigOf(cur.it)}` !== was)
    renderWaiting();
  else {
    renderWaitHead();
    renderWaitFoot();
  }
}
const sigOf = (it: PendingItem) =>
  JSON.stringify(
    it.kind === 'decision'
      ? [it.text, it.context, it.level, it.priority, it.options, it.lines, it.state, it.other]
      : [it.title, it.expires],
  );

/** After it closes: the opener, else the status line of the ❓ it opened at, else the bell. */
function returnFocus() {
  const o = wait.opener;
  if (o?.isConnected && o !== document.body && o.getClientRects().length) {
    o.focus({ preventScroll: true });
    return;
  }
  const p = wait.home && state.panes.get(wait.home.pane);
  const line = p && statusLineTarget(p, wait.home!.q);
  if (line?.getClientRects().length) line.focus();
  else if (!bell.hidden) bell.focus();
}

// ---- run cards ----------------------------------------------------------------------------------

/** A run seen first as ended marks its window's tab if it ended less than this long ago. */
const JUST_ENDED_MS = 15000;

function runEntry(e: ChatEntry): HTMLElement {
  const id = String(e.run ?? '');
  const gone = e.record === false;
  const li: RunCardLi = Object.assign(
    h('li', { class: gone ? NOTE_ENTRY : 'entry run', 'data-from': 'chain', 'data-run': id }),
    { ts: e.ts },
  );
  state.cards.set(id, li);
  const run = state.runs.get(id);
  if (run) fillCard(li, run);
  else if (gone) li.append(noRecord('Run', id, e));
  else {
    li.append(
      h('article', { class: 'card' }, h('p', { class: 'card-pending' }, `◌ loading run ${id}`)),
    );
    if (RUN_ID.test(id)) loadRun(id);
  }
  return li;
}

function loadRun(id: string) {
  const s = state.s;
  const gen = state.gen;
  if (!s) return Promise.resolve();
  return single(`${gen}:run:${id}`, async () => {
    const run = await api.run(s, id);
    if (state.gen !== gen) return;
    const prev = state.runs.get(id);
    state.runs.set(id, run);
    // A run that just ended (seen running, or ended moments ago) leaves its level on its window's
    // tab when you are elsewhere.
    const level = levelOf(run);
    const justEnded =
      prev?.state === 'running' ||
      (!prev && run.ended && Date.now() - Date.parse(run.ended) < JUST_ENDED_MS);
    const w = runWindow(run);
    if (level && justEnded && w && WINDOW_DIR.test(w)) markActivity(w, level);
    if (run.state === 'running' || prev?.state === 'running' || justEnded) renderBusy();
    const li = state.cards.get(id);
    if (li) updateCard(li, prev, run);
    const applied = run.output?.applied?.label;
    if (applied) {
      for (const n of $$(`[data-decision-run="${CSS.escape(id)}"]`))
        n.textContent = ` · ${applied}`;
    }
  }).catch(noteFetchError);
}

/**
 * A run card. While the run runs: `running · 1:42`, dashes along its bottom edge, and no summary
 * yet. Once done: the level's glyph and the time it took, the result line as a level chip, the
 * steps (each with what it does as a tooltip), and the summary block (`summaryEl`): Claude's
 * summary, "awaiting summary", or nothing for a run that needs none.
 */
function fillCard(li: RunCardLi, run: Run) {
  const runState = run.state ?? 'done';
  const fresh = li.cardState === 'running' && runState !== 'running';
  li.filled = true;
  li.cardState = runState;
  const running = runState === 'running';
  const level = levelOf(run);
  const open = state.openCards.has(run.id);
  const total = (run.steps ?? []).reduce((sum, x) => sum + (Number(x.ms) || 0), 0);
  const bodyId = `run-${run.id}`;
  const header = h(
    'button',
    {
      type: 'button',
      class: 'card-h press-wide press',
      'aria-expanded': String(open),
      'aria-controls': bodyId,
      onclick: () => toggleCard(li, run.id),
    },
    h('span', { class: 'chev', 'aria-hidden': 'true' }, '▸'),
    h(
      'span',
      { class: 'card-title' },
      h(
        'span',
        {
          class: 'chain',
          'data-tip': (CHAIN_HELP as Partial<Record<string, string>>)[run.chain] ?? null,
        },
        String(run.chain),
      ),
      ' ',
      subject(run),
    ),
    running
      ? h('span', { class: 'card-run' }, runningText(run.started))
      : h(
          'span',
          { class: 'card-ok' },
          h(
            'span',
            { class: 'lg', 'data-level': level, 'aria-hidden': 'true' },
            LEVEL_GLYPH[level!],
          ),
          h('span', { class: 'sr' }, LEVEL_WORD[level!]),
          h('span', { class: 'dur' }, ` ${duration(total)}`),
        ),
    h(
      'time',
      { class: 'card-t', datetime: li.ts, title: new Date(li.ts).toLocaleString() },
      clock(li.ts),
    ),
    h('span', { class: 'card-gist' }, gist(run, fresh)),
  );
  const body = h('div', { class: 'card-b', id: bodyId, hidden: !open }, ...cardBody(run));
  const summary = running ? null : h('div', { class: 'card-s' }, summaryEl(run));
  li.replaceChildren(
    h(
      'article',
      {
        class: 'card',
        'data-ok': String(!!run.ok),
        'data-level': level,
        'data-busy': running,
        'aria-busy': String(running),
        'aria-label': `${run.chain} run`,
      },
      header,
      body,
      summary,
      run.chain === 'deploy' && run.ok && level === 'success' ? closeHint() : null,
    ),
  );
}

/** Under a deployed change: the session has done its work. Only the last such card shows it. */
const closeHint = () =>
  h(
    'p',
    { class: 'close-hint' },
    'Checked on dev, and nothing left to do? ',
    h(
      'button',
      { type: 'button', class: LINK_BTN, onclick: () => askKill('session') },
      'Close this session',
    ),
  );

function updateCard(li: RunCardLi, prev: Run | undefined, run: Run) {
  // A run that started or ended (or went lost) is drawn again; a new summary crossfades in, over
  // "awaiting summary" or into the empty block of a run that needed none.
  if (!li.filled || li.cardState !== (run.state ?? 'done')) {
    fillCard(li, run);
    return;
  }
  if ((prev?.summary?.ts ?? null) === (run.summary?.ts ?? null)) return;
  const box = $('.card-s', li);
  if (!box) return; // still running: the block comes with the card drawn at the end
  const next = summaryEl(run);
  const wrap = $(TIMELINE_WRAP)!;
  const stick = chatPinned;
  if (next) crossfade(box, next);
  else box.replaceChildren();
  if (stick) wrap.scrollTop = wrap.scrollHeight;
}

function toggleCard(li: RunCardLi, id: string) {
  const open = !state.openCards.has(id);
  if (open) state.openCards.add(id);
  else state.openCards.delete(id);
  $('.card-h', li)!.setAttribute(ARIA.EXPANDED, String(open));
  $('.card-b', li)!.hidden = !open;
}

function subject(run: Run) {
  const input: RunInput = run.input ?? {};
  const out: RunOutput | GuardOutput = run.output ?? {};
  if (run.chain === 'run') return String(input.step ?? '');
  if (run.chain === 'decide') return input.q ? `${askMark(input.q)} → ${input.option}` : '';
  if (run.chain === 'tree') return out.pane ? splitPane(out.pane).name : String(input.title ?? '');
  if (run.chain === 'collect')
    return Array.isArray(input.issue) ? input.issue.join(' ') : String(input.issue ?? '');
  // Non-breaking hyphens: a narrow card breaks between rungs, never inside `menu-http`.
  if (run.chain === 'ladder')
    return (input.rungs ?? []).map((r) => r.replaceAll('-', '‑')).join(' → ');
  if (run.chain === 'deploy')
    return (input.apps ?? []).map((a) => `${a.repo}@${sha7(a.target)}`).join(' ');
  return '';
}

function gist(run: Run, fresh = false) {
  if (run.state === 'running') {
    const pane = runPane(run);
    return pane?.includes('/') ? `writing ${paneLabel(pane)}` : 'working';
  }
  if (run.state === 'lost')
    return levelChip('critical', 'lost: its process went away before it finished', fresh);
  const out = run.output;
  if (!out) {
    const bad = (run.steps ?? []).find((x) => !x.ok);
    return bad ? `${bad.name}: ${firstLine(bad.note) || 'failed'}` : 'stopped with no output';
  }
  if (run.chain === 'run') {
    const r = out.result;
    const exit =
      out.exit && !String(r?.text).includes(`exit ${out.exit}`)
        ? h('span', { class: 'dim' }, ` · exit ${out.exit}`)
        : null;
    if (r?.level) return [levelChip(r.level, r.text, fresh), exit];
    const n = out.failures?.length ?? 0;
    return `exit ${out.exit} · ${n ? plural(n, 'failure') : 'no failures'}`;
  }
  if (run.chain === 'tree') {
    const qs = out.questions ?? [];
    return `${plural(qs.length, 'question')} · ${qs.filter((q) => !q.answered).length} open`;
  }
  if (run.chain === 'decide') {
    const n = out.changed?.length ?? 0;
    return `${askMark(out.applied?.q)} applied · ${n ? `${plural(n, 'line')} changed · ` : ''}${(out.open_questions ?? []).length} open`;
  }
  if (run.chain === 'ladder') {
    return (out.rungs ?? [])
      .map((r) => `${r.level ? LEVEL_GLYPH[r.level] : '–'} ${r.step}`)
      .join(' · ');
  }
  // A save says where it went, a resume where it came from; ▲ when the guard held a file.
  if (['deploy', 'save', 'resume'].includes(run.chain) && out.result?.level)
    return levelChip(out.result.level, out.result.text, fresh);
  if (run.chain === 'collect') {
    const repos = (out.repos ?? []).map((r) => `${r.name}@${sha7(r.sha)}`).join(', ');
    const what = (out.issues?.length ?? 0) > 1 ? plural(out.issues!.length, 'issue') : out.title;
    const saved = typeof out.assets === 'object' && 'saved' in out.assets ? out.assets.saved : 0;
    const images = saved ? ` · ${plural(saved, 'image')}` : '';
    return `${what} · ${plural(out.notes ?? 0, 'note')}${images}${repos ? ` · ${repos}` : ''}`;
  }
  return '';
}

function cardBody(run: Run) {
  const parts: HTMLElement[] = [
    h(
      'ol',
      { class: 'steps', 'aria-label': 'Steps' },
      ...(run.steps ?? []).map((x) => {
        const help = stepHelp(run.chain, x.name);
        return h(
          'li',
          { class: x.ok ? 'is-ok' : 'is-bad' },
          h('span', { class: 'st', 'aria-label': x.ok ? 'passed' : 'failed' }, x.ok ? '✓' : '✗'),
          // A tab stop only when it explains something: focus shows the tooltip, as hover does.
          h(
            'span',
            { class: 'step-n', 'data-tip': help, tabindex: help ? '0' : null },
            String(x.name),
          ),
          h('span', { class: 'sm' }, duration(x.ms)),
          x.note ? h('div', { class: 'note' }, ...withCommandBox(String(x.note))) : null,
        );
      }),
    ),
  ];
  if (run.state === 'running' && !(run.steps ?? []).length) {
    parts.push(h('p', { class: 'awaiting' }, '◌ the steps show when the run ends'));
  }
  const out = run.output;
  const r = out?.result;
  if (run.chain === 'decide' && out?.changed?.length) {
    parts.push(treeDiff(out.changed, 'What the answer changed'));
  }
  if (run.chain === 'ladder' && out?.rungs?.length) {
    parts.push(
      h(
        'ul',
        { class: 'fails result-parts', 'aria-label': 'Rungs' },
        ...out.rungs.map((g) =>
          h(
            'li',
            {},
            g.level
              ? levelChip(g.level, `${g.step}${g.alone ? ' (alone)' : ''} · ${g.text}`)
              : h('span', { class: 'dim' }, `– ${g.step}: ${g.text}`),
          ),
        ),
      ),
    );
  }
  if ((run.chain === 'run' || run.chain === 'deploy') && (r?.parts?.length ?? 0) > 1) {
    // ci:check and the like: each command's own result.
    parts.push(
      h(
        'ul',
        { class: 'fails result-parts', 'aria-label': 'Results by command' },
        ...(r?.parts ?? []).map((part) => h('li', {}, levelChip(part.level, part.text))),
      ),
    );
  }
  if (run.chain === 'run' && out?.failures?.length) {
    // A ladder's rungs are runs too: each has its own card, with these.
    const repo = current()?.steps?.[String(run.input?.step ?? '')]?.repo ?? null;
    parts.push(
      h(
        'ul',
        { class: 'fails', 'aria-label': 'Failures' },
        ...out.failures.map((f) =>
          h(
            'li',
            {},
            h('span', { class: 'st', 'aria-hidden': 'true' }, '✗'),
            h('span', { class: 'fk' }, String(f.kind)),
            h('span', { class: 'ff' }, failureAt(repo, f)),
            h('span', { class: 'fn' }, String(f.name)),
          ),
        ),
      ),
    );
  }
  // The pane it wrote, or, while it runs, the one it is writing (a log can be watched live).
  const pane =
    typeof out?.pane === 'string' ? out.pane : run.state === 'running' ? runPane(run) : null;
  if (pane?.includes('/')) {
    parts.push(
      h(
        'button',
        {
          type: 'button',
          class: 'link-btn pane-link press',
          onclick: (e) => revealPane(pane, e.currentTarget),
        },
        `Open ${paneLabel(pane)}`,
      ),
    );
  }
  return parts;
}

/**
 * A failure's `file:line` as the tool printed it, a link that opens it in VS Code in the step's
 * repo when it can: a relative path, or an absolute one inside that repo's checkout.
 */
function failureAt(repo: string | null, f: Failure) {
  if (!f.file) return '';
  const file = String(f.file);
  const line = f.line ?? null;
  const text = `${file}${line ? `:${line}` : ''}`;
  const rel = ABS_PATH.test(file) ? relativeTo(repo, file) : file;
  return (rel && vscodeLink(repo, rel, line, text)) || text;
}

/** What a decision changes in the drawing: each node's line(s) before (−) and after (+). */
function treeDiff(changed: ChangedNode[], label: string) {
  return h(
    'div',
    { class: 'tree-diff', 'aria-label': label },
    ...changed.flatMap((c) => [
      c.before
        ? h(
            'pre',
            { class: 'td-del' },
            String(c.before)
              .split('\n')
              .map((l) => `− ${l}`)
              .join('\n'),
          )
        : null,
      c.after
        ? h(
            'pre',
            { class: 'td-add' },
            String(c.after)
              .split('\n')
              .map((l) => `+ ${l}`)
              .join('\n'),
          )
        : null,
    ]),
  );
}

/**
 * A finished card's summary block: Claude's summary; "◌ awaiting summary" while the run needs one
 * (the server's `needs_summary`: a collect, a new tree, a ✗, ‼ or lost run; a record from an older
 * server, which doesn't say, awaits as before); else null, and the block stays empty (hidden).
 */
function summaryEl(run: Run) {
  if (run.summary && typeof run.summary_html === 'string') {
    const md = h('div', { class: 'md' });
    md.append(serverHtml(run.summary_html));
    return h('div', { class: 'summary' }, meta('Claude', run.summary.ts), md);
  }
  return run.needs_summary === false ? null : h('p', { class: 'awaiting' }, '◌ awaiting summary');
}

const CROSSFADE_MS = 200;
/**
 * `next` replaces a box's children in place: a crossfade over `ms` (the old one leaves faster), with
 * a 2 px blur bridging the two (into an empty box, only `next` comes in). The box stacks its
 * children in one grid cell. Used for a run's summary, a message's status row, and in the changes
 * window for counts, the diff label and a hunk edited again.
 */
function crossfade(box: HTMLElement, next: HTMLElement, ms = CROSSFADE_MS) {
  const prev = [...box.children];
  box.append(next);
  const reduce = reduceMotion.matches || !next.animate;
  if (reduce && !next.animate) {
    prev.forEach((n) => n.remove());
    return;
  }
  const hidden = reduce ? { opacity: 0 } : { opacity: 0, filter: 'blur(2px)' };
  const shown = reduce ? { opacity: 1 } : { opacity: 1, filter: 'blur(0px)' };
  next.animate([hidden, shown], { duration: ms, easing: EASE_OUT });
  for (const n of prev) {
    const out = n.animate([shown, hidden], {
      duration: Math.round(ms * LEAVE_SHARE),
      easing: 'ease-out',
      fill: 'forwards',
    });
    const drop = () => n.remove();
    out.finished.then(drop, drop);
    setTimeout(drop, DROP_AFTER_MS); // a timeline the browser throttles still ends with one child
  }
}

// ---- composer -----------------------------------------------------------------------------------

const msg = $<HTMLTextAreaElement>('#msg')!;
/** The chat column's help line: with a session whose chat is empty, never with no session. */
const chatEmpty = $('#chat-empty')!;
let statusTimer: ReturnType<typeof setTimeout> | undefined;
/** How long `✓ Sent` stays before the hint comes back. */
const SENT_SHOWN_MS = 2500;

function renderQuote() {
  const box = $('#quote')!;
  if (!state.quote) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  box.hidden = false;
  box.replaceChildren(
    h(
      'span',
      { class: 'chip', title: `${state.quote.line} (${state.quote.pane})` },
      h('span', { class: 'chip-t' }, state.quote.label),
      h(
        'button',
        {
          type: 'button',
          class: 'chip-x press',
          'aria-label': 'Remove the quote',
          onclick: () => {
            state.quote = null;
            renderQuote();
            msg.focus();
          },
        },
        '×',
      ),
    ),
  );
}

function renderRunButtons() {
  const steps = Object.entries(current()?.steps ?? {});
  $('#runs')!.hidden = steps.length === 0;
  reconcile(
    $('#run-btns')!,
    HTMLButtonElement,
    steps,
    ([name]) => name,
    ([name]) =>
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn-step press',
          onclick: (e) => requestRun(name, e.currentTarget),
        },
        name,
      ),
    (node, [name, def]) => {
      node.title = `${def?.cmd ?? ''}  (in ${def?.repo ?? '?'})`;
      node.setAttribute(ARIA.LABEL, `Run ${name}`);
    },
  );
  renderComposer();
}

/** States: idle, sending, sent, failed (with retry); offline when the server has stopped. */
function setStatus(kind: ComposerState, text: string | Node[] = '', retry: RetryFn | null = null) {
  clearTimeout(statusTimer);
  state.composer = kind;
  const box = $('#status')!;
  box.dataset.state = kind;
  if (kind === 'idle') box.replaceChildren('↵ send · ⇧↵ new line');
  else if (kind === 'sending') fill(box, text || 'Sending…');
  else if (kind === 'sent') {
    box.replaceChildren(h('span', { class: 'ok' }, '✓'), ` ${text || 'Sent'}`);
    statusTimer = setTimeout(() => setStatus('idle'), SENT_SHOWN_MS);
  } else if (kind === 'failed') {
    fill(
      box,
      h('span', { class: 'x' }, '✗'),
      ` ${text} `,
      retry ? h('button', { type: 'button', class: LINK_BTN, onclick: retry }, 'Retry') : null,
    );
  }
  msg.setAttribute(ARIA.INVALID, String(kind === 'failed' && !retry?.isRun));
  renderComposer();
}

/**
 * Over the message box while nobody watches the session: what you send waits. Drawn again only when
 * it changes, so the session list's refresh never folds what you opened.
 */
function renderUnwatched() {
  const box = $('#unwatched')!;
  const alone = state.conn === 'stopped' ? undefined : current()?.unwatched;
  const key = alone?.paste ?? '';
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  fill(
    box,
    alone
      ? h(
          'details',
          { class: HELD_FOLD },
          h(
            'summary',
            {},
            h('span', { class: 'pin-l' }, 'Nobody is watching: messages wait'),
            h('span', { class: 'pin-n' }, 'Open for what to paste into Claude Code'),
          ),
          h(
            'div',
            { class: 'held-b' },
            h('p', { class: HELD_NOTE }, alone.text),
            codeBox(h('pre', { class: 'paste' }, alone.paste)),
          ),
        )
      : null,
  );
}

/** Under the box a text was typed in, which keeps it: why Claude did not get it. */
function notReadNote({ reason }: EventResult): string {
  const why = reason ? `: ${reason.replace(/[.\s]+$/, '')}` : '';
  return `Held by the guard${why}. Claude didn't read it; edit it, or confirm in the terminal if it was you.`;
}

/**
 * Over the message box while the guard can't run: what is blocked and until when; open, why and
 * what to do. Drawn again only when it changes, as `renderUnwatched`.
 */
function renderBlocked() {
  const box = $('#blocked')!;
  const down = state.conn === 'stopped' ? undefined : current()?.blocked;
  const key = down ? JSON.stringify(down) : '';
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  for (const el of $$(`.${WAIT_WHEN}`)) el.textContent = waitWhen();
  fill(
    box,
    down
      ? h(
          'details',
          { class: HELD_FOLD },
          h(
            'summary',
            {},
            h('span', { class: 'pin-l' }, down.title),
            h('span', { class: 'pin-n' }, 'Open for why and what to do'),
          ),
          h(
            'div',
            { class: 'held-b' },
            h('p', { class: HELD_NOTE }, down.text),
            h(
              'p',
              { class: HELD_NOTE },
              'What you send waits in the chat, and goes to Claude by itself once it is checked.',
            ),
            down.paste === undefined ? null : codeBox(h('pre', { class: 'paste' }, down.paste)),
            down.judge
              ? h(
                  'p',
                  { class: HELD_NOTE },
                  'To go on without the judge in this session, with your passkey: ',
                  h('button', { type: 'button', class: LINK_BTN, onclick: openGuard }, 'The guard'),
                )
              : null,
          ),
        )
      : null,
  );
}

function renderComposer() {
  renderBlocked();
  renderUnwatched();
  const offline = state.conn === 'stopped';
  const busy = state.composer === 'sending';
  const noSession = !current();
  msg.disabled = offline || noSession;
  msg.readOnly = busy;
  $('#composer')!.toggleAttribute('data-guarding', busy);
  // With no session the box stays where it is, disabled, and says why, as when the server stops
  //; the help line about quoting and running steps goes until a session shows.
  msg.placeholder = offline
    ? 'The server stopped'
    : noSession
      ? 'No session to write to'
      : 'Feedback for Claude…';
  if (noSession) chatEmpty.hidden = true;
  $<HTMLButtonElement>('#send')!.disabled = offline || busy || noSession;
  $('#send')!.setAttribute(ARIA.BUSY, String(busy));
  for (const b of $$<HTMLButtonElement>('#run-btns button'))
    b.disabled = offline || noSession || b.getAttribute(ARIA.BUSY) === 'true';
  const box = $('#status')!;
  if (offline) {
    box.dataset.state = 'offline';
    box.replaceChildren(
      '○ Server stopped. Start it with ',
      h('code', {}, twCommand('up')),
      ' and this page reconnects.',
    );
  } else if (noSession) {
    box.dataset.state = 'nosession';
    box.replaceChildren('No session. Start one from the terminal, and it shows up here.');
  } else if (box.dataset.state === 'offline' || box.dataset.state === 'nosession')
    setStatus('idle');
}

async function sendText() {
  if (state.composer === 'sending' || state.conn === 'stopped' || !current()) return;
  const text = msg.value;
  if (!text.trim()) {
    msg.focus();
    return;
  }
  const body: EventBody = { kind: 'text', text };
  if (state.quote) body.quote = { pane: state.quote.pane, node: state.quote.node };
  if (new TextEncoder().encode(JSON.stringify(body)).length > MAX_BODY) {
    setStatus('failed', 'Over 8 KB. Split it into shorter messages.');
    return;
  }
  // The server guards the message before Claude sees it, which takes a few seconds.
  setStatus('sending', guardingEl('Checking with the guard…', new Date().toISOString()));
  try {
    const res = await api.event(state.s!, body);
    if (res?.held) {
      // Recorded as held (it shows in the chat); the text stays here to edit.
      setStatus('failed', notReadNote(res));
      loadChat();
      return;
    }
    msg.value = '';
    autosize();
    state.quote = null;
    renderQuote();
    setStatus(
      'sent',
      res?.waiting ? `Kept: it waits for the guard ${waitWhen()}` : 'Sent to Claude',
    );
    loadChat();
  } catch (err) {
    setStatus('failed', `Not sent: ${errorMessage(err)}.`, () => sendText());
    noteFetchError(err);
  }
}

async function requestRun(step: string, btn: HTMLButtonElement) {
  if (state.conn === 'stopped' || !current()) return;
  btn.setAttribute(ARIA.BUSY, 'true');
  btn.disabled = true;
  btn.classList.remove('is-error');
  try {
    await api.event(state.s!, { kind: 'run', step });
    setStatus('sent', `Run ${step} sent to Claude`);
    loadChat();
  } catch (err) {
    btn.classList.add('is-error');
    const retry = () =>
      requestRun(step, $<HTMLButtonElement>(`#run-btns [data-key="${CSS.escape(step)}"]`) ?? btn);
    retry.isRun = true;
    setStatus('failed', `Run ${step} not sent: ${errorMessage(err)}.`, retry);
    noteFetchError(err);
  } finally {
    btn.removeAttribute(ARIA.BUSY);
    renderComposer();
  }
}

/** Grows the message box with its text where `field-sizing: content` is missing, up to MSG_MAX_PX. */
const MSG_MAX_PX = 192;
const fieldSizing = CSS.supports('field-sizing', 'content');
function autosize() {
  if (fieldSizing) return;
  msg.style.height = 'auto';
  msg.style.height = `${Math.min(msg.scrollHeight + 2, MSG_MAX_PX)}px`;
}

/** The narrow layout's button that opens and closes the chat. */
const CHAT_TOGGLE = '#chat-toggle';

function setChatOpen(open: boolean) {
  state.chatOpen = open;
  $('#chat')!.classList.toggle('is-open', open);
  $(CHAT_TOGGLE)!.setAttribute(ARIA.EXPANDED, String(open));
  $('#chat-caret')!.textContent = open ? '▾' : '▴';
  if (open) {
    clearUnseen();
    const wrap = $(TIMELINE_WRAP)!;
    chatPinned = true;
    requestAnimationFrame(() => (wrap.scrollTop = wrap.scrollHeight));
  }
}

// ---- Copy on code blocks ------------------------------------------------------------------------
// Every code block (md panes, Claude's lines and summaries, a fenced block you sent) has a Copy
// button. "Copied" crossfades in for COPIED_MS, then back; a polite status says it too.

const COPIED_MS = 1200;

/**
 * A code block's text as it came: each redaction chip back to its marker, and no final newline
 * (a command pasted into a terminal should not run on its own).
 */
function codeText(pre: HTMLPreElement) {
  const copy = document.importNode(pre, true);
  for (const chip of copy.querySelectorAll<HTMLElement>('[data-marker]'))
    chip.replaceWith(chip.dataset.marker!);
  return copy.textContent.replace(/\n$/, '');
}

async function copyCode(btn: CopyButton) {
  const pre = btn.closest('.code')?.querySelector('pre');
  if (!pre) return;
  let ok = true;
  try {
    await navigator.clipboard.writeText(codeText(pre));
  } catch {
    ok = false; // no clipboard here, or the browser refused it
  }
  $('.copy-done', btn)!.textContent = ok ? 'Copied' : 'Not copied';
  btn.dataset.copied = ok ? 'ok' : 'failed';
  const live = $('#copy-live')!;
  live.textContent = '';
  requestAnimationFrame(
    () => (live.textContent = ok ? 'Copied' : 'Not copied: the browser refused the clipboard'),
  );
  clearTimeout(btn.copiedTimer);
  btn.copiedTimer = setTimeout(() => {
    delete btn.dataset.copied;
    live.textContent = '';
  }, COPIED_MS);
}
document.addEventListener('click', (e) => {
  const btn = e.target instanceof Element ? e.target.closest<CopyButton>('button.copy') : null;
  if (btn) copyCode(btn);
});

// ---- copy from a pane, paste into the chat -------------------------------------------------------
// A selection inside one pane copies as two types: the text as it is (text/plain, so a paste
// anywhere else, a terminal or GitLab, is just the lines) and PANE_CLIP, which only this page
// reads: the session, window, pane and text. Pasted into the message box, that becomes a source
// line, `From window 1-plan › pane flow (be-25:1.flow):` (the ref `tw tree` takes), and the lines
// in a fenced block, at the cursor and editable before sending; the guard reads it with the rest.
// A selection across panes, or any other paste, is left to the browser.

const PANE_CLIP = 'application/x-tree-web';

/** The selection, when it lies inside one pane's body: {s, window, pane, text}; else null. */
function paneSelection(): PaneClip | null {
  const sel = getSelection();
  if (!sel || sel.rangeCount !== 1 || sel.isCollapsed || !state.s) return null;
  const node = sel.getRangeAt(0).commonAncestorContainer;
  const body = (node instanceof Element ? node : node.parentElement)?.closest('.pane-body');
  const p = state.panes.get(body?.closest<HTMLElement>('.pane')?.dataset.path ?? '');
  const text = sel.toString();
  if (!p || !text.trim()) return null;
  return { s: state.s, window: p.w, pane: p.info.name, text };
}

document.addEventListener('copy', (e) => {
  if (!e.clipboardData || inTextField(document.activeElement)) return;
  const src = paneSelection();
  if (!src) return;
  e.clipboardData.setData('text/plain', src.text);
  e.clipboardData.setData(PANE_CLIP, JSON.stringify(src));
  e.preventDefault();
});

/** The shortest markdown code fence: three backticks. */
const MIN_FENCE = 3;
/** The text a pane copy pastes as: its source line, then its lines fenced (a longer fence when they hold one). */
function sourcedBlock(raw: string) {
  let src: unknown;
  try {
    src = JSON.parse(raw);
  } catch {
    return null;
  }
  const win = String(field(src, 'window') ?? '');
  const w = WINDOW_DIR.exec(win);
  const s = String(field(src, 's') ?? '');
  const pane = String(field(src, 'pane') ?? '');
  const text = field(src, 'text');
  if (!w || !/^[a-z0-9-]+$/.test(s) || !/^[\w-]+$/.test(pane) || typeof text !== 'string')
    return null;
  const lines = text.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '');
  if (!lines.trim()) return null;
  const fence = '`'.repeat(
    Math.max(MIN_FENCE, ...(lines.match(/`+/g) ?? []).map((run) => run.length + 1)),
  );
  return `From window ${win} › pane ${pane} (${s}:${w[1]}.${pane}):\n${fence}text\n${lines}\n${fence}\n`;
}

msg.addEventListener('paste', (e) => {
  const block = sourcedBlock(e.clipboardData?.getData(PANE_CLIP) || 'null');
  if (!block) return;
  e.preventDefault();
  // On a line of its own; insertText keeps the box's undo and fires `input` (its height, its status).
  const before = msg.value.slice(0, msg.selectionStart);
  const text = before && !before.endsWith('\n') ? `\n${block}` : block;
  if (!document.execCommand('insertText', false, text)) {
    msg.setRangeText(text, msg.selectionStart, msg.selectionEnd, 'end');
    msg.dispatchEvent(new Event('input', { bubbles: true }));
  }
});

// ---- changes window -----------------------------------------------------------------------------
// Window 9. The live list (base HEAD) is the watcher's: rows in the order files were first changed,
// never re-sorted, kept current by `changes` events. A file's diff opens in follow mode (tail -f):
// each event carries its whole hunk list, which is matched to the hunks on screen by their HEAD-side
// lines. A new hunk wipes in, one edited again crossfades, lines just written glow, lines just
// removed draw their strike, and the view scrolls to the newest change until you scroll up.

const chBox = $('#changes')!;
const diffBody = $('#diff-body')!;
/** The open file's state, beside its path (`renderDiffState`). */
const DIFF_STATE = '#diff-state';
const EXIT_MS = 150; // a reverted row's exit (--dur-pop)
const EXIT_SETTLE_MS = 30; // after the exit ends, before the list drops the row
const CH_FADE_MS = 150; // a row's count, or the diff label, crossfading
const MR_DEBOUNCE_MS = 400;
let viewSeq = 0;

function freshChanges(): ChangesState {
  return {
    base: 'HEAD', // 'HEAD' (Uncommitted) | 'mr' (Branch: the work tree against the merge-base)
    live: new Map(), // key → row, in first-change order (a Map keeps insertion order)
    mr: new Map(), // the same against the merge-base, from git; rows keep their places on refetch
    loaded: false,
    error: null,
    bases: {}, // each repo's base branch, by name (the server's `mrBase`)
    noBase: [], // the repos with none, and what to do
    failed: [],
    why: null,
    mrLoaded: false,
    mrError: null,
    mrStale: true,
    gone: null, // the repos whose folder is gone, as the last list (either base) said
    rev: 0, // bumped per `changes` event: a list fetch keeps the rows an event wrote meanwhile
    last: new Map(), // key → the last {add, del} that was not 0: a committed row keeps what it had
    open: null, // the diff view (openFile)
  };
}

const fileKey = (f: Pick<ChangedFile, 'repo' | 'path'>) => `${f.repo}\u0000${f.path}`;
const rowsNow = () => (state.ch.base === 'mr' ? state.ch.mr : state.ch.live);
const viewOf = () => state.ch.open;

/** A list row from the API or an event; `live` rows remember their last counts. */
function rowOf(f: Omit<ChangedFile, 'hunks'>, live: boolean): ChangeRow {
  const key = fileKey(f);
  const add = Number(f.add) || 0;
  const del = Number(f.del) || 0;
  if (live && (add || del)) state.ch.last.set(key, { add, del });
  return {
    key,
    repo: String(f.repo),
    path: String(f.path),
    state: f.state,
    add,
    del,
    commit: f.commit ?? null,
    deleted: f.deleted === true, // the work tree no longer has it: nothing to open in VS Code
  };
}

/** The directory muted, the name in ink; the repo first when the session has more than one. */
function pathEls(repo: string, path: string) {
  const cut = path.lastIndexOf('/') + 1;
  return [
    (current()?.repos?.length ?? 0) > 1 ? h('span', { class: 'ch-repo' }, `${repo}:`) : null,
    cut ? h('span', { class: 'ch-dir' }, path.slice(0, cut)) : null,
    h('span', { class: 'ch-name' }, path.slice(cut)),
  ];
}
const countEl = (add: number, del: number) =>
  h(
    'span',
    {},
    h('span', { class: 'ch-add' }, `+${add}`),
    ' ',
    h('span', { class: 'ch-del' }, `−${del}`),
  );

const DSTAT_BLOCKS = 5;
/** Filled blocks of five (DSTAT_BLOCKS) for `add` + `del` lines, on a log scale: [added, removed]. */
function blocks(add: number, del: number): [number, number] {
  const total = add + del;
  if (!total) return [0, 0];
  const filled = Math.min(DSTAT_BLOCKS, Math.ceil(Math.log2(total + 1)));
  let a = Math.round((filled * add) / total);
  if (add && !a) a = 1;
  if (del && a === filled && filled > 1) a -= 1;
  return [a, filled - a];
}

function resetChanges() {
  state.ch = freshChanges();
  clearTimeout(mrTimer);
  $('#ch-files')!.replaceChildren();
  $('#ch-side-msg')!.hidden = true;
  $('#diff-h')!.hidden = true;
  $('#hunks')!.replaceChildren();
  $('#diff-msg')!.replaceChildren();
  renderPill(null);
  renderChangesSum();
  renderBaseToggle();
}

/** The live list from the server; rows an event changed while it was in flight are kept. */
function loadChanges() {
  const s = state.s;
  const gen = state.gen;
  if (!s) return Promise.resolve();
  return single(`${gen}:changes`, async () => {
    const ch = state.ch;
    const rev = ch.rev;
    try {
      const data = await api.changes(s);
      if (state.gen !== gen) return;
      const next = new Map<string, ChangeRow>();
      for (const f of data.files ?? []) {
        const mine = ch.live.get(fileKey(f));
        const row = mine && mine.rev! > rev ? mine : { ...rowOf(f, true), rev: 0 };
        next.set(row.key, row);
      }
      for (const [key, mine] of ch.live) if (!next.has(key) && mine.rev! > rev) next.set(key, mine);
      Object.assign(ch, { live: next, loaded: true, error: null, gone: data.gone ?? null });
      Object.assign(ch, { failed: data.failed ?? [], why: null });
    } catch (err) {
      if (state.gen !== gen) return;
      ch.error = errorMessage(err);
      noteFetchError(err);
    }
    renderChangesSum();
    if (!chBox.hidden && ch.base === 'HEAD') {
      renderFileList(true);
      if (!ch.open) renderNoFile();
    }
  });
}

/** The list against the merge-base, from git: known rows keep their places, new ones go last. */
function loadMr(quiet: boolean) {
  const s = state.s;
  const gen = state.gen;
  if (!s) return Promise.resolve();
  return single(`${gen}:changes-mr`, async () => {
    const ch = state.ch;
    try {
      const data = await api.changes(s, { base: 'mr' });
      if (state.gen !== gen) return;
      const incoming = new Map(
        (data.files ?? []).map((f): [string, ChangeRow] => [fileKey(f), rowOf(f, false)]),
      );
      const next = new Map<string, ChangeRow>();
      for (const key of ch.mr.keys()) if (incoming.has(key)) next.set(key, incoming.get(key)!);
      for (const [key, row] of incoming) if (!next.has(key)) next.set(key, row);
      const gone = data.gone ?? null;
      Object.assign(ch, { bases: data.bases ?? {}, noBase: data.no_base ?? [] });
      Object.assign(ch, { failed: data.failed ?? [], why: null });
      Object.assign(ch, { mr: next, mrLoaded: true, mrError: null, mrStale: false, gone });
    } catch (err) {
      if (state.gen !== gen) return;
      ch.mrError = errorMessage(err);
      noteFetchError(err);
    }
    if (!chBox.hidden && ch.base === 'mr') {
      renderFileList(quiet);
      if (!ch.open) renderNoFile();
    }
  });
}

let mrTimer: ReturnType<typeof setTimeout> | undefined;
/** Against the merge-base, a `changes` event means: fetch the list and the open diff again, soon. */
function scheduleMr() {
  clearTimeout(mrTimer);
  mrTimer = setTimeout(() => {
    const ch = state.ch;
    if (chBox.hidden || ch.base !== 'mr') {
      ch.mrStale = true;
      return;
    }
    loadMr(false);
    if (ch.open?.base === 'mr') loadFile(ch.open, true);
  }, MR_DEBOUNCE_MS);
}

/** After a reconnect: what the missed events would have said. */
function resyncChanges() {
  const ch = state.ch;
  loadChanges();
  ch.mrStale = true;
  if (!chBox.hidden && ch.base === 'mr') loadMr(true);
  if (ch.open && (ch.open.base === 'HEAD' || !chBox.hidden)) loadFile(ch.open, false);
}

/** "3 files changed · editing 1 ●", from the live list, on every window. */
function renderChangesSum() {
  const rows = [...state.ch.live.values()].filter((r) => !r.leaving && r.state !== 'reverted');
  const editing = rows.filter((r) => r.state === 'editing').length;
  $('#ch-sum')!.hidden = !rows.length;
  $('#ch-sum-files')!.textContent = plural(rows.length, 'file');
  $('#ch-sum-edit')!.hidden = !editing;
  $('#ch-sum-n')!.textContent = String(editing);
}

function renderBaseToggle() {
  const box = $('#ch-base')!;
  box.hidden = state.w !== CHANGES;
  for (const b of $$('.seg-btn', box))
    b.setAttribute(ARIA.PRESSED, String(b.dataset.base === state.ch.base));
}

/** Window 9 shown: everything without motion, then what changes animates. */
function renderChanges() {
  const ch = state.ch;
  renderBaseToggle();
  if (ch.base === 'mr' && ch.mrStale) {
    loadMr(true);
    if (ch.open?.base === 'mr') loadFile(ch.open, false);
  }
  renderFileList(true);
  if (!ch.open) renderNoFile();
  else if (ch.open.follow && ch.open.newest) scrollToSlot(ch.open, ch.open.newest);
}

function setBase(base: string | undefined) {
  const ch = state.ch;
  if (ch.base === base || (base !== 'HEAD' && base !== 'mr')) return;
  ch.base = base;
  renderBaseToggle();
  renderFileList(true);
  if (base === 'mr') loadMr(true);
  if (ch.open)
    openFile(ch.open.repo, ch.open.path); // the same file against the new base
  else renderNoFile();
}

// -- the file list

function renderFileList(quiet = false) {
  const list = $('#ch-files')!;
  if (quiet) list.classList.add('quiet');
  reconcile(
    list,
    HTMLLIElement,
    [...rowsNow().values()],
    (r) => r.key,
    fileRow,
    (li, r) => updateRow(li, r, quiet),
  );
  if (quiet)
    requestAnimationFrame(() => requestAnimationFrame(() => list.classList.remove('quiet')));
  renderSideMsg();
}

/** A row: the file, which opens its diff here, then `</>`, which opens the file in VS Code. */
function fileRow() {
  return h(
    'li',
    { class: 'ch-item' },
    h(
      'button',
      { type: 'button', class: 'ch-row' },
      h('span', { class: 'ch-mark', 'aria-hidden': 'true' }),
      h('span', { class: 'ch-path' }),
      h('span', { class: 'ch-sha', hidden: true }),
      h(
        'span',
        { class: 'ch-stats' },
        h('span', { class: 'ch-count' }),
        h(
          'span',
          { class: 'dstat', 'aria-hidden': 'true' },
          h('i'),
          h('i'),
          h('i'),
          h('i'),
          h('i'),
        ),
        h('span', { class: 'ch-word' }),
      ),
      h('span', { class: 'sr ch-sr' }),
    ),
    h('a', { class: 'vsc ch-code', hidden: true }, lineIcon(ICON.code)),
  );
}

function updateRow(li: HTMLLIElement, r: ChangeRow, quiet: boolean) {
  const btn = $<HTMLButtonElement>(':scope > button', li)!;
  // A deleted file has nothing to open.
  const code = $<HTMLAnchorElement>('.ch-code', li)!;
  const to = r.deleted ? null : vscodeTarget(r.repo, r.path);
  code.hidden = !to;
  if (to) {
    code.href = to.href;
    code.setAttribute(ARIA.LABEL, vscodeLabel(r.path));
    code.title = `Open in VS Code: ${to.path}`;
  } else for (const attr of ['href', ARIA.LABEL, 'title']) code.removeAttribute(attr);
  li.dataset.state = r.state;
  li.classList.toggle('is-leaving', !!r.leaving);
  btn.setAttribute(ARIA.CURRENT, String(viewOf()?.key === r.key));
  btn.title = `${r.repo}: ${r.path}`;
  const path = $('.ch-path', btn)!;
  if (!path.childElementCount) fill(path, ...pathEls(r.repo, r.path));
  const mark = $('.ch-mark', btn)!;
  const kind = r.state === 'editing' ? 'dot' : r.state === 'committed' ? 'ok' : '';
  if (mark.dataset.kind !== kind) {
    mark.dataset.kind = kind;
    fill(mark, kind === 'dot' ? h('span', { class: 'ch-dot' }, '●') : kind === 'ok' ? '✓' : null);
  }
  const sha = $('.ch-sha', btn)!;
  sha.hidden = r.state !== 'committed';
  sha.textContent = r.state === 'committed' ? sha7(r.commit) : '';
  // A committed row keeps the counts it had; a reverted one has none.
  const shown =
    r.state === 'committed'
      ? (state.ch.last.get(r.key) ?? null)
      : r.state === 'reverted'
        ? null
        : r;
  const text = shown ? `+${shown.add} −${shown.del}` : r.state === 'reverted' ? 'reverted' : '';
  const count = $('.ch-count', btn)!;
  if (count.dataset.text !== text) {
    const fresh = count.dataset.text === undefined;
    count.dataset.text = text;
    const next = shown ? countEl(shown.add, shown.del) : h('span', {}, text);
    if (fresh || quiet || reduceMotion.matches || chBox.hidden) fill(count, next);
    else crossfade(count, next, CH_FADE_MS);
  }
  const [a, d]: [number, number] = shown ? blocks(shown.add, shown.del) : [0, 0];
  $$('.dstat i', btn).forEach((cell, i) => {
    cell.className = i < a ? 'a' : i < a + d ? 'd' : '';
  });
  $('.ch-word', btn)!.textContent = r.state === 'editing' ? 'editing' : '';
  const said =
    (
      {
        editing: ', editing',
        committed: `, committed in ${sha7(r.commit)}`,
        reverted: ', reverted',
      } as Partial<Record<FileState, string>>
    )[r.state] ?? '';
  $('.ch-sr', btn)!.textContent =
    `${said}${shown ? `, ${shown.add} added, ${shown.del} removed` : ''}`;
}

function renderSideMsg() {
  const ch = state.ch;
  const mr = ch.base === 'mr';
  const error = mr ? ch.mrError : ch.error;
  const loaded = mr ? ch.mrLoaded : ch.loaded;
  let kids = null;
  if (error) {
    kids = [
      h('p', {}, h('span', { class: 'x' }, '✗'), ' The changes could not be read.'),
      detailsEl(error),
      h(
        'button',
        { type: 'button', class: 'btn press', onclick: () => (mr ? loadMr(true) : loadChanges()) },
        'Try again',
      ),
    ];
  } else if (!loaded)
    kids = [h('div', { class: 'skel', 'aria-label': 'Loading' }, h('i'), h('i'), h('i'))];
  else if (ch.gone) {
    // Beside the list of the repos still there; what to do is in the diff's place (renderNoFile).
    const names = ch.gone.repos.join(', ');
    const whose = ch.gone.repos.length > 1 ? 'their folders are' : 'its folder is';
    kids = [
      h('p', {}, h('span', { class: 'x' }, '✗'), ` No changes from ${names}: ${whose} gone.`),
    ];
  } else if (!rowsNow().size) kids = [h('p', {}, 'No files.')];
  else if (repoTrouble().length) kids = noteEls(repoTrouble());
  const box = $('#ch-side-msg')!;
  box.hidden = !kids;
  if (kids) fill(box, ...kids);
}

/** A reverted file's last event: its row leaves (150 ms), then goes from the list. */
function dropRow(key: string) {
  const ch = state.ch;
  const row = ch.live.get(key);
  if (!row) return;
  if (reduceMotion.matches || chBox.hidden || ch.base !== 'HEAD') {
    ch.live.delete(key);
    return;
  }
  const leaving = { ...row, leaving: true };
  ch.live.set(key, leaving);
  setTimeout(() => {
    if (ch.live.get(key) !== leaving) return; // back before it left
    ch.live.delete(key);
    if (state.ch === ch && !chBox.hidden && ch.base === 'HEAD') renderFileList();
  }, EXIT_MS + EXIT_SETTLE_MS);
}

// -- the diff

/** git's or the system's own words, closed: what a sentence of ours says is above it. */
const detailsEl = (text: string) =>
  h('details', { class: 'why-d' }, h('summary', {}, 'Details'), h('pre', {}, text));

/** The repos this view can't show: git could not read them, or no branch to compare with is known. */
const repoTrouble = () => [...state.ch.failed, ...(state.ch.base === 'mr' ? state.ch.noBase : [])];

/** One sentence per repo, with the command that helps, the other view, and git's words. */
function noteEls(notes: RepoNote[]): Node[] {
  return notes.flatMap((x) => [
    h('p', {}, x.text),
    ...(x.command ? [codeBox(h('pre', { class: 'paste' }, x.command))] : []),
    ...(x.view ? [viewButton(x.view)] : []),
    ...(x.details ? [detailsEl(x.details)] : []),
  ]);
}
const viewButton = (view: 'HEAD' | 'mr') =>
  h(
    'button',
    { type: 'button', class: 'btn press', onclick: () => setBase(view) },
    view === 'mr' ? 'Show the branch' : 'Show what is not committed',
  );

/** Why the view shown is empty, from the server; drawn in place once it is here. */
function loadWhy() {
  const { ch, s, gen } = state;
  const base = ch.base;
  if (!s || ch.why?.base === base) return;
  const why: NonNullable<typeof ch.why> = { base, notes: null };
  ch.why = why;
  const got = (notes: RepoNote[]) => {
    if (state.gen !== gen || ch.why !== why) return;
    why.notes = notes;
    if (!ch.open && !chBox.hidden) renderNoFile();
  };
  api.whyEmpty(s, base).then(
    (data) => {
      got(data.notes);
    },
    (err: unknown) => {
      got([]);
      noteFetchError(err);
    },
  );
}

function renderNoFile() {
  const ch = state.ch;
  $('#diff-h')!.hidden = true;
  $('#hunks')!.replaceChildren();
  renderPill(null);
  if (!(ch.base === 'mr' ? ch.mrLoaded : ch.loaded)) {
    $('#diff-msg')!.replaceChildren();
    return;
  }
  const mr = ch.base === 'mr';
  const none = !rowsNow().size;
  if (none) loadWhy();
  const why = none && ch.why?.base === ch.base ? ch.why.notes : [];
  const notes = noteEls([...(none ? repoTrouble() : []), ...(why ?? [])]);
  // The other view, when this one can't show a repo that it can.
  if (none && mr && ch.noBase.length) notes.push(viewButton('HEAD'));
  let box;
  if (ch.gone) {
    const [said, command] = withCommandBox(ch.gone.text);
    box = quietBox(`The folder of ${ch.gone.repos.join(', ')} is gone`, [
      h('p', {}, said),
      command,
      ...notes,
    ]);
  } else if (!none) {
    box = quietBox('Pick a file', [
      h(
        'p',
        {},
        'Its diff follows each edit as it lands, like tail -f. Scroll up to read without it; ',
        h('kbd', {}, '^B'),
        ' ',
        h('kbd', {}, ']'),
        ' brings you back to the newest change.',
      ),
    ]);
  } else
    box = quietBox(mr ? 'Nothing to show on this branch' : 'Nothing uncommitted', [
      ...notes,
      ...(why ? [] : [h('p', {}, 'Looking…')]),
    ]);
  fill($('#diff-msg')!, box);
}

/** Opens one file's diff in follow mode, at the top, without motion. */
function openFile(repo: string, path: string) {
  const ch = state.ch;
  const key = fileKey({ repo, path });
  if (ch.open?.key === key && ch.open.base === ch.base && ch.open.data !== undefined) {
    setFollow(ch.open, true); // already open: back to the newest change
    return;
  }
  const view: DiffView = {
    id: (viewSeq += 1),
    key,
    repo,
    path,
    base: ch.base,
    data: undefined, // undefined until the first answer; null when the file has no change
    slots: [], // [{hunk, el}] on screen, in order
    gaps: new Map(), // gap nodes by their HEAD-side lines and state, reused across renders
    expanded: new Set(), // gaps opened, as `from-to` (HEAD-side lines, which edits do not move)
    baseLines: null, // HEAD-side line → text, from context=full
    follow: true,
    pending: 0, // changes that landed while not following
    newest: null, // the slot of the newest change
    rev: 0, // bumped per event applied: an answer from before it is dropped
    lastTop: 0,
  };
  ch.open = view;
  $('#diff-h')!.hidden = false;
  fill($('#diff-path')!, ...pathEls(repo, path));
  $('#diff-path')!.title = `${repo}: ${path}`;
  $(DIFF_STATE)!.replaceChildren();
  setFollow(view, true, false);
  $('#hunks')!.replaceChildren();
  fill(
    $('#diff-msg')!,
    h('div', { class: 'skel', 'aria-label': 'Loading' }, h('i'), h('i'), h('i'), h('i')),
  );
  diffBody.scrollTop = 0;
  for (const li of $$(':scope > *', $('#ch-files')!)) {
    li.firstElementChild!.setAttribute(ARIA.CURRENT, String(li.dataset.key === key));
  }
  loadFile(view, false);
}

const fileQuery = (view: DiffView): FileChangesQuery => ({
  repo: view.repo,
  path: view.path,
  base: view.base === 'mr' ? 'mr' : undefined,
});

function loadFile(view: DiffView, animate: boolean) {
  const s = state.s;
  const gen = state.gen;
  return single(`${gen}:file:${view.id}`, async () => {
    const rev = view.rev;
    const stale = () => state.gen !== gen || state.ch.open !== view || view.rev !== rev;
    try {
      const data = await api.changes(s!, fileQuery(view));
      if (!stale()) applyFile(view, data, animate);
    } catch (err) {
      if (stale()) return;
      if (err instanceof HttpError && err.status === HTTP.NOT_FOUND) applyFile(view, null, false);
      else if (isGone(err)) {
        applyFile(view, null, false); // no old diff beside it
        fill($(DIFF_STATE)!, h('span', {}, 'folder gone'));
        const said = withCommandBox(errorMessage(err));
        const x = h('span', { class: 'x' }, '✗');
        fill($('#diff-msg')!, h('div', { class: PANE_ERROR, role: 'alert' }, x, ' ', ...said));
      } else {
        fill(
          $('#diff-msg')!,
          h(
            'div',
            { class: PANE_ERROR, role: 'alert' },
            h(
              'p',
              {},
              h('span', { class: 'x' }, '✗'),
              ` Could not load ${view.path}: ${errorMessage(err)}`,
            ),
            h(
              'button',
              { type: 'button', class: 'btn press', onclick: () => loadFile(view, false) },
              'Try again',
            ),
          ),
        );
      }
      noteFetchError(err);
    }
  });
}

/** One answer or event for the open file; `animate` false on open, base switch and reload. */
function applyFile(view: DiffView, data: FileChanges | null, animate: boolean) {
  const first = view.data === undefined;
  view.data = data;
  renderDiffState(view, animate && !first);
  const hunks = data?.hunks ?? [];
  if (!hunks.length) {
    view.slots = [];
    view.gaps.clear();
    $('#hunks')!.replaceChildren();
    fill($('#diff-msg')!, emptyDiff(view));
    return;
  }
  $('#diff-msg')!.replaceChildren();
  renderHunks(view, hunks, animate && !first);
}

/** The header's label: `editing ●` while written, then `+12 −3 vs HEAD`; it crossfades as it settles. */
function diffLabel(view: DiffView) {
  const d = view.data;
  const vs = view.base === 'mr' ? 'vs merge-base' : 'vs HEAD';
  if (!d) return h('span', {}, `no change ${vs}`);
  if (d.state === 'editing')
    return h('span', {}, 'editing ', h('span', { class: 'ch-dot', 'aria-hidden': 'true' }, '●'));
  if (d.state === 'committed')
    return h('span', {}, h('span', { class: 'ok' }, '✓'), ` committed ${sha7(d.commit)}`);
  if (d.state === 'reverted') return h('span', {}, 'reverted');
  return h('span', {}, h('span', { class: 'ch-add' }, `+${d.add}`), ` −${d.del} ${vs}`);
}
function renderDiffState(view: DiffView, animate: boolean) {
  const box = $(DIFF_STATE)!;
  const next = diffLabel(view);
  if (box.childElementCount === 1 && box.textContent === next.textContent) return;
  if (animate && !reduceMotion.matches && box.firstElementChild) crossfade(box, next, CH_FADE_MS);
  else fill(box, next);
}

function emptyDiff(view: DiffView) {
  const d = view.data;
  if (d?.state === 'committed') {
    return quietBox(`Committed in ${sha7(d.commit)}`, [
      h('p', {}, 'Its diff against HEAD is empty now. Branch (MR) still shows what it changed.'),
      h(
        'button',
        { type: 'button', class: 'btn press', onclick: () => setBase('mr') },
        'Show Branch (MR)',
      ),
    ]);
  }
  if (d?.state === 'reverted')
    return quietBox('Reverted', [
      h('p', {}, 'The file matches HEAD again, so its row leaves the list.'),
    ]);
  if (d?.state === 'editing') {
    // A write that emptied the diff stays `editing` for 3 s, then turns reverted (or committed).
    return quietBox('No changed lines right now', [
      h(
        'p',
        {},
        'It was written less than 3 s ago: it matches HEAD again, or git shows no lines for it (a binary file).',
      ),
    ]);
  }
  if (d)
    return quietBox('No lines to show', [
      h('p', {}, 'git sees a change but no changed lines: a binary file, or only its mode.'),
    ]);
  return view.base === 'mr'
    ? quietBox('No change on this branch', [
        h(
          'p',
          {},
          `${view.path} is the same as on ${state.ch.bases[view.repo] ?? 'its base branch'}.`,
        ),
      ])
    : quietBox('No uncommitted change', [h('p', {}, `${view.path} is as it was committed.`)]);
}

/** The first and last line a hunk covers on one side; a side with no lines sits after `start`. */
const sideSpan = (start: number, count: number): [number, number] =>
  count ? [start, start + count - 1] : [start + 1, start];
const headSpan = (hk: Hunk): [number, number] => [
  hk.oldStart,
  hk.oldStart + Math.max(hk.oldLines, 1) - 1,
];
function overlaps(a: Hunk, b: Hunk) {
  const [a0, a1] = headSpan(a);
  const [b0, b1] = headSpan(b);
  return a0 <= b1 && b0 <= a1;
}
const sameLines = (a: Hunk, b: Hunk) =>
  a.lines.length === b.lines.length &&
  a.lines.every((l, i) => l.kind === b.lines[i]!.kind && l.text === b.lines[i]!.text);

/**
 * Renders the hunks in place. A hunk with the same HEAD-side lines and text stays as it is (an edit
 * above only renumbers it); one overlapping a hunk on screen was edited again and crossfades; any
 * other is new and wipes in. Lines just written glow and lines just removed draw their strike.
 */
function renderHunks(view: DiffView, hunks: Hunk[], animate: boolean) {
  const box = $('#hunks')!;
  const motion = animate && !reduceMotion.matches;
  // Reduced motion: the still tint marks only the latest change.
  if (animate && !motion) for (const n of $$('.dl.glow', box)) n.classList.remove('glow');
  checkBase(view, hunks);
  const old = view.slots;
  const used = new Set<DiffSlot>();
  const slots: DiffSlot[] = [];
  const changed: HTMLElement[] = [];
  for (const hk of hunks) {
    const same = old.find(
      (o) =>
        !used.has(o) &&
        o.hunk.oldStart === hk.oldStart &&
        o.hunk.oldLines === hk.oldLines &&
        sameLines(o.hunk, hk),
    );
    if (same) {
      used.add(same);
      if (same.hunk.newStart !== hk.newStart || same.hunk.header !== hk.header)
        fill(same.el, hunkEl(view, hk, null));
      slots.push({ hunk: hk, el: same.el });
      continue;
    }
    const near = old.filter((o) => !used.has(o) && overlaps(o.hunk, hk));
    for (const o of near) used.add(o);
    const el = hunkEl(view, hk, animate ? near.flatMap((o) => o.hunk.lines) : null);
    if (near.length) {
      const slot = near[0]!.el;
      if (motion) crossfade(slot, el);
      else fill(slot, el);
      slots.push({ hunk: hk, el: slot });
      if (animate) changed.push(slot);
    } else {
      // The wipe (and its reduced-motion "at once") is CSS: .hunk-slot.wipe.
      const slot = h('div', { class: animate ? 'hunk-slot wipe' : 'hunk-slot' }, el);
      slots.push({ hunk: hk, el: slot });
      if (animate) changed.push(slot);
    }
  }
  view.slots = slots;
  const nodes: HTMLElement[] = [];
  slots.forEach((s, i) => {
    const gap = gapNode(view, slots[i - 1]?.hunk ?? null, s.hunk);
    if (gap) nodes.push(gap);
    nodes.push(s.el);
  });
  arrange(box, nodes);
  for (const [key, node] of view.gaps) if (!node.isConnected) view.gaps.delete(key);
  if (!changed.length) return;
  view.newest = changed.at(-1);
  if (view.follow) scrollToSlot(view, view.newest);
  else {
    view.pending += changed.length;
    renderPill(view);
  }
}

/** For each +/− line, whether it was just written ('glow') or just removed ('draw'), against `before`. */
function marksFor(lines: DiffLine[], before: DiffLine[] | null) {
  if (!before) return lines.map(() => '');
  const left = new Map<string, number>();
  for (const l of before)
    if (l.kind !== ' ') left.set(l.kind + l.text, (left.get(l.kind + l.text) ?? 0) + 1);
  return lines.map((l) => {
    if (l.kind === ' ') return '';
    const n = left.get(l.kind + l.text) ?? 0;
    if (n) {
      left.set(l.kind + l.text, n - 1);
      return '';
    }
    return l.kind === '+' ? 'glow' : 'draw';
  });
}

/**
 * A hunk: its header, whose `@@ … @@` opens the file in VS Code at the hunk's new start line (none
 * for a deleted file), then its lines.
 */
function hunkEl(view: DiffView, hk: Hunk, before: DiffLine[] | null) {
  const marks = marksFor(hk.lines, before);
  let o = hk.oldStart;
  let n = hk.newStart;
  const rows = hk.lines.map((l, i) => {
    const no = l.kind === '-' ? o : n;
    if (l.kind !== '+') o += 1;
    if (l.kind !== '-') n += 1;
    return lineEl(l, no, marks[i]!);
  });
  const range = `@@ -${hk.oldStart},${hk.oldLines} +${hk.newStart},${hk.newLines} @@`;
  // A hunk that only removes lines starts after line `newStart`, which is 0 at the top of a file.
  const link = view.data?.deleted
    ? null
    : vscodeLink(view.repo, view.path, Math.max(1, hk.newStart), range);
  return h(
    'div',
    { class: 'hunk' },
    h('div', { class: 'hh' }, link ?? range, hk.header ? ` ${hk.header}` : null),
    rows,
  );
}

/** One diff line: its number (HEAD's for a removed line), its sign, then indent and code apart. */
function lineEl(l: DiffLine, no: number, mark: string) {
  const text = String(l.text ?? '');
  const code = text.trimStart();
  return h(
    'div',
    { class: mark ? `dl ${mark}` : 'dl', 'data-k': l.kind },
    h('span', { class: 'no' }, String(no)),
    h('span', { class: 'sg' }, l.kind === '-' ? '−' : l.kind === '+' ? '+' : ' '),
    h(
      'span',
      { class: 'tx' },
      text.slice(0, text.length - code.length),
      code ? h('span', { class: 'code' }, code) : null,
    ),
  );
}

/** The unchanged lines before `hk` (after `prev`): a `⋯ n unchanged lines` button, or them, opened. */
function gapNode(view: DiffView, prev: Hunk | null, hk: Hunk) {
  const [oFrom] = sideSpan(hk.oldStart, hk.oldLines);
  const [nFrom] = sideSpan(hk.newStart, hk.newLines);
  const start = prev ? sideSpan(prev.oldStart, prev.oldLines)[1] + 1 : 1;
  const end = oFrom - 1;
  if (end < start) return null;
  const key = `${start}-${end}`;
  const open = view.expanded.has(key) && !!view.baseLines;
  const shift = nFrom - oFrom; // inside a gap, the line numbers now are HEAD's plus this
  const cacheKey = `${key}:${open ? shift : 'shut'}`;
  let node = view.gaps.get(cacheKey);
  if (!node) {
    if (open) {
      const lines: HTMLElement[] = [];
      for (let no = start; no <= end; no++)
        lines.push(lineEl({ kind: ' ', text: view.baseLines!.get(no) ?? '' }, no + shift, ''));
      node = h('div', { class: 'ctx' }, lines);
    } else {
      node = h(
        'button',
        { type: 'button', class: 'gap', onclick: (e) => expandGap(view, key, e.currentTarget) },
        `⋯ ${plural(end - start + 1, 'unchanged line')}`,
      );
    }
    view.gaps.set(cacheKey, node);
  }
  return node;
}

/** Opens a gap in place (no motion): the whole file once, as context=full, then from memory. */
async function expandGap(view: DiffView, key: string, btn: HTMLButtonElement) {
  if (btn.getAttribute(ARIA.BUSY) === 'true') return;
  if (!view.baseLines) {
    const s = state.s;
    const gen = state.gen;
    btn.setAttribute(ARIA.BUSY, 'true');
    btn.classList.remove('is-error');
    try {
      const full = await api.changes(s!, { ...fileQuery(view), context: 'full' });
      if (state.gen !== gen || state.ch.open !== view) return;
      view.baseLines = new Map();
      for (const hk of full.hunks ?? []) {
        let no = hk.oldStart;
        for (const l of hk.lines) if (l.kind !== '+') view.baseLines.set(no++, l.text);
      }
    } catch (err) {
      btn.removeAttribute(ARIA.BUSY);
      if (isGone(err)) return void loadFile(view, false); // the file's own message says it
      btn.classList.add('is-error');
      btn.textContent = `⋯ ${errorMessage(err)}: try again`;
      noteFetchError(err);
      return;
    }
  }
  const hadFocus = btn === document.activeElement;
  view.expanded.add(key);
  if (view.data?.hunks?.length) renderHunks(view, view.data.hunks, false);
  if (hadFocus) diffBody.focus({ preventScroll: true });
}

/** HEAD's lines, kept from context=full, are dropped when a hunk on screen no longer matches them. */
function checkBase(view: DiffView, hunks: Hunk[]) {
  if (!view.baseLines) return;
  for (const hk of hunks) {
    let no = hk.oldStart;
    for (const l of hk.lines) {
      if (l.kind === '+') continue;
      if (view.baseLines.get(no) !== l.text) {
        view.baseLines = null;
        view.expanded.clear();
        return;
      }
      no += 1;
    }
  }
}

// -- follow mode

/** A slot shorter than this share of the view's height is placed with room above it. */
const SLOT_FITS = 0.7;
/** The free room around a fitting slot splits in three: one part above it. */
const SLOT_ROOM_PARTS = 3;
/** px above a slot too tall to fit. */
const SLOT_TOP_PX = 8;
/** The slot near the top third of the view (or its start, when it is taller than the view). */
function scrollToSlot(view: DiffView, slot: HTMLElement | null | undefined) {
  if (!slot?.isConnected || chBox.hidden) return;
  const room = diffBody.clientHeight;
  const size = slot.offsetHeight;
  diffBody.scrollTop = Math.max(
    0,
    size < room * SLOT_FITS
      ? slot.offsetTop - (room - size) / SLOT_ROOM_PARTS
      : slot.offsetTop - SLOT_TOP_PX,
  );
  view.lastTop = diffBody.scrollTop;
}

function setFollow(view: DiffView, on: boolean, jump = on) {
  view.follow = on;
  const btn = $('#follow')!;
  btn.setAttribute(ARIA.PRESSED, String(on));
  $('.follow-mark', btn)!.textContent = on ? '◉' : '○';
  if (on) view.pending = 0;
  renderPill(view);
  if (on && jump)
    scrollToSlot(view, view.newest?.isConnected ? view.newest : view.slots.at(-1)?.el);
}

function renderPill(view: DiffView | null) {
  const on = !!view && !view.follow && view.pending > 0;
  $('#pill')!.classList.toggle('is-on', on);
  if (on) $('#pill-n')!.textContent = plural(view.pending, 'new change');
}

/** The pill, `^B ]`: the newest change, following again. */
function followNewest() {
  const view = viewOf();
  if (state.w === CHANGES && view) setFollow(view, true);
}

/** Scrolling up, by any means, pauses follow (tmux copy-mode). Scroll anchoring does not count. */
function pauseFollow() {
  const view = viewOf();
  if (view?.follow && diffBody.scrollTop > 0) setFollow(view, false);
}

// ---- live updates -------------------------------------------------------------------------------

let es: EventSource | null = null;
function connect() {
  if (es) es.close();
  es = new EventSource(`/events?key=${enc(pageMeta(PAGE_META.EVENTS))}`); // it sends no header
  es.addEventListener('open', () => {
    heard();
    touchConnTime();
    setConn('live');
    resync();
  });
  es.addEventListener('ping', heard);
  es.addEventListener('fs', (ev: MessageEvent<string>) => {
    heard();
    touchConnTime();
    const data = parse(ev.data);
    if (isFsEvent(data)) onFs(data);
  });
  es.addEventListener('changes', (ev: MessageEvent<string>) => {
    heard();
    const data = parse(ev.data);
    if (isChangesEvent(data)) onChanges(data);
  });
  es.addEventListener('repos', (ev: MessageEvent<string>) => {
    heard();
    const data = parse(ev.data);
    if (isReposEvent(data)) onRepos(data.s);
  });
  es.addEventListener('error', () => {
    if (state.conn === 'live' || state.conn === 'connecting') setConn('reconnecting');
    probe();
  });
}
const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
function heard() {
  state.lastEvent = Date.now();
  if (state.conn !== 'live' && es?.readyState === EventSource.OPEN) setConn('live');
}

/** After a reconnect, fetch what the missed events would have named. */
function resync() {
  scheduleSessions(0);
  if (!current()) return;
  loadChat();
  loadPending();
  loadWindows();
  // A run seen running may have ended (a long chain's end adds no chat line), and one awaiting a
  // summary is fetched again. A summary on any other run comes with its chat line, which loadChat
  // replays, so a run that needs none is not fetched each time.
  for (const [id, run] of state.runs) {
    if (!state.cards.has(id)) continue;
    if (run.state === 'running' || (!run.summary && run.needs_summary !== false)) loadRun(id);
  }
  resyncChanges();
}

/** How long the page waits for /health before it calls the server stopped. */
const PROBE_TIMEOUT_MS = 2500;
/** How often the page checks the stream is still live (or tries to bring it back). */
const CONN_CHECK_MS = 3000;
let probing = false;
async function probe() {
  if (probing) return;
  probing = true;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
    const h = await call('/health', isObject, { signal: ctrl.signal });
    clearTimeout(timer);
    // The server names its root only to a page it lets in. This one no longer is: reloading says
    // what to run.
    if (h.root === undefined) {
      location.reload();
      return;
    }
    if (es?.readyState !== EventSource.OPEN) {
      if (state.conn === 'stopped') connect();
      setConn('reconnecting');
    }
  } catch {
    setConn('stopped');
  } finally {
    probing = false;
  }
}

// About 12 s with no event at all (the server pings every 5 s) is a dropped stream.
setInterval(() => {
  if (state.conn === 'live' && Date.now() - state.lastEvent > SILENCE_MS) {
    setConn('reconnecting');
    connect();
    probe();
  } else if (state.conn === 'reconnecting' || state.conn === 'stopped') {
    if (es?.readyState === EventSource.CLOSED) connect();
    probe();
  }
}, CONN_CHECK_MS);

function noteFetchError(err: unknown) {
  if (err instanceof HttpError) return;
  // A network error: the server may be gone.
  probe();
}

/**
 * `fs` {path, gone?}: refetch only what the path names. What waits on you (the bell) is fetched
 * again when a tree pane, an ask or the chat (answers in words, acks) changes; never for `runs/`,
 * which every guard run writes.
 */
function onFs({ path, gone }: FsEvent) {
  if (typeof path !== 'string') return;
  const parts = path.split('/');
  const s = parts[0];
  if (parts.length === 1 || parts[1] === 'session.json') {
    scheduleSessions();
    return;
  }
  if (parts[1] === CHAT_FILE) {
    if (s === state.s) {
      loadChat();
      schedulePending();
    }
    scheduleSessions();
    return;
  }
  if (s !== state.s) return;
  if (parts[1] === 'progress.json') {
    markActivity(PROGRESS_ID);
    scheduleWindows();
    return;
  }
  if (parts[1] === 'runs') {
    const id = (parts[2] ?? '').replace(/\.json$/, '');
    if (RUN_ID.test(id) && !gone) loadRun(id);
    return;
  }
  if (parts[1] === 'asks') {
    schedulePending();
    const id = (parts[2] ?? '').replace(/\.json$/, '');
    if (RUN_ID.test(id) && !gone && state.asks.has(id)) loadAsk(id);
    return;
  }
  const w = parts[1]!;
  if (!WINDOW_DIR.test(w)) return;
  if (!gone) markActivity(w);
  if (parts.length === 2) {
    scheduleWindows();
    schedulePending();
    return;
  }
  if (String(parts[2]).endsWith('.tree.json')) {
    forgetPreviews(`${w}/${parts[2]}`);
    schedulePending();
  }
  const pane = `${w}/${parts[2]}`;
  const listed = windowInfo(w)?.panes.some((p) => p.path === pane);
  if (gone || !listed) scheduleWindows();
  else if (state.panes.has(pane)) refreshPane(pane);
}

/**
 * `changes` {s, repo, path, state, add, del, hunks, commit?, dropped?}: one file of the session's
 * repos, with its whole hunk list. It updates the live list (and the session bar's summary) on every
 * window; window 9 re-renders its row and, when that file is open against HEAD, its diff in place.
 * Against the merge-base, the list and the open diff are fetched again instead (debounced).
 */
function onChanges(data: ChangesEvent) {
  if (data.s !== state.s || typeof data.repo !== 'string' || typeof data.path !== 'string') return;
  markActivity(CHANGES);
  const ch = state.ch;
  const key = fileKey(data);
  ch.rev += 1;
  if (data.dropped) dropRow(key);
  else {
    const row = { ...rowOf(data, true), rev: ch.rev };
    const prev = ch.live.get(key);
    // A known row keeps its place; a new one, or one back while it was leaving, goes last.
    if (!prev || prev.leaving) ch.live.delete(key);
    ch.live.set(key, row);
  }
  renderChangesSum();
  if (ch.base === 'mr') {
    scheduleMr();
    return;
  }
  const shown = !chBox.hidden;
  if (shown) renderFileList();
  const view = ch.open;
  if (view?.key === key && view.base === 'HEAD') {
    view.rev += 1;
    applyFile(view, { ...data, hunks: Array.isArray(data.hunks) ? data.hunks : [] }, shown);
  }
}

/**
 * `repos` {s}: the folder of one of the session's repos went or came back, or the session points at
 * another checkout now. What was read there is read again: the changes, the previews, the lines a ❓
 * shows, and the trees once the session list says which repos are gone (their VS Code links).
 */
function onRepos(s: string) {
  const fresh = refreshSessions();
  if (s !== state.s) return;
  const gen = state.gen;
  resyncChanges();
  reloadPreviews();
  loadPending();
  void fresh.then(() => {
    if (state.gen !== gen) return;
    for (const p of state.panes.values()) if (p.kind === 'tree') refreshPane(p.path);
  });
}

// ---- keys ---------------------------------------------------------------------------------------

function arm(on: boolean) {
  state.armed = on;
  $('#prefix')!.hidden = !on;
  document.body.toggleAttribute('data-armed', on);
}

function prefixed(key: string) {
  if (/^[0-9]$/.test(key)) {
    const w = state.windows.find((x) => x.n === Number(key));
    if (w) showWindow(w.id);
  } else if (key === 'n') stepWindow(1);
  else if (key === 'p') stepWindow(-1);
  else if (key === '(') stepSession(-1);
  else if (key === ')') stepSession(1);
  else if (key === 's' || key === 'w') chooseTree(key === 'w');
  else if (key === 't') showWindow(PROGRESS_ID);
  else if (key === 'o') nextPane();
  else if (PANE_KEYS.has(key)) selectPane(PANE_KEYS.get(key)!);
  else if (key === ';') lastPane();
  else if (key === 'q') paneNumbers(true);
  else if (key === 'z') toggleZoom(state.active ?? 'window');
  else if (key === 'x') askKill('pane');
  else if (key === '&') askKill('window');
  else if (key === ':') toChat(msg);
  else if (key === '[') toChat(timelineWrap);
  else if (key === ']') followNewest();
  else if (key === 'b') openWaiting({ byKey: true });
  else if (key === '?') {
    if (!keysPop.matches(POPOVER_OPEN)) keysPop.showPopover();
  }
}

// ^B : and ^B [ take the focus to the chat box or the conversation; a zoom hides the chat, so it
// goes, and a narrow chat opens for the conversation. Esc there, or q in the conversation, puts the
// focus, the zoom and the narrow chat back as they were, as Esc leaves tmux's prompt and q its copy
// mode. `back` {at, from, zoom, close} is the way back while the focus stays on `at`.
const timelineWrap = $(TIMELINE_WRAP)!;
let back: ChatBack | null = null;

function toChat(at: ChatBack['at']) {
  if (at.disabled || document.activeElement === at) return; // offline or no session; already there
  const close = at === timelineWrap && narrowMq.matches && !state.chatOpen;
  back = {
    at,
    from: document.activeElement instanceof HTMLElement ? document.activeElement : null,
    zoom: state.zoom,
    close,
  };
  if (state.zoom) toggleZoom(state.zoom);
  if (close) setChatOpen(true);
  at.focus();
}

/**
 * Back to where ^B : or ^B [ came from; if that is gone or hidden, the active pane. The zoom comes
 * back unless one is on again, and a pane's only while its window shows (showWindow drops it too).
 */
function goBack() {
  const { from, zoom, close } = back!;
  back = null;
  if (close) setChatOpen(false);
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  const shown = zoom === 'window' || windowPanes(state.w).some((p) => p.path === zoom);
  if (shown && !state.zoom) toggleZoom(zoom!);
  from?.focus();
  if (document.activeElement === document.body) setActive(state.active!, { focus: true });
}
document.addEventListener('focusin', (e) => {
  if (e.target !== back?.at) back = null;
});

/** Esc, or q in the conversation; an open popover and an IME composition keep their Esc. */
const backKey = (e: KeyboardEvent) =>
  !e.ctrlKey &&
  !e.altKey &&
  !e.metaKey &&
  (e.key === 'q'
    ? e.target === timelineWrap
    : e.key === 'Escape' &&
      !e.isComposing &&
      !document.querySelector(':popover-open:not([popover=manual])'));

// The one keydown handler: Ctrl+B arms the prefix (not while typing: Esc leaves the chat box), the
// next key acts; after ^B : or ^B [, Esc (or q) goes back before the narrow chat's Esc closes it.
// Neither the prefix nor Esc acts while a modal dialog is open: Esc is the dialog's own.
document.addEventListener(
  'keydown',
  (e) => {
    if (state.numbers && !['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key)) {
      if (numberKey(e)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
    }
    if (state.armed) {
      if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      arm(false);
      if (e.key !== 'Escape') prefixed(e.key);
      return;
    }
    if (document.querySelector('dialog[open]')) return;
    if (
      e.ctrlKey &&
      !e.altKey &&
      !e.metaKey &&
      e.key.toLowerCase() === 'b' &&
      !inTextField(e.target)
    ) {
      e.preventDefault();
      arm(true);
      return;
    }
    if (back?.at === e.target && backKey(e)) {
      e.preventDefault();
      goBack();
      return;
    }
    if (
      e.key === 'Escape' &&
      narrowMq.matches &&
      state.chatOpen &&
      !document.querySelector(POPOVER_OPEN)
    ) {
      setChatOpen(false);
      $(CHAT_TOGGLE)!.focus();
    }
  },
  true,
);
const disarm = () => {
  if (state.armed) arm(false);
  if (state.numbers) paneNumbers(false);
};
document.addEventListener('pointerdown', disarm, true);
addEventListener('blur', disarm);

/** Arrow keys move along a tablist (tabs, narrow pane picker) and choose as they go, as tmux does. */
function wireTablist(box: HTMLElement) {
  box.addEventListener('keydown', (e) => {
    const tabs = $$('[role="tab"]', box);
    const i =
      document.activeElement instanceof HTMLElement ? tabs.indexOf(document.activeElement) : -1;
    if (i < 0) return;
    let j: number | null = null;
    if (e.key === 'ArrowRight') j = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') j = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = tabs.length - 1;
    if (j === null) return;
    e.preventDefault();
    tabs[j]!.click();
    // The click scrolled its strip to it (selectedInView); focus moves nothing else, the page least.
    tabs[j]!.focus({ preventScroll: true });
  });
}

// ---- wiring -------------------------------------------------------------------------------------

wireTablist($('#tabs')!);
wireTablist($('#picker')!);
$('#zoom')!.addEventListener('click', () => {
  state.zoom = state.zoom ? null : 'window';
  applyZoom();
});
$(CHAT_TOGGLE)!.addEventListener('click', () => setChatOpen(!state.chatOpen));

// Waiting on you.
bell.addEventListener('click', () => openWaiting({ opener: bell }));
waitForm.addEventListener('submit', (e) => {
  e.preventDefault(); // Decide: never a navigation, never a close
  const x = wait.list[wait.at];
  if (x) answerWaiting(x);
});
waitForm.addEventListener('click', (e) => {
  const target = e.target instanceof Element ? e.target : null;
  const peek = target?.closest<HTMLElement>('.peek-btn');
  const chip = target?.closest<HTMLElement>('.wchip');
  if (peek) togglePeek(peek);
  else if (chip) goWaiting(Number(chip.dataset.i), 'swap');
  else if (target?.closest(OTHER_TEXT)) chooseOther(false);
});
waitForm.addEventListener('change', (e) => {
  const t = e.target;
  const x = wait.list[wait.at];
  if (!(t instanceof HTMLInputElement) || !t.matches('.opts input[type=radio]') || !liveItem(x))
    return;
  const d = draftOf(x.key);
  d.other = t.hasAttribute('data-other');
  if (!d.other) d.option = t.value;
  renderWaitFoot();
  if (d.other) $(OTHER_TEXT, t.closest('.opts')!)?.focus();
});
waitForm.addEventListener('input', (e) => {
  const t = e.target;
  const x = wait.list[wait.at];
  if (!(t instanceof HTMLTextAreaElement) || !t.matches(OTHER_TEXT) || !liveItem(x)) return;
  draftOf(x.key).text = t.value;
  if (t.value.trim()) chooseOther(false);
  else renderWaitFoot();
});
waitDlg.addEventListener('keydown', (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
  const t = e.target;
  // n p and 1–9 page from anywhere but a text box, an option too: a decision opens with the focus
  // on its first option, where the arrows only move between the options.
  if (!inTextField(t) && (e.key === 'n' || e.key === 'p' || /^[1-9]$/.test(e.key))) {
    e.preventDefault();
    const i = Number(e.key) - 1;
    if (e.key === 'n' || e.key === 'p') stepWaiting(e.key === 'n' ? 1 : -1);
    else if (i !== wait.at) goWaiting(i);
    return;
  }
  if (t instanceof HTMLInputElement && t.matches('.opts input[type=radio]')) {
    // An answer can't be taken back: the arrows only move between the options, Enter or Space
    // chooses one, and only Decide sends it (Enter never submits from here).
    if (/^Arrow/.test(e.key)) {
      e.preventDefault();
      const radios = $$('input[type=radio]:not(:disabled)', t.closest('.opts')!);
      const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
      radios[(radios.indexOf(t) + step + radios.length) % radios.length]?.focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!t.checked) t.click();
    }
    return;
  }
  if ((t instanceof Element && t.closest('.opts')) || inTextField(t)) return;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    stepWaiting(e.key === 'ArrowRight' ? 1 : -1);
  }
});
$('#wait-prev')!.addEventListener('click', () => stepWaiting(-1));
$('#wait-next')!.addEventListener('click', () => stepWaiting(1));
$(WAIT_LATER)!.addEventListener('click', laterWaiting);
$('#wait-close')!.addEventListener('click', () => waitDlg.close());
$('#wait-show')!.addEventListener('click', () => {
  const x = wait.list[wait.at];
  if (x?.it.kind !== 'decision') return;
  wait.restore = false;
  waitDlg.close();
  revealQuestion(x.it.pane, x.it.q).then((ok) => ok || returnFocus());
});
$(WAIT_REVIEW)!.addEventListener('click', () => {
  const x = wait.list[wait.at];
  if (x?.it.kind !== 'approval') return;
  wait.restore = false;
  waitDlg.close();
  if (!reviewAsk(x.it.ask)) returnFocus();
});
waitDlg.addEventListener('close', () => {
  const restore = wait.restore;
  wait.restore = true;
  wait.list = [];
  wait.at = -1;
  if (restore) returnFocus();
});

// Window 9. A row's button opens its diff; its </> link is VS Code's.
$('#ch-files')!.addEventListener('click', (e) => {
  const li =
    e.target instanceof Element
      ? e.target.closest('.ch-row')?.closest<HTMLElement>('.ch-item')
      : null;
  const row = li ? rowsNow().get(li.dataset.key!) : null;
  if (row) openFile(row.repo, row.path);
});
// ↑ and ↓ move along the file list and open as they go, as the tabs do.
$('#ch-files')!.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const rows = $$('.ch-row', $('#ch-files')!);
  const active = document.activeElement;
  const i = active instanceof HTMLElement ? rows.indexOf(active) : -1;
  if (i < 0) return;
  e.preventDefault();
  const next = rows[Math.min(rows.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))]!;
  next.focus();
  next.click();
});
$('#ch-base')!.addEventListener('click', (e) => {
  const btn = e.target instanceof Element ? e.target.closest<HTMLElement>('.seg-btn') : null;
  if (btn) setBase(btn.dataset.base);
});
$('#follow')!.addEventListener('click', () => {
  const view = viewOf();
  if (view) setFollow(view, !view.follow);
});
$('#pill')!.addEventListener('click', followNewest);
$('#ch-sum')!.addEventListener('click', () => showWindow(CHANGES));
// Scrolling up pauses follow: the wheel, keys, a finger, or the scrollbar dragged up. A scroll the
// page makes itself (follow, scroll anchoring) has none of these, so it never pauses.
diffBody.addEventListener('wheel', (e) => e.deltaY < 0 && pauseFollow(), { passive: true });
diffBody.addEventListener('keydown', (e) => {
  if (['ArrowUp', 'PageUp', 'Home'].includes(e.key) || (e.key === ' ' && e.shiftKey)) pauseFollow();
});
let touchY: number | null = null;
const TOUCH_SLOP_PX = 4; // a finger moving down further than this scrolls up: it pauses follow
diffBody.addEventListener('touchstart', (e) => (touchY = e.touches[0]?.clientY ?? null), {
  passive: true,
});
diffBody.addEventListener(
  'touchmove',
  (e) => {
    const y = e.touches[0]?.clientY;
    if (touchY !== null && y !== undefined && y > touchY + TOUCH_SLOP_PX) pauseFollow();
  },
  { passive: true },
);
let barDrag = false; // a press on the scroll container itself is on its scrollbar
diffBody.addEventListener('pointerdown', (e) => (barDrag = e.target === diffBody));
addEventListener('pointerup', () => (barDrag = false));
diffBody.addEventListener(
  'scroll',
  () => {
    const view = viewOf();
    if (!view) return;
    if (barDrag && diffBody.scrollTop < view.lastTop - 2) pauseFollow();
    view.lastTop = diffBody.scrollTop;
  },
  { passive: true },
);
$('#composer')!.addEventListener('submit', (e) => {
  e.preventDefault();
  sendText();
});
msg.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && !e.isComposing) {
    e.preventDefault();
    sendText();
  } else if (
    e.key === 'Escape' &&
    !e.defaultPrevented &&
    !e.isComposing &&
    !document.querySelector(':popover-open:not([popover=manual])')
  ) {
    // Esc leaves the box and keeps the draft, so that ^B, which waits while you type, works next.
    // An open popover takes Esc first; on a narrow screen the keydown handler closes the chat, and
    // after ^B : it has already gone back (goBack).
    msg.blur();
  }
});
msg.addEventListener('input', () => {
  autosize();
  if (state.composer === 'failed' && msg.getAttribute(ARIA.INVALID) === 'true') setStatus('idle');
});
narrowMq.addEventListener('change', () => {
  ensureActive();
  renderPicker();
  applyZoom();
  if (state.w && !isDrawn(state.w)) layoutPanes(state.w);
});
// The chat's handle and its kept width; and the windows' width, which the browser, that handle and
// zoom change: the panes are laid out again (their rows change only when a threshold is crossed),
// and the handles' values follow.
wireHandle(chatRsz, 'x', chatSize, -1);
{
  const kept = store.get('chat-w', isNumber);
  if (kept !== undefined && Number.isFinite(kept) && kept > 0)
    $('.work')!.style.setProperty('--chat-w', `${Math.round(kept)}px`);
}
const relayout = new ResizeObserver(() => {
  if (state.w && !isDrawn(state.w) && !narrowMq.matches) layoutPanes(state.w);
  syncHandle(chatRsz);
});
relayout.observe($('#windows')!);
relayout.observe($('.work')!);
// The tab strip and the picker keep their selected item in view when they change size (the browser,
// the base toggle beside the tabs) or show (the picker, narrow).
const strips = new ResizeObserver((entries) => {
  for (const e of entries) if (e.target instanceof HTMLElement) selectedInView(e.target);
});
strips.observe($('#tabs')!);
strips.observe($('#picker')!);
document.addEventListener('visibilitychange', () => {
  if (chatVisible()) markSeen();
});
addEventListener('popstate', () => {
  const params = new URLSearchParams(location.search);
  const s = params.get('s');
  if (s && s !== state.s) openSession(s, { w: params.get('w'), history: 'replace' });
  else if (params.get('w')) showWindow(pickWindow(params.get('w')), { history: 'replace' });
});

async function boot() {
  followChatEnd();
  setStatus('idle');
  try {
    state.sessions = await api.sessions();
  } catch (err) {
    setConn('stopped');
    showStageMessage(
      quietBox('The server is not answering', [
        h(
          'p',
          {},
          `${errorMessage(err)}. Start it with `,
          h('code', {}, twCommand('up')),
          ', then reload.',
        ),
      ]),
    );
    connect();
    return;
  }
  const params = new URLSearchParams(location.search);
  const wanted = params.get('s');
  await openSession(wanted ?? latestSession()?.id ?? null, {
    w: params.get('w'),
    history: 'replace',
  });
  connect();
}

boot();
