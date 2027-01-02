/**
 * How the agent part runs what `tw red` checks: the plan's test files on the old and the new code, one
 * result for each test. The app makes the plan from git and gives the verdict (shared/red.ts).
 *
 * Both run in a temporary copy, so exactly the commit is tested, and nothing in the user's checkout or
 * its .git changes. What isn't in git (`.env`, generated code) is not there either, but for the
 * packages in node_modules.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { AppError } from './appclient';
import { FORWARDED, isBegun, message, notBegun, reporter, wholeLines, type Work } from './runner';
import { arrayOf, field, isNumber, isShape, isString, opt, orNull } from '../shared/narrow';
import {
  MAX_RED_CHARS,
  RUNNER,
  isRedPlan,
  type RedEnd,
  type RedFile,
  type RedPlan,
  type RedRan,
  type RedResult,
  type Runner,
} from '../shared/red';
import { MS_PER_MINUTE, MS_PER_SECOND } from '../shared/wire';

type Env = Record<string, string | undefined>;

// ---- the programs ---------------------------------------------------------------------------

/** One test file may take so long: a test that never ends has to stop some time. */
const FILE_MINUTES = 5;
/** How long a program has to stop by itself, and what it left behind may hold its output. */
const STOP_MS = MS_PER_SECOND;
const LEFT_MS = 5000;
/** What would send git, here or in a test, to another repo than the folder's: a git hook sets them. */
const NO_REPO_ENV = Object.fromEntries(
  ['DIR', 'WORK_TREE', 'INDEX_FILE', 'PREFIX', 'COMMON_DIR', 'NAMESPACE']
    .concat('OBJECT_DIRECTORY', 'ALTERNATE_OBJECT_DIRECTORIES')
    .map((name) => [`GIT_${name}`, undefined]),
);

interface Start {
  cwd: string;
  /** Hears its output as it comes, stderr's too unless that goes to the file `err`. */
  out: { take: (text: string) => void; end: () => void };
  err?: string;
  ms?: number;
  stdin?: string;
  env?: Env;
}
interface Ended {
  exit: number;
  /** It was stopped at its time limit. */
  late: boolean;
}
type Run = (cmd: readonly string[], start: Start) => Promise<Ended>;

/**
 * Runs programs one after another, each in a process group of its own that ends with it. A signal to
 * this process stops the one that runs, and `run` throws from then on. ponytail: a child that leaves
 * the group (`setsid`) lives on, as in runner.ts.
 */
function programs(env: Env): { run: Run; close: () => void } {
  let stop: ((signal?: NodeJS.Signals) => void) | undefined;
  let stopped: NodeJS.Signals | undefined;
  const onSignal = (signal: NodeJS.Signals) => {
    stopped ??= signal;
    stop?.();
  };
  for (const signal of FORWARDED) process.on(signal, onSignal);
  const mayRun = () => {
    if (stopped) throw new Error(`stopped by ${stopped}`);
  };
  const run: Run = async (cmd, { cwd, out, err, ms, stdin, env: own }) => {
    mayRun();
    // One pipe for both outputs keeps the order of writes.
    const script = err === undefined ? 'exec "$@" 2>&1' : 'exec "$@"';
    const proc = Bun.spawn(['sh', '-c', script, 'sh', ...cmd], {
      cwd,
      env: { ...env, ...NO_REPO_ENV, NO_COLOR: '1', FORCE_COLOR: undefined, PWD: cwd, ...own },
      stdin: stdin === undefined ? 'ignore' : Buffer.from(stdin),
      stdout: 'pipe',
      stderr: err === undefined ? 'ignore' : Bun.file(err),
      detached: true,
    });
    const signalGroup = (signal: NodeJS.Signals) => {
      try {
        process.kill(-proc.pid, signal);
      } catch {
        // The group has already gone.
      }
    };
    const timers: Timer[] = [];
    stop = () => {
      signalGroup('SIGTERM');
      timers.push(setTimeout(signalGroup, STOP_MS, 'SIGKILL'));
    };
    let late = false;
    if (ms !== undefined)
      timers.push(
        setTimeout(() => {
          late = true;
          stop?.();
        }, ms),
      );
    const pipe = proc.stdout.getReader();
    void proc.exited.then(() => {
      signalGroup('SIGKILL');
      // One that left the group keeps the pipe open: stop reading.
      timers.push(setTimeout(() => void pipe.cancel(), LEFT_MS));
    });
    try {
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await pipe.read();
        if (done) break;
        out.take(decoder.decode(value, { stream: true }));
      }
      out.end();
      await proc.exited;
    } finally {
      stop = undefined;
      for (const timer of timers) clearTimeout(timer);
    }
    mayRun();
    return { exit: await proc.exited, late };
  };
  const close = () => {
    for (const signal of FORWARDED) process.off(signal, onSignal);
  };
  return { run, close };
}

// ---- the copies -----------------------------------------------------------------------------

const PACKAGE = 'package.json';
const NODE_MODULES = 'node_modules';
const isFolder = (path: string) => existsSync(join(path, '.'));

/** git in `cwd`; its output, cut at each NUL. */
async function gitList(run: Run, cwd: string, args: string[], stdin?: string): Promise<string[]> {
  let said = '';
  const out = { take: (text: string) => void (said += text), end: () => undefined };
  const err = `${cwd}.err`;
  const env = { GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1' };
  const { exit } = await run(['git', '-c', 'core.hooksPath=/dev/null', ...args], {
    ...{ cwd, env, out, err },
    ...(stdin === undefined ? {} : { stdin }),
  });
  if (exit !== 0) throw new Error(`git ${args[0] ?? ''}: ${readFileSync(err, 'utf8').trim()}`);
  return said.split('\0').slice(0, -1);
}
const PATHS = ['--pathspec-from-file=-', '--pathspec-file-nul'];

/** A copy of the repo at `checkout` in `dir`, at `commit`; the files in it. */
async function copyOf(run: Run, checkout: string, dir: string, commit: string): Promise<string[]> {
  // Its objects are read from the checkout's .git, and nothing is written there, as `worktree` would.
  const clone = ['clone', '-q', '--shared', '--no-checkout', '--template=', '--', checkout, dir];
  mkdirSync(dir);
  await gitList(run, dir, clone);
  await gitList(run, dir, ['checkout', '-q', '--detach', commit]);
  await gitList(run, dir, ['remote', 'remove', 'origin']);
  return gitList(run, dir, ['ls-files', '-z']);
}

/** Gives the old code in `dir` the files of `carry` as `commit` has them; one not in `there` goes. */
async function layOver(
  run: Run,
  dir: string,
  { carry, commit }: RedPlan,
  there: ReadonlySet<string>,
) {
  const [kept, gone] = [carry.filter((p) => there.has(p)), carry.filter((p) => !there.has(p))];
  const list = (paths: string[]) => paths.map((path) => `${path}\0`).join('');
  if (gone.length)
    await gitList(run, dir, ['rm', '-rfq', '--ignore-unmatch', ...PATHS], list(gone));
  if (kept.length) await gitList(run, dir, ['checkout', '-q', commit, ...PATHS], list(kept));
}

/**
 * Links what is installed in the checkout's folder `at` into the copy's: a real folder with one link for
 * each package. A package of the repo itself becomes the copy's own; with the whole folder linked, the
 * old code would load the new code of it.
 */
function linkModules(checkout: string, copy: string, at: string): void {
  const from = join(checkout, at, NODE_MODULES);
  const to = join(copy, at, NODE_MODULES);
  // Some have it in git.
  if (!isFolder(from) || existsSync(to)) return;
  // In a worktree the folder may itself be a link to the one of another checkout.
  const home = join(realpathSync(from), relative(from, checkout));
  const link = (name: string) => {
    const path = join(from, name);
    if (!existsSync(path)) return;
    const real = realpathSync(path);
    const inRepo = relative(home, real);
    const isOwn =
      !inRepo.startsWith('..') && !isAbsolute(inRepo) && !inRepo.split(sep).includes(NODE_MODULES);
    symlinkSync(isOwn ? join(copy, inRepo) : real, join(to, name));
  };
  mkdirSync(to);
  for (const name of readdirSync(from)) {
    if (name.startsWith('@') || name === '.bin') {
      mkdirSync(join(to, name));
      for (const inner of readdirSync(join(from, name))) link(join(name, inner));
      // The rest with a dot are caches, which a test would write to.
    } else if (!name.startsWith('.')) link(name);
  }
}

// ---- what a test said -----------------------------------------------------------------------

/** `text` in one line that fits a report, with the paths as the repo has them. */
const clean = (text: string, root: string) =>
  Bun.stripANSI(text)
    .replaceAll(`${root}/`, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\s\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, MAX_RED_CHARS)
    .toWellFormed();
const lineOf = (text: string) => text.split('\n').find((line) => line.trim()) ?? '';

/** An expectation that is not met, as the three JS runners and node's assert say it. */
const NOT_MET =
  /^(?:\w*AssertionError|UnreachableError)\b|^(?:[Ee]rror: )?(?:expect(?:\(|\.)|assert(?:\(|\.)|Snapshot `|expected number of assertions)/;
const ERROR = /^\s*(?:\w*Error|error|fatal|panic)\b.*?: /;

/** Keeps the first line of an output that names an error, else its first line, for a run without a report. */
function firstSaid() {
  let first = '';
  let error = '';
  return {
    line: (text: string) => {
      // A runner's own first line, and the title before a message.
      if (/^\s*(?:$|bun test v|RUN |FAIL |●(?! +process\.exit))/.test(text)) return;
      first ||= text;
      if (!error && ERROR.test(text)) error = text;
    },
    said: () => (error || first).replace(/^\s*● +/, ''),
  };
}

interface At {
  /** The copy. */
  root: string;
  file: RedFile;
  /** An empty folder for the runner's own files. */
  out: string;
  /** Runs a program in the file's folder; it has until the time limit. */
  run: (cmd: readonly string[], line: (text: string) => void) => Promise<Ended>;
}
type Ran = Omit<RedRan, 'path'>;

const noReport = (said: string, exit: number): Ran => ({
  tests: [],
  broken: said || `no report, and exit ${String(exit)}`,
});

// ---- Bun ------------------------------------------------------------------------------------

interface Failure {
  said: string;
  expected: boolean;
}
const NO_FAILURE: Readonly<Failure> = { said: '', expected: false };
/**
 * Reads the failures from Bun's log: its XML calls each one an AssertionError, and leaves out a file that
 * does not load. Each is printed before its `(fail)` line: the code up to a `^`, then the error.
 */
function bunLog() {
  const failures = new Map<string, Failure[]>();
  let now: (Failure & { framed: boolean }) | undefined;
  let last: Failure | undefined;
  /** What failed outside the tests. */
  let outside: string | undefined;
  let isOutside = false;
  const line = (text: string) => {
    const end = /^\((pass|fail|skip|todo)\) (.*?)(?: \[[\d.]+m?s\])?$/.exec(text);
    if (end) {
      const [, how, name = ''] = end;
      last = now ?? { ...NO_FAILURE };
      if (how === 'fail') failures.set(name, [...(failures.get(name) ?? []), last]);
      now = undefined;
    } else if (text.startsWith('# Unhandled error between tests')) {
      isOutside = true;
      now = undefined;
    } else if (/^\s*\^$/.test(text)) {
      // What came before it was printed by the test; a second one is the error's cause.
      if (!now?.framed) now = { ...NO_FAILURE, framed: true };
    } else if (/^ +\^ this test timed out/.test(text)) {
      if (last) last.said ||= text.replace(/^ +\^ /, '');
    } else if (!now?.said && ERROR.test(text)) {
      now = { framed: false, ...now, said: text, expected: NOT_MET.test(text) };
      if (isOutside) outside ??= text;
      // With words of its own, an expectation says only here that it is one.
    } else if (now && /^(?:- )?Expected\b/.test(text)) now.expected = true;
  };
  return {
    line,
    outside: () => outside,
    failure: (name: string) => failures.get(name)?.shift() ?? NO_FAILURE,
  };
}

const unescapeXml = (text: string) =>
  text
    .replace(/&#(x?)([\da-f]+);/gi, (_, hex: string, n: string) =>
      String.fromCodePoint(Number(hex ? `0x${n}` : n)),
    )
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
/** Each test of Bun's XML, in order, with the names of its `describe`s. */
function bunTests(xml: string) {
  const tests: { name: string; line: number | undefined; state: RedResult['state'] }[] = [];
  const suites: string[] = [];
  for (const [, close, tag, attributes = ''] of xml.matchAll(
    /<(\/?)(testsuite|testcase|failure|skipped)\b([^>]*)>/g,
  )) {
    const name = unescapeXml(/ name="([^"]*)"/.exec(attributes)?.[1] ?? '');
    const last = tests.at(-1);
    if (close) {
      if (tag === 'testsuite') suites.pop();
    } else if (tag === 'testsuite') {
      if (!attributes.endsWith('/')) suites.push(name);
    } else if (tag === 'testcase') {
      const line = / line="(\d+)"/.exec(attributes)?.[1];
      // The first suite is the file.
      const full = [...suites.slice(1), name].join(' > ');
      tests.push({ name: full, line: line === undefined ? line : Number(line), state: 'pass' });
    } else if (last) last.state = tag === 'failure' ? 'fail' : 'skip';
  }
  return tests;
}
/** How Bun names a hook that failed: the tests it was for are in no report. */
const HOOK = /(?:^| > )\(unnamed\)$/;

async function runBun({ file, out, run }: At): Promise<Ran> {
  const report = join(out, 'bun.xml');
  const path = `./${relative(file.cwd, file.path)}`;
  const log = bunLog();
  const first = firstSaid();
  const { exit } = await run(
    [process.execPath, 'test', path, '--reporter=junit', `--reporter-outfile=${report}`],
    (text) => {
      log.line(text);
      first.line(text);
    },
  );
  if (!existsSync(report)) return noReport(log.outside() ?? (exit ? first.said() : ''), exit);
  let broken = log.outside();
  const tests = bunTests(readFileSync(report, 'utf8')).flatMap(({ name, line, state }) => {
    const { said, expected } = state === 'fail' ? log.failure(name) : NO_FAILURE;
    if (HOOK.test(name)) {
      broken ??= said;
      return [];
    }
    return [{ name, line, state, said, ...(expected ? { expected } : {}) }];
  });
  return { tests, ...(broken === undefined ? {} : { broken }) };
}

// ---- Vitest and Jest ------------------------------------------------------------------------

interface JsonTest {
  ancestorTitles: string[];
  title: string;
  status: string;
  location?: { line: number } | null | undefined;
  failureMessages?: string[] | null | undefined;
}
interface JsonReport {
  testResults: { name: string; message: string; assertionResults: JsonTest[] }[];
}
/** What both write; Vitest's is made after Jest's. */
const isJsonReport = isShape<JsonReport>({
  testResults: arrayOf(
    isShape({
      name: isString,
      message: isString,
      assertionResults: arrayOf(
        isShape<JsonTest>({
          ancestorTitles: arrayOf(isString),
          title: isString,
          status: isString,
          location: opt(orNull(isShape({ line: isNumber }))),
          failureMessages: opt(orNull(arrayOf(isString))),
        }),
      ),
    }),
  ),
});
const STATES: Readonly<Record<string, RedResult['state']>> = { passed: 'pass', failed: 'fail' };

/** The nearest installed `name`, from the file's folder up to the copy's own. */
function installed(name: string, { root, file }: At): string | undefined {
  for (let at = file.cwd; ; at = dirname(at)) {
    const path = join(root, at, NODE_MODULES, '.bin', name);
    if (existsSync(path)) return path;
    if (at === '' || at === '.') return undefined;
  }
}

/** Runs `name`, Vitest or Jest, with `args`; `outside` reads an error outside the tests from its log. */
async function runJson(
  at: At,
  name: string,
  args: (report: string, path: string) => string[],
  outside?: { line: (text: string) => void; said: () => string | undefined },
): Promise<Ran> {
  const bin = installed(name, at);
  if (bin === undefined)
    return { tests: [], broken: `${name} is not installed: no ${NODE_MODULES}/.bin/${name}` };
  const report = join(at.out, 'report.json');
  const path = join(at.root, at.file.path);
  const first = firstSaid();
  const { exit } = await at.run([bin, ...args(report, path)], (text) => {
    first.line(text);
    outside?.line(text);
  });
  if (!existsSync(report)) return noReport(first.said(), exit);
  const json: unknown = JSON.parse(readFileSync(report, 'utf8'));
  if (!isJsonReport(json)) return noReport('a report that tw does not know', exit);
  // Once for each of Vitest's projects.
  const mine = json.testResults.filter((file) => file.name === path);
  if (!mine.length) return noReport(first.said(), exit);
  const tests = mine.flatMap((file) =>
    file.assertionResults.map((test): RedResult => {
      const said = lineOf(test.failureMessages?.[0] ?? '');
      return {
        name: [...test.ancestorTitles, test.title].join(' > '),
        line: test.location?.line,
        state: STATES[test.status] ?? 'skip',
        said,
        ...(NOT_MET.test(said) ? { expected: true } : {}),
      };
    }),
  );
  // Of a file with results its message only repeats them.
  const unloaded = mine.find((file) => file.message && !file.assertionResults.length)?.message;
  const broken = unloaded?.replace(/^\s*●.*\n/, '') ?? (exit ? outside?.said() : undefined);
  return { tests, ...(broken === undefined ? {} : { broken: lineOf(broken) }) };
}

/** Vitest's report has no hook that failed, nor an error no test waited for: both are in its log. */
function vitestLog(path: string) {
  const file = basename(path);
  let isSuites = false;
  let isMine = false;
  let said: string | undefined;
  return {
    line: (text: string) => {
      const part = /^⎯+ (Failed Suites|Failed Tests|Unhandled Error)/.exec(text)?.[1];
      if (part !== undefined) {
        isSuites = part === 'Failed Suites';
        isMine = part === 'Unhandled Error';
        // It also ran each file whose name begins with this one's.
      } else if (isSuites && text.startsWith(' FAIL '))
        isMine = [' ', ':'].some((end) => text.includes(file + end));
      else if (isMine && ERROR.test(text)) said ??= text;
    },
    said: () => said,
  };
}
const runVitest = (at: At) =>
  runJson(
    at,
    'vitest',
    (report, path) => [
      ...['run', path, '--includeTaskLocation'],
      ...['--reporter=default', '--reporter=json', `--outputFile.json=${report}`],
    ],
    vitestLog(at.file.path),
  );
const runJest = (at: At) =>
  runJson(at, 'jest', (report, path) => [
    ...['--runTestsByPath', path, '--testLocationInResults'],
    ...['--json', `--outputFile=${report}`],
    // Nothing of the copy stays: its cache goes with it, and no file watcher hears of it.
    ...[`--cacheDirectory=${join(at.out, 'cache')}`, '--no-watchman'],
  ]);

// ---- Go -------------------------------------------------------------------------------------

/** What `go test -json` says of one test, line by line, until how it ended. */
interface GoTest {
  state?: RedResult['state'];
  /** The first line it printed, and the last with its place in a file: where it failed. */
  first?: string;
  placed?: string;
  /** Testify's: its first line has the place alone. */
  error?: string;
  /** A panic, or an error of the compiler. */
  fatal?: string;
  /** It said itself how it ended; go calls one that was stopped a failure too. */
  ended?: true;
}
const goSaid = ({ first, placed, error, fatal }: GoTest) =>
  fatal ?? (placed?.endsWith(':') && error ? `${placed} ${error}` : (placed ?? first));

function goLog() {
  const tests = new Map<string, GoTest>();
  const build = firstSaid();
  let isBuild = false;
  /** Outside each test. */
  const whole: GoTest = {};
  const hear = (test: GoTest, output: string) => {
    const text = output.trim();
    if (text.startsWith('--- ')) test.ended = true;
    if (!text || /^(?:===|---) |^(?:PASS|FAIL|ok)\b/.test(text)) return;
    test.first ??= text;
    if (/^\S+\.go:\d+:/.test(text)) test.placed = text;
    if (output.startsWith('panic: ')) test.fatal ??= text;
    test.error ??= /^Error:\s+(.+)$/.exec(text)?.[1];
  };
  const line = (text: string) => {
    let event: unknown;
    try {
      event = text.startsWith('{') ? JSON.parse(text) : undefined;
    } catch {
      // A line of the test's own.
    }
    const action = field(event, 'Action');
    const output = field(event, 'Output');
    if (action === undefined || action === 'build-output') {
      const said = (isString(output) ? output : text).trim();
      if (/^\S+\.go:\d+:\d+: /.test(said) && !isBuild) {
        isBuild = true;
        whole.fatal = said.replace(/^\.\//, '');
      } else if (!said.startsWith('#')) build.line(said);
      return;
    }
    const name = field(event, 'Test');
    if (!isString(name)) {
      if (isString(output)) hear(whole, output);
      else if (action === 'fail') whole.state = 'fail';
      return;
    }
    const test = tests.get(name) ?? {};
    tests.set(name, test);
    if (isString(output)) hear(test, output);
    else if (action === 'pass' || action === 'fail' || action === 'skip') test.state = action;
  };
  return { tests, whole, line, build: build.said };
}

async function runGo({ root, file, run }: At): Promise<Ran> {
  // go knows packages, not files.
  const text = readFileSync(join(root, file.path), 'utf8');
  const names = [...text.matchAll(/^func ((?:Test|Example|Fuzz)\w*)\(/gm)].map(([, name]) => name);
  const folder = `./${dirname(relative(file.cwd, file.path))}`;
  const log = goLog();
  const { exit, late } = await run(
    ['go', 'test', '-json', '-count=1', '-run', `^(${names.join('|')})$`, folder],
    log.line,
  );
  const tests = [...log.tests].map(([name, test]): RedResult => {
    // One without an end was running when all stopped.
    const { state = 'fail' } = test;
    const expected = state === 'fail' && test.ended && test.fatal === undefined;
    const said = late && !test.ended ? '' : goSaid(test);
    return { name, state, said, ...(expected ? { expected } : {}) };
  });
  const fatal = [...log.tests.values()].find((test) => test.fatal)?.fatal ?? log.whole.fatal;
  const isUntold = exit !== 0 && !tests.some((test) => test.state === 'fail');
  const why = fatal ?? (isUntold ? (log.whole.first ?? log.build()) : undefined);
  return { tests, ...(why === undefined ? {} : { broken: why || `exit ${String(exit)}` }) };
}

// ---- a check --------------------------------------------------------------------------------

const RUN: Readonly<Record<Runner, (at: At) => Promise<Ran>>> = {
  [RUNNER.BUN]: runBun,
  [RUNNER.VITEST]: runVitest,
  [RUNNER.JEST]: runJest,
  [RUNNER.GO]: runGo,
};

/** `file` as it ran in the copy `root`, in the words of a report. */
async function ranIn(run: Run, root: string, file: RedFile, ms: number) {
  const out = mkdtempSync(`${root}-out-`);
  let late = false;
  const at: At = {
    ...{ root, file, out },
    run: async (cmd, line) => {
      const lines = wholeLines((text) => {
        for (const one of text.split('\n').slice(0, -1)) line(one);
      });
      const ended = await run(cmd, { cwd: join(root, file.cwd), out: lines, ms });
      ({ late } = ended);
      return ended;
    },
  };
  const ran = await RUN[file.runner](at);
  const tooLong = `no end after ${String(ms / MS_PER_SECOND)} s`;
  const broken = late ? tooLong : ran.broken;
  return {
    path: file.path,
    tests: ran.tests.map(({ name, line, state, expected, said }): RedResult => {
      const why = clean(said ?? '', root) || (late && state === 'fail' ? tooLong : '');
      return {
        name: clean(name, root) || '(no name)',
        ...(line === undefined ? {} : { line }),
        state,
        ...(expected ? { expected } : {}),
        ...(state === 'fail' && why ? { said: why } : {}),
      };
    }),
    ...(broken === undefined ? {} : { broken: clean(broken, root) || 'it did not load' }),
  };
}

/** How a file went, for the run's log: the count of each state, then each test that failed. */
function wentAs(side: 'old' | 'new', { path, tests, broken }: RedRan): string {
  const counts = (['pass', 'fail', 'skip'] as const).flatMap((state) => {
    const n = tests.filter((test) => test.state === state).length;
    return n ? [`${String(n)} ${state}`] : [];
  });
  const why = broken === undefined ? '' : `: ${broken}`;
  const ran = counts.length
    ? `${counts.join(', ')}${why && ` · not all of it ran${why}`}`
    : `no test ran${why}`;
  const failed = tests.filter((test) => test.state === 'fail');
  return [
    `${side} code, ${path}: ${ran}`,
    ...failed.map(
      ({ name, line, said }) =>
        `  fail: ${name}${line === undefined ? '' : ` (line ${String(line)})`}${said ? `: ${said}` : ''}`,
    ),
    '',
  ].join('\n');
}

/** Removes `dir`; a test may have made a folder in it read-only. */
function remove(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    Bun.spawnSync(['chmod', '-R', 'u+rwx', dir], { stdout: 'ignore', stderr: 'ignore' });
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Runs the test files of `plan` on the old and the new code of the repo at `checkout`, one after another: two
 * at once could want the same port. `env`: what the tests get, as a step of `tw run`. What stops it, a
 * signal too, is in the report, which comes once the copies are gone. `log` hears how each file went.
 */
export async function runRed(
  checkout: string,
  plan: RedPlan,
  env: Env,
  fileMs = FILE_MINUTES * MS_PER_MINUTE,
  log: (lines: string) => void = () => undefined,
): Promise<RedEnd> {
  const start = performance.now();
  const { run, close } = programs(env);
  let work: string | undefined;
  let end: RedEnd;
  try {
    // By its real name, as the runners say it.
    work = realpathSync(mkdtempSync(join(tmpdir(), 'tw-red-')));
    const [before, after] = [join(work, 'old'), join(work, 'new')];
    await copyOf(run, checkout, before, plan.base);
    const there = await copyOf(run, checkout, after, plan.commit);
    await layOver(run, before, plan, new Set(there));
    for (const copy of [before, after]) {
      const files = await gitList(run, copy, ['ls-files', '-z']);
      const packages = files.filter((path) => basename(path) === PACKAGE).map(dirname);
      for (const at of new Set(['.', ...packages])) linkModules(checkout, copy, at);
    }
    const old: RedRan[] = [];
    const now: RedRan[] = [];
    for (const file of plan.files) {
      const ran = await ranIn(run, after, file, fileMs);
      now.push(ran);
      log(wentAs('new', ran));
      if (!file.tests.length) continue;
      const was = await ranIn(run, before, file, fileMs);
      // Jest leaves out the line of a test that took too long; the file is the same on both sides.
      for (const test of was.tests)
        test.line ??= ran.tests.find(({ name }) => name === test.name)?.line;
      old.push(was);
      log(wentAs('old', was));
    }
    end = { ms: Math.round(performance.now() - start), old, now };
  } catch (err) {
    end = { failed: message(err).slice(0, MAX_RED_CHARS) };
  }
  try {
    if (work !== undefined) remove(work);
  } catch (err) {
    console.error(`${work ?? ''} could not be removed: ${message(err)}`);
  }
  // Only now: a second Ctrl-C would leave the copies behind.
  close();
  return end;
}

// ---- tw red ---------------------------------------------------------------------------------

/** What the verdict may say of a new test for the user's yes to the older ones to be all that is missing. */
const GOOD = ['proven', 'weaker', 'kept'];
const isVerdict = isShape<{
  tests: { state: string }[];
  failing: unknown[];
  older: { decided?: string | undefined }[];
  result: { text: string };
}>({
  tests: arrayOf(isShape({ state: isString })),
  failing: Array.isArray,
  older: arrayOf(isShape({ decided: opt(isString) })),
  result: isShape({ text: isString }),
});

/**
 * `tw red`: the record of its run; `ran`: a test file ran. `waits`: the verdict's line when only the user's
 * yes to changed older tests is missing, also after their no: to run it again asks them again.
 */
export async function runRedChain(
  { ask, at, env }: Work,
  fields: {
    repo: string;
    keeps?: string | undefined;
    into?: string | undefined;
  },
): Promise<{ run: unknown; ran: boolean; waits?: string }> {
  const begun = await ask(`${at}/runs`, {
    chain: 'red',
    ...fields,
    pid: process.pid,
  }).catch((err: unknown) => {
    if (!message(err).startsWith('unknown chain ')) throw err;
    throw new AppError(
      "the app that runs is from before this check: run tw up, which puts this version's in its place, then the command again. When it still says so, update tree-web: /plugin update tree-web",
    );
  });
  const [cwd, plan] = [field(begun, 'cwd'), field(begun, 'red')];
  if (!isBegun(begun) || !isString(cwd) || !isRedPlan(plan)) throw notBegun();
  const report = reporter(ask, `${at}/runs/${begun.run}/report`);
  const run = await report.end(await runRed(cwd, plan, env, undefined, report.add));
  const ran = plan.files.length > 0;
  const verdict = field(run, 'output');
  if (field(run, 'ok') === true || !isVerdict(verdict)) return { run, ran };
  const { tests, failing, older, result } = verdict;
  const isLeft =
    !failing.length &&
    tests.every(({ state }) => GOOD.includes(state)) &&
    older.some(({ decided }) => decided !== 'yes');
  return { run, ran, ...(isLeft ? { waits: result.text } : {}) };
}
