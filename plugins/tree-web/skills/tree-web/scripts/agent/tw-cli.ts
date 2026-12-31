/**
 * `tw`, the agent part: reads the arguments, prints the help and asks the app over HTTP (asks.ts). For
 * the few commands that change who may approve or what may run, it starts the app's own program
 * (start.ts), so no request does what they do. Nothing of the app's code is loaded here.
 */
import { readFileSync } from 'node:fs';
import { AppError } from './appclient';
import { askVerb, asksApp, countFailed } from './asks';
import { LAUNCHER, sayRunnable } from './launcher';
import { runProgram } from './start';
import { UsageError, helpText, parseArgs, profileOf, shellWord } from '../shared/verbs';

async function main(argv: string[]): Promise<number> {
  const { pos, values, flags, help } = parseArgs(argv);
  if (help) {
    console.log(`${helpText(argv[0] ?? '')}\n\ntw is ${shellWord(LAUNCHER)}`);
    return 0;
  }
  const { root, port } = profileOf();
  // `--file` first: heredocs are refused in some worktrees, so a text can come from a file.
  const textArg = async (arg: string | undefined) => {
    const file = values.get('file')?.[0];
    if (file !== undefined) return readFileSync(file, 'utf8');
    return arg === undefined || arg === '-' ? Bun.stdin.text() : arg;
  };
  const call = { root, port, pos, values, flags, textArg };
  return asksApp(call) ? askVerb(call) : runProgram(argv);
}

/** Why tw can't run on this system, or null when it can. */
const noSystem = (platform: string) =>
  platform === 'win32'
    ? 'tree-web runs on macOS and Linux. On Windows, run it inside WSL (it needs sh and ps).'
    : null;

if (import.meta.main) {
  sayRunnable();
  try {
    // The launcher starts bun in this folder: back to the user's.
    const from = process.env.TW_FROM;
    delete process.env.TW_FROM;
    if (from) process.chdir(from);
    const why = noSystem(process.platform);
    if (why !== null) throw new Error(why);
    process.exitCode = await main(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    if (err instanceof AppError && err.next !== undefined) console.error(err.next);
    process.exitCode = err instanceof UsageError ? 2 : err instanceof AppError ? err.exit : 1;
  }
  try {
    await countFailed(profileOf(), process.argv[2] ?? '', Number(process.exitCode));
  } catch {
    // no such profile: there is no root to log in
  }
}
