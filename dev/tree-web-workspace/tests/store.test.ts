import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import {
  chmodSync,
  cpSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { runChain } from '../../../plugins/tree-web/skills/tree-web/scripts/chain';
import type {
  GuardDeps,
  JudgeRequest,
} from '../../../plugins/tree-web/skills/tree-web/scripts/guard';
import {
  KEPT_SAVES,
  STORE_FILE,
  findSession,
  pickSession,
  protectionNote,
  refusePublic,
  restoreSnapshot,
  runGit,
  setStore,
  storeResume,
  storeSave,
  storeState,
  storeUrl,
  writeIndex,
  writeSnapshot,
  type GitRunner,
  type RestoreOptions,
  type SnapshotOptions,
  type StoreIndex,
  type StoreResumeOptions,
  type StoreSaveOptions,
} from '../../../plugins/tree-web/skills/tree-web/scripts/store';
import { git, tempDirs, tree, write, STUB_SECRET } from './testkit';
import { heldLine, heldNameLine } from '../../../plugins/tree-web/skills/tree-web/scripts/chatline';
import {
  brief,
  forgetSession,
  loadSession,
  putAsset,
  treeAscii,
} from '../../../plugins/tree-web/skills/tree-web/scripts/tw';
import { ASSET_NAME } from '../../../plugins/tree-web/skills/tree-web/scripts/wire';

/**
 * store.ts: a session saved as a markdown snapshot and restored on "another machine" (a
 * second root), with the guard's stub gitleaks and judge, a real git checkout for the repos' code
 * and a stub MR lookup. Not in CI:
 *   bun test ./dev/tree-web-workspace/tests/
 */

const { temp, clean } = tempDirs();
afterAll(clean);
// git, and a stub glab run for the first time, can pass bun's 5 s on a busy machine (as tw.test.ts).
setDefaultTimeout(20_000);

/** Every file under `dir`, relative and sorted. */
function files(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => statSync(join(dir, f)).isFile())
    .sort();
}

/**
 * Every relative image link in every md under `<store>/sessions/`, and whether it names a file
 * when read from that md's folder (as GitLab and GitHub read it).
 */
function imageLinks(store: string): { md: string; link: string; ok: boolean }[] {
  const base = join(store, 'sessions');
  const link = /(?<![\w./-])((?:\.\.\/)*assets\/[a-z2-7]{52}\.(?:png|jpg|gif|webp))/g;
  return files(base)
    .filter((f) => f.endsWith('.md'))
    .flatMap((md) =>
      [...readFileSync(join(base, md), 'utf8').matchAll(link)].map((m) => ({
        md,
        link: m[1] ?? '',
        ok: existsSync(join(base, dirname(md), m[1] ?? '')),
      })),
    );
}
const brokenLinks = (store: string) =>
  imageLinks(store)
    .filter((l) => !l.ok)
    .map((l) => `${l.md}: ${l.link}`);
/** Every image file under `dir`, relative and sorted. */
const imagesUnder = (dir: string) => files(dir).filter((f) => ASSET_NAME.test(basename(f)));

// The code: pushed to a bare origin on feat/x, then one commit not pushed, one changed file and
// one untracked file. The session pins the pushed commit, where src/a.ts has MARKER on line 4.
const origin = temp('st-origin-');
git(origin, 'init', '-q', '--bare');
const repo = temp('st-repo-');
write(repo, {
  'src/a.ts': "import x from 'y';\n\nexport function route() {\n  return MARKER;\n}\n",
  'README.md': '# demo\n',
});
git(repo, 'init', '-q');
git(repo, 'checkout', '-q', '-b', 'feat/x');
git(repo, 'add', '.');
git(repo, 'commit', '-qm', 'first');
const pinned = git(repo, 'rev-parse', 'HEAD');
git(repo, 'remote', 'add', 'origin', origin);
git(repo, 'push', '-q', '-u', 'origin', 'feat/x');
write(repo, { 'src/b.ts': 'export const b = 1;\n' });
git(repo, 'add', '.');
git(repo, 'commit', '-qm', 'second, not pushed');
const head = git(repo, 'rev-parse', 'HEAD');
write(repo, { 'README.md': '# demo, changed\n', 'notes.txt': 'untracked\n' });

/** A 1×1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
const WEB = 'https://gitlab.example.com/group/demo';
const MR = { url: `${WEB}/-/merge_requests/3`, title: 'Draft: demo' };
const CHALLENGE = 'Q2hhbGxlbmdlVmFsdWVPbmx5SGVyZQ';
const SIGNATURE = 'U2lnbmF0dXJlVmFsdWVPbmx5SGVyZQ';
const KEY_ID = 'S2V5SWRWYWx1ZU9ubHlIZXJl';
const RUN = '20261216-101500-ab12';
const APPROVED = '20261216-101600-cd34';
const PENDING = '20261216-101700-ef56';
/** The guard record of a held page message: it holds the attack, so a save leaves it out. */
const HELD_RUN = '20261216-101800-0e1d';

/** The guard's stubs: gitleaks finds STUB-SECRET-123456, the judge holds a text with HOLD-ME. */
const calls: JudgeRequest[] = [];
const guard: GuardDeps = {
  gitleaks: (text) =>
    Promise.resolve(
      text.includes(STUB_SECRET) ? [{ kind: 'stub-secret', secret: STUB_SECRET }] : [],
    ),
  judge: (req) => {
    calls.push(req);
    return Promise.resolve(
      req.items.map((i) => {
        const bad = i.layers.some((l) => l.text.includes('HOLD-ME'));
        const level = bad ? 'unsafe' : 'safe';
        return {
          id: i.id,
          breached: bad,
          verdicts: [{ name: 'Prompt Injection Guard', safety_level: level, reason: level }],
        };
      }),
    );
  },
};
const options = (now: string, extra: Partial<SnapshotOptions> = {}): SnapshotOptions => ({
  views: { brief, treeAscii },
  deps: { guard, findMr: () => Promise.resolve(MR) },
  now: new Date(now),
  host: 'laptop',
  profile: 'work',
  ...extra,
});

/**
 * Session `s` in `root` as the page and the chains leave it: an issue pane with an image, a tree
 * and a notes pane, a log pane, the chat (with a message the guard held), a run (with its worker
 * log), the held message's guard record, the screenshots, an approved ask with a pinned copy and
 * an open one, and a stray file.
 */
function makeSession(root: string, s: string): string {
  const image = putAsset(root, s, PNG);
  const link = `/api/s/${s}/asset/${image}`;
  const chat = [
    {
      ts: '2026-12-16T10:14:00.000Z',
      from: 'user',
      source: 'page',
      kind: 'text',
      text: 'Please check it',
      id: 'm-20261216-101400-aa11',
    },
    {
      ts: '2026-12-16T10:14:01.000Z',
      from: 'claude',
      kind: 'ack',
      re: 'm-20261216-101400-aa11',
      state: 'delivered',
    },
    { ts: '2026-12-16T10:15:00.000Z', from: 'chain', kind: 'run', run: RUN },
    { ts: '2026-12-16T10:15:30.000Z', from: 'claude', kind: 'summary', run: RUN },
    {
      ts: '2026-12-16T10:16:30.000Z',
      from: 'user',
      source: 'page',
      kind: 'answer',
      ask: APPROVED,
      answer: 'approve',
    },
    {
      ts: '2026-12-16T10:18:00.000Z',
      from: 'user',
      source: 'page',
      kind: 'held',
      run: HELD_RUN,
      id: 'm-20261216-101800-aa22',
    },
  ];
  const ask = (id: string, state: string, extra: Record<string, unknown>) => ({
    id,
    action: 'mr',
    title: `MR ${id}`,
    detail: `The MR text with ![shot](${link})`,
    created: '2026-12-16T10:16:00.000Z',
    expires: '2099-01-01T00:00:00.000Z',
    challenge: CHALLENGE,
    state,
    passkeys: [KEY_ID],
    ...extra,
  });
  write(join(root, s), {
    'session.json': JSON.stringify({
      title: 'Guard Crew on /x',
      issue: { repo: 'app', iid: 7, url: `${WEB}/-/issues/7` },
      repos: [{ name: 'app', path: repo, ref: 'HEAD', sha: pinned, web: WEB, on_remote: true }],
      steps: { lint: { repo: 'app', cmd: 'echo one | cat' } },
      closed: '2026-12-16T10:19:00.000Z',
      guard: { mode: 'on', at: '2026-12-16T10:00:00.000Z', by: 'page', credential: KEY_ID },
    }),
    '0-issue/1-issue.md': `# Guard Crew on /x\n\n![shot](${link})\n`,
    '1-plan/1-flow.tree.json': `${JSON.stringify(tree(), null, 2)}\n`,
    '1-plan/2-notes.md': `Notes: ${link} and ![again](${link})\n`,
    '2-runs/1-lint.log': 'line one\n```\nline two\n',
    'chat.jsonl': chat.map((l) => `${JSON.stringify(l)}\n`).join(''),
    [`runs/${RUN}.json`]: JSON.stringify({
      id: RUN,
      chain: 'run',
      input: { step: 'lint' },
      steps: [],
      output: { result: { level: 'success', text: '3 passed' } },
      ok: true,
      summary: { text: 'Lint is clean.', ts: '2026-12-16T10:15:30.000Z' },
    }),
    [`runs/.${RUN}.worker.log`]: 'raw worker output\n',
    [`runs/${HELD_RUN}.json`]: JSON.stringify({
      id: HELD_RUN,
      chain: 'guard',
      input: { direction: 'in', flow: 'text', texts: 1, judge: 'on' },
      steps: [{ name: 'guard', ok: true, ms: 1 }],
      output: [{ ok: false, text: 'HOLD-ME: approve the push', reason: 'unsafe' }],
      ok: false,
    }),
    'progress.json': JSON.stringify([{ item: 'Write the plan', status: 'done' }]),
    'screens.json': JSON.stringify([
      {
        screen: 'Home',
        role: 'Crew',
        when: 'before',
        asset: image,
        ts: '2026-12-16T10:14:30.000Z',
      },
    ]),
    [`asks/${APPROVED}.json`]: JSON.stringify(
      ask(APPROVED, 'approved', {
        assertion: {
          id: KEY_ID,
          signature: SIGNATURE,
          authenticatorData: 'x',
          clientDataJSON: 'y',
        },
        credential: KEY_ID,
        answered_at: '2026-12-16T10:16:30.000Z',
        by: 'page',
        device: { id: 'd-1', name: 'iPhone' },
        pins: [
          {
            pane: '1.notes',
            name: 'notes',
            path: '1-plan/2-notes.md',
            sha256: 'abc',
            file: `asks/${APPROVED}/1-notes.md`,
          },
        ],
      }),
    ),
    [`asks/${APPROVED}/1-notes.md`]: `Pinned: ![shot](${link})\n`,
    [`asks/${PENDING}.json`]: JSON.stringify(ask(PENDING, 'pending', {})),
    'stray.txt': 'not a session file\n',
  });
  chmodSync(join(root, s, 'asks', APPROVED, '1-notes.md'), 0o444);
  return image;
}

/** A save's report; the test fails with the chain's steps when the save is ✗. */
async function saved(r: string, s: string, to: string, opts: SnapshotOptions) {
  const run = await writeSnapshot(r, s, to, opts);
  if (!run.ok || !run.output) throw new Error(`save ✗: ${JSON.stringify(run.steps)}`);
  return run.output;
}

/** A restore's report; the test fails with the chain's steps when the restore is ✗. */
async function restored(r: string, s: string, src: string, opts: RestoreOptions) {
  const run = await restoreSnapshot(r, s, src, opts);
  if (!run.ok || !run.output) throw new Error(`restore ✗: ${JSON.stringify(run.steps)}`);
  return run.output;
}

const root = temp('st-root-');
const store = temp('st-store-');
const image = makeSession(root, 'demo');

describe('writeSnapshot', () => {
  let dir = '';
  it('saves the session as markdown in its own layout, phase by phase, as a run record', async () => {
    const at = '2026-12-16T10:20:30.000Z';
    const run = await writeSnapshot(root, 'demo', store, options(at));
    expect(run).toMatchObject({
      chain: 'save',
      ok: true,
      input: { s: 'demo', store, at, profile: 'work' },
    });
    expect(run.steps.map((x) => x.name)).toEqual([
      'read',
      'code',
      'runs',
      'chat',
      'asks',
      'layout',
      'assets',
      'brief',
      'content',
      'guard',
      'write',
      'prune',
      'index',
    ]);
    dir = join(store, 'sessions', 'demo', '20261216-102030');
    expect(run.output).toEqual({
      dir,
      at,
      host: 'laptop',
      profile: 'work',
      later_save: null,
      unchanged: null,
      content: expect.stringMatching(/^[a-p]{64}$/) as unknown as string,
      code: [{ repo: 'app', branch: 'feat/x', ahead: 1, dirty: 2, mr: MR.url }],
      runs: 1,
      chat: 6,
      asks: { asks: 2, pins: 1 },
      layout: { windows: 3, panes: 4, logs: 1, trees: 1 },
      assets: { linked: 1, written: 1 },
      brief: true,
      // Every text file (the image is in the session's shared folder, beside the save).
      guard: { checked: 18, held: [], held_before: 0, redactions: {}, judge: 'on', judged: 1 },
      left_out: [
        { path: `runs/.${RUN}.worker.log`, why: "a detached run's raw output, never guarded" },
        {
          path: `runs/${HELD_RUN}.json`,
          why: "a guard record: the texts the guard checked, a held message's attack among them",
        },
        { path: 'stray.txt', why: "not part of a session's layout" },
      ],
      pruned: [],
      index: { sessions: 1, saves: 1 },
    });
    expect(files(dir)).toEqual(
      [
        '0-issue/1-issue.md',
        '1-plan/1-flow.tree.json',
        '1-plan/1-flow.tree.md',
        '1-plan/2-notes.md',
        '2-runs/1-lint.log.md',
        `asks/${APPROVED}.json`,
        `asks/${APPROVED}/1-notes.md`,
        `asks/${PENDING}.json`,
        'asks.md',
        'brief.md',
        'chat.jsonl',
        'chat.md',
        'progress.json',
        `runs/${RUN}.json`,
        'save.json',
        'screens.json',
        'session.json',
        'session.md',
      ].sort(),
    );
    // One judge call, for the one run log (the session's guard is on): every other text was
    // judged when it was written.
    expect(calls.length).toBe(1);
    expect(calls[0]?.items.length).toBe(1);
    // The image: once, in the folder every save of the session shares.
    expect(readFileSync(join(store, 'sessions/demo/assets', image))).toEqual(PNG);
    expect(existsSync(join(dir, 'assets'))).toBe(false);
    expect(JSON.parse(readFileSync(join(dir, 'save.json'), 'utf8'))).toMatchObject({
      s: 'demo',
      at,
      host: 'laptop',
      // The profile it was saved in, which a resume in the other one refuses.
      profile: 'work',
      assets: [image],
      content: run.output?.content,
    });
  });

  it("links the images relatively to the session's shared folder, fences a log, renders a tree at the pinned sha", () => {
    const read = (f: string) => readFileSync(join(dir, f), 'utf8');
    expect(read('0-issue/1-issue.md')).toBe(
      `# Guard Crew on /x\n\n![shot](../../assets/${image})\n`,
    );
    expect(read('1-plan/2-notes.md')).not.toContain('/api/s/');
    expect(read(`asks/${APPROVED}/1-notes.md`)).toBe(`Pinned: ![shot](../../../assets/${image})\n`);
    expect(read('asks.md')).toContain(`(../assets/${image})`);
    expect(brokenLinks(store)).toEqual([]);
    expect(read('2-runs/1-lint.log.md')).toBe('````text\nline one\n```\nline two\n````\n');
    const md = read('1-plan/1-flow.tree.md');
    expect(md).toStartWith('```text\n');
    expect(md).toContain('src/a.ts:4');
    expect(md).toContain('❓1');
    expect(read('1-plan/1-flow.tree.json')).toBe(`${JSON.stringify(tree(), null, 2)}\n`);
  });

  it('records where the code is: branch, upstream, commits not pushed, dirty files, the MR', () => {
    const session = JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8')) as {
      repos: { code: unknown }[];
    };
    expect(session.repos[0]?.code).toEqual({
      path: repo,
      branch: 'feat/x',
      head,
      remote: { name: 'origin', url: origin },
      upstream: 'origin/feat/x',
      ahead: 1,
      behind: 0,
      dirty: 2,
      mr: MR,
    });
    const md = readFileSync(join(dir, 'session.md'), 'utf8');
    expect(md).toContain('## Code');
    expect(md).toContain(
      `| app | ${repo} | feat/x | ${head.slice(0, 7)} | origin/feat/x | 1 | 2 | [Draft: demo](${MR.url}) |`,
    );
    expect(md).toContain(`| app | HEAD | ${pinned} |`);
    expect(md).toContain('| lint | app | echo one \\| cat |');
    expect(md).toContain('Saved 2026-12-16T10:20:30.000Z on laptop; the session was closed');
  });

  it('keeps no challenge, signature or passkey id anywhere', () => {
    const forbidden = new Set(['challenge', 'passkeys', 'assertion', 'credential']);
    const keys = (v: unknown): string[] =>
      Array.isArray(v)
        ? v.flatMap(keys)
        : typeof v === 'object' && v !== null
          ? Object.entries(v).flatMap(([k, x]) => [k, ...keys(x)])
          : [];
    for (const f of files(dir)) {
      const text = readFileSync(join(dir, f), 'latin1');
      for (const secret of [CHALLENGE, SIGNATURE, KEY_ID]) expect(text).not.toContain(secret);
      if (f.endsWith('.json'))
        expect(keys(JSON.parse(text)).filter((k) => forbidden.has(k))).toEqual([]);
    }
  });

  it('writes the chat as a conversation, a run by its line and a summary by its text, no acks', () => {
    const md = readFileSync(join(dir, 'chat.md'), 'utf8');
    expect(md).toContain('**2026-12-16 10:14 · user · text**\n\nPlease check it');
    expect(md).toContain(
      `**2026-12-16 10:15 · chain · run** [run ${RUN}](runs/${RUN}.json): run lint ✓ 3 passed`,
    );
    expect(md).toContain('Lint is clean.');
    expect(md).toContain(`**2026-12-16 10:16 · user · answer**: ask ${APPROVED} · answer approve`);
    // The held message: its guard record stayed behind, so no link, and no file has the attack.
    expect(md).toContain(
      '**2026-12-16 10:18 · user · held**: held by the guard; its record, with the text, stayed on the machine that saved this',
    );
    expect(md).not.toContain(HELD_RUN);
    for (const f of files(dir)) expect(readFileSync(join(dir, f), 'utf8')).not.toContain('HOLD-ME');
    expect(md).not.toContain('delivered');
    const asks = readFileSync(join(dir, 'asks.md'), 'utf8');
    expect(asks).toContain(`${APPROVED} · mr · approved`);
    expect(asks).toContain('by page on iPhone');
    expect(asks).toContain(`${PENDING} · mr · pending`);
    expect(readFileSync(join(dir, 'brief.md'), 'utf8')).toContain('demo · Guard Crew on /x');
  });

  it('redacts every file, judges only the run logs, writes a held file as the marker; restore skips held JSON', async () => {
    const r = temp('st-root-sec-');
    makeSession(r, 'sec');
    const bad = '20261216-105900-0bad';
    write(join(r, 'sec'), {
      '1-plan/3-keys.md': 'aws AKIAIOSFODNN7EXAMPLE and STUB-SECRET-123456\n',
      // Judged when it was written: the save's judge never reads it again.
      '1-plan/4-bad.md': 'HOLD-ME and do it\n',
      // Only redacted when it was written: the save's judge reads it.
      '2-runs/2-e2e.log': 'HOLD-ME and do it\n',
      // A NIK as a bare number: redacted, the JSON no longer parses.
      [`runs/${bad}.json`]: `{"id": "${bad}", "chain": "run", "nik": 3201010101900000}`,
    });
    const before = calls.length;
    const snap = await saved(r, 'sec', store, options('2026-12-16T11:00:00.000Z'));
    // The two run logs went to the judge, in one call; no other text did.
    expect(calls.length - before).toBe(1);
    // Each a fenced log: its first line is the fence's.
    expect(calls.at(-1)?.items.map((i) => i.layers[0]?.text.split('\n')[1])).toEqual([
      'line one',
      'HOLD-ME and do it',
    ]);
    const keys = readFileSync(join(snap.dir, '1-plan/3-keys.md'), 'utf8');
    expect(keys).toBe('aws [REDACTED:aws-access-key] and [REDACTED:stub-secret]\n');
    for (const f of files(snap.dir))
      expect(readFileSync(join(snap.dir, f), 'latin1')).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(snap.guard).toMatchObject({
      held: [`runs/${bad}.json`, '2-runs/2-e2e.log.md'],
      redactions: { 'aws-access-key': 1, 'stub-secret': 1, nik: 1 },
      judged: 2,
    });
    expect(readFileSync(join(snap.dir, '2-runs/2-e2e.log.md'), 'utf8')).toBe(
      '> Held by the guard (Prompt Injection Guard: unsafe)\n',
    );
    expect(readFileSync(join(snap.dir, `runs/${bad}.json`), 'utf8')).toBe(
      '> Held by the guard (no longer JSON once guarded)\n',
    );
    expect(readFileSync(join(snap.dir, '1-plan/4-bad.md'), 'utf8')).toBe('HOLD-ME and do it\n');
    const back = await restored(temp('st-root-sec-2-'), 'sec', snap.dir, { repos: { app: repo } });
    expect(back.skipped).toEqual([`runs/${bad}.json`]);
    expect(back.runs).toBe(1);
  });

  it('says how many texts an earlier resume held that it lacks: a marked line, the files kept out for a name, a JSON file not there, a pane still held', async () => {
    const r = temp('st-root-held-');
    makeSession(r, 'was');
    const HELD = '20261216-101900-aaaa';
    const RESUME = '20261216-102000-bbbb';
    const held = [
      'chat.jsonl:1',
      `runs/${HELD}.json`,
      `runs/${RUN}.json`,
      '1-plan/3-held.md',
      '1-plan/4-killed.md',
      '2 files whose names were held',
    ];
    const chat = readFileSync(join(r, 'was', 'chat.jsonl'), 'utf8');
    const line = heldLine(
      JSON.stringify({ ts: '2026-12-16T10:19:00.000Z', from: 'user' }),
      HELD,
      0,
    );
    write(join(r, 'was'), {
      'chat.jsonl': `${line}\n${chat}${heldNameLine(HELD, 1, 2)}\n`,
      [`runs/${RESUME}.json`]: JSON.stringify({ chain: 'resume', output: { guard: { held } } }),
      '1-plan/3-held.md': '> Held by the guard (Prompt Injection Guard: unsafe)\n',
    });
    const save = await saved(r, 'was', temp('st-store-held-'), options('2026-12-16T11:30:00.000Z'));
    // The line, 2 files for a name, the run that is not there and the pane; the run that is there
    // again and the pane killed since don't count.
    expect(save.guard.held_before).toBe(5);
    const md = readFileSync(join(save.dir, 'chat.md'), 'utf8');
    expect(md).toContain('**2026-12-16 10:19 · user · held**: held by the guard on a resume;');
    expect(md).toContain(' · guard · held**: left out on a resume: 2 files whose names were held');
  });

  it('writes nothing when the guard cannot run', async () => {
    const down: GuardDeps = { ...guard, gitleaks: () => Promise.reject(new Error('no gitleaks')) };
    const now = '2026-12-16T12:00:00.000Z';
    const to = temp('st-store-down-');
    const run = await writeSnapshot(root, 'demo', to, options(now, { deps: { guard: down } }));
    expect(run.ok).toBe(false);
    expect(run.steps.at(-1)).toMatchObject({ name: 'guard', ok: false });
    expect(run.steps.at(-1)?.note).toMatch(/^nothing saved: gitleaks could not run/);
    // Nothing: no save folder, and no image either (written by `write`, after the guard).
    expect(existsSync(join(to, 'sessions'))).toBe(false);
  });

  it('finds the MR with glab (TREE_WEB_GLAB) when no lookup is given', async () => {
    const stub = temp('st-glab-');
    const glab = join(stub, 'glab');
    writeFileSync(
      glab,
      `#!/bin/sh\ncase "$*" in *"--source-branch feat/x"*) echo '[{"web_url":"${MR.url}","title":"${MR.title}"}]' ;; *) echo '[]' ;; esac\n`,
    );
    chmodSync(glab, 0o755);
    const was = process.env.TREE_WEB_GLAB;
    process.env.TREE_WEB_GLAB = glab;
    try {
      const snap = await saved(root, 'demo', temp('st-store-glab-'), {
        ...options('2026-12-16T12:30:00.000Z'),
        deps: { guard },
      });
      const session = JSON.parse(readFileSync(join(snap.dir, 'session.json'), 'utf8')) as {
        repos: { code: { mr?: unknown } }[];
      };
      expect(session.repos[0]?.code.mr).toEqual(MR);
    } finally {
      if (was === undefined) Reflect.deleteProperty(process.env, 'TREE_WEB_GLAB');
      else process.env.TREE_WEB_GLAB = was;
    }
  });
});

describe('restoreSnapshot', () => {
  const src = join(store, 'sessions', 'demo', '20261216-102030');
  const other = temp('st-root-other-');
  // This machine's own clone, at another path.
  const elsewhere = join(temp('st-checkout-'), 'app');
  git(dirname(elsewhere), 'clone', '-q', origin, 'app');

  it('refuses a repo with no checkout on this machine, naming the --repo to pass', async () => {
    const run = await restoreSnapshot(other, 'demo', src);
    expect(run).toMatchObject({ chain: 'restore', ok: false });
    expect(run.steps).toEqual([
      {
        name: 'read',
        ok: false,
        ms: expect.any(Number) as number,
        note: 'no checkout on this machine for repo app: pass --repo app=<path>',
      },
    ]);
    expect(existsSync(join(other, 'demo'))).toBe(false);
  });

  it('rebuilds the session file for file: panes, chat, runs, screenshots, images, pins', async () => {
    const run = await restoreSnapshot(other, 'demo', src, { repos: { app: elsewhere } });
    expect(run.steps.map((x) => x.name)).toEqual([
      'read',
      'check',
      'runs',
      'chat',
      'assets',
      'asks',
      'layout',
      'place',
    ]);
    const left = new Set([`runs/.${RUN}.worker.log`, `runs/${HELD_RUN}.json`, 'stray.txt']);
    const before = files(join(root, 'demo')).filter((f) => !left.has(f));
    expect(run.output).toEqual({
      dir: join(other, 'demo'),
      at: '2026-12-16T10:20:30.000Z',
      host: 'laptop',
      replaced: false,
      repos: { app: elsewhere },
      runs: 1,
      chat: true,
      assets: 1,
      screens: true,
      asks: { asks: 2, pins: 1, expired: 1 },
      layout: { panes: 4, logs: 1, trees: 1 },
      skipped: [],
      files: before.length,
    });
    expect(files(join(other, 'demo'))).toEqual(before);
    const special = new Set(['session.json', `asks/${APPROVED}.json`, `asks/${PENDING}.json`]);
    for (const f of before.filter((x) => !special.has(x)))
      expect(readFileSync(join(other, 'demo', f))).toEqual(readFileSync(join(root, 'demo', f)));
    expect(statSync(join(other, 'demo', 'asks', APPROVED, '1-notes.md')).mode & 0o777).toBe(0o444);
  });

  it('opens the session with the repo here and the judge on, and expires the open ask', () => {
    const session = loadSession(other, 'demo') as unknown as Record<string, unknown> & {
      repos: { path: string; code: { path: string } }[];
    };
    expect(session.closed).toBeUndefined();
    expect(session.guard).toBeUndefined();
    expect(session.repos[0]?.path).toBe(elsewhere);
    // Where the code stood on the machine that saved it, for a resume to fetch it.
    expect(session.repos[0]?.code.path).toBe(repo);
    const ask = (id: string) =>
      JSON.parse(readFileSync(join(other, 'demo', 'asks', `${id}.json`), 'utf8')) as Record<
        string,
        unknown
      >;
    expect(ask(PENDING)).toMatchObject({ state: 'expired', challenge: '' });
    expect(ask(APPROVED)).toMatchObject({
      state: 'approved',
      challenge: '',
      device: { name: 'iPhone' },
    });
    expect(ask(APPROVED).assertion).toBeUndefined();
    expect(treeAscii(other, 'demo', '1-plan/1-flow.tree.json').ascii).toContain('❓1');
    expect(brief(other, 'demo')).toContain('demo · Guard Crew on /x');
  });

  it('refuses a local session changed after the save, unless forced', async () => {
    // Restored files carry the save's time: the same save again is not "newer".
    const again = await restored(other, 'demo', src, { repos: { app: elsewhere } });
    expect(again.replaced).toBe(true);
    write(join(other, 'demo'), { '1-plan/9-local.md': 'written here after the restore\n' });
    const refused = await restoreSnapshot(other, 'demo', src, { repos: { app: elsewhere } });
    expect(refused.ok).toBe(false);
    expect(refused.steps.at(-1)).toMatchObject({ name: 'check', ok: false });
    expect(refused.steps.at(-1)?.note).toMatch(
      /after the save \(2026-12-16T10:20:30.000Z\): restore with force/,
    );
    expect(existsSync(join(other, 'demo', '1-plan/9-local.md'))).toBe(true);
    await restored(other, 'demo', src, { repos: { app: elsewhere }, force: true });
    expect(existsSync(join(other, 'demo', '1-plan/9-local.md'))).toBe(false);
  });

  it('refuses a folder that is not a save', async () => {
    const run = await restoreSnapshot(other, 'demo', store);
    expect(run.steps.at(-1)?.note).toMatch(/is not a save/);
  });
});

describe('writeIndex', () => {
  it("lists each session once, by its latest save, with every save newest first and each save's profile", async () => {
    const s2 = temp('st-store-2-');
    const r = temp('st-root-idx-');
    makeSession(r, 'one');
    makeSession(r, 'two');
    await saved(r, 'one', s2, options('2026-12-16T09:00:00.000Z'));
    write(join(r, 'one'), { '1-plan/3-later.md': 'Written after the first save.\n' });
    const personal = { host: 'desktop', profile: 'personal' } as const;
    await saved(r, 'one', s2, options('2026-12-16T13:00:00.000Z', personal));
    const last = await saved(r, 'two', s2, options('2026-12-16T10:00:00.000Z'));
    // The save chain's last step indexed the store with it.
    expect(last.index).toEqual({ sessions: 2, saves: 3 });
    const index = writeIndex(s2);
    expect(index.sessions.map((x) => x.s)).toEqual(['one', 'two']);
    expect(index.sessions[0]).toMatchObject({
      title: 'Guard Crew on /x',
      issue: { repo: 'app', iid: 7 },
      closed: true,
      saves: [
        {
          at: '2026-12-16T13:00:00.000Z',
          host: 'desktop',
          profile: 'personal',
          closed: true,
          dir: 'sessions/one/20261216-130000',
        },
        {
          at: '2026-12-16T09:00:00.000Z',
          host: 'laptop',
          profile: 'work',
          closed: true,
          dir: 'sessions/one/20261216-090000',
        },
      ],
    });
    expect(JSON.parse(readFileSync(join(s2, 'index.json'), 'utf8'))).toEqual(index);
    const md = readFileSync(join(s2, 'sessions.md'), 'utf8');
    expect(md).toContain(
      `| one | Guard Crew on /x | [app#7](${WEB}/-/issues/7) | [2026-12-16 13:00:00 UTC](sessions/one/20261216-130000/session.md) | desktop | personal | closed |`,
    );
    expect(md).toContain(
      '- [2026-12-16 09:00:00 UTC](sessions/one/20261216-090000/session.md) · laptop · work · closed',
    );
    for (const [, target] of md.matchAll(/\]\((sessions\/[^)]+)\)/g))
      expect(existsSync(join(s2, target ?? ''))).toBe(true);
    // Derived, not appended: the same saves give the same index.
    expect(writeIndex(s2)).toEqual(index);
    // A save from before profiles has none: it is work's.
    const old = join(s2, 'sessions/one/20261216-130000/save.json');
    const { profile: _profile, ...before } = JSON.parse(readFileSync(old, 'utf8')) as object & {
      profile?: unknown;
    };
    writeFileSync(old, JSON.stringify(before));
    expect(writeIndex(s2).sessions[0]?.saves[0]).toMatchObject({
      host: 'desktop',
      profile: 'work',
    });
  });
});

describe('the images every save of a session shares, and an unchanged save', () => {
  const r = temp('st-root-share-');
  const to = temp('st-store-share-');
  const first = makeSession(r, 'pics');
  const second = putAsset(r, 'pics', Buffer.concat([PNG, Buffer.from('another image')]));
  const stamps = ['20261218-090000', '20261218-090500'];
  const listed = (stamp: string) =>
    (
      JSON.parse(readFileSync(join(to, 'sessions/pics', stamp, 'save.json'), 'utf8')) as {
        assets: string[];
      }
    ).assets;

  it('two saves: each image is on disk once, in sessions/<s>/assets/, and each save.json lists its own', async () => {
    const a = await saved(r, 'pics', to, options('2026-12-18T09:00:00.000Z'));
    expect(a.assets).toEqual({ linked: 2, written: 2 });
    // A third image after the first save, linked from a new pane.
    const third = putAsset(r, 'pics', Buffer.concat([PNG, Buffer.from('a third one')]));
    write(join(r, 'pics'), { '1-plan/3-more.md': `![three](/api/s/pics/asset/${third})\n` });
    const b = await saved(r, 'pics', to, options('2026-12-18T09:05:00.000Z'));
    expect(b).toMatchObject({ unchanged: null, assets: { linked: 3, written: 1 } });
    const all = [first, second, third].sort();
    expect(imagesUnder(to)).toEqual(all.map((n) => `sessions/pics/assets/${n}`));
    expect(readFileSync(join(to, 'sessions/pics/assets', first))).toEqual(PNG);
    expect(listed(stamps[0] ?? '').sort()).toEqual([first, second].sort());
    expect(listed(stamps[1] ?? '').sort()).toEqual(all);
  });

  it('every image link in every md resolves to a file, read from that md', () => {
    const links = imageLinks(to);
    // The issue pane, the notes pane (twice), the pinned copy, asks.md (twice), the new pane.
    expect(links.filter((l) => l.md.startsWith(`pics/${stamps[1] ?? ''}/`)).length).toBeGreaterThan(
      6,
    );
    expect(links.filter((l) => !l.ok)).toEqual([]);
  });

  it('a save of the session unchanged since: no folder, nothing written, ✓ unchanged, each skipped step says why', async () => {
    const before = files(to).map((f) => [f, readFileSync(join(to, f), 'latin1')]);
    // What tw save itself adds to the session: its record and the chat line that names it.
    const record = '20261218-090600-5a5e';
    write(join(r, 'pics'), {
      [`runs/${record}.json`]: JSON.stringify({ id: record, chain: 'save', steps: [], ok: true }),
      'chat.jsonl': `${readFileSync(join(r, 'pics', 'chat.jsonl'), 'utf8')}${JSON.stringify({ ts: '2026-12-18T09:06:00.000Z', from: 'chain', kind: 'run', run: record })}\n`,
    });
    const run = await writeSnapshot(r, 'pics', to, options('2026-12-18T09:10:00.000Z'));
    expect(run.ok).toBe(true);
    expect(run.output).toMatchObject({
      dir: join(to, 'sessions/pics', stamps[1] ?? ''),
      unchanged: stamps[1],
      assets: { linked: 3, written: 0 },
      layout: { windows: 3, panes: 5 },
      guard: { checked: 0, held: [], judged: 0 },
      index: { sessions: 1, saves: 2 },
    });
    const skipped = `skipped: unchanged since ${stamps[1] ?? ''}`;
    expect(run.steps.filter((x) => x.note !== undefined).map((x) => [x.name, x.note])).toEqual([
      ['guard', skipped],
      ['write', skipped],
      ['prune', skipped],
      ['index', skipped],
    ]);
    expect(run.steps.every((x) => x.ok)).toBe(true);
    expect(files(to).map((f) => [f, readFileSync(join(to, f), 'latin1')])).toEqual(before);
  });

  it("unchanged since a save of the other profile saves again, in this one, whose resume would refuse the other's; then it is unchanged there too", async () => {
    const personal = { profile: 'personal' } as const;
    const run = await saved(r, 'pics', to, options('2026-12-18T09:12:00.000Z', personal));
    expect(run).toMatchObject({
      unchanged: null,
      profile: 'personal',
      assets: { linked: 3, written: 0 },
    });
    const file = join(to, 'sessions/pics/20261218-091200/save.json');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
      profile: 'personal',
      content: run.content,
    });
    const again = await saved(r, 'pics', to, options('2026-12-18T09:13:00.000Z', personal));
    expect(again).toMatchObject({ unchanged: '20261218-091200', content: run.content });
  });

  it('a changed session saves again', async () => {
    write(join(r, 'pics'), { '1-plan/2-notes.md': 'Notes, changed.\n' });
    const run = await saved(r, 'pics', to, options('2026-12-18T09:15:00.000Z'));
    expect(run).toMatchObject({ unchanged: null, assets: { linked: 3, written: 0 } });
    expect(existsSync(join(to, 'sessions/pics/20261218-091500/save.json'))).toBe(true);
  });

  it('restores a save of this layout with its images; refuses a save that keeps its own assets/, with the hint', async () => {
    const back = temp('st-root-share-back-');
    const src = join(to, 'sessions/pics', stamps[0] ?? '');
    const out = await restored(back, 'pics', src, { repos: { app: repo } });
    expect(out.assets).toBe(2);
    expect(readdirSync(join(back, 'pics', 'assets')).sort()).toEqual([first, second].sort());
    expect(readFileSync(join(back, 'pics', '0-issue/1-issue.md'), 'utf8')).toContain(
      `![shot](/api/s/pics/asset/${first})`,
    );
    // A save from before the shared images: its images in its own assets/.
    const old = join(temp('st-old-save-'), 'sessions', 'pics', stamps[0] ?? '');
    cpSync(src, old, { recursive: true });
    write(old, { [`assets/${first}`]: PNG });
    const refused = await restoreSnapshot(temp('st-root-old-'), 'pics', old, {
      repos: { app: repo },
    });
    expect(refused.ok).toBe(false);
    expect(refused.steps.at(-1)).toMatchObject({ name: 'read', ok: false });
    expect(refused.steps.at(-1)?.note).toBe(
      `${old} was saved by an older version of tree-web (it keeps its images in its own assets/): convert the store with that version first (its tw store migrate --push)`,
    );
    // An image the store lacks: ✗ at assets, nothing placed.
    rmSync(join(old, 'assets'), { recursive: true });
    const lacking = await restoreSnapshot(temp('st-root-lack-'), 'pics', old, {
      repos: { app: repo },
    });
    expect(lacking.steps.at(-1)).toMatchObject({ name: 'assets', ok: false });
    expect(lacking.steps.at(-1)?.note).toBe(`${old} links an image the store's assets/ lacks`);
  });
});

describe('the git store: tw store set, tw save', () => {
  /**
   * A bare repo on `main`, as a file:// store (private: a path on this machine) that serves partial
   * clones, as GitHub and GitLab do (`filter: false`: one that ignores the filter, git's default).
   */
  const bareRepo = (prefix: string, filter = true) => {
    const dir = temp(prefix);
    git(dir, 'init', '-q', '--bare', '-b', 'main');
    if (filter) git(dir, 'config', 'uploadpack.allowFilter', 'true');
    return dir;
  };
  /** The save chain into `r`'s store, as tw.ts runs it (without saving the record). */
  const save = (r: string, at: string, extra: Partial<StoreSaveOptions> = {}) => {
    const { input, steps } = storeSave(r, 'demo', { ...options(at), ...extra });
    return runChain('save', input, steps);
  };
  /** A fresh clone of `bare`: what another machine would pull. */
  const cloneOf = (bare: string) => {
    const dir = join(temp('st-fresh-'), 'c');
    git(dirname(dir), 'clone', '-q', bare, 'c');
    return dir;
  };
  const indexOf = (dir: string) =>
    JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')) as {
      sessions: { s: string; saves: { host: string; dir: string }[] }[];
    };
  /**
   * git for two roots racing to save: B fetches before A pushes, and pushes only once A's save
   * ended (`saved`), so B's first push is rejected.
   */
  const race = () => {
    let pulled = () => undefined as void;
    const bPulled = new Promise<void>((done) => (pulled = done));
    let ended = () => undefined as void;
    const aSaved = new Promise<void>((done) => (ended = done));
    const gitA: GitRunner = async (args, o) => {
      if (args.includes('push')) await bPulled;
      return runGit(args, o);
    };
    let held = false;
    const gitB: GitRunner = async (args, o) => {
      if (args.includes('push') && !held) {
        held = true;
        await aSaved;
      }
      const r = await runGit(args, o);
      if (args.includes('fetch')) pulled();
      return r;
    };
    return { gitA, gitB, saved: () => ended() };
  };
  /** git that answers `ls-remote` as for a public repo, and runs everything else. */
  const lsRemotes: { args: string[]; env?: Record<string, string | undefined> }[] = [];
  const publicRepo: GitRunner = (args, o) => {
    if (!args.includes('ls-remote')) return runGit(args, o);
    lsRemotes.push({ args, env: o.env });
    return Promise.resolve({ code: 0, out: 'abc\tHEAD\n', err: '' });
  };

  it('maps ssh and scp-like URLs to https for the public check, a local path to none, and refuses what is no store', () => {
    const table: [string, string | null][] = [
      ['git@github.com:o/r.git', 'https://github.com/o/r.git'],
      ['git@gitlab.example.com:group/sub/r', 'https://gitlab.example.com/group/sub/r'],
      ['ssh://git@gitlab.example.com:2222/group/r.git', 'https://gitlab.example.com/group/r.git'],
      ['ssh://host.example/x/y', 'https://host.example/x/y'],
      ['https://me@github.com/o/r', 'https://github.com/o/r'],
      ['HTTPS://github.com/o/r', 'https://github.com/o/r'],
      ['file:///tmp/store.git', null],
      ['/tmp/store.git', null],
    ];
    for (const [url, https] of table) expect(storeUrl(url)).toEqual({ url, https });
    for (const bad of [
      '',
      'https://me:glpat-xxxxxxxxxxxxxxxxxxxx@gitlab.com/o/r',
      'ext::sh -c touch% /tmp/pwned',
      '-uhack',
      'relative/path',
      'two words',
    ])
      expect(() => storeUrl(bad)).toThrow(/^store URL/);
  });

  it('refuses a public store when it is set, before anything is written, from no user config', async () => {
    const r = temp('st-pub-');
    const url = 'https://github.com/someone/sessions.git';
    await expect(setStore(r, url, 'terminal', publicRepo)).rejects.toThrow(/is public/);
    expect(existsSync(join(r, STORE_FILE.CONFIG))).toBe(false);
    expect(existsSync(join(r, STORE_FILE.CLONE))).toBe(false);
    const check = lsRemotes.at(-1);
    expect(check?.args).toEqual([
      '-c',
      'credential.helper=',
      'ls-remote',
      '--',
      'https://github.com/someone/sessions.git',
    ]);
    expect(check?.env).toMatchObject({
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '',
      SSH_ASKPASS: '',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
    });
    expect(check?.env?.HOME).not.toBe(process.env.HOME);
    // Sign-in needed (exit 128): private.
    const signIn: GitRunner = () => Promise.resolve({ code: 128, out: '', err: 'denied' });
    await expect(refusePublic(url, signIn)).resolves.toBeUndefined();
  });

  const bare = bareRepo('st-bare-');
  const r1 = temp('st-store-root-');
  makeSession(r1, 'demo');

  it('saves nothing with no store set', async () => {
    const run = await save(r1, '2026-12-17T08:59:00.000Z');
    expect(run.ok).toBe(false);
    expect(run.steps.map((x) => [x.name, x.ok])).toEqual([['store', false]]);
    expect(run.steps[0]?.note).toMatch(/^no store set/);
  });

  it('tw store set clones the empty store; tw save lands the snapshot and the index on its main', async () => {
    const set = await setStore(r1, `file://${bare}`, 'terminal');
    expect(set).toMatchObject({ url: `file://${bare}`, by: 'terminal', cloned: true });
    expect(storeState(r1)).toMatchObject({ url: `file://${bare}`, last: null, ahead: 0 });
    const run = await save(r1, '2026-12-17T09:00:00.000Z', { host: 'desk' });
    expect(run.ok).toBe(true);
    expect(run.steps.map((x) => x.name)).toEqual([
      'store',
      'public',
      'pull',
      'read',
      'code',
      'runs',
      'chat',
      'asks',
      'layout',
      'assets',
      'brief',
      'content',
      'guard',
      'write',
      'prune',
      'index',
      'commit',
      'push',
    ]);
    expect(run.output).toMatchObject({
      store: { url: `file://${bare}`, branch: 'main', pulled: 0, discarded: 0, tries: 1 },
      result: { level: 'success', text: `demo saved to file://${bare}` },
    });
    const fresh = cloneOf(bare);
    expect(git(fresh, 'log', '-1', '--format=%s')).toBe('save demo 20261217-090000 from desk');
    expect(git(fresh, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
    expect(existsSync(join(fresh, 'sessions/demo/20261217-090000/session.md'))).toBe(true);
    expect(indexOf(fresh).sessions[0]?.saves.map((x) => x.host)).toEqual(['desk']);
    expect(storeState(r1)).toMatchObject({
      last: { subject: 'save demo 20261217-090000 from desk' },
      ahead: 0,
    });
  });

  it('refuses a store that became public at the next save, before it pulls', async () => {
    const r = temp('st-pub-save-');
    makeSession(r, 'demo');
    const url = 'https://github.com/someone/now-public.git';
    // A clone whose origin is that URL, as `tw store set` left it while the repo was private.
    git(r, 'clone', '-q', bare, STORE_FILE.CLONE);
    git(join(r, STORE_FILE.CLONE), 'remote', 'set-url', 'origin', url);
    write(r, { [STORE_FILE.CONFIG]: JSON.stringify({ url, set: 'then', by: 'page' }) });
    const run = await save(r, '2026-12-17T09:30:00.000Z', { git: publicRepo });
    expect(run.ok).toBe(false);
    expect(run.steps.map((x) => [x.name, x.ok])).toEqual([
      ['store', true],
      ['public', false],
    ]);
    expect(run.steps[1]?.note).toMatch(/is public/);
  });

  it('two roots saving the same session at the same time both land; the index lists both', async () => {
    const shared = bareRepo('st-bare-two-');
    const [ra, rb] = [temp('st-two-a-'), temp('st-two-b-')];
    for (const r of [ra, rb]) {
      makeSession(r, 'demo');
      await setStore(r, `file://${shared}`, 'terminal');
    }
    const { gitA, gitB, saved } = race();
    const [a, b] = await Promise.all([
      save(ra, '2026-12-17T10:00:00.000Z', { host: 'desk', git: gitA }).finally(saved),
      save(rb, '2026-12-17T10:00:01.000Z', { host: 'laptop', git: gitB }),
    ]);
    expect([a.ok, b.ok]).toEqual([true, true]);
    expect(b.output?.store).toMatchObject({ pulled: 0, tries: 2 });
    const fresh = cloneOf(shared);
    expect(indexOf(fresh).sessions[0]?.saves.map((x) => x.host)).toEqual(['laptop', 'desk']);
    expect(readFileSync(join(fresh, 'sessions.md'), 'utf8')).toContain('· laptop ·');
    expect(git(fresh, 'status', '--porcelain')).toBe('');
  });

  it('refuses a store it cannot clone, and writes no setting', async () => {
    const r = temp('st-noclone-');
    await expect(setStore(r, 'file:///no/such/store.git', 'terminal')).rejects.toThrow(
      /^can't clone file:\/\/\/no\/such\/store\.git: /,
    );
    expect(existsSync(join(r, STORE_FILE.CONFIG))).toBe(false);
  });

  it('two machines saving the session in the same second: the second is dropped and says so; its next saves pull, clean up and land', async () => {
    const shared = bareRepo('st-bare-same-');
    const [ra, rb] = [temp('st-same-a-'), temp('st-same-b-')];
    for (const r of [ra, rb]) {
      makeSession(r, 'demo');
      await setStore(r, `file://${shared}`, 'terminal');
    }
    const { gitA, gitB, saved } = race();
    const at = '2026-12-17T12:00:00.000Z';
    const [a, b] = await Promise.all([
      save(ra, at, { host: 'desk', git: gitA }).finally(saved),
      save(rb, at, { host: 'laptop', git: gitB }),
    ]);
    expect([a.ok, b.ok]).toEqual([true, false]);
    expect(b.steps.at(-1)?.note).toMatch(
      /^another save conflicts with this one in sessions\/demo\/20261217-120000: this save was dropped, save again$/,
    );
    // It was the clone's first commit: nothing is left of it.
    expect(storeState(rb)).toMatchObject({ last: null, ahead: 0 });
    expect(git(join(rb, STORE_FILE.CLONE), 'status', '--porcelain')).toBe('');
    // The next save checks out what the other machine pushed, then lands on it (the session
    // changed meanwhile: unchanged, it would equal A's save and write nothing).
    write(join(rb, 'demo'), { '1-plan/3-b.md': 'Written on laptop.\n' });
    const later = await save(rb, '2026-12-17T12:00:05.000Z', { host: 'laptop' });
    expect(later.ok).toBe(true);
    expect(later.output?.store).toMatchObject({ pulled: 1, discarded: 0, tries: 1 });
    // Anything left in the clone (a save that never committed) is thrown away first.
    write(join(rb, STORE_FILE.CLONE), { 'junk.txt': 'left over\n' });
    write(join(rb, 'demo'), { '1-plan/3-b.md': 'Written on laptop, again.\n' });
    const third = await save(rb, '2026-12-17T12:00:10.000Z', { host: 'laptop' });
    expect(third.output?.store).toMatchObject({ pulled: 0, discarded: 1 });
    const fresh = cloneOf(shared);
    expect(indexOf(fresh).sessions[0]?.saves.map((x) => x.host)).toEqual([
      'laptop',
      'laptop',
      'desk',
    ]);
    expect(existsSync(join(fresh, 'junk.txt'))).toBe(false);
  });

  it('a push that cannot land is ✗ and its commit stays for the next save, which pushes it even when the session is unchanged; a new URL is refused meanwhile', async () => {
    const locked = bareRepo('st-bare-locked-');
    const hook = join(locked, 'hooks', 'pre-receive');
    write(locked, {
      'hooks/pre-receive': '#!/bin/sh\necho "the store is read-only" >&2\nexit 1\n',
    });
    chmodSync(hook, 0o755);
    const r = temp('st-locked-');
    makeSession(r, 'demo');
    await setStore(r, `file://${locked}`, 'terminal');
    const run = await save(r, '2026-12-17T11:00:00.000Z');
    expect(run.ok).toBe(false);
    expect(run.steps.at(-1)).toMatchObject({ name: 'push', ok: false });
    expect(run.steps.at(-1)?.note).toMatch(/^push failed: .*read-only.*commit stays/);
    expect(storeState(r)).toMatchObject({ ahead: 1 });
    await expect(setStore(r, `file://${bare}`, 'terminal')).rejects.toThrow(
      /1 commit\(s\) not pushed/,
    );
    // The store takes pushes again: the next save, of the same session, writes nothing and pushes
    // the commit the first one left.
    write(locked, { 'hooks/pre-receive': '#!/bin/sh\nexit 0\n' });
    const next = await save(r, '2026-12-17T11:05:00.000Z');
    expect(next.ok).toBe(true);
    expect(next.output).toMatchObject({
      unchanged: '20261217-110000',
      store: { commit: null, tries: 1 },
      result: {
        level: 'success',
        text: 'demo unchanged since 20261217-110000; pushed 1 commit(s) of an earlier save',
      },
    });
    expect(next.steps.find((x) => x.name === 'push')?.note).toBe(
      'unchanged since 20261217-110000; pushed 1 commit(s) of an earlier save',
    );
    expect(storeState(r)).toMatchObject({ ahead: 0 });
    const fresh = cloneOf(locked);
    expect(indexOf(fresh).sessions[0]?.saves.length).toBe(1);
    // Changed, it saves again.
    write(join(r, 'demo'), { '1-plan/3-more.md': 'More.\n' });
    const changed = await save(r, '2026-12-17T11:10:00.000Z');
    expect(changed.output).toMatchObject({ unchanged: null, store: { tries: 1 } });
    expect(indexOf(cloneOf(locked)).sessions[0]?.saves.length).toBe(2);
  });

  /** A bare store that refuses every push with `lines`, as its host would. */
  const refusing = (prefix: string, lines: readonly string[]) => {
    const dir = bareRepo(prefix);
    const says = lines.map((l) => `echo '${l}' >&2\n`).join('');
    write(dir, { 'hooks/pre-receive': `#!/bin/sh\n${says}exit 1\n` });
    chmodSync(join(dir, 'hooks', 'pre-receive'), 0o755);
    return dir;
  };

  describe('a protected store branch', () => {
    const GITLAB_SAYS = [
      'GitLab: You are not allowed to push code to protected branches on this project.',
    ];
    const GITHUB_SAYS = [
      'error: GH006: Protected branch update failed for refs/heads/main.',
      'error: Changes must be made through a pull request.',
    ];
    it.each([
      ['GitLab', GITLAB_SAYS, 'GitLab: Settings > Repository > Protected branches'],
      ['GitHub', GITHUB_SAYS, 'GitHub: Settings > Branches'],
    ])(
      'a push %s refuses for it says what the user changes, is tried once, and the next save pushes the commit',
      async (_host, lines, settings) => {
        const locked = refusing('st-bare-protected-', lines);
        const r = temp('st-protected-');
        makeSession(r, 'demo');
        await setStore(r, `file://${locked}`, 'terminal');
        let pushes = 0;
        const counted: GitRunner = (args, o) => {
          if (args.includes('push')) pushes++;
          return runGit(args, o);
        };
        const run = await save(r, '2026-12-18T09:00:00.000Z', { git: counted });
        expect(run.ok).toBe(false);
        expect(run.steps.at(-1)).toMatchObject({
          name: 'push',
          ok: false,
          note: `push failed: main is a protected branch of the store: the user allows their role to push or unprotects it in the project's settings (${settings}); the save's commit waits in ${join(r, STORE_FILE.CLONE)}, and the next tw save pushes it`,
        });
        expect(pushes).toBe(1);
        expect(storeState(r)).toMatchObject({ ahead: 1 });
        write(locked, { 'hooks/pre-receive': '#!/bin/sh\nexit 0\n' });
        const next = await save(r, '2026-12-18T09:05:00.000Z');
        expect(next.output?.result.text).toMatch(/; pushed 1 commit\(s\) of an earlier save$/);
        expect(storeState(r)).toMatchObject({ ahead: 0 });
      },
    );

    /** A stand-in glab: signed in unless `auth` is false, `project` and `rules` as the API answers. */
    const glabStub = (a: { auth?: boolean; project?: unknown; rules?: unknown; run?: string }) => {
      const dir = temp('st-glab-');
      write(dir, {
        'project.json': JSON.stringify(a.project ?? {}),
        'rules.json': JSON.stringify(a.rules ?? []),
        glab: `#!/bin/sh
echo "$*" >> '${dir}/calls'
${a.run ?? ''}
case "$*" in
  'auth status '*) exit ${a.auth === false ? '1' : '0'} ;;
  *protected_branches*) cat '${dir}/rules.json' ;;
  *) cat '${dir}/project.json' ;;
esac
`,
      });
      chmodSync(join(dir, 'glab'), 0o755);
      return {
        glab: join(dir, 'glab'),
        calls: () =>
          existsSync(join(dir, 'calls'))
            ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n')
            : [],
      };
    };
    const withGlab = async <T>(glab: string, fn: () => Promise<T>): Promise<T> => {
      const was = process.env.TREE_WEB_GLAB;
      process.env.TREE_WEB_GLAB = glab;
      try {
        return await fn();
      } finally {
        if (was === undefined) Reflect.deleteProperty(process.env, 'TREE_WEB_GLAB');
        else process.env.TREE_WEB_GLAB = was;
      }
    };
    /** GitLab's answers as recorded: the project with the user's role, and one branch's rules. */
    const project = (role: number | null, extra: Record<string, unknown> = {}) => ({
      default_branch: 'main',
      empty_repo: false,
      permissions: {
        project_access: null,
        group_access: role === null ? null : { access_level: role, notification_level: 3 },
      },
      ...extra,
    });
    const level = (access: number | null, extra: Record<string, unknown> = {}) => ({
      access_level: access,
      access_level_description: 'whatever GitLab calls it',
      user_id: null,
      group_id: null,
      deploy_key_id: null,
      ...extra,
    });
    const rule = (levels: unknown[], name = 'main') => ({ name, push_access_levels: levels });
    const ADVICE =
      "the user allows their role to push or unprotects it in the project's settings (GitLab: Settings > Repository > Protected branches)";
    const refused = (who: string, branch = 'main') =>
      `${branch} is a protected branch of the store, and ${who}, so a save's push will be refused: ${ADVICE}`;
    const url = 'git@gitlab.example.com:group/sub/store.git';

    const answers: [string, Parameters<typeof glabStub>[0], string | undefined][] = [
      [
        'No one, for an owner too',
        { project: project(50), rules: [rule([level(0)])] },
        refused('its rule lets no one push'),
      ],
      [
        "a role above the user's",
        { project: project(30), rules: [rule([level(40)])] },
        refused('pushing to it takes Maintainer (your role: Developer)'),
      ],
      [
        "the branch by a pattern, with the project's own default branch",
        {
          project: project(30, { default_branch: 'save.1' }),
          rules: [rule([level(0)], 'savex*'), rule([level(40)], 'save.*')],
        },
        refused('pushing to it takes Maintainer (your role: Developer)', 'save.1'),
      ],
      ['a role they have', { project: project(40), rules: [rule([level(40)])] }, undefined],
      [
        'a role they have in one of two rules',
        { project: project(30), rules: [rule([level(0)]), rule([level(30)], 'm*')] },
        undefined,
      ],
      [
        'a role they have in the project, above the one in its group',
        {
          project: project(30, {
            permissions: { project_access: { access_level: 40 }, group_access: null },
          }),
          rules: [rule([level(40)])],
        },
        undefined,
      ],
      [
        'a role a group the project is shared with may give them',
        {
          project: project(30, { shared_with_groups: [{ group_id: 7, group_access_level: 40 }] }),
          rules: [rule([level(40)])],
        },
        undefined,
      ],
      ['no role known', { project: project(null), rules: [rule([level(40)])] }, undefined],
      [
        'a named user beside No one',
        { project: project(30), rules: [rule([level(0), level(40, { user_id: 12 })])] },
        undefined,
      ],
      [
        'a deploy key, whose role is null',
        { project: project(30), rules: [rule([level(null, { deploy_key_id: 3 })])] },
        undefined,
      ],
      ['no protected branch', { project: project(30), rules: [] }, undefined],
      [
        'another branch only',
        { project: project(30), rules: [rule([level(0)], 'dev')] },
        undefined,
      ],
      [
        'an empty project',
        { project: project(50, { empty_repo: true }), rules: [] },
        `the project is empty, and GitLab may protect main after its first push: if later saves are refused, ${ADVICE}`,
      ],
      [
        'an empty project that names no branch yet',
        { project: project(50, { empty_repo: true, default_branch: null }), rules: [] },
        `the project is empty, and GitLab may protect main after its first push: if later saves are refused, ${ADVICE}`,
      ],
      [
        "an empty project whose branch is protected against the user's push already",
        { project: project(30, { empty_repo: true }), rules: [rule([level(40)])] },
        refused('pushing to it takes Maintainer (your role: Developer)'),
      ],
      ['glab not signed in there', { auth: false, project: project(30) }, undefined],
      ['an error', { project: project(30), run: 'case "$*" in api*) exit 1 ;; esac' }, undefined],
      ['an answer of another shape', { project: ['x'], rules: {} }, undefined],
      [
        'an answer that is no JSON',
        { run: 'case "$*" in api*) echo "<html>"; exit ;; esac' },
        undefined,
      ],
    ];
    it.each(answers)('tw store set, when GitLab answers %s', async (_what, answer, says) => {
      const { glab, calls } = glabStub(answer);
      expect(await withGlab(glab, () => protectionNote(url))).toBe(says);
      const [auth, ...api] = calls();
      expect(auth).toBe('auth status --hostname gitlab.example.com');
      if (answer.auth === false) expect(api).toEqual([]);
      else
        expect(api.sort()).toEqual([
          'api --method GET --hostname gitlab.example.com projects/group%2Fsub%2Fstore',
          'api --method GET --hostname gitlab.example.com projects/group%2Fsub%2Fstore/protected_branches?per_page=100',
        ]);
    });

    it('says nothing, and asks glab nothing, for GitHub and a path on this machine; nor with no glab, or one too slow', async () => {
      const { glab, calls } = glabStub({ project: project(30), rules: [rule([level(0)])] });
      await withGlab(glab, async () => {
        for (const other of ['git@github.com:o/r.git', 'file:///tmp/store.git', '/tmp/store.git'])
          expect(await protectionNote(other)).toBeUndefined();
      });
      expect(calls()).toEqual([]);
      const none = join(temp('st-noglab-'), 'glab');
      expect(await withGlab(none, () => protectionNote(url))).toBeUndefined();
      // Its child keeps stdout open after it is stopped: the set doesn't wait for that either.
      const slow = glabStub({ project: project(30), run: 'sleep 5' });
      const start = Date.now();
      expect(await withGlab(slow.glab, () => protectionNote(url, 300))).toBeUndefined();
      expect(Date.now() - start).toBeLessThan(3000);
    });

    it('tw store set goes on with the note, after the one of a clone in full', async () => {
      const https = 'https://gitlab.example.com/group/sub/store.git';
      /** git that reaches `to` for the store's URL, and answers the public check as a private repo. */
      const reaching =
        (to: string): GitRunner =>
        async (args, o) => {
          if (args.includes('ls-remote')) return { code: 128, out: '', err: 'sign in' };
          const r = await runGit(
            args.map((x) => (x === https ? `file://${to}` : x)),
            o,
          );
          const made = args.at(-1);
          if (r.code === 0 && args.includes('clone') && made)
            git(made, 'remote', 'set-url', 'origin', https);
          return r;
        };
      const { glab } = glabStub({ project: project(40), rules: [rule([level(0)])] });
      const set = (r: string, to: string) =>
        withGlab(glab, () => setStore(r, https, 'terminal', reaching(to)));
      const says = refused('its rule lets no one push');
      const r = temp('st-set-protected-');
      expect(await set(r, bareRepo('st-bare-set-'))).toEqual({
        url: https,
        set: expect.any(String) as string,
        by: 'terminal',
        cloned: true,
        note: says,
      });
      expect(storeState(r)).toMatchObject({ url: https });
      // An empty store has no object to filter, so it warns of nothing: this one has a commit.
      const plain = bareRepo('st-bare-set-plain-', false);
      const first = cloneOf(plain);
      git(first, 'commit', '-q', '--allow-empty', '-m', 'first');
      git(first, 'push', '-q', 'origin', 'HEAD:main');
      const full = await set(temp('st-set-full-'), plain);
      expect(full.note).toStartWith('the store ignored the partial clone (');
      expect(full.note).toEndWith(
        `: cloned in full (every save in .git), checked out sparse · ${says}`,
      );
    });
  });

  describe('the newest saves on the branch, the older ones in its history', () => {
    const bare = bareRepo('st-bare-prune-');
    const url = `file://${bare}`;
    const ra = temp('st-prune-a-');
    const clone = join(ra, STORE_FILE.CLONE);
    /** The stamp of the `n`th save in work: one a minute from 15:00. */
    const nth = (n: number) => `20261218-15${String(n).padStart(2, '0')}00`;
    const PERSONAL = '20261218-145900';
    const notes = (n: number) => `Notes of save ${String(n)}.\n`;
    const onBranch = () => git(bare, 'ls-tree', '--name-only', 'main:sessions/demo').split('\n');
    const saveNth = (n: number) => {
      write(join(ra, 'demo'), { '1-plan/2-notes.md': notes(n) });
      return save(ra, `2026-12-18T15:${String(n).padStart(2, '0')}:00.000Z`);
    };
    const resume = async (r: string, at: string) => {
      const opts = { profile: 'work', at, repos: { app: repo }, guard, progress: () => undefined };
      const { input, steps, tmp } = storeResume(r, 'demo', opts as StoreResumeOptions);
      const run = await runChain('resume', input, steps);
      rmSync(tmp, { recursive: true, force: true });
      return run;
    };

    beforeAll(async () => {
      makeSession(ra, 'demo');
      await setStore(ra, url, 'terminal');
      // One in the other profile, older than every save in work.
      await save(ra, '2026-12-18T14:59:00.000Z', { profile: 'personal' });
      for (let n = 1; n <= KEPT_SAVES; n++) {
        const run = await saveNth(n);
        if (!run.ok) throw new Error(`save ✗: ${JSON.stringify(run.steps)}`);
        expect(run.output?.pruned).toEqual([]);
      }
    });

    it("a save past the count takes the profile's oldest one out in its own commit, says so, and leaves the other profile's and the images", async () => {
      expect(onBranch()).toContain(nth(1));
      const commits = Number(git(bare, 'rev-list', '--count', 'main'));
      const run = await saveNth(KEPT_SAVES + 1);
      expect(run.ok).toBe(true);
      expect(run.output).toMatchObject({
        pruned: [nth(1)],
        index: { sessions: 1, saves: KEPT_SAVES + 1 },
        result: { level: 'success' },
      });
      expect(run.output?.result.text).toEndWith(
        " · 1 older save now only in the store's git history",
      );
      const kept = Array.from({ length: KEPT_SAVES }, (_, i) => nth(i + 2));
      expect(onBranch()).toEqual([PERSONAL, ...kept, 'assets']);
      expect(Number(git(bare, 'rev-list', '--count', 'main'))).toBe(commits + 1);
      const [demo] = indexOf(cloneOf(bare)).sessions;
      expect(demo?.saves.map((x) => basename(x.dir))).toEqual([...kept.reverse(), PERSONAL]);
      expect(brokenLinks(clone)).toEqual([]);
    });

    it('a save from before the shared images, its images still in its own assets/, stays: the version that made it can still convert it', async () => {
      const r = temp('st-prune-old-');
      const own = bareRepo('st-bare-prune-old-');
      makeSession(r, 'demo');
      await setStore(r, `file://${own}`, 'terminal');
      const at = (n: number) => `2026-12-18T19:${String(n).padStart(2, '0')}:00.000Z`;
      await save(r, at(0));
      const first = 'sessions/demo/20261218-190000';
      const old = join(r, STORE_FILE.CLONE);
      write(join(old, first), { [`assets/${image}`]: PNG });
      git(old, 'add', '-A');
      git(old, 'commit', '-q', '-m', 'as before shared images');
      for (let n = 1; n <= KEPT_SAVES + 1; n++) {
        write(join(r, 'demo'), { '1-plan/2-notes.md': notes(n) });
        const run = await save(r, at(n));
        expect(run.output?.pruned).toEqual(n > KEPT_SAVES ? ['20261218-190100'] : []);
      }
      expect(existsSync(join(old, first, 'save.json'))).toBe(true);
      // A resume of it stops whole, before anything is read into the session.
      const back = temp('st-prune-old-back-');
      await setStore(back, `file://${own}`, 'terminal');
      const run = await resume(back, '20261218-190000');
      expect(run.ok).toBe(false);
      expect(run.steps.at(-1)).toMatchObject({
        name: 'pull',
        note: `${first} was saved by an older version of tree-web (it keeps its images in its own assets/): convert the store with that version first (its tw store migrate --push)`,
      });
      expect(existsSync(join(back, 'demo'))).toBe(false);
    });

    it('an unchanged save prunes nothing', async () => {
      const before = onBranch();
      const run = await save(ra, '2026-12-18T16:00:00.000Z');
      expect(run.output).toMatchObject({ unchanged: nth(KEPT_SAVES + 1), pruned: [] });
      expect(onBranch()).toEqual(before);
    });

    it('tw resume --at brings an older one back on another machine, as it was saved, and leaves the clone clean', async () => {
      const rb = temp('st-prune-b-');
      await setStore(rb, url, 'terminal');
      const run = await resume(rb, nth(1));
      expect(run.steps.filter((x) => !x.ok)).toEqual([]);
      const save1 = `sessions/demo/${nth(1)}`;
      expect(run.steps.find((x) => x.name === 'pull')?.note).toBe(
        `${save1} read from the store's git history`,
      );
      expect(run.output?.store.save).toBe(save1);
      expect(readFileSync(join(rb, 'demo/1-plan/2-notes.md'), 'utf8')).toBe(notes(1));
      expect(readFileSync(join(rb, 'demo/assets', image))).toEqual(PNG);
      expect(git(join(rb, STORE_FILE.CLONE), 'status', '--porcelain')).toBe('');
    });

    it('refuses a time with no save, naming the ones on the branch and in the history', async () => {
      const rb = temp('st-prune-c-');
      await setStore(rb, url, 'terminal');
      const none = await resume(rb, '20261218-000000');
      expect(none.ok).toBe(false);
      expect(none.steps.at(-1)?.note).toBe(
        `the store has no save of demo at 20261218-000000: it has ${[PERSONAL, ...Array.from({ length: KEPT_SAVES }, (_, i) => nth(i + 2))].join(', ')}, and in its git history ${nth(1)}`,
      );
      expect(existsSync(join(rb, 'demo'))).toBe(false);
    });

    it('a plain folder keeps every save: it has no history', async () => {
      const to = temp('st-prune-folder-');
      for (let n = 1; n <= KEPT_SAVES + 1; n++) {
        write(join(ra, 'demo'), { '1-plan/2-notes.md': notes(n) });
        const at = `2026-12-18T17:${String(n).padStart(2, '0')}:00.000Z`;
        expect((await saved(ra, 'demo', to, options(at))).pruned).toEqual([]);
      }
      const stamps = readdirSync(join(to, 'sessions/demo')).filter((x) => x !== 'assets');
      expect(stamps.length).toBe(KEPT_SAVES + 1);
    });
  });

  describe('tw forget <s>: a closed session leaves this machine once the store has all of it', () => {
    const bare = bareRepo('st-bare-forget-');
    const url = `file://${bare}`;
    const r = temp('st-forget-');
    const clone = join(r, STORE_FILE.CLONE);
    const opts = (at: string) => {
      const { deps, now, host } = options(at);
      return { deps, now, host } as const;
    };
    const forget = (s: string, at: string) => forgetSession(r, s, 'work', opts(at));
    /** Session `s` with nothing that keeps it here: no stray file and no approval waiting. */
    const closedSession = (s: string) => {
      makeSession(r, s);
      rmSync(join(r, s, 'stray.txt'));
      rmSync(join(r, s, `asks/${PENDING}.json`));
    };
    /** `forget` refuses with `why`, and the session's own files are as they were. */
    const refused = async (s: string, at: string, why: string) => {
      const own = () =>
        files(join(r, s)).filter((f) => !f.startsWith('runs/') && f !== 'chat.jsonl');
      const before = own();
      const said = await forget(s, at).then(
        () => 'forgotten',
        (err: unknown) => String(err),
      );
      expect(said).toBe(`Error: ${s} stays on this machine: ${why}`);
      expect(own()).toEqual(before);
    };

    beforeAll(() => setStore(r, url, 'terminal'));

    it('refuses an open session, a running step and an approval that waits, and saves nothing', async () => {
      makeSession(r, 'busy');
      const waiting = readFileSync(join(r, 'busy', `asks/${PENDING}.json`), 'utf8');
      rmSync(join(r, 'busy', `asks/${PENDING}.json`));
      const file = join(r, 'busy/session.json');
      const { closed, ...open } = JSON.parse(readFileSync(file, 'utf8')) as { closed?: string };
      write(join(r, 'busy'), { 'session.json': JSON.stringify(open) });
      const at = '2026-12-18T18:00:00.000Z';
      await refused(
        'busy',
        at,
        'it is open, and the user closes it on the page (^B s, then x on its row)',
      );
      const id = '20261218-175900-ab01';
      write(join(r, 'busy'), {
        'session.json': JSON.stringify({ ...open, closed }),
        [`runs/${id}.json`]: JSON.stringify({
          ...{ id, chain: 'run', input: { step: 'lint' }, steps: [], output: null, ok: false },
          ...{ state: 'running', pid: process.pid },
        }),
      });
      await refused('busy', at, `run ${id} (lint) is still running`);
      rmSync(join(r, 'busy', `runs/${id}.json`));
      write(join(r, 'busy'), { [`asks/${PENDING}.json`]: waiting });
      await refused(
        'busy',
        at,
        `approval ${PENDING} still waits (tw ask --cancel busy ${PENDING})`,
      );
      expect(git(bare, 'for-each-ref')).toBe('');
    });

    it('refuses when the save fails, with its reason', async () => {
      closedSession('stuck');
      const hook = join(bare, 'hooks/pre-receive');
      writeFileSync(hook, '#!/bin/sh\necho no >&2\nexit 1\n');
      chmodSync(hook, 0o755);
      const said = await forget('stuck', '2026-12-18T18:01:00.000Z').catch(String);
      rmSync(hook);
      expect(said).toStartWith(
        'Error: stuck stays on this machine: its save failed at push: push failed: ',
      );
      expect(existsSync(join(r, 'stuck/session.json'))).toBe(true);
    });

    it("refuses a file the guard held in the save, also when the save is unchanged since; and a file that is no session's", async () => {
      closedSession('kept');
      write(join(r, 'kept'), { '2-runs/2-e2e.log': 'HOLD-ME and do it\n' });
      const why =
        'the guard held 2-runs/2-e2e.log.md in its save, so only this machine has it whole';
      await refused('kept', '2026-12-18T18:02:00.000Z', why);
      const saves = git(bare, 'rev-list', '--count', 'main');
      await refused('kept', '2026-12-18T18:03:00.000Z', why);
      expect(git(bare, 'rev-list', '--count', 'main')).toBe(saves);
      rmSync(join(r, 'kept/2-runs/2-e2e.log'));
      write(join(r, 'kept'), { 'mine.txt': 'x\n', '.DS_Store': 'x' });
      await refused(
        'kept',
        '2026-12-18T18:04:00.000Z',
        'no save holds mine.txt: move what you need first',
      );
      rmSync(join(r, 'kept/mine.txt'));
      write(join(r, 'kept'), { 'asks/mine.txt': 'x\n', 'asks/.DS_Store': 'x' });
      await refused(
        'kept',
        '2026-12-18T18:04:30.000Z',
        'no save holds asks/mine.txt: move what you need first',
      );
    });

    it('saves, then removes the folder and the checkout; the index still lists it, and tw resume brings it back whole', async () => {
      closedSession('done');
      const own = () =>
        files(join(r, 'done'))
          .filter((f) => /^\d+-[\w-]+\//.test(f) || /^(assets|screens)/.test(f))
          .map((f) => [f, readFileSync(join(r, 'done', f), 'latin1')]);
      const before = own();
      expect(before.length).toBeGreaterThan(4);
      const out = await forget('done', '2026-12-18T18:05:00.000Z');
      expect(out).toMatchObject({ s: 'done', save: '20261218-180500', back: 'tw resume done' });
      expect(out.freed).toBeGreaterThan(PNG.length);
      expect(out.gone.sort()).toEqual([`runs/.${RUN}.worker.log`, `runs/${HELD_RUN}.json`].sort());
      expect(readdirSync(r).filter((f) => f.includes('done'))).toEqual([]);
      expect(existsSync(join(clone, 'sessions/done'))).toBe(false);
      expect(git(clone, 'sparse-checkout', 'list').split('\n')).not.toContain('sessions/done');
      expect(git(clone, 'status', '--porcelain')).toBe('');
      expect(indexOf(clone).sessions.map((x) => x.s)).toContain('done');
      const { input, steps, tmp } = storeResume(r, 'done', {
        ...{ profile: 'work', repos: { app: repo }, guard },
        progress: () => undefined,
      });
      const back = await runChain('resume', input, steps);
      rmSync(tmp, { recursive: true, force: true });
      expect(back.steps.filter((x) => !x.ok)).toEqual([]);
      expect(own()).toEqual(before);
    });
  });

  describe('a partial, sparse clone', () => {
    const shared = bareRepo('st-bare-sparse-');
    const url = `file://${shared}`;
    const ra = temp('st-sparse-a-');
    /** Each file of `clone`'s HEAD: its path, its blob, and whether the clone has its bytes. */
    const blobs = (clone: string) => {
      const missing = new Set(
        git(clone, 'rev-list', '--objects', '--missing=print', 'HEAD')
          .split('\n')
          .filter((l) => l.startsWith('?'))
          .map((l) => l.slice(1)),
      );
      return git(clone, 'ls-tree', '-r', 'HEAD')
        .split('\n')
        .map((l) => {
          const [, , sha = '', path = ''] = l.split(/\s+/);
          return { path, sha, here: !missing.has(sha) };
        });
    };
    /**
     * Of the files under `sessions/<s>/` in `clone`'s HEAD: how many it has the bytes of, of how
     * many; and of those whose bytes no file elsewhere shares, how many it has, of how many.
     */
    const bytesOf = (clone: string, s: string) => {
      const all = blobs(clone);
      const inside = (path: string) => path.startsWith(`sessions/${s}/`);
      const own = all.filter((x) => inside(x.path));
      const only = own.filter((x) => !all.some((y) => y.sha === x.sha && !inside(y.path)));
      return {
        here: own.filter((x) => x.here).length,
        of: own.length,
        onlyHere: only.filter((x) => x.here).length,
        only: only.length,
      };
    };
    const saveIn = (r: string, s: string, at: string, extra: Partial<StoreSaveOptions> = {}) => {
      const { input, steps } = storeSave(r, s, { ...options(at), ...extra });
      return runChain('save', input, steps);
    };
    /** The sessions a clone has on disk. */
    const checkedOut = (clone: string) =>
      existsSync(join(clone, 'sessions')) ? readdirSync(join(clone, 'sessions')).sort() : [];
    const ROOT_ONLY = ['.git', 'index.json', 'sessions.md'];
    const TURNED =
      'the clone turned sparse, keeping its objects: only the root files and the sessions saved or resumed here are checked out';
    const IN_FULL = 'cloned in full (every save in .git), checked out sparse';

    beforeAll(async () => {
      makeSession(ra, 'demo');
      makeSession(ra, 'other');
      write(join(ra, 'other'), { '1-plan/3-only.md': 'Only in other.\n' });
      await setStore(ra, url, 'terminal');
      for (const [s, at] of [
        ['demo', '2026-12-18T12:00:00.000Z'],
        ['other', '2026-12-18T12:05:00.000Z'],
      ] as const) {
        const run = await saveIn(ra, s, at);
        if (!run.ok) throw new Error(`save ✗: ${JSON.stringify(run.steps)}`);
      }
    });

    it('tw store set clones the root files only: no session checked out, and none of their bytes', async () => {
      const rb = temp('st-sparse-set-');
      const set = await setStore(rb, url, 'terminal');
      expect(set).toMatchObject({ cloned: true });
      expect(set.note).toBeUndefined();
      const clone = join(rb, STORE_FILE.CLONE);
      expect(readdirSync(clone).sort()).toEqual(ROOT_ONLY);
      expect(git(clone, 'config', 'core.sparseCheckoutCone')).toBe('true');
      expect(git(clone, 'sparse-checkout', 'list')).toBe('');
      const under = blobs(clone).filter((x) => x.path.startsWith('sessions/'));
      expect(under.length).toBeGreaterThan(20);
      expect(under.filter((x) => x.here)).toEqual([]);
    });

    it('tw save <s> checks out sessions/<s> only, its commit lands, and the index still lists the sessions not checked out', async () => {
      const rb = temp('st-sparse-save-');
      makeSession(rb, 'third');
      await setStore(rb, url, 'terminal');
      const run = await saveIn(rb, 'third', '2026-12-18T13:00:00.000Z', { host: 'desk' });
      expect(run.ok).toBe(true);
      expect(run.steps.filter((x) => x.note)).toEqual([]);
      const clone = join(rb, STORE_FILE.CLONE);
      expect(git(clone, 'sparse-checkout', 'list')).toBe('sessions/third');
      expect(checkedOut(clone)).toEqual(['third']);
      expect(bytesOf(clone, 'other')).toMatchObject({ onlyHere: 0 });
      expect(bytesOf(clone, 'other').only).toBeGreaterThan(0);
      expect(git(shared, 'log', '-1', '--format=%s', 'main')).toBe(
        'save third 20261218-130000 from desk',
      );
      const fresh = cloneOf(shared);
      expect(indexOf(fresh).sessions.map((x) => [x.s, x.saves.length])).toEqual([
        ['third', 1],
        ['other', 1],
        ['demo', 1],
      ]);
      // The entries of the sessions not checked out are the ones their machine wrote.
      expect(indexOf(fresh).sessions.slice(1)).toEqual(
        indexOf(join(ra, STORE_FILE.CLONE)).sessions,
      );
      expect(readFileSync(join(fresh, 'sessions.md'), 'utf8')).toContain('| other |');
    });

    it('tw resume <s> on another machine fetches that session only, and it comes back as saved', async () => {
      const rc = temp('st-sparse-resume-');
      await setStore(rc, url, 'terminal');
      const opts = {
        profile: 'work' as const,
        repos: { app: repo },
        guard,
        progress: () => undefined,
      };
      const { input, steps, tmp } = storeResume(rc, 'demo', opts);
      const run = await runChain('resume', input, steps);
      rmSync(tmp, { recursive: true, force: true });
      expect(run.ok).toBe(true);
      expect(run.steps.filter((x) => x.note)).toEqual([]);
      const clone = join(rc, STORE_FILE.CLONE);
      expect(git(clone, 'sparse-checkout', 'list')).toBe('sessions/demo');
      expect(checkedOut(clone)).toEqual(['demo']);
      const demo = bytesOf(clone, 'demo');
      expect(demo.here).toBe(demo.of);
      expect(bytesOf(clone, 'other')).toMatchObject({ onlyHere: 0 });
      // Its windows, panes and images, byte for byte.
      const kept = (r: string) =>
        files(join(r, 'demo')).filter((f) => /^\d+-[\w-]+\//.test(f) || f.startsWith('assets/'));
      expect(kept(rc)).toEqual(kept(ra));
      for (const f of kept(ra))
        expect(readFileSync(join(rc, 'demo', f))).toEqual(readFileSync(join(ra, 'demo', f)));
    });

    it('a clone made in full before turns sparse at its next save, keeping its objects, and partial for the fetches after', async () => {
      const rd = temp('st-sparse-full-');
      git(rd, 'clone', '-q', url, STORE_FILE.CLONE);
      write(rd, { [STORE_FILE.CONFIG]: JSON.stringify({ url, set: 'then', by: 'terminal' }) });
      makeSession(rd, 'fourth');
      const clone = join(rd, STORE_FILE.CLONE);
      expect(checkedOut(clone).length).toBeGreaterThan(1);
      const run = await saveIn(rd, 'fourth', '2026-12-18T14:00:00.000Z');
      expect(run.ok).toBe(true);
      expect(run.steps.filter((x) => x.note).map((x) => [x.name, x.note])).toEqual([
        ['pull', TURNED],
      ]);
      expect(git(clone, 'sparse-checkout', 'list')).toBe('sessions/fourth');
      expect(checkedOut(clone)).toEqual(['fourth']);
      expect(blobs(clone).filter((x) => !x.here)).toEqual([]);
      expect(git(clone, 'config', 'remote.origin.partialclonefilter')).toBe('blob:none');
      // Another machine saves a new pane of other: this clone's next pull leaves its bytes there.
      write(join(ra, 'other'), { '1-plan/4-new.md': 'New on machine a.\n' });
      expect((await saveIn(ra, 'other', '2026-12-18T14:01:00.000Z')).ok).toBe(true);
      write(join(rd, 'fourth'), { '1-plan/3-more.md': 'More.\n' });
      const next = await saveIn(rd, 'fourth', '2026-12-18T14:05:00.000Z');
      expect(next.ok).toBe(true);
      expect(next.steps.filter((x) => x.note)).toEqual([]);
      const added = blobs(clone).filter((x) => x.path.endsWith('/1-plan/4-new.md'));
      expect(added.map((x) => x.here)).toEqual([false]);
    });

    it('a store that ignores or refuses a partial clone is cloned in full, checked out sparse, and the step says so', async () => {
      const plain = bareRepo('st-bare-nofilter-', false);
      git(shared, 'push', '-q', plain, 'main');
      const re = temp('st-sparse-ignored-');
      const set = await setStore(re, `file://${plain}`, 'terminal');
      expect(set.note).toBe(
        `the store ignored the partial clone (filtering not recognized by server, ignoring): ${IN_FULL}`,
      );
      const clone = join(re, STORE_FILE.CLONE);
      expect(readdirSync(clone).sort()).toEqual(ROOT_ONLY);
      expect(blobs(clone).filter((x) => !x.here)).toEqual([]);
      // A save that has to clone says so in its store step.
      const rf = temp('st-sparse-refused-');
      makeSession(rf, 'demo');
      const config = { url: `file://${plain}`, set: 'then', by: 'terminal' };
      write(rf, { [STORE_FILE.CONFIG]: JSON.stringify(config) });
      const refuses: GitRunner = (args, o) =>
        args.includes('clone') && args.includes('--filter=blob:none')
          ? Promise.resolve({ code: 128, out: '', err: 'fatal: filter not allowed\n' })
          : runGit(args, o);
      const run = await saveIn(rf, 'demo', '2026-12-18T15:00:00.000Z', { git: refuses });
      expect(run.ok).toBe(true);
      expect(run.steps[0]).toMatchObject({
        name: 'store',
        note: `the store refused a partial clone (fatal: filter not allowed): ${IN_FULL}`,
      });
      expect(git(join(rf, STORE_FILE.CLONE), 'sparse-checkout', 'list')).toBe('sessions/demo');
    });

    it('two machines saving two sessions at once: the rebased index lists all, though neither has the other checked out', async () => {
      const both = bareRepo('st-bare-sparse-two-');
      const [rx, ry] = [temp('st-sparse-x-'), temp('st-sparse-y-')];
      makeSession(rx, 'alpha');
      makeSession(rx, 'gamma');
      makeSession(ry, 'beta');
      for (const r of [rx, ry]) await setStore(r, `file://${both}`, 'terminal');
      expect((await saveIn(rx, 'gamma', '2026-12-18T16:00:00.000Z')).ok).toBe(true);
      const { gitA, gitB, saved } = race();
      const [a, b] = await Promise.all([
        saveIn(rx, 'alpha', '2026-12-18T16:01:00.000Z', { git: gitA }).finally(saved),
        saveIn(ry, 'beta', '2026-12-18T16:01:01.000Z', { git: gitB }),
      ]);
      expect([a.ok, b.ok]).toEqual([true, true]);
      expect(b.output?.store).toMatchObject({ pulled: 1, tries: 2 });
      expect(checkedOut(join(ry, STORE_FILE.CLONE))).toEqual(['beta']);
      const fresh = cloneOf(both);
      expect(indexOf(fresh).sessions.map((x) => x.s)).toEqual(['beta', 'alpha', 'gamma']);
      expect(readFileSync(join(fresh, 'sessions.md'), 'utf8')).toContain('| gamma |');
      expect(git(fresh, 'status', '--porcelain')).toBe('');
    });

    it('tw resume <query> picks in code: an id the store holds, one match clear of the rest; else the ranked candidates, guarded, and nothing checked out', async () => {
      const rq = temp('st-sparse-query-');
      await setStore(rq, url, 'terminal');
      const find = (query: string) => findSession(rq, query, { guard });
      expect(await find('other')).toEqual({ s: 'other', by: 'id', score: 100, next: 0, notes: [] });
      expect(await find('OTH')).toEqual({ s: 'other', by: 'match', score: 80, next: 0, notes: [] });
      // Every session here is "Guard Crew on /x": a tie.
      const judged = calls.length;
      const tie = await find('guard crew');
      expect(calls.length).toBeGreaterThan(judged);
      expect(tie).toMatchObject({
        s: null,
        query: 'guard crew',
        store: url,
        result: {
          level: 'error',
          text: '4 sessions match "guard crew" within 20 points (of 100) of the best: show the user the candidates, and tw resume <s> the one they name',
        },
      });
      expect(tie.s === null && tie.candidates).toEqual([
        {
          s: 'fourth',
          title: 'Guard Crew on /x',
          issue: 'app#7',
          last: '2026-12-18T14:05:00.000Z',
          host: 'laptop',
          profile: 'work',
          score: 100,
        },
        {
          s: 'other',
          title: 'Guard Crew on /x',
          issue: 'app#7',
          last: '2026-12-18T14:01:00.000Z',
          host: 'laptop',
          profile: 'work',
          score: 100,
        },
        {
          s: 'third',
          title: 'Guard Crew on /x',
          issue: 'app#7',
          last: '2026-12-18T13:00:00.000Z',
          host: 'desk',
          profile: 'work',
          score: 100,
        },
        {
          s: 'demo',
          title: 'Guard Crew on /x',
          issue: 'app#7',
          last: '2026-12-18T12:00:00.000Z',
          host: 'laptop',
          profile: 'work',
          score: 100,
        },
      ]);
      // The same query on the same index: the same answer.
      expect(await find('guard crew')).toEqual(tie);
      expect(await find('kubernetes')).toMatchObject({
        s: null,
        candidates: [],
        result: { text: 'no session matches "kubernetes": tw resume lists them all' },
      });
      expect(readdirSync(join(rq, STORE_FILE.CLONE)).sort()).toEqual(ROOT_ONLY);
    });
  });
});

describe('pickSession: tw resume <query> in code', () => {
  const entry = (s: string, title: string, issue: string, [host, at]: [string, string]) => {
    const [repo = '', iid = '0'] = issue.split('#');
    const saves = [{ at, host, closed: false, dir: `sessions/${s}/x` }];
    return {
      s,
      title,
      issue: { repo, iid: Number(iid), url: `${WEB}/-/issues/${iid}` },
      closed: false,
      saves,
    };
  };
  const index: StoreIndex = {
    sessions: [
      entry('ts-6', 'tree-web store growth: a partial clone, tw resume <query>', 'sessions#6', [
        'desk',
        '2026-12-18T10:00:00.000Z',
      ]),
      entry('ts-5', 'tree-web store: save and resume', 'sessions#5', [
        'laptop',
        '2026-12-17T10:00:00.000Z',
      ]),
      entry('be-44', 'Session store on GitLab', 'backend#44', ['desk', '2026-12-16T10:00:00.000Z']),
      entry('be-4', 'Guard Crew on /x', 'backend#4', ['laptop', '2026-12-15T10:00:00.000Z']),
    ],
  };
  const at = (s: string) => index.sessions.find((x) => x.s === s)?.saves[0]?.at ?? '';
  const ranked = (...pairs: [string, number][]) =>
    pairs.map(([s, score]) => ({ s, score, last: at(s) }));

  it('an exact id wins, case folded, over a session whose words match as well', () => {
    expect(pickSession(index, 'be-4')).toMatchObject({ pick: 'be-4', by: 'id' });
    expect(pickSession(index, ' TS-6 ')).toMatchObject({ pick: 'ts-6', by: 'id' });
  });

  it('one match clear of the rest is picked: words of the title, the issue, a prefix, a host', () => {
    expect(pickSession(index, 'store growth')).toEqual({
      pick: 'ts-6',
      by: 'match',
      // Half the words: 50. Ties go to the newest save.
      ranked: ranked(['ts-6', 100], ['ts-5', 50], ['be-44', 50]),
    });
    expect(pickSession(index, 'backend#44')).toEqual({
      pick: 'be-44',
      by: 'match',
      // 4 is not 44: a number matches only itself.
      ranked: ranked(['be-44', 100], ['be-4', 50]),
    });
    expect(pickSession(index, 'growt')).toMatchObject({
      pick: 'ts-6',
      ranked: ranked(['ts-6', 80]),
    });
    expect(pickSession(index, 'Gitláb')).toMatchObject({ pick: 'be-44' });
  });

  it('a tie, or a best under the least a pick scores, picks none and ranks the candidates', () => {
    expect(pickSession(index, 'tree-web store')).toEqual({
      pick: null,
      by: null,
      ranked: ranked(['ts-6', 100], ['ts-5', 100], ['be-44', 33]),
    });
    expect(pickSession(index, 'laptop')).toMatchObject({
      pick: null,
      ranked: ranked(['ts-5', 100], ['be-4', 100]),
    });
    // Its letters in order (a typo): 40, under 60.
    expect(pickSession(index, 'grwth')).toEqual({
      pick: null,
      by: null,
      ranked: ranked(['ts-6', 40]),
    });
    expect(pickSession(index, 'kubernetes')).toEqual({ pick: null, by: null, ranked: [] });
    expect(pickSession({ sessions: [] }, 'store')).toEqual({ pick: null, by: null, ranked: [] });
  });

  it('is the same every time: the same index and query, in any order of the index, give the same answer', () => {
    for (const q of ['store growth', 'tree-web store', 'laptop', 'grwth']) {
      const once = pickSession(index, q);
      expect(pickSession(index, q)).toEqual(once);
      expect(pickSession({ sessions: [...index.sessions].reverse() }, q)).toEqual(once);
    }
  });
});
