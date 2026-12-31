import { afterAll, expect, it, setDefaultTimeout } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { stubbed } from './stubbed';
import { runStep } from './runs.suite';

/** What a step's run says when the shell's exit code says too little (a pipe, a child left running). */

setDefaultTimeout(20_000);
const { root, repo, tw, start, clean } = stubbed();
afterAll(clean);
const step = (s: string, name: string, cmd: string) =>
  tw(['step', 'add', s, `app:${name}=${cmd}`]).done;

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
