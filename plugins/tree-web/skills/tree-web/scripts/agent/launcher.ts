/** How the agent part names `tw` in what it prints: with the path it runs at. */
import { join } from 'node:path';
import { ALL_HINTS, commandOn, runnableAs, sayAs } from '../shared/verbs';

/** The `tw` file in the skill's own folder (no `bin/`: claude.ai and Cowork refuse such a plugin). */
export const LAUNCHER = join(import.meta.dir, '../..', 'tw');

/** This tw on `root`, as a command that runs in any folder. */
export const twCommand = (root: string): string => commandOn(root, LAUNCHER);

/** `text`, the app's or this part's, with each `tw <verb>` in it as a command that runs as it is. */
export const runnable = (text: string, env?: Record<string, string | undefined>) =>
  runnableAs(text, LAUNCHER, ALL_HINTS, env);

export const sayRunnable = (): void => {
  sayAs(runnable);
};
