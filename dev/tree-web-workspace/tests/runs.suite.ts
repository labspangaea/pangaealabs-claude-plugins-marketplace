/**
 * `tw new-session`, `tw run`, `tw ladder`, `tw deploy`, `tw shot` and `tw mr` as the command does them: the app on `root` in a process of its
 * own, and the agent part (runner.ts) in the test's, which asks it and runs the steps. They resolve with the run's record.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { softKey } from './softkey';
import { browser, freePort, startApp } from './testkit';
import { askApp } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/appclient';
import { runCollect } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/collected';
import { runDeploy } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/deployed';
import { field } from '../../../plugins/tree-web/skills/tree-web/scripts/shared/narrow';
import {
  runLadder,
  runStep as runIt,
  type Ask,
} from '../../../plugins/tree-web/skills/tree-web/scripts/agent/runner';
import {
  sendMr,
  sendOpened,
  sendShot,
  type MrParts,
} from '../../../plugins/tree-web/skills/tree-web/scripts/agent/shipping';
import {
  WAIT_S,
  newSecret,
} from '../../../plugins/tree-web/skills/tree-web/scripts/shared/contract';

/** A run's record, as far as the tests read it. */
export interface Run<T = unknown> {
  id: string;
  chain: string;
  pane?: string;
  state: string;
  ok: boolean;
  pid?: number;
  input?: unknown;
  steps: { name: string; ok: boolean; note?: string }[];
  output?: T | null;
}
/** Its `output` for a step's run. */
export interface RunOutput {
  pane: string;
  exit: number;
  tail: string[];
  result: { level: string; text: string };
}
interface AskResult {
  ask: string;
  answer: string;
  [field: string]: unknown;
}

async function asking(root: string, work: (ask: Ask) => Promise<unknown>) {
  const env = { ...process.env, TREE_WEB_ROOT: root, TREE_WEB_PORT: freePort() };
  const app = startApp(env, 'runs.suite');
  try {
    return await work((path, body) => askApp({ root, port: Number(app.port) }, path, body));
  } finally {
    app.stop();
  }
}
async function working(root: string, s: string, work: (ask: Ask) => Promise<unknown>) {
  const said = await asking(root, work);
  const file = join(root, s, 'runs', `${String(field(said, 'id'))}.json`);
  return JSON.parse(readFileSync(file, 'utf8')) as Run;
}

/** `tw shot`. */
export const shot = async (
  root: string,
  s: string,
  file: string,
  o: Parameters<typeof sendShot>[3],
) =>
  (await asking(root, (ask) => sendShot(ask, `/api/s/${s}`, file, o))) as {
    asset: string;
    pane: string;
    shots: number;
  };
/**
 * `tw ask`: `spec` (a form of `POST asks`) asked by the agent part from the app at `origin`, which runs
 * already and is to answer the page too; resolves with how it ended. `onAsked` gets the id once it is asked.
 */
export async function ask(
  root: string,
  s: string,
  { origin, ...spec }: { origin: string } & Record<string, unknown>,
  onAsked?: (id: string) => void,
): Promise<AskResult> {
  const app = { root, port: Number(new URL(origin).port) };
  const path = `/api/s/${s}/asks` as const;
  const asked = await askApp(app, path, { key: newSecret(), ...spec });
  let result = field(asked, 'result');
  if (result === undefined) onAsked?.(String(field(asked, 'ask')));
  while (result === undefined)
    result = field(
      await askApp(app, `${path}/${String(field(asked, 'ask'))}?wait=${String(WAIT_S)}`),
      'result',
    );
  return result as AskResult;
}

/** The user approves ask `id` with `key` on the page of the app at `origin`; its answer. */
export async function approveOnPage(
  { root, origin, key }: { root: string; origin: string; key: Awaited<ReturnType<typeof softKey>> },
  s: string,
  id: string,
): Promise<Response> {
  const web = browser();
  web.letIn(Number(new URL(origin).port), root);
  const at = `${origin}/api/s/${s}/asks/${id}`;
  const { shown } = (await (await web.fetch(new URL(at))).json()) as { shown: string };
  const asked = await web.post(new URL(`${at}/challenge`), { shown }, true);
  if (!asked.ok) return asked;
  const { challenge } = (await asked.json()) as { challenge: string };
  const assertion = await key.sign(challenge, origin);
  return web.post(new URL(`${at}/answer`), { answer: 'approve', assertion }, true);
}

/** What `tw mr` prints. */
interface MrText {
  pane: string;
  file: string;
  text: string;
  assets: { name: string; path: string }[];
  next?: string;
  local_links?: string[];
  screens_left_out?: string[];
  elsewhere?: string[];
}
/** `tw mr --draft` and `--final`; with `ask`, the final of that approval, by the app at `origin`. */
export const mrDraft = async (
  root: string,
  s: string,
  repo: string,
  { ask: id, origin = '', ...o }: MrParts & { ask?: string; origin?: string },
): Promise<MrText> =>
  (id === undefined
    ? await asking(root, (ask) => sendMr(ask, `/api/s/${s}`, repo, o))
    : field(
        await askApp({ root, port: Number(new URL(origin).port) }, `/api/s/${s}/act`, {
          ...{ do: 'mr-final', repo, ask: id, uploads: o.uploads },
        }),
        'mr',
      )) as MrText;

export interface SessionSpec {
  issue: string | string[];
  repos: { name: string; path: string; ref: string }[];
  steps: Record<string, { repo: string; cmd: string }>;
  template?: string;
}
/** `glab`: the one that stands in, for this call. */
export async function newSession(root: string, s: string, spec: SessionSpec, glab?: string) {
  const before = process.env.TREE_WEB_GLAB;
  if (glab !== undefined) process.env.TREE_WEB_GLAB = glab;
  try {
    return await working(root, s, (ask) =>
      runCollect(
        { ask, at: `/api/s/${s}`, env: {} },
        {
          ...spec,
          issue: [spec.issue].flat(),
          steps: Object.entries(spec.steps).map(([name, d]) => `${d.repo}:${name}=${d.cmd}`),
        },
      ),
    );
  } finally {
    if (before !== undefined) process.env.TREE_WEB_GLAB = before;
    else if (glab !== undefined) Reflect.deleteProperty(process.env, 'TREE_WEB_GLAB');
  }
}

export const runStep = async (
  root: string,
  s: string,
  step: string,
  { re, begun }: { re?: string; begun?: () => void } = {},
) =>
  (await working(root, s, (ask) =>
    runIt({ ask, at: `/api/s/${s}`, env: { ...process.env }, begun }, { step, re }),
  )) as Run<RunOutput>;

export const deploy = (
  root: string,
  s: string,
  apps: { repo: string; target: string }[],
  { minutes }: { minutes: number },
) =>
  working(root, s, (ask) =>
    runDeploy({ ask, at: `/api/s/${s}`, env: { ...process.env } }, { apps, minutes }),
  );

/** `ladder`, with `before` called before each rung is asked for. */
export const runLadderOf = (
  root: string,
  s: string,
  steps: string[],
  before: (rung: number) => void,
) =>
  working(root, s, (ask) => {
    const at = `/api/s/${s}` as const;
    const asking: Ask = (path, body) => {
      const rung = field(body, 'rung');
      if (typeof rung === 'number') before(rung);
      return ask(path, body);
    };
    return runLadder({ ask: asking, at, env: { ...process.env } }, { steps }, false);
  });
