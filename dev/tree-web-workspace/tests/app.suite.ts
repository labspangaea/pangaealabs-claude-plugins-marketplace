/**
 * The app the tests run: TREE_WEB_APP_REPO, a checkout at the commit `tw` is pinned to, else the pinned app,
 * fetched and checked as `tw` does it, into node_modules/.cache and never the user's own cache.
 */
import { dirname, join, resolve } from 'node:path';

const PROGRAM = join(
  import.meta.dir,
  '../../../plugins/tree-web/skills/tree-web/scripts/agent/program.ts',
);
function pinnedApp(): string {
  const script = `import { appProgram } from ${JSON.stringify(PROGRAM)};
console.log(appProgram().at(-1));`;
  const p = Bun.spawnSync([process.execPath, '--no-env-file', '-e', script], {
    env: {
      ...process.env,
      TREE_WEB_APP: undefined,
      HOME: join(import.meta.dir, '../node_modules/.cache'),
    },
    stdout: 'pipe',
    stderr: 'inherit',
  });
  if (p.exitCode !== 0) throw new Error('no app to test with');
  return dirname(dirname(p.stdout.toString().trim()));
}
const own = process.env.TREE_WEB_APP_REPO;
export const APP_DIR = own ? resolve(own) : pinnedApp();
export const APP = join(APP_DIR, 'app/tw.ts');

/** What an approval's record holds, as far as the tests read it. */
export interface AskRecord {
  id: string;
  state: string;
  created: string;
  expires: string;
  action: string;
  title: string;
  detail: string;
  answered_at?: string;
  assertion?: object;
  why?: string;
  pins?: { pane: string; file: string }[];
  do?: { commit?: string }[];
  did?: Record<string, object>;
  carrying?: object;
}
/** What the tests take of the app's own code; all else goes through its program. */
interface AppCode {
  /** In the test's process: with a shorter `jobWaitMs`, or under a clock the test sets. */
  startServer: (o: {
    root: string;
    port: number;
    profile?: 'work';
    lanPort: 0;
    setupPort: 0;
    jobWaitMs?: number;
  }) => { port: number; stop: () => void };
  signedText: (s: string, id: string, a: AskRecord) => string;
  eventHint: (root: string, s: string, e: object) => { next?: string };
}
export const { startServer, signedText, eventHint } = (await import(APP)) as AppCode;
