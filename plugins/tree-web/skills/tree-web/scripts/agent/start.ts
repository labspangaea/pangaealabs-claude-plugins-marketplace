/**
 * How `tw` starts the app's own program: in this terminal for a command that is the app's (`tw up`), and
 * in the background when a request finds the app off. That one runs for days for every session, so it
 * doesn't get the environment of whichever call came first: the guard reads its judge, its gitleaks
 * and its model there, and one bad call could switch it off for all. `tw up`, which the user runs,
 * still passes its environment on, but for TREE_WEB_APP.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { AppOffError, askApp, type App } from './appclient';
import { runnable } from './launcher';
import { NoFetchError, appProgram, otherProgram } from './program';
import { viaFile } from '../shared/git';
import { field, isString } from '../shared/narrow';
import { profileOf } from '../shared/verbs';

const KEPT = [
  'PATH',
  'HOME',
  'USER',
  'LANG',
  'TMPDIR',
  'SHELL',
  'CLAUDE_CONFIG_DIR',
  // Where gh and glab keep their login, which a save's git over https asks them for. No program.
  'GH_CONFIG_DIR',
  'GLAB_CONFIG_DIR',
  // A save's git over ssh, and the judge's way to Claude.
  'SSH_AUTH_SOCK',
  ...['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'].flatMap((n) => [n, n.toLowerCase()]),
  'TREE_WEB_PROFILE',
  'TREE_WEB_PORT',
  'TREE_WEB_LAN_PORT',
  'TREE_WEB_SETUP_PORT',
];

/** Starts the app and waits until it answers; an AppOffError when it can't start. */
export function startApp({ root, port }: App): void {
  if (!port) throw new AppOffError('the page needs a fixed port (TREE_WEB_PORT is 0)');
  const program = appProgram();
  console.error(`tree-web's page was off: starting it on port ${String(port)}`);
  const env = Object.fromEntries(KEPT.map((name) => [name, process.env[name]]));
  const { ran, out } = viaFile((stderr) =>
    Bun.spawnSync([...program, 'serve', '--detach'], {
      // Not the caller's folder, as in `asUser`.
      cwd: import.meta.dir,
      env: { ...env, TREE_WEB_ROOT: root },
      stdin: 'ignore',
      stdout: 'ignore',
      stderr,
    }),
  );
  if (ran.exitCode !== 0) throw new AppOffError(out.trim());
}

/** The `tw.ts` of the app that runs in the background on `root`; undefined when none does, or `ps` can't tell. */
function runningProgram(root: string): string | undefined {
  try {
    const pid = Number(readFileSync(join(root, 'server.pid'), 'utf8'));
    if (!(pid > 0)) return undefined;
    const ps = ['ps', '-ww', '-o', 'command=', '-p', String(pid)];
    const { out } = viaFile((stdout) => Bun.spawnSync(ps, { stdout }));
    return / --no-env-file (\/.*\/tw\.ts) serve$/.exec(out.trim())?.[1];
  } catch {
    return undefined;
  }
}

const answers = (app: App) =>
  askApp(app, '/api/sessions').then(
    () => true,
    () => false,
  );

/**
 * Why the app that runs can't be stopped now, or undefined when nothing in it would be lost. From each
 * session's brief: the one text that names both what runs and the approvals that wait.
 */
async function whyBusy(app: App): Promise<string | undefined> {
  try {
    const sessions = await askApp(app, '/api/sessions');
    if (!Array.isArray(sessions)) return 'it does not list its sessions';
    for (const s of sessions.map((one) => field(one, 'id'))) {
      const brief = isString(s) && field(await askApp(app, `/api/s/${s}/read/brief`), 'text');
      if (!isString(s) || !isString(brief)) return 'a session of it can’t be read';
      if (/^running: /m.test(brief)) return `a run is going in ${s}`;
      if (/^ {2}approval /m.test(brief)) return `an approval waits in ${s}`;
      if (/^…cut to /m.test(brief))
        return `the brief of ${s} is too long to tell if a run is going`;
    }
    return undefined;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * How the app's program runs for the user: with this environment, but for TREE_WEB_APP, and in its own
 * folder, since bun would run what a bunfig.toml or tsconfig.json of the user's names. A root given as a
 * relative path is one from the user's.
 */
function asUser(program: readonly string[]) {
  const { TREE_WEB_ROOT: root, ...env } = process.env;
  return {
    cwd: dirname(program.at(-1) ?? ''),
    env: {
      ...env,
      TREE_WEB_APP: undefined,
      TREE_WEB_ROOT: root === undefined ? root : resolve(root),
    },
  };
}

/** Before `tw up`: stops an app of another version than `program`, unless that would lose something. */
async function stopOther(program: readonly string[]): Promise<void> {
  const { root, port } = profileOf();
  const running = runningProgram(root);
  // bun names a running program by its real path.
  if (running === undefined || running === realpathSync(program.at(-1) ?? '')) return;
  const why = await whyBusy({ root, port });
  if (why !== undefined) {
    console.error(
      `the running app is of another version and stays: ${why}. Once that is over, run tw up again`,
    );
    return;
  }
  console.error('the running app is of another version: replacing it');
  // Not on stdout, which is the link's alone.
  Bun.spawnSync([...program, 'down'], {
    ...asUser(program),
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}

/**
 * The program for a command of the user's. `down` is the running app's own, and `tw up` goes on with
 * that one when the pinned can't be fetched: a plugin's update without network leaves both working.
 */
async function programFor(verb: string | undefined): Promise<string[]> {
  if (verb !== 'up' && verb !== 'down') return appProgram();
  const app = profileOf();
  const running = otherProgram(runningProgram(app.root));
  if (verb === 'down' && running) return running;
  try {
    return appProgram();
  } catch (err) {
    if (!running || !(err instanceof NoFetchError) || !(await answers(app))) throw err;
    console.error(`${err.message}. Until then the running app, of another version, goes on`);
    return running;
  }
}

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const;

/**
 * Runs the app's program with the arguments of this call, in this terminal and environment; its exit
 * code. It prints for itself: nothing it says comes through here, but what `step confirm` refuses. A
 * signal goes on to it, and one that ends it ends this process too.
 */
export async function runProgram(args: readonly string[]): Promise<number> {
  const program = await programFor(args[0]);
  if (args[0] === 'up') await stopOther(program);
  let child: Bun.Subprocess | undefined;
  const pass = (signal: NodeJS.Signals) => child?.kill(signal);
  for (const signal of SIGNALS) process.on(signal, pass);
  try {
    child = Bun.spawn([...program, ...args], {
      ...asUser(program),
      // What `step confirm` refuses names commands of this part, whose path the app doesn't know.
      stdio: ['inherit', 'inherit', args[0] === 'step' ? 'pipe' : 'inherit'],
    });
    if (child.stderr instanceof ReadableStream)
      process.stderr.write(runnable(await new Response(child.stderr).text()));
    await child.exited;
  } finally {
    for (const signal of SIGNALS) process.off(signal, pass);
  }
  if (child.signalCode) process.kill(process.pid, child.signalCode);
  return child.exitCode ?? 1;
}
