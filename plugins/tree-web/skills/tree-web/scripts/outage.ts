/**
 * Why the guard can't run, for the whole profile: `<root>/.guard-down.json`, one record that the CLI
 * and the server both read. A usage limit is remembered until its reset, and until then nothing
 * starts the judge for it (`limited`); every other failure is only shown, and the next text tries
 * again. The record can stop a text, never pass one: without it the judge is asked as always.
 */
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { shellWord, twCommand } from './checkout';
import { withLock } from './lock';
import { isKeyOf, isNumber, isShape, isString, opt } from './narrow';
import { MS_PER_MINUTE, MS_PER_SECOND, SECONDS_PER_DAY, type Blocked } from './wire';

const FILE = '.guard-down.json';
const LOCK = '.guard';
/** How long a limit with no known reset is remembered, and a passing failure shown. */
const SHORT_MINUTES = 5;
const SHORT_MS = SHORT_MINUTES * MS_PER_MINUTE;
/** A clock time that passed this recently is the reset that just was, not tomorrow's. */
const JUST_PASSED_MINUTES = 10;
const DAY_MS = SECONDS_PER_DAY * MS_PER_SECOND;
/** A reset further off than this is not believed. */
const FAR_DAYS = 32;

type Kind = 'limit' | 'signed_out' | 'missing' | 'setup' | 'network' | 'timeout' | 'failed';

/** What failed, read from its error's text. */
export interface Failure {
  kind: Kind;
  /** `missing`: the program, with how to get it. */
  what?: string;
  /** `limit`: when it resets (ms), when the error says so. */
  resets?: number;
  /** `limit`: the one model it is for (`sonnet`), when the error names one. */
  model?: string;
}

/** The record: a failure, when it was, and the part it stopped. */
export interface Outage extends Failure {
  part: 'judge' | 'gitleaks';
  at: number;
  /** `limit`: when the judge is asked again. */
  until?: number;
}

const isOutage = isShape<Outage>({
  kind: isKeyOf<Kind>({
    limit: true,
    signed_out: true,
    missing: true,
    setup: true,
    network: true,
    timeout: true,
    failed: true,
  }),
  part: isKeyOf<Outage['part']>({ judge: true, gitleaks: true }),
  at: isNumber,
  what: opt(isString),
  resets: opt(isNumber),
  until: opt(isNumber),
  model: opt(isString),
});

// ---- reading an error ----------------------------------------------------------------------

const MONTHS = 'JanFebMarAprMayJunJulAugSepOctNovDec';
const MONTH_CHARS = 3;
const NOON = 12;
/** `resets 3:45pm`, `resets Dec 30 at 3pm`: the CLI writes this machine's time. */
const RESETS =
  /\bresets?\s+(?:at\s+|on\s+)?(?:([A-Z][a-z]{2})[a-z]*\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap])m\b/i;

/** When the limit `text` tells of resets, or undefined when it does not say, or not believably. */
function resetOf(text: string, now: number): number | undefined {
  const believed = (at: number) => (at > now && at < now + FAR_DAYS * DAY_MS ? at : undefined);
  const epoch = /(?:\bresets=|\|)(\d{10})\b/.exec(text)?.[1];
  if (epoch !== undefined) return believed(Number(epoch) * MS_PER_SECOND);
  const m = RESETS.exec(text);
  if (!m) return undefined;
  const [, month, day, hour, minute = '0', half] = m;
  const at = new Date(now);
  at.setHours(
    (Number(hour) % NOON) + (half?.toLowerCase() === 'p' ? NOON : 0),
    Number(minute),
    0,
    0,
  );
  if (month !== undefined) {
    const n = MONTHS.toLowerCase().indexOf(month.toLowerCase()) / MONTH_CHARS;
    if (!Number.isInteger(n) || n < 0) return undefined;
    at.setMonth(n, Number(day));
    if (at.getTime() < now - DAY_MS) at.setFullYear(at.getFullYear() + 1);
  } else if (at.getTime() < now - JUST_PASSED_MINUTES * MS_PER_MINUTE) at.setDate(at.getDate() + 1);
  return believed(at.getTime());
}

const LIMIT = /\brate_limit\b|hit your [^.]*limit|limit reached|out of usage credits/i;
const SIGNED_OUT = /\bauthentication_failed\b|not logged in|\/login\b|invalid api key|oauth token/i;
const NETWORK =
  /\bserver_error\b|unable to connect|connection error|overloaded|fetch failed|\b(?:ENOTFOUND|ECONN\w+|ETIMEDOUT|EAI_AGAIN)\b/i;

/**
 * The kind of failure an error's text tells of. Only what the CLI itself said is searched for a
 * limit and the like (claude_judge.py starts it with `claude -p exited`): the judge's answer can
 * quote the text it read.
 */
export function failureOf(text: string, now = Date.now()): Failure {
  const missing = /^(.+?) is not installed(?: \(.*\))?$/s.exec(text);
  if (missing) return { kind: 'missing', what: text };
  if (
    text.startsWith('the judge is not installed') ||
    /\b(ModuleNotFound|Import)Error\b/.test(text)
  )
    return { kind: 'setup' };
  if (/^[^\n]* timed out after [\d.]+ m?s$/.test(text)) return { kind: 'timeout' };
  if (!text.startsWith('claude -p exited')) return { kind: 'failed' };
  if (LIMIT.test(text)) {
    const resets = resetOf(text, now);
    const model = /\b(opus|sonnet|haiku) (?:weekly )?limit/i.exec(text)?.[1]?.toLowerCase();
    return { kind: 'limit', ...(resets ? { resets } : {}), ...(model ? { model } : {}) };
  }
  if (SIGNED_OUT.test(text)) return { kind: 'signed_out' };
  return { kind: NETWORK.test(text) ? 'network' : 'failed' };
}

/** A failure that may pass by itself: the same call is worth one more try. */
export const passing = (f: Failure) => f.kind === 'network' || f.kind === 'timeout';

// ---- the record ----------------------------------------------------------------------------

/** The outage as it stands: undefined with none, one that is over, or a file that can't be read. */
export function outageOf(root: string, now = Date.now()): Outage | undefined {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(join(root, FILE), 'utf8'));
  } catch {
    return undefined;
  }
  if (!isOutage(value)) return undefined;
  const brief = passing(value) || value.kind === 'failed';
  const end = value.until ?? (brief ? value.at + SHORT_MS : Infinity);
  return now < end ? value : undefined;
}

/** The usage limit that stops model `alias` now, if any. */
export function limited(root: string, alias: string, now = Date.now()): Outage | undefined {
  const o = outageOf(root, now);
  return o?.kind === 'limit' && (o.model === undefined || alias.includes(o.model)) ? o : undefined;
}

/** The outage that stopped a text of this process: main says once what to do next (`nextStep`). */
let met: Outage | undefined;
export const metOutage = () => met;
export const meet = (o: Outage): Outage => (met = o);

/** Records what stopped `part`. A limit in force stays: another process's lost network is not news. */
export function noteOutage(
  root: string,
  part: Outage['part'],
  f: Failure,
  now = Date.now(),
): Outage {
  const o: Outage = {
    ...f,
    part,
    at: now,
    ...(f.kind === 'limit' ? { until: f.resets ?? now + SHORT_MS } : {}),
  };
  withLock(root, LOCK, () => {
    const old = outageOf(root, now);
    if (old?.kind === 'limit' && (f.kind !== 'limit' || (f.model && !old.model))) return;
    const file = join(root, FILE);
    writeFileSync(`${file}.tmp`, `${JSON.stringify(o)}\n`);
    renameSync(`${file}.tmp`, file);
  });
  return o;
}

/** `part` ran for a call begun at `since` (the judge: with models `aliases`): what it had is over. */
export function clearOutage(
  root: string,
  part: Outage['part'],
  since: number,
  aliases: readonly string[] = [],
): void {
  const over = () => {
    const o = outageOf(root);
    if (o?.part !== part || o.at >= since) return false;
    const { model } = o;
    return model === undefined || aliases.some((a) => a.includes(model));
  };
  if (!over()) return;
  withLock(root, LOCK, () => {
    if (over()) rmSync(join(root, FILE), { force: true });
  });
}

// ---- in words ------------------------------------------------------------------------------

const WHY = {
  signed_out: 'Claude Code is signed out',
  setup: 'the guard’s judge is not installed yet',
  network: 'Claude can’t be reached (no network, or its service is down)',
  timeout: 'the guard’s judge did not answer in time, twice',
  failed: 'the guard’s judge failed',
} as const;

/** `15:45`, or `Wed 30 Dec, 15:45` on another day. */
function clockTime(at: number, now: number): string {
  const d = new Date(at);
  const time = { hour: '2-digit', minute: '2-digit' } as const;
  return d.toDateString() === new Date(now).toDateString()
    ? d.toLocaleTimeString('en-GB', time)
    : d.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...time });
}

const untilText = (o: Outage, now: number) =>
  o.until === undefined ? '' : ` until ${clockTime(o.until, now)}`;

/** Why, in one clause. */
export function whyDown(o: Outage, now = Date.now()): string {
  if (o.kind === 'missing') return o.what ?? 'a program is not installed';
  if (o.kind !== 'limit') return WHY[o.kind];
  const whose = o.model ? `Claude’s usage limit for ${o.model}` : 'Claude’s usage limit';
  return o.resets === undefined
    ? `${whose} is reached (its reset time is not known; the next try is at ${clockTime(o.until ?? now, now)})`
    : `${whose} is reached until ${clockTime(o.resets, now)}`;
}

/** What to do about it: a sentence, and the command it speaks of. */
function remedy(root: string, o: Outage): { text: string; paste?: string } {
  const tw = twCommand(root);
  // The judge uses the login of the profile that started tw.
  const config = process.env.CLAUDE_CONFIG_DIR;
  const login = config ? `CLAUDE_CONFIG_DIR=${shellWord(config)} ` : '';
  if (o.kind === 'limit')
    return {
      text: 'It works again by itself then. If you raised the limit or changed account, run this to check now:',
      paste: `${tw} guard --selftest`,
    };
  if (o.kind === 'signed_out')
    return {
      text: 'Sign in again in a terminal; the next text then goes through:',
      paste: `${login}claude auth login`,
    };
  if (o.kind === 'setup')
    return {
      text: 'Install it once in a terminal (it takes about a minute):',
      paste: `${tw} guard --install`,
    };
  if (o.kind === 'missing') {
    const paste = /\((brew install [\w-]+)/.exec(o.what ?? '')?.[1];
    const text = 'Install it; the next text then goes through.';
    return paste === undefined ? { text } : { text: `${text} With Homebrew:`, paste };
  }
  if (passing(o)) return { text: 'The next text tries again.' };
  return { text: 'This names the part that fails:', paste: `${tw} guard --selftest` };
}

/** What stops a session's texts now; with its judge off, only what stops code's own steps. */
export function blocked(root: string, judgeOff: boolean, now = Date.now()): Blocked | undefined {
  const o = outageOf(root, now);
  if (!o || (judgeOff && o.part === 'judge')) return undefined;
  const { text, paste } = remedy(root, o);
  const down = whyDown(o, now);
  const why = `${down.charAt(0).toUpperCase()}${down.slice(1)}, so the guard can’t check them.`;
  return {
    title: `${o.model ? 'Some messages' : 'Messages'} and replies are blocked${untilText(o, now)}`,
    text: `${why} ${text}`,
    why,
    ...(o.until === undefined ? {} : { until: clockTime(o.until, now) }),
    ...(paste === undefined ? {} : { paste }),
    ...(o.part === 'judge' ? { judge: true } : {}),
  };
}

/** The agent's next step after a refusal: never the same text again and again. */
export function nextStep(root: string, o: Outage, now = Date.now()): string {
  if (o.kind === 'setup')
    return `next: run ${twCommand(root)} guard --install (once, about a minute), then this command again`;
  const { text, paste } = remedy(root, o);
  const when =
    o.kind === 'limit'
      ? `do not send this again before ${clockTime(o.until ?? now, now)}`
      : passing(o)
        ? 'it was tried twice; do not send this again until the user says so'
        : 'do not send this again before that is fixed';
  const tell = `${text}${paste === undefined ? '' : ` ${paste}`}`;
  const off =
    o.part === 'judge'
      ? ' They can also turn the judge off for this session on the page, with their passkey.'
      : '';
  return `next: ${when}. Tell the user in the terminal: ${whyDown(o, now)}. ${tell}${off}`;
}
