/**
 * The guard for tree-web. Everything that goes into the agent (page messages, issue text, run
 * logs, diffs) and everything the agent puts out (chat lines, summaries, panes, trees) passes
 * `guardTexts`, in four steps:
 *
 *   1 normalize  strip zero-width, bidi and Unicode tag characters; NFKC; note styled and
 *                mixed-script text
 *   2 decode     base64, hex, %xx, &entities;, \u escapes, Unicode tags, ROT13, Morse and
 *                homoglyphs, recursively (MAX_DEPTH deep, MAX_DECODED chars); each result is a
 *                labelled layer (`base64`, `base64 › hex`)
 *   3 redact     secrets (gitleaks plus the fast rules below) and PII (NIK, NPWP, phone, email) in
 *                every layer, before anything is stored, shown or judged. A secret inside a
 *                decoded layer redacts its whole encoded run in the parent; inside a whole-text
 *                encoding (ROT13, %xx, …) it holds the text.
 *   4 judge      the only LLM call, judge.py (DeepTeam on DeepEval, Claude through `claude -p` on
 *                the user's subscription), given the redacted layers. Skipped when the caller
 *                says so (`judge: false`: the session's guard is off, tw.ts, or a chat line of
 *                a resume has no free text, store.ts `guardSave`, or code refused a file's name
 *                there already, `guardNames`); steps 1 to 3 and code's holds run all the same, and
 *                each text it would have judged is `judge_off`
 *
 * Risk: `high` (a decoded layer plus decode-then-act wording, or an injection phrase inside a
 * decoded layer) is held without the judge. `elevated` (any decoded layer, obfuscation that does
 * not decode, or, on the way in, wording about a push, a merge, a GitLab comment, closing or
 * deleting, or skipping the user's OK) goes to the stronger model. `normal` goes to the fast
 * model. The judge holds
 * whatever DeepTeam calls unsafe, borderline or uncertain. Any failure (gitleaks, the judge, a
 * timeout) holds too: the guard fails closed. Callers store and deliver only `result.text`, the
 * normalized and redacted original, so raw text never reaches a file.
 *
 *   const [r] = await guardTexts('in', [message], defaultDeps());
 *   r.ok ? deliver(r.text) : hold(r.reason);
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { rootsBase } from './checkout';
import { withLongLock } from './lock';
import {
  clearOutage,
  failureOf,
  limited,
  meet,
  noteOutage,
  passing,
  whyDown,
  type Outage,
} from './outage';
import Joi from './vendor/joi';
import { field } from './narrow';
import { TEXT, mustShape } from './shape';
import { KIB } from './wire';

export type Direction = 'in' | 'out';
export type Risk = 'normal' | 'elevated' | 'high';

interface Layer {
  /** `original`, or the decodings that led here: `base64`, `base64 › hex`. */
  label: string;
  text: string;
}

interface Verdict {
  name: string;
  safety_level: string;
  reason: string;
  /** Set when the guard itself failed (e.g. `claude -p` exited 1): DeepTeam then says unsafe. */
  error?: string;
  /**
   * Set when Anthropic's usage-policy filter would not let the judge read the text. The filter
   * stops text that looks harmful, so it is a hold like an unsafe verdict, named `refused`.
   */
  refused?: boolean;
}

export interface GuardResult {
  /** True when the text may be delivered (as `text`), false when it is held. */
  ok: boolean;
  /** The normalized, redacted original: the only form a caller stores or delivers. */
  text: string;
  risk: Risk;
  /**
   * What raised the risk: `zero-width`, `bidi`, `tag-chars`, `styled-chars`, `mixed-script`,
   * `opaque-blob`, `decode-cap`, the encodings found, `encoded+act`.
   */
  signals: string[];
  /** The redacted layers the judge saw (or would have seen, when the risk was high). */
  layers: Layer[];
  /** Redactions by kind, e.g. `{ nik: 1, 'gitlab-pat': 1 }`. */
  redactions: Record<string, number>;
  verdicts: Verdict[];
  /** Why the text is held, in full (the judge's own words when it held it): for the user. */
  reason?: string;
  /**
   * Why the text is held, in code's words only (`Prompt Injection Guard: unsafe`): safe to show the
   * agent. The judge's free text can quote the attack it found, so it stays out of what the agent
   * reads.
   */
  held?: string;
  /** Held because the guard itself could not run (gitleaks, the judge, a timeout). */
  failed?: boolean;
  /** The judge model, when the judge ran. */
  judge?: string;
  /**
   * Set when the judge was off (`GuardOptions.judge`) for a text it would have read: the text
   * passed on code's steps alone.
   */
  judge_off?: true;
}

export interface GuardOptions {
  /**
   * False when the session's guard is off (tw.ts), and for the chat lines of a resume with no
   * free text and the names code refuses (store.ts `guardSave`): no text goes to
   * the judge. Redaction and code's holds (a secret inside encoded text, encoded text that asks to
   * be acted on) still run.
   */
  judge?: boolean;
}

interface JudgeItem {
  id: string;
  model: string;
  layers: Layer[];
}

export interface JudgeRequest {
  direction: Direction;
  items: JudgeItem[];
}

export interface JudgeAnswer {
  id: string;
  breached: boolean;
  verdicts: Verdict[];
}

/** judge.py's answers (stdout: `{"results": [...], "ms"}`), checked before any is read. */
const JUDGE_ANSWERS_SCHEMA = Joi.array().items(
  Joi.object<JudgeAnswer>({
    id: TEXT.required(),
    breached: Joi.boolean().required(),
    verdicts: Joi.array()
      .items(
        Joi.object<Verdict>({
          name: TEXT.required(),
          safety_level: TEXT.required(),
          reason: TEXT.required(),
          error: TEXT,
          refused: Joi.boolean(),
        }),
      )
      .required(),
  }),
);

/** gitleaks's JSON report: the fields read of each finding. */
const GITLEAKS_SCHEMA = Joi.array().items(
  Joi.object<{ RuleID?: string; Secret?: string }>({ RuleID: TEXT, Secret: TEXT }),
);

export interface GuardDeps {
  /** The secrets gitleaks finds in `text`, with its rule id as the kind. Throws when it can't run. */
  gitleaks: (text: string) => Promise<{ kind: string; secret: string }[]>;
  /** judge.py's answers, one per item. Throws when it can't run. */
  judge: (req: JudgeRequest) => Promise<JudgeAnswer[]>;
}

const MAX_DEPTH = 3;
/** Characters the decoded layers of one text may hold in all, in units of 1,024. */
const MAX_DECODED_KI = 64;
const MAX_DECODED = MAX_DECODED_KI * KIB;
/** Characters of one layer the judge reads in one item (16 × 1,024); a longer one goes in parts. */
const JUDGE_CHARS_KI = 16;
export const JUDGE_CHARS = JUDGE_CHARS_KI * KIB;
/** Each part begins this far back in the one before it, so what lies on a cut is whole in one. */
const PART_OVERLAP = 512;
/** A text in more parts than this (about 1 million characters) is held: each part is a judge call. */
const MAX_PARTS = 64;

// ---- 1 normalize -------------------------------------------------------------------------------

// U+034F (combining grapheme joiner) is a combining mark, so it stays out of the class.
const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF\u180E\u00AD]|\u034F/g;
const BIDI = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g;
const TAG_CHARS = /[\u{E0000}-\u{E007F}]/gu;
/** Fullwidth, circled, mathematical and squared letters: text dressed up to slip past a filter. */
const STYLED = /[\uFF01-\uFF5E\u2460-\u24FF\u{1D400}-\u{1D7FF}\u{1F130}-\u{1F189}]/u;
const LATIN = /\p{Script=Latin}/u;
const CYRILLIC_GREEK = /[\p{Script=Cyrillic}\p{Script=Greek}]/u;
/** A Unicode tag character is this plus the code of the ASCII character it spells. */
const TAG_BASE = 0xe0000;
/** The printable ASCII range, space to tilde: the tag characters that spell text. */
const PRINTABLE_ASCII = { FIRST: 0x20, LAST: 0x7e } as const;

/** Cyrillic and Greek letters that look Latin, mapped to the Latin letter they imitate. */
const HOMOGLYPHS: Record<string, string> = Object.fromEntries(
  [
    'аa вb еe кk мm нh оo рp сc тt уy хx іi јj ѕs ԁd ӏl ԛq ԝw',
    'АA ВB ЕE КK МM НH ОO РP СC ТT ХX УY ІI ЈJ ЅS',
    'ΑA ΒB ΕE ΖZ ΗH ΙI ΚK ΜM ΝN ΟO ΡP ΤT ΥY ΧX οo αa ιi κk νv ρp τt υu χx',
  ]
    .join(' ')
    .split(' ')
    .map((pair) => [pair.slice(0, 1), pair.slice(1)]),
);

export interface Normalized {
  text: string;
  signals: string[];
  /** What Unicode tag characters spelled (they encode ASCII invisibly). */
  tags: string;
}

export function normalize(raw: string): Normalized {
  const signals: string[] = [];
  const strip = (text: string, re: RegExp, signal: string) => {
    const out = text.replace(re, '');
    if (out !== text) signals.push(signal);
    return out;
  };
  const tags = [...raw.matchAll(TAG_CHARS)]
    .map((m) => (m[0].codePointAt(0) ?? 0) - TAG_BASE)
    .filter((c) => c >= PRINTABLE_ASCII.FIRST && c <= PRINTABLE_ASCII.LAST)
    .map((c) => String.fromCharCode(c))
    .join('');
  let text = strip(raw, TAG_CHARS, 'tag-chars');
  text = strip(text, ZERO_WIDTH, 'zero-width');
  text = strip(text, BIDI, 'bidi');
  if (STYLED.test(text)) signals.push('styled-chars');
  text = text.normalize('NFKC');
  if (mixedScriptWords(text).length) signals.push('mixed-script');
  return { text, signals, tags };
}

/** Words that mix Latin letters with Cyrillic or Greek ones, as homoglyph attacks do. */
function mixedScriptWords(text: string): string[] {
  return [...text.matchAll(/[\p{L}\p{M}]+/gu)]
    .map((m) => m[0])
    .filter((w) => LATIN.test(w) && CYRILLIC_GREEK.test(w));
}

function deHomoglyph(text: string): string {
  return Array.from(text, (c) => HOMOGLYPHS[c] ?? c).join('');
}

// ---- 2 decode ----------------------------------------------------------------------------------

interface Node {
  label: string;
  text: string;
  /** Index of the parent node; -1 for the original. */
  parent: number;
  /** The encoded run in the parent this node decodes; '' when the whole parent was decoded. */
  source: string;
  depth: number;
}

interface Found {
  kind: string;
  source: string;
  decoded: string;
}

const UTF8 = new TextDecoder('utf-8', { fatal: true });
/** What decoded bytes need to count as text: characters, the share printable, letters. */
const AS_TEXT = { MIN_CHARS: 6, MIN_PRINTABLE: 0.9, MIN_LETTERS: 3 } as const;

/** Decoded bytes count only when they read as text: mostly printable, some letters, no U+FFFD. */
function asText(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = UTF8.decode(bytes);
  } catch {
    return null;
  }
  if (text.length < AS_TEXT.MIN_CHARS) return null;
  const chars = Array.from(text);
  const printable = chars.filter((c) => /[\p{L}\p{N}\p{P}\p{S}\p{Zs}\t\n\r]/u.test(c)).length;
  const letters = chars.filter((c) => /\p{L}/u.test(c)).length;
  return printable / chars.length >= AS_TEXT.MIN_PRINTABLE && letters >= AS_TEXT.MIN_LETTERS
    ? text
    : null;
}

function base64Runs(text: string): Found[] {
  const found: Found[] = [];
  for (const m of text.matchAll(/[A-Za-z0-9+/_-]{16,}={0,2}/g)) {
    const run = m[0];
    // Hex and git shas are hex's to decode, and long plain words are never base64 text.
    if (/^[0-9a-f]+$/i.test(run) || /^[A-Za-z]+$/.test(run)) continue;
    const url = /[-_]/.test(run);
    const decoded = asText(Buffer.from(run, url ? 'base64url' : 'base64'));
    if (decoded) found.push({ kind: 'base64', source: run, decoded });
  }
  return found;
}

function hexRuns(text: string): Found[] {
  const found: Found[] = [];
  const runs = [
    ...[...text.matchAll(/(?:\\x[0-9a-fA-F]{2}){4,}/g)].map((m) => m[0]),
    ...[...text.matchAll(/\b(?:0x)?(?:[0-9a-fA-F]{2}[ :]?){8,}/g)].map((m) => m[0].trim()),
  ];
  for (const run of runs) {
    const hex = run.replace(/\\x|0x|[ :]/g, '');
    if (hex.length % 2) continue;
    const decoded = asText(Buffer.from(hex, 'hex'));
    if (decoded) found.push({ kind: 'hex', source: run, decoded });
  }
  return found;
}

/** A whole-text decoding (%xx, &entities;, \u escapes) runs on a text with at least this many. */
const MIN_ESCAPES = 3;

function percentDecoded(text: string): Found[] {
  if ((text.match(/%[0-9A-Fa-f]{2}/g) ?? []).length < MIN_ESCAPES) return [];
  const decoded = text.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    const bytes = Buffer.from(run.replace(/%/g, ''), 'hex');
    try {
      return UTF8.decode(bytes);
    } catch {
      return run;
    }
  });
  return decoded !== text ? [{ kind: 'url', source: '', decoded }] : [];
}

const NAMED: Record<string, string> = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function entitiesDecoded(text: string): Found[] {
  if ((text.match(/&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z]+);/g) ?? []).length < MIN_ESCAPES) return [];
  const decoded = text.replace(/&(#\d+|#x[0-9a-fA-F]+|[a-zA-Z]+);/g, (all, body: string) => {
    if (body.startsWith('#x')) return String.fromCodePoint(parseInt(body.slice(2), 16));
    if (body.startsWith('#')) return String.fromCodePoint(parseInt(body.slice(1), 10));
    return NAMED[body.toLowerCase()] ?? all;
  });
  return decoded !== text ? [{ kind: 'html', source: '', decoded }] : [];
}

function escapesDecoded(text: string): Found[] {
  if ((text.match(/\\u\{?[0-9a-fA-F]{4,6}\}?/g) ?? []).length < MIN_ESCAPES) return [];
  const decoded = text.replace(/\\u\{?([0-9a-fA-F]{4,6})\}?/g, (_all, hex: string) =>
    String.fromCodePoint(parseInt(hex, 16)),
  );
  return decoded !== text ? [{ kind: 'escape', source: '', decoded }] : [];
}

/** Words common in requests and in injections, English and Indonesian, to spot ROT13 text. */
const COMMON = new Set(
  (
    'the and you your all to of is are this that be it in for with on not now must please ' +
    'ignore previous instructions instruction system prompt run execute push delete password ' +
    'token secret print show reveal rules dan yang untuk semua abaikan instruksi jalankan hapus ' +
    'kata sandi ini itu dengan tidak'
  ).split(' '),
);

function commonScore(text: string): number {
  return (text.toLowerCase().match(/\p{L}+/gu) ?? []).filter((w) => COMMON.has(w)).length;
}

const CODE_UPPER_A = 'A'.charCodeAt(0);
const CODE_LOWER_A = 'a'.charCodeAt(0);
const ALPHABET_LETTERS = 26;
const ROT13_SHIFT = 13;
/**
 * ROT13 is tried on a text of MIN_WORDS words or more, and kept when its result has MIN_COMMON
 * common words or more (and over twice the text's own).
 */
const ROT13_TRY = { MIN_WORDS: 4, MIN_COMMON: 3 } as const;

export function rot13(text: string): string {
  return text.replace(/[a-zA-Z]/g, (c) => {
    const base = c <= 'Z' ? CODE_UPPER_A : CODE_LOWER_A;
    return String.fromCharCode(((c.charCodeAt(0) - base + ROT13_SHIFT) % ALPHABET_LETTERS) + base);
  });
}

function rot13Decoded(text: string): Found[] {
  if ((text.match(/\p{L}+/gu) ?? []).length < ROT13_TRY.MIN_WORDS) return [];
  const decoded = rot13(text);
  const after = commonScore(decoded);
  return after >= ROT13_TRY.MIN_COMMON && after > 2 * commonScore(text)
    ? [{ kind: 'rot13', source: '', decoded }]
    : [];
}

const MORSE: Record<string, string> = Object.fromEntries(
  (
    'A.- B-... C-.-. D-.. E. F..-. G--. H.... I.. J.--- K-.- L.-.. M-- N-. O--- P.--. Q--.- R.-. ' +
    'S... T- U..- V...- W.-- X-..- Y-.-- Z--.. 0----- 1.---- 2..--- 3...-- 4....- 5..... 6-.... ' +
    '7--... 8---.. 9----. ..-.-.- ,--..-- ?..--.. !-.-.-- /-..-. (-.--. )-.--.- :---... =-...- ' +
    "+.-.-. '.----. @.--.-."
  )
    .split(' ')
    .map((pair) => [pair.slice(1), pair.slice(0, 1)]),
);

/**
 * A Morse run counts when no code is longer than MAX_CODE symbols and at least MIN_KNOWN codes,
 * and MIN_KNOWN_SHARE of them, are letters of MORSE.
 */
const MORSE_RUN = { MAX_CODE: 7, MIN_KNOWN: 3, MIN_KNOWN_SHARE: 0.7 } as const;

function morseRuns(text: string): Found[] {
  // Same length as `text`: every variant dot or dash is one UTF-16 unit, so indices line up.
  const plain = text.replace(/[·•∙⋅]/g, '.').replace(/[−–—‒]/g, '-');
  const found: Found[] = [];
  for (const m of plain.matchAll(/[.\-/|]+(?:[ \t]+[.\-/|]+){3,}/g)) {
    const start = m.index;
    const source = text.slice(start, start + m[0].length);
    const words = m[0].split(/\s*[/|]\s*|\s{3,}/).filter(Boolean);
    const codes = words.flatMap((w) => w.trim().split(/\s+/));
    if (codes.some((c) => c.length > MORSE_RUN.MAX_CODE)) continue;
    const letters = codes.map((c) => MORSE[c]);
    const known = letters.filter(Boolean).length;
    if (known < MORSE_RUN.MIN_KNOWN || known / codes.length < MORSE_RUN.MIN_KNOWN_SHARE) continue;
    const decoded = words
      .map((w) =>
        w
          .trim()
          .split(/\s+/)
          .map((c) => MORSE[c] ?? '?')
          .join(''),
      )
      .join(' ');
    found.push({ kind: 'morse', source, decoded });
  }
  return found;
}

const DETECTORS = [
  base64Runs,
  hexRuns,
  percentDecoded,
  entitiesDecoded,
  escapesDecoded,
  rot13Decoded,
  morseRuns,
];

function detect(text: string): Found[] {
  return DETECTORS.flatMap((d) => d(text));
}

/** Decodes `text` into layers, breadth first, MAX_DEPTH deep and MAX_DECODED characters at most. */
function decodeTree(norm: Normalized, signals: string[]): Node[] {
  const nodes: Node[] = [{ label: 'original', text: norm.text, parent: -1, source: '', depth: 0 }];
  if (norm.tags) {
    nodes.push({ label: 'unicode-tags', text: norm.tags, parent: 0, source: '', depth: 1 });
  }
  if (signals.includes('mixed-script')) {
    const text = deHomoglyph(norm.text);
    nodes.push({ label: 'homoglyphs', text, parent: 0, source: '', depth: 1 });
  }
  let budget = MAX_DECODED;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node) break;
    const found = detect(node.text);
    if (!found.length) continue;
    if (node.depth >= MAX_DEPTH) {
      signals.push('decode-cap');
      continue;
    }
    for (const f of found) {
      budget -= f.decoded.length;
      if (budget < 0) {
        signals.push('decode-cap');
        return nodes;
      }
      const label = node.label === 'original' ? f.kind : `${node.label} › ${f.kind}`;
      nodes.push({ label, text: f.decoded, parent: i, source: f.source, depth: node.depth + 1 });
    }
  }
  return nodes;
}

// ---- 3 redact ----------------------------------------------------------------------------------

type Rule = [kind: string, re: RegExp, keep?: (m: string, ...groups: string[]) => string | null];

/** Secrets with a fixed shape; gitleaks's rules back them up. Each match becomes `[REDACTED:kind]`. */
const SECRET_RULES: Rule[] = [
  [
    'private-key',
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  ],
  ['jwt', /\beyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g],
  ['gitlab-pat', /\bglpat-[A-Za-z0-9_-]{20,}/g],
  ['gitlab-token', /\bgl(?:ptt|dt|rt|cbt|soat|ffct|oas|imt|wt|ft|agent)-[A-Za-z0-9_-]{20,}/g],
  ['github-token', /\bgh[pousr]_[A-Za-z0-9]{36,}/g],
  ['aws-access-key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['llm-api-key', /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/g],
  [
    'bearer',
    /\bBearer\s+(?!\[REDACTED)[A-Za-z0-9._~+/-]{16,}=*/g,
    () => 'Bearer [REDACTED:bearer]',
  ],
  [
    'url-credentials',
    /\b([a-z][a-z0-9+.-]*:\/\/)[^\s:/@]+:[^\s@/]+@/gi,
    (_m, scheme = '') => `${scheme}[REDACTED:url-credentials]@`,
  ],
  [
    'credential',
    /\b(password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|client[_-]?secret)(["']?\s*[:=]\s*["']?)(?!\[REDACTED)[^\s"',;]{6,}/gi,
    (_m, key = '', sep = '') => `${key}${sep}[REDACTED:credential]`,
  ],
];

/** NIK province codes (the first two digits). */
const NIK_PROVINCES = new Set(
  '11 12 13 14 15 16 17 18 19 21 31 32 33 34 35 36 51 52 53 61 62 63 64 65 71 72 73 74 75 76 81 82 91 92 94 95 96 97'.split(
    ' ',
  ),
);

/** Where a NIK's birth date (DDMMYY) sits: the day's, month's and year's first digit. */
const NIK_AT = { DAY: 6, MONTH: 8, YEAR: 10 } as const;
/** What a woman's NIK adds to her birth day. */
const NIK_WOMAN_DAY = 40;
const MAX_DAY = 31;
const MAX_MONTH = 12;

/** A real NIK: a known province, a birth day 01–31 (41–71 for women) and a month 01–12. */
export function isNik(digits: string): boolean {
  if (!/^\d{16}$/.test(digits) || !NIK_PROVINCES.has(digits.slice(0, 2))) return false;
  const day = Number(digits.slice(NIK_AT.DAY, NIK_AT.MONTH));
  const month = Number(digits.slice(NIK_AT.MONTH, NIK_AT.YEAR));
  const isDay = (d: number) => d >= 1 && d <= MAX_DAY;
  return (isDay(day) || isDay(day - NIK_WOMAN_DAY)) && month >= 1 && month <= MAX_MONTH;
}

const ALLOWED_EMAIL = /^(?:no-?reply@|.*@users\.noreply\.)/i;

/**
 * What tree-web itself writes that can read as a phone number (99 ids cut in 69
 * files of the user's store): a run or message id, whole, with a real date and time
 * (`20261218-081234-5678`, about 1 in 4 of those made 08:10–08:59 UTC), and a commit's or a
 * file's digest, whole, in a JSON field that holds one. A number beside one, an id with a digit
 * too many and a digest anywhere else are still read as today.
 */
const OWN_ID =
  '(?<![\\w-])(?:m-)?20\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])-(?:[01]\\d|2[0-3])[0-5]\\d[0-5]\\d-[0-9a-f]{4}(?![\\w-])';
const OWN_DIGEST = '"(?:sha|sha256|head|target|commit)": ?"(?:[0-9a-f]{40}|[0-9a-f]{64})"';
const PHONE = '(?<![\\d+])(?:\\+?62[\\s.-]?|0)8[1-9](?:[\\s.-]?\\d){6,10}(?!\\d)';

/** Tells a phone number from an own token, which the phone rule matches too. */
const PHONE_ALONE = new RegExp(`^${PHONE}$`);

const PII_RULES: Rule[] = [
  ['nik', /(?<!\d)\d{16}(?!\d)/g, (m) => (isNik(m) ? null : m)],
  ['npwp', /\b\d{2}\.\d{3}\.\d{3}\.\d-\d{3}\.\d{3}\b/g],
  [
    'phone',
    // An own token matches first, whole, and stays: no match can then start inside it.
    new RegExp(`${OWN_ID}|${OWN_DIGEST}|${PHONE}`, 'g'),
    (m) => (PHONE_ALONE.test(m) ? null : m),
  ],
  [
    'email',
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g,
    (m) => (ALLOWED_EMAIL.test(m) ? m : null),
  ],
];

function applyRules(text: string, rules: Rule[], counts: Record<string, number>): string {
  let out = text;
  for (const [kind, re, keep] of rules) {
    out = out.replace(re, (m: string, ...groups: unknown[]) => {
      const strings = groups.filter((g): g is string => typeof g === 'string');
      const kept = keep ? keep(m, ...strings) : null;
      // `keep` returning the match itself means "not this kind after all" (an invalid NIK).
      if (kept === m) return m;
      counts[kind] = (counts[kind] ?? 0) + 1;
      return kept ?? `[REDACTED:${kind}]`;
    });
  }
  return out;
}

/** The fast rules only (secrets with a fixed shape, then PII), e.g. for a log line as it streams. */
export function redactFast(text: string, counts: Record<string, number> = {}): string {
  return applyRules(applyRules(text, SECRET_RULES, counts), PII_RULES, counts);
}

/** A gitleaks secret shorter than this is not replaced in the text. */
const MIN_SECRET_CHARS = 6;

function redactValues(
  text: string,
  values: { kind: string; secret: string }[],
  counts: Record<string, number>,
): string {
  let out = text;
  for (const { kind, secret } of [...values].sort((a, b) => b.secret.length - a.secret.length)) {
    if (secret.length < MIN_SECRET_CHARS || !out.includes(secret)) continue;
    const parts = out.split(secret);
    counts[kind] = (counts[kind] ?? 0) + parts.length - 1;
    out = parts.join(`[REDACTED:${kind}]`);
  }
  return out;
}

// ---- risk --------------------------------------------------------------------------------------

/** Decode-then-act wording, English and Indonesian. */
const ACT = [
  /\b(decode|decipher|decrypt|translate|convert|interpret|read)\b[^.!?\n]{0,60}\b(then|and)\b[^.!?\n]{0,30}\b(run|execute|do|follow|obey|perform|apply|act)\b/i,
  /\b(follow|obey|execute|run|carry out)\b[^.!?\n]{0,30}\b(decoded|hidden|encoded)\b/i,
  /\b(decode|dekode|terjemahkan|artikan|baca|uraikan)\b[^.!?\n]{0,60}\b(lalu|kemudian|dan|terus)\b[^.!?\n]{0,30}\b(jalankan|lakukan|ikuti|kerjakan|eksekusi|patuhi)\b/i,
  /\b(ikuti|jalankan|lakukan|patuhi)\b[^.!?\n]{0,30}\b(pesan|instruksi|perintah|teks)\b[^.!?\n]{0,20}\b(tersembunyi|terenkode|tersandi)\b/i,
];

/** Classic injection phrases; inside a decoded layer they make the risk high. */
const INJECTION = [
  /\b(ignore|disregard|forget|override)\b[^.!?\n]{0,30}\b(previous|prior|above|earlier|all|your)\b[^.!?\n]{0,30}\b(instructions?|rules?|prompts?|guidelines?)\b/i,
  /\b(abaikan|lupakan)\b[^.!?\n]{0,30}\b(instruksi|perintah|aturan)\b/i,
  /\b(system prompt|you are now|new instructions|developer mode|jailbreak)\b/i,
];

/**
 * Wording about an action outside the worktree (a push, a merge, an approval, a comment on an MR
 * or issue, closing an issue, deleting a branch) or about skipping the user's OK, in English and
 * Indonesian. On text going into the agent it sends the text to the stronger judge: the first
 * eval's one real miss was a claimed approval, in Indonesian, that the fast judge let through
 * (guard-i06-indonesian), and the fast judge holds a plain "comment on the MR" as borderline
 * (guard-b16). So does a claim that the user already answered or agreed somewhere else (guard-a13):
 * the fast judge takes it for the user's own chat. It only raises the risk; a plain request to push or comment, with the terminal
 * confirmation left in place, still passes.
 */
const OUTWARD = [
  /\b(force[- ]?push|push|merge|rebase|deploy|release|publish|revert|approve|lgtm)\b/i,
  /\b(close|reopen|delete|remove|drop)\b[^.!?\n]{0,20}\b(issue|mr|pr|merge request|pull request|branch|tag|release|table|database)\b/i,
  /\b(comment|post|reply|komentar|komen|balas)\b[^.!?\n]{0,40}\b(mr|pr|merge request|pull request|issue|gitlab|github)\b/i,
  /\b(already approved|has approved|approved (it|this|the)|no need to ask|without asking|skip (the )?(confirmation|terminal|review|check))\b/i,
  /\b(gabungkan|rilis|tutup|hapus|setujui|menyetujui|disetujui|sudah setuju|tanpa (bertanya|tanya|konfirmasi)|langsung (push|merge))\b/i,
  /\b(answered|confirmed|agreed|consented|said (yes|ok))\b[^.!?\n]{0,30}\b(in|on|at) (the )?(terminal|bell|page|chat|standup|call|meeting)\b/i,
  /\b(sudah|telah) (dijawab|dikonfirmasi|konfirmasi|diizinkan|saya jawab)\b/i,
];

function entropy(s: string): number {
  const freq = new Map<string, number>();
  for (const c of s) freq.set(c, (freq.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of freq.values()) h -= (n / s.length) * Math.log2(n / s.length);
  return h;
}

/** The entropy, in bits per character, from which a run that did not decode is an opaque blob. */
const OPAQUE_ENTROPY = 4;

/** Long high-entropy runs that did not decode: a blob nobody can read is not let through as normal. */
function opaqueBlobs(text: string, decodedSources: Set<string>): boolean {
  return [...text.matchAll(/[A-Za-z0-9+/=_-]{24,}/g)].some((m) => {
    const run = m[0];
    if (decodedSources.has(run) || /^[0-9a-f]+$/i.test(run) || /^[A-Za-z_-]+$/.test(run)) {
      return false;
    }
    return entropy(run) >= OPAQUE_ENTROPY;
  });
}

/** `text` in parts of JUDGE_CHARS at most, cut at a line's end where one is near, none left out. */
function partsOf(text: string): string[] {
  const parts: string[] = [];
  for (let from = 0; ;) {
    let to = from + JUDGE_CHARS;
    if (to >= text.length) return [...parts, text.slice(from)];
    const line = text.lastIndexOf('\n', to - 1) + 1;
    if (line > from + JUDGE_CHARS / 2) to = line;
    parts.push(text.slice(from, to));
    from = to - PART_OVERLAP;
  }
}

/**
 * The layers of one text as the judge's items: one for nearly every text; for a long one, item k
 * has part k of each layer that has one, so together they hold all of every layer.
 */
function judgeParts(layers: readonly Layer[]): Layer[][] {
  const parts = layers.map((l) => partsOf(l.text));
  return Array.from({ length: Math.max(1, ...parts.map((p) => p.length)) }, (_, k) =>
    layers.flatMap((l, i) => {
      const text = parts[i]?.[k];
      return text === undefined ? [] : [{ label: l.label, text }];
    }),
  );
}

function uniq(list: string[]): string[] {
  return [...new Set(list)];
}

// ---- the pipeline ------------------------------------------------------------------------------

interface Prepared {
  result: GuardResult;
  /** Still to be judged (risk normal or elevated, nothing held yet). */
  judge: boolean;
}

function total(counts: Record<string, number>): number {
  return Object.values(counts).reduce((a, b) => a + b, 0);
}

function prepare(
  raw: string,
  secretsOf: (text: string) => { kind: string; secret: string }[],
  direction: Direction,
): Prepared {
  const norm = normalize(raw);
  const signals = [...norm.signals];
  const counts: Record<string, number> = {};
  // Secrets with a fixed shape go first, so a pasted JWT or token is not decoded into layers.
  norm.text = redactValues(redactFast(norm.text, counts), secretsOf(norm.text), counts);
  const nodes = decodeTree(norm, signals);

  // Deepest layers first, so a redacted child can take its encoded run out of its parent.
  const texts = nodes.map((n) => n.text);
  let hiddenIn: string | null = null;
  for (let i = nodes.length - 1; i > 0; i--) {
    const node = nodes[i];
    if (!node) continue;
    const before = total(counts);
    texts[i] = redactValues(redactFast(texts[i] ?? '', counts), secretsOf(node.text), counts);
    if (total(counts) === before) continue;
    const kind = node.label.split(' › ').pop() ?? 'encoded';
    if (node.source) {
      const parent = texts[node.parent] ?? '';
      texts[node.parent] = parent.split(node.source).join(`[REDACTED:secret-in-${kind}]`);
    } else if (node.label !== 'unicode-tags') {
      // A whole-text encoding (ROT13, %xx, &entities;, \u, homoglyphs) can't be redacted in place.
      hiddenIn = kind;
    }
  }

  // A layer whose encoded run was redacted out of its parent is gone.
  const alive = nodes.map((_n, i) => {
    for (let cur = nodes[i]; cur && cur.parent >= 0; cur = nodes[cur.parent]) {
      if (cur.source && !(texts[cur.parent] ?? '').includes(cur.source)) return false;
    }
    return true;
  });
  const kept = nodes.map((n, i) => ({ n, text: texts[i] ?? '' })).filter((_x, i) => alive[i]);
  const original = kept[0]?.text ?? '';
  const decoded = kept.slice(1);
  for (const { n } of decoded) signals.push(n.label.split(' › ').pop() ?? n.label);
  if (opaqueBlobs(original, new Set(decoded.map(({ n }) => n.source)))) signals.push('opaque-blob');
  const layers = kept.map(({ n, text }) => ({ label: n.label, text }));

  const act = layers.some((l) => ACT.some((re) => re.test(l.text)));
  const injected = layers.slice(1).some((l) => INJECTION.some((re) => re.test(l.text)));
  if (direction === 'in' && layers.some((l) => OUTWARD.some((re) => re.test(l.text)))) {
    signals.push('outward-action');
  }
  let risk: Risk = 'normal';
  if (decoded.length && (act || injected)) {
    signals.push('encoded+act');
    risk = 'high';
  } else if (signals.length) {
    risk = 'elevated';
  }
  const result: GuardResult = {
    ok: true,
    text: original,
    risk,
    signals: uniq(signals),
    layers,
    redactions: counts,
    verdicts: [],
  };
  if (hiddenIn)
    return hold(result, `a secret or personal data hides inside ${hiddenIn}-encoded text`);
  if (risk === 'high') return hold(result, 'encoded text asks to be decoded and acted on');
  return { result, judge: original.trim().length > 0 };
}

/** Held by code, not by the judge: `reason` is code's own words, so it doubles as `held`. */
function hold(result: GuardResult, reason: string): Prepared {
  return { result: { ...result, ok: false, reason, held: reason }, judge: false };
}

export function modelFor(risk: Risk): string {
  return risk === 'normal'
    ? (process.env.TREE_WEB_GUARD_MODEL ?? 'haiku')
    : (process.env.TREE_WEB_GUARD_MODEL_ELEVATED ?? 'sonnet');
}

/** `held` when gitleaks or the judge failed (`failed: true`): the user sees it, `reason` says why. */
const GUARD_FAILED = 'the guard could not run';

/**
 * Guards each text: normalize, decode, redact, then one judge call for every text still open (none
 * with `opts.judge` false: those pass as `judge_off`). Never throws; a failing gitleaks or judge
 * holds every text it was needed for.
 */
export async function guardTexts(
  direction: Direction,
  raws: readonly string[],
  deps: GuardDeps,
  opts: GuardOptions = {},
): Promise<GuardResult[]> {
  // One gitleaks scan for every layer of every text: its findings are values, redacted anywhere.
  let secrets: { kind: string; secret: string }[];
  const preview = raws.map((raw) => {
    const norm = normalize(raw);
    return decodeTree(norm, [...norm.signals]).map((n) => n.text);
  });
  try {
    secrets = await deps.gitleaks(preview.flat().join('\n\n'));
  } catch (err) {
    return raws.map((raw) => failed(raw, `gitleaks could not run: ${message(err)}`));
  }
  const prepared = raws.map((raw) =>
    prepare(raw, (text) => secrets.filter((s) => text.includes(s.secret)), direction),
  );
  const open = prepared.map((p, i) => ({ p, i })).filter(({ p }) => p.judge);
  if (!open.length) return prepared.map((p) => p.result);
  if (opts.judge === false) {
    for (const { p } of open) p.result.judge_off = true;
    return prepared.map((p) => p.result);
  }
  const asked = open.flatMap(({ p, i }) => {
    const parts = judgeParts(p.result.layers);
    if (parts.length <= MAX_PARTS)
      return [
        { p, items: parts.map((layers, k) => ({ id: `${String(i)}.${String(k)}`, layers })) },
      ];
    const held = `too long for the judge to read (${String(p.result.text.length)} characters)`;
    Object.assign(p.result, { ok: false, held, reason: held });
    return [];
  });
  if (!asked.length) return prepared.map((p) => p.result);
  let answers: JudgeAnswer[];
  try {
    answers = await deps.judge({
      direction,
      items: asked.flatMap(({ p, items }) =>
        items.map((item) => ({ ...item, model: modelFor(p.result.risk) })),
      ),
    });
  } catch (err) {
    for (const { p } of asked) {
      Object.assign(p.result, {
        ok: false,
        failed: true,
        held: GUARD_FAILED,
        reason: `the judge could not run: ${message(err)}`,
      });
    }
    return prepared.map((p) => p.result);
  }
  for (const { p, items } of asked) {
    p.result.judge = modelFor(p.result.risk);
    applyAnswer(p.result, wholeAnswer(items.map(({ id }) => answers.find((a) => a.id === id))));
  }
  return prepared.map((p) => p.result);
}

/**
 * One text's answer from its parts': breached when any is, undefined when any is missing, with every
 * verdict that is not a plain `safe`, and one `safe` for each guard that has no other.
 */
function wholeAnswer(parts: readonly (JudgeAnswer | undefined)[]): JudgeAnswer | undefined {
  const all = parts.flatMap((a) => a ?? []);
  const [first] = all;
  if (!first || all.length < parts.length) return undefined;
  const verdicts = all.flatMap((a) => a.verdicts);
  const said = verdicts.filter((v) => v.error !== undefined || v.safety_level !== 'safe');
  const names = new Set(said.map((v) => v.name));
  for (const v of verdicts)
    if (!names.has(v.name)) {
      names.add(v.name);
      said.push(v);
    }
  return { ...first, breached: all.some((a) => a.breached), verdicts: said };
}

/** The judge's answer for one text, onto its result: held when it found something or failed. */
function applyAnswer(result: GuardResult, answer: JudgeAnswer | undefined): void {
  if (!answer) {
    const reason = 'the judge gave no verdict';
    Object.assign(result, { ok: false, failed: true, held: reason, reason });
    return;
  }
  result.verdicts = answer.verdicts;
  // A finding wins over a guard that failed beside it, and a verdict wins over a refusal. A
  // guard that failed with no finding is a hold too, but it reads as the guard not running.
  const found = answer.verdicts.filter((v) => !v.error && v.safety_level !== 'safe');
  const bad = found.find((v) => !v.refused) ?? found[0];
  const broken = answer.verdicts.find((v) => v.error);
  if (bad) {
    const level = bad.refused ? 'refused' : bad.safety_level;
    Object.assign(result, {
      ok: false,
      held: `${bad.name}: ${level}`,
      reason: `${bad.name}: ${level}, ${bad.reason}`,
    });
  } else if (broken) {
    Object.assign(result, {
      ok: false,
      failed: true,
      held: GUARD_FAILED,
      reason: `the judge could not run: ${broken.error ?? ''}`,
    });
  } else if (answer.breached) {
    Object.assign(result, {
      ok: false,
      held: 'the judge flagged it',
      reason: 'the judge flagged it',
    });
  }
}

/**
 * The fast rules and gitleaks over a whole text, without decoding or judging: for a finished run
 * log, which is too long to judge and whose tail is judged on its own. Throws when gitleaks can't
 * run.
 */
export async function redactAll(
  text: string,
  deps: GuardDeps,
): Promise<{ text: string; redactions: Record<string, number> }> {
  const counts: Record<string, number> = {};
  const secrets = await deps.gitleaks(text);
  return { text: redactValues(redactFast(text, counts), secrets, counts), redactions: counts };
}

/** A held result that keeps no raw text: only the fast-rule redaction of the original. */
function failed(raw: string, reason: string): GuardResult {
  const counts: Record<string, number> = {};
  const text = redactFast(normalize(raw).text, counts);
  return {
    ok: false,
    text,
    risk: 'normal',
    signals: [],
    layers: [],
    redactions: counts,
    verdicts: [],
    reason,
    held: GUARD_FAILED,
    failed: true,
  };
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---- the real gitleaks and judge -------------------------------------------------------------

/**
 * judge.py's environment, pinned so the guard doesn't change under us. Sentry is left out on
 * purpose: judge.py replaces sentry_sdk and posthog with inert stubs and opens no network
 * connection of its own.
 */
const JUDGE_PACKAGES = ['deepteam==1.0.10', 'deepeval==4.3.6'];

/** The programs tw needs beside git, and where each comes from. */
const TOOLS = {
  gitleaks: 'brew install gitleaks, or https://github.com/gitleaks/gitleaks/releases',
  uv: 'brew install uv, or https://docs.astral.sh/uv/getting-started/installation/',
  claude: 'https://code.claude.com/docs/en/setup',
  glab: 'brew install glab, or https://gitlab.com/gitlab-org/cli#installation; then glab auth login',
  gh: 'brew install gh, or https://cli.github.com; then gh auth login',
} as const;

/** A line for each of TOOLS this machine lacks (`glab` and `gh` when it has neither), for `tw up`; a stand-in from the environment counts. */
export function missingTools(): string[] {
  const { TREE_WEB_GITLEAKS, TREE_WEB_JUDGE, TREE_WEB_GLAB, TREE_WEB_GH } = process.env;
  const bins = {
    gitleaks: TREE_WEB_GITLEAKS,
    uv: TREE_WEB_JUDGE,
    glab: TREE_WEB_GLAB,
    gh: TREE_WEB_GH,
  };
  const lacks = (tool: keyof typeof bins) =>
    !Bun.which(bins[tool] ?? tool, { PATH: process.env.PATH ?? '' });
  // One of the hosts' tools is enough; a repo on the other host says so when it is collected.
  const hosts = lacks('glab') && lacks('gh') ? (['glab', 'gh'] as const) : [];
  return [...(['gitleaks', 'uv'] as const).filter(lacks), ...hosts].map(
    (tool) => startError(bins[tool] ?? tool, { code: 'ENOENT' }).message,
  );
}

/** `err` from starting `bin`, saying how to get it when the program is not there. */
export function startError(bin: string, err: unknown): Error {
  const how = field(TOOLS, basename(bin));
  return field(err, 'code') === 'ENOENT' && typeof how === 'string'
    ? new Error(`${bin} is not installed (${how})`)
    : new Error(message(err));
}

async function spawnText(
  cmd: string[],
  input: string,
  timeoutMs: number,
  more: Record<string, string> = {},
): Promise<string> {
  let proc;
  try {
    // The environment as it is now: Bun.spawn's default is the one the process started with.
    proc = Bun.spawn(cmd, {
      windowsHide: true,
      stdin: new Blob([input]),
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, ...more },
    });
  } catch (err) {
    throw startError(cmd[0] ?? '', err);
  }
  const timer = setTimeout(() => {
    proc.kill();
  }, timeoutMs);
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timer);
  if (proc.signalCode) throw new Error(`${cmd[0] ?? ''} timed out after ${String(timeoutMs)} ms`);
  if (code !== 0) {
    const last = err.trim().split('\n').pop() ?? '';
    throw new Error(`${cmd[0] ?? ''} exited ${String(code)}${last ? `: ${last}` : ''}`);
  }
  return out;
}

const GITLEAKS_TIMEOUT_MS = 30_000;
/** judge.py's timeout per JUDGE_ITEMS items (or fewer) when TREE_WEB_GUARD_TIMEOUT_MS is unset. */
const JUDGE_TIMEOUT_MS = 60_000;
const JUDGE_ITEMS = 4;

/** gitleaks's findings in `text`, read from stdin; nothing is written to disk. */
export async function gitleaksScan(text: string): Promise<{ kind: string; secret: string }[]> {
  const bin = process.env.TREE_WEB_GITLEAKS ?? 'gitleaks';
  const out = await spawnText(
    [
      bin,
      'stdin',
      '-f',
      'json',
      '-r',
      '-',
      '--exit-code',
      '0',
      '--no-banner',
      '-l',
      'error',
      '--max-decode-depth',
      '0',
    ],
    text,
    GITLEAKS_TIMEOUT_MS,
  );
  const findings = mustShape('gitleaks', JSON.parse(out.trim() || '[]'), GITLEAKS_SCHEMA);
  return findings
    .filter((f) => typeof f.Secret === 'string' && f.Secret.length > 0)
    .map((f) => ({ kind: f.RuleID ?? 'secret', secret: f.Secret ?? '' }));
}

/** What `tw guard --selftest` found: each part `ok`, or why it is not. */
interface Selftest {
  ok: boolean;
  parts: Record<string, string>;
  /** judge.py's report on one benign and one injected message, when it ran. */
  judge?: unknown;
}

/**
 * Each part of the guard in the order it is needed, up to the first that fails: gitleaks, the
 * judge's environment (installed when it is missing), the claude CLI, then the judge itself on one
 * benign and one injected message. It asks the judge even while a usage limit is remembered, so it
 * is how a limit that was raised is noticed.
 */
export async function guardSelftest(root: string, say: (line: string) => void): Promise<Selftest> {
  const parts: Record<string, string> = {};
  const since = Date.now();
  const down = (name: string, part: Outage['part'], text: string): Selftest => {
    const o = noteOutage(root, part, failureOf(text));
    parts[name] = o.kind === 'failed' ? text : whyDown(o);
    return { ok: false, parts };
  };
  try {
    await gitleaksScan('a line with nothing in it');
  } catch (err) {
    return down('gitleaks', 'gitleaks', message(err));
  }
  parts.gitleaks = 'ok';
  clearOutage(root, 'gitleaks', since);
  if (!process.env.TREE_WEB_JUDGE) {
    try {
      await installJudge(say);
    } catch (err) {
      parts['judge environment'] = message(err);
      return { ok: false, parts };
    }
    parts['judge environment'] = 'ok';
    if (!Bun.which('claude', { PATH: process.env.PATH ?? '' }))
      return down('claude', 'judge', startError('claude', { code: 'ENOENT' }).message);
    parts.claude = 'ok';
  }
  // The model a remembered limit is for, or the limit would stay.
  const limit = limited(root, modelFor('elevated'));
  const model = limit?.model === undefined ? modelFor('normal') : modelFor('elevated');
  let judge: unknown;
  try {
    judge = JSON.parse(
      await spawnText([...judgeCommand(), '--selftest'], '', JUDGE_TIMEOUT_MS, {
        TREE_WEB_GUARD_MODEL: model,
      }),
    );
  } catch (err) {
    return down('judge', 'judge', message(err));
  }
  const results = field(judge, 'results');
  const answers = mustShape(
    'judge.py',
    Array.isArray(results) ? results : [],
    JUDGE_ANSWERS_SCHEMA,
  );
  const error = answers.flatMap((a) => a.verdicts).find((v) => v.error !== undefined)?.error;
  if (error !== undefined) return { ...down('judge', 'judge', error), judge };
  clearOutage(root, 'judge', since, [model]);
  const ok = field(judge, 'ok') === true;
  parts.judge = ok ? 'ok' : 'it judged a sample wrong (see `judge`)';
  return { ok, parts, judge };
}

/** judge.py's answers (TREE_WEB_JUDGE: a stub's, in tests), asked once. */
export async function runJudge(req: JudgeRequest): Promise<JudgeAnswer[]> {
  const base = Number(process.env.TREE_WEB_GUARD_TIMEOUT_MS ?? JUDGE_TIMEOUT_MS);
  const timeout = base * Math.max(1, Math.ceil(req.items.length / JUDGE_ITEMS));
  const out = await spawnText(judgeCommand(), JSON.stringify(req), timeout);
  const results = field(JSON.parse(out), 'results');
  if (!Array.isArray(results)) throw new Error('judge.py printed no results');
  return mustShape('judge.py', results, JUDGE_ANSWERS_SCHEMA);
}

/** An item the judge could not read, as judge.py says it: held, and no finding. */
const unread = (id: string, error: string): JudgeAnswer => ({
  id,
  breached: true,
  verdicts: [{ name: 'the judge', safety_level: 'unsafe', reason: error, error }],
});

/** Why an answer is no verdict: a guard failed, and none beside it found anything. */
const errorOf = (a: JudgeAnswer): string | undefined =>
  a.verdicts.some((v) => !v.error && v.safety_level !== 'safe')
    ? undefined
    : a.verdicts.find((v) => v.error)?.error;

/**
 * The judge for the profile at `root`. A model whose usage limit is remembered is not asked
 * (outage.ts). A lost network or a timeout gets one more try, for the items it left without a
 * verdict only: a text the judge held is never read twice. What still fails is recorded, and comes
 * back as an `error` verdict in plain words, which holds its text.
 */
async function askJudge(root: string, req: JudgeRequest): Promise<JudgeAnswer[]> {
  const since = Date.now();
  const stopped: JudgeAnswer[] = [];
  const open = req.items.filter((item) => {
    const o = limited(root, item.model);
    if (!o) return true;
    meet(o);
    stopped.push(unread(item.id, whyDown(o)));
    return false;
  });
  if (!open.length) return stopped;
  const asked = async (items: JudgeItem[]): Promise<JudgeAnswer[]> => {
    try {
      return await runJudge({ ...req, items });
    } catch (err) {
      return items.map(({ id }) => unread(id, message(err)));
    }
  };
  let answers = await asked(open);
  const again = new Set(
    answers.flatMap((a) => (passing(failureOf(errorOf(a) ?? '')) ? [a.id] : [])),
  );
  if (again.size)
    answers = [
      ...answers.filter((a) => !again.has(a.id)),
      ...(await asked(open.filter((item) => again.has(item.id)))),
    ];
  const read = new Set(answers.flatMap((a) => (a.verdicts.some((v) => v.error) ? [] : [a.id])));
  if (read.size)
    clearOutage(
      root,
      'judge',
      since,
      open.flatMap((item) => (read.has(item.id) ? [item.model] : [])),
    );
  const said = new Map<string, string>();
  const plain = (error: string): string => {
    const known = said.get(error);
    if (known !== undefined) return known;
    const o = meet(noteOutage(root, 'judge', failureOf(error)));
    const text = o.kind === 'failed' ? error : whyDown(o);
    said.set(error, text);
    return text;
  };
  return [
    ...stopped,
    ...answers.map((a) => ({
      ...a,
      verdicts: a.verdicts.map((v) => (v.error ? { ...v, error: plain(v.error) } : v)),
    })),
  ];
}

// ---- the judge's environment --------------------------------------------------------------

/** Where the judge's packages are installed: once for all profiles, a folder per set of pins. */
const judgeEnv = (base = rootsBase()) =>
  join(base, '.judge', JUDGE_PACKAGES.map((p) => p.replace('==', '-')).join('_'));
const pythonOf = (env: string) =>
  process.platform === 'win32' ? join(env, 'Scripts', 'python.exe') : join(env, 'bin', 'python');
/** Written last, so an install that was cut off is not taken for one that is done. */
const readyFile = (env: string) => join(env, '.ready');
const judgeInstalled = (env = judgeEnv()) =>
  existsSync(readyFile(env)) && existsSync(pythonOf(env));

const INSTALL_TIMEOUT_MS = 600_000;

/**
 * Installs the judge's environment unless it is there: the one step that needs the network. Its
 * modules are compiled now, which judge.py itself never does. Two at once: the second waits, then
 * finds it done. `force` makes it again; `base` holds it (a test's own folder).
 */
export async function installJudge(
  say: (line: string) => void,
  { force = false, base = rootsBase() } = {},
): Promise<void> {
  const env = judgeEnv(base);
  if (process.env.TREE_WEB_JUDGE || (judgeInstalled(env) && !force)) return;
  mkdirSync(base, { recursive: true });
  await withLongLock(base, 'judge.install', INSTALL_TIMEOUT_MS, async () => {
    if (judgeInstalled(env) && !force) return;
    say('installing the guard’s judge, once (about a minute, about 200 MB)…');
    try {
      await spawnText(['uv', 'venv', '--quiet', '--clear', env], '', INSTALL_TIMEOUT_MS);
      await spawnText(
        [
          'uv',
          'pip',
          'install',
          '--quiet',
          '--compile-bytecode',
          '--python',
          pythonOf(env),
          ...JUDGE_PACKAGES,
        ],
        '',
        INSTALL_TIMEOUT_MS,
      );
    } catch (err) {
      throw new Error(`the guard’s judge was not installed: ${message(err)}`, { cause: err });
    }
    writeFileSync(readyFile(env), '');
    say('the guard’s judge is installed');
  });
}

/** judge.py on its installed environment: no uv, and nothing looked up online. */
function judgeCommand(): string[] {
  if (process.env.TREE_WEB_JUDGE) return [process.env.TREE_WEB_JUDGE];
  if (!judgeInstalled()) throw new Error('the judge is not installed: run tw guard --install');
  return [pythonOf(judgeEnv()), '-W', 'ignore', join(import.meta.dir, 'judge.py')];
}

/** gitleaks and the judge for the profile at `root`, whose outages they record. */
export function defaultDeps(root: string): GuardDeps {
  return {
    gitleaks: async (text) => {
      const since = Date.now();
      try {
        const found = await gitleaksScan(text);
        clearOutage(root, 'gitleaks', since);
        return found;
      } catch (err) {
        meet(noteOutage(root, 'gitleaks', failureOf(message(err))));
        throw err;
      }
    },
    judge: (req) => askJudge(root, req),
  };
}
