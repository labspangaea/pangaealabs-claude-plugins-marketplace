/**
 * Chain runner and log reader. `runChain` runs named steps in order, each fed the previous step's
 * output; it times each step, stops at the first throw, and returns the run record that `tw`
 * saves as `runs/<id>.json` and prints. A step that goes on may say why it did nothing (its second
 * argument, `say`: the note of its record). `extractFailures` pulls the failures out of a command's
 * log for the `run` chain (bun test, vitest, tsc, Prettier, eslint), and `summarizeLog` reads its
 * result line and level (success, warning, error, critical). Pure except for the clock and the
 * random id suffix.
 *
 *   const run = await runChain('tree', input, pipe<unknown>()
 *     .then('validate', (t) => checked(t, repos))     // throws unless the tree validates
 *     .then('render', (v) => renderAscii(v.tree)));   // v: the step before's output, typed
 *   // { id: '20261125-050301-a1b2', chain: 'tree', input, steps: [{ name, ok, ms, note? }], output, ok }
 *   extractFailures(log); // [{ kind: 'test', file: 'src/a.test.ts', line: 5, name: 'order > copyError' }]
 *   summarizeLog(log, 0, 'bun test'); // { level: 'success', text: '35 pass · 0 fail · …', parts }
 */

export interface Step {
  name: string;
  /** Gets the previous step's output (the chain's input for the first step). */
  fn: (input: unknown) => unknown;
}

/**
 * What a step that goes on says about itself, such as why it did nothing: its record's `note`. The
 * last thing it says counts.
 */
type Say = (note: string) => void;

/**
 * Runs one named step: times it and records it, ok (with what it said, if anything) or with the
 * note of its throw (rethrown).
 */
type Timed = <T>(name: string, fn: (say: Say) => T | Promise<T>) => Promise<T>;

/**
 * Steps whose types line up: each step's `fn` gets the previous step's output, typed, so no step
 * casts its input. `pipe<I>()` starts one for a chain whose input is an `I`.
 */
export class Steps<I, O> {
  private constructor(private readonly exec: (input: I, timed: Timed) => Promise<O>) {}

  static start<I>(): Steps<I, I> {
    return new Steps<I, I>((input) => Promise.resolve(input));
  }

  /**
   * This chain with step `name` after it, fed this chain's output; `say` gives the step's record a
   * note while the step goes on (a step that skips says why).
   */
  then<N>(name: string, fn: (value: O, say: Say) => N | Promise<N>): Steps<I, N> {
    return new Steps<I, N>(async (input, timed) => {
      const value = await this.exec(input, timed);
      return timed(name, (say) => fn(value, say));
    });
  }

  run(input: I, timed: Timed): Promise<O> {
    return this.exec(input, timed);
  }
}

/** A chain of typed steps for an input of type `I` (see `Steps`). */
export const pipe = <I>(): Steps<I, I> => Steps.start<I>();

interface StepRecord {
  name: string;
  ok: boolean;
  ms: number;
  /** The error message of the step that threw, or what a step that went on said (why it skipped). */
  note?: string;
}

export interface RunRecord<O = unknown> {
  /** `YYYYMMDD-HHMMSS-xxxx`: the start time in UTC, so ids sort by time, plus 4 random hex digits. */
  id: string;
  chain: string;
  input: unknown;
  /** The steps that ran; the chain stops after the first one that throws. */
  steps: StepRecord[];
  /** The last step's output, or null when a step threw. */
  output: O | null;
  ok: boolean;
}

const RANDOM_HEX_DIGITS = 4;
/** Where the seconds end in an ISO time (`2026-12-04T10:20:30.000Z`). */
const ISO_SECOND_END = 19;

/** A new run id: the start time in UTC, so ids sort by time, plus 4 random hex digits. */
export function runId(start = new Date()): string {
  const stamp = start.toISOString().slice(0, ISO_SECOND_END).replace(/[-:]/g, '').replace('T', '-');
  return `${stamp}-${crypto.randomUUID().slice(0, RANDOM_HEX_DIGITS)}`;
}

/**
 * `steps`: a list of `Step` (each `fn` gets `unknown`), or typed `Steps`. `opts.id`: the id a
 * caller already announced (`tw` writes the running record before the steps).
 */
export function runChain(
  chain: string,
  input: unknown,
  steps: readonly Step[],
  opts?: { id?: string },
): Promise<RunRecord>;
export function runChain<I, O>(
  chain: string,
  input: I,
  steps: Steps<I, O>,
  opts?: { id?: string },
): Promise<RunRecord<O>>;
export function runChain<I, O>(
  chain: string,
  input: I,
  steps: readonly Step[] | Steps<I, O>,
  opts: { id?: string } = {},
): Promise<RunRecord<O> | RunRecord> {
  const id = opts.id ?? runId();
  if (steps instanceof Steps) return runSteps(id, chain, input, steps);
  const typed = steps.reduce<Steps<I, unknown>>(
    (chained, step) => chained.then(step.name, step.fn),
    Steps.start<I>(),
  );
  return runSteps(id, chain, input, typed);
}

async function runSteps<I, O>(
  id: string,
  chain: string,
  input: I,
  steps: Steps<I, O>,
): Promise<RunRecord<O>> {
  const records: StepRecord[] = [];
  const timed: Timed = async (name, fn) => {
    const start = performance.now();
    let said: string | undefined;
    try {
      const value = await fn((note) => (said = note));
      const ms = Math.round(performance.now() - start);
      records.push({ name, ok: true, ms, ...(said === undefined ? {} : { note: said }) });
      return value;
    } catch (err) {
      const note = err instanceof Error ? err.message : String(err);
      records.push({ name, ok: false, ms: Math.round(performance.now() - start), note });
      throw err;
    }
  };
  try {
    const output = await steps.run(input, timed);
    return { id, chain, input, steps: records, output, ok: true };
  } catch {
    return { id, chain, input, steps: records, output: null, ok: false };
  }
}

/** The text without ANSI escapes (colours, cursor moves, OSC 8 links). */
export const stripAnsi = (text: string): string => Bun.stripANSI(text);

type FailureKind = 'test' | 'ts' | 'prettier' | 'eslint';

export interface Failure {
  kind: FailureKind;
  file?: string;
  line?: number;
  /** test: its full name; ts: `TSnnnn: message`; prettier: `not formatted`; eslint: `message (rule)`. */
  name: string;
}

/** bun test prints each test file's path, then the failures in it. */
const BUN_FILE = /^(\S.*\.(?:test|spec)\.[cm]?[jt]sx?):$/;
/** `(fail) describe > test [1.23ms]`. */
const BUN_RESULT = /^\((pass|fail|skip|todo)\) (.+?)(?: \[[\d.]+m?s\])?$/;
/** A stack frame: `at fn (/abs/path/file.ts:12:5)` or `at /abs/path/file.ts:12:5`. */
const STACK_FRAME = /^\s+at .*?\(?((?:[A-Za-z]:)?[^\s():]+):(\d+):\d+\)?$/;
/** `src/a.ts(12,5): error TS2322: …` (tsc without --pretty). */
const TSC_PLAIN = /^(.+?)\((\d+),\d+\): error (TS\d+): (.*)$/;
/** `src/a.ts:12:5 - error TS2322: …` (tsc --pretty, colours stripped). */
const TSC_PRETTY = /^(.+?):(\d+):\d+ - error (TS\d+): (.*)$/;
const PRETTIER_WARN = /^\[warn\] (.+)$/;
/** Prettier's last line: "Code style issues found in 2 files. …" / "… in the above file. …". */
const PRETTIER_SUMMARY = 'Code style issues ';
const PRETTIER_NAME = 'not formatted';
/** eslint stylish, under a file path line: `  12:5  error  message  rule` (no rule on parse errors). */
const ESLINT_ERROR = /^\s+(\d+):\d+\s+error\s+(.+?)(?:\s{2,}(\S+))?\s*$/;
/** vitest's failed tests: ` FAIL  file > suite > test`, or ` FAIL  file [ file ]` for a file that failed to load. */
const VITEST_FAIL = /^ FAIL {2}(\S+?)(?: > (.+?)| \[ .+ \])?$/;
/** Where the vitest failure above points: ` ❯ file:line:col`. */
const VITEST_AT = /^ ❯ (.+?):(\d+):\d+$/;

/** The failures in a command log, in log order (warnings are left out). ANSI escapes are stripped first. */
export function extractFailures(log: string): Failure[] {
  const failures: Failure[] = [];
  let testFile: string | undefined;
  let testLine: number | undefined;
  /** The last line that starts at column 0: eslint's file path when an eslint error follows. */
  let topLine: string | undefined;
  /** A vitest failure still waiting for its ` ❯ file:line:col`. */
  let vitest: Failure | undefined;
  for (const line of stripAnsi(log).split(/\r?\n/)) {
    let m: RegExpExecArray | null;
    if ((m = VITEST_FAIL.exec(line))) {
      const file = m[1] ?? '';
      vitest = { kind: 'test', file, name: m[2] ?? file };
      failures.push(vitest);
    } else if ((m = VITEST_AT.exec(line))) {
      const path = m[1] ?? '';
      if (vitest?.file && (path === vitest.file || path.endsWith(`/${vitest.file}`)))
        vitest.line = Number(m[2]);
      vitest = undefined;
    } else if ((m = BUN_FILE.exec(line))) {
      testFile = m[1];
      testLine = undefined;
    } else if ((m = BUN_RESULT.exec(line))) {
      if (m[1] === 'fail') {
        failures.push({
          kind: 'test',
          ...(testFile ? { file: testFile } : {}),
          ...(testLine ? { line: testLine } : {}),
          name: m[2] ?? '',
        });
      }
      testLine = undefined;
    } else if ((m = STACK_FRAME.exec(line))) {
      // The innermost frame in the test file is the line that failed.
      const path = m[1] ?? '';
      if (
        testFile &&
        testLine === undefined &&
        (path === testFile || path.endsWith(`/${testFile}`))
      )
        testLine = Number(m[2]);
    } else if ((m = TSC_PLAIN.exec(line) ?? TSC_PRETTY.exec(line))) {
      failures.push({
        kind: 'ts',
        file: m[1] ?? '',
        line: Number(m[2]),
        name: `${m[3] ?? ''}: ${m[4] ?? ''}`,
      });
    } else if ((m = PRETTIER_WARN.exec(line))) {
      const path = m[1] ?? '';
      if (!path.startsWith(PRETTIER_SUMMARY))
        failures.push({ kind: 'prettier', file: path, name: PRETTIER_NAME });
    } else if ((m = ESLINT_ERROR.exec(line))) {
      const name = m[3] ? `${m[2] ?? ''} (${m[3]})` : (m[2] ?? '');
      failures.push({
        kind: 'eslint',
        ...(topLine ? { file: topLine } : {}),
        line: Number(m[1]),
        name,
      });
    }
    if (/^\S/.test(line)) topLine = line.trim();
  }
  return failures;
}

// ---- the result line ------------------------------------------------------------------------

/**
 * How a run went, worst last. success: exit 0, nothing flagged. warning: exit 0 with lint
 * warnings or skipped/todo tests. error: a normal failure (tests, types, lint, format, build).
 * critical: it didn't run or didn't finish (a signal, exit 126/127, no tests found, an error
 * outside any test).
 */
export const LEVEL = {
  SUCCESS: 'success',
  WARNING: 'warning',
  ERROR: 'error',
  CRITICAL: 'critical',
} as const;
export type Level = (typeof LEVEL)[keyof typeof LEVEL];
const LEVELS: readonly Level[] = [LEVEL.SUCCESS, LEVEL.WARNING, LEVEL.ERROR, LEVEL.CRITICAL];
export const worst = (levels: readonly Level[]): Level =>
  LEVELS[Math.max(0, ...levels.map((l) => LEVELS.indexOf(l)))] ?? 'success';

interface ResultPart {
  /** What ran, named from its command: tests, lint, typecheck, cycles, build, … */
  tool: string;
  level: Level;
  /** `tests 35 pass · 0 fail · …`, `lint ✓`, `typecheck 3 errors`. */
  text: string;
}

/** A run's result: one part per command it ran (in log order), the worst level, and one line. */
export interface Result {
  level: Level;
  text: string;
  parts: ResultPart[];
}

/** `$ cmd`: what bun and npm print before each script they run. */
const ECHO = /^\$ (.+)$/;
/** A command that only runs package scripts, so its output is theirs (`bun run ci:check`). */
const WRAPPER =
  /^(?:(?:(?:bun|npm|pnpm|yarn) run [\w:.-]+|(?:npm|pnpm|yarn) test)(?:\s*&&\s*|\s*$))+$/;
const TOOLS: readonly (readonly [RegExp, string])[] = [
  [/\beslint\b[\s\S]*\bprettier\b|\bprettier\b[\s\S]*\beslint\b/, 'lint'],
  [/\beslint\b/, 'eslint'],
  [/\bprettier\b/, 'prettier'],
  [/\bnuxt typecheck\b|\bvue-tsc\b|\btsc\b/, 'typecheck'],
  [/\bmadge\b/, 'cycles'],
  [/\bvitest\b|\bbun test\b|\brun-tests\b|\bjest\b/, 'tests'],
  [/\b(?:bun|nuxt|nuxi|vite|next) build\b/, 'build'],
];
const RUNNER = /^(?:bun|bunx|npx|node|sh|run|-.*)$/;
/** The details a tests part drops in a several-part line: calls, totals and times. */
const TEST_EXTRAS = /expect\(\) calls$|^Ran |^\d+(?:\.\d+)?m?s$|^\d+ tests? in \d+ files?$/;
/** bun test's summary lines. */
const BUN_COUNT = /^ (\d+) (pass|fail|skip|todo)$/;
const BUN_EXPECT = /^ (\d+) expect\(\) calls$/;
const BUN_RAN = /^Ran (\d+ tests? across \d+ files?)\. \[([\d.]+m?s)\]$/;
/** vitest's summary block. */
const VITEST_FILES = /^\s*Test Files\s{2,}(.+?)\s*$/;
const VITEST_TESTS = /^\s*Tests\s{2,}(.+?)\s*$/;
const VITEST_DURATION = /^\s*Duration\s{2,}(\S+)/;
const VITEST_ERRORS = /^\s*Errors\s{2,}(\d+) errors?/;
const ESLINT_SUMMARY = /^✖ \d+ problems? \((\d+) errors?, (\d+) warnings?\)/;
const PRETTIER_ISSUES = /Code style issues found in (?:(\d+) files|the above file)/;
const TSC_FOUND = /^Found (\d+) errors?\b/;
const MADGE_FOUND = /✖ Found (\d+) circular dependenc/;
const NO_TESTS = /had no matches|No tests found|No test files found/;
const UNHANDLED = /^# Unhandled error|Unhandled Errors|Unhandled Rejection/;
/**
 * The shell's exits for a command that never ran (126 found but not executable, 127 not found),
 * and the base of one killed by a signal (128 + the signal's number).
 */
const SHELL_EXIT = { NOT_EXECUTABLE: 126, NOT_FOUND: 127, SIGNAL_BASE: 128 } as const;
/** The signal the kernel's out-of-memory killer sends. */
const SIGKILL = 9;
const SIGNAL_NAMES: Readonly<Record<number, string>> = {
  1: 'SIGHUP',
  2: 'SIGINT',
  6: 'SIGABRT',
  9: 'SIGKILL',
  11: 'SIGSEGV',
  15: 'SIGTERM',
};

/** The tool a command names (`vitest run` → `tests`), undefined for one it doesn't. */
const namedTool = (cmd: string): string | undefined => TOOLS.find(([re]) => re.test(cmd))?.[1];

/** The command's script or program: `bun scripts/handbook-toc.ts --check` → `handbook-toc`. */
function programOf(cmd: string): string {
  const word = cmd.split(/\s+/).find((w) => w && !RUNNER.test(w)) ?? '';
  return (word.split('/').pop() ?? '').replace(/\.[cm]?[jt]sx?$/, '') || 'step';
}

const plural = (n: number, one: string) => `${String(n)} ${one}${n === 1 ? '' : 's'}`;

interface Read {
  tool: string;
  level: Level;
  details: string[];
}

/**
 * One command's output → its tool, level and details, from the tools' summary lines. The tool is
 * the one the command names, else the one its output shows (`lint` for two), else its program.
 */
function readPart(cmd: string, lines: readonly string[]): Read {
  const shown = new Set<string>();
  const counts: Record<string, number> = {};
  let expectCalls: number | undefined;
  let ran: string | undefined;
  let took: string | undefined;
  let vFiles: string | undefined;
  let vTests: string | undefined;
  let eslint: [number, number] | undefined;
  let prettier: number | undefined;
  let tsLines = 0;
  let tsFound: number | undefined;
  let cycles: number | undefined;
  let noTests = false;
  let unhandled = false;
  for (const line of lines) {
    let m: RegExpExecArray | null;
    if ((m = BUN_COUNT.exec(line))) counts[m[2] ?? ''] = Number(m[1]);
    else if ((m = BUN_EXPECT.exec(line))) expectCalls = Number(m[1]);
    else if ((m = BUN_RAN.exec(line))) [ran, took] = [m[1], m[2]];
    else if ((m = VITEST_FILES.exec(line))) vFiles = m[1];
    else if ((m = VITEST_TESTS.exec(line))) vTests = m[1];
    else if ((m = VITEST_DURATION.exec(line))) took = m[1];
    else if ((m = VITEST_ERRORS.exec(line))) unhandled = Number(m[1]) > 0;
    else if ((m = ESLINT_SUMMARY.exec(line))) eslint = [Number(m[1]), Number(m[2])];
    else if ((m = PRETTIER_ISSUES.exec(line))) prettier = m[1] ? Number(m[1]) : 1;
    else if ((m = TSC_FOUND.exec(line))) tsFound = Number(m[1]);
    else if ((m = MADGE_FOUND.exec(line))) cycles = Number(m[1]);
    else if (TSC_PLAIN.test(line) || TSC_PRETTY.test(line)) tsLines++;
    if (NO_TESTS.test(line)) noTests = true;
    if (UNHANDLED.test(line)) unhandled = true;
  }
  const levels: Level[] = [];
  const details: string[] = [];
  const pass = counts.pass;
  const fail = counts.fail ?? 0;
  if (pass !== undefined || ran || vTests || noTests || unhandled) shown.add('tests');
  if (eslint) shown.add('eslint');
  if (prettier !== undefined) shown.add('prettier');
  if (tsFound ?? tsLines) shown.add('typecheck');
  if (cycles) shown.add('cycles');
  const tool =
    namedTool(cmd) ??
    (shown.size === 1
      ? [...shown][0]
      : shown.size > 1 && !shown.has('tests')
        ? 'lint'
        : undefined) ??
    programOf(cmd);
  if (pass !== undefined || ran) {
    details.push(`${String(pass ?? 0)} pass`, `${String(fail)} fail`);
    if (counts.skip) details.push(`${String(counts.skip)} skip`);
    if (counts.todo) details.push(`${String(counts.todo)} todo`);
    if (expectCalls !== undefined) details.push(`${String(expectCalls)} expect() calls`);
    if (ran) details.push(`Ran ${ran}`);
    if (took) details.push(took);
    if (fail) levels.push('error');
    if (counts.skip || counts.todo) levels.push('warning');
  } else if (vTests) {
    const tests = vTests;
    const n = (word: string) => Number(new RegExp(`(\\d+) ${word}`).exec(tests)?.[1] ?? 0);
    details.push(...tests.replace(/\s*\(\d+\)$/, '').split(/\s*\|\s*/));
    const total = /\((\d+)\)$/.exec(tests)?.[1];
    const files = /\((\d+)\)$/.exec(vFiles ?? '')?.[1];
    if (total)
      details.push(
        `${plural(Number(total), 'test')}${files ? ` in ${plural(Number(files), 'file')}` : ''}`,
      );
    if (took) details.push(took);
    if (n('failed')) levels.push('error');
    if (n('skipped') || n('todo')) levels.push('warning');
  }
  if (eslint) {
    const [errors, warnings] = eslint;
    details.push(
      errors
        ? `${plural(errors, 'error')}, ${plural(warnings, 'warning')}`
        : plural(warnings, 'warning'),
    );
    if (errors) levels.push('error');
    else if (warnings) levels.push('warning');
  }
  if (prettier !== undefined) {
    details.push(`${plural(prettier, 'file')} not formatted`);
    levels.push('error');
  }
  const tsErrors = tsFound ?? tsLines;
  if (tsErrors) {
    details.push(plural(tsErrors, 'type error'));
    levels.push('error');
  }
  if (cycles) {
    details.push(plural(cycles, 'circular dependency').replace(/ys$/, 'ies'));
    levels.push('error');
  }
  if (noTests) {
    details.push('no tests ran');
    levels.push('critical');
  }
  if (unhandled) {
    details.push('an error outside any test');
    levels.push('critical');
  }
  return { tool, level: worst(levels), details };
}

/** Why a command that exited `exit` (126, 127 or a signal) didn't finish; undefined otherwise. */
function crash(exit: number): string | undefined {
  if (exit === SHELL_EXIT.NOT_FOUND) return 'command not found (exit 127)';
  if (exit === SHELL_EXIT.NOT_EXECUTABLE) return 'not executable (exit 126)';
  if (exit < SHELL_EXIT.SIGNAL_BASE) return undefined;
  const signal = exit - SHELL_EXIT.SIGNAL_BASE;
  const name = SIGNAL_NAMES[signal] ?? `signal ${String(signal)}`;
  return `killed by ${name} (exit ${String(exit)}${signal === SIGKILL ? ', likely out of memory' : ''})`;
}

/**
 * The result line of a command log: one part per command it ran (`$ cmd` lines split a
 * `bun run ci:check` into lint, typecheck, tests, build …; a log without them is one part for
 * `cmd`), each read from its tool's summary lines. A command that only runs scripts is skipped
 * and a silent one passed. A non-zero `exit` that no part explains is the last part's (`&&`
 * chains stop there); a crash (a signal, 126, 127) always is, and is critical. The level is the
 * worst part's. ANSI escapes are stripped first.
 */
export function summarizeLog(log: string, exit: number, cmd = ''): Result {
  const segments: { cmd: string; lines: string[] }[] = [{ cmd, lines: [] }];
  for (const line of stripAnsi(log).split(/\r?\n/)) {
    const m = ECHO.exec(line);
    if (m?.[1]) segments.push({ cmd: m[1], lines: [] });
    else segments[segments.length - 1]?.lines.push(line);
  }
  // The step's own command is only a part when it printed something itself or ran nothing that
  // echoes: otherwise it is the parent of the commands after it. A nested script-only command
  // (`$ bun run lint && …`) is skipped the same way.
  const kept = segments.filter(
    (seg, i) =>
      seg.lines.some((l) => l.trim()) ||
      (i === 0 ? segments.length === 1 : seg.cmd && !WRAPPER.test(seg.cmd.trim())),
  );
  if (!kept.length) kept.push({ cmd, lines: [] });
  const read = kept.map((seg) => readPart(seg.cmd, seg.lines));
  const last = read[read.length - 1];
  const crashed = crash(exit);
  if (last && crashed) {
    last.details.push(crashed);
    last.level = 'critical';
  } else if (
    last &&
    exit !== 0 &&
    !read.some((p) => p.level === LEVEL.ERROR || p.level === LEVEL.CRITICAL)
  ) {
    last.details.push(`exit ${String(exit)}`);
    last.level = 'error';
  }
  const parts: ResultPart[] = read.map((p) => ({
    tool: p.tool,
    level: p.level,
    text: `${p.tool} ${p.details.length ? p.details.join(' · ') : '✓'}`,
  }));
  const only = read.length === 1 ? read[0] : undefined;
  // One tests part reads as bun or vitest print it; among several, tests keep only their counts
  // (and any crash), so `ci:check` stays one line.
  const text =
    only?.tool === 'tests' && only.details.length
      ? only.details.join(' · ')
      : read
          .map((p, i) =>
            p.tool === 'tests' && !only && p.details.length
              ? `tests ${p.details.filter((d) => !TEST_EXTRAS.test(d)).join(' · ')}`
              : (parts[i]?.text ?? ''),
          )
          .join(' · ');
  return { level: worst(read.map((p) => p.level)), text, parts };
}
