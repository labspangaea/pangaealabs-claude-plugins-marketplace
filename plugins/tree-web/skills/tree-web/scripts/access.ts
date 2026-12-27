/**
 * Who gets into the page's server. A client that can't read the state root gets nothing but the
 * page below, which says what to run: any program on this computer reaches localhost, another
 * account's, a container's and a sandboxed command included.
 *
 *   - The page's token, `<root>/.token` (0600), goes with every request of the page. It is no
 *     cookie: a cookie ignores the port, so any other server on localhost that the browser opens
 *     would get it. The page keeps it in localStorage, which belongs to this port's origin alone.
 *   - `tw up` prints a link, good once and for LINK_MINUTES, with a code in its fragment (which no
 *     server ever sees). `/enter` trades the code for the token. Only the code's hash is on disk,
 *     and a new link leaves the earlier ones good, so an agent's `tw up` never spends the user's.
 *   - What the browser loads without a header (`/page.js`, an image) takes a cookie, `subCookie`: a
 *     value made from the token that opens those reads alone (the event stream needs a key more).
 *   - `tw up`, `down` and `pair` tell this root's server from any other by `proof`: the server
 *     answers a random number with it, so the token never goes to a stranger on the port.
 *
 * What it can't stop: a process that reads this user's files reads the token too.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Joi from './vendor/joi';
import { withLock } from './lock';
import { TEXT, shaped } from './shape';
import { MS_PER_MINUTE } from './wire';

const OWNER_ONLY = 0o600;
const OWNER_ONLY_DIR = 0o700;
/** A random secret: SECRET_BYTES bytes as base64url. */
const SECRET = /^[\w-]{43}$/;
const SECRET_BYTES = 32;
export const LINK_MINUTES = 30;
const LINKS_LOCK = '.links';

export const ENTER_PATH = '/enter';
/** Where the page's token is kept in the browser. */
const STORAGE_KEY = 'tree-web:token';
/** What a request without access is told. */
export const NOT_LET_IN =
  'this browser has no access: run tw up in the terminal and open the link it prints';

export const newSecret = (): string => randomBytes(SECRET_BYTES).toString('base64url');
const sha256 = (text: string) => createHash('sha256').update(text).digest();

/** Two secrets compared in constant time, whatever their lengths. */
export const sameSecret = (a: string, b: string): boolean => timingSafeEqual(sha256(a), sha256(b));

/** Makes the state root, or an existing one, readable by its owner only. */
export function privateRoot(root: string): void {
  mkdirSync(root, { recursive: true, mode: OWNER_ONLY_DIR });
  chmodSync(root, OWNER_ONLY_DIR);
}

const tokenFile = (root: string) => join(root, '.token');

/** The page's token, or null: none yet, or one of an older version, which any program could read. */
function readToken(root: string): string | null {
  const file = tokenFile(root);
  const token = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  return SECRET.test(token) ? token : null;
}

/** The page's token, made when there is none: kept, so an open page outlives a restart. */
export function pageToken(root: string): string {
  const kept = readToken(root);
  if (kept) return kept;
  const token = newSecret();
  writeFileSync(tokenFile(root), token, { mode: OWNER_ONLY });
  return token;
}

const mac = (token: string, what: string) =>
  createHmac('sha256', token).update(what).digest('base64url');
/** What a server with `token` answers to the random number `n`. */
export const proofOf = (token: string, n: string): string => mac(token, `health:${n}`);
/** Whether `proof` is what the server of `root` answers to `n`. */
export function isProof(root: string, n: string, proof: unknown): boolean {
  const token = readToken(root);
  return token !== null && typeof proof === 'string' && sameSecret(proof, proofOf(token, n));
}

/**
 * The cookie of what the page loads without a header, per port, since a cookie ignores the port; and
 * `events`, the key the event stream's URL needs beside it.
 */
export const subCookie = (token: string, port: number) => ({
  name: `tw_sub_${String(port)}`,
  value: mac(token, 'subresource'),
  events: mac(token, 'events'),
});

// ---- the links that let a browser in --------------------------------------------------------

/** `<root>/links.json`: the links not used yet, as their codes' hashes. */
interface Link {
  code_sha256: string;
  expires: string;
}
const LINK_SCHEMA = Joi.object<Link>({ code_sha256: TEXT.required(), expires: TEXT.required() });

/** Changes the live links under their lock. */
function changeLinks<T>(root: string, now: number, change: (live: Link[]) => [Link[], T]): T {
  return withLock(root, LINKS_LOCK, () => {
    const file = join(root, 'links.json');
    let read: unknown = [];
    try {
      read = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      // None yet.
    }
    const live = (Array.isArray(read) ? read : [])
      .flatMap((l: unknown) => shaped(l, LINK_SCHEMA) ?? [])
      .filter((l) => Date.parse(l.expires) > now);
    const [next, out] = change(live);
    writeFileSync(file, JSON.stringify(next), { mode: OWNER_ONLY });
    return out;
  });
}

const hashOf = (code: string) => sha256(code).toString('hex');

/** A link that lets one browser in, once; `now` for tests. */
export function newLink(root: string, port: number, now = Date.now()): string {
  const code = newSecret();
  const expires = new Date(now + LINK_MINUTES * MS_PER_MINUTE).toISOString();
  changeLinks(root, now, (live) => [[...live, { code_sha256: hashOf(code), expires }], null]);
  return `http://localhost:${String(port)}${ENTER_PATH}#${code}`;
}

/** Uses up the link with `code`: whether it was live. */
export function redeemLink(root: string, code: string, now = Date.now()): boolean {
  if (!SECRET.test(code)) return false;
  const hash = hashOf(code);
  return changeLinks(root, now, (live) => {
    const left = live.filter((l) => !sameSecret(l.code_sha256, hash));
    return [left, left.length < live.length];
  });
}

// ---- the page without access, and what a page may load -----------------------------------------

/**
 * Trades the link's code for the token and keeps it, then opens the page with it: written into this
 * document, since a navigation can't carry the token. Without a token that works it says what to run.
 */
const ENTER_JS = `(async () => {
  const KEY = '${STORAGE_KEY}';
  const at = location;
  const linked = at.pathname === '${ENTER_PATH}';
  const code = linked ? at.hash.slice(1) : '';
  if (linked) history.replaceState(null, '', '/' + at.search);
  let token = null;
  try { token = localStorage.getItem(KEY); } catch {}
  if (!token && at.hostname === '127.0.0.1') {
    at.replace('http://localhost:' + at.port + (linked ? '${ENTER_PATH}' : '/') + at.search + (code && '#' + code));
    return;
  }
  let why = '';
  try {
    if (code) {
      const r = await fetch('${ENTER_PATH}', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      if (r.ok) {
        token = (await r.json()).token;
        try { localStorage.setItem(KEY, token); } catch {}
      } else why = 'That link was used already, or it expired.';
    }
    if (token) {
      const r = await fetch('/' + at.search, { headers: { 'X-Tree-Web-Token': token } });
      if (r.ok) {
        const html = await r.text();
        document.open();
        document.write(html);
        document.close();
        return;
      }
      why ||= 'The access this browser had is no longer good.';
    }
  } catch {
    why = 'The server is not answering.';
  }
  document.getElementById('why').textContent = why;
  document.querySelector('main').hidden = false;
})();`;

export const ENTER_HTML = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>tree web: no access</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M4 1.5v13M4 7.5h8M4 14h8' fill='none' stroke='%2300646a' stroke-width='2'/%3E%3C/svg%3E">
<style>
body { margin: 0; background: oklch(0.995 0 0); color: oklch(0.352 0.015 200); font: 1rem/1.5 ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; }
main { max-width: 34rem; margin: 18vh auto 0; padding: 0 1.5rem; }
h1 { margin: 0 0 0.75rem; font-size: 1.3rem; color: oklch(0.215 0.017 200); }
p { margin: 0 0 0.75rem; }
pre { margin: 0 0 0.75rem; padding: 0.75rem 1rem; background: oklch(0.971 0.004 200); border: 1px solid oklch(0.895 0.008 200); color: oklch(0.215 0.017 200); font: 0.875rem/1.5 ui-monospace, 'SF Mono', Menlo, Consolas, monospace; }
.note { color: oklch(0.522 0.016 200); font-size: 0.875rem; }
</style>
<main hidden>
<h1>This browser has no access yet</h1>
<p id="why"></p>
<p>Run this in the terminal, or ask Claude to, and open the link it prints:</p>
<pre>tw up</pre>
<p class="note">The link works once, for ${String(LINK_MINUTES)} minutes. After that this browser stays let in, also when the server restarts.</p>
</main>
<noscript>tree web needs JavaScript.</noscript>
<script>${ENTER_JS}</script>
`;

/**
 * What an HTML page of the server may load: its own files, inline styles, data: images (the QR
 * codes), and of the inline scripts only `script`.
 */
export const csp = (script = ''): string =>
  [
    "default-src 'none'",
    `script-src 'self'${script && ` 'sha256-${sha256(script).toString('base64')}'`}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
/** The page is written into ENTER_HTML's document, so this policy is the page's too. */
export const ENTER_CSP = csp(ENTER_JS);
