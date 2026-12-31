/**
 * `tw new-session` over the two parts: the agent part reads the issues and only the images the app wants
 * (collected.ts), the app guards the texts and writes the session. Through the real command, or as the agent part asks.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  setDefaultTimeout,
  setSystemTime,
} from 'bun:test';
import { chmodSync, existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { askApp } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/appclient';
import { runCollect } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/collected';
import { field } from '../../../plugins/tree-web/skills/tree-web/scripts/shared/narrow';
import type { Ask } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/runner';
import type { Run } from './runs.suite';
import { stubbed } from './stubbed';
import { appOf, freePort, holding, until, write } from './testkit';

setDefaultTimeout(40_000);
const { dirs, stub, root, repo, twIn, serve, clean } = stubbed();
const port = freePort();
/** The host: `issue-<n>`, `notes-<n>` and each image by its name; what was asked; what must wait. */
const host = dirs.temp('tw-host-');
const marks = dirs.temp('tw-marks-');
/** The temporary folder of both parts: nothing raw may be there. */
const tmp = dirs.temp('tw-both-tmp-');
write(stub, {
  glab: `#!/bin/sh
echo "$2" >> ${marks}/asked
f=\${2##*/}
case "$2" in
  */notes*) f=\${2%/notes*}; f=notes-\${f##*/} ;;
  */issues/*) f=issue-$f ;;
esac
while [ -e "${marks}/hold-$f" ]; do sleep 0.02; done
[ -e "${host}/$f" ] || { echo 'glab: 404 Not Found' >&2; exit 1; }
exec cat "${host}/$f"
`,
});
chmodSync(join(stub, 'glab'), 0o755);
write(marks, { asked: '' });

const env = { ...process.env, TREE_WEB_PORT: port, TMPDIR: tmp };
const { up: appUp, down: appDown } = appOf(env);
const restart = async () => {
  await appDown();
  await appUp();
};
beforeAll(appUp);
afterAll(async () => {
  await appDown();
  clean();
});

// ---- the host -------------------------------------------------------------------------------------

const WEB = 'https://gitlab.example.com/g/demo';
const WHEN = '2026-11-20T03:04:05Z';
const png = (name: string, size = 0) =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]),
    Buffer.from(name),
    Buffer.alloc(size),
  ]);
const upload = (name: string) => `/uploads/${'ab'.repeat(16)}/${name}.png`;
const shows = (...names: string[]) => names.map((n) => `![${n}](${upload(n)})`).join(' ');
/** Puts an issue on the host, with its comments, and an image for each name its texts show. */
const issue = (n: number, description: string, notes: string[] = [], more: object = {}) => {
  const said = {
    title: `T${String(n)}`,
    description,
    labels: [],
    web_url: `${WEB}/-/issues/${String(n)}`,
  };
  const notesOf = notes.map((body, i) => ({ id: i + 1, body, system: false, created_at: WHEN }));
  write(host, {
    [`issue-${String(n)}`]: JSON.stringify({ ...said, state: 'opened', created_at: WHEN, ...more }),
    [`notes-${String(n)}`]: JSON.stringify(notesOf),
  });
  for (const [, name = ''] of [description, ...notes].join().matchAll(/\/(\w+)\.png/g))
    write(host, { [`${name}.png`]: png(name) });
};
const asked = () => readFileSync(join(marks, 'asked'), 'utf8').trim().split('\n');
const fetches = (name: string) => asked().filter((x) => x.endsWith(`/${name}.png`)).length;
const hold = (name: string) => {
  write(marks, { [`hold-${name}`]: '' });
};
const release = (name: string) => {
  rmSync(join(marks, `hold-${name}`));
};

// ---- the session ----------------------------------------------------------------------------------

const news = (s: string, issues: number[], ...more: string[]) =>
  twIn(env, [
    ...['new-session', s, '--repo', `app=${repo}@HEAD`],
    ...issues.flatMap((n) => ['--issue', `app#${String(n)}`]),
    ...more,
  ]);
const at = (s: string, ...path: string[]) => join(root, s, ...path);
const read = (s: string, ...path: string[]) => readFileSync(at(s, ...path), 'utf8');
const runs = (s: string, chain: string) =>
  (existsSync(at(s, 'runs')) ? readdirSync(at(s, 'runs')) : [])
    .filter((f) => /^\d.*\.json$/.test(f))
    .map((f) => JSON.parse(read(s, 'runs', f)) as Run)
    .filter((r) => r.chain === chain);
const looksNew = (s: string) => {
  expect(existsSync(at(s, 'session.json'))).toBe(false);
  expect(existsSync(at(s, '1-issue'))).toBe(false);
  expect(existsSync(at(s, 'progress.json'))).toBe(false);
};

// ---- as the agent part asks -----------------------------------------------------------------------

const REPOS = [{ name: 'app', path: repo, ref: 'HEAD' }];

// ---- the app or the agent part goes away ----------------------------------------------------------

describe('an app that is killed and started again', () => {
  it('after the start, after the wants and after an image: all is read, guarded and fetched once', async () => {
    issue(4, shows('one', 'two'));
    for (const what of ['issue-4', 'one.png', 'two.png']) hold(what);
    const { done } = news('killed', [4]);
    await until(() => asked().some((x) => x.endsWith('/issues/4')));
    await restart();
    release('issue-4');
    await until(() => fetches('one'));
    await restart();
    release('one.png');
    await until(() => fetches('two'));
    expect(readdirSync(at('killed', 'assets'))).toHaveLength(1);
    looksNew('killed');
    await restart();
    release('two.png');
    const { code, out } = await done;
    expect(code).toBe(0);
    expect(field(field(JSON.parse(out), 'output'), 'assets')).toEqual({ saved: 2, failed: [] });
    expect(runs('killed', 'guard')).toHaveLength(1);
    expect(asked().filter((x) => x.includes('/issues/4'))).toHaveLength(2); // and its notes
    expect(['one', 'two'].map(fetches)).toEqual([1, 1]);
    expect(read('killed', '1-issue/1-issue.md').match(/\/asset\//g)).toHaveLength(2);
    expect(readdirSync(at('killed', 'runs')).filter((f) => f.startsWith('.'))).toEqual([]);
  });
});

describe('a session that is not finished', () => {
  afterEach(() => {
    setSystemTime();
  });
  it('says that it is alive while an image takes long', async () => {
    issue(6, shows('long'));
    hold('long.png');
    const page = serve({ here: true });
    const here: Ask = (path, body) =>
      askApp({ root, port: Number(page.env.TREE_WEB_PORT) }, path, body);
    try {
      const fields = { issue: ['app#6'], repos: REPOS, steps: [] };
      const done = runCollect({ ask: here, at: '/api/s/long', env: {} }, fields);
      await until(() => fetches('long'));
      const id = runs('long', 'collect')[0]?.id ?? '';
      const seq = () =>
        Number(field(JSON.parse(read('long', 'runs', `.${id}.report.json`)), 'seq'));
      for (const _minutes of [2, 4, 6]) {
        const before = seq();
        setSystemTime(Date.now() + 119_000);
        await until(() => seq() > before, 5000);
        expect(await here(`/api/s/long/runs/${id}`)).toMatchObject({ state: 'running' });
      }
      release('long.png');
      expect(await done).toMatchObject({ ok: true });
    } finally {
      page.server.stop();
    }
  });
});

// ---- what the app takes ---------------------------------------------------------------------------

describe('an image', () => {
  it('comes through the host’s tool whole, whatever its size; one over 10 MB is not sent at all', async () => {
    const MIB = 1024 * 1024;
    issue(10, shows('small', 'big', 'huge'));
    write(host, { 'big.png': png('big', 9 * MIB), 'huge.png': png('huge', 10 * MIB) });
    const { code, out } = await news('sizes', [10]).done;
    expect(code).toBe(0);
    const failed = [{ file: 'huge.png', why: 'the image is over 10 MB' }];
    expect(JSON.parse(out)).toMatchObject({ output: { assets: { saved: 2, failed } } });
    const sizes = readdirSync(at('sizes', 'assets')).map(
      (f) => statSync(at('sizes', 'assets', f)).size,
    );
    expect(sizes.sort((x, y) => x - y)).toEqual([png('small').length, png('big', 9 * MIB).length]);
  });
});

describe('the texts', () => {
  it('over 8 MB together: ✗ before anything is sent', async () => {
    const half = 'x'.repeat(4_300_000);
    issue(7, half);
    issue(8, half);
    const { code, out } = await news('much', [7, 8]).done;
    expect(code).toBe(1);
    const why = 'the texts of the issues are over 8 MB together: give fewer issues';
    expect(JSON.parse(out)).toMatchObject({
      steps: [{ ok: true }, { name: 'issue', ok: false, note: why }],
    });
    expect(runs('much', 'guard')).toEqual([]);
    looksNew('much');
  });

  it('data of the host that can’t be used: ✗, with the field and never the value', async () => {
    const BAD = 'bad value';
    for (const [name, more, why] of [
      ['url', { web_url: `https://${BAD}/x` }, 'url'],
      ['created', { created_at: BAD }, 'created'],
      ['author', { author: { username: `${BAD}\nx` } }, 'author'],
      ['labels', { labels: ['fine', `${BAD}\nx`] }, 'labels'],
    ] as const) {
      const s = `bad-${name}`;
      issue(9, 'd', [], more);
      const { code, out, err } = await news(s, [9]).done;
      expect([name, code]).toEqual([name, 1]);
      const run = JSON.parse(out) as Run;
      expect(run).toMatchObject({
        state: 'done',
        ok: false,
        steps: [{}, { name: 'issue', ok: false }],
      });
      expect(run.steps[1]?.note).toBe(
        `app#9 from GitLab can't be used: the field ${why} is not valid`,
      );
      expect(out + err).not.toContain(BAD);
      expect(holding(BAD, root, tmp, marks)).toEqual([]);
      looksNew(s);
    }
  });
});
