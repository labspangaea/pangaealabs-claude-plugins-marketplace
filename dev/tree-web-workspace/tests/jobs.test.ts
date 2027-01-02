// alone: until tw-sessions issue 8 is solved, a busy computer makes a stopped resume go on more often
/**
 * `tw save`, `tw forget` and `tw resume` over the two parts: the app does the work, and `tw` waits for
 * it. What comes of it when `tw` is stopped, the app goes, or the same is asked for twice.
 */
import { afterAll, beforeAll, beforeEach, expect, it, setDefaultTimeout } from 'bun:test';
import { chmodSync, existsSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { askApp } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/appclient';
import { newSecret } from '../../../plugins/tree-web/skills/tree-web/scripts/shared/contract';
import { field } from '../../../plugins/tree-web/skills/tree-web/scripts/shared/narrow';
import { softKey } from './softkey';
import { stubbed } from './stubbed';
import { refusal } from './agentkit';
import { FAKE_PAT, appOf, freePort, git, storePasskey, until, write } from './testkit';

setDefaultTimeout(60_000);
const { dirs, root, repo, stub, twIn, startsApp, start, clean } = stubbed();
const port = freePort();
const env = { ...process.env, TREE_WEB_PORT: port };
const app = appOf(env);
const store = join(dirs.temp('tw-store-'), 'store.git');
/** While `gates/<name>` is there, the work waits at it, and says so in `gates/<name>.here`. */
const gates = dirs.temp('tw-gates-');
const gate = (name: string) => {
  rmSync(join(gates, `${name}.here`), { force: true });
  write(gates, { [name]: '' });
  return {
    reached: () => until(() => existsSync(join(gates, `${name}.here`))),
    open: () => {
      rmSync(join(gates, name), { force: true });
    },
  };
};
const waitsAt = (name: string) =>
  `if [ -f '${gates}/${name}' ]; then touch '${gates}/${name}.here'; fi\nwhile [ -f '${gates}/${name}' ]; do sleep 0.05; done\n`;

const tw = (...args: string[]) => twIn({ ...env, TREE_WEB_SETUP_PORT: 'none' }, args);
const ask = (path: `/${string}`, body?: object, say?: (line: string) => void) =>
  askApp({ root, port: Number(port) }, path, body, say);
const act = (s: string, name: string, fields: object = {}) =>
  ask(`/api/s/${s}/act`, { do: name, job: newSecret(), ...fields });
const sessionOf = (s: string) =>
  JSON.parse(readFileSync(join(root, s, 'session.json'), 'utf8')) as Record<string, unknown>;
const close = (s: string) => {
  const closed = JSON.stringify({ ...sessionOf(s), closed: '2026-11-02T08:00:00.000Z' });
  write(root, { [`${s}/session.json`]: closed });
};
const savesOf = (s: string) =>
  readdirSync(join(root, s, 'runs'))
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(root, s, 'runs', f), 'utf8')) as object)
    .filter((run) => field(run, 'chain') === 'save');
/** The saves of `s` that reached the store. */
const inStore = (s: string) =>
  git(store, 'log', '--format=%s', '--all')
    .split('\n')
    .filter((line) => line.startsWith(`save ${s} `)).length;

beforeAll(async () => {
  git(join(store, '..'), 'init', '-q', '--bare', '-b', 'main', 'store.git');
  write(store, { 'hooks/pre-receive': `#!/bin/sh\n${waitsAt('push')}` });
  renameSync(join(stub, 'judge'), join(stub, 'judge-now'));
  write(stub, { judge: `#!/bin/sh\n${waitsAt('judge')}exec '${stub}/judge-now' "$@"\n` });
  for (const file of [join(store, 'hooks/pre-receive'), join(stub, 'judge')])
    chmodSync(file, 0o755);
  const set = '2026-11-02T08:00:00.000Z';
  write(root, { 'store.json': JSON.stringify({ url: store, set, by: 'terminal' }) });
  await app.up();
});
beforeEach(async () => {
  for (const name of ['push', 'judge']) rmSync(join(gates, name), { force: true });
  if (!(await app.answers())) await app.up();
});
afterAll(async () => {
  await app.down();
  clean();
});

/** As a program that a signal ended. */
const CODES = { SIGINT: 130, SIGTERM: 143, SIGKILL: 137 };
it.each(['SIGINT', 'SIGTERM', 'SIGKILL'] as const)(
  'tw save stopped by %s: the app goes on, the store has the save, and the page its card',
  async (signal) => {
    const s = `save-${signal.toLowerCase()}`;
    await start(s);
    const push = gate('push');
    const run = tw('save', s);
    await push.reached();
    run.kill(signal);
    const { code, err, out } = await run.done;
    expect({ code, out }).toEqual({ code: CODES[signal], out: '' });
    expect(err.includes('The app goes on with it')).toBe(signal !== 'SIGKILL');
    expect(savesOf(s)).toMatchObject([{ state: 'running' }]);
    push.open();
    await until(() => field(savesOf(s)[0], 'state') === 'done');
    expect(savesOf(s)).toMatchObject([{ ok: true }]);
    expect(inStore(s)).toBe(1);
  },
);

it.each(['SIGINT', 'SIGTERM', 'SIGKILL'] as const)(
  'tw forget stopped by %s: the session stays, and it can be asked for again',
  async (signal) => {
    const s = `forget-${signal.toLowerCase()}`;
    await start(s);
    close(s);
    const push = gate('push');
    const run = tw('forget', s);
    await push.reached();
    run.kill(signal);
    expect((await run.done).err.includes('it stays on this machine')).toBe(signal !== 'SIGKILL');
    await Bun.sleep(100);
    push.open();
    await until(() => field(savesOf(s)[0], 'state') === 'done');
    // It has the folder's lock until it is over.
    const again = await tw('forget', s).done;
    expect(again).toMatchObject({ code: 0 });
    expect(savesOf.bind(null, s)).toThrow('ENOENT');
    // The first left it: the second found a whole session to save.
    expect(field(JSON.parse(again.out), 'back')).toContain(`resume ${s}`);
    expect(inStore(s)).toBeGreaterThan(0);
  },
);

it('a forget nobody waits for any more deletes nothing', async () => {
  const s = 'forget-alone';
  await start(s);
  close(s);
  const push = gate('push');
  const run = tw('forget', s);
  await push.reached();
  run.kill('SIGKILL');
  await run.done;
  await Bun.sleep(100);
  push.open();
  await until(() => field(savesOf(s)[0], 'state') === 'done');
  await Bun.sleep(1500); // the look at the store after the save, and the delete that would follow
  expect(sessionOf(s).closed).toBeDefined();
});

/** `s` saved, and changed here since. */
const changed = async (s: string) => {
  await start(s);
  expect(await tw('save', s).done).toMatchObject({ code: 0 });
  write(root, { [`${s}/1-issue/9-mine.md`]: 'only here\n' });
};
it.each(['SIGINT', 'SIGKILL'] as const)(
  'tw resume --force stopped by %s while the guard reads the save: nothing here is replaced',
  async (signal) => {
    const s = `resume-${signal.toLowerCase()}`;
    await changed(s);
    const before = sessionOf(s);
    const judge = gate('judge');
    const run = tw('resume', s, '--force', '--repo', `app=${repo}`);
    await judge.reached();
    run.kill(signal);
    expect((await run.done).err.includes('nothing here is replaced')).toBe(signal !== 'SIGKILL');
    await Bun.sleep(100);
    judge.open();
    await until(() => !existsSync(join(root, `.${s}.resume`)));
    expect(sessionOf(s)).toEqual(before);
    expect(readFileSync(join(root, s, '1-issue/9-mine.md'), 'utf8')).toBe('only here\n');
  },
);

it('resumes, says how far the guard is before it is done, and brings no passkey, store or confirmed step', async () => {
  const s = 'resume-whole';
  await start(s);
  expect(await tw('step', 'add', s, 'app:t=echo hi').done).toMatchObject({ code: 0 });
  close(s);
  expect(await tw('forget', s).done).toMatchObject({ code: 0 });
  rmSync(join(root, '.steps'), { recursive: true }); // as on another machine
  storePasskey(root, await softKey(), `http://localhost:${port}`);
  const own = () =>
    ['store.json', 'passkeys.json', '.agent-key', '.token'].map((f) =>
      readFileSync(join(root, f), 'utf8'),
    );
  const before = own();
  const judge = gate('judge');
  const run = tw('resume', s, '--repo', `app=${repo}`);
  await judge.reached();
  await until(() => run.said().includes(`resume ${s}: guarded `));
  expect(existsSync(join(root, s))).toBe(false);
  // The page and other requests are answered meanwhile.
  const asked = Date.now();
  await ask('/api/sessions');
  expect(Date.now() - asked).toBeLessThan(1000);
  judge.open();
  const { code, err, out } = await run.done;
  expect({ code, err }).toMatchObject({ code: 0 });
  expect(JSON.parse(out)).toMatchObject({ chain: 'resume', ok: true, pane: '' });
  const at = [`resume ${s}: guarded `, `/?s=${s}\n`, 'next: ', ' step(s) from the store'];
  const places = at.map((part) => err.indexOf(part));
  expect(places).toEqual([...places].sort((a, b) => a - b));
  expect(places).not.toContain(-1);
  expect(own()).toEqual(before);
  expect((await tw('run', s, 't').done).err).toContain('is not confirmed on this machine');
  rmSync(join(root, 'passkeys.json'));
});

it('replaces a changed session only with --force, and forgets a redacted one only with --redacted', async () => {
  const s = 'asks-first';
  await changed(s);
  const repos = ['--repo', `app=${repo}`];
  const no = await tw('resume', s, ...repos).done;
  expect(no.code).toBe(1);
  expect(no.out).toContain('1-issue/9-mine.md');
  expect(existsSync(join(root, s, '1-issue/9-mine.md'))).toBe(true);
  expect(await tw('resume', s, ...repos, '--force').done).toMatchObject({ code: 0 });
  expect(existsSync(join(root, s, '1-issue/9-mine.md'))).toBe(false);
  write(root, { [`${s}/1-issue/9-key.md`]: `It is ${FAKE_PAT} here.\n` });
  close(s);
  const kept = await tw('forget', s).done;
  expect({ code: kept.code, out: kept.out }).toEqual({ code: 1, out: '' });
  expect(kept.err).toContain('the store has only a redacted copy of 1-issue/9-key.md');
  const gone = await tw('forget', s, '--redacted').done;
  expect(gone).toMatchObject({ code: 0 });
  const aside = String(field(JSON.parse(gone.out), 'aside'));
  expect(readFileSync(join(aside, '1-issue/9-key.md'), 'utf8')).toContain(FAKE_PAT);
});

it('one job is done once, however often it is asked for, and two commands take turns', async () => {
  const s = 'twice';
  await start(s);
  const push = gate('push');
  const body = { do: 'save', job: newSecret() };
  const same = [1, 2, 3].map(() => ask(`/api/s/${s}/act`, body));
  const other = tw('save', s);
  await push.reached();
  push.open();
  const said = await Promise.all(same);
  expect(new Set(said.map((x) => field(field(x, 'run'), 'id'))).size).toBe(1);
  expect(await other.done).toMatchObject({ code: 0 });
  expect(savesOf(s)).toMatchObject([{ ok: true }, { ok: true }]);
  // Done already, it is not begun again.
  expect(await ask(`/api/s/${s}/act`, body)).toEqual(said[0]);
  expect(savesOf(s)).toHaveLength(2);
  close(s);
  const both = await Promise.all([tw('forget', s).done, tw('forget', s).done]);
  expect(both.map((r) => r.code).sort()).toEqual([0, 1]);
  // The second waited its turn, or saw the first at work.
  expect(both.map((r) => r.err).join('')).toMatch(/no session twice|is still running/);
});

it('an app that goes in the middle of a save is said, and the next save finishes it', async () => {
  const s = 'cut-off';
  await start(s);
  const push = gate('push');
  const run = tw('save', s);
  await push.reached();
  await app.down();
  const { code, err, out } = await run.done;
  expect({ code, out }).toEqual({ code: 1, out: '' });
  expect(err).toContain('stopped before it answered: it may have done this already');
  push.open();
  await app.up();
  expect(await tw('save', s).done).toMatchObject({ code: 0 });
  expect(inStore(s)).toBeGreaterThan(0);
});

it('tw down ends the git of a save with the app, and the next save works', async () => {
  const s = 'down';
  await start(s);
  const own = { ...(await startsApp()), TREE_WEB_PORT: freePort(), TREE_WEB_ROOT: root };
  await app.down();
  try {
    const push = gate('push');
    const run = twIn(own, ['save', s]);
    await push.reached();
    expect(await twIn(own, ['down']).done).toMatchObject({ code: 0 });
    expect(await run.done).toMatchObject({ code: 1 });
    const ps = Bun.spawnSync(['ps', '-axo', 'command']).stdout.toString().split('\n');
    expect(ps.filter((line) => line.includes('git-receive-pack') && line.includes(store))).toEqual(
      [],
    );
    push.open();
    const again = await twIn(own, ['save', s]).done;
    expect(again).toMatchObject({ code: 0 });
    expect(again.err).toContain('starting it on port');
  } finally {
    await twIn(own, ['down']).done;
  }
});

it('takes a folder as an absolute path, a job by a random name, and nothing about the guard', async () => {
  const resume = { do: 'resume', job: newSecret(), query: 'x', repos: {}, force: false };
  for (const wrong of [
    { ...resume, repos: { app: '../app' } },
    { ...resume, at: 'yesterday' },
    { ...resume, job: 'one' },
    { ...resume, file: '/etc/hosts' },
    { do: 'guard-selftest', job: newSecret(), judge: '/bin/true' },
    { do: 'guard-install', job: newSecret(), base: '/tmp' },
  ])
    expect(await refusal(ask('/api/act', wrong))).toMatchObject({ code: 'usage', exit: 2 });
  expect(await refusal(act('twice', 'forget'))).toMatchObject({ code: 'usage' });
  expect(await refusal(ask('/api/jobs/none?other=1'))).toMatchObject({ code: 'usage' });
});
