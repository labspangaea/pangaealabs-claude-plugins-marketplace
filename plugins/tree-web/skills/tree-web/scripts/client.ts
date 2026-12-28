/**
 * What the two browser views share, bundled into each by Bun.build: page.ts (the host's page)
 * and phone.ts (a paired phone's own view). h() and fill(), the links and images of server HTML
 * (new tabs; only the session's own images load), the JSON fetch, the server's records both read
 * (what waits on the user, an approval with its pinned copies, the passkey's options), an
 * approval's pinned copies drawn as folds, and the passkey calls.
 * Browser code only, type-checked with page.ts (tsconfig.page.json); tw.ts's own types can't be
 * imported: it is Bun code. What the server sends is checked against its type where it enters
 * (`call` with a guard from narrow.ts), never cast to it.
 */
import { MS_PER_SECOND, PAGE_META, SECONDS_PER_MINUTE } from './wire';
import {
  arrayOf,
  either,
  field,
  isBoolean,
  isKeyOf,
  isLiteral,
  isNumber,
  isShape,
  isString,
  opt,
  type Guard,
} from './narrow';

// ---- elements -----------------------------------------------------------------------------------

/** h()'s children: the empty ones are skipped, strings become text nodes; one level of arrays. */
export type Kid = Node | string | null | undefined | false;
export type Kids = (Kid | readonly Kid[])[];
/** h()'s `on<event>` attributes, each given its event with the element as `currentTarget`. */
type AttrHandlers<E extends HTMLElement> = {
  [T in keyof HTMLElementEventMap as `on${T}`]?: (
    e: HTMLElementEventMap[T] & { currentTarget: E },
  ) => unknown;
};
/** h()'s attributes: `class`, `on<event>` handlers, the rest set as attributes (true: present). */
export type Attrs<E extends HTMLElement = HTMLElement> = AttrHandlers<E> & {
  [attr: string]: unknown;
};

/** Children without the empty ones (append would write "null"); strings become text nodes. */
export const kidsOf = (kids: Kids) =>
  kids.flat().filter((k): k is Node | string => k !== null && k !== undefined && k !== false);

/** An element; strings become text nodes, so nothing here is ever parsed as HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs<HTMLElementTagNameMap[K]> = {},
  ...kids: Kids
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = String(value);
    else if (key.startsWith('on')) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- typeof proves a function; its parameters can't be checked at run time (Attrs types each on<event> as its listener)
      if (typeof value === 'function') node.addEventListener(key.slice(2), value as EventListener);
    } else node.setAttribute(key, value === true ? '' : String(value));
  }
  node.append(...kidsOf(kids));
  return node;
}
/** Replaces a node's children, skipping the empty ones. */
export const fill = (node: ParentNode, ...kids: Kids) => node.replaceChildren(...kidsOf(kids));

/** Only http(s) URLs become links. */
export function safeHttp(url: string | null) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

/** The links of parsed server HTML open in a new tab, without an opener or a referrer (`#` ones stay). */
export function newTabLinks(root: ParentNode) {
  for (const a of root.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    if ((a.getAttribute('href') ?? '').startsWith('#')) continue;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  }
  return root;
}

/**
 * The images of server HTML parsed in an inert template (tw.ts's `markdownHtml`), before anything
 * loads: only session `s`'s own load (same origin, named by their content: an issue's upload that
 * collect fetched through glab, or a `tw shot`), each a link to its full size. Any other image is
 * a link that names its host (its alt text could name another), or only text inside a link, so no
 * link nests in another and the view makes no outside request.
 */
export function ownImagesOnly(root: ParentNode, s: string | null) {
  const own = new RegExp(
    `^/api/s/${s ? s.replace(/[^a-z0-9-]/g, '') : '-'}/asset/[a-z2-7]{52}\\.(?:png|jpg|gif|webp)$`,
  );
  for (const img of root.querySelectorAll('img')) {
    const raw = img.getAttribute('src') ?? '';
    const alt = img.getAttribute('alt') || 'image';
    if (own.test(raw)) {
      img.replaceWith(
        h(
          'a',
          {
            class: 'img-own',
            href: raw,
            target: '_blank',
            rel: 'noopener',
            title: `${alt}: open full size`,
          },
          h('img', { src: raw, alt, loading: 'lazy', decoding: 'async' }),
        ),
      );
      continue;
    }
    const src = img.closest('a') ? null : safeHttp(raw);
    if (src) {
      img.replaceWith(
        h(
          'a',
          { class: 'img-link', href: src, target: '_blank', rel: 'noopener noreferrer' },
          `image: ${alt} ↗`,
        ),
        ' ',
        h('span', { class: 'link-host' }, `(${new URL(src).host})`),
      );
    } else img.replaceWith(h('span', { class: 'img-link' }, `[image: ${alt}]`));
  }
  return root;
}

export const pad2 = (n: number) => String(n).padStart(2, '0');
/** m:ss until `iso`, 0:00 once past: an approval's or a pairing code's expiry. */
export function remaining(iso: string) {
  const s = Math.max(0, Math.floor((Date.parse(iso) - Date.now()) / MS_PER_SECOND));
  return `${Math.floor(s / SECONDS_PER_MINUTE)}:${pad2(s % SECONDS_PER_MINUTE)}`;
}

// ---- the API ------------------------------------------------------------------------------------

/** A non-2xx answer: its status, the server's `error` as the message, and its whole body. */
export class HttpError extends Error {
  declare status: number;
  /** The answer's JSON (null when it had none): a ✗ save's 502 names its run there. */
  declare body: unknown;
  constructor(status: number, message: string, body: unknown = null) {
    super(message);
    this.status = status;
    this.body = body;
  }
}
/** The page's token, which every request of it carries; '' on a phone, which its cookie names. */
const PAGE_TOKEN =
  document.querySelector<HTMLMetaElement>(`meta[name="${PAGE_META.TOKEN}"]`)?.content ?? '';
/**
 * A JSON request, never from the cache: its body once `guard` holds. A failed request, or a body not
 * in the route's shape, is an HttpError (with the server's `error`, or `HTTP <status>`), which
 * callers handle alike.
 */
export async function call<T>(url: string, guard: Guard<T>, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (PAGE_TOKEN) headers.set('X-Tree-Web-Token', PAGE_TOKEN);
  const res = await fetch(url, { cache: 'no-store', ...init, headers });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const error = field(body, 'error');
    throw new HttpError(res.status, typeof error === 'string' ? error : `HTTP ${res.status}`, body);
  }
  if (!guard(body)) throw new HttpError(res.status, `${url}: the answer is not in its shape`);
  return body;
}

/** A same-origin JSON POST (the browser adds the Origin the server requires). */
export const post = <T>(url: string, guard: Guard<T>, body: unknown) =>
  call(url, guard, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

/** A paired device, as it named itself when it paired (tw.ts `DeviceRef`): on an answer, a decision, a passkey. */
export interface DeviceRef {
  id: string;
  name: string;
}

/** What waits on the user (GET pending `items`): an approval, or an open ❓. */
export interface PendingApproval {
  kind: 'approval';
  ask: string;
  action: string;
  title: string;
  expires: string;
}
export interface PendingDecision {
  kind: 'decision';
  /** `<window>/<n>-<name>.tree.json`. */
  pane: string;
  window: string;
  name: string;
  title: string;
  q: string;
  level: string;
  text: string;
  context?: string;
  priority: 'high' | 'normal' | 'low';
  options: { id: string; label: string; recommended?: true }[];
  /** How the asking nodes are drawn, one text per node. */
  lines: string[];
  /**
   * Answered in words: `waiting_on_guard` until that is checked (`other` names the guard `run` that
   * has the text), then `waiting_on_claude` until Claude has answered it.
   */
  state: 'open' | 'waiting_on_guard' | 'waiting_on_claude';
  other?: { id: string; text?: string; run?: string; ts: string };
}
export type PendingItem = PendingApproval | PendingDecision;
/** GET /api/s/:s/pending; `next`: when the first approval expires (ms). */
export interface PendingList {
  items: PendingItem[];
  count: number;
  next?: number;
}

/** POST event: a page line (a device may post only a decision with an `option`). */
export interface EventBody {
  kind: 'text' | 'run' | 'decision' | 'again';
  text?: string;
  quote?: { pane: string; node: string };
  step?: string;
  /** `again`: the expired approval. */
  ask?: string;
  pane?: string;
  q?: string;
  option?: string;
  other?: string;
}

/** GET /api/s/:s/asks/:id: an approval request, without its challenge and signature. */
export interface AskView {
  id: string;
  /** What approving it as shown here signs: POST asks/:id/challenge takes it back. */
  shown: string;
  action: string;
  title: string;
  /** What will happen, in markdown, and as the server rendered it. */
  detail: string;
  detail_html: string;
  created: string;
  expires: string;
  state: 'pending' | 'approved' | 'declined' | 'expired' | 'cancelled';
  credential?: string;
  answered_at?: string;
  by?: 'page' | 'terminal';
  /** The paired device that answered it, when one did. */
  device?: DeviceRef;
  /** Whether the caller (this page, or this device) has its own passkey set up. */
  passkey: boolean;
  /** Whether the page may offer Ask again: it expired, and nobody pressed it yet. */
  again: boolean;
  /** The pinned copies it covers, as they are now. */
  pins?: AskPin[];
}
/** A pinned copy of an approval as it is now: its HTML as the server rendered it (`matches`: still as asked). */
export interface AskPin {
  pane: string;
  sha256: string;
  matches: boolean;
  html: string;
}
/** POST asks/:id/challenge: the options for navigator.credentials.get. */
export interface AskChallenge {
  challenge: string;
  rpId: string;
  allowCredentials: { type: 'public-key'; id: string }[];
  userVerification: UserVerificationRequirement;
  timeout: number;
}
export interface Assertion {
  id: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}
export type AskAnswer = { answer: 'approve'; assertion: Assertion } | { answer: 'decline' };
/** GET passkey, and POST passkey/register's answer: the caller's own passkey. */
export interface PasskeyStatus {
  registered: boolean;
  created?: string;
}
/** POST passkey/challenge: the options for navigator.credentials.create. */
export interface PasskeyOptions {
  challenge: string;
  rp: { id: string; name: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: { type: 'public-key'; alg: number }[];
  authenticatorSelection: AuthenticatorSelectionCriteria;
  attestation: AttestationConveyancePreference;
  timeout: number;
}
export interface PasskeyRegistration {
  challenge: string;
  id: string;
  clientDataJSON: string;
  authenticatorData: string;
  spki: string;
  alg: number;
}

// ---- the checks of those records, where they enter --------------------------------------------

export const isDeviceRef = isShape<DeviceRef>({ id: isString, name: isString });
const isPendingItem = either(
  isShape<PendingApproval>({
    kind: isLiteral('approval'),
    ask: isString,
    action: isString,
    title: isString,
    expires: isString,
  }),
  isShape<PendingDecision>({
    kind: isLiteral('decision'),
    pane: isString,
    window: isString,
    name: isString,
    title: isString,
    q: isString,
    level: isString,
    text: isString,
    context: opt(isString),
    priority: isKeyOf<PendingDecision['priority']>({ high: true, normal: true, low: true }),
    options: arrayOf(
      isShape<PendingDecision['options'][number]>({
        id: isString,
        label: isString,
        recommended: opt(isLiteral(true)),
      }),
    ),
    lines: arrayOf(isString),
    state: isKeyOf<PendingDecision['state']>({
      open: true,
      waiting_on_guard: true,
      waiting_on_claude: true,
    }),
    other: opt(
      isShape<NonNullable<PendingDecision['other']>>({
        id: isString,
        text: opt(isString),
        run: opt(isString),
        ts: isString,
      }),
    ),
  }),
);
export const isPendingList = isShape<PendingList>({
  items: arrayOf(isPendingItem),
  count: isNumber,
  next: opt(isNumber),
});
const isAskState = isKeyOf<AskView['state']>({
  pending: true,
  approved: true,
  declined: true,
  expired: true,
  cancelled: true,
});
export const isAskView = isShape<AskView>({
  id: isString,
  shown: isString,
  action: isString,
  title: isString,
  detail: isString,
  detail_html: isString,
  created: isString,
  expires: isString,
  state: isAskState,
  credential: opt(isString),
  answered_at: opt(isString),
  by: opt(isKeyOf<NonNullable<AskView['by']>>({ page: true, terminal: true })),
  device: opt(isDeviceRef),
  passkey: isBoolean,
  again: isBoolean,
  pins: opt(
    arrayOf(
      isShape<AskPin>({ pane: isString, sha256: isString, matches: isBoolean, html: isString }),
    ),
  ),
});
/** POST asks/:id/answer's answer. */
export const isAnswered = isShape<{ ask: string; state: AskView['state'] }>({
  ask: isString,
  state: isAskState,
});
const isPublicKey = isLiteral('public-key');
const isUserVerification = isKeyOf<UserVerificationRequirement>({
  required: true,
  preferred: true,
  discouraged: true,
});
export const isAskChallenge = isShape<AskChallenge>({
  challenge: isString,
  rpId: isString,
  allowCredentials: arrayOf(
    isShape<AskChallenge['allowCredentials'][number]>({ type: isPublicKey, id: isString }),
  ),
  userVerification: isUserVerification,
  timeout: isNumber,
});
export const isPasskeyStatus = isShape<PasskeyStatus>({
  registered: isBoolean,
  created: opt(isString),
});
export const isPasskeyOptions = isShape<PasskeyOptions>({
  challenge: isString,
  rp: isShape<PasskeyOptions['rp']>({ id: isString, name: isString }),
  user: isShape<PasskeyOptions['user']>({ id: isString, name: isString, displayName: isString }),
  pubKeyCredParams: arrayOf(
    isShape<PasskeyOptions['pubKeyCredParams'][number]>({ type: isPublicKey, alg: isNumber }),
  ),
  authenticatorSelection: isShape<AuthenticatorSelectionCriteria>({
    authenticatorAttachment: opt(
      isKeyOf<AuthenticatorAttachment>({ 'cross-platform': true, platform: true }),
    ),
    requireResidentKey: opt(isBoolean),
    residentKey: opt(
      isKeyOf<ResidentKeyRequirement>({ discouraged: true, preferred: true, required: true }),
    ),
    userVerification: opt(isUserVerification),
  }),
  attestation: isKeyOf<AttestationConveyancePreference>({
    direct: true,
    enterprise: true,
    indirect: true,
    none: true,
  }),
  timeout: isNumber,
});

// ---- an approval's pinned copies ----------------------------------------------------------------

const PIN_SHOW = 'Show what will be posted';
const PIN_HIDE = 'Hide what will be posted';
let pinWarnIds = 0;

/** An approval's text, and which pinned copies are still as asked: a card is drawn again when this changes. */
export const askSig = (a: AskView | null | undefined) =>
  `${a?.shown ?? ''}:${(a?.pins ?? []).map((p) => Number(p.matches)).join('')}`;

/**
 * What an approval would post (❓8), the same on the page's card and on a phone's: one fold
 * per pinned copy, closed until opened, its pane named. `body` parses a copy's server HTML (tw.ts's
 * markdownHtml) as its view parses any; `was`, the card drawn before, keeps open the folds that were.
 * A copy no longer as asked says so on its fold, closed or open: the approval can't count then (the
 * server refuses it, 409, and `tw ask` calls it invalid). `warns` names those lines, for Approve's
 * aria-describedby ('' while every copy is as asked).
 */
export function pinFolds(
  pins: readonly AskPin[],
  body: (html: string) => Node,
  was?: ParentNode | null,
) {
  const open = new Set(
    [...(was?.querySelectorAll<HTMLDetailsElement>('details.pin[open]') ?? [])].map(
      (d) => d.dataset.pane,
    ),
  );
  const warns: string[] = [];
  const folds = pins.map((p) => {
    const label = h('span', { class: 'pin-l' }, open.has(p.pane) ? PIN_HIDE : PIN_SHOW);
    const warn = p.matches
      ? null
      : h(
          'span',
          { class: 'pin-x', id: `pin-x-${String(++pinWarnIds)}` },
          'Changed since it was asked: this approval can’t count.',
        );
    if (warn) warns.push(warn.id);
    return h(
      'details',
      {
        class: 'pin',
        'data-pane': p.pane,
        'data-changed': !p.matches,
        open: open.has(p.pane),
        ontoggle: (e) => (label.textContent = e.currentTarget.open ? PIN_HIDE : PIN_SHOW),
      },
      h('summary', {}, label, h('code', { class: 'pin-n' }, p.pane), warn),
      h('div', { class: 'md' }, body(p.html)),
    );
  });
  return { folds, warns: warns.join(' ') };
}

// ---- passkeys -----------------------------------------------------------------------------------

/** What navigator.credentials gave when it was not a passkey (a browser that answers with none). */
const NO_PASSKEY = 'The browser gave no passkey. Try again.';

/** base64url ↔ bytes, for WebAuthn's buffers. */
const fromB64u = (s: string) =>
  Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const toB64u = (buf: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** Makes the passkey the server's options describe (Touch ID, Face ID, a fingerprint): its registration. */
export async function createPasskey(o: PasskeyOptions): Promise<PasskeyRegistration> {
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: fromB64u(o.challenge),
      rp: o.rp,
      user: { ...o.user, id: fromB64u(o.user.id) },
      pubKeyCredParams: o.pubKeyCredParams,
      authenticatorSelection: o.authenticatorSelection,
      attestation: o.attestation,
      timeout: o.timeout,
    },
  });
  if (!(
    cred instanceof PublicKeyCredential && cred.response instanceof AuthenticatorAttestationResponse
  ))
    throw new Error(NO_PASSKEY);
  return {
    challenge: o.challenge,
    id: cred.id,
    clientDataJSON: toB64u(cred.response.clientDataJSON),
    authenticatorData: toB64u(cred.response.getAuthenticatorData()),
    spki: toB64u(cred.response.getPublicKey()!),
    alg: cred.response.getPublicKeyAlgorithm(),
  };
}

/** Signs one approval's challenge with the caller's own passkey: what POST asks/:id/answer checks. */
export async function signWithPasskey(o: AskChallenge): Promise<Assertion> {
  const got = await navigator.credentials.get({
    publicKey: {
      challenge: fromB64u(o.challenge),
      rpId: o.rpId,
      allowCredentials: o.allowCredentials.map((c) => ({ type: c.type, id: fromB64u(c.id) })),
      userVerification: o.userVerification,
      timeout: o.timeout,
    },
  });
  if (!(
    got instanceof PublicKeyCredential && got.response instanceof AuthenticatorAssertionResponse
  ))
    throw new Error(NO_PASSKEY);
  return {
    id: got.id,
    clientDataJSON: toB64u(got.response.clientDataJSON),
    authenticatorData: toB64u(got.response.authenticatorData),
    signature: toB64u(got.response.signature),
  };
}
