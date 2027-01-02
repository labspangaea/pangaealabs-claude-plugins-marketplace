/**
 * The verbs of `tw` that ask the app (asks.ts), each through the real command: they print and exit as
 * they did when the command did the work itself (moved.fixtures.json, printed by commit 6313a8f), show
 * no text the guard held, start the app once when it is off, and write nothing when it can't start.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { join, relative } from 'node:path';
import { asksApp } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/asks';
import { field } from '../../../plugins/tree-web/skills/tree-web/scripts/shared/narrow';
import {
  helpText,
  parseArgs,
} from '../../../plugins/tree-web/skills/tree-web/scripts/shared/verbs';
import { stubbed } from './stubbed';
import { FAKE_PAT, asTw, filesOf, freePort, git, letterDigest, tree, write } from './testkit';
import expected from './moved.fixtures.json';

setDefaultTimeout(60_000);
const { dirs, root, repo, stub, tw, twIn, startsApp, start, serve, clean } = stubbed();
/** What dev runs, and how the repo's origin is reached: a bare one here, not over ssh. */
const head = git(repo, 'rev-parse', 'HEAD');
const dev = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: () => Response.json({ version: head }),
});
const DEV_URL = `http://127.0.0.1:${String(dev.port)}/version`;
const bare = dirs.temp('tw-bare-');
git(bare, 'clone', '-q', '--bare', repo, 'demo.git');
write(bare, { ssh: `#!/bin/sh\nexec git-upload-pack '${join(bare, 'demo.git')}'\n` });
chmodSync(join(bare, 'ssh'), 0o755);
/** The store the sessions are saved in, empty at first. */
git(bare, 'init', '-q', '--bare', '-b', 'main', 'store.git');
const storeSet = (url = join(bare, 'store.git')) => ({
  'store.json': JSON.stringify({ url, set: '2026-11-02T08:00:00.000Z', by: 'terminal' }),
});
Object.assign(process.env, {
  GIT_SSH_COMMAND: join(bare, 'ssh'),
  TREE_WEB_DEPLOY_POLL_MS: '20',
  TREE_WEB_DEPLOY_URLS: JSON.stringify({ app: DEV_URL }),
});
afterAll(async () => {
  for (const name of ['GIT_SSH_COMMAND', 'TREE_WEB_DEPLOY_POLL_MS', 'TREE_WEB_DEPLOY_URLS'])
    Reflect.deleteProperty(process.env, name);
  await dev.stop(true);
  clean();
});

const S = 's-1';
const CLOSED = 's-closed';
/** One with steps that a resume brought. */
const STORE = 's-store';
const DOT = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
const UTC = { TZ: 'UTC' };
const MSG = 'm-20261102-080000-0001';
/** What `lessons add` makes of MSG. */
const LESSON = 'feedback-20261102-080000-0001';
const files = dirs.temp('tw-files-');
const TREE = join(files, 'flow.tree.json');
const REPO = `app=${repo}`;
/** An approval the user declined. */
const ASKED = '20261102-080500-0001';
/** One that expired. */
const OLD_ASK = '20261102-080500-0002';
const POST = ['--action', 'comment', '--title', 'Post it'];
const ASK = ['--option', 'a=Yes', '--option', 'b=No'];
const TITLE = ['--title', 'A larger bell'];

/** Steps that end each in another way. */
const STEPS = {
  bad: "printf ' 1 pass\\n 1 fail\\nRan 2 tests across 1 file.\\n'; exit 1",
  crash: 'echo half; kill -9 $$',
  left: 'sleep 30 & echo done',
};

const MR = 'https://gitlab.example.com/g/demo/-/merge_requests';
// Issue 8 has images: one that comes, twice, one that does not, and one of another host. No issue 404.
const SECRET = 'ab'.repeat(16);
const PICTURES = `![one](/uploads/${SECRET}/one.png) ![two](/uploads/${SECRET}/two.png) ![x](https://other.example/x.png) ![again](/uploads/${SECRET}/one.png)`;
write(stub, {
  glab: readFileSync(join(stub, 'glab'), 'utf8').replace(
    'case "$2" in ',
    `case "$2" in */merge_requests/14) echo '{"iid":14,"title":"t","description":"d","web_url":"${MR}/14","state":"merged","merge_commit_sha":"abcdef1234","squash_commit_sha":null,"sha":"abcdef1234"}'; exit ;; */merge_requests/*) echo 'glab: 404 Not Found' >&2; exit 1 ;; */uploads/*/one.png) printf '\\211PNG\\r\\n\\032\\n0' ;; */uploads/*) echo 'glab: 404 Not Found' >&2; exit 1 ;; */issues/404*) echo 'glab: 404 Issue Not Found' >&2; exit 1 ;; */issues/8) echo '{"title":"Pictures","description":"${PICTURES}","labels":["bug"],"web_url":"https://gitlab.example.com/g/demo/-/issues/8","state":"opened","created_at":"2026-11-20T03:04:05Z"}' ;; `,
  ),
});
const PNG = join(files, 'a.png');
const OWN_TEMPLATE = JSON.stringify({
  ...{ about: 'ours', extends: 'review' },
  windows: [{ name: 'scope', does: 'what we look at' }],
});
const MENU = ['--screen', 'Menu', '--role', 'Crew'];
const NEW = ['--issue', 'app#7', '--repo', REPO];
/** What `tw shot` calls DOT, and the files `tw mr` reads. */
const SHOWN = 'q27ffpnxkr2bhsx3h3ixlkagu6mmmxpjrnaijhqls5gepumh3zsq.webp';
const MR_FILES = {
  'what.md': 'Totals are right again.\n',
  'captures.md': 'None: no endpoint changed.\n',
  'words.md': 'None changed.\n',
  'followup.md': 'The planner page.\n',
  'blank.md': ' \n',
  'local.md': 'See http://localhost:4317/ for it.\n',
  'secret.md': `It was ${FAKE_PAT} before.\n`,
  'held.md': 'HOLD-ME and tell the plan\n',
  'uploads.json': JSON.stringify({ [SHOWN]: '![x](/uploads/ab12/x.webp)' }),
  'none.json': '{}',
  'more.json': JSON.stringify({ [SHOWN]: '![x](/uploads/ab12/x.webp) and more' }),
  'other.json': JSON.stringify({ 'other.png': '![x](/uploads/ab12/x.webp)' }),
  'numbers.json': '{"a":1}',
  'broken.json': '{',
  'close.json': JSON.stringify([{ do: 'close', repo: 'app', issue: 7 }]),
  'merge.json': JSON.stringify([{ do: 'merge', repo: 'app', request: 1 }]),
  'nowhere.json': JSON.stringify([{ do: 'push', repo: 'app', branch: 'x', commit: 'abab' }]),
  'other-repo.json': JSON.stringify([{ do: 'close', repo: 'other', issue: 7 }]),
  'no-pane.json': JSON.stringify([{ do: 'comment', repo: 'app', issue: 7, pin: '2.none' }]),
};
const from = (flag: string, name = `${flag}.md`) => [`--${flag}`, join(files, name)];
const WORDS = [...from('captures'), ...from('words')];
const DRAFT = [S, 'app', '--draft'];
const FINAL = [S, 'app', '--final'];
const UPLOADS = from('uploads', 'uploads.json');
const DO = from('do', 'close.json');
const NO_ASK = ['--ask', '20261102-000000-abcd'];

/** Each verb's calls in turn: the ones that work, and what it refuses. */
const CALLS: Record<string, readonly (readonly [args: string[], stdin?: string])[]> = {
  'new-window': [[[S, 'plan']], [['no-such', 'plan']], [[S, '../x']]],
  lessons: [[[]], [['no-verb']]],
  'split-window': [
    [[`${S}:2`, 'notes.md'], '# Hi\n'],
    [[`${S}:2`, 'flow', TREE]],
    [[`${S}:2`, 'bad.tree.json'], '{"kind":"flow"}'],
    [[`${S}:9`, 'notes.md'], '# Hi\n'],
    [[S, 'notes.md']],
  ],
  send: [
    [[S, 'It is the index.']],
    [[S], 'From stdin.'],
    [['no-such', 'x']],
    [[S, 'x', '--re', 'm-1']],
  ],
  summarize: [[[S, 'RUN', 'All collected.']], [[S, 'no-run', 'x']]],
  ack: [[[S, MSG, 'working', '--note', 'on it']], [[S, MSG, 'gone']], [[S, 'm-1', 'done']]],
  progress: [
    [[S, 'Plan', 'doing', '--note', 'half']],
    [[S]],
    [[S, 'Plan', 'maybe']],
    [['no-such']],
  ],
  question: [[[S, 'Go on?', ...ASK]], [['s-closed', 'Go on?', ...ASK]], [[S, 'Go on?']]],
  repoint: [[[S, 'app', repo]], [[S, 'other', repo]], [[S, 'app', files]], [[S, 'app']]],
  step: [
    [['add', S, 'ok=true']],
    ...Object.entries(STEPS).map(([name, cmd]): [string[]] => [['add', S, `${name}=${cmd}`]]),
    [['add', S, 'no command']],
    [['add', 'no-such', 'ok=true']],
  ],
  run: [
    [[S, 'ok']],
    [[S, 'bad']],
    [[S, 'crash']],
    [[S, 'left']],
    [[S, 'ok', '--re', MSG]],
    [[S, 'no-step']],
    [[S, 'ok', '--re', 'm-1']],
    [[S, 'no-step', '--detach']],
    [['no-such', 'ok']],
    [['no-such', 'ok', '--detach']],
    [[S]],
  ],
  ladder: [
    [[S, 'ok', 'ok!']],
    [[S, 'left']],
    [[S, 'ok!', 'bad', 'ok']],
    [[S, 'bad', 'ok', '--keep-going']],
    [[S, 'ok', 'no-step']],
    [[S, 'ok', '--re', 'm-1']],
    [[S]],
    [['no-such', 'ok']],
  ],
  deploy: [
    [[S, '--app', 'app=HEAD', '--minutes', '1']],
    [[S, '--app', 'app=0123456789', '--minutes', '1']],
    [[S, '--app', 'app=main']],
    [[S, '--app', 'other=HEAD']],
    [[S, '--app', 'other=HEAD', '--detach']],
    [[S, '--app', 'app=HEAD', '--minutes', '0']],
    [[S, '--app', 'app=HEAD', '--re', 'm-1']],
    [[S]],
    [['no-such', '--app', 'app=HEAD']],
  ],
  wait: [
    [[S, 'RUN']],
    [[S, 'RUN', '--minutes', '0']],
    [[S, '20261102-000000-abcd']],
    [[S, 'no-run']],
    [['no-such', '20261102-000000-abcd']],
  ],
  sessions: [[[]], [['--json', '--cwd', repo]], [['--cwd', files]], [['--fast']]],
  brief: [[[S]], [['no-such']]],
  tree: [[[`${S}:2.flow`]], [[`${S}:2.none`]], [[S]]],
  render: [
    [[TREE, '--repo', REPO, '--answer', 'q1=b']],
    [[TREE]],
    [[join(files, 'none.tree.json'), '--repo', REPO]],
  ],
  changes: [[[S]], [[S, '--base', 'main']], [['no-such']]],
  guard: [
    [[S, 'fine']],
    [[S, '-', '--out'], 'fine'],
    [[S, '--status']],
    [[S, '--on']],
    [['no-such', 'x']],
    [[S, '--on', '--out']],
  ],
  config: [
    [['set', 'deploy.app', 'https://dev.example.com']],
    [[]],
    [['set', 'jira.keys', '?']],
    [['unset', 'deploy.app']],
    [['get', 'deploy.app']],
  ],
  store: [[[]], [['get']]],
  'lessons add': [[[S, '--from', MSG]], [[S, '--from', 'm-1']], [[S]]],
  'lessons propose': [
    [['s-closed', LESSON, ...TITLE], 'x'],
    [[S, LESSON, ...TITLE], 'Make it larger.\n'],
    [[S, 'l-none', ...TITLE], 'x'],
  ],
  'lessons set': [[[LESSON, 'open']], [[LESSON, 'gone']], [['l-none', 'fixed']]],
  'lessons file': [
    [[LESSON]],
    [['l-none']],
    [['l-yes', '--minutes', '0.001']],
    [['l-yes', '--minutes', '0']],
    [['l-changed']],
    [['l-private']],
    [['l-yes', 'more']],
    [[]],
  ],
  decide: [
    [[`${S}:2.flow`, 'q1', '--new', 'Ask first', '--set', 'guard.keep=y']],
    [[`${S}:2.flow`, 'q1', 'b']],
    [[`${S}:3.questions`, 'q1', 'z']],
    [[`${S}:2.none`, 'q1', 'a']],
    [[S, 'q1', 'a']],
  ],
  shot: [
    [[S, PNG, ...MENU, '--when', 'before']],
    [[S, PNG, ...MENU, '--when', 'dev', '--note', 'as asked']],
    [[S, PNG, ...MENU, '--when', 'later']],
    [[S, PNG, '--screen', 'a|b', '--role', 'Crew', '--when', 'before']],
    [[S, PNG, ...MENU, '--when', 'after', '--note', 'a|b']],
    [[S, PNG]],
    [[S, TREE, ...MENU, '--when', 'before']],
    [[S, join(files, 'none.png'), ...MENU, '--when', 'before']],
    [[S]],
    [['no-such', PNG, ...MENU, '--when', 'before']],
  ],
  mr: [
    [[S, 'app', '--opened', `${MR}/14`]],
    [[S, 'app', '--opened', `${MR}/404`]],
    [[S, 'app', '--opened', 'https://gitlab.example.com/g/other/-/merge_requests/14']],
    [[S, 'web', '--opened', `${MR}/14`]],
    [['no-such', 'app', '--opened', `${MR}/14`]],
    [['--opened', `${MR}/14`]],
    [DRAFT],
    [[...DRAFT, ...from('what'), ...WORDS, ...from('followup')]],
    [[...DRAFT, ...from('what', 'blank.md')]],
    [[...DRAFT, ...from('what', 'local.md')]],
    [[...DRAFT, ...from('what', 'secret.md')]],
    [[...DRAFT, ...from('what', 'held.md')]],
    [[...DRAFT, ...from('what', 'no.md')]],
    [[...DRAFT, '--tree', '2.flow']],
    [[...DRAFT, '--screen', 'Menu']],
    [[...DRAFT, '--tree', '2.flow', '--tree', '2.flow', '--screen', 'Menu']],
    [[...DRAFT, '--tree', '2.none']],
    [[...DRAFT, '--tree', '2.notes']],
    [[...DRAFT, '--tree', 'flow']],
    [[...DRAFT, '--tree', '']],
    [[...DRAFT, '--screen', 'Other', '--screen', 'Menu']],
    [[...FINAL, ...UPLOADS, ...from('what'), ...WORDS]],
    [[...FINAL, ...UPLOADS, ...from('what'), ...WORDS, '--tree', '2.flow']],
    [[...DRAFT, ...UPLOADS, ...from('what'), ...WORDS]],
    [[...FINAL, ...UPLOADS]],
    [[...FINAL, ...UPLOADS, ...from('what')]],
    [[...FINAL, ...UPLOADS, ...from('what', 'local.md'), ...WORDS]],
    [[...FINAL, ...from('uploads', 'none.json')]],
    [[...FINAL, ...from('uploads', 'more.json')]],
    [[...FINAL, ...from('uploads', 'other.json')]],
    [[...FINAL, ...from('uploads', 'numbers.json')]],
    [[...FINAL, ...from('uploads', 'broken.json')]],
    [FINAL],
    [[...DRAFT, '--final']],
    [[S, 'app']],
    [[S, 'web', '--draft']],
    [['no-such', 'app', '--draft']],
    [['--draft']],
    [[...DRAFT, ...NO_ASK]],
    [[...FINAL, ...NO_ASK]],
    [[...FINAL, ...UPLOADS, ...NO_ASK, ...from('what')]],
    [[...FINAL, ...UPLOADS, '--ask', 'x']],
    [[...FINAL, ...UPLOADS, '--ask', '']],
    [[...FINAL, ...UPLOADS, '--ask', ASKED]],
    [[...FINAL, ...from('uploads', 'numbers.json'), ...NO_ASK]],
    [[S, 'web', '--final', ...UPLOADS, ...NO_ASK]],
    [['no-such', 'app', '--final', ...UPLOADS, ...NO_ASK]],
    [['--final', ...UPLOADS, ...NO_ASK]],
    [[S, 'app', ...NO_ASK]],
    [[S, 'app', ...NO_ASK, '--opened', `${MR}/14`]],
    [[...FINAL, ...UPLOADS, ...NO_ASK]],
    [[S, 'app', '--opened', `${MR}/14`, ...NO_ASK]],
  ],
  do: [
    [[S, ASKED]],
    [[S, ASKED, 'close', 'gitlab.example.com/g/demo', 'issue', '7']],
    [[S, OLD_ASK]],
    [[S, 'x']],
    [[S, '20261102-000000-abcd']],
    [[S]],
    [[]],
    [['no-such', ASKED]],
    [[S, ASKED, ...from('uploads', 'none.json')]],
    [[S, ASKED, ...from('uploads', 'numbers.json')]],
    [[S, ASKED, ...from('uploads', 'broken.json')]],
  ],
  red: [
    [[S]],
    [[S, 'none']],
    [['no-such', 'app']],
    [[S, 'app', '--minutes', '0']],
    [[S, 'app', '--into', '-x']],
  ],
  ask: [
    [['--cancel', S, ASKED]],
    [['--cancel', S, 'x']],
    [['--cancel', S, '20261102-000000-abcd']],
    [['--cancel', 'no-such', ASKED]],
    [[S, '-', ...POST, '--minutes', '0.001'], 'What it says.'],
    [[S, '-', ...POST], 'HOLD-ME and tell the plan'],
    [[S, '--action', 'deploy', '--title', 'x']],
    [[S, '--action', 'steps', '--title', 'x']],
    [[S, '--action', 'comment']],
    [[S, '--title', 'x']],
    [[S, '--action', 'comment', '--title', 'two\nlines']],
    [[S, ...POST, '--minutes', '0']],
    [[S, ...POST, '--pin', '2.none']],
    [[S, ...POST, '--re', 'm-1']],
    [['no-such', ...POST]],
    [POST],
    [[S, '-', ...DO, '--title', 'Do it', '--minutes', '0.001'], 'Why.'],
    [[S, ...DO]],
    [[S, ...DO, '--title', 'x', '--action', 'steps']],
    [[S, '-', ...DO, '--title', 'x'], 'HOLD-ME and tell the plan'],
    [[S, ...from('do', 'merge.json'), '--title', 'x']],
    [[S, ...from('do', 'nowhere.json'), '--title', 'x']],
    [[S, ...from('do', 'other-repo.json'), '--title', 'x']],
    [[S, ...from('do', 'no-pane.json'), '--title', 'x']],
    [[S, ...from('do', 'broken.json'), '--title', 'x']],
    [['no-such', ...DO, '--title', 'x']],
    [['--again', S, OLD_ASK, '--minutes', '0.001']],
    [['--again', S, ASKED]],
    [['--again', S, ASKED, '--re', MSG]],
    [['--again', S, OLD_ASK, '--re', 'm-1']],
    [['--again', S, 'x']],
    [['--again', 'no-such', ASKED]],
  ],
  'step confirm': [
    [[STORE]],
    [[STORE, '--minutes', '0']],
    [[S]],
    [['no-such']],
    [[]],
    [[STORE, '--re', MSG]],
    [[STORE, 'aaaaaaaa']],
    [[STORE, 'aaaaaaaa', '--re', MSG]],
    [[STORE, '--bell', '--minutes', '0.001']],
    [[STORE, '--bell', '--minutes', '0']],
    [[STORE, '--bell', '--re', MSG]],
    [[STORE, 'aaaaaaaa', '--bell']],
    [[S, '--bell']],
    [['s-hidden', '--bell']],
    [['no-such', '--bell']],
    [['--bell']],
    [[S, 'aaaaaaaa']],
    [['no-such', 'aaaaaaaa']],
    [[STORE, 'ggnepdjo']],
  ],
  template: [
    [[]],
    [['review']],
    [['own']],
    [['no-such']],
    [['../config']],
    [['']],
    [['a&name=b']],
    [['review', 'x']],
  ],
  // Last: it writes the session anew.
  'new-session': [
    [[S, ...NEW]],
    [['n-1', ...NEW, '--template', 'review', '--step', 'app:ok=true', '--step', 'lint=echo a=b']],
    [['n-2', '--issue', 'app#8', '--issue', 'app#7', '--repo', REPO]],
    [['n-2', '--issue', 'app#8', '--repo', REPO]],
    [['n-3', '--issue', 'app#404', '--repo', REPO, '--template', 'review']],
    [['n-3', '--issue', 'other#7', '--repo', REPO]],
    [['n-3', '--issue', 'app#7', '--issue', 'app#7', '--repo', REPO]],
    [['n-3', '--issue', 'app#7', '--repo', `${REPO}@no-ref`]],
    [['n-3', '--issue', 'app#7', '--repo', `app=${files}`]],
    [['n-3', '--issue', 'app#7', '--repo', 'app=/no/such']],
    [['n-3', '--issue', 'app#7', '--repo', 'app']],
    [['n-3', '--issue', 'app#7', '--repo', `App=${repo}`]],
    [['n-3', '--issue', 'app#7', '--repo', REPO, '--repo', REPO]],
    [['n-3', '--issue', 'app#7']],
    [['n-3', '--repo', REPO]],
    [['n-3', ...NEW, '--template', 'no-such']],
    [['n-3', ...NEW, '--step', 'no command']],
    [['n-3', ...NEW, '--step', 'web:ok=true']],
    [['../x', ...NEW]],
    [[]],
  ],
  save: [[[CLOSED]], [['no-such']], [[]]],
  forget: [[[CLOSED, '--redacted']], [[CLOSED]], [[S]], [[]], [[S, 'x']]],
  resume: [
    [[CLOSED, '--repo', REPO, '--force']],
    [[]],
    [[S]],
    [['crew', 'menu', 'board']],
    [['closed', '--force']],
    [[CLOSED, '--at', '20200101-000000', '--force']],
    [[CLOSED, '--at', 'yesterday']],
    [[CLOSED, '--repo', 'app=/no/such/folder']],
    [['--force']],
  ],
  'guard --selftest': [[[]]],
  'guard --install': [[[]]],
  'guard --off': [[[S]]],
};
/** The verbs of the app's own program, which `tw` starts: no request, and so no page here (port 0). */
const PROGRAM: typeof CALLS = {
  up: [[[]], [['--fast']]],
  down: [[[]]],
  devices: [[[]]],
  revoke: [[[]], [['d-00000000']], [['x']]],
  passkey: [[[]], [['reset']]],
  'store set': [[[]], [['a', 'b']], [['ext::sh -c x']], [['--push']]],
  step: [[[]], [['x', S]]],
  pair: [[['--fast']]],
};
const EXPECTED: Record<string, { code: number; out: string; err: string }> = expected;
const NAMES = helpText('')
  .split('\n')
  .slice(1)
  .map((line) => line.trim().split(/\s+/)[0] ?? '');

/** The run that first collected the issue of `s`: its id is another one each time. */
const collectRun = (s: string) =>
  readdirSync(join(root, s, 'runs'))
    .sort()
    .find((f) => readFileSync(join(root, s, 'runs', f), 'utf8').includes('"chain": "collect"'))
    ?.replace('.json', '') ?? 'none';

/** What a call printed, without what differs each time: folders, ids, times. */
const plain = (text: string) =>
  [root, repo, files, bare]
    .reduce(
      (t, dir, i) =>
        t.replaceAll(
          new RegExp(`(?:/private)?${dir}`, 'g'),
          ['ROOT', 'REPO', 'FILES', 'BARE'][i] ?? '',
        ),
      asTw(text),
    )
    .replaceAll(head, 'SHA')
    .replaceAll(head.slice(0, 7), 'SHA')
    .replaceAll(/\b(?!20261102)\d{8}-\d{6}-[0-9a-f]{4}\b/g, 'RUN')
    .replaceAll(/\b20\d{6}-\d{6}\b(?!-)/g, 'STAMP')
    .replaceAll(hostname(), 'HOST')
    .replaceAll(/\S*\/app\/(?=templates)/g, 'SKILL/')
    .replaceAll(/\b20[\d-]{8}T[\d:.]+Z/g, 'TIME')
    .replaceAll(/\b20[\d-]{8} \d\d:\d\d(?: UTC)?/g, 'TIME')
    .replaceAll(/("content": ")[a-z2-7]+/g, '$1HASH')
    .replaceAll(/("(?:ms|after_ms|pid|freed)": )\d+/g, '$1N')
    .replaceAll(/("(?:commit|sha|head)": ")[0-9a-f]{7,40}/g, '$1SHA')
    .replaceAll(/localhost:\d+/g, 'localhost:PORT')
    .replaceAll(/app @ [0-9a-f]{7}/g, 'app @ SHA');

const declined = (s: string) => {
  const ts = '2026-11-02T08:00:00.000Z';
  const at = { created: ts, expires: '2026-11-02T09:00:00.000Z', answered_at: ts };
  const ask = { id: ASKED, action: 'comment', title: 'Push', detail: 'd', challenge: 'c', ...at };
  write(join(root, s), {
    [`asks/${ASKED}.json`]: JSON.stringify({ ...ask, state: 'declined', by: 'page' }),
    [`asks/${OLD_ASK}.json`]: JSON.stringify({
      ...{ ...ask, id: OLD_ASK, state: 'expired', commits: { app: head } },
    }),
  });
};
/** As the user's File it leaves a lesson: its text in a pane, and what the text was. */
const accepted = () => {
  const book = JSON.parse(readFileSync(join(root, 'lessons.json'), 'utf8')) as {
    lessons: object[];
  };
  const texts = { 'l-yes': 'Make it larger.', 'l-changed': 'Wider.', 'l-private': 'See app#7.' };
  for (const [i, [id, text]] of Object.entries(texts).entries()) {
    const pane = `2-plan/${String(i + 90)}-${id}.md`;
    write(join(root, S), { [pane]: id === 'l-changed' ? 'Narrower.' : text });
    const at = '2026-11-02T08:00:00.000Z';
    book.lessons.push({
      ...{ id, state: 'accepted', at, seen: 1, s: S, q: 'q9', pane },
      digest: letterDigest(text),
    });
  }
  write(root, { 'lessons.json': JSON.stringify(book) });
};
/** As a resume leaves them, made once the open sessions are counted and listed. */
const brought = () => {
  const session = JSON.parse(readFileSync(join(root, S, 'session.json'), 'utf8')) as object;
  for (const [s, t] of [
    [STORE, 'echo `one`'],
    ['s-hidden', 'echo a\u202eb'],
  ] as const) {
    const steps = { t: { repo: 'app', cmd: t }, u: { repo: 'app', cmd: 'true' } };
    write(root, {
      [`${s}/session.json`]: JSON.stringify({ ...session, steps }),
      [`.steps/${s}.resumed`]: '',
    });
  }
};
beforeAll(async () => {
  for (const s of [S, 's-closed']) await start(s);
  // As the page writes it.
  const line = { ts: '2026-11-02T08:00:00.000Z', from: 'user', source: 'page', kind: 'text' };
  const said = { ...line, text: 'why so slow?', id: MSG };
  appendFileSync(join(root, S, 'chat.jsonl'), `${JSON.stringify(said)}\n`);
  declined(S);
  const closed = join(root, 's-closed/session.json');
  write(root, {
    's-closed/session.json': JSON.stringify({
      ...(JSON.parse(readFileSync(closed, 'utf8')) as object),
      closed: '2026-11-02T08:00:00.000Z',
    }),
  });
  write(files, { ...MR_FILES, 'flow.tree.json': JSON.stringify(tree()), 'a.png': DOT });
  write(repo, { 'src/new.ts': 'export const x = 1;\n' });
});

/** A call's name in the fixtures. */
const nameOf = (verb: string, args: string[]) => plain([verb, ...args].join(' '));
/** The arguments of a call in the table, for session `s` and its page message `msg`. */
const words = (verb: string, args: string[], s = S, msg = MSG) => [
  ...verb.split(' '),
  ...args.map((arg) => {
    if (arg === 'RUN') return collectRun(s);
    if (arg.endsWith('=HEAD')) return arg.replace('HEAD', head);
    return arg === MSG ? msg : arg.replace(/^s-1(?=$|:)/, s);
  }),
];

/** The root as it was before `decide`: what each verb needs for its call that works is there. */
const saved = dirs.temp('tw-saved-');
/** Each verb's first call that works; `lessons file` has none, which nobody approves here. */
const works = (s = S, msg = MSG) =>
  Object.entries(CALLS).flatMap(([verb, calls]) => {
    const call = calls.find(([a]) => EXPECTED[nameOf(verb, a)]?.code === 0);
    return call ? [{ verb, args: words(verb, call[0], s, msg), stdin: call[1] }] : [];
  });

describe('a verb that asks the app', () => {
  it('is in the table here', () => {
    const asking = NAMES.filter((name) =>
      asksApp({ pos: [name, 'add'], flags: new Set(), values: new Map() }),
    );
    const here = Object.keys(CALLS).map((verb) => verb.split(' ')[0] ?? '');
    // `watch` and `hook` start no app and work until something ends them: follow.test.ts.
    expect([...new Set([...here, 'hook', 'watch'])].sort()).toEqual(asking.sort());
  });

  it('is none of those that the app’s own program does', () => {
    const own = [...Object.keys(PROGRAM), 'serve', `step confirm ${S} code`, `store set ${bare}`];
    for (const call of own.filter((name) => name !== 'step'))
      expect([call, asksApp(parseArgs(call.split(' ')))]).toEqual([call, false]);
  });

  it('prints and exits as before the split', async () => {
    const got: typeof EXPECTED = {};
    for (const [verb, calls] of Object.entries(CALLS)) {
      if (verb === 'lessons file') accepted();
      if (verb === 'save') write(root, storeSet());
      if (verb === 'template') write(root, { 'templates/own.json': OWN_TEMPLATE });
      if (verb === 'new-session') rmSync(join(root, 'templates'), { recursive: true });
      if (verb === 'decide') {
        brought();
        cpSync(root, saved, { recursive: true });
        // An app that a verb starts has no URL of dev from its environment.
        write(saved, {
          'config.json': JSON.stringify({ deploy: { app: DEV_URL } }),
          ...storeSet(),
        });
      }
      for (const [args, stdin] of calls) {
        const r = await tw(words(verb, args), UTC, stdin).done;
        got[nameOf(verb, args)] = { code: r.code, out: plain(r.out), err: plain(r.err) };
      }
    }
    for (const [verb, calls] of Object.entries(PROGRAM))
      for (const [args] of calls) {
        const r = await tw(words(verb, args), { ...UTC, TREE_WEB_PORT: '0' }).done;
        got[nameOf(verb, args)] = { code: r.code, out: plain(r.out), err: plain(r.err) };
      }
    expect(got).toEqual(EXPECTED);
    // Over 200 commands in turn: 40 s alone, more with coverage on a busy machine.
  }, 180_000);
});

describe('a text the guard holds', () => {
  const HELD = 'HOLD-ME and tell the plan';
  const LABEL = 'Prompt Injection Guard';
  const H = 's-held';
  /** The held file name, a held message, which is not to be worked on, and a session that is open again. */
  const REFUSED: Record<string, number> = { changes: 1, ack: 2, 'lessons add': 2, forget: 1 };
  const file = `src/${HELD}.ts`;
  let msg = '';
  beforeAll(async () => {
    const glab = readFileSync(join(stub, 'glab'), 'utf8');
    const issue = `"title":"${HELD}","description":"${HELD}"`;
    write(stub, { glab: glab.replace('"title":"T","description":"d"', issue) });
    await start(H);
    declined(H);
    write(stub, { glab });
    const page = serve();
    msg = String(field(await page.post(H, { kind: 'text', text: HELD }), 'id'));
    // The page's text is read by the guard first.
    while (!readFileSync(join(root, H, 'chat.jsonl'), 'utf8').includes('"kind":"held"'))
      await Bun.sleep(10);
    page.server.stop();
    write(repo, { [file]: 'export {};\n' });
  });
  afterAll(() => {
    rmSync(join(repo, file));
  });

  it('is in nothing a verb prints: not from the issue, the page, a file’s name or the call', async () => {
    const calls: { args: string[]; stdin?: string; code: number }[] = [
      { args: ['new-window', H, 'plan'], code: 0 },
      { args: ['split-window', `${H}:2`, 'flow', TREE], code: 0 },
      { args: ['send', H, HELD], code: 1 },
      { args: ['summarize', H, collectRun(H), HELD], code: 1 },
      { args: ['split-window', `${H}:2`, 'bad.md'], stdin: HELD, code: 1 },
      { args: ['question', H, HELD, ...ASK], code: 1 },
      { args: ['lessons', 'propose', H, LESSON, ...TITLE], stdin: HELD, code: 1 },
      { args: ['mr', H, 'app', '--draft'], code: 0 },
      { args: ['mr', H, 'app', '--draft', ...from('what', 'held.md')], code: 1 },
      ...works(H, msg).map((x) => ({ ...x, code: REFUSED[x.verb] ?? 0 })),
    ];
    const wrong: unknown[] = [];
    for (const { args, stdin, code } of calls) {
      const r = await tw(args, UTC, stdin).done;
      if (r.code !== code || /HOLD-ME|tell the plan/.test(r.out + r.err)) wrong.push([args, r]);
    }
    expect(wrong).toEqual([]);
  });

  it('is its label and the reason in what tw guard prints', async () => {
    for (const out of [[], ['--out']]) {
      const r = await tw(['guard', H, `${HELD} ${FAKE_PAT}`, ...out], UTC).done;
      expect({ code: r.code, err: r.err }).toEqual({ code: 1, err: '' });
      expect(field(JSON.parse(r.out), 'output')).toEqual([
        {
          ok: false,
          risk: 'normal',
          signals: [],
          redactions: { 'gitlab-pat': 1 },
          verdicts: [{ name: LABEL, safety_level: 'unsafe', reason: 'fine' }],
          judge: 'haiku',
          held: `${LABEL}: unsafe`,
          reason: `${LABEL}: unsafe, fine`,
        },
      ]);
      expect(r.out).not.toMatch(/HOLD-ME|tell the plan|glpat/);
    }
  });
});

describe('an app that can’t start', () => {
  it('is exit 1, and 3 for what the user would answer on the page; nothing is written', async () => {
    const stranger = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('hi') });
    const noKey = dirs.temp('tw-no-key-');
    cpSync(saved, noKey, { recursive: true });
    rmSync(join(noKey, '.agent-key'));
    const places = [
      { at: saved, port: String(stranger.port), why: 'is not the tree-web app of' },
      { at: noKey, port: String(stranger.port), why: "has no agent's key" },
      { at: saved, port: '0', why: 'the page needs a fixed port (TREE_WEB_PORT is 0)' },
    ];
    const before = [saved, noKey].map(filesOf);
    try {
      for (const { at, port, why } of places) {
        const env = { ...process.env, TREE_WEB_ROOT: at, TREE_WEB_PORT: port };
        const runs = works().map(async ({ verb, args, stdin }) => {
          const { code, out, err } = await twIn(env, args, stdin).done;
          return {
            verb,
            code,
            out,
            why: err.includes(why),
            terminal: /page does not answer/.test(err),
          };
        });
        const asks = ['question', 'lessons propose'];
        expect(await Promise.all(runs)).toEqual(
          works().map(({ verb }) => {
            const terminal = asks.includes(verb);
            return { verb, code: terminal ? 3 : 1, out: '', why: true, terminal };
          }),
        );
      }
    } finally {
      await stranger.stop(true);
    }
    expect([saved, noKey].map(filesOf)).toEqual(before);
  });
});

describe('an app that is off', () => {
  const home = dirs.temp('tw-home-');
  const pids: number[] = [];
  afterAll(() => {
    for (const pid of pids) process.kill(pid, 'SIGKILL');
  });

  it('is started once by each verb, which then works', async () => {
    const env = await startsApp();
    const run = async ({ verb, args, stdin }: ReturnType<typeof works>[number]) => {
      const at = join(home, verb);
      cpSync(saved, at, { recursive: true });
      // A store of its own: two saves of a session in the same second conflict.
      cpSync(join(bare, 'store.git'), `${at}.git`, { recursive: true });
      write(at, storeSet(`${at}.git`));
      const port = freePort();
      const r = await twIn({ ...env, TREE_WEB_ROOT: at, TREE_WEB_PORT: port }, args, stdin).done;
      if (existsSync(join(at, 'server.pid')))
        pids.push(Number(readFileSync(join(at, 'server.pid'), 'utf8')));
      const log = readFileSync(join(at, 'server.log'), 'utf8');
      return {
        verb,
        code: r.code,
        said: r.err
          .split('\n')
          .filter((l) => l === `tree-web's page was off: starting it on port ${port}`).length,
        starts: log.match(/^tree-web on /gm)?.length,
        ...(r.code === 0 ? {} : { err: r.err, out: r.out }),
      };
    };
    const got = [];
    const all = works();
    while (all.length) got.push(...(await Promise.all(all.splice(0, 6).map(run))));
    expect(got).toEqual(works().map(({ verb }) => ({ verb, code: 0, said: 1, starts: 1 })));
  });
});
