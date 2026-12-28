/**
 * Who gets into the page's server, and what an approval proves: a client that never read the state
 * root gets nothing (A1 H2), the local passkey agrees to a phone, and a signature covers the very
 * text that was shown (A1 M3, A2 M9). `forge.ts` of the audit is the first describe.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { chmodSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  isProof,
  newLink,
  pageToken,
  proofOf,
  redeemLink,
} from '../../../plugins/tree-web/skills/tree-web/scripts/access';
import {
  ask,
  loadDevices,
  mdnsNote,
  mrDraft,
  newWindow,
  putAsset,
  signedText,
  splitWindow,
  type AskResult,
  type TreeWebServer,
} from '../../../plugins/tree-web/skills/tree-web/scripts/tw';
import { isWatched } from '../../../plugins/tree-web/skills/tree-web/scripts/watching';
import { makeAuthority } from '../../../plugins/tree-web/skills/tree-web/scripts/tls';
import { softKey } from './softkey';
import { stubbed } from './stubbed';
import { asCard, asTw, browser, pageTokenOf, write as writeFiles } from './testkit';

setDefaultTimeout(20_000);
const HOST = 'localhost';
const S = 'x-1';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const { root, start, tw, dirs, clean } = stubbed();
const { startServer, fetch: asBrowser } = browser();
let srv: TreeWebServer;
let origin = '';
let image = '';
beforeAll(async () => {
  await start(S);
  await start('x-2');
  image = putAsset(root, S, PNG);
  srv = startServer({ root, port: 0, host: HOST, lanPort: 0, setupPort: 0 });
  origin = `http://localhost:${String(srv.port)}`;
});
afterAll(() => {
  srv.stop();
  clean();
});

const post = (body: unknown = {}, headers: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
});
/** The page's request, and the same without its token. */
const page = asCard((path: string, body?: unknown) =>
  asBrowser(origin + path, body === undefined ? {} : post(body)),
);
const json = async (res: Response) => (await res.json()) as Record<string, unknown>;
const chat = (s: string) =>
  readFileSync(join(root, s, 'chat.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as Record<string, unknown>);

const GETS = [
  '/page.js',
  '/phone.js',
  '/events',
  '/events?key=',
  '/api/sessions',
  '/api/phone',
  '/api/store',
  ...['windows', 'pending', 'chat', 'runs', 'changes', 'commits?q=abc1234', 'passkey', 'store'].map(
    (x) => `/api/s/${S}/${x}`,
  ),
  `/api/s/none/chat`,
  '/nothing-here',
];
const POSTS = [
  '/api/phone/pair',
  '/api/phone/pair/challenge',
  '/api/phone/pair/cancel',
  '/api/phone/devices/d-00000000/revoke',
  '/api/store',
  '/api/store/challenge',
  ...['event', 'passkey/challenge', 'passkey/register', 'guard', 'close', 'kill/1-x'].map(
    (x) => `/api/s/${S}/${x}`,
  ),
  `/api/s/${S}/asks/20261201-000000-abcd/answer`,
];

describe('a client that never read the state root (audit/forge.ts)', () => {
  it('finds no token in GET /, so it has nothing to forge an approval with', async () => {
    const html = await (await fetch(`${origin}/`)).text();
    expect(/tw-token" content="([^"]+)"/.exec(html)).toBeNull();
    expect(html).toContain('tw up');
    for (const secret of [pageTokenOf(root), root, 'x-1']) expect(html).not.toContain(secret);
  });

  it('gets 401 from every route, whatever it sends: no token, a wrong one, or the cookie of images', async () => {
    const cookie = (await page('/')).headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(cookie).toMatch(/^tw_sub_\d+=[\w-]{43}$/);
    const before = readdirSync(root).sort();
    const tries: Record<string, string>[] = [
      {},
      { 'X-Tree-Web-Token': 'f'.repeat(43) },
      { 'X-Tree-Web-Token': cookie.split('=')[1] ?? '' },
      { Cookie: cookie },
      { Cookie: `tw_device=${'a'.repeat(43)}` },
    ];
    for (const headers of tries) {
      for (const path of GETS) {
        // The cookie opens what the page loads without a header, and that alone.
        if (path === '/page.js' && headers.Cookie === cookie) continue;
        const res = await fetch(origin + path, { headers });
        expect([path, headers, res.status]).toEqual([path, headers, 401]);
      }
      for (const path of POSTS) {
        const res = await fetch(origin + path, post({}, headers));
        expect([path, headers, res.status]).toEqual([path, headers, 401]);
      }
    }
    // The event stream's URL, as a console shows it, opens nothing without the cookie.
    const events = /tw-events" content="([^"]+)"/.exec(await (await page('/')).text())?.[1] ?? '';
    const stream = `${origin}/events?key=${events}`;
    expect((await fetch(stream)).status).toBe(401);
    expect((await fetch(stream, { headers: { 'X-Tree-Web-Token': events } })).status).toBe(401);
    const open = await fetch(stream, { headers: { Cookie: cookie } });
    expect(open.status).toBe(200);
    await open.body?.cancel();
    // A page whose token is no longer good is told so, not given the way in as if it were the page.
    expect((await fetch(`${origin}/`, { headers: { 'X-Tree-Web-Token': 'old' } })).status).toBe(
      401,
    );
    const asset = `${origin}/api/s/${S}/asset/${image}`;
    expect((await fetch(asset)).status).toBe(401);
    expect((await fetch(asset, { headers: { Cookie: cookie } })).status).toBe(200);
    expect((await page(`/api/s/${S}/asset/${image}`)).status).toBe(200);
    expect(readdirSync(root).sort()).toEqual(before);
  });

  it('learns from /health that a tree-web is here, not whose', async () => {
    expect(await json(await fetch(`${origin}/health`))).toEqual({ ok: true, pid: process.pid });
    const n = 'n'.repeat(43);
    const { proof } = await json(await fetch(`${origin}/health?n=${n}`));
    expect(isProof(root, n, proof)).toBe(true);
    expect(isProof(root, 'm'.repeat(43), proof)).toBe(false);
    expect(isProof(dirs.temp('tw-other-'), n, proof)).toBe(false);
  });

  it('gets nothing on the LAN listeners either, and pairs with no wrong code', async () => {
    expect((await page('/api/phone/pair', {})).status).toBe(200);
    const { lan, setup } = await srv.phone();
    const at = `https://${HOST}:${String(lan)}`;
    const tls = { rejectUnauthorized: false };
    const Cookie = `tw_device=${pageTokenOf(root)}`;
    for (const path of [...GETS, '/health', '/']) {
      const res = await fetch(at + path, {
        tls,
        headers: { Cookie, 'X-Tree-Web-Token': pageTokenOf(root) },
      });
      expect([path, res.status]).toEqual([path, 401]);
    }
    const wrong = await fetch(`${at}/pair`, {
      tls,
      ...post({ code: 'a'.repeat(43) }, { Origin: at }),
    });
    expect(wrong.status).toBe(401);
    for (const path of GETS)
      expect((await fetch(`http://127.0.0.1:${String(setup)}${path}`)).status).toBe(404);
    await page('/api/phone/pair/cancel', {});
  });

  it('every HTML page has a Content-Security-Policy that runs no foreign or inline script', async () => {
    for (const res of [
      await fetch(`${origin}/`),
      await page('/'),
      await fetch(`${origin}/enter`),
    ]) {
      const policy = res.headers.get('content-security-policy') ?? '';
      expect(policy).toContain("default-src 'none'; script-src 'self'");
      expect(/script-src[^;]*/.exec(policy)?.[0]).not.toContain('unsafe');
      expect(policy).toContain("frame-ancestors 'none'");
    }
  });
});

describe('the link of tw up', () => {
  const codeOf = (link: string) => link.split('#')[1] ?? '';
  const enter = (code: string) => fetch(`${origin}/enter`, post({ code }));

  it('lets one browser in, once; a later link leaves the earlier one good; only hashes are kept', async () => {
    const first = newLink(root, srv.port);
    const second = newLink(root, srv.port);
    expect(first).toStartWith(`${origin}/enter#`);
    const kept = readFileSync(join(root, 'links.json'), 'utf8');
    for (const link of [first, second]) expect(kept).not.toContain(codeOf(link));
    expect(await json(await enter(codeOf(first)))).toEqual({ token: pageTokenOf(root) });
    expect((await enter(codeOf(first))).status).toBe(401);
    expect((await enter(codeOf(second))).status).toBe(200);
    expect((await enter('')).status).toBe(401);
    // Another site's page can't spend one, nor read the answer.
    const third = codeOf(newLink(root, srv.port));
    const foreign = post({ code: third }, { Origin: 'http://localhost:9999' });
    expect((await fetch(`${origin}/enter`, foreign)).status).toBe(403);
    expect(redeemLink(root, third)).toBe(true);
  });

  it('expires after 30 minutes', () => {
    const minute = 60_000;
    const code = codeOf(newLink(root, 1));
    expect(redeemLink(root, code, Date.now() + 31 * minute)).toBe(false);
    const late = codeOf(newLink(root, 1));
    expect(redeemLink(root, late, Date.now() + 29 * minute)).toBe(true);
  });
});

describe('an upgrade', () => {
  it('tw up asks for a restart of an older server, and tells of the certificate made again for the phones, once', async () => {
    const own = dirs.temp('tw-upgrade-');
    const old = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => Response.json({ ok: true, pid: 1, root: own, port: 0, phone: true }),
    });
    const env = {
      TREE_WEB_ROOT: own,
      TREE_WEB_PORT: String(old.port),
      TREE_WEB_LAN_PORT: '0',
      TREE_WEB_SETUP_PORT: '0',
      TREE_WEB_HOST: HOST,
    };
    const refused = await tw(['up'], env).done;
    expect([refused.code, refused.out]).toEqual([1, '']);
    expect(asTw(refused.err)).toContain('run tw down, then tw up');
    await old.stop(true);

    const wide = await makeAuthority('tree-web on this computer', 'another-name.local');
    const at = new Date().toISOString();
    const device = { id: 'd-0000a042', name: 'iPhone', token_sha256: '0', created: at };
    writeFiles(own, {
      'tls/authority.pem': `${wide.cert}${wide.key}`,
      'devices.json': JSON.stringify([{ ...device, last_seen: at }]),
    });
    try {
      const first = await tw(['up'], env).done;
      expect(first.err).toContain('remove the old tree-web certificate');
      const { promise, resolve } = Promise.withResolvers<null>();
      const poll = setInterval(() => {
        if (!readFileSync(join(own, 'tls/authority.pem'), 'utf8').includes(wide.key)) resolve(null);
      }, 50);
      await promise; // its key is gone: what a phone still trusts signs nothing more
      clearInterval(poll);
      const second = await tw(['up'], env).done;
      expect(second.err).not.toContain('certificate');
      expect(second.err).toContain('Paired: iPhone d-0000a042');
    } finally {
      await tw(['down'], env).done;
    }
  });

  it('tw pair says what a phone needs to find this computer, off macOS (A1 L4)', () => {
    expect(mdnsNote('pc.local', 'linux', '')[0]).toContain('avahi-daemon');
    expect(mdnsNote('pc.local', 'linux', 'pc.lan')).toEqual([]);
    expect(mdnsNote('pc.local', 'darwin', '')).toEqual([]);
  });
});

describe('the state root', () => {
  it('is 0700 however it is made, and an existing one is closed in place', async () => {
    const mode = (dir: string) => (statSync(dir).mode & 0o777).toString(8);
    const verbs = [['config', 'set', 'deploy.app', 'https://dev.example.com/v'], ['pair']];
    for (const args of verbs) {
      const own = join(dirs.temp('tw-mode-'), 'work');
      const env = { TREE_WEB_ROOT: own, TREE_WEB_HOST: HOST, TREE_WEB_PORT: '0' };
      expect((await tw(args, env).done).code).toBe(0);
      expect(mode(own)).toBe('700');
    }
    const open = dirs.temp('tw-mode-');
    chmodSync(open, 0o755);
    await tw(['devices'], { TREE_WEB_ROOT: open }).done;
    expect(mode(open)).toBe('700');
  });

  it('a token of an older version, which any program could read, is replaced; one of this version is kept', () => {
    const own = dirs.temp('tw-token-');
    writeFileSync(join(own, '.token'), 'a'.repeat(64));
    expect(isProof(own, 'n', proofOf('a'.repeat(64), 'n'))).toBe(false);
    const token = pageToken(own);
    expect(token).toMatch(/^[\w-]{43}$/);
    expect(pageToken(own)).toBe(token);
  });
});

// ---- the passkeys ------------------------------------------------------------------------------

const localKey = await softKey();
const phoneKey = await softKey(HOST);

/** Pairs a phone on the page with `body`; its requests, as `page` makes them. */
async function pairPhone(body: unknown) {
  const { code } = (await json(await page('/api/phone/pair', body))) as { code: string };
  const { lan } = await srv.phone();
  const at = `https://${HOST}:${String(lan)}`;
  const send = (path: string, sent?: unknown, cookie = '') =>
    fetch(at + path, {
      tls: { rejectUnauthorized: false },
      ...(sent === undefined
        ? { headers: { Cookie: cookie } }
        : post(sent, { Origin: at, Cookie: cookie })),
    });
  const paired = await send('/pair', { code });
  const cookie = paired.headers.get('set-cookie')?.split(';')[0] ?? '';
  const { device } = (await json(paired)) as { device: string };
  return { at, device, call: asCard((p: string, sent?: unknown) => send(p, sent, cookie)) };
}
const setUp = async (call: typeof page, key: typeof localKey, at: string) => {
  const { challenge } = (await json(await call(`/api/s/${S}/passkey/challenge`, {}))) as {
    challenge: string;
  };
  return call(`/api/s/${S}/passkey/register`, { challenge, ...key.register(challenge, at) });
};
let phone: Awaited<ReturnType<typeof pairPhone>>;
/** Waits for `there`, or 15 s: a fixed wait is too short on a busy machine; the check after it says what is missing. */
const until = async (there: () => boolean) => {
  for (const end = Date.now() + 15_000; !there() && Date.now() < end;) await Bun.sleep(20);
};

describe('a new passkey and a new phone', () => {
  it('tw watch hands each to the terminal, and every open session’s chat has it', async () => {
    const watch = Bun.spawn(
      [
        process.execPath,
        '--no-env-file',
        join(import.meta.dir, '../../../plugins/tree-web/skills/tree-web/scripts/tw.ts'),
        'watch',
        'x-2',
      ],
      { env: { ...process.env }, stdout: 'pipe', stderr: 'pipe' },
    );
    let said = '';
    const read = (async () => {
      for await (const part of watch.stdout) said += Buffer.from(part).toString();
    })();
    await until(() => isWatched(root, 'x-2'));
    expect((await setUp(page, localKey, origin)).status).toBe(200);
    for (const s of [S, 'x-2'])
      expect(chat(s).at(-1)).toMatchObject({ from: 'chain', kind: 'passkey' });

    const { sign } = (await json(await page('/api/phone/pair/challenge', {}))) as {
      sign: { challenge: string };
    };
    const { challenge } = sign;
    phone = await pairPhone({ challenge, assertion: await localKey.sign(challenge, origin) });
    for (const s of [S, 'x-2'])
      expect(chat(s).at(-1)).toMatchObject({
        from: 'chain',
        kind: 'paired',
        device: { id: phone.device },
      });
    expect((await setUp(phone.call, phoneKey, phone.at)).status).toBe(200);
    await until(() => said.split('\n').length > 3);
    watch.kill();
    await read;
    expect(await new Response(watch.stderr).text()).toBe('');
    expect(
      said
        .trim()
        .split('\n')
        .map((l) => (JSON.parse(l) as { kind: string }).kind),
    ).toEqual(['passkey', 'paired', 'passkey']);
  });

  it('with a local passkey, no phone is paired without its signature, on the page or by tw pair', async () => {
    const challenge = async () =>
      ((await json(await page('/api/phone/pair/challenge', {}))) as { sign: { challenge: string } })
        .sign.challenge;
    const c = await challenge();
    const foreign = await softKey();
    const used = { challenge: c, assertion: await localKey.sign(c, origin) };
    const guard = (await json(await page(`/api/s/${S}/guard/challenge`, {}))).challenge as string;
    for (const body of [
      {},
      { challenge: c },
      used, // spent by the refusal before it
      { challenge: 'x', assertion: await localKey.sign('x', origin) },
      { challenge: guard, assertion: await localKey.sign(guard, origin) },
      await (async () => {
        const c2 = await challenge();
        return { challenge: c2, assertion: await foreign.sign(c2, origin) };
      })(),
      await (async () => {
        const c3 = await challenge();
        return { challenge: c3, assertion: await phoneKey.sign(c3, phone.at) };
      })(),
    ])
      expect((await page('/api/phone/pair', body)).status).toBe(400);
    const cli = await tw(['pair'], { TREE_WEB_HOST: HOST, TREE_WEB_PORT: '0' }).done;
    expect(cli.code).toBe(1);
    expect(cli.err).toContain('passkey has to agree');
    expect(loadDevices(root).map((d) => d.id)).toEqual([phone.device]);
    expect((await setUp(page, foreign, origin)).status).toBe(409); // no second local key either
  });
});

describe('what an approval signs', () => {
  type Rec = Parameters<typeof signedText>[2] & Record<string, unknown>;
  const fileOf = (id: string) => join(root, S, 'asks', `${id}.json`);
  const read = (id: string) => JSON.parse(readFileSync(fileOf(id), 'utf8')) as Rec;
  const write = (id: string, rec: unknown) => {
    chmodSync(fileOf(id), 0o644);
    writeFileSync(fileOf(id), JSON.stringify(rec));
  };
  let ref = '';
  beforeAll(async () => {
    const w = newWindow(root, S, 'ship');
    await splitWindow(root, S, w.n, 'mr-app', 'md', 'The MR text.\n');
    ref = `${String(w.n)}.mr-app`;
  });
  /** `tw ask`, asked: its id, and its answer in a box (a promise would be awaited with it). */
  const asking = async (action = 'mr', minutes = 1, pins = [ref]) => {
    const { promise, resolve } = Promise.withResolvers<string>();
    const done: Promise<AskResult> = ask(
      root,
      S,
      { action, title: 'Push to main', detail: 'Closes #7.', minutes, origin, pins },
      resolve,
    );
    return { id: await promise, done };
  };
  const signers = () => [
    { who: 'the page', call: page, key: localKey, at: origin },
    { who: 'the phone', call: phone.call, key: phoneKey, at: phone.at },
  ];
  type Signer = ReturnType<typeof signers>[number];
  const approve = async ({ call, key, at }: Signer, id: string) => {
    const { challenge } = await json(await call(`/api/s/${S}/asks/${id}/challenge`, {}));
    const assertion = await key.sign(String(challenge), at);
    return call(`/api/s/${S}/asks/${id}/answer`, { answer: 'approve', assertion });
  };

  const CHANGES: Record<string, (r: Rec) => unknown> = {
    action: (r) => ({ ...r, action: 'comment' }),
    title: (r) => ({ ...r, title: 'Post a harmless comment' }),
    detail: (r) => ({ ...r, detail: 'Nothing.' }),
    expires: (r) => ({ ...r, expires: new Date(Date.now() + 3_600_000).toISOString() }),
    challenge: (r) => ({ ...r, challenge: 'another' }),
    pins: (r) => ({ ...r, pins: [] }),
    'a pin’s hash': (r) => ({ ...r, pins: r.pins?.map((p) => ({ ...p, sha256: '0'.repeat(64) })) }),
    'a pin’s pane': (r) => ({ ...r, pins: r.pins?.map((p) => ({ ...p, pane: '0.other' })) }),
  };

  it('an unchanged ask is approved, on the page and on a phone, and its pins make the MR', async () => {
    for (const by of signers()) {
      const { id, done } = await asking();
      expect((await approve(by, id)).status).toBe(200);
      expect(await done).toMatchObject({ answer: 'approve', credential: by.key.id });
      const { text } = await mrDraft(root, S, 'app', { ask: id, uploads: {}, origin });
      expect(text).toContain('The MR text.');
    }
  });

  it('a field changed while tw ask waits: approved as shown by then, and tw ask says invalid', async () => {
    for (const by of signers())
      for (const [name, change] of Object.entries(CHANGES)) {
        const { id, done } = await asking();
        write(id, change(read(id)));
        await approve(by, id); // the user agreed to the changed text
        const now = read(id);
        if (now.state !== 'approved') {
          // The server refused it (a pin that no longer matches): recorded by hand all the same.
          const assertion = await by.key.sign(signedText(S, id, now), by.at);
          write(id, {
            ...now,
            state: 'approved',
            assertion,
            answered_at: new Date().toISOString(),
          });
        }
        expect([name, by.who, (await done).answer]).toEqual([name, by.who, 'invalid']);
      }
  });

  it('a field changed after the approval: the pin check refuses it', async () => {
    const [by] = signers();
    const { id, done } = await asking();
    await approve(by!, id);
    await done;
    const good = read(id);
    for (const [name, change] of Object.entries(CHANGES)) {
      write(id, change(good));
      const out = mrDraft(root, S, 'app', { ask: id, uploads: {}, origin });
      await expect(out, name).rejects.toThrow(/what was signed is not this text|not an MR/);
    }
    write(id, good);
    await mrDraft(root, S, 'app', { ask: id, uploads: {}, origin });
  });

  it('the card’s text changed under the user: the server gives nothing to sign (409)', async () => {
    for (const { call } of signers()) {
      const { id, done } = await asking();
      const { shown } = await json(await call(`/api/s/${S}/asks/${id}`));
      write(id, CHANGES.title!(read(id)));
      for (const body of [{ shown }, {}]) {
        // `asCard` would read the card again: this one is still on the old text.
        const path = `/api/s/${S}/asks/${id}/challenge?`;
        expect((await call(path, body)).status).toBe(409);
      }
      await call(`/api/s/${S}/asks/${id}/answer`, { answer: 'decline' });
      await done;
    }
  });

  it('a signature of another ask, a reused one, or one over the bare number is refused', async () => {
    for (const by of signers()) {
      const first = await asking();
      await approve(by, first.id);
      await first.done;
      const { assertion } = read(first.id);
      const { id, done } = await asking();
      const rec = read(id);
      const bare = await by.key.sign(rec.challenge, by.at); // what an older version signed
      const elsewhere = await by.key.sign(signedText('x-2', id, rec), by.at);
      for (const wrong of [assertion, bare, elsewhere]) {
        const res = await by.call(`/api/s/${S}/asks/${id}/answer`, {
          answer: 'approve',
          assertion: wrong,
        });
        expect(res.status).toBe(400);
      }
      write(id, { ...read(first.id), id });
      expect(await done).toMatchObject({ answer: 'invalid' });
      const copy = mrDraft(root, S, 'app', { ask: id, uploads: {}, origin });
      await expect(copy).rejects.toThrow('ask again');
    }
  });

  it('an expired ask is not approved, not even with a good signature', async () => {
    const [by] = signers();
    const { id, done } = await asking('mr', 0.02);
    const signed = await by!.key.sign(signedText(S, id, read(id)), origin);
    await Bun.sleep(1300);
    const res = await page(`/api/s/${S}/asks/${id}/answer`, {
      answer: 'approve',
      assertion: signed,
    });
    expect(res.status).toBe(409);
    expect((await done).answer).toBe('expired');
    write(id, {
      ...read(id),
      state: 'approved',
      assertion: signed,
      answered_at: new Date().toISOString(),
    });
    await expect(mrDraft(root, S, 'app', { ask: id, uploads: {}, origin })).rejects.toThrow(
      'expired',
    );
  });

  it('only an approval of an MR counts for it, and not once its pane was asked about again (A2 M9)', async () => {
    const [by] = signers();
    const comment = await asking('comment');
    await approve(by!, comment.id);
    await comment.done;
    const forMr = (id: string) => mrDraft(root, S, 'app', { ask: id, uploads: {}, origin });
    await expect(forMr(comment.id)).rejects.toThrow('approved a comment, not an MR');
    const mr = await asking();
    await approve(by!, mr.id);
    await mr.done;
    await forMr(mr.id);
    const later = await asking();
    await page(`/api/s/${S}/asks/${later.id}/answer`, { answer: 'decline' });
    await later.done;
    await expect(forMr(mr.id)).rejects.toThrow('asked about again');
  });
});
