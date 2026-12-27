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
  planActions,
  sayActions,
  sayCommand,
} from '../../../plugins/tree-web/skills/tree-web/scripts/actions';
import {
  ask,
  askDo,
  doApproved,
  eventHint,
  loadSession,
  signedText,
  whyNotDo,
} from '../../../plugins/tree-web/skills/tree-web/scripts/tw';
import { withLongLock } from '../../../plugins/tree-web/skills/tree-web/scripts/lock';
import { runnable } from '../../../plugins/tree-web/skills/tree-web/scripts/verbs';
import { softKey } from './softkey';
import { stubbed } from './stubbed';
import { git, storePasskey, write } from './testkit';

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
  const { dirs, root, stub, repo, tw, start, clean } = stubbed();
  const PORT = '4999';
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
${answers}
if (process.argv.includes('--method')) {
  const [kind, change] = written(JSON.parse(await Bun.stdin.text()));
  if (d.fail === kind) no(500, 'Server Error');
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
  if (path.includes('/comments')) say(d.comments.map((c, i) => ({ ...c, html_url: W + '/issues/7#issuecomment-' + i, created_at: 't' + i })));
  say({ ...d.issue, title: 'T', html_url: W + '/issues/7', created_at: 't' });
};`;
  /** GitLab's own words: `description`, `state_event`, notes with an id, and system notes among them. */
  const LAB = `
const written = (b) => path.endsWith('/merge_requests') ? ['open', { title: b.title, body: b.description, head: b.source_branch, into: b.target_branch }]
  : path.endsWith('/notes') ? ['comment', b] : b.state_event === 'close' ? ['close', { state: 'closed' }] : ['edit', { body: b.description }];
const pull = (p, i) => ({ iid: i + 1, web_url: W + '/-/merge_requests/' + (i + 1), title: p.title, description: p.body, state: 'opened' });
const read = () => {
  if (path.includes('/merge_requests?')) say(d.pulls.map(pull));
  if (path.includes('/notes')) say([{ id: 99, body: 'changed the title', system: true, created_at: 't' }, ...d.comments.map((c, i) => ({ id: i + 1, body: c.body, system: false, created_at: 't' + i }))]);
  if (path.includes('/merge_requests/')) say(pull(d.pulls[0], 0));
  say({ title: 'T', description: d.issue.body, state: d.issue.state === 'open' ? 'opened' : 'closed', web_url: W + '/-/issues/7', created_at: 't' });
};`;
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
    mkdirSync(join(root, 'do/1-ship'), { recursive: true });
  });
  afterAll(() => {
    Reflect.deleteProperty(process.env, 'TREE_WEB_GH');
    clean();
  });
  const text = (name: string, body: string) => {
    write(root, { [`do/1-ship/${name}`]: body });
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
    PATH: `${shim}:${process.env.PATH ?? ''}`,
    ...more,
  });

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
    const a = JSON.parse(readFileSync(join(asks, name), 'utf8')) as Parameters<
      typeof signedText
    >[2];
    const assertion = await key.sign(signedText('do', id, a), ORIGIN);
    const by = { credential: key.id, answered_at: new Date().toISOString(), by: 'page' };
    writeFileSync(join(asks, name), JSON.stringify({ ...a, state: 'approved', assertion, ...by }));
    const said = await run.done;
    expect(said).toMatchObject({ code: 0 });
    expect(JSON.parse(said.out)).toMatchObject({ answer: 'approve', next: doing(id, actions) });
    return { id, said: words(actions), detail: a.detail, file: join(asks, name) };
  }
  /** The command that carries `actions` out, as `tw ask` prints it. */
  const doing = (id: string, actions: object[]) =>
    runnable(`tw do do ${id} ${words(actions).join(' ')}`, { ...process.env, ...env() });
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
    pin: '1.mr-app',
  };
  const NOTE = { do: 'comment', repo: 'app', issue: 7, pin: '1.note' };
  const CLOSE = { do: 'close', repo: 'app', issue: 7 };
  const EDIT = { do: 'edit', repo: 'app', issue: 7, pin: '1.issue' };

  it('carries out each action once, with its link, and a second run repeats nothing', async () => {
    const ask = await approved([PUSH, OPEN, NOTE, EDIT, CLOSE]);
    const sha = git(repo, 'rev-parse', 'HEAD');
    expect(ask.detail).toContain(
      `1. Push commit \`${sha.slice(0, 7)}\` to branch \`fix/21\` of ${WEB}`,
    );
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
    expect((await doIt(pin)).err).toContain('the pinned copy of 1.note changed');

    const signed = await approved([CLOSE]);
    const rec = readFileSync(signed.file, 'utf8');
    writeFileSync(signed.file, rec.replace(/("do":"close",[^}]*?"issue":)7/, '$18'));
    expect((await doIt(signed)).err).toContain('what was signed is not this text');

    const edit = await approved([EDIT]);
    change((d) => (d.issue.body = 'someone else wrote this'));
    expect((await doIt(edit)).out.failed?.why).toContain('was edited since you asked');
    expect(read().writes).toEqual([]);
  });

  it('plans and carries out in one process: a comment counts only once there is one more of it', async () => {
    change((d) => d.comments.push({ body: 'Same words.' }));
    const { repos } = loadSession(root, 'do');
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
    const kept = new Map<number, object>();
    const work: Parameters<typeof carryOut>[1] = {
      check: () =>
        Promise.resolve({ repos, text: (pin) => (pin === '1.note' ? 'Same words.' : 'New text.') }),
      did: (i) => kept.get(i) as ReturnType<Parameters<typeof carryOut>[1]['did']>,
      mark: (i, did) => void kept.set(i, did),
      opened: () => Promise.resolve(),
    };
    const out = await carryOut(actions.slice(2), work);
    expect(out.failed).toBeUndefined();
    expect(out.done.map((x) => x.action)).toEqual(['comment', 'edit', 'close']);
    expect(read()).toMatchObject({ comments: [{}, {}], writes: ['comment', 'edit', 'close'] });
    expect((await carryOut(actions.slice(2), work)).done.every((x) => x.before)).toBe(true);
    const moved = await carryOut([{ ...actions[2]!, web: `${WEB}-other` }], work);
    expect(moved.failed?.why).toContain('not the approved');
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
      const file = join(stub, 'actions.json');
      writeFileSync(file, JSON.stringify([NOTE, CLOSE]));
      const typed = await askDo(root, 'do', file, 'Why.', []);
      expect(typed.detail).toStartWith('Why.\n\n');
      let id = '';
      const asked = ask(
        root,
        'do',
        { ...typed, title: 'Ship it', minutes: 1, origin: ORIGIN, exact: true },
        (x) => (id = x),
      );
      while (!id) await Bun.sleep(20);
      const name = join(root, 'do/asks', `${id}.json`);
      const a = JSON.parse(readFileSync(name, 'utf8')) as Parameters<typeof signedText>[2];
      expect(await whyNotDo(root, 'do', a)).toBeNull();
      const assertion = await key.sign(signedText('do', id, a), ORIGIN);
      const by = { credential: key.id, answered_at: new Date().toISOString(), by: 'page' };
      writeFileSync(name, JSON.stringify({ ...a, state: 'approved', assertion, ...by }));
      expect(await asked).toMatchObject({ answer: 'approve' });
      const go = (said: string[]) =>
        doApproved(root, 'do', id, { origin: ORIGIN, uploads: {}, said });
      await expect(go(words([NOTE]))).rejects.toThrow('does not say what was approved');
      const out = await go(words([NOTE, CLOSE]));
      expect(out.done.map((x) => x.action)).toEqual(['comment', 'close']);
      expect(out.next).toBe('tw send do -');
      const answer = { kind: 'answer', ask: id };
      const next = `tw do do ${id} ${sayCommand(typed.actions)}`;
      expect(eventHint(root, 'do', { ...answer, answer: 'approve' })).toEqual({ next });
      expect(eventHint(root, 'do', { ...answer, answer: 'decline' })).toEqual({});
      await go(words([NOTE, CLOSE]));
      expect(read().writes).toHaveLength(2);
    } finally {
      for (const [k, v] of Object.entries(before))
        if (v === undefined) Reflect.deleteProperty(process.env, k);
        else process.env[k] = v;
    }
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
    const ask = await approved([EDIT, CLOSE], late.ask);
    expect(ask.id).not.toBe(late.ask);
    expect((await doIt(ask)).out.done.map((x) => x.action)).toEqual(['edit', 'close']);
  });

  it('one tw do at a time for an approval: another exits 3 and does nothing', async () => {
    const ask = await approved([CLOSE]);
    await withLongLock(root, `do.do-${ask.id}`, 0, async () => {
      const second = await doIt(ask);
      expect(second.code).toBe(3);
      expect(second.err).toContain('at work on ask');
    });
    expect(read().writes).toEqual([]);
    expect((await doIt(ask)).code).toBe(0);
  });

  it('tw watch hands on an approval of typed actions with the whole command, and no other answer', async () => {
    const ask = await approved([CLOSE]);
    const watch = tw(['watch', 'do'], env());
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
    writeFileSync(session, was);
    const said = out
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as object);
    expect(said).toEqual([{ ...answer, ask: ask.id, s: 'do', next: doing(ask.id, [CLOSE]) }]);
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
    const { repos } = loadSession(root, 'do');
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
    expect(await asked({ do: 'comment', repo: 'app', pin: '1.note' })).toContain('one of them');
    text('2-note.md', '<!-- write: this -->');
    expect(await asked(NOTE)).toContain('parts to write');
    git(repo, 'remote', 'set-url', 'origin', 'git@gitlab.example.com:g/demo.git');
    rmSync(join(root, 'do/session.json'));
    await start('do');
    text('2-note.md', 'Fine.\n/merge\n');
    expect(await asked(NOTE)).toContain('/merge is a command to GitLab');
  });
};
