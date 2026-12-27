import { describe, expect, it } from 'bun:test';
import {
  extractFailures,
  pipe,
  runChain,
  runId,
  stripAnsi,
  summarizeLog,
  worst,
} from '../../../plugins/tree-web/skills/tree-web/scripts/chain';

/**
 * chain.ts: the run record, the stop at the first failing step, `extractFailures` and
 * `summarizeLog` on real bun test, vitest, tsc, Prettier and eslint output (captured 25 and
 * 27 Nov 2026; tsc --pretty with its colours; the ci:check logs are a real ladder's, trimmed).
 * Not in CI (CI checks src/, scripts/ and cmd/; the `./` matters, bun skips dot-folders otherwise):
 *   bun test ./dev/tree-web-workspace/tests/
 */

const ESC = '\u001b';
/** `YYYYMMDD-HHMMSS` in UTC, the sortable part of a run id. */
const stamp = (d: Date) => d.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

describe('runChain', () => {
  it('feeds each step the previous output, times the steps and returns the run record', async () => {
    const before = stamp(new Date());
    const run = await runChain('tree', 2, [
      { name: 'double', fn: (n) => (n as number) * 2 },
      {
        name: 'wait',
        fn: async (n) => {
          await Bun.sleep(20);
          return `v${String(n)}`;
        },
      },
    ]);
    const after = stamp(new Date());
    expect(run).toMatchObject({ chain: 'tree', input: 2, output: 'v4', ok: true });
    expect(run.steps.map(({ name, ok, note }) => ({ name, ok, note }))).toEqual([
      { name: 'double', ok: true, note: undefined },
      { name: 'wait', ok: true, note: undefined },
    ]);
    expect(run.steps[1]!.ms).toBeGreaterThanOrEqual(15);
    expect(run.id).toMatch(/^\d{8}-\d{6}-[0-9a-f]{4}$/);
    expect(run.id.slice(0, 15) >= before && run.id.slice(0, 15) <= after).toBe(true);
  });

  it('a step that goes on can say why it did nothing: ok, with that note; the last thing it says counts', async () => {
    const run = await runChain(
      'save',
      1,
      pipe<number>()
        .then('check', (n) => n + 1)
        .then('write', (n, say) => {
          say('first');
          say('unchanged since 20261216-102030: skipped');
          return n;
        }),
    );
    expect(run).toMatchObject({ ok: true, output: 2 });
    expect(run.steps.map(({ name, ok, note }) => ({ name, ok, note }))).toEqual([
      { name: 'check', ok: true, note: undefined },
      { name: 'write', ok: true, note: 'unchanged since 20261216-102030: skipped' },
    ]);
  });

  it('stops at the first throw: ok false, the failing step carries the message, later steps never run', async () => {
    let ranAfter = false;
    const run = await runChain('tree', 'in', [
      { name: 'validate', fn: (x) => x },
      {
        name: 'render',
        fn: () => {
          throw new Error('node page: find "x" matches 0 lines');
        },
      },
      { name: 'publish', fn: () => (ranAfter = true) },
    ]);
    expect(ranAfter).toBe(false);
    expect(run.ok).toBe(false);
    expect(run.output).toBeNull();
    expect(run.steps.map(({ name, ok }) => [name, ok])).toEqual([
      ['validate', true],
      ['render', false],
    ]);
    expect(run.steps[1]!.note).toBe('node page: find "x" matches 0 lines');
  });

  it("an async step's rejection and a thrown non-Error both stop the chain with their text as the note", async () => {
    const run = await runChain('run', null, [
      { name: 'exec', fn: () => Promise.reject(new Error('exit 1')) },
    ]);
    expect(run.steps[0]!.note).toBe('exit 1');
    const raw = await runChain('run', null, [
      {
        name: 'exec',
        fn: () => {
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- the case under test
          throw 'plain string';
        },
      },
    ]);
    expect(raw.steps[0]!.note).toBe('plain string');
  });

  it('takes the id a caller announced before the steps ran', async () => {
    const id = runId(new Date('2026-11-27T06:00:00Z'));
    expect(id).toMatch(/^20261127-060000-[0-9a-f]{4}$/);
    const run = await runChain('run', null, [{ name: 'exec', fn: () => 0 }], { id });
    expect(run.id).toBe(id);
  });
});

describe('stripAnsi', () => {
  it('removes colours and OSC 8 links, keeps the text', () => {
    expect(
      stripAnsi(`${ESC}[91merror${ESC}[0m ${ESC}]8;;https://x${ESC}\\link${ESC}]8;;${ESC}\\ ok`),
    ).toBe('error link ok');
  });
});

describe('extractFailures', () => {
  it('bun test: each (fail) with its file, and the line from the stack frame in that file', () => {
    const log = `bun test v1.3.14 (0d9b296a)

src/a.test.ts:
1 | import { describe, expect, it } from 'bun:test';
2 | describe('order', () => {
5 |       expect(1 + 1).toBe(3);
                        ^
error: expect(received).toBe(expected)

Expected: 3
Received: 2

      at <anonymous> (/Users/h/repo/src/a.test.ts:5:21)
(fail) order > copyError > maps 409 [2.44ms]
12 | it('top level throws', () => {
13 |   throw new Error('boom');
                             ^
error: boom
      at helper (/Users/h/repo/src/helper.ts:3:9)
      at <anonymous> (/Users/h/repo/src/a.test.ts:13:25)
(fail) top level throws [0.04ms]
(pass) still fine [0.01ms]

src/b.test.ts:
(fail) no frame at all [5001.00ms]
  ^ this test timed out after 5000ms.

 1 pass
 3 fail
Ran 4 tests across 2 files. [13.00ms]`;
    expect(extractFailures(log)).toEqual([
      { kind: 'test', file: 'src/a.test.ts', line: 5, name: 'order > copyError > maps 409' },
      { kind: 'test', file: 'src/a.test.ts', line: 13, name: 'top level throws' },
      { kind: 'test', file: 'src/b.test.ts', name: 'no frame at all' },
    ]);
  });

  it('tsc: both the plain and the --pretty form (colours stripped first)', () => {
    const plain = "src/b.ts(1,7): error TS2322: Type 'string' is not assignable to type 'number'.";
    const pretty =
      `${ESC}[96msrc/c.ts${ESC}[0m:${ESC}[93m4${ESC}[0m:${ESC}[93m7${ESC}[0m - ${ESC}[91merror${ESC}[0m${ESC}[90m TS2304: ${ESC}[0mCannot find name 'x'.\n\n` +
      `${ESC}[7m4${ESC}[0m const y = x;\n\nFound 2 errors in 2 files.`;
    expect(extractFailures(`${plain}\n${pretty}`)).toEqual([
      {
        kind: 'ts',
        file: 'src/b.ts',
        line: 1,
        name: "TS2322: Type 'string' is not assignable to type 'number'.",
      },
      { kind: 'ts', file: 'src/c.ts', line: 4, name: "TS2304: Cannot find name 'x'." },
    ]);
  });

  it('prettier: each [warn] file, not the summary line', () => {
    for (const summary of [
      '[warn] Code style issues found in 2 files. Run Prettier with --write to fix.',
      '[warn] Code style issues found in the above file. Run Prettier with --write to fix.',
    ]) {
      expect(
        extractFailures(`Checking formatting...\n[warn] src/c.ts\n[warn] src/d.ts\n${summary}`),
      ).toEqual([
        { kind: 'prettier', file: 'src/c.ts', name: 'not formatted' },
        { kind: 'prettier', file: 'src/d.ts', name: 'not formatted' },
      ]);
    }
  });

  it('eslint: errors under their file path line, with the rule when there is one; warnings left out', () => {
    const log = `
/Users/h/repo/src/e.js
  3:1  error  Parsing error: Unexpected token

/Users/h/repo/src/f.js
  1:5  warning  'x' is never reassigned. Use 'const' instead  prefer-const
  2:1  error    'console' is not defined                      no-undef
  3:7  error    'y' is assigned a value but never used        no-unused-vars

✖ 4 problems (3 errors, 1 warning)
  0 errors and 1 warning potentially fixable with the \`--fix\` option.`;
    expect(extractFailures(log)).toEqual([
      {
        kind: 'eslint',
        file: '/Users/h/repo/src/e.js',
        line: 3,
        name: 'Parsing error: Unexpected token',
      },
      {
        kind: 'eslint',
        file: '/Users/h/repo/src/f.js',
        line: 2,
        name: "'console' is not defined (no-undef)",
      },
      {
        kind: 'eslint',
        file: '/Users/h/repo/src/f.js',
        line: 3,
        name: "'y' is assigned a value but never used (no-unused-vars)",
      },
    ]);
  });

  it('a clean log has no failures', () => {
    expect(extractFailures('')).toEqual([]);
    expect(
      extractFailures(
        'Checking formatting...\nAll matched files use Prettier code style!\n 380 pass\n 0 fail',
      ),
    ).toEqual([]);
  });

  it('vitest: each FAIL line with its file and test path, the line from the ❯ under it', () => {
    expect(extractFailures(VITEST_FAIL)).toEqual([
      { kind: 'test', file: 'a.test.ts', line: 3, name: 'order > product line' },
    ]);
    expect(
      extractFailures(' FAIL  tests/b.test.ts [ tests/b.test.ts ]\nError: no such module'),
    ).toEqual([{ kind: 'test', file: 'tests/b.test.ts', name: 'tests/b.test.ts' }]);
  });
});

// ---- the result line ----------------------------------------------------------------------

const BUN_PASS = `bun test v1.3.14 (0d9b296a)

src/modules/order/delivery/http/order.http.test.ts:
2026-11-27T03:21:24.503Z [info] http {"http.method":"GET","url.path":"/api/v1/auth/me"}

 35 pass
 0 fail
 198 expect() calls
Ran 35 tests across 1 file. [24.18s]`;

const BUN_FAIL = `bun test v1.3.14 (0d9b296a)

b.test.ts:
3 | test('order > product line', () => { expect('New · Shoes').toBe('Shoes'); });
                                                                      ^
error: expect(received).toBe(expected)

      at <anonymous> (/tmp/fixtures/bt/b.test.ts:3:67)
(fail) order > product line [2.49ms]

 1 pass
 1 skip
 1 todo
 1 fail
 2 expect() calls
Ran 4 tests across 1 file. [14.00ms]`;

const VITEST_PASS = `$ vitest run

 RUN  v4.1.11 /Users/h/frontend

 Test Files  29 passed (29)
      Tests  391 passed (391)
   Start at  10:25:32
   Duration  1.73s (transform 2.43s, setup 0ms, import 3.95s, tests 1.14s, environment 8ms)
`;

const VITEST_FAIL = `
 RUN  v4.1.11 /tmp/fixtures/vt

 ❯ a.test.ts (3 tests | 1 failed | 1 skipped) 4ms
     × product line 2ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  a.test.ts > order > product line
AssertionError: expected 'New · Shoes' to be 'Shoes' // Object.is equality

 ❯ a.test.ts:3:61
      1| describe('order', () => {

 Test Files  1 failed (1)
      Tests  1 failed | 1 passed | 1 skipped (3)
   Start at  13:56:26
   Duration  90ms (transform 9ms, setup 0ms, import 12ms, tests 4ms, environment 0ms)`;

/** The backend's `bun run ci:check` from a ladder run, its unit tests and build cut short. */
const BE_CI = `$ bun run lint && bun run typecheck && bun run cycles && bun run unit-test && bun run build && bun run handbook
$ eslint . && prettier --check .
Checking formatting...
All matched files use Prettier code style!
$ tsc --noEmit
$ madge --circular --extensions ts --ts-config tsconfig.json src cmd
- Finding files
Processed 437 files (1.2s) (1 warning)

✔ No circular dependency found!

$ bun run scripts/run-tests.ts unit
run-tests: unit — 98 file(s)

 1163 pass
 0 fail
 3798 expect() calls
Ran 1163 tests across 98 files. [7.57s]
$ bun build ./src/app.ts --outdir ./build --target bun
Bundled 1304 modules in 106ms
$ bun scripts/handbook-toc.ts --check && bun scripts/handbook-links.ts
17 files, 0 changed, 0 auto summaries left`;

describe('summarizeLog', () => {
  it('bun test: its summary as bun prints it, one part', () => {
    const r = summarizeLog(
      BUN_PASS,
      0,
      'bun test src/modules/order/delivery/http/order.http.test.ts',
    );
    expect(r).toEqual({
      level: 'success',
      text: '35 pass · 0 fail · 198 expect() calls · Ran 35 tests across 1 file · 24.18s',
      parts: [
        {
          tool: 'tests',
          level: 'success',
          text: 'tests 35 pass · 0 fail · 198 expect() calls · Ran 35 tests across 1 file · 24.18s',
        },
      ],
    });
  });

  it('bun test: a failure is an error, and skips and todos are counted', () => {
    const r = summarizeLog(BUN_FAIL, 1, 'bun test ./b.test.ts');
    expect(r.level).toBe('error');
    expect(r.text).toBe(
      '1 pass · 1 fail · 1 skip · 1 todo · 2 expect() calls · Ran 4 tests across 1 file · 14.00ms',
    );
  });

  it('a skipped or todo test with nothing failing is a warning', () => {
    const log = ' 3 pass\n 1 skip\n 0 fail\n 3 expect() calls\nRan 4 tests across 1 file. [5.00ms]';
    expect(summarizeLog(log, 0, 'bun test').level).toBe('warning');
  });

  it('vitest: the Tests line as counts, the files and the duration', () => {
    expect(summarizeLog(VITEST_PASS, 0, 'bun run test')).toMatchObject({
      level: 'success',
      text: '391 passed · 391 tests in 29 files · 1.73s',
    });
    expect(summarizeLog(VITEST_FAIL, 1, 'vitest run')).toMatchObject({
      level: 'error',
      text: '1 failed · 1 passed · 1 skipped · 3 tests in 1 file · 90ms',
    });
  });

  it('ci:check: one part per command bun echoes, script-only wrappers skipped, silent ones passed', () => {
    const r = summarizeLog(BE_CI, 0, 'bun run ci:check');
    expect(r.parts.map((p) => [p.tool, p.level])).toEqual([
      ['lint', 'success'],
      ['typecheck', 'success'],
      ['cycles', 'success'],
      ['tests', 'success'],
      ['build', 'success'],
      ['handbook-toc', 'success'],
    ]);
    expect(r.text).toBe(
      'lint ✓ · typecheck ✓ · cycles ✓ · tests 1163 pass · 0 fail · build ✓ · handbook-toc ✓',
    );
  });

  it('a step that only runs echoed commands is not a part of its own, whatever it is', () => {
    const r = summarizeLog(
      VITEST_FAIL.replace('\n RUN', '$ vitest run\n RUN'),
      1,
      "cat 'vitest-fail.log'; exit 1",
    );
    expect(r.parts.map((p) => p.tool)).toEqual(['tests']);
    expect(r.text).toBe('1 failed · 1 passed · 1 skipped · 3 tests in 1 file · 90ms');
  });

  it('a failing chain: the exit belongs to the last command when nothing else explains it', () => {
    const log =
      '$ eslint . && prettier --check .\nAll matched files use Prettier code style!\n$ tsc --noEmit\n$ bun build ./src/app.ts\nerror: Could not resolve "./x"';
    const r = summarizeLog(log, 1, 'bun run ci:check');
    expect(r.parts.map((p) => [p.tool, p.level])).toEqual([
      ['lint', 'success'],
      ['typecheck', 'success'],
      ['build', 'error'],
    ]);
    expect(r.parts[2]!.text).toBe('build exit 1');
    expect(r.level).toBe('error');
  });

  it('tsc, eslint and Prettier: their counts, eslint warnings alone a warning', () => {
    expect(
      summarizeLog(
        "c.ts(1,7): error TS2322: Type 'string' is not assignable to type 'number'.",
        2,
        'tsc --noEmit c.ts',
      ),
    ).toMatchObject({ level: 'error', text: 'typecheck 1 type error' });
    expect(summarizeLog('\nFound 3 errors in 2 files.\n', 2, 'nuxt typecheck')).toMatchObject({
      text: 'typecheck 3 type errors',
    });
    const eslintLog = (errors: number, warnings: number) =>
      `/tmp/d.js\n  1:7  warning  'unused' is assigned a value but never used  no-unused-vars\n\n✖ ${String(errors + warnings)} problems (${String(errors)} errors, ${String(warnings)} warning)`;
    expect(summarizeLog(eslintLog(1, 1), 1, 'eslint d.js')).toMatchObject({
      level: 'error',
      text: 'eslint 1 error, 1 warning',
    });
    expect(summarizeLog(eslintLog(0, 1), 0, 'eslint d.js')).toMatchObject({
      level: 'warning',
      text: 'eslint 1 warning',
    });
    expect(
      summarizeLog(
        'Checking formatting...\n[warn] e.ts\n[warn] Code style issues found in the above file. Run Prettier with --write to fix.',
        1,
        'prettier --check e.ts',
      ),
    ).toMatchObject({ level: 'error', text: 'prettier 1 file not formatted' });
  });

  it('critical: no tests found, a crash by signal (137 likely out of memory), 127', () => {
    expect(
      summarizeLog(
        'Test filter "./nothing.test.ts" had no matches in --cwd="/tmp"',
        1,
        'bun test ./nothing.test.ts',
      ),
    ).toMatchObject({ level: 'critical', text: 'no tests ran' });
    expect(
      summarizeLog('\nNo test files found, exiting with code 1\n', 1, 'vitest run').level,
    ).toBe('critical');
    const oom = summarizeLog(BUN_PASS.split('\n').slice(0, 4).join('\n'), 137, 'bun test');
    expect(oom.level).toBe('critical');
    expect(oom.text).toBe('killed by SIGKILL (exit 137, likely out of memory)');
    expect(summarizeLog('sh: vitst: command not found', 127, 'vitst run').text).toBe(
      'vitst command not found (exit 127)',
    );
  });

  it('a log with nothing to read: success on exit 0, the exit code otherwise', () => {
    expect(summarizeLog('', 0, 'bun run build:docs')).toMatchObject({
      level: 'success',
      text: 'build:docs ✓',
    });
    expect(summarizeLog('', 3, 'sh scripts/check.sh')).toMatchObject({
      level: 'error',
      text: 'check.sh exit 3',
    });
  });

  it('worst: the most severe level, success for none', () => {
    expect(worst([])).toBe('success');
    expect(worst(['warning', 'success'])).toBe('warning');
    expect(worst(['error', 'critical', 'warning'])).toBe('critical');
  });
});
