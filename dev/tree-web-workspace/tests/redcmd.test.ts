/**
 * `tw red` from the command to the push: small real repos with the real git and Bun, the real app, and the
 * user's answers on its page with a software passkey. Only the host is a stand-in, and git pushes to a bare repo.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { field } from '../../../plugins/tree-web/skills/tree-web/scripts/shared/narrow';
import { approveOnPage, newSession, type Run } from './runs.suite';
import { softKey } from './softkey';
import { stubbed } from './stubbed';
import {
  appOf,
  asTw,
  browser,
  commitOf,
  filesOf,
  freePort,
  git,
  storePasskey,
  until,
  write,
} from './testkit';

setDefaultTimeout(60_000);
const { dirs, root, stub, twIn, clean } = stubbed();
const PORT = freePort();
const ORIGIN = `http://localhost:${PORT}`;
const WEB = 'https://gitlab.example.com/g/demo';
const bare = dirs.temp('tw-red-bare-');
/** Where the copies are made: nothing may be left. */
const tmp = dirs.temp('tw-red-tmp-');
const marks = dirs.temp('tw-red-marks-');
const shim = join(stub, 'bin');
const env = {
  ...process.env,
  TREE_WEB_PORT: PORT,
  // While the test's app is away `tw` can't start one of its own, which would have none of the stand-ins.
  TREE_WEB_SETUP_PORT: 'none',
  PATH: `${shim}:${process.env.PATH ?? ''}`,
  TMPDIR: tmp,
};
const app = appOf(env);
const key = await softKey();
const web = browser();

beforeAll(async () => {
  git(bare, 'init', '-q', '--bare');
  const real = Bun.which('git') ?? 'git';
  write(stub, {
    // What goes to the host goes to the bare repo; the name tree-web reads stays.
    'bin/git': `#!/bin/sh\ncase " $* " in *" push "*|*" ls-remote "*) exec ${real} -c "url.file://${bare}.insteadOf=${WEB}.git" "$@" ;; esac\nexec ${real} "$@"\n`,
    glab: `#!/bin/sh
case "$1 $2" in
  auth*) echo '✓ Logged in to gitlab.example.com account me (keyring)' ;;
  */notes*|*/protected_branches*) echo '[]' ;;
  */issues/*) echo '{"title":"T","description":"d","web_url":"${WEB}/-/issues/7","state":"opened","created_at":"2026-11-20T03:04:05Z","author":{"username":"qa"}}' ;;
  */branches/*) echo 'glab: Not Found (HTTP 404)' >&2; exit 1 ;;
  *) echo '{"default_branch":"main"}' ;;
esac
`,
  });
  for (const file of ['bin/git', 'glab']) chmodSync(join(stub, file), 0o755);
  storePasskey(root, key, ORIGIN);
  await app.up();
  web.letIn(Number(PORT), root);
});
afterAll(async () => {
  await app.down();
  clean();
});

const HEAD = "import { expect, it } from 'bun:test';\n";
const SUB =
  "import { sub } from './math';\nit('subtracts', () => {\n  expect(sub(3, 2)).toBe(1);\n});\n";
const ADDS =
  "import { add } from './math';\nit('adds', () => {\n  expect(add(1, 2)).toBe(3);\n});\n";
const add = 'export const add = (a: number, b: number) => a + b;\n';
const sub = (sign: string) => `export const sub = (a: number, b: number) => a ${sign} b;\n`;
/** `sub` adds. */
const OLD = { 'math.ts': add + sub('+'), 'math.test.ts': HEAD + ADDS };
const FIXED = { 'math.ts': add + sub('-'), 'math.test.ts': HEAD + ADDS + SUB };

let count = 0;
/** A session on a repo whose remote has `before`, with a commit of `after` on a branch of its own. */
async function session(before: Record<string, string>, after: Parameters<typeof commitOf>[1]) {
  const s = `red-${String(++count)}`;
  const branch = `fix/${s}`;
  const dir = dirs.temp('tw-red-repo-');
  const commit = (files: Parameters<typeof commitOf>[1]) => commitOf(dir, files);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'remote', 'add', 'origin', `${WEB}.git`);
  const base = commit(before);
  git(dir, 'update-ref', 'refs/remotes/origin/main', base);
  git(dir, 'switch', '-qc', branch);
  const head = commit(after);
  await newSession(root, s, {
    issue: 'app#7',
    repos: [{ name: 'app', path: dir, ref: 'origin/main' }],
    steps: {},
  });
  return { s, dir, branch, head, commit };
}
type Session = Awaited<ReturnType<typeof session>>;

interface Checked extends Run<{
  tests: { name: string; state: string }[];
  keeps?: string;
  nothing?: string;
  branch: string;
  result: { level: string; text: string };
}> {
  asked?: { ask: string; answer: string };
}
const said = async (run: ReturnType<typeof twIn>) => {
  const { code, out, err } = await run.done;
  return { code, err, run: (out ? JSON.parse(out) : {}) as Checked };
};
const tw = (...args: string[]) => twIn(env, args);
const red = (s: string, ...more: string[]) => tw('red', s, 'app', ...more);
const textOf = (run: Checked) => run.output?.result.text ?? '';
const logOf = (s: string, run: Checked) => readFileSync(join(root, s, run.pane ?? ''), 'utf8');

/** The id of the ask that `run` says it waits for. */
async function askOf(run: ReturnType<typeof twIn>) {
  const id = () => /\(ask (\S+)\); waiting/.exec(run.said())?.[1];
  let over = false;
  void run.done.then(() => (over = true));
  await until(() => over || id() !== undefined, 30_000);
  const found = id();
  if (found === undefined) throw new Error(`nothing was asked: ${(await run.done).err}`);
  return found;
}
const approve = async (s: string, id: string) => {
  expect((await approveOnPage({ root, origin: ORIGIN, key }, s, id)).status).toBe(200);
};
const decline = async (s: string, id: string) => {
  const at = new URL(`${ORIGIN}/api/s/${s}/asks/${id}/answer`);
  expect((await web.post(at, { answer: 'decline' }, true)).status).toBe(200);
};
const recordOf = (s: string, id: string) =>
  JSON.parse(readFileSync(join(root, s, 'asks', `${id}.json`), 'utf8')) as {
    detail: string;
    pins?: { file: string }[];
  };

/** `tw ask --do` for a push of the session's branch. */
function askPush({ s, branch }: Session, reason?: string) {
  const file = join(dirs.temp('tw-red-do-'), 'actions.json');
  const push = { do: 'push', repo: 'app', branch, ...(reason === undefined ? {} : { reason }) };
  writeFileSync(file, JSON.stringify([push]));
  return tw('ask', s, '--do', file, '--title', 'Push it');
}
const refused = async (at: Session, reason?: string) => {
  const { code, out, err } = await askPush(at, reason).done;
  expect({ code, out }).toEqual({ code: 1, out: '' });
  return err;
};
/** The push is asked, approved and carried out with the printed command; what the user read. */
async function pushed(at: Session, reason?: string) {
  const run = askPush(at, reason);
  const id = await askOf(run);
  await approve(at.s, id);
  const next = String(field(JSON.parse((await run.done).out), 'next'));
  const did = sh(next);
  expect(did).toMatchObject({ code: 0 });
  expect(git(bare, 'rev-parse', `refs/heads/${at.branch}`)).toBe(git(at.dir, 'rev-parse', 'HEAD'));
  return recordOf(at.s, id).detail;
}
/** A printed command, as a shell in another folder runs it. */
function sh(command: string) {
  const p = Bun.spawnSync(['sh', '-c', command], {
    cwd: marks,
    env: {
      ...env,
      TREE_WEB_ROOT: undefined,
      TREE_WEB_PORT: undefined,
      TREE_WEB_PROFILE: undefined,
    },
  });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}

describe('a fix with its test', () => {
  it('is refused before tw red, whose printed command runs as it is; then it is proven and pushed', async () => {
    const at = await session(OLD, FIXED);
    const why = await refused(at);
    expect(asTw(why)).toContain(`run tw red ${at.s} app, then ask again`);
    const command = / run (TREE_WEB_\S.*? red \S+ app), then/.exec(why)?.[1] ?? '';
    const { code, out } = sh(command);
    const run = JSON.parse(out) as Checked;
    expect({ code, ok: run.ok, state: run.state }).toEqual({ code: 0, ok: true, state: 'done' });
    expect(run.output?.tests).toMatchObject([{ name: 'subtracts', state: 'proven' }]);
    expect(textOf(run)).toBe('1 test proven');
    expect(await pushed(at)).toContain('1 test proven');
    expect(readdirSync(tmp).filter((name) => name.startsWith('tw-red-'))).toEqual([]);
  });

  it('counts as weaker proof when the function was not there yet', async () => {
    const at = await session({ ...OLD, 'math.ts': add }, FIXED);
    const { code, run } = await said(red(at.s));
    expect(code).toBe(0);
    expect(run.output?.tests).toMatchObject([{ name: 'subtracts', state: 'weaker' }]);
    expect(textOf(run)).toContain('1 test with weaker proof');
  });

  it('runs only the file with the new test on the old code, and the log says how each went', async () => {
    const other = { 'other.test.ts': `${HEAD}import './math';\nit('other', () => {});\n` };
    const at = await session(
      { ...OLD, ...other },
      { ...FIXED, 'other.test.ts': `${other['other.test.ts']}\n` },
    );
    const { code, run } = await said(red(at.s));
    expect(code).toBe(0);
    const log = logOf(at.s, run);
    expect(log).toMatch(/^new code, math\.test\.ts: 2 pass$/m);
    expect(log).toMatch(/^old code, math\.test\.ts: 1 pass, 1 fail$/m);
    expect(log).toMatch(/^ {2}fail: subtracts \(line 7\): error: expect\(received\)/m);
    expect(log).toMatch(/^new code, other\.test\.ts: 1 pass$/m);
    expect(log).not.toContain('old code, other.test.ts');
  });

  it('goes where --into says, and the refusal names that branch too', async () => {
    const at = await session(OLD, FIXED);
    git(at.dir, 'update-ref', 'refs/remotes/origin/next', 'refs/remotes/origin/main');
    const { code, run } = await said(red(at.s, '--into', 'next'));
    expect({ code, branch: run.output?.branch }).toEqual({ code: 0, branch: 'origin/next' });
    const none = await said(red(at.s, '--into', 'gone'));
    expect(none.code).toBe(1);
    expect(none.err).toContain('gone');
  });
});

const PASSES = {
  'math.test.ts': `${HEAD}${ADDS}it('adds too', () => {\n  expect(add(2, 2)).toBe(4);\n});\n`,
};
describe('a new test that passes on the old code', () => {
  it('is named, exit 1, and the push is refused until it has a reason, which the user reads', async () => {
    const at = await session(OLD, { ...PASSES, 'math.ts': FIXED['math.ts'] });
    const { code, run } = await said(red(at.s));
    expect({ code, ok: run.ok }).toEqual({ code: 1, ok: false });
    expect(textOf(run)).toContain('passes on the old code: adds too (math.test.ts)');
    expect(run.asked).toBeUndefined();
    const why = await refused(at);
    expect(why).toContain('passes on the old code: adds too');
    expect(why).toContain('"reason"');
    const reason = 'the old code needs a server that is gone';
    const detail = await pushed(at, reason);
    expect(detail).toContain('passes on the old code: adds too');
    expect(detail).toContain(reason);
  });

  it('is right with --keeps, and the reason is kept and shown', async () => {
    const at = await session(OLD, PASSES);
    const why = 'adding worked already, it had no test';
    const { code, run } = await said(red(at.s, '--keeps', why));
    expect({ code, keeps: run.output?.keeps }).toEqual({ code: 0, keeps: why });
    expect(run.output?.tests).toMatchObject([{ name: 'adds too', state: 'kept' }]);
    expect(await pushed(at)).toContain(why);
  });
});

it('a test file that does not load on the new code is a bad result that says why', async () => {
  const at = await session(OLD, {
    ...FIXED,
    'math.test.ts': `${HEAD}import './gone';\n${ADDS}${SUB}`,
  });
  const { code, run } = await said(red(at.s));
  expect(code).toBe(1);
  expect(textOf(run)).toContain('not run: subtracts');
  expect(logOf(at.s, run)).toMatch(/^new code, math\.test\.ts: no test ran: .*gone/m);
});

describe('an older test that was changed', () => {
  /** Adding is meant to count one more from now on. */
  const MORE = {
    'math.ts': FIXED['math.ts'].replace('a + b', 'a + b + 1'),
    'math.test.ts': FIXED['math.test.ts'].replace('toBe(3)', 'toBe(4)'),
  };
  const changed = () => session(OLD, MORE);

  it('is asked in the bell, old and new; after the yes it is good, and the push goes', async () => {
    const at = await changed();
    const run = red(at.s);
    const id = await askOf(run);
    expect(run.said()).toContain('the user decides: adds (math.test.ts)');
    const pin = recordOf(at.s, id).pins?.[0]?.file ?? '';
    const shown = readFileSync(join(root, at.s, pin), 'utf8');
    expect(shown).toContain('toBe(3)');
    expect(shown).toContain('toBe(4)');
    await approve(at.s, id);
    const { code, run: done } = await said(run);
    expect({ code, ok: done.ok, asked: done.asked }).toMatchObject({
      ...{ code: 0, ok: true },
      asked: { ask: id, answer: 'approve' },
    });
    expect(await pushed(at)).toContain("with the user's yes");
    // The yes holds: it is not asked again.
    const again = await said(red(at.s));
    expect(again).toMatchObject({ code: 0, run: { ok: true } });
    expect(again.run.asked).toBeUndefined();
  });

  it('after a no nothing goes, also with a reason; tw red asks again, or the test is put back', async () => {
    const at = await changed();
    const first = red(at.s);
    await decline(at.s, await askOf(first));
    const { code, run, err } = await said(first);
    expect({ code, ok: run.ok, answer: run.asked?.answer }).toEqual({
      ...{ code: 1, ok: false, answer: 'decline' },
    });
    expect(asTw(err)).toContain(`next: put the older tests back, commit, then tw red ${at.s} app`);
    const why = await refused(at, 'it is only a test');
    expect(why).toContain('no reason changes their no');
    const again = red(at.s);
    await approve(at.s, await askOf(again));
    expect((await again.done).code).toBe(0);
    at.commit(FIXED);
    expect(await said(red(at.s))).toMatchObject({ code: 0, run: { ok: true } });
  });

  it('is asked also when it was only switched off, compared with the branch --into names', async () => {
    const at = await session(OLD, {
      ...FIXED,
      'math.test.ts': HEAD + ADDS.replace('it(', 'it.skip(') + SUB,
    });
    git(at.dir, 'update-ref', 'refs/remotes/origin/next', 'refs/remotes/origin/main');
    const run = red(at.s, '--into', 'next');
    const id = await askOf(run);
    expect(recordOf(at.s, id).detail).toContain('compared with origin/next');
    await approve(at.s, id);
    expect((await run.done).code).toBe(0);
  });

  it('to expect less passes on the old code too: that comes first, and with --keeps the user is asked', async () => {
    const at = await session(OLD, {
      ...FIXED,
      'math.test.ts': FIXED['math.test.ts'].replace('toBe(3)', 'toBeGreaterThan(0)'),
    });
    const { code, run, err } = await said(red(at.s));
    expect(code).toBe(1);
    expect(textOf(run)).toContain('passes on the old code: adds (math.test.ts)');
    expect(run.asked).toBeUndefined();
    expect(err).not.toContain('asked on the page');
    const kept = red(at.s, '--keeps', 'the sum may be rounded');
    await decline(at.s, await askOf(kept));
    expect((await kept.done).code).toBe(1);
  });

  it('that was the only one, and deleted, is asked too; the push still needs a reason', async () => {
    const at = await session(OLD, { 'math.test.ts': null });
    const run = red(at.s);
    await approve(at.s, await askOf(run));
    expect(await said(run)).toMatchObject({
      code: 1,
      run: { ok: false, asked: { answer: 'approve' } },
    });
    expect(await refused(at)).toContain('no new test, and no test ran');
    expect(await pushed(at, 'the feature is gone')).toContain('the feature is gone');
  });

  it('without an answer in --minutes it is expired, and can be asked again', async () => {
    const at = await changed();
    const { code, run } = await said(red(at.s, '--minutes', '0.02'));
    expect({ code, answer: run.asked?.answer }).toEqual({ code: 1, answer: 'expired' });
    const again = tw('ask', '--again', at.s, run.asked?.ask ?? '');
    await approve(at.s, await askOf(again));
    expect((await again.done).code).toBe(0);
    expect(await said(red(at.s))).toMatchObject({ code: 0, run: { ok: true } });
  });
});

describe('without a new test', () => {
  it('a clean-up is good when the older ones pass, and its push needs a reason', async () => {
    const at = await session(OLD, { 'math.ts': `// tidy\n${OLD['math.ts']}` });
    const { code, run } = await said(red(at.s));
    expect(code).toBe(0);
    expect(textOf(run)).toContain('no new test: this shows only that nothing tested broke');
    expect(logOf(at.s, run)).not.toContain('old code');
    expect(await refused(at)).toContain('"reason"');
    expect(await pushed(at, 'clean-up, no new behaviour')).toContain('clean-up, no new behaviour');
  });

  it('a clean-up that breaks an older test is bad', async () => {
    const at = await session(OLD, { 'math.ts': add.replace('+', '-') + sub('+') });
    const { code, run } = await said(red(at.s));
    expect(code).toBe(1);
    expect(textOf(run)).toContain('fails now: adds (math.test.ts)');
  });

  it('only texts: nothing is proven, and the push goes, also unchecked', async () => {
    const at = await session(OLD, { 'README.md': '# Math\n' });
    expect(await pushed(at)).toContain('nothing was proven');
    const { code, run } = await said(red(at.s));
    expect({ code, ok: run.ok }).toEqual({ code: 0, ok: true });
    expect(textOf(run)).toContain('nothing was proven');
  });

  it('another test runner: the same', async () => {
    const at = await session(
      { 'a.py': 'x = 1\n' },
      { 'a.py': 'x = 2\n', 'test_a.py': 'def test_x(): pass\n' },
    );
    const { code, run } = await said(red(at.s));
    expect(code).toBe(0);
    expect(textOf(run)).toContain('nothing was proven');
    expect(await pushed(at)).toContain('nothing was proven');
  });
});

it('work that is not committed stays as it is, is not checked, and the result says so', async () => {
  const at = await session(OLD, FIXED);
  write(at.dir, { 'math.ts': 'broken(', 'more.ts': 'x' });
  git(at.dir, 'add', 'more.ts');
  const files = () =>
    Object.fromEntries(Object.entries(filesOf(at.dir)).filter(([path]) => path !== '.git/index'));
  const before = files();
  const { code, run } = await said(red(at.s));
  expect(code).toBe(0);
  expect(textOf(run)).toContain('1 test proven');
  expect(textOf(run)).toContain('uncommitted work was not checked');
  expect(files()).toEqual(before);
});

it.each(['SIGINT', 'SIGTERM'] as const)(
  '%s stops the test, removes the copies and ends the run; the next one is not in its way',
  async (signal) => {
    const begun = join(marks, signal);
    const slow = `import { writeFileSync } from 'node:fs';\nit('waits', async () => {\n  writeFileSync('${begun}', String(process.pid));\n  await Bun.sleep(50_000);\n}, 60_000);\n`;
    const at = await session(OLD, { ...FIXED, 'slow.test.ts': HEAD + slow });
    const run = red(at.s);
    await until(() => existsSync(begun) && readFileSync(begun, 'utf8'), 30_000);
    run.kill(signal);
    const { code, run: done, err } = await said(run);
    expect({ code, state: done.state, ok: done.ok }).toEqual({ code: 1, state: 'done', ok: false });
    expect(done.steps.find((step) => !step.ok)?.note).toContain(`stopped by ${signal}`);
    expect(err).not.toContain('asked on the page');
    expect(readdirSync(tmp).filter((name) => name.startsWith('tw-red-'))).toEqual([]);
    const pid = Number(readFileSync(begun, 'utf8'));
    expect(() => process.kill(pid, 0)).toThrow();
    git(at.dir, 'rm', '-q', 'slow.test.ts');
    at.commit({});
    expect((await red(at.s).done).code).toBe(0);
  },
);

it('a push in free words is refused, and the list is named', async () => {
  const { s } = await session(OLD, FIXED);
  const { code, out, err } = await tw('ask', s, '--action', 'push', '--title', 'Push').done;
  expect({ code, out }).toEqual({ code: 2, out: '' });
  expect(err).toContain('--do <actions.json>');
});

it('a repo the session does not have, and a call without one, are bad calls', async () => {
  const { s } = await session(OLD, FIXED);
  const other = await tw('red', s, 'other').done;
  expect(other).toMatchObject({ code: 2, out: '' });
  expect(other.err).toContain(`not a repo of session ${s}`);
  const none = await tw('red', s).done;
  expect(none).toMatchObject({ code: 2, out: '' });
  expect(none.err).toContain('tw red <s> <repo>');
});
