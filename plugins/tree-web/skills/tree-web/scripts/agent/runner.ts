/**
 * How the agent part runs a step (`tw run`, and each rung of `tw ladder`). The app checks the step and
 * gives its command; only that command runs, here, as a child of this process. Its output goes to the
 * app, which redacts it, keeps the log and works out the result.
 *
 * What the app has not taken yet is raw: it stays in memory and is never written or printed here. The
 * step goes on while the app is away. A report is sent again until it is answered, always the same one
 * under its number (`seq`), so the app writes each line once.
 */
import { constants } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { AppError, AppOffError } from './appclient';
import { viaFile } from '../shared/git';
import { field, isShape, isString } from '../shared/narrow';
import { KIB, MS_PER_MINUTE, MS_PER_SECOND, SHORT_SHA } from '../shared/wire';

/** One request to the app; with `start` it is started when it is off. */
export type Ask = (path: `/${string}`, body?: object, start?: boolean) => Promise<unknown>;
type Env = Record<string, string | undefined>;

export const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

// ---- an app that is away --------------------------------------------------------------------

export const RETRY_MS = MS_PER_SECOND;
const TRY_MINUTES = 10;
/** No answer, or none of this app's: it may be back in a moment. What it refuses has a code. */
export const isAway = (err: unknown) => err instanceof AppError && err.code === undefined;

/**
 * What `ask` says, asked again each second for 10 minutes while the app is away. Only for what is safe
 * to repeat. An app that is off is started, until a start fails.
 */
export async function persist<T>(
  ask: (start: boolean) => Promise<T>,
  tryMs = TRY_MINUTES * MS_PER_MINUTE,
): Promise<T> {
  const until = Date.now() + tryMs;
  for (let start = true; ;) {
    try {
      return await ask(start);
    } catch (err) {
      if (!isAway(err) || Date.now() >= until) throw err;
      if (err instanceof AppOffError) start = false;
      await sleep(RETRY_MS);
    }
  }
}

// ---- the reports ----------------------------------------------------------------------------

const LINES_MS = 300;
/** A run that says nothing for 2 minutes is lost to the app. */
const ALIVE_MS = 5000;
/** One report's text, about. A body may have 8 MB, and JSON writes a control character in 6 bytes. */
const PART_KIB = 256;
const PART_BYTES = PART_KIB * KIB;
/** A longer line is left out: cut in two, a secret in it may no longer be seen as one. */
const LINE_BYTES = KIB * KIB;
const KEPT_MIB = 16;
/** The most that waits while the app is away: then the oldest goes. */
const KEPT_BYTES = KEPT_MIB * KIB * KIB;

interface Part {
  log: string;
  lines: number;
  bytes: number;
  /** So many lines before `log` were left out. */
  dropped: number;
}
interface Report {
  seq: number;
  log?: string;
  /** So many lines before `log` are not in any report. */
  dropped?: number;
  end?: object;
}

export interface Reporter {
  /** Takes whole lines, each with its `\n`; `left`: so many were left out before them. */
  add: (log: string, left?: number) => void;
  /** Resolves when there is room for more; at once while the app is away, when the oldest goes. */
  room: () => Promise<void>;
  /** The last lines and `end`; the app's answer to them. */
  end: (end: object) => Promise<unknown>;
}

/** Tells the app at `path` about a run: its lines as they come, and that it is alive. `seq`: its last report. */
export function reporter(ask: Ask, path: `/${string}`, seq = 0): Reporter {
  const parts: Part[] = [];
  let bytes = 0;
  /** The report that has no answer yet: it may have arrived, so it is sent again as it is. */
  let sent: Report | undefined;
  let away = false;
  let refused: Error | undefined;
  const stop = new AbortController();
  const nap = (ms: number) => sleep(ms, undefined, { signal: stop.signal }).catch(() => undefined);

  const add = (log: string, left = 0) => {
    if (refused !== undefined) return;
    const size = Buffer.byteLength(log);
    const lines = log.split('\n').length - 1;
    const last = parts.at(-1);
    if (last && !left && last.bytes + size <= PART_BYTES) {
      last.log += log;
      last.lines += lines;
      last.bytes += size;
    } else parts.push({ log, lines, bytes: size, dropped: left });
    bytes += size;
    while (bytes > KEPT_BYTES) {
      const [oldest] = parts.splice(0, 1);
      if (!oldest) break;
      bytes -= oldest.bytes;
      if (!parts.length) parts.push({ log: '', lines: 0, bytes: 0, dropped: 0 });
      if (parts[0]) parts[0].dropped += oldest.dropped + oldest.lines;
    }
  };
  const next = (): Report => {
    const { log, dropped, bytes: size } = parts.shift() ?? { log: '', dropped: 0, bytes: 0 };
    bytes -= size;
    return { seq: ++seq, ...(log ? { log } : {}), ...(dropped ? { dropped } : {}) };
  };

  const send = async () => {
    sent ??= next();
    await ask(path, sent, false);
    sent = undefined;
  };
  const sending = (async () => {
    let last = Date.now();
    while (!stop.signal.aborted) {
      const due = sent !== undefined || parts.length > 0 || Date.now() - last >= ALIVE_MS;
      if (!due) {
        await nap(LINES_MS);
        continue;
      }
      try {
        await send();
        away = false;
        last = Date.now();
        // What a step prints in one go is one report.
        if (bytes < PART_BYTES) await nap(LINES_MS);
      } catch (err) {
        if (!isAway(err)) {
          refused = err instanceof Error ? err : new Error(String(err));
          parts.length = 0;
          return;
        }
        away = true;
        await nap(RETRY_MS);
      }
    }
  })();

  return {
    add,
    room: async () => {
      while (bytes > KEPT_BYTES / 2 && !away && refused === undefined) await sleep(1);
    },
    end: async (end) => {
      stop.abort();
      await sending;
      if (refused !== undefined) throw refused;
      for (;;) {
        const report = sent ?? next();
        // One that may have arrived already stays as it was: the end comes after it.
        if (report !== sent && !parts.length) report.end = end;
        sent = report;
        const said = await persist((start) => ask(path, report, start));
        sent = undefined;
        if (report.end) return said;
      }
    },
  };
}

// ---- the step's process ---------------------------------------------------------------------

/** The signals passed on to the step (a Ctrl-C, the agent's Bash timeout, `kill`). */
const FORWARDED = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
/** A step a signal killed exits as a shell says: this plus the signal's number. */
const SIGNAL_EXIT_BASE = 128;
/** How long what a step left running may hold its output after the shell ended, and has to stop. */
const LEFT_MS = 2000;
const LEFT_STOP_MS = 1000;

/**
 * Runs `cmd` in `cwd` and gives its output to `report`, line by line; the exit code is 128 + the
 * signal's number when a signal stopped it.
 *
 * The step runs in its own process group, and SIGINT, SIGTERM and SIGHUP sent to this process go
 * to that group: the whole step stops, and the run still finishes, with the signal's exit, instead
 * of leaving a step running under a dead CLI. ponytail: SIGKILL can't be caught; the run is then
 * `lost` (tw.ts `asSeen`) and the step may keep running until it ends.
 *
 * The step ends with its shell. A child it leaves behind (`server &`) that still holds the output
 * after LEFT_MS is stopped, group and all, and `left` says so.
 */
async function runCommand(
  cmd: string,
  cwd: string,
  env: Env,
  report: Pick<Reporter, 'add' | 'room'>,
): Promise<{ exit: number; ms: number; left: boolean }> {
  const start = performance.now();
  let proc: Bun.Subprocess<'ignore', 'pipe', 'ignore'> | undefined;
  const signalGroup = (sig: NodeJS.Signals) => {
    if (!proc) return;
    try {
      process.kill(-proc.pid, sig);
    } catch {
      // The group has already gone.
    }
  };
  // Before the step starts: a signal that came between the two would end this process and leave the step.
  for (const sig of FORWARDED) process.on(sig, signalGroup);
  try {
    // `exec 2>&1` first: stderr joins stdout in one pipe, so the log keeps the order of writes.
    proc = Bun.spawn(['sh', '-c', `exec 2>&1\n${cmd}`], {
      windowsHide: true,
      cwd,
      env: { ...env, NO_COLOR: '1', FORCE_COLOR: '0' },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
      detached: true,
    });
    let left = false;
    const out = proc.stdout.getReader();
    const ended = new AbortController();
    void proc.exited.then(async () => {
      const wait = async (ms: number) => {
        await Bun.sleep(ms);
        return !ended.signal.aborted;
      };
      if (!(await wait(LEFT_MS))) return;
      left = true;
      signalGroup('SIGTERM');
      if (!(await wait(LEFT_STOP_MS))) return;
      signalGroup('SIGKILL');
      // One that left the group keeps the pipe open: stop reading.
      if (await wait(LEFT_STOP_MS)) await out.cancel();
    });
    const lines = wholeLines(report.add);
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await out.read();
      if (done) break;
      lines.take(decoder.decode(value, { stream: true }));
      // The step waits, as it did for the disk. One that ended has written all it will.
      if (proc.exitCode === null && proc.signalCode === null) await report.room();
    }
    ended.abort();
    lines.take(decoder.decode());
    lines.end();
    const code = await proc.exited;
    const signal = proc.signalCode ? constants.signals[proc.signalCode] : undefined;
    return {
      exit: signal ? SIGNAL_EXIT_BASE + signal : code,
      ms: Math.round(performance.now() - start),
      left,
    };
  } finally {
    for (const sig of FORWARDED) process.off(sig, signalGroup);
  }
}

/** Cuts a stream of text into whole lines for `add`; one over LINE_BYTES is left out, and counted. */
export function wholeLines(add: Reporter['add'], lineBytes = LINE_BYTES) {
  let rest = '';
  /** The line at hand is too long: the rest of it is let go. */
  let long = false;
  const tooLong = (text: string) => text.length > lineBytes || Buffer.byteLength(text) > lineBytes;
  const line = (text: string) => {
    if (long || tooLong(text)) add('', 1);
    else add(`${text}\n`);
    long = false;
  };
  const take = (text: string) => {
    const first = text.indexOf('\n');
    if (first >= 0) {
      line(rest + text.slice(0, first));
      const last = text.lastIndexOf('\n') + 1;
      const whole = text.slice(first + 1, last);
      if (tooLong(whole)) for (const one of whole.slice(0, -1).split('\n')) line(one);
      else add(whole);
      rest = text.slice(last);
    } else if (!long) rest += text;
    if (rest.length > lineBytes) {
      rest = '';
      long = true;
    }
  };
  const end = () => {
    if (rest || long) line(rest);
    rest = '';
  };
  return { take, end };
}

/** The commit checked out in `dir`, short, and whether files differ from it; '' when git can't say. */
function commitAt(dir: string, env: Env): string {
  const git = (...args: string[]) => {
    const { ran, out } = viaFile((stdout) =>
      Bun.spawnSync(['git', ...args], {
        cwd: dir,
        // No lock on the index: a commit running at the same time must not fail.
        env: { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
        windowsHide: true,
        stdin: 'ignore',
        stdout,
        stderr: 'ignore',
      }),
    );
    return ran.exitCode === 0 ? out.trim() : null;
  };
  const head = git('rev-parse', `--short=${String(SHORT_SHA)}`, 'HEAD');
  if (head === null) return '';
  return `${head}${git('status', '--porcelain') ? ' + uncommitted changes' : ''}`;
}

// ---- a run and a ladder ---------------------------------------------------------------------

interface Begun {
  run: string;
  pane: string;
}
export const isBegun = isShape<Begun>({ run: isString, pane: isString });
const isStep = isShape<{ cmd: string; cwd: string }>({ cmd: isString, cwd: isString });
export const notBegun = () => new AppError('the app began no run');

export interface Work {
  ask: Ask;
  /** `/api/s/<s>` */
  at: `/${string}`;
  /** The environment the step gets: the caller's, as it was before anything here changed it. */
  env: Env;
  /** Hears what began, before anything runs. */
  begun?: ((chain: 'run' | 'ladder' | 'deploy', begun: Begun) => void) | undefined;
}

/** Runs the step the app began, and tells it the end; the run's record. */
async function carryOut({ ask, at, env }: Work, begun: Begun): Promise<unknown> {
  if (!isStep(begun)) throw notBegun();
  const { cmd, cwd } = begun;
  const report = reporter(ask, `${at}/runs/${begun.run}/report`);
  let end: { exit: number; commit: string } | { failed: string };
  try {
    const commit = commitAt(cwd, env);
    end = { ...(await runCommand(cmd, cwd, env, report)), commit };
  } catch (err) {
    end = { failed: message(err) };
  }
  try {
    return await report.end(end);
  } catch (err) {
    const how = 'exit' in end ? `ended with exit ${String(end.exit)}` : 'did not start';
    throw new AppError(
      `${message(err)}\nthe step itself ${how}; run ${begun.run} did not get its result`,
    );
  }
}

/** `tw run`: the record of the run of `step`. */
export async function runStep(
  work: Work,
  fields: { step: string; re?: string | undefined },
): Promise<unknown> {
  const begun = await work.ask(`${work.at}/runs`, { chain: 'run', ...fields, pid: process.pid });
  if (!isBegun(begun)) throw notBegun();
  work.begun?.('run', begun);
  return carryOut(work, begun);
}

/**
 * `tw ladder`: each rung as a run of its own, in order, until the first that is not ✓ unless
 * `keepGoing`; the ladder's record. The app knows the rungs, and keeps why one could not start.
 */
export async function runLadder(
  work: Work,
  fields: { steps: string[]; re?: string | undefined },
  keepGoing: boolean,
): Promise<unknown> {
  const { ask, at } = work;
  const pid = process.pid;
  const ladder = await ask(`${at}/runs`, { chain: 'ladder', ...fields, pid });
  if (!isBegun(ladder)) throw notBegun();
  work.begun?.('ladder', ladder);
  const report = reporter(ask, `${at}/runs/${ladder.run}/report`);
  for (const rung of fields.steps.keys()) {
    let ok = false;
    try {
      // Safe to repeat: the app answers with the run it began for this rung.
      const body = { chain: 'run', parent: ladder.run, rung, pid };
      const begun = await persist((start) => ask(`${at}/runs`, body, start));
      if (!isBegun(begun)) throw notBegun();
      ok = field(await carryOut(work, begun), 'ok') === true;
    } catch (err) {
      if (isAway(err)) console.error(message(err));
    }
    if (!ok && !keepGoing) break;
  }
  return report.end({});
}

/**
 * Starts `tw <args>` in the background, as a process of its own (`--worker`), and returns once it
 * began its run, whose line it prints first: the run is on the page then. The worker has no file, and
 * after that line no output either.
 */
export async function detach(args: readonly string[], root: string): Promise<number> {
  const tw = [process.execPath, '--no-env-file', join(import.meta.dir, 'tw-cli.ts')];
  const child = Bun.spawn([...tw, ...args, '--worker', 'yes'], {
    windowsHide: true,
    // As the launcher `tw` does it.
    cwd: import.meta.dir,
    env: { ...process.env, TREE_WEB_ROOT: root, TW_FROM: process.cwd() },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    detached: true,
  });
  const out = heardOf(child.stdout);
  const err = heardOf(child.stderr);
  const why = err.until(() => false);
  if (await out.until((said) => said.includes('\n'))) {
    // A pipe that is still open would keep this process here until the worker ends.
    await Promise.all([out.close(), err.close()]);
    if (err.said()) console.error(err.said().trim());
    process.stdout.write(out.said());
    child.unref();
    return 0;
  }
  await why;
  console.error(err.said().trim());
  // As a bad call always was: its own exit code. Any other is a worker that did not start.
  return (await child.exited) === 2 ? 2 : 1;
}

/** What comes through a pipe: `until` resolves with whether `enough` held before its end. */
function heardOf(stream: ReadableStream<Uint8Array>) {
  const pipe = stream.getReader();
  const decoder = new TextDecoder();
  let said = '';
  return {
    said: () => said,
    close: () => pipe.cancel(),
    until: async (enough: (said: string) => boolean) => {
      while (!enough(said)) {
        const { done, value } = await pipe.read();
        if (done) return false;
        said += decoder.decode(value, { stream: true });
      }
      return true;
    },
  };
}
