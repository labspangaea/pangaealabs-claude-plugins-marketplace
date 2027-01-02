/**
 * What the app (the server with the page) and the agent part (the command `tw`) must do the same way
 * when one asks the other over HTTP on 127.0.0.1: the agent's key and what it signs, the contract's
 * versions, and the errors. Both read it from here, and neither imports more of the other than this,
 * so nothing here may import a module of either: only node and the constants and checks they share.
 *
 *   - The key, `<root>/.agent-key`, is never sent. Both sides sign with it, each kind of message
 *     under its own name, so a signature of one kind is never good as another: the app answers
 *     /health?n= to anyone, and would else sign whatever it is given.
 *   - A request's signature covers all that says what it does (`SignedRequest`), its port too: a
 *     stranger on one port can't pass it on to the app on another.
 *   - An answer's covers the request's random number, so it is good for that request alone.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Comment, Issue } from './host';
import type { OnHost } from './links';
import {
  arrayOf,
  isLiteral,
  isNumber,
  isPartial,
  isShape,
  isString,
  opt,
  orNull,
  recordOf,
} from './narrow';
import { HTTP, KIB } from './wire';

// ---- secrets ------------------------------------------------------------------------------------

/** A random secret: SECRET_BYTES bytes as base64url. */
export const SECRET = /^[\w-]{43}$/;
const SECRET_BYTES = 32;

export const newSecret = (): string => randomBytes(SECRET_BYTES).toString('base64url');
const sha256 = (data: string | ArrayBuffer | Uint8Array) =>
  createHash('sha256').update(typeof data === 'string' ? data : new Uint8Array(data));

/** Two secrets compared in constant time, whatever their lengths. */
export const sameSecret = (a: string, b: string): boolean =>
  timingSafeEqual(sha256(a).digest(), sha256(b).digest());

export const agentKeyFile = (root: string) => join(root, '.agent-key');

/** The agent's key, or null when there is none that is whole: the app makes it at its start. */
export function readAgentKey(root: string): string | null {
  try {
    const key = readFileSync(agentKeyFile(root), 'utf8').trim();
    return SECRET.test(key) ? key : null;
  } catch {
    return null;
  }
}

// ---- what is signed -----------------------------------------------------------------------------

export const AGENT_HEADER = {
  /** `<time>.<random>.<body hash>.<signature>`: a request of the agent part. */
  REQUEST: 'x-tree-web-agent',
  /** The contract version the agent part picked. */
  CONTRACT: 'x-tree-web-contract',
  /** The app's signature of its answer. */
  ANSWER: 'x-tree-web-answer',
} as const;
const REQUEST_HEADER = /^(\d{1,15})\.([\w-]{43})\.([\w-]{43})\.([\w-]{43})$/;

/** A body as the signatures name it. */
export const bodyHash = (body: string | ArrayBuffer | Uint8Array): string =>
  sha256(body).digest('base64url');

/** The signature of `parts` as a message of `kind`; JSON, so no two lists of parts read the same. */
const sign = (
  key: string,
  kind: 'health' | 'request' | 'answer',
  parts: readonly (string | number)[],
) =>
  createHmac('sha256', key)
    .update(JSON.stringify([kind, ...parts]))
    .digest('base64url');

/** What the app on `port`, which serves the versions `serves`, answers to the random number `n`. */
export const agentProof = (
  key: string,
  n: string,
  port: number,
  serves: readonly string[],
): string => sign(key, 'health', [n, port, ...serves]);

/** What a request does, all of it signed. */
interface AgentRequest {
  method: string;
  /** With its query. */
  path: string;
  port: number;
  /** The version the agent part picked. */
  contract: string;
}
interface SignedRequest extends AgentRequest {
  /** When it was signed (ms). */
  time: number;
  n: string;
  /** `bodyHash` of its body. */
  body: string;
}
const requestSignature = (key: string, r: SignedRequest) =>
  sign(key, 'request', [r.method, r.path, r.port, r.contract, r.time, r.n, r.body]);

/** The AGENT_HEADER.REQUEST of `req` with `body`, and its random number; `now` for tests. */
export function signRequest(
  key: string,
  req: AgentRequest,
  body: string | Uint8Array = '',
  now = Date.now(),
): { n: string; header: string } {
  const r = { ...req, time: now, n: newSecret(), body: bodyHash(body) };
  return { n: r.n, header: [r.time, r.n, r.body, requestSignature(key, r)].join('.') };
}

/** What `header` says of `req` when it was signed with `key`, else null. Its age is not checked. */
export function signedRequest(
  key: string,
  req: AgentRequest,
  header: string,
): SignedRequest | null {
  const [, time = '', n = '', body = '', signature = ''] = REQUEST_HEADER.exec(header) ?? [];
  const r = { ...req, time: Number(time), n, body };
  return sameSecret(signature, requestSignature(key, r)) ? r : null;
}

/** The app's signature of its answer, a status and a body, to the request with the number `n`. */
export const answerSignature = (
  key: string,
  n: string,
  status: number,
  body: string | ArrayBuffer,
): string => sign(key, 'answer', [n, status, bodyHash(body)]);

// ---- the versions -------------------------------------------------------------------------------

/**
 * The contract's version in this copy, `major.minor`. The minor grows with what an older `tw` may
 * miss (a route, an optional field), the major with what it would get wrong (a field taken away, a
 * new check).
 */
export const CONTRACT = '1.2';

/** `/health?n=` as the agent part reads it; an app from before the contract has no `contract`. */
export interface AppHealth {
  ok: true;
  pid: number;
  /** The versions it serves, one per major. */
  contract?: string[];
  agent_proof?: string;
}
export const isAppHealth = isShape<AppHealth>({
  ok: isLiteral(true),
  pid: isNumber,
  contract: opt(arrayOf(isString)),
  agent_proof: opt(isString),
});

const VERSION = /^(\d+)\.(\d+)$/;
/** `major.minor` of each of `versions` that is one, the highest major first. */
const parsed = (versions: readonly string[]) =>
  versions
    .flatMap((version) => {
      const [, major, minor] = VERSION.exec(version) ?? [];
      return major === undefined ? [] : [{ version, major: Number(major), minor: Number(minor) }];
    })
    .sort((a, b) => b.major - a.major);

/**
 * The version of `needs` the two speak: the highest major both have, where the app's minor is at
 * least the one needed. Null when there is none.
 */
export function pickContract(serves: readonly string[], needs: readonly string[]): string | null {
  const app = parsed(serves);
  const fits = parsed(needs).find((need) =>
    app.some((v) => v.major === need.major && v.minor >= need.minor),
  );
  return fits?.version ?? null;
}

/** Why the two have no version in common, and which one to update. */
export function contractMisfit(serves: readonly string[], needs: readonly string[]): string {
  const app = parsed(serves);
  const plugin = parsed(needs);
  const speaks = `tree-web's app speaks ${serves.join(' and ')}, this plugin`;
  const pluginOld =
    (app[0]?.major ?? 0) > (plugin[0]?.major ?? 0) &&
    !app.some((v) => plugin.some((need) => need.major === v.major));
  return pluginOld
    ? `${speaks} speaks ${needs.join(' and ')}: update the plugin: /plugin update tree-web`
    : `${speaks} needs ${needs.join(' or ')}: run tw down, then tw up, which starts the right one`;
}

// ---- a report ----------------------------------------------------------------------------------

/** The most a request's JSON may have. An image comes as bytes, up to host.ts `MAX_IMAGE`. */
export const MAX_JSON_MIB = 8;
export const MAX_JSON = MAX_JSON_MIB * KIB * KIB;
/** The longest reason a report may give for what failed. */
export const MAX_FAILED_CHARS = 2000;

/** What a collect read, in the order of its issues; `ms`: how long that took. */
export type CollectEnd =
  { ms: number; issues: { issue: Issue; notes: Comment[] }[] } | { ms: number; failed: string };
/** What became of each image the app wanted: the name the app gave it, or why there is none. */
export type ImageEnd = { asset: string } | { failed: string };

// ---- a deploy ------------------------------------------------------------------------------------

/** A commit id, whole or its start. */
export const SHA = /^[0-9a-f]{7,40}$/;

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
  /** Its part of the result, in words. */
  text: string;
}

/** How a deploy ended, and how long each part took (ms); without `wait` it failed in the fetch. */
export type DeployEnd =
  | { fetch: number; wait: number; apps: DeployApp[] }
  | {
      fetch: number;
      wait?: number;
      failed: string;
      /** A repo's folder went: what to do then is the app's to say, in the log too. */
      gone?: true;
    };

// ---- a request's text (`tw mr`) -------------------------------------------------------------------

/** A part of the draft the agent still has to write; the final has none. */
export const TO_WRITE = '<!-- write:';
/**
 * The parts only the agent can write: each one's heading, the flag that gives it, and the start of
 * the line that stands there without it. The agent part writes them, the app looks for them.
 */
export const MR_PARTS = {
  what: {
    heading: '## What',
    flag: '--what',
    todo: `${TO_WRITE} what was wrong for the user (expected vs actual)`,
  },
  captures: {
    heading: '## Endpoint changes: request and response, before vs after',
    flag: '--captures (or a file saying no endpoint changed)',
    todo: `${TO_WRITE} each changed endpoint's request and response before and after`,
  },
  words: {
    heading: '## Words around the code',
    flag: '--words',
    todo: `${TO_WRITE} the comments, API contract text, tests and docs changed`,
  },
} as const;

// ---- the page's messages (`tw watch`) --------------------------------------------------------------

/** The longest the agent part lets a request wait, in seconds. */
export const WAIT_S = 25;

/** Where the next read of a chat starts, and which file it was (tw.ts `readLog`). */
export interface Place {
  at: number;
  gen: string | null;
}
/** `POST /api/follow`. */
export interface Follow {
  /** Each session's place, as the last answer gave it; null: from the start, only what is still open. */
  follow: Record<string, Place | null>;
  /** The ids of the messages printed since the last request, by session. */
  delivered: Record<string, string[]>;
  /** How long to wait for something to say, in seconds. */
  wait: number;
}
/** A page line, whole, and what the agent needs beside it: `tw …` in it is the app's word for tw. */
export interface PageEvent {
  s: string;
  line: Record<string, unknown>;
  hint: { question?: string; label?: string; next?: string; progress?: string };
}
export interface Followed {
  events: PageEvent[];
  follow: Record<string, Place>;
  /** Closed on the page: its last line is among `events`. */
  ended: string[];
  /** Its folder went. */
  gone: { s: string; dir: string }[];
}
const isPlace = isShape<Place>({ at: isNumber, gen: orNull(isString) });
export const isFollowed = isShape<Followed>({
  events: arrayOf(
    isShape<PageEvent>({
      s: isString,
      line: recordOf((value): value is unknown => true),
      hint: isPartial({ question: isString, label: isString, next: isString, progress: isString }),
    }),
  ),
  follow: recordOf(isPlace),
  ended: arrayOf(isString),
  gone: arrayOf(isShape({ s: isString, dir: isString })),
});

// ---- the errors ---------------------------------------------------------------------------------

/** Why a request of the agent part failed: `tw` picks its exit code from this, never from the text. */
export const CODE = {
  /** A bad argument, an unknown step, window or message, or too large. */
  USAGE: 'usage',
  /** No such session, run or ask. */
  NONE: 'none',
  /** Something else is at work there: later it may go. */
  BUSY: 'busy',
  /** Not possible now, for any other reason. */
  FAILED: 'failed',
  /** A repo's folder is gone. */
  FOLDER: 'folder',
  /** The guard held it, or can't run. */
  HELD: 'held',
  /** The agent part may not do this. */
  MAY_NOT: 'may-not',
  /** The request is not signed with the agent's key. */
  KEY: 'key',
  /** The versions don't fit. */
  CONTRACT: 'contract',
  /** An error in the app. */
  BROKEN: 'broken',
} as const;
type Code = (typeof CODE)[keyof typeof CODE];

const EXIT_OF: Readonly<Record<Code, number>> = {
  [CODE.USAGE]: 2,
  [CODE.NONE]: 1,
  [CODE.BUSY]: 3,
  [CODE.FAILED]: 1,
  [CODE.FOLDER]: 1,
  [CODE.HELD]: 1,
  [CODE.MAY_NOT]: 1,
  [CODE.KEY]: 1,
  [CODE.CONTRACT]: 1,
  [CODE.BROKEN]: 1,
};
const isCode = (code: string): code is Code => Object.hasOwn(EXIT_OF, code);

/** The code of an error whose route named none; a `busy` names itself, being a 409 as `failed`. */
const CODE_OF = new Map<number, Code>([
  [HTTP.BAD_REQUEST, CODE.USAGE],
  [HTTP.METHOD_NOT_ALLOWED, CODE.USAGE],
  [HTTP.PAYLOAD_TOO_LARGE, CODE.USAGE],
  [HTTP.UNAUTHORIZED, CODE.KEY],
  [HTTP.FORBIDDEN, CODE.MAY_NOT],
  [HTTP.NOT_FOUND, CODE.NONE],
  [HTTP.CONFLICT, CODE.FAILED],
  [HTTP.GONE, CODE.FOLDER],
  [HTTP.UNPROCESSABLE_CONTENT, CODE.HELD],
  [HTTP.UPGRADE_REQUIRED, CODE.CONTRACT],
]);
export const codeOf = (status: number): Code => CODE_OF.get(status) ?? CODE.BROKEN;

/** `tw`'s exit code for an error; one a newer app made up counts as its status does. */
export const exitOf = (status: number, code = ''): number =>
  EXIT_OF[isCode(code) ? code : codeOf(status)];

/** Each error the agent part gets. */
export interface AgentError {
  error: string;
  code: string;
  /** What to do about it. */
  next?: string;
}
export const isAgentError = isShape<AgentError>({
  error: isString,
  code: isString,
  next: opt(isString),
});

/** Bun sends even a request to this computer through HTTP_PROXY, unless NO_PROXY names the host. */
export function pastTheProxy(): void {
  for (const name of ['NO_PROXY', 'no_proxy']) {
    const hosts = (process.env[name] ?? '').split(',').filter(Boolean);
    process.env[name] = [...new Set([...hosts, '127.0.0.1', '[::1]'])].join(',');
  }
}

/** What the app knows for a draft (`read/mr`), guarded, each part as markdown; '' when it has none. */
export interface Material {
  repo: OnHost;
  refs: string;
  trees: string;
  screens: string;
  ladder: string;
  left_out: string[];
  elsewhere: string[];
}
