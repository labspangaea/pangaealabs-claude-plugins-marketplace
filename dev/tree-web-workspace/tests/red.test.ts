/**
 * What `tw red` runs: small real repos in a temporary folder, with the real runners, on a copy of the
 * old code and one of the new. The plan is written here as the app reads it from git.
 */
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runRed } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/red';
import type {
  RedEnd,
  RedFile,
  RedPlan,
} from '../../../plugins/tree-web/skills/tree-web/scripts/shared/red';
import { commitOf, filesOf, git, tempDirs, until, write } from './testkit';

setDefaultTimeout(120_000);
const dirs = tempDirs();
afterAll(dirs.clean);
const RED = resolve(
  import.meta.dir,
  '../../../plugins/tree-web/skills/tree-web/scripts/agent/red.ts',
);
const MODULES = resolve(import.meta.dir, '../node_modules');

/** A repo with a commit of `before`, and one with `after` on top of it (null: deleted). */
function repoOf(before: Record<string, string>, after: Record<string, string | null>) {
  const dir = dirs.temp('tw-red-repo-');
  git(dir, 'init', '-q');
  return { dir, base: commitOf(dir, before), commit: commitOf(dir, after) };
}
type Repo = ReturnType<typeof repoOf>;

/** The plan for one test file whose tests from line `lines` on are new. */
const planOf = (repo: Repo, file: Partial<RedFile>, ...lines: number[]): RedPlan => {
  const path = file.path ?? 'a.test.ts';
  const tests = lines.map((line) => ({ name: 'new', line }));
  return {
    base: repo.base,
    commit: repo.commit,
    files: [{ path, runner: 'bun', cwd: '', tests, ...file }],
    carry: [path],
  };
};
const ended = (end: RedEnd) => {
  if ('failed' in end) throw new Error(end.failed);
  return end;
};
const run = async (repo: Repo, plan: RedPlan, env = process.env, fileMs?: number) =>
  ended(await runRed(repo.dir, plan, env, fileMs));
/** The copies that are there now. */
const copies = () => readdirSync(tmpdir()).filter((name) => /^tw-red-\w{6}$/.test(name));

const SUM = { 'sum.ts': 'export const sum = (a: number, b: number) => a - b;\n' };
const SUM_FIXED = { 'sum.ts': 'export const sum = (a: number, b: number) => a + b;\n' };
const bunTest = (...lines: string[]) =>
  ["import { expect, it } from 'bun:test';", ...lines, ''].join('\n');

describe('old code and new code', () => {
  it('a new test fails on the old code and passes on the new; an old one beside it is reported too', async () => {
    const before = bunTest("it('old', () => { expect(1).toBe(1); });");
    const repo = repoOf(
      { ...SUM, 'a.test.ts': before },
      {
        ...SUM_FIXED,
        'a.test.ts': `${before}import { sum } from './sum';\nit('adds', () => { expect(sum(1, 2)).toBe(3); });\n`,
      },
    );
    const { ms, old, now } = await run(repo, planOf(repo, {}, 4));
    expect(old).toEqual([
      {
        path: 'a.test.ts',
        tests: [
          { name: 'old', line: 2, state: 'pass' },
          {
            ...{ name: 'adds', line: 4, state: 'fail', expected: true },
            said: 'error: expect(received).toBe(expected)',
          },
        ],
      },
    ]);
    expect(now).toEqual([
      {
        path: 'a.test.ts',
        tests: [
          { name: 'old', line: 2, state: 'pass' },
          { name: 'adds', line: 4, state: 'pass' },
        ],
      },
    ]);
    expect(Number.isInteger(ms) && ms > 0).toBe(true);
  });

  it('only a file with new or changed tests runs on the old code', async () => {
    const ok = bunTest("it('ok', () => {});");
    const repo = repoOf({ 'a.test.ts': ok, 'b.test.ts': ok }, {});
    const plan = planOf(repo, {}, 2);
    plan.files.push({ path: 'b.test.ts', runner: 'bun', cwd: '', tests: [] });
    const { old, now } = await run(repo, plan);
    expect(old.map((f) => f.path)).toEqual(['a.test.ts']);
    expect(now.map((f) => [f.path, f.tests.length])).toEqual([
      ['a.test.ts', 1],
      ['b.test.ts', 1],
    ]);
  });

  it('the old code gets the helpers of the new commit, and loses those it deleted', async () => {
    const repo = repoOf(
      {
        'tests/old help.ts': 'export const x = 1;\n',
        'tests/a.test.ts': bunTest("it('old', () => {});"),
      },
      {
        'tests/old help.ts': null,
        'tests/[new].ts': 'export const files = (d: string) => new Bun.Glob("*").scanSync(d);\n',
        'tests/a.test.ts': bunTest(
          "import { files } from './[new]';",
          "it('sees', () => { expect([...files(import.meta.dir)].sort()).toEqual(['[new].ts', 'a.test.ts']); });",
        ),
      },
    );
    const plan = planOf(repo, { path: 'tests/a.test.ts' }, 3);
    plan.carry = ['tests/[new].ts', 'tests/a.test.ts', 'tests/old help.ts'];
    const { old } = await run(repo, plan);
    expect(old[0]?.tests).toEqual([{ name: 'sees', line: 3, state: 'pass' }]);
  });

  it("nothing in the checkout or its .git changes, with work that isn't committed, and that is not tested", async () => {
    const repo = repoOf(
      { ...SUM, 'package.json': '{}', '.gitignore': '.env\nnode_modules\n' },
      {
        ...SUM_FIXED,
        'a.test.ts': bunTest(
          "import { mkdirSync, writeFileSync } from 'node:fs';",
          "import { sum } from './sum';",
          "it('adds', () => { writeFileSync('sum.ts', 'x'); writeFileSync('made', 'x'); writeFileSync('node_modules/made', 'x'); mkdirSync('node_modules/.vite', { recursive: true }); writeFileSync('node_modules/.vite/cache', 'y'); expect(sum(1, 2)).toBe(3); });",
        ),
      },
    );
    write(repo.dir, {
      'sum.ts': 'broken(',
      'new.ts': '',
      '.env': 'A=1',
      'staged.ts': '',
      'node_modules/dep/index.js': '',
      'node_modules/.vite/cache': 'x',
    });
    git(repo.dir, 'add', 'staged.ts');
    const before = filesOf(repo.dir);
    const { now } = await run(repo, planOf(repo, {}, 4));
    expect(now[0]?.tests[0]?.state).toBe('pass');
    expect(filesOf(repo.dir)).toEqual(before);
  });

  it('a worktree is checked as any other checkout, and a git folder named by the caller is not written to', async () => {
    const repo = repoOf(SUM, {
      ...SUM_FIXED,
      'a.test.ts': bunTest(
        "import { sum } from './sum';",
        "it('adds', () => { expect(sum(1, 2)).toBe(3); expect(process.env.GIT_DIR).toBeUndefined(); });",
      ),
    });
    const dir = join(dirs.temp('tw-red-tree-'), 'wt');
    git(repo.dir, 'worktree', 'add', '-q', '--detach', dir);
    const before = filesOf(repo.dir);
    const env = {
      ...process.env,
      GIT_DIR: join(repo.dir, '.git'),
      GIT_WORK_TREE: repo.dir,
      GIT_INDEX_FILE: join(repo.dir, '.git/index'),
    };
    const { old, now } = await run({ ...repo, dir }, planOf(repo, {}, 3), env);
    expect([old[0]?.tests[0]?.state, now[0]?.tests[0]?.state]).toEqual(['fail', 'pass']);
    expect(filesOf(repo.dir)).toEqual(before);
  });

  it('a package of the repo that node_modules links to is the old one on the old code', async () => {
    const test = bunTest(
      "import { sum } from '@my/sum';",
      "import { dep } from 'dep';",
      "it('adds', () => { expect(dep).toBe('dep'); expect(sum(1, 2)).toBe(3); });",
    );
    const files = (code: Record<string, string>) => ({
      'package.json': '{"workspaces":["packages/*"]}',
      '.gitignore': 'node_modules\n',
      'packages/sum/package.json': '{"name":"@my/sum","main":"sum.ts"}',
      'packages/sum/sum.ts': code['sum.ts'] ?? '',
      'packages/app/package.json': '{"name":"app"}',
    });
    const repo = repoOf(files(SUM), { ...files(SUM_FIXED), 'packages/app/a.test.ts': test });
    write(repo.dir, {
      'node_modules/dep/package.json': '{"name":"dep","main":"index.js"}',
      'node_modules/dep/index.js': "exports.dep = 'dep';",
    });
    mkdirSync(join(repo.dir, 'packages/app/node_modules/@my'), { recursive: true });
    symlinkSync('../../../sum', join(repo.dir, 'packages/app/node_modules/@my/sum'));
    const plan = planOf(repo, { path: 'packages/app/a.test.ts', cwd: 'packages/app' }, 4);
    const { old, now } = await run(repo, plan);
    expect([old[0]?.tests[0], now[0]?.tests[0]?.state]).toMatchObject([
      { state: 'fail', expected: true },
      'pass',
    ]);
  });

  it('a test that needs an ignored file fails on both sides and says what was missing', async () => {
    const repo = repoOf(
      { '.gitignore': '.env\n' },
      {
        'a.test.ts': bunTest(
          "import { readFileSync } from 'node:fs';",
          "it('reads', () => { readFileSync('.env'); });",
        ),
      },
    );
    write(repo.dir, { '.env': 'KEY=1' });
    const { now } = await run(repo, planOf(repo, {}, 3));
    expect(now[0]?.tests[0]).toEqual({
      ...{ name: 'reads', line: 3, state: 'fail' },
      said: "error: ENOENT: no such file or directory, open '.env'",
    });
  });

  it('the tests get the environment of the caller, as a step of tw run does', async () => {
    const repo = repoOf(
      {},
      { 'a.test.ts': bunTest("it('env', () => { expect(process.env.MY_KEY).toBe('k'); });") },
    );
    const { now } = await run(repo, planOf(repo, {}, 2), { ...process.env, MY_KEY: 'k' });
    expect(now[0]?.tests[0]?.state).toBe('pass');
  });

  it('a commit that is not there is said, and leaves no copy', async () => {
    const before = copies();
    const repo = repoOf({}, {});
    const plan = { ...planOf(repo, {}), base: '1'.repeat(40) };
    const end = await runRed(repo.dir, plan, process.env);
    expect('failed' in end && end.failed).toContain('1'.repeat(40));
    expect(copies()).toEqual(before);
  });

  it('a folder that a test made read-only goes with the copy', async () => {
    const before = copies();
    const repo = repoOf(
      {},
      {
        'a.test.ts': bunTest(
          "import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';",
          "it('ok', () => { mkdirSync('ro'); writeFileSync('ro/x', ''); chmodSync('ro', 0o555); });",
        ),
      },
    );
    const { now } = await run(repo, planOf(repo, {}, 3));
    expect(now[0]?.tests[0]?.state).toBe('pass');
    expect(copies()).toEqual(before);
  });
});

/** Whether the process whose id is in `file` runs. */
const runs = (file: string) => {
  try {
    const pid = Number(readFileSync(file, 'utf8'));
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** A test that starts a child which outlives it, and writes its own and the child's id to `dir`. */
const leaves = (dir: string, end: string) =>
  bunTest(
    "import { writeFileSync } from 'node:fs';",
    "it('leaves', async () => {",
    "  const child = Bun.spawn(['sleep', '600'], { stdout: 'inherit', stderr: 'inherit' });",
    '  child.unref();',
    `  writeFileSync('${dir}/child', String(child.pid));`,
    `  writeFileSync('${dir}/test', String(process.pid));`,
    `  ${end}`,
    '}, 600_000);',
  );

describe('what a test may not do', () => {
  it('a test that never ends is stopped at the time limit, and what it started with it', async () => {
    const marks = dirs.temp('tw-marks-');
    const repo = repoOf({}, { 'a.test.ts': leaves(marks, 'for (;;);') });
    const { now } = await run(repo, planOf(repo, {}), process.env, 3000);
    expect(now).toEqual([{ path: 'a.test.ts', tests: [], broken: 'no end after 3 s' }]);
    await until(() => !runs(join(marks, 'child')) && !runs(join(marks, 'test')));
  });

  it('what a test leaves running is stopped when the file ends', async () => {
    const marks = dirs.temp('tw-marks-');
    const repo = repoOf({}, { 'a.test.ts': leaves(marks, '') });
    const { now } = await run(repo, planOf(repo, {}));
    expect(now[0]?.tests).toMatchObject([{ state: 'pass' }]);
    await until(() => !runs(join(marks, 'child')));
  });

  it('what a test prints, however much, does not reach its result', async () => {
    const repo = repoOf(
      {},
      {
        'a.test.ts': bunTest(
          "it('loud', () => {",
          "  const line = 'x'.repeat(1023);",
          '  for (let i = 0; i < 100_000; i++) console.error(line);',
          "  console.error('error: expect(fake)\\n(fail) fake [1ms]');",
          "  throw new TypeError('real');",
          '});',
        ),
      },
    );
    const { now } = await run(repo, planOf(repo, {}));
    expect(now[0]?.tests).toMatchObject([{ state: 'fail', said: 'TypeError: real' }]);
    expect(now[0]?.tests[0]?.expected).toBeUndefined();
  });

  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
    '%s stops the tests, removes the copies and says so',
    async (signal) => {
      const marks = dirs.temp('tw-marks-');
      const tmp = dirs.temp('tw-tmp-');
      const repo = repoOf({}, { 'a.test.ts': leaves(marks, 'for (;;);') });
      const code = `import { runRed } from ${JSON.stringify(RED)};
        console.log(JSON.stringify(await runRed(${JSON.stringify(repo.dir)}, ${JSON.stringify(planOf(repo, {}))}, process.env)));`;
      const tw = Bun.spawn([process.execPath, '-e', code], {
        env: { ...process.env, TMPDIR: tmp },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      await until(() => existsSync(join(marks, 'test')), 60_000);
      expect(readdirSync(tmp).filter((name) => name.startsWith('tw-red-'))).toHaveLength(1);
      tw.kill(signal);
      expect(JSON.parse(await new Response(tw.stdout).text())).toEqual({
        failed: `stopped by ${signal}`,
      });
      expect(await tw.exited).toBe(0);
      expect(readdirSync(tmp).filter((name) => name.startsWith('tw-red-'))).toEqual([]);
      await until(() => !runs(join(marks, 'child')) && !runs(join(marks, 'test')));
    },
  );
});

/** What one file says on the new code. */
async function ranOne(files: Record<string, string>, file: Partial<RedFile>, modules = false) {
  const repo = repoOf({ 'package.json': '{}', '.gitignore': 'node_modules\n' }, files);
  if (modules) symlinkSync(MODULES, join(repo.dir, 'node_modules'));
  const { now } = await run(repo, planOf(repo, file));
  const [ran] = now;
  if (!ran) throw new Error('it did not run');
  return ran;
}
const brief = (ran: Awaited<ReturnType<typeof ranOne>>) =>
  ran.tests.map((t) => [t.name, t.line, t.expected ? 'expected' : t.state, t.said]);

describe('Bun', () => {
  it('tells an expectation that is not met from any other failure', async () => {
    const ran = await ranOne(
      {
        'a.test.ts': [
          "import { describe, expect, it } from 'bun:test';",
          "import assert from 'node:assert';",
          "describe('a > \"b\" & c', () => { describe('in', () => {",
          "  it('not met', () => { expect(1).toBe(2); });",
          '}); });',
          "it('own words', () => { expect(1, 'my words').toBe(2); });",
          "it('assert', () => { assert.equal(1, 2); });",
          "it('type', () => { (undefined as any).x(); });",
          "it('thrown', () => { throw new Error('boom\\nsecond'); });",
          "it('cause', () => { throw new Error('outer', { cause: new Error('inner') }); });",
          "it('slow', async () => { await Bun.sleep(5000); }, 20);",
          "it.each([1, 2])('row %d', (n) => { expect(n).toBe(1); });",
          "it.skip('off', () => {}); it.todo('later');",
          '',
        ].join('\n'),
      },
      {},
    );
    const said = 'error: expect(received).toBe(expected)';
    expect(brief(ran)).toEqual([
      ['a > "b" & c > in > not met', 4, 'expected', said],
      ['own words', 6, 'expected', 'error: my words'],
      ['assert', 7, 'expected', 'AssertionError: 1 == 2'],
      ['type', 8, 'fail', "TypeError: undefined is not an object (evaluating '(void 0).x')"],
      ['thrown', 9, 'fail', 'error: boom'],
      ['cause', 10, 'fail', 'error: outer'],
      ['slow', 11, 'fail', 'this test timed out after 20ms.'],
      ['row 1', 12, 'pass', undefined],
      ['row 2', 12, 'expected', said],
      ['off', 13, 'skip', undefined],
      ['later', 13, 'skip', undefined],
    ]);
    expect(ran.broken).toBeUndefined();
  });

  it.each([
    [
      'a module that is not there',
      "import { x } from './nope';\nit('x', () => { x(); });",
      "error: Cannot find module './nope' from 'a.test.ts'",
    ],
    [
      'a function that is not there',
      "import { x } from './real';\nit('x', () => { x(); });",
      "SyntaxError: Export named 'x' not found in module 'real.ts'.",
    ],
    ['an error outside its tests', "throw new Error('top');", 'error: top'],
    [
      'a hook that fails',
      "import { beforeAll } from 'bun:test';\nbeforeAll(() => { throw new Error('hook'); });\nit('x', () => {});",
      'error: hook',
    ],
    ['an end in its middle', "it('x', () => { process.exit(0); });", 'no report, and exit 0'],
  ])('a file with %s is broken, and says so', async (_what, text, broken) => {
    const ran = await ranOne(
      { 'real.ts': 'export const y = 1;\n', 'a.test.ts': bunTest(text) },
      {},
    );
    expect(ran).toEqual({ path: 'a.test.ts', tests: [], broken });
  });

  it('a name of many lines is one line of at most 500 characters', async () => {
    const name = `a\\n${'b'.repeat(600)}`;
    const ran = await ranOne(
      { 'a.test.ts': bunTest(`it('${name}', () => {});`, "it('', () => {});") },
      {},
    );
    expect(ran.tests.map((t) => t.name)).toEqual([`a ${'b'.repeat(498)}`, '(no name)']);
  });
});

/** The tests of a runner whose `expect` is Vitest's or Jest's. */
const jsTests = (runner: string) =>
  [
    runner,
    "describe('a', () => { describe('in', () => {",
    "  it('not met', () => { expect(1).toBe(2); });",
    '}); });',
    "it('assert', () => { require('node:assert').equal(1, 2); });",
    "it('type', () => { undefined.x(); });",
    "it('thrown', () => { throw new Error('boom\\nsecond'); });",
    "it('none', () => { expect.assertions(1); });",
    "it('slow', async () => { await new Promise(() => {}); }, 20);",
    "it.each([1, 2])('row %d', (n) => { expect(n).toBe(1); });",
    "it.skip('off', () => {}); it.todo('later');",
    '',
  ].join('\n');

describe('Vitest', () => {
  const IMPORTS =
    "import { beforeAll, describe, expect, it } from 'vitest'; import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);";
  const vitest = (text: string) =>
    ranOne(
      { 'a.test.js': `${IMPORTS}\n${text}`, 'a.test.jsx': "throw new Error('another file');" },
      { path: 'a.test.js', runner: 'vitest' },
      true,
    );

  it('tells an expectation that is not met from any other failure', async () => {
    const ran = await ranOne(
      { 'a.test.js': jsTests(IMPORTS) },
      { path: 'a.test.js', runner: 'vitest' },
      true,
    );
    expect(brief(ran)).toEqual([
      [
        'a > in > not met',
        3,
        'expected',
        'AssertionError: expected 1 to be 2 // Object.is equality',
      ],
      ['assert', 5, 'expected', 'AssertionError [ERR_ASSERTION]: 1 == 2'],
      ['type', 6, 'fail', "TypeError: Cannot read properties of undefined (reading 'x')"],
      ['thrown', 7, 'fail', 'Error: boom'],
      ['none', 8, 'expected', 'Error: expected number of assertions to be 1, but got 0'],
      ['slow', 9, 'fail', 'TestTimeoutError: Test timed out in 20ms.'],
      ['row 1', 10, 'pass', undefined],
      ['row 2', 10, 'expected', 'AssertionError: expected 2 to be 1 // Object.is equality'],
      ['off', 11, 'skip', undefined],
      ['later', 11, 'skip', undefined],
    ]);
    expect(ran.broken).toBeUndefined();
  });

  it.each([
    [
      'a module that is not there',
      "import { x } from './nope';\nit('x', () => { x(); });",
      [],
      "Cannot find module './nope' imported from a.test.js",
    ],
    [
      'a hook that fails',
      "beforeAll(() => { throw new Error('hook'); });\nit('x', () => {});",
      ['skip'],
      'Error: hook',
    ],
    [
      'an error that no test waits for',
      "it('x', async () => { setTimeout(() => { throw new Error('later'); }, 5); });\nit('y', async () => { await new Promise((r) => setTimeout(r, 100)); });",
      ['pass', 'pass'],
      'Error: later',
    ],
  ])('a file with %s is broken, and says so', async (_what, text, states, broken) => {
    const ran = await vitest(text);
    expect({ states: ran.tests.map((t) => t.state), broken: ran.broken }).toEqual({
      ...{ states: states as (typeof ran.tests)[number]['state'][], broken },
    });
  });

  it('a repo that did not install it says so', async () => {
    const ran = await ranOne({ 'a.test.js': '' }, { path: 'a.test.js', runner: 'vitest' });
    expect(ran.broken).toBe('vitest is not installed: no node_modules/.bin/vitest');
  });
});

describe('Jest', () => {
  const jest = (text: string) =>
    ranOne({ 'a.test.js': text }, { path: 'a.test.js', runner: 'jest' }, true);

  it('tells an expectation that is not met from any other failure', async () => {
    const said = 'Error: expect(received).toBe(expected) // Object.is equality';
    const ran = await jest(jsTests(''));
    expect(brief(ran)).toEqual([
      ['a > in > not met', 3, 'expected', said],
      ['assert', 5, 'expected', 'assert.equal(received, expected)'],
      ['type', 6, 'fail', "TypeError: Cannot read properties of undefined (reading 'x')"],
      ['thrown', 7, 'fail', 'Error: boom'],
      ['none', 8, 'expected', 'Error: expect.assertions(1)'],
      ['slow', undefined, 'fail', 'Error: thrown: "Exceeded timeout of 20 ms for a test.'],
      ['row 1', 10, 'pass', undefined],
      ['row 2', 10, 'expected', said],
      ['off', 11, 'skip', undefined],
      ['later', 11, 'skip', undefined],
    ]);
    expect(ran.broken).toBeUndefined();
  });

  it.each([
    [
      'a module that is not there',
      "const { x } = require('./nope');\nit('x', () => { x(); });",
      "Cannot find module './nope' from 'a.test.js'",
    ],
    [
      'an end in its middle',
      "it('x', () => { process.exit(0); });",
      'process.exit called with "0"',
    ],
  ])('a file with %s is broken, and says so', async (_what, text, broken) => {
    expect(await jest(text)).toEqual({ path: 'a.test.js', tests: [], broken });
  });

  it('a test that only ends on the new code has its line on the old one too', async () => {
    const repo = repoOf(
      {
        'package.json': '{}',
        '.gitignore': 'node_modules\n',
        'w.js': 'module.exports = () => new Promise(() => {});',
      },
      {
        'w.js': 'module.exports = async () => {};',
        'a.test.js':
          "const wait = require('./w');\nit('ends', async () => { await wait(); }, 50);\n",
      },
    );
    symlinkSync(MODULES, join(repo.dir, 'node_modules'));
    const { old, now } = await run(repo, planOf(repo, { path: 'a.test.js', runner: 'jest' }, 2));
    expect([old, now].map(([f]) => f?.tests.map((t) => [t.state, t.line]))).toEqual([
      [['fail', 2]],
      [['pass', 2]],
    ]);
  });
});

describe.skipIf(!Bun.which('go'))('Go', () => {
  const MOD = {
    'go.mod': 'module example.com/x\n\ngo 1.21\n',
    'x.go': 'package x\n\nfunc Sum(a, b int) int { return a - b }\n',
  };
  const goTest = (...lines: string[]) => ['package x', 'import "testing"', ...lines, ''].join('\n');
  const go = (files: Record<string, string>) =>
    ranOne({ ...MOD, ...files }, { path: 'x_test.go', runner: 'go' });

  it('a new test fails on the old code and passes on the new, in a folder with a module of its own', async () => {
    const under = (files: Record<string, string>) =>
      Object.fromEntries(Object.entries(files).map(([path, text]) => [`api/${path}`, text]));
    const repo = repoOf(
      under(MOD),
      under({
        'x.go': 'package x\n\nfunc Sum(a, b int) int { return a + b }\n',
        'sub/y_test.go':
          'package sub\nimport ("testing"; "example.com/x")\nfunc TestSum(t *testing.T) { if got := x.Sum(1, 2); got != 3 { t.Errorf("got %d", got) } }\n',
      }),
    );
    const file = { path: 'api/sub/y_test.go', cwd: 'api', runner: 'go' as const };
    const { old, now } = await run(repo, planOf(repo, file, 3));
    expect(old[0]).toEqual({
      path: file.path,
      tests: [{ name: 'TestSum', state: 'fail', expected: true, said: 'y_test.go:3: got -1' }],
    });
    expect(now[0]).toEqual({ path: file.path, tests: [{ name: 'TestSum', state: 'pass' }] });
  });

  it('each test of the file is reported, and none of another file', async () => {
    const ran = await go({
      'other_test.go': goTest('func TestOther(t *testing.T) {}'),
      'x_test.go': [
        'package x',
        'import ("fmt"; "testing")',
        'func TestPass(t *testing.T) {}',
        'func TestSub(t *testing.T) {',
        '  t.Run("one a", func(t *testing.T) { fmt.Println("printed"); t.Log("note"); t.Fatal("sub") })',
        '  t.Run("two", func(t *testing.T) {})',
        '}',
        'func TestSkip(t *testing.T) { t.Skip("why") }',
        'func TestTestify(t *testing.T) { t.Errorf("\\n\\tError Trace:\\tx.go:1\\n\\tError:      \\tNot equal: \\n\\texpected: 1") }',
        'func ExampleSum() {',
        '  fmt.Println(Sum(1, 2))',
        '  // Output: 3',
        '}',
        '',
      ].join('\n'),
    });
    expect(brief(ran)).toEqual([
      ['TestPass', undefined, 'pass', undefined],
      ['TestSub', undefined, 'expected', undefined],
      ['TestSub/one_a', undefined, 'expected', 'x_test.go:5: sub'],
      ['TestSub/two', undefined, 'pass', undefined],
      ['TestSkip', undefined, 'skip', undefined],
      ['TestTestify', undefined, 'expected', 'x_test.go:9: Not equal:'],
      ['ExampleSum', undefined, 'expected', 'got:'],
    ]);
    expect(ran.broken).toBeUndefined();
  });

  it('a panic is no expectation, and the tests it kept from running are not silently missing', async () => {
    const ran = await go({
      'x_test.go': goTest(
        'func TestPanic(t *testing.T) { var m map[string]int; m["a"] = 1 }',
        'func TestAfter(t *testing.T) {}',
      ),
    });
    const said = 'panic: assignment to entry in nil map';
    expect(ran.tests).toMatchObject([{ name: 'TestPanic', state: 'fail' }]);
    expect(ran.tests[0]?.expected).toBeUndefined();
    expect(ran.tests[0]?.said).toStartWith(said);
    expect(ran.broken).toStartWith(said);
  });

  it.each([
    [
      'a function that is not there',
      'func TestA(t *testing.T) { Nope() }',
      'x_test.go:3:28: undefined: Nope',
    ],
    [
      'a set-up that ends it',
      'func TestMain(m *testing.M) { println("no database"); panic("x") }\nfunc TestA(t *testing.T) {}',
      'panic: x',
    ],
  ])('a file with %s is broken, and says so', async (_what, text, broken) => {
    const ran = await go({ 'x_test.go': goTest(text) });
    expect(ran.tests).toEqual([]);
    expect(ran.broken).toContain(broken);
  });

  it('a test that never ends is named, and those before it keep their result', async () => {
    const repo = repoOf(
      {},
      {
        ...MOD,
        'x_test.go': goTest(
          'import "time"',
          'func TestOk(t *testing.T) {}',
          'func TestHang(t *testing.T) { time.Sleep(time.Hour) }',
        ),
      },
    );
    // Built before, so that the limit is for the test alone.
    Bun.spawnSync(['go', 'test', '-count=1', '-run', '^TestOk$', '.'], { cwd: repo.dir });
    const { now } = await run(
      repo,
      planOf(repo, { path: 'x_test.go', runner: 'go' }),
      process.env,
      20_000,
    );
    expect(now[0]).toEqual({
      path: 'x_test.go',
      tests: [
        { name: 'TestOk', state: 'pass' },
        { name: 'TestHang', state: 'fail', said: 'no end after 20 s' },
      ],
      broken: 'no end after 20 s',
    });
  });
});
