/**
 * What tw.ts (server and CLI), store.ts and page.ts (the page) must spell the same way, in one
 * place (the page kept its own copies). Constants, the image URL's shape and a
 * message's command line only: page.ts is bundled for the browser, so nothing here may import Bun
 * or node.
 */

export const RUN_ID = /^\d{8}-\d{6}-[0-9a-f]{4}$/;
/** A page message's id (`m-` and a run id), which `tw ack` and `--re` name. */
export const MSG_ID = /^m-\d{8}-\d{6}-[0-9a-f]{4}$/;
export const WINDOW_DIR = /^(\d+)-([\w-]+)$/;
export const PANE_FILE = /^(\d+)-([\w-]+)\.(tree\.json|md|log)$/;
/** The pane `tw question` asks in: its ❓ are plain questions, and an answer changes no tree. */
const QUESTIONS_PATH = /^\d+-questions\/\d+-questions\.tree\.json$/;
export const isQuestionsPane = (path: string) => QUESTIONS_PATH.test(path);
/** A session's chat, one JSON line per entry: tw.ts appends it, the page reloads on its fs event. */
export const CHAT_FILE = 'chat.jsonl';

/**
 * How far Claude is with a page message, as the page shows it under the message. `delivered` is
 * `tw watch`'s (it handed the message to the agent's Monitor), not one of ACK_STATES: `tw ack`
 * never writes it.
 */
export const ACK = {
  DELIVERED: 'delivered',
  RECEIVED: 'received',
  WORKING: 'working',
  DONE: 'done',
} as const;

/** Where a page message is, as its status row says: sent, then an ack's state, then answered once a reply names it. */
export const MSG_STATE = { SENT: 'sent', ...ACK, ANSWERED: 'answered' } as const;
export type MsgState = (typeof MSG_STATE)[keyof typeof MSG_STATE];

/** How far an item of a session's progress is (`tw progress`). */
export const PROGRESS = { TODO: 'todo', DOING: 'doing', DONE: 'done' } as const;
/** One item of `<s>/progress.json`, in the list's order. */
export interface ProgressItem {
  item: string;
  status: (typeof PROGRESS)[keyof typeof PROGRESS];
  note?: string;
  /** ISO: when it was last set to `doing`, and to `done`. */
  started?: string;
  ended?: string;
}

/** The HTTP statuses the server answers with, by name (the page checks some of them). */
export const HTTP = {
  OK: 200,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  CONFLICT: 409,
  /** The session repo's folder is gone (checkout.ts): asking again changes nothing. */
  GONE: 410,
  PAYLOAD_TOO_LARGE: 413,
  INTERNAL_SERVER_ERROR: 500,
  BAD_GATEWAY: 502,
  SERVICE_UNAVAILABLE: 503,
} as const;

/**
 * The guard's LLM judge in a session (session.json `guard.mode`): on unless the page turned it
 * off with the user's passkey. Off skips the judge only; redaction and code's holds still run.
 */
export const GUARD_MODE = { ON: 'on', OFF: 'off' } as const;
export type GuardMode = (typeof GUARD_MODE)[keyof typeof GUARD_MODE];

/** A session's id, its folder under the root: what every id from the page or the CLI must match. */
export const SESSION_ID = /^[a-z0-9-]+$/;

/**
 * A session image under `<s>/assets/`: the base32 of its content's sha256, and its type. Base32
 * (a–z, 2–7) because a hex name can hold a digit run the guard's NIK or phone rule would redact
 * in a guarded pane, which would break the image.
 */
export const ASSET_NAME = /^[a-z2-7]{52}\.(png|jpg|gif|webp)$/;

/** Where the page loads a session image: same origin, the only images it shows. */
export const assetUrl = (s: string, name: string) => `/api/s/${s}/asset/${name}`;

/**
 * A message that ends with a command to paste, on a line of its own (checkout.ts `goneText`): one
 * text in a run's note, an error and the terminal, which the page draws as text, then as code.
 */
export const withCommand = (said: string, command: string) => `${said}\n${command}`;
/** The launcher's path, or as an older version wrote it (kept in a record). */
const COMMAND = /^TREE_WEB_(?:PROFILE|ROOT)=\S.*(?:\/tw'?| bun --no-env-file) \S/;

/** `withCommand`'s two parts again; `command` is null when the last line of `text` is none. */
export function splitCommand(text: string): { said: string; command: string | null } {
  const at = text.lastIndexOf('\n');
  const last = text.slice(at + 1);
  return at >= 0 && COMMAND.test(last)
    ? { said: text.slice(0, at), command: last }
    : { said: text, command: null };
}

/** An approval's state: pending until the page answers it, `tw ask --cancel`, or it expires. */
export const ASK_STATE = {
  PENDING: 'pending',
  APPROVED: 'approved',
  DECLINED: 'declined',
  EXPIRED: 'expired',
  CANCELLED: 'cancelled',
} as const;

/**
 * Who wrote a chat line (its `from`): the page (or a script posting as it), a chain, Claude, or the
 * guard, whose lines are the markers a resume leaves for what it held (chatline.ts `heldLine`,
 * `heldNameLine`).
 */
export const FROM = { USER: 'user', CHAIN: 'chain', CLAUDE: 'claude', GUARD: 'guard' } as const;

/** Who posted a page line (its `source`): the page, or a script on this machine (an older version's: a script has no access now). */
export const SOURCE = { PAGE: 'page', SCRIPT: 'script' } as const;

/** What the page answers an approval with (`user:answer`, and POST asks/:id/answer). */
export const ANSWER = { APPROVE: 'approve', DECLINE: 'decline' } as const;

/**
 * A chat line's `kind`. The page writes text, run (a step to run), decision (an option, or an
 * answer in words), held (a message the guard held), waiting and dropped (waiting.ts), answer (an approval's), again, close, save (its Save
 * and close that failed) and guard; Claude writes text, summary, ack, window, ask and guard (`tw
 * guard --on`); the chains write run (a run's card), the server passkey and paired; a resume writes held (`from`
 * guard), where the guard held a line of the save, and for each name of a file it held.
 */
export const CHAT_KIND = {
  TEXT: 'text',
  RUN: 'run',
  DECISION: 'decision',
  HELD: 'held',
  /** A page message, or an answer in words, whose check has to wait for the guard (waiting.ts). */
  WAITING: 'waiting',
  /** An answer in words that still waited when its question was decided or taken away: nobody gets it. */
  DROPPED: 'dropped',
  ANSWER: 'answer',
  /** The page asks for an expired approval once more (`ask`); its watch hands on the command. */
  AGAIN: 'again',
  SUMMARY: 'summary',
  ACK: 'ack',
  WINDOW: 'window',
  ASK: 'ask',
  PASSKEY: 'passkey',
  /** A phone was paired (`device`); as a new passkey, its watch hands it on. */
  PAIRED: 'paired',
  /**
   * The page closed the session (`closed` in session.json): its watch hands this on and ends. After
   * Save and close it carries the save, `save: {run, level}`.
   */
  CLOSE: 'close',
  /**
   * The page's Save and close whose save was ✗: `run` (the save's), `closed: false`. The
   * session stays open and its watch hands this on, so the agent summarizes that run.
   */
  SAVE: 'save',
  /** The host says a request the session opened was merged (`repo`, `n`): its watch hands it on. */
  MERGED: 'merged',
  /** The guard's judge turned off or on (`mode`, session.json `guard`): its watch hands it on. */
  GUARD: 'guard',
} as const;

/**
 * The tags of page.html the server fills in, by name: the page's token (every request
 * carries it, access.ts), the profile the server runs in, which the page
 * names in its bar and its tab's title, the profile's Jira links (`Jira` as JSON; '' for none), and
 * the command that runs this tw.ts on the server's root.
 */
export const PAGE_META = {
  TOKEN: 'tw-token',
  /** What the event stream's URL carries. */
  EVENTS: 'tw-events',
  PROFILE: 'tw-profile',
  JIRA: 'tw-jira',
  CLI: 'tw-cli',
} as const;

/**
 * Where Jira keys link to, and the projects whose keys are links (config.ts): a general
 * `[A-Z]+-\d+` would also take ISO-UTF-13.
 */
export interface Jira {
  base: string;
  keys: readonly string[];
}
/** The pattern of a Jira key of `jira`'s projects, as a regular expression's source. */
export const jiraPattern = (jira: Jira) => String.raw`\b(?:${jira.keys.join('|')})-\d+\b`;
/** The link of Jira key `key`; the base may lack its last slash. */
export const jiraUrl = (jira: Jira, key: string) => `${jira.base.replace(/\/*$/, '/')}${key}`;

/**
 * The profiles: every command runs in one (tw.ts `profileOf`), and each has its own root
 * (`<base>/<profile>`), ports, passkey, paired phones and page, so work and personal sessions never
 * meet. A save records its profile (store.ts), and `tw resume` refuses the other one's.
 */
export const PROFILE = { WORK: 'work', PERSONAL: 'personal' } as const;
export type Profile = (typeof PROFILE)[keyof typeof PROFILE];
export const PROFILES: readonly Profile[] = Object.values(PROFILE);

/** How many hex digits of a commit sha a line shows. */
export const SHORT_SHA = 7;

// ---- units and limits -----------------------------------------------------------------------

export const KIB = 1024;
export const MS_PER_SECOND = 1000;
export const SECONDS_PER_MINUTE = 60;
export const MS_PER_MINUTE = SECONDS_PER_MINUTE * MS_PER_SECOND;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;
export const SECONDS_PER_HOUR = MINUTES_PER_HOUR * SECONDS_PER_MINUTE;
export const SECONDS_PER_DAY = HOURS_PER_DAY * SECONDS_PER_HOUR;

const MAX_BODY_KIB = 8;
/** The largest POST body the server takes; the page checks a message against it before it sends. */
export const MAX_BODY = MAX_BODY_KIB * KIB;
/** The most shas one `commits` request may ask about (its `q`); the page asks about no more. */
export const MAX_SHAS = 50;

/** What the page's banner says, and `tw brief`: what is blocked, until when, what the user can do. */
export interface Blocked {
  title: string;
  text: string;
  /** Why, without what to do: the first sentence of `text` (a phone's banner). */
  why: string;
  /** The time it is over, as it reads on a clock, when that is known. */
  until?: string;
  /** What to paste into a terminal. */
  paste?: string;
  /** The judge's switch on the page helps: only the judge is down. */
  judge?: true;
}
