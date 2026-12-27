import { afterAll, expect, it, setDefaultTimeout } from 'bun:test';
import { existsSync, readFileSync, readdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import {
  ladder,
  mrDraft,
  runStep,
  splitWindow,
} from '../../../plugins/tree-web/skills/tree-web/scripts/tw';
import { stubbed } from './stubbed';
import { git, write } from './testkit';

/** What a step's run says when the shell's exit code says too little (a pipe, a child left running). */

setDefaultTimeout(20_000);
const { dirs, root, repo, tw, start, clean } = stubbed();
afterAll(clean);
/** A port nothing listens on now. */
const freePort = async (): Promise<number> => {
  const srv = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() });
  const { port } = srv;
  await srv.stop(true);
  return port ?? 0;
};
const FAILS = `printf ' 0 pass\\n 1 fail\\nRan 1 test across 1 file. [5.00ms]\\n' | cat`;
const step = (s: string, name: string, cmd: string) =>
  tw(['step', 'add', s, `app:${name}=${cmd}`]).done;

it('a step whose log shows an error is ✗ although the shell exits 0, and the ladder stops there', async () => {
  await start('pipe');
  await step('pipe', 't', FAILS);
  await step('pipe', 'a', 'echo fine');
  expect((await tw(['run', 'pipe', 't']).done).code).toBe(1);
  const run = await ladder(root, 'pipe', ['t', 'a']);
  expect(run).toMatchObject({
    ok: false,
    output: {
      rungs: [
        { step: 't', level: 'error' },
        { step: 'a', run: null, text: 'not run: an earlier rung failed' },
      ],
    },
  });
});

it('the MR shows each rung as its latest run left it, with that run’s commit and time', async () => {
  await start('late');
  await step('late', 't', 'test ! -e broken');
  await step('late', 'a', 'echo fine');
  expect((await ladder(root, 'late', ['t', 'a'])).ok).toBe(true);
  write(repo, { broken: '' });
  expect((await runStep(root, 'late', 't')).ok).toBe(false);
  git(repo, 'clean', '-fq');
  const mr = await mrDraft(root, 'late', 'app', {});
  const text = readFileSync(mr.file, 'utf8');
  const sha = git(repo, 'rev-parse', '--short=7', 'HEAD');
  expect(text).toMatch(new RegExp(`\\| t \\|.*\\| ✗ .*${sha} \\+ uncommitted changes, 20\\d\\d-`));
  expect(text).toMatch(new RegExp(`\\| a \\|.*\\| ✓ .*${sha}, 20\\d\\d-`));
});

it('a step that leaves a child holding its output ends soon, says so, and the child is stopped', async () => {
  await start('child');
  await step('child', 't', '(sleep 15; touch late) & echo done');
  const from = Date.now();
  const run = await runStep(root, 'child', 't');
  expect(Date.now() - from).toBeLessThan(8000);
  expect(run).toMatchObject({ ok: true, output: { exit: 0, tail: ['done'] } });
  expect(run.output?.result).toMatchObject({ level: 'warning' });
  expect(run.output?.result.text).toContain('left a process running');
  await Bun.sleep(100);
  expect(Bun.spawnSync(['pgrep', '-f', 'sleep 15; touch late']).exitCode).toBe(1);
  expect(existsSync(join(repo, 'late'))).toBe(false);
});

it('a log gitleaks never read says so in the run', async () => {
  await start('noleaks');
  await step('noleaks', 't', 'echo fine');
  const { out } = await tw(['run', 'noleaks', 't'], { TREE_WEB_GITLEAKS: '/nowhere/gitleaks' })
    .done;
  const run = JSON.parse(out) as { ok: boolean; steps: { name: string; note?: string }[] };
  expect(run.ok).toBe(true);
  expect(run.steps.find((x) => x.name === 'guard')?.note).toMatch(
    /gitleaks did not read the log.*brew install gitleaks/,
  );
});

it('without ps and the tools, the server stays up with a run going, `tw up` names what to install and `tw down` stops it', async () => {
  await start('bare');
  await step('bare', 't', 'sleep 6');
  const bin = dirs.temp('tw-bin-');
  for (const x of ['git', 'sh', 'sleep']) symlinkSync(Bun.which(x) ?? '', join(bin, x));
  const env = {
    PATH: bin,
    TREE_WEB_PORT: String(await freePort()),
    TREE_WEB_GITLEAKS: 'gitleaks',
  };
  const run = tw(['run', 'bare', 't']);
  const up = await tw(['up'], env).done;
  try {
    expect(up).toMatchObject({ code: 0 });
    expect(up.err).toMatch(/gitleaks is not installed \(brew install/);
    await Bun.sleep(4000); // longer than the timer that looks at the runs
    const health = await fetch(`http://localhost:${env.TREE_WEB_PORT}/health`);
    expect(health.status).toBe(200);
  } finally {
    expect(await tw(['down'], env).done).toMatchObject({ code: 0 });
  }
  await expect(fetch(`http://localhost:${env.TREE_WEB_PORT}/health`)).rejects.toThrow();
  expect((await run.done).out).toContain('"ok": true');
});

it('a refresh keeps the panes the user put beside the issue, and drops only an issue’s that left', async () => {
  const issue = (...ids: number[]) => [
    '--repo',
    `app=${repo}@HEAD`,
    ...ids.flatMap((i) => ['--issue', `app#${String(i)}`]),
  ];
  await tw(['new-session', 'keep', ...issue(7, 8)]).done;
  await splitWindow(root, 'keep', 0, 'findings', 'md', 'mine');
  await splitWindow(root, 'keep', 0, 'app-9', 'md', 'mine too');
  expect((await tw(['new-session', 'keep', ...issue(7)]).done).code).toBe(0);
  expect((await tw(['new-session', 'keep', ...issue(8, 7)]).done).code).toBe(0);
  const names = readdirSync(join(root, 'keep/0-issue')).map((f) => f.replace(/^\d+-/, ''));
  expect(names.sort()).toEqual(['app-7.md', 'app-8.md', 'app-9.md', 'findings.md']);
});
