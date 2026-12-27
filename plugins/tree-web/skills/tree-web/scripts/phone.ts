/**
 * A paired phone's own view. tw.ts serves phone.html at / on the LAN listener to a paired
 * device and bundles this file at /phone.js; the host's page is never served there. It shows the
 * bell across the open sessions and nothing else: each approval with what it would post (its
 * pinned copies, each folded under "Show what will be posted", ❓7), Approve (this phone's own
 * passkey: Face ID or a fingerprint) and Decline, and each open ❓ with its options, picked and
 * then Decide. No messages, runs or windows: `MAY` lets a device post nothing more, and `MAY_READ`
 * read nothing more than this view's requests (an image only while an open approval's pinned copy
 * shows it). It is live while open, through /events (no push notifications).
 *
 * States: loading; nothing waiting; items waiting; no passkey yet (the setup card, which a phone
 * shows until it has one); an approval asked before this phone had its passkey (it can't be
 * approved here: the server says 409 on purpose, as `tw ask` would call that approval invalid);
 * not paired any more (401: revoked, or paired again elsewhere); offline or reconnecting (a
 * banner; the cards stay, their buttons off while offline).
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
  isPasskeyOptions,
  isPasskeyStatus,
  isPendingList,
  newTabLinks,
  ownImagesOnly,
  pinFolds,
  post,
  askSig,
  remaining,
  signWithPasskey,
  type AskChallenge,
  type AskView,
  type PasskeyOptions,
  type PasskeyStatus,
  type PendingApproval,
  type PendingDecision,
  type PendingItem,
  type PendingList,
} from './client';
import {
  arrayOf,
  field,
  isBoolean,
  isNumber,
  isObject,
  isShape,
  isString,
  opt,
  type Guard,
} from './narrow';
import { ASK_STATE, HTTP, MS_PER_SECOND, isQuestionsPane } from './wire';

/** GET /api/sessions, all a paired device gets of it (tw.ts's `bellSessions`). */
interface Session {
  id: string;
  /** What waits on the user there (the bell's count). */
  pending: number;
  /** No agent watches it: an answer waits. */
  unwatched?: boolean;
  /** The guard can't run: what is blocked and until when, and why. */
  blocked?: { title: string; why: string };
}
/** One thing waiting, in one session; an approval with its request (GET asks/:id). */
interface Item {
  key: string;
  s: string;
  it: PendingItem;
  ask: AskView | null;
}
/** An approval waiting (`kind: 'approval'`). */
type ApprovalItem = Item & { it: PendingApproval };
const isApprovalItem = (x: Item): x is ApprovalItem => x.it.kind === 'approval';
/** A card on screen and what the user did with it. */
interface Card {
  el: HTMLLIElement;
  item: Item;
  /** What was drawn last: an approval's actions (ok, nokey, predates, expired) and which pinned copies are as asked. */
  sig: string;
  busy: boolean;
  /** Answered here: the card stays until this time (ms), saying how it was answered. */
  doneUntil: number;
  /** The server refused Approve: the approval was asked before this phone's passkey (409). */
  late: boolean;
}
type Conn = 'connecting' | 'live' | 'reconnecting' | 'offline' | 'unpaired';
/** Why Approve can or can't sign an approval on this phone. */
type ApprovalCan = 'ok' | 'nokey' | 'predates' | 'expired';

const $ = (sel: string) => document.querySelector<HTMLElement>(sel)!;
const enc = encodeURIComponent;
const sPath = (s: string) => `/api/s/${enc(s)}`;
const isSession = isShape<Session>({
  id: isString,
  pending: isNumber,
  unwatched: opt(isBoolean),
  blocked: opt(isShape<{ title: string; why: string }>({ title: isString, why: isString })),
});
/** POST event's answer, as far as a card reads it (a decide run that failed says `ok: false`). */
const isEventAnswer = isShape<{ ok?: boolean }>({ ok: opt(isBoolean) });

const SILENCE_MS = 12_000; // no event for this long (the server pings every 5 s): the stream is gone
const DONE_MS = 1600; // an answered card stays this long, saying how it was answered
const LEAVE_MS = 140; // its fade out (phone.html's --dur-exit)
/** How long after an answered card's DONE_MS the list draws again, so its time is past by then. */
const DONE_SETTLE_MS = 20;
/** How long scheduleRefresh waits by default: the events within it cost one load. */
const REFRESH_DEBOUNCE_MS = 250;
/** How often the phone checks the stream is still live (or tries to bring it back). */
const CONN_CHECK_MS = 3000;
/** How long after an approval expires on its card the list is read again. */
const EXPIRED_MARGIN_MS = 500;
/** The count badge shows `99+` above this. */
const MAX_COUNT_SHOWN = 99;
/** The setup card's button (phone.html): Set up a passkey on this phone. */
const SETUP_BTN = '#setup-btn';
const ASK_LABEL: Partial<Record<string, string>> = {
  push: 'Push',
  mr: 'Merge or pull request',
  comment: 'Comment',
  close: 'Close issue',
  other: 'Other action',
  watch: 'Stop watching',
};

const view = {
  loaded: false,
  sessions: [] as Session[],
  items: [] as Item[],
  passkey: null as PasskeyStatus | null,
  conn: 'connecting' as Conn,
  count: -1,
  error: '',
};
const cards = new Map<string, Card>();
const box = h('ol', { class: 'list', 'aria-label': 'Waiting on you' });

// ---- loading ------------------------------------------------------------------------------------

const itemKey = (s: string, it: PendingItem) =>
  `${s}:${it.kind === 'approval' ? it.ask : `${it.pane}#${it.q}`}`;
/** On the user: an approval, or a ❓ nobody answered (one answered in words waits on Claude). */
const onYou = (it: PendingItem) => it.kind === 'approval' || it.state === 'open';

/** Everything waiting, across the open sessions: approvals first (the soonest to expire), then ❓. */
async function load() {
  const sessions = await call('/api/sessions', arrayOf(isSession));
  const lists = await Promise.all(
    sessions
      .filter((x) => x.pending > 0)
      .map(async (x) => ({ s: x.id, list: await call(`${sPath(x.id)}/pending`, isPendingList) })),
  );
  const items = lists.flatMap(({ s, list }) =>
    list.items.filter(onYou).map((it): Item => ({ key: itemKey(s, it), s, it, ask: null })),
  );
  const approvals = items.filter(isApprovalItem);
  await Promise.all(
    approvals.map(
      async (x) => (x.ask = await call(`${sPath(x.s)}/asks/${enc(x.it.ask)}`, isAskView)),
    ),
  );
  const first = sessions[0];
  view.passkey = first ? await call(`${sPath(first.id)}/passkey`, isPasskeyStatus) : null;
  const expiry = (x: ApprovalItem) => Date.parse(x.it.expires);
  view.items = [
    ...approvals
      .filter((x) => x.ask?.state === ASK_STATE.PENDING)
      .sort((a, b) => expiry(a) - expiry(b)),
    ...items.filter((x) => x.it.kind === 'decision'),
  ];
  view.sessions = sessions;
  view.loaded = true;
  view.error = '';
}

let loading: Promise<void> | null = null;
let again = false;
let soon = 0;
/** A burst of fs events (a decide writes its tree, then the chat) costs one load. */
function scheduleRefresh(ms = REFRESH_DEBOUNCE_MS) {
  clearTimeout(soon);
  soon = setTimeout(refresh, ms);
}
function refresh() {
  if (view.conn === 'unpaired') return;
  if (loading) {
    again = true;
    return;
  }
  loading = load()
    .then(render, onFailure)
    .finally(() => {
      loading = null;
      if (again) {
        again = false;
        refresh();
      }
    });
}

/** 401: this phone is not paired any more; a network error: offline; else said in the banner. */
function onFailure(err: unknown) {
  if (err instanceof HttpError && err.status === HTTP.UNAUTHORIZED) return unpaired();
  if (err instanceof HttpError) view.error = err.message;
  else setConn(navigator.onLine ? 'reconnecting' : 'offline');
  render();
}

// ---- the live stream ----------------------------------------------------------------------------

let es: EventSource | null = null;
let lastEvent = 0;

function connect() {
  es?.close();
  if (view.conn === 'unpaired') return;
  es = new EventSource('/events');
  lastEvent = Date.now();
  const heard = () => {
    lastEvent = Date.now();
    if (view.conn !== 'live') {
      setConn('live');
      refresh(); // what changed while the stream was down
    }
  };
  es.addEventListener('open', heard);
  es.addEventListener('ping', heard);
  // A device hears only the `fs` events that can change what waits (tw.ts's `BELL_PATH`).
  es.addEventListener('fs', () => {
    heard();
    scheduleRefresh();
  });
  es.addEventListener('error', () => {
    // Closed for good (a 401 after a revoke, a refused stream): find out why; else it retries itself.
    if (es?.readyState === EventSource.CLOSED) void probe();
    else setConn(navigator.onLine ? 'reconnecting' : 'offline');
  });
}

/** Whether the server still knows this phone: 401 is unpaired, a network error offline. */
async function probe() {
  try {
    await call('/health', isObject);
    connect();
  } catch (err) {
    if (err instanceof HttpError && err.status === HTTP.UNAUTHORIZED) unpaired();
    else setConn(navigator.onLine ? 'reconnecting' : 'offline');
  }
}

setInterval(() => {
  if (view.conn === 'unpaired' || Date.now() - lastEvent < SILENCE_MS) return;
  setConn(navigator.onLine ? 'reconnecting' : 'offline');
  lastEvent = Date.now(); // one probe per silence, not one per tick
  void probe();
}, CONN_CHECK_MS);
addEventListener('offline', () => setConn('offline'));
addEventListener('online', () => void probe());
// A phone suspends a page in the background; back in front, the stream may be long gone.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && view.conn !== 'unpaired') {
    void probe();
    refresh();
  }
});

const CONN_TEXT: Record<Conn, string> = {
  connecting: 'Connecting',
  live: 'Live',
  reconnecting: 'Reconnecting…',
  offline: 'Offline',
  unpaired: 'Not paired',
};
function setConn(next: Conn) {
  if (view.conn === 'unpaired' || view.conn === next) return;
  view.conn = next;
  $('#conn').dataset.state = next;
  $('#conn-text').textContent = CONN_TEXT[next];
  render();
}

/** Revoked, or its cookie no longer pairs: nothing here works until it pairs again. */
function unpaired() {
  es?.close();
  es = null;
  setConn('unpaired');
}

// ---- drawing ------------------------------------------------------------------------------------

function render() {
  const off = view.conn === 'offline';
  document.body.dataset.state =
    view.conn === 'unpaired'
      ? 'unpaired'
      : !view.loaded
        ? 'loading'
        : view.items.length
          ? 'items'
          : 'empty';
  renderCount();
  renderBanner();
  const keyless = view.loaded && view.sessions.length > 0 && view.passkey?.registered === false;
  $('#setup').hidden = view.conn === 'unpaired' || !keyless;
  const setupBtn = $(SETUP_BTN);
  if (setupBtn instanceof HTMLButtonElement) setupBtn.disabled = off;
  $('#where').textContent =
    view.conn === 'unpaired' || !view.loaded
      ? ''
      : `tree web on ${location.hostname} · ${plural(view.sessions.length, 'open session')}`;
  const shown = $('#view');
  if (view.conn === 'unpaired') return fill(shown, unpairedEl());
  if (!view.loaded) return;
  renderCards();
  const leftover = [...cards.values()].some((c) => c.doneUntil > Date.now());
  if (!view.items.length && !leftover) fill(shown, emptyEl());
  else if (box.parentNode !== shown) fill(shown, box);
  for (const btn of box.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input'))
    btn.disabled = off || btn.hasAttribute('data-off');
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function renderCount() {
  const n = view.loaded && view.conn !== 'unpaired' ? view.items.length : 0;
  const el = $('#count');
  el.hidden = !n;
  el.textContent = n > MAX_COUNT_SHOWN ? `${MAX_COUNT_SHOWN}+` : String(n);
  el.setAttribute('aria-label', `${n} waiting`);
  document.title = n ? `(${n}) tree web` : 'tree web';
  if (view.count >= 0 && n > view.count)
    $('#live').textContent = `${plural(n - view.count, 'new item')} waiting on you.`;
  if (view.loaded) view.count = n;
}

function renderBanner() {
  const el = $('#banner');
  const alone = view.sessions.filter((x) => x.unwatched && x.pending > 0).map((x) => x.id);
  const down = view.sessions.find((x) => x.blocked)?.blocked;
  const notices = [
    ...(down ? [`${down.title}. ${down.why}`] : []),
    ...(alone.length
      ? [
          `Nobody is watching ${alone.join(', ')}: Claude sees your answers when it picks the work up.`,
        ]
      : []),
  ];
  const text =
    view.conn === 'offline'
      ? 'Offline. What shows here may be out of date; it updates when the phone is back online.'
      : view.conn === 'reconnecting'
        ? 'Reconnecting to the computer…'
        : view.error
          ? `Couldn’t load what waits: ${view.error}`
          : notices.length
            ? [...notices, 'The page on the computer says how to go on.'].join(' ')
            : '';
  el.hidden = !text || view.conn === 'unpaired';
  el.dataset.tone =
    view.error && view.conn !== 'offline' && view.conn !== 'reconnecting' ? 'error' : 'warn';
  el.textContent = text;
}

/** Cards in the items' order: kept ones keep their state and focus; answered ones linger, then go. */
function renderCards() {
  const now = Date.now();
  const want = new Set(view.items.map((x) => x.key));
  for (const [key, c] of cards) {
    if (want.has(key) || c.doneUntil > now || c.busy) continue;
    cards.delete(key);
    leave(c.el);
  }
  const order: HTMLLIElement[] = [];
  for (const item of view.items) {
    let c = cards.get(item.key);
    if (!c) {
      c = makeCard(item);
      cards.set(item.key, c);
    } else if (!c.busy && c.doneUntil === 0) {
      c.item = item;
      updateCard(c);
    }
    order.push(c.el);
  }
  // Answered cards stay where they were until they go.
  for (const c of cards.values())
    if (!want.has(c.item.key) && !order.includes(c.el)) order.push(c.el);
  const same =
    order.length === box.children.length && order.every((el, i) => box.children[i] === el);
  if (!same) for (const el of order) box.append(el);
}

function leave(el: HTMLElement) {
  el.setAttribute('data-leaving', '');
  setTimeout(() => el.remove(), LEAVE_MS);
}

function makeCard(item: Item): Card {
  const el = h('li', { class: 'card', 'data-kind': item.it.kind, 'data-key': item.key });
  const c: Card = { el, item, sig: '', busy: false, doneUntil: 0, late: false };
  if (item.it.kind === 'approval') fillApproval(c);
  else fillDecision(c, item.it);
  return c;
}

/** A kept card: an approval follows the passkey, the clock and its pinned copies; a ❓ stays as drawn. */
function updateCard(c: Card) {
  if (c.item.it.kind !== 'approval') return;
  if (sigOf(c) !== c.sig) fillApproval(c);
}

// ---- approvals ----------------------------------------------------------------------------------

function approvalCan(item: Item): ApprovalCan {
  const a = item.ask;
  if (!a || Date.parse(a.expires) <= Date.now()) return 'expired';
  const key = view.passkey;
  if (!a.passkey || !key?.registered) return 'nokey';
  // `tw ask` trusts a device's key only if it was there when it asked (the server's 409 says so too).
  if (key.created && Date.parse(key.created) > Date.parse(a.created)) return 'predates';
  return 'ok';
}

/** What this card's Approve can do: as the clock and the passkey say, or as the server said. */
function canOf(c: Card): ApprovalCan {
  const can = approvalCan(c.item);
  return can === 'ok' && c.late ? 'predates' : can;
}

/** An approval card as drawn: what Approve can do, its text, and which pinned copies are still as asked. */
const sigOf = (c: Card) => `${canOf(c)}:${askSig(c.item.ask)}`;

const sessionLabel = (s: string) => h('span', { class: 'sess' }, s);

/**
 * A pinned copy's HTML as the server rendered it (tw.ts's markdownHtml: raw HTML escaped, a link
 * outside SAFE_URL made `#`, a link's real host named), parsed in an inert template as the page
 * does: links open in a new tab, and only this session's own images load (client.ts), which the
 * server lets a device read only while this approval is open.
 */
function pinHtml(html: string, s: string) {
  const t = document.createElement('template');
  t.innerHTML = html;
  return ownImagesOnly(newTabLinks(t.content), s);
}

function fillApproval(c: Card) {
  const it = c.item.it;
  if (it.kind !== 'approval') return;
  const a = c.item.ask!;
  const can = canOf(c);
  c.sig = sigOf(c);
  // Drawn from the card as it was, so a fold open stays open.
  const pins = pinFolds(a.pins ?? [], (html) => pinHtml(html, c.item.s), c.el);
  const note = h('p', { class: 'note', role: 'status' });
  const decline = h(
    'button',
    { type: 'button', class: 'btn', onclick: () => void declineAsk(c, note) },
    'Decline',
  );
  const acts = h('div', { class: 'acts' });
  if (can === 'ok') {
    // A changed copy's line describes Approve: it can't count.
    fill(
      acts,
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn-solid',
          'aria-describedby': pins.warns || null,
          onclick: (e) => void approve(c, a.shown, e.currentTarget, note),
        },
        'Approve',
      ),
      decline,
    );
    note.textContent = 'Approve asks for Face ID or your fingerprint.';
  } else if (can === 'expired') {
    note.textContent = 'Expired before an answer. Claude won’t do it without asking again.';
  } else {
    fill(acts, decline);
    note.classList.add('is-warn');
    note.textContent =
      can === 'nokey'
        ? 'Approve needs this phone’s passkey, and this approval was asked before it had one: answer this one on the computer; the next ones work here once you set it up above.'
        : 'This approval was asked before this phone had its passkey: answer this one on the computer; the next ones work here.';
  }
  fill(
    c.el,
    h(
      'p',
      { class: 'card-k' },
      h('span', { class: 'tag' }, `Approval · ${ASK_LABEL[a.action] ?? a.action}`),
      sessionLabel(c.item.s),
      h(
        'time',
        {
          class: 'exp',
          'data-until': it.expires,
          datetime: it.expires,
          title: `Expires at ${new Date(it.expires).toLocaleTimeString()}`,
        },
        `${remaining(it.expires)} left`,
      ),
    ),
    h('h2', { class: 'card-t' }, a.title),
    a.detail.trim()
      ? h(
          'pre',
          { class: 'detail', tabindex: 0, 'aria-label': 'What will happen' },
          a.detail.trim(),
        )
      : null,
    pins.folds,
    // A refusal is explained before the one button left; Approve's hint comes after it.
    note.classList.contains('is-warn') ? note : null,
    can === 'expired' ? null : acts,
    note.classList.contains('is-warn') ? null : note,
  );
}

/** A WebAuthn refusal in plain words: a cancelled prompt is "try again", not an error. */
function webauthnError(err: unknown) {
  const name = field(err, 'name');
  if (name === 'NotAllowedError')
    return 'Face ID or the fingerprint was cancelled or timed out. Try again.';
  if (name === 'InvalidStateError') return 'This phone has a passkey for tree web already.';
  if (name === 'NotSupportedError' || name === 'SecurityError')
    return `This browser can’t use a passkey here (${String(field(err, 'message') ?? name)}).`;
  return String(field(err, 'message') ?? err);
}

/** Approves what the card showed (`shown`): the server refuses when the text is another by now. */
async function approve(c: Card, shown: string, btn: HTMLButtonElement, note: HTMLElement) {
  const it = c.item.it;
  if (it.kind !== 'approval') return;
  await answering(c, btn, note, 'Waiting for Face ID or your fingerprint…', async () => {
    const assertion = await signWithPasskey(
      await post(`${sPath(c.item.s)}/asks/${enc(it.ask)}/challenge`, isAskChallenge, { shown }),
    );
    note.textContent = 'Checking…';
    await post(`${sPath(c.item.s)}/asks/${enc(it.ask)}/answer`, isAnswered, {
      answer: 'approve',
      assertion,
    });
    return { text: '✓ Approved. Claude goes on.', no: false };
  });
}

async function declineAsk(c: Card, note: HTMLElement) {
  const it = c.item.it;
  if (it.kind !== 'approval') return;
  await answering(c, null, note, 'Declining…', async () => {
    await post(`${sPath(c.item.s)}/asks/${enc(it.ask)}/answer`, isAnswered, { answer: 'decline' });
    return { text: 'Declined. Claude won’t do it.', no: true };
  });
}

/**
 * Runs one answer from a card: busy while it runs, then the card says how it was answered and
 * goes; a refusal is said on the card (the server's 409 for an approval asked before this phone's
 * passkey turns the card into that state).
 */
async function answering(
  c: Card,
  btn: HTMLButtonElement | null,
  note: HTMLElement,
  waiting: string,
  run: () => Promise<{ text: string; no: boolean }>,
) {
  c.busy = true;
  btn?.setAttribute('aria-busy', 'true');
  note.classList.remove('is-error');
  note.textContent = waiting;
  try {
    const done = await run();
    c.doneUntil = Date.now() + DONE_MS;
    c.el.setAttribute('data-done', '');
    fill(
      c.el,
      ...[...c.el.children].slice(0, 2),
      h('p', { class: `done${done.no ? ' is-no' : ''}`, role: 'status' }, done.text),
    );
    setTimeout(render, DONE_MS + DONE_SETTLE_MS);
    scheduleRefresh(0);
  } catch (err) {
    btn?.removeAttribute('aria-busy');
    if (err instanceof HttpError && err.status === HTTP.UNAUTHORIZED) return unpaired();
    if (
      err instanceof HttpError &&
      err.status === HTTP.CONFLICT &&
      /set up after this approval/.test(err.message)
    ) {
      c.busy = false;
      c.late = true;
      fillApproval(c);
      return;
    }
    note.classList.add('is-error');
    note.textContent = err instanceof HttpError ? err.message : webauthnError(err);
    if (err instanceof HttpError && err.status === HTTP.CONFLICT) scheduleRefresh(0);
  } finally {
    c.busy = false;
  }
}

// ---- ❓: pick an option, then Decide ------------------------------------------------------------

function fillDecision(c: Card, it: PendingDecision) {
  const name = `opt-${c.item.key}`;
  const why = `why-${c.item.key}`;
  const note = h('p', { class: 'note', role: 'status' });
  const decide = h(
    'button',
    { type: 'button', class: 'btn btn-solid', 'data-off': '', disabled: true },
    'Decide',
  );
  const opts = h(
    'fieldset',
    { class: 'opts', 'aria-describedby': it.context ? why : null },
    h('legend', { class: 'sr' }, it.text),
    it.options.map((o) =>
      h(
        'label',
        { class: 'opt' },
        h('input', {
          type: 'radio',
          name,
          value: o.id,
          onchange: () => {
            decide.removeAttribute('data-off');
            decide.disabled = view.conn === 'offline';
            decide.textContent = `Decide ${o.id}`;
          },
        }),
        h('span', { class: 'opt-id', 'aria-hidden': 'true' }, o.id),
        h(
          'span',
          { class: 'opt-l' },
          o.label,
          o.recommended ? h('span', { class: 'star' }, '★ recommended') : null,
        ),
      ),
    ),
  );
  decide.addEventListener('click', () => {
    const picked = opts.querySelector<HTMLInputElement>('input:checked');
    const o = it.options.find((x) => x.id === picked?.value);
    if (o) void choose(c, it, o, decide, note);
  });
  fill(
    c.el,
    h(
      'p',
      { class: 'card-k' },
      h(
        'span',
        { class: 'tag', 'data-high': it.priority === 'high' ? '' : null },
        `❓${it.q.replace(/^q/, '')}${it.priority === 'high' ? ' · high' : ''}`,
      ),
      h(
        'span',
        { class: 'sess' },
        isQuestionsPane(it.pane)
          ? c.item.s
          : `${c.item.s} › ${it.window.replace(/^(\d+)-/, '$1 ')} › ${it.name}`,
      ),
    ),
    h('h2', { class: 'card-t' }, it.text),
    it.context ? h('p', { class: 'detail why', id: why }, it.context) : null,
    it.lines.length
      ? h('pre', { class: 'lines', 'aria-label': 'Where the tree asks it' }, it.lines.join('\n'))
      : null,
    opts,
    h('div', { class: 'acts' }, decide),
    note,
  );
}

async function choose(
  c: Card,
  it: PendingDecision,
  o: PendingDecision['options'][number],
  btn: HTMLButtonElement,
  note: HTMLElement,
) {
  await answering(c, btn, note, `Deciding ${o.id}…`, async () => {
    const run = await post(`${sPath(c.item.s)}/event`, isEventAnswer, {
      kind: 'decision',
      pane: it.pane,
      q: it.q,
      option: o.id,
    });
    return run.ok === false
      ? { text: `${o.id} · ${o.label}: the decide run failed; the computer shows why.`, no: true }
      : { text: `✓ ${o.id} · ${o.label}. Claude goes on with it.`, no: false };
  });
}

// ---- the passkey --------------------------------------------------------------------------------

async function setUpPasskey() {
  const btn = $(SETUP_BTN);
  const note = $('#setup-note');
  const s = view.sessions[0]?.id;
  if (!s) return;
  btn.setAttribute('aria-busy', 'true');
  note.classList.remove('is-error');
  note.textContent = 'Waiting for Face ID or your fingerprint…';
  try {
    const options = await post(`${sPath(s)}/passkey/challenge`, isPasskeyOptions, {});
    view.passkey = await post(
      `${sPath(s)}/passkey/register`,
      isPasskeyStatus,
      await createPasskey(options),
    );
    note.textContent = '';
    $('#live').textContent = 'Passkey set up: the next approvals can be approved here.';
    render();
  } catch (err) {
    if (err instanceof HttpError && err.status === HTTP.UNAUTHORIZED) return unpaired();
    note.classList.add('is-error');
    note.textContent = err instanceof HttpError ? err.message : webauthnError(err);
    if (err instanceof HttpError && err.status === HTTP.CONFLICT) refresh();
  } finally {
    btn.removeAttribute('aria-busy');
  }
}
$(SETUP_BTN).addEventListener('click', () => void setUpPasskey());

// ---- whole-page states --------------------------------------------------------------------------

const ICON = {
  check: 'M3.5 8.5 6.5 11.5 12.5 4.5',
  unlink:
    'M6.5 9.5 9.5 6.5M7 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 0 1 4.5 9l1-1M2.5 2.5l11 11',
} as const;
function icon(d: string) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.3');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

function emptyEl() {
  return h(
    'section',
    { class: 'state' },
    icon(ICON.check),
    h('h2', {}, 'Nothing waits on you'),
    h('p', {}, 'Claude’s approvals and ❓ show here as they come, while this page is open.'),
  );
}

function unpairedEl() {
  return h(
    'section',
    { class: 'state', 'data-tone': 'error', role: 'alert' },
    icon(ICON.unlink),
    h('h2', {}, 'This phone is not paired any more'),
    h(
      'p',
      {},
      'It was revoked on the computer. Pair again with ',
      h('code', {}, 'tw pair'),
      ' or Pair a phone on the computer, and open its link on this phone.',
    ),
  );
}

// Each approval's countdown; one that runs out turns its card to expired, and the list is read again.
setInterval(() => {
  for (const el of document.querySelectorAll<HTMLElement>('[data-until]'))
    el.textContent = `${remaining(el.dataset.until!)} left`;
  for (const c of cards.values()) {
    if (c.busy || c.doneUntil || c.item.it.kind !== 'approval' || sigOf(c) === c.sig) continue;
    fillApproval(c);
    scheduleRefresh(EXPIRED_MARGIN_MS);
  }
}, MS_PER_SECOND);

connect();
refresh();
