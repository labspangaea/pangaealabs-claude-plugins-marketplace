import { afterAll, beforeAll, beforeEach, expect, it, setDefaultTimeout } from 'bun:test';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  LIMITS,
  carryOut,
  checkPlanned,
  obeyed,
  planActions,
  sayActions,
  sayCommand,
  type Action,
  type Did,
} from '../../../plugins/tree-web/skills/tree-web/scripts/shared/actions';
import { eventHint, signedText, type AskRecord } from './app.suite';
import { runnable } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/launcher';
import { softKey } from './softkey';
import { stubbed } from './stubbed';
import { askApp } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/appclient';
import { newSecret } from '../../../plugins/tree-web/skills/tree-web/scripts/shared/contract';
import { sendDo } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/shipping';
import { approveOnPage } from './runs.suite';
import { refusal } from './agentkit';
import { appOf, freePort, git, storePasskey, write } from './testkit';

/**
 * `tw ask --do` and `tw do`, on a stand-in for both hosts that keeps issues, comments and requests
 * in files, and a bare repo git pushes to in place of the host (`insteadOf`). actions.test.ts runs
 * it for GitHub, actions-gitlab.test.ts for GitLab. Nothing is sent out.
 */

setDefaultTimeout(30_000);
const key = await softKey();
/** How the host under test words its addresses, and its tool. */
interface Side {
  short: 'PR' | 'MR';
  web: string;
  tool: 'gh' | 'glab';
  issue: string;
  note: string;
  request: string;
  commit: string;
}
/** The whole suite against one host: called once per test file, as `stubbed` sets the environment. */
export const doSuite = (side: Side) => {
  const { dirs, root, stub, repo, tw, start, serve, clean } = stubbed();
  const PORT = freePort();
  const ORIGIN = `http://localhost:${PORT}`;
  const { web: WEB, tool } = side;
  const PROJECT = WEB.slice('https://'.length);
  const ISSUE = WEB + side.issue;
  const db = join(stub, 'db.json');
  const bare = dirs.temp('tw-do-bare-');
  interface Db {
    issue: { body: string; state: string };
    comments: { body: string }[];
    pulls: { title: string; body: string; head: string }[];
    writes: string[];
    fail?: string;
    /** The project's default branch, and its protected ones (GitLab's may hold a `*`). */
    main?: string;
    guarded?: string[];
  }
  const read = () => JSON.parse(readFileSync(db, 'utf8')) as Db;
  const change = (fn: (d: Db) => void) => {
    const d = read();
    fn(d);
    writeFileSync(db, JSON.stringify(d));
  };
  /** What both stand-ins do; `answers` is how each host words it. */
  const toolOf = (answers: string) => `#!/usr/bin/env bun
import { readFileSync, writeFileSync } from 'node:fs';
const [, , what, path] = process.argv;
const W = ${JSON.stringify(WEB)};
const DB = ${JSON.stringify(db)};
if (what === 'auth') { console.log('✓ Logged in to ' + new URL(W).hostname + ' account me (keyring)'); process.exit(0); }
const d = JSON.parse(readFileSync(DB, 'utf8'));
const save = () => writeFileSync(DB, JSON.stringify(d));
const say = (x) => { save(); console.log(JSON.stringify(x)); process.exit(0); };
const no = (code, why) => { console.error('${tool}: ' + why + ' (HTTP ' + code + ')'); process.exit(1); };
if (process.env.LOCKED) no(403, 'Forbidden');
const END = process.env.END_ASK;
if (END) writeFileSync(END, JSON.stringify({ ...JSON.parse(readFileSync(END, 'utf8')), state: 'expired' }));
${answers}
if (process.argv.includes('--method')) {
  const [kind, change] = written(JSON.parse(await Bun.stdin.text()));
  if (d.fail === kind) no(500, 'Server Error');
  await Bun.sleep(1000 * Number(process.env.HOLD ?? 0));
  d.writes.push(kind);
  if (kind === 'open') d.pulls.push(change);
  else if (kind === 'comment') d.comments.push(change);
  else Object.assign(d.issue, change);
  if (d.fail === 'after-' + kind) { save(); console.error('${tool}: timeout'); process.exit(1); }
  say({});
}
const branch = decodeURIComponent(/\\/branches\\/(.+)$/.exec(path)?.[1] ?? '');
if (branch) d.guarded?.includes(branch) ? say({ name: branch, protected: true }) : branch === 'old' ? say({ name: branch, protected: false }) : no(404, 'Not Found');
if (/^(repos\\/[^/]+|projects)\\/[^/]+$/.test(path)) say({ default_branch: d.main ?? 'main' });
if (path.includes('/protected_branches')) say((d.guarded ?? []).map((name) => ({ name })));
read();
`;
  const HUB = `
const written = (b) => path.endsWith('/pulls') ? ['open', b] : path.endsWith('/comments') ? ['comment', b] : [b.state ? 'close' : 'edit', b];
const pull = (p, i) => ({ number: i + 1, html_url: W + '/pull/' + (i + 1), title: p.title, body: p.body, state: 'open' });
const read = () => {
  if (path.includes('/pulls?')) say(d.pulls.map(pull));
  if (path.includes('/pulls/')) say(pull(d.pulls[0], 0));
  if (path.includes('/comments')) say(d.comments.map((c, i) => ({ ...c, html_url: W + '/issues/7#issuecomment-' + i, created_at: '2026-11-20T03:04:0' + i + 'Z' })));
  say({ ...d.issue, title: 'T', html_url: W + '/issues/7', created_at: '2026-11-20T03:04:05Z' });
};`;
  /** GitLab's own words: `description`, `state_event`, notes with an id, and system notes among them. */
  const LAB = `
const written = (b) => path.endsWith('/merge_requests') ? ['open', { title: b.title, body: b.description, head: b.source_branch, into: b.target_branch }]
  : path.endsWith('/notes') ? ['comment', b] : b.state_event === 'close' ? ['close', { state: 'closed' }] : ['edit', { body: b.description }];
const pull = (p, i) => ({ iid: i + 1, web_url: W + '/-/merge_requests/' + (i + 1), title: p.title, description: p.body, state: 'opened' });
const read = () => {
  if (path.includes('/merge_requests?')) say(d.pulls.map(pull));
  if (path.includes('/notes')) say([{ id: 99, body: 'changed the title', system: true, created_at: '2026-11-20T03:04:05Z' }, ...d.comments.map((c, i) => ({ id: i + 1, body: c.body, system: false, created_at: '2026-11-20T03:04:0' + i + 'Z' }))]);
  if (path.includes('/merge_requests/')) say(pull(d.pulls[0], 0));
  say({ title: 'T', description: d.issue.body, state: d.issue.state === 'open' ? 'opened' : 'closed', web_url: W + '/-/issues/7', created_at: '2026-11-20T03:04:05Z' });
};`;
  const ghBefore = process.env.TREE_WEB_GH;
  beforeAll(async () => {
    writeFileSync(join(stub, tool), toolOf(tool === 'gh' ? HUB : LAB));
    chmodSync(join(stub, tool), 0o755);
    process.env.TREE_WEB_GH = join(stub, 'gh');
    git(bare, 'init', '-q', '--bare');
    git(repo, 'remote', 'set-url', 'origin', `${WEB}.git`);
    storePasskey(root, key, ORIGIN);
    writeFileSync(
      db,
      '{"issue":{"body":"old","state":"open"},"comments":[],"pulls":[],"writes":[]}',
    );
    await start('do');
    mkdirSync(join(root, 'do/2-ship'), { recursive: true });
  });
  afterAll(() => {
    process.env.TREE_WEB_GH = ghBefore;
    clean();
  });
  const text = (name: string, body: string) => {
    write(root, { [`do/2-ship/${name}`]: body });
  };
  const session = () =>
    JSON.parse(readFileSync(join(root, 'do/session.json'), 'utf8')) as {
      repos: Parameters<typeof planActions>[1];
      requests?: object[];
    };
  const REFS = 'refs/heads/fix/21';
  beforeEach(() => {
    writeFileSync(
      db,
      '{"issue":{"body":"old","state":"open"},"comments":[],"pulls":[],"writes":[]}',
    );
    if (existsSync(join(bare, REFS))) git(bare, 'update-ref', '-d', REFS);
    text('1-mr-app.md', 'The PR text.\n');
    text('2-note.md', 'A comment.\n');
    text('3-issue.md', 'New text.\n');
  });

  /** The remote git reaches for the repo's address: a bare repo here; the name tree-web reads stays. */
  const TO_BARE = {
    TREE_WEB_PORT: PORT,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `remote.origin.url`,
    GIT_CONFIG_VALUE_0: `${WEB}.git`,
  };
  /** A git that sends what goes to the host to the bare repo. */
  const shim = join(stub, 'bin');
  beforeAll(() => {
    const real = Bun.which('git') ?? 'git';
    write(shim, {
      git: `#!/bin/sh\ncase " $* " in *" push "*|*" ls-remote "*) [ -n "$REFUSE" ] && { echo "$REFUSE" >&2; exit 128; }; exec ${real} -c "url.file://${bare}.insteadOf=${WEB}.git" "$@" ;; esac\nexec ${real} "$@"\n`,
    });
    chmodSync(join(shim, 'git'), 0o755);
  });
  const env = (more: Record<string, string> = {}) => ({
    ...TO_BARE,
    // While the test's app is away `tw` can't start one of its own, which would have none of the stand-ins.
    TREE_WEB_SETUP_PORT: 'none',
    PATH: `${shim}:${process.env.PATH ?? ''}`,
    ...more,
  });
  const app = appOf({ ...process.env, TREE_WEB_PORT: PORT });
  beforeAll(app.up);
  afterAll(app.down);
  const agent = (path: string, body?: object) =>
    askApp({ root, port: Number(PORT) }, `/api/s/do/${path}`, body);
  const record = (id: string) =>
    JSON.parse(readFileSync(join(root, 'do/asks', `${id}.json`), 'utf8')) as AskRecord;

  /** `actions` asked with `tw ask --do` and approved with the passkey; the ask's id and its card. */
  async function approved(actions: object[], again?: string) {
    const file = join(stub, 'actions.json');
    writeFileSync(file, JSON.stringify(actions));
    const how =
      again === undefined ? ['do', '--do', file, '--title', 'Ship it'] : ['--again', 'do', again];
    const run = tw(['ask', ...how, '--minutes', '1'], env());
    const asks = join(root, 'do/asks');
    const known = new Set(existsSync(asks) ? [...new Bun.Glob('*.json').scanSync(asks)] : []);
    let name: string | undefined;
    for (let i = 0; i < 200 && name === undefined; i++) {
      await Bun.sleep(50);
      if (existsSync(asks))
        name = [...new Bun.Glob('*.json').scanSync(asks)].find((x) => !known.has(x));
    }
    if (name === undefined) throw new Error(`not asked: ${(await run.done).err}`);
    const id = name.slice(0, -'.json'.length);
    const a = record(id);
    expect((await approveOnPage({ root, origin: ORIGIN, key }, 'do', id)).status).toBe(200);
    const said = await run.done;
    expect(said).toMatchObject({ code: 0 });
    expect(JSON.parse(said.out)).toMatchObject({ answer: 'approve', next: doing(id, actions) });
    return { id, said: words(actions), detail: a.detail, file: join(asks, name) };
  }
  /** The command that carries `actions` out, as `tw ask` prints it. */
  const doing = (id: string, actions: object[], more = {}) =>
    runnable(`tw do do ${id} ${words(actions).join(' ')}`, { ...process.env, ...env(), ...more });
  const words = (actions: object[]) =>
    (actions as (typeof PUSH & typeof NOTE)[]).flatMap((a) =>
      a.branch ? [a.do, PROJECT, a.branch] : [a.do, PROJECT, 'issue', String(a.issue)],
    );
  interface Out {
    done: { action: string; url: string; before?: true }[];
    failed?: { action: string; at: number; why: string };
    next?: string;
  }
  const doIt = async (
    { id, said }: { id: string; said: string[] },
    more: Record<string, string> = {},
  ) => {
    const r = await tw(['do', 'do', id, ...said], env(more)).done;
    return { code: r.code, err: r.err, out: (r.out ? JSON.parse(r.out) : { done: [] }) as Out };
  };
  const PUSH = { do: 'push', repo: 'app', branch: 'fix/21' };
  const OPEN = {
    do: 'open',
    repo: 'app',
    branch: 'fix/21',
    into: 'main',
    title: 'Fix',
    pin: '2.mr-app',
  };
  const NOTE = { do: 'comment', repo: 'app', issue: 7, pin: '2.note' };
  const CLOSE = { do: 'close', repo: 'app', issue: 7 };
  const EDIT = { do: 'edit', repo: 'app', issue: 7, pin: '2.issue' };

  it('carries out each action once, with its link, and a second run repeats nothing', async () => {
    const ask = await approved([PUSH, OPEN, NOTE, EDIT, CLOSE]);
    const sha = git(repo, 'rev-parse', 'HEAD');
    expect(ask.detail).toContain(`1. Push commit \`${sha}\` to branch \`fix/21\` of ${WEB}`);
    expect(ask.detail).toContain(`2. Open a ${side.short} in`);
    const first = await doIt(ask);
    expect(first).toMatchObject({ code: 0 });
    expect(first.out.done.map((x) => x.url)).toEqual([
      `${WEB}${side.commit}${sha}`,
      `${WEB}${side.request}1`,
      `${ISSUE}${side.note}`,
      ISSUE,
      ISSUE,
    ]);
    expect(git(bare, 'rev-parse', REFS)).toBe(sha);
    expect(read()).toMatchObject({ issue: { body: 'New text.\n', state: 'closed' } });
    const session = JSON.parse(readFileSync(join(root, 'do/session.json'), 'utf8')) as object;
    expect(session).toMatchObject({ requests: [{ repo: 'app', n: 1, state: 'open' }] });
    const again = await doIt(ask);
    expect(again.out.done.every((x) => x.before)).toBe(true);
    expect(read().writes).toEqual(['open', 'comment', 'edit', 'close']);
  });

  it('goes on after a failure half-way, also when the host took it before the answer was lost', async () => {
    const ask = await approved([NOTE, CLOSE]);
    change((d) => (d.fail = 'after-comment'));
    expect((await doIt(ask)).out.failed).toMatchObject({ action: 'comment', at: 1 });
    change((d) => (d.fail = 'close'));
    const uploads = join(stub, 'uploads 1.json');
    writeFileSync(uploads, '{}');
    const second = await doIt({ ...ask, said: [...ask.said, '--uploads', uploads] });
    expect(second.out.next).toBe(`${doing(ask.id, [NOTE, CLOSE])} --uploads '${uploads}'`);
    expect(second.code).toBe(1);
    expect(second.out).toMatchObject({ done: [{ action: 'comment' }], failed: { at: 2 } });
    change((d) => delete d.fail);
    expect((await doIt(ask)).code).toBe(0);
    expect(read().writes).toEqual(['comment', 'close']);
  });

  it('refuses a changed pin, a changed action, and an issue edited since, and writes nothing', async () => {
    const pin = await approved([NOTE]);
    const copy = join(root, `do/asks/${pin.id}/1-note.md`);
    chmodSync(copy, 0o644);
    writeFileSync(copy, 'Another comment.\n');
    expect((await doIt(pin)).err).toContain('the pinned copy of 2.note changed');

    const signed = await approved([CLOSE]);
    const rec = readFileSync(signed.file, 'utf8');
    writeFileSync(signed.file, rec.replace(/("do": "close",[^}]*?"issue": )7/, '$18'));
    expect((await doIt(signed)).err).toContain('what was signed is not this text');

    const edit = await approved([EDIT]);
    change((d) => (d.issue.body = 'someone else wrote this'));
    expect((await doIt(edit)).out.failed?.why).toContain('was edited since you asked');
    expect(read().writes).toEqual([]);
  });

  it('plans and carries out in one process: a comment counts only once there is one more of it', async () => {
    change((d) => d.comments.push({ body: 'Same words.' }));
    const { repos } = session();
    const actions = await planActions([PUSH, OPEN, NOTE, EDIT, CLOSE], repos);
    const said = sayActions(actions, repos);
    for (const line of [
      '1. Push',
      `2. Open a ${side.short}`,
      '3. Post',
      '4. Replace the text',
      '5. Close',
    ])
      expect(said).toContain(line);
    const kept = new Map<number, Did>();
    const last = actions.slice(2);
    const step = (i: number) => {
      const action = last[i]!;
      const text = action.pin === '2.note' ? 'Same words.' : 'New text.';
      return Promise.resolve({ action, repo: repos[0]!, text, did: kept.get(i) });
    };
    const put = (i: number, did: Did) => {
      kept.set(i, did);
      return Promise.resolve();
    };
    const work: Parameters<typeof carryOut>[0] = {
      actions: last.map((a) => a.do),
      step,
      start: (i, had) => put(i, { state: 'started', had }).then(() => step(i)),
      done: (i, url) => put(i, { state: 'done', url }),
      opened: () => Promise.resolve(),
    };
    const out = await carryOut(work);
    expect(out.failed).toBeUndefined();
    expect(out.done.map((x) => x.action)).toEqual(['comment', 'edit', 'close']);
    expect(read()).toMatchObject({ comments: [{}, {}], writes: ['comment', 'edit', 'close'] });
    expect((await carryOut(work)).done.every((x) => x.before)).toBe(true);
    // Whatever answers without having it on record gets nothing done.
    kept.clear();
    const deaf = await carryOut({ ...work, start: step });
    expect(deaf.failed?.why).toContain('did not put it on record');
    expect(read().writes).toHaveLength(3);
  });

  it('opens nothing from a branch that is not at the approved commit', async () => {
    const ask = await approved([OPEN]);
    expect((await doIt(ask)).out.failed?.why).toContain('is not at the approved commit');
    expect(read().writes).toEqual([]);
  });

  it('a push with no login names the project, how git went and who is logged in', async () => {
    const ask = await approved([PUSH]);
    const REFUSE = 'remote: Permission to acme/demo.git denied to other.';
    const { out } = await doIt(ask, { REFUSE });
    expect(out.failed?.why).toContain(
      'nothing was changed: the push to ' + new URL(WEB).pathname.slice(1),
    );
    expect(out.failed?.why).toContain(`${tool} uses the login me on ${new URL(WEB).hostname}`);
    expect(out.failed?.why).toContain('denied to other');
  });

  it('carries out nothing when the command does not say what was signed', async () => {
    const ask = await approved([NOTE, CLOSE]);
    const run = async (...said: string[]) => {
      const r = await doIt({ id: ask.id, said });
      expect(r).toMatchObject({ code: 2, out: { done: [] } });
      return r.err;
    };
    expect(await run()).toContain(`run it as: ${doing(ask.id, [NOTE, CLOSE])}`);
    for (const said of [
      words([NOTE]),
      words([CLOSE, NOTE]),
      words([NOTE, CLOSE, PUSH]),
      words([{ ...NOTE, issue: 8 }, CLOSE]),
      [...words([NOTE]), 'close', `${PROJECT}-other`, 'issue', '7'],
      ['comment', PROJECT, 'request', '7', ...words([CLOSE])],
      [words([NOTE, CLOSE]).join(' ')],
    ])
      expect(await run(...said)).toContain('does not say what was approved');
    expect(read().writes).toEqual([]);
    expect((await doIt(ask)).code).toBe(0);
  });

  it('the same way in this process: planned, asked, signed, carried out, each once', async () => {
    const more = env();
    const before = Object.fromEntries(Object.keys(more).map((k) => [k, process.env[k]]));
    Object.assign(process.env, more);
    try {
      // Opened by an earlier run whose answer was lost: found, not opened again, and kept by the session.
      change((d) => d.pulls.push({ title: 'Fix', body: 'The PR text.', head: 'fix/21' }));
      const all = [OPEN, NOTE, CLOSE];
      const actions = await planActions(all, session().repos);
      const { ask: id } = (await agent('asks', typed(actions))) as { ask: string };
      expect(record(id).detail).toMatch(
        /^Why\.\n\n\*\*What `tw red` says of app at \w+:\*\* nothing was proven: /,
      );
      expect(record(id).detail).toEndWith(`\n\n${sayActions(actions, session().repos)}`);
      expect((await approveOnPage({ root, origin: ORIGIN, key }, 'do', id)).status).toBe(200);
      const go = (said: string[]) =>
        sendDo((path, body) => askApp({ root, port: Number(PORT) }, path, body), {
          ...{ s: 'do', id, said, uploads: {} },
        });
      await expect(go(words([NOTE]))).rejects.toThrow('does not say what was approved');
      const out = await go(words(all));
      expect(out.done.map((x) => x.action)).toEqual(['open', 'comment', 'close']);
      expect(session().requests).toMatchObject([{ repo: 'app', n: 1 }]);
      expect(out.next).toBe('tw send do -');
      const answer = { kind: 'answer', ask: id };
      const next = `tw do do ${id} ${sayCommand(actions)}`;
      expect(eventHint(root, 'do', { ...answer, answer: 'approve' })).toEqual({ next });
      expect(eventHint(root, 'do', { ...answer, answer: 'decline' })).toEqual({});
      await go(words(all));
      expect(read().writes).toEqual(['comment', 'close']);
    } finally {
      for (const [k, v] of Object.entries(before))
        if (v === undefined) Reflect.deleteProperty(process.env, k);
        else process.env[k] = v;
    }
  });

  /** The request for typed actions, as `tw ask --do` sends it. */
  const typed = (actions: object[]) => ({
    key: newSecret(),
    do: actions,
    title: 'Ship it',
    detail: 'Why.',
  });
  const askedNow = () => [...new Bun.Glob('*.json').scanSync(join(root, 'do/asks'))].length;

  it('the app asks only for actions of the session’s own project, pinned whole, and says them itself', async () => {
    const { repos } = session();
    const [push, edit, close] = await planActions([PUSH, EDIT, CLOSE], repos);
    const before = askedNow();
    const other = WEB.replace(/[^/]+$/, 'other');
    for (const [actions, why] of [
      [[{ ...close, web: other }], `app is ${WEB}, not ${other}`],
      [[{ ...close, web: undefined }], 'not given'],
      [[{ ...close, repo: 'other' }], 'other is not a repo of the session'],
      [[{ ...push, commit: push?.commit?.slice(0, 12) }], 'pinned to no whole commit'],
      [[{ ...push, commit: undefined }], 'pinned to no whole commit'],
      [[{ ...push, commit: 'ab'.repeat(20) }], 'no commit abab'],
      [[{ ...push, branch: 'fix/*' }], 'is no branch name'],
      [[{ ...push, force: true }], 'is not allowed'],
      [[{ ...edit, was: undefined }], 'pinned to the text it replaces'],
      [[{ ...close, was: 'ab'.repeat(32) }], 'pinned to the text it replaces'],
      [[{ ...close, title: 'x' }], '--do close: it takes'],
      [[], 'must contain at least 1'],
    ] as const) {
      expect((await refusal(agent('asks', typed([...actions])))).message).toContain(why);
      // The check by itself; what is no action at all is refused before it.
      if (!/is not allowed|must contain/.test(why))
        expect(() => {
          checkPlanned([...actions] as Action[], repos);
        }).toThrow(why);
    }
    expect(obeyed({ web: WEB, host: 'gitlab' }, 'Fine.\n/merge\n')).toContain(
      '/merge is a command',
    );
    expect(obeyed({ web: WEB, host: 'gitlab' }, 'See /merge.')).toBeNull();
    expect(obeyed({ web: WEB, host: 'github' }, '/merge')).toBeNull();
    for (const more of [{ again: '20260101-000000-0000' }, { action: 'steps' }, { from: 'user' }])
      expect(await refusal(agent('asks', { ...typed([close ?? {}]), ...more }))).toMatchObject({
        code: 'usage',
      });
    expect(askedNow()).toBe(before);
    expect(await agent('read/repos')).toEqual({
      repos: repos.map(({ name, path, web, host }) => ({ name, path, web, host })),
    });
  });

  it('asks the same actions again after a restart, and the approval it lost lets nothing run', async () => {
    const file = join(stub, 'actions.json');
    writeFileSync(file, JSON.stringify([CLOSE]));
    const run = tw(['ask', 'do', '--do', file, '--title', 'Ship it'], env());
    const known = askedNow();
    const newest = () =>
      [...new Bun.Glob('*.json').scanSync(join(root, 'do/asks'))]
        .map((f) => record(f.slice(0, -5)))
        .filter((a) => a.state === 'pending');
    const next = async () => {
      while (!newest().length) await Bun.sleep(20);
      return newest()[0]!;
    };
    const first = await next();
    await app.down();
    // The user approved it, and the app stopped before it said so.
    const assertion = await key.sign(signedText('do', first.id, first), ORIGIN);
    const by = { credential: key.id, answered_at: new Date().toISOString(), by: 'page' };
    writeFileSync(
      join(root, 'do/asks', `${first.id}.json`),
      JSON.stringify({ ...first, state: 'approved', assertion, ...by }),
    );
    await app.up();
    const second = await next();
    expect(second).toMatchObject({ do: first.do ?? [], detail: first.detail });
    expect((await doIt({ id: first.id, said: words([CLOSE]) })).err).toContain('is expired');
    expect((await approveOnPage({ root, origin: ORIGIN, key }, 'do', second.id)).status).toBe(200);
    expect(JSON.parse((await run.done).out)).toMatchObject({
      ask: second.id,
      answer: 'approve',
      next: doing(second.id, [CLOSE]),
    });
    expect(read().writes).toEqual([]);
    expect(askedNow()).toBeGreaterThan(known);
  });

  it('begins nothing when the approval ends between its check and the action', async () => {
    const ask = await approved([CLOSE]);
    const said = await doIt(ask, { END_ASK: ask.file });
    expect(said.code).toBe(1);
    expect(said.out.failed?.why).toContain('is expired, not approved');
    expect(read().writes).toEqual([]);
  });

  it('Ask again signs the same actions, unless one of them would be another now', async () => {
    const file = join(stub, 'actions.json');
    writeFileSync(file, JSON.stringify([EDIT, CLOSE]));
    const short = ['--do', file, '--title', 'Later', '--minutes', '0.001'];
    const late = JSON.parse((await tw(['ask', 'do', ...short], env()).done).out) as {
      ask: string;
      answer: string;
    };
    expect(late.answer).toBe('expired');
    change((d) => (d.issue.body = 'somebody wrote this'));
    const no = await tw(['ask', '--again', 'do', late.ask], env()).done;
    expect(no.code).toBe(1);
    expect(no.err).toContain('an issue it acts on changed since it was asked');
    change((d) => (d.issue.body = 'old'));
    // The app checks it, whatever the agent part says it planned.
    const old = record(late.ask);
    const [edit, close] = old.do ?? [];
    expect(await agent(`read/again?ask=${late.ask}`)).toEqual({ do: old.do });
    for (const more of [{}, { do: [close] }, { do: [{ ...edit, was: 'ab'.repeat(32) }, close] }]) {
      const asked = agent('asks', { key: newSecret(), again: late.ask, ...more });
      expect((await refusal(asked)).message).toContain('changed since it was asked');
    }
    for (const more of [{ title: 'x' }, { detail: 'x' }, { action: 'push' }, { pins: [] }])
      expect(
        await refusal(agent('asks', { key: newSecret(), again: late.ask, do: old.do, ...more })),
      ).toMatchObject({ code: 'usage' });
    // Its record edited: the card's text is not what would be done.
    const kept = readFileSync(join(root, 'do/asks', `${late.ask}.json`), 'utf8');
    const edited = kept.replace('"detail": "', '"detail": "Nothing. ').replace(/Close the/, 'See');
    writeFileSync(join(root, 'do/asks', `${late.ask}.json`), edited);
    const asked = agent('asks', { key: newSecret(), again: late.ask, do: old.do });
    expect((await refusal(asked)).message).toContain('does not name its actions');
    writeFileSync(join(root, 'do/asks', `${late.ask}.json`), kept);
    const ask = await approved([EDIT, CLOSE], late.ask);
    expect(await agent(`read/again?ask=${ask.id}`)).toEqual({});
    expect(ask.id).not.toBe(late.ask);
    expect((await doIt(ask)).out.done.map((x) => x.action)).toEqual(['edit', 'close']);
  });

  it('one tw do at a time for an approval: another exits 3 and does nothing', async () => {
    const ask = await approved([CLOSE]);
    // Two at once, and one of them is still at the host.
    const slow = [doIt(ask, { HOLD: '1' }), doIt(ask, { HOLD: '1' })];
    const codes = (await Promise.all(slow)).sort((x, y) => x.code - y.code);
    expect(codes.map((x) => x.code)).toEqual([0, 3]);
    expect(codes[1]?.err).toContain('at work on ask');
    expect(read().writes).toEqual(['close']);
  });

  const claimOf = (said: string[], pid = process.pid) => ({
    ...{ claim: newSecret(), pid, said, uploads: {} },
  });
  const carry = (id: string, body: object) => agent(`asks/${id}/carry`, body);
  const refused = async (id: string, body: object) => (await refusal(carry(id, body))).message;

  it('a claim holds over a restart, for its own approval, until its process is gone or silent', async () => {
    const [ask, other] = [await approved([CLOSE]), await approved([CLOSE, NOTE])];
    const mine = claimOf(ask.said);
    expect(await carry(ask.id, mine)).toEqual({ actions: ['close'] });
    await app.down();
    await app.up();
    expect((await doIt(ask)).code).toBe(3);
    // Another approval's words, or its record: a claim gives neither.
    expect(await refused(other.id, mine)).toContain('does not say what was approved');
    const done = { at: 0, did: { state: 'done', url: ISSUE } };
    expect(await refused(other.id, { ...mine, ...done })).toContain('another tw is at work');
    expect(await refused(ask.id, { ...claimOf(ask.said), ...done })).toContain('at work');
    expect(record(ask.id).did ?? {}).toEqual({});
    // Silent for over 10 minutes, though its process lives.
    const late = new Date(Date.now() - 601_000).toISOString();
    const rec = record(ask.id);
    writeFileSync(ask.file, JSON.stringify({ ...rec, carrying: { ...rec.carrying, ts: late } }));
    expect((await doIt(ask)).code).toBe(0);
    // Gone.
    const gone = Bun.spawnSync(['true']).pid;
    expect(await carry(other.id, claimOf(other.said, gone))).toMatchObject({});
    expect((await doIt(other)).code).toBe(0);
  });

  it('each request is checked whole: words, uploads, order, fields; what began is kept as it was', async () => {
    const ask = await approved([NOTE, CLOSE]);
    const mine = claimOf(ask.said);
    const started = { state: 'started', had: 0 };
    for (const [more, why] of [
      [{ said: words([CLOSE]), at: 0 }, 'does not say what was approved'],
      [{ uploads: { 'x.png': '![x](/uploads/aa/x.png)' }, at: 0 }, 'no text shows it'],
      [{ at: 1 }, 'action 1 of ask'],
      [{ at: 1, did: started }, 'comes first'],
      [{ at: 2 }, 'has no action 3'],
      [{ did: started }, 'did goes with at'],
      [{ at: 0, did: { state: 'approved' } }, 'must be'],
      [{ at: 0, did: { ...started, by: 'page' } }, 'is not allowed'],
      ...['from', 'source', 'by', 'device', 'id', 'ts', 'state'].map(
        (field) => [{ [field]: 'x' }, 'is not allowed'] as const,
      ),
    ] as const)
      expect(await refused(ask.id, { ...mine, ...more })).toContain(why);
    expect(record(ask.id).did ?? {}).toEqual({});
    const first = await carry(ask.id, { ...mine, at: 0, did: started });
    const { name, path, web, host } = session().repos[0]!;
    expect(first).toEqual({
      action: record(ask.id).do?.[0],
      repo: { name, path, web, ...(host ? { host } : {}) },
      text: 'A comment.\n',
      did: started,
    });
    // Sent again, or begun again later: how many there were at first is what counts.
    expect(await carry(ask.id, { ...mine, at: 0, did: { ...started, had: 9 } })).toEqual(first);
    const done = { ...mine, at: 0, did: { state: 'done', url: ISSUE } };
    const kept = readFileSync(ask.file, 'utf8');
    writeFileSync(ask.file, kept.replace('"state": "approved"', '"state": "expired"'));
    expect(await refused(ask.id, done)).toContain('is expired, not approved');
    writeFileSync(ask.file, kept);
    expect(await carry(ask.id, done)).toEqual({});
    expect(await refused(ask.id, { ...mine, at: 0, did: started })).toContain('out already');
    expect(record(ask.id).did).toEqual({ 0: done.did } as never);
    // Neither the page's answers nor the page itself has it.
    const page = serve();
    const shown = JSON.stringify(await page.get(`s/do/asks/${ask.id}`));
    page.server.stop();
    expect(shown).not.toContain(mine.claim);
    expect(shown).not.toContain('carrying');
  });

  it('checks everything again before an action begins, not only when it is looked up', async () => {
    const start = { at: 0, did: { state: 'started' } };
    const changes: [string, (ask: { id: string; file: string }) => () => void][] = [
      [
        'the pinned copy of 2.note changed',
        ({ id }) => {
          const copy = join(root, `do/asks/${id}/1-note.md`);
          chmodSync(copy, 0o644);
          writeFileSync(copy, 'Another comment.\n');
          return () => undefined;
        },
      ],
      [
        'no passkey or no signature',
        () => {
          const file = join(root, 'passkeys.json');
          const was = readFileSync(file, 'utf8');
          rmSync(file);
          return () => {
            writeFileSync(file, was);
          };
        },
      ],
      [
        'what was signed is not this text',
        ({ file }) => {
          writeFileSync(file, readFileSync(file, 'utf8').replace('"Ship it"', '"Ship"'));
          return () => undefined;
        },
      ],
      [
        'approved after it expired',
        ({ file }) => {
          const at = new Date(Date.now() + 3_600_000).toISOString();
          const rec = JSON.parse(readFileSync(file, 'utf8')) as object;
          writeFileSync(file, JSON.stringify({ ...rec, answered_at: at }));
          return () => undefined;
        },
      ],
      [
        'not the approved',
        () => {
          const file = join(root, 'do/session.json');
          const was = readFileSync(file, 'utf8');
          writeFileSync(file, was.replaceAll(`"${WEB}"`, `"${WEB}-other"`));
          return () => {
            writeFileSync(file, was);
          };
        },
      ],
      [
        'was asked about again since',
        ({ id }) => {
          const later = { ...record(id), id: '20990101-000000-0000', created: '2099-01-01T00:00' };
          const file = join(root, 'do/asks', `${later.id}.json`);
          writeFileSync(file, JSON.stringify(later));
          return () => {
            rmSync(file);
          };
        },
      ],
    ];
    for (const [why, change] of changes) {
      const ask = await approved([NOTE]);
      const mine = claimOf(ask.said);
      expect(await carry(ask.id, { ...mine, at: 0 })).toMatchObject({ text: 'A comment.\n' });
      const back = change(ask);
      expect(await refused(ask.id, { ...mine, ...start })).toContain(why);
      expect(await refused(ask.id, { ...mine, at: 0 })).toContain(why);
      back();
      expect(record(ask.id).did ?? {}).toEqual({});
    }
    expect(read().writes).toEqual([]);
  });

  it('a stranger on the port that says approved, and an app that goes away in between, get nothing done', async () => {
    const ask = await approved([CLOSE]);
    const yes = { action: record(ask.id).do?.[0], text: '', repo: { path: repo, web: WEB } };
    const asked: string[] = [];
    const stranger = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: (req) => {
        const { pathname } = new URL(req.url);
        asked.push(pathname);
        if (pathname === '/health')
          return Response.json({ ok: true, pid: 1, contract: ['1.0'], agent_proof: newSecret() });
        return Response.json({ actions: ['close'], ...yes, did: { state: 'started' } });
      },
    });
    const forged = await doIt(ask, { TREE_WEB_PORT: String(stranger.port) });
    expect(forged).toMatchObject({ code: 1, out: { done: [] } });
    expect(forged.err).toContain('is not the tree-web app');
    expect([...new Set(asked)]).toEqual(['/health']);
    void stranger.stop(true);

    // The port changes hands after the proof: the answer has no signature.
    const between = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => Response.json({ actions: ['close'], ...yes, did: { state: 'started' } }),
    });
    const fetched = globalThis.fetch;
    const swapped = Object.assign(
      (url: string, init?: RequestInit) =>
        fetched(
          url.includes('/carry') ? url.replace(`127.0.0.1:${PORT}`, between.url.host) : url,
          init,
        ),
      { preconnect: fetched.preconnect },
    );
    globalThis.fetch = swapped as typeof fetch;
    try {
      const go = sendDo((path, body) => askApp({ root, port: Number(PORT) }, path, body), {
        ...{ s: 'do', id: ask.id, said: ask.said, uploads: {} },
      });
      await expect(go).rejects.toThrow('is not the tree-web app');
    } finally {
      globalThis.fetch = fetched;
      void between.stop(true);
    }
    expect(read().writes).toEqual([]);
    expect(record(ask.id).did).toBeUndefined();

    // Off, and it can't be started.
    await app.down();
    const off = await doIt(ask);
    await app.up();
    expect(off).toMatchObject({ code: 1, out: { done: [] } });
    expect(read().writes).toEqual([]);
    expect((await doIt(ask)).code).toBe(0);
  });

  it('the app killed while the host works: on record first, waited for, and done once', async () => {
    const ask = await approved([NOTE, CLOSE]);
    const run = doIt(ask, { HOLD: '2' });
    while (!record(ask.id).did) await Bun.sleep(20);
    expect(record(ask.id).did).toEqual({ 0: { state: 'started', had: 0 } } as never);
    expect(read().writes).toEqual([]);
    await app.down();
    await Bun.sleep(1000);
    await app.up();
    expect(await run).toMatchObject({ code: 0 });
    expect(read().writes).toEqual(['comment', 'close']);
    expect(record(ask.id).did).toMatchObject({ 0: { state: 'done' }, 1: { state: 'done' } });
    expect(record(ask.id).carrying).toBeUndefined();
  });

  it('killed after the host took it: the next one looks first and repeats nothing', async () => {
    const ask = await approved([NOTE]);
    const run = tw(['do', 'do', ask.id, ...ask.said], env({ HOLD: '1' }));
    while (!read().writes.length) await Bun.sleep(20);
    run.kill();
    await run.done;
    const next = await doIt(ask);
    expect(next).toMatchObject({ code: 0, out: { done: [{ action: 'comment' }] } });
    expect(read().writes).toEqual(['comment']);
  });

  it('tw watch hands on an approval of typed actions with the whole command, and no other answer', async () => {
    const ask = await approved([CLOSE]);
    const page = serve();
    const watch = tw(['watch', 'do'], env(page.env));
    await Bun.sleep(1500);
    const answer = { ts: 't', from: 'user', kind: 'answer', answer: 'approve' };
    const lines = [{ ask: 'r-unknown' }, { ask: ask.id, answer: 'decline' }, { ask: ask.id }];
    appendFileSync(
      join(root, 'do/chat.jsonl'),
      lines.map((l) => `${JSON.stringify({ ...answer, ...l })}\n`).join(''),
    );
    await Bun.sleep(1000);
    const session = join(root, 'do/session.json');
    const was = readFileSync(session, 'utf8');
    writeFileSync(session, JSON.stringify({ ...(JSON.parse(was) as object), closed: 't' }));
    const { out } = await watch.done;
    page.server.stop();
    writeFileSync(session, was);
    const said = out
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as object);
    const next = doing(ask.id, [CLOSE], page.env);
    expect(said).toEqual([{ ...answer, ask: ask.id, s: 'do', next }]);
  });

  it('says each action in words, a branch name the shell would read in quotes', () => {
    const at = { repo: 'app', web: WEB };
    const said = sayCommand([
      { do: 'push', branch: "a;b'$(c)", ...at },
      { do: 'comment', request: 8, ...at },
    ]);
    expect(said).toBe(`push ${PROJECT} 'a;b'\\''$(c)' comment ${PROJECT} request 8`);
  });

  it('leaves a default or protected branch, a merge, a force and a deletion to the user', async () => {
    const { repos } = session();
    const why = (action: object) =>
      planActions([action], repos).then(
        () => 'asked',
        (err: unknown) => String(err),
      );
    change((d) => Object.assign(d, { main: 'trunk', guarded: ['release', 'stable/*'] }));
    expect(await why({ ...PUSH, branch: 'trunk' })).toContain(
      `trunk is the default branch of ${WEB}`,
    );
    expect(await why({ ...PUSH, branch: 'release' })).toContain(`release is a protected branch of`);
    if (tool === 'glab')
      expect(await why({ ...PUSH, branch: 'stable/9' })).toContain('is a protected');
    for (const bad of [
      { do: 'merge', repo: 'app', request: 1 },
      { do: 'delete', repo: 'app', branch: 'fix/21' },
      { ...PUSH, force: true },
      { ...PUSH, branch: ':fix/21' },
      { ...PUSH, branch: 'fix/21 fix/22' },
      { ...PUSH, branch: 'fix/*' },
      { ...PUSH, branch: '-f' },
      { ...PUSH, branch: ['fix/21', 'fix/22'] },
      { ...PUSH, commit: 'HEAD HEAD~1' },
      { ...PUSH, branch: 'trunk' },
    ])
      expect(await why(bad)).toContain(LIMITS);
    for (const branch of ['fix/21', 'old', 'main'])
      expect(await why({ ...PUSH, branch })).toBe('asked');
  });

  it('a branch that became protected since the approval is not pushed to, nor one nobody can tell about', async () => {
    const ask = await approved([PUSH]);
    change((d) => (d.guarded = ['fix/21']));
    expect((await doIt(ask)).out.failed?.why).toContain('fix/21 is a protected branch');
    change((d) => delete d.guarded);
    const { out } = await doIt(ask, { LOCKED: '1' });
    expect(out.failed?.why).toContain("can't see");
    expect(out.failed?.why).toContain(`${tool} uses the login me`);
    expect(existsSync(join(bare, REFS))).toBe(false);
    expect((await doIt(ask)).code).toBe(0);
  });

  it('a push takes nothing along from the git settings: no push option, and no second address', async () => {
    const ask = await approved([PUSH]);
    git(repo, 'config', 'push.pushOption', 'merge_request.create');
    expect(await doIt(ask)).toMatchObject({ code: 0 });
    git(repo, 'config', '--unset', 'push.pushOption');
    git(bare, 'update-ref', '-d', REFS);
    const other = await approved([PUSH]);
    git(repo, 'config', '--add', 'remote.origin.pushurl', `${WEB}.git`);
    git(repo, 'config', '--add', 'remote.origin.pushurl', `${WEB}-other.git`);
    const said = (await doIt(other)).out.failed?.why;
    git(repo, 'config', '--unset-all', 'remote.origin.pushurl');
    expect(said).toContain('pushes to more than one address');
    expect(existsSync(join(bare, REFS))).toBe(false);
  });

  it('a write the login may not do names who is logged in', async () => {
    const ask = await approved([CLOSE]);
    const { out } = await doIt(ask, { LOCKED: '1' });
    expect(out.failed).toMatchObject({ action: 'close', at: 1 });
    expect(out.failed?.why).toContain(`${tool} uses the login me`);
    expect(read().writes).toEqual([]);
  });

  it('asks for nothing else: no other verb, field, branch name or unfinished text', async () => {
    const asked = async (action: object) => {
      const file = join(stub, 'bad.json');
      writeFileSync(file, JSON.stringify([action]));
      const r = await tw(['ask', 'do', '--do', file, '--title', 'x', '--minutes', '0.01'], env())
        .done;
      return r.err;
    };
    expect(await asked({ do: 'merge', repo: 'app', request: 1 })).toContain('must be one of');
    expect(await asked({ ...PUSH, force: true })).toContain('not allowed');
    expect(await asked({ ...PUSH, issue: 7 })).toContain('it takes do, repo, branch, commit');
    expect(await asked({ ...PUSH, branch: '-x..y' })).toContain('is no branch name');
    expect(await asked({ do: 'comment', repo: 'app', pin: '2.note' })).toContain('one of them');
    text('2-note.md', '<!-- write: this -->');
    expect(await asked(NOTE)).toContain('parts to write');
    git(repo, 'remote', 'set-url', 'origin', 'git@gitlab.example.com:g/demo.git');
    rmSync(join(root, 'do/session.json'));
    await start('do');
    text('2-note.md', 'Fine.\n/merge\n');
    expect(await asked(NOTE)).toContain('/merge is a command to GitLab');
  });
};
