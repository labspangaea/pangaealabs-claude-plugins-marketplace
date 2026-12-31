/** What the tests of `tw`, the agent part, share: testkit.ts has what the app's own tests need too. */
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { AppError } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/appclient';
import { asksApp } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/asks';
import { parseArgs } from '../../../plugins/tree-web/skills/tree-web/scripts/shared/verbs';
import { APP_WAIT_MS, NO_PORT, runApp, type Env } from './testkit';

const asks = (args: string[]) => {
  try {
    const { help, ...call } = parseArgs(args);
    return !help && asksApp(call);
  } catch {
    return false;
  }
};

/**
 * `env` for `tw <args>`: as it is, or with the port of an app on its root when the verb asks one. An app `tw` starts by itself has the real judge, so the app is started here, in
 * a process of its own with all of `env` (its stubs), and again when `env` is another one. A test
 * with a server of its own names its port, and gets `env` as it is.
 */
export function withApp(args: string[], env: Env, waitMs = APP_WAIT_MS): Env {
  const { TREE_WEB_PORT: named = NO_PORT } = env;
  if (named !== NO_PORT && named !== '0') return env;
  // By the folder and not `profileOf`: that one's base is this process's HOME.
  const personal = basename(env.CLAUDE_CONFIG_DIR ?? '') === '.claude-personal';
  const profile = env.TREE_WEB_PROFILE ?? (personal ? 'personal' : 'work');
  const root = env.TREE_WEB_ROOT ?? join(env.HOME ?? '', '.cache/tree-web', profile);
  if (!asks(args)) return env;
  const app = root.startsWith(tmpdir()) && ['work', 'personal'].includes(profile);
  if (!app) return { ...env, TREE_WEB_PORT: NO_PORT };
  return runApp(root, env, waitMs, `tw ${args.join(' ')}`);
}

/** Why the app refused `asked` (askApp). */
export const refusal = async (asked: Promise<unknown>) => {
  const err = await asked.catch((e: unknown) => e);
  if (!(err instanceof AppError)) throw new Error(`it was let through: ${JSON.stringify(err)}`);
  return { code: err.code, exit: err.exit, message: err.message };
};
