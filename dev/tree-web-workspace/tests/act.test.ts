/**
 * What the agent part may do and read through the server (`act`, `read`, jobs): each `do` with its
 * own fields and no other, what an answer holds, how large a body may be, and slow work.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { newSecret } from '../../../plugins/tree-web/skills/tree-web/scripts/shared/contract';
import { askApp } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/appclient';
import { field } from '../../../plugins/tree-web/skills/tree-web/scripts/shared/narrow';
import { startServer } from './app.suite';
import { stubbed } from './stubbed';
import { refusal } from './agentkit';

setDefaultTimeout(20_000);
const JOB_WAIT_MS = 300;
const S = 'x-1';
const { root, start, clean } = stubbed();
let srv: ReturnType<typeof startServer>;
beforeAll(async () => {
  await start(S);
  srv = startServer({ root, port: 0, lanPort: 0, setupPort: 0, jobWaitMs: JOB_WAIT_MS });
});
afterAll(() => {
  srv.stop();
  clean();
});

const ask = (path: `/${string}`, body?: object) => askApp({ root, port: srv.port }, path, body);
const PROFILE = new Set<string>([
  'config',
  'lesson-add',
  'lesson-propose',
  'lesson-set',
  'render',
  'failed',
  'resume',
  'guard-selftest',
  'guard-install',
]);
/** `job: ''` in `fields` stands for a new job. */
const act = (name: string, fields: object = {}) =>
  ask(PROFILE.has(name) ? '/api/act' : `/api/s/${S}/act`, {
    do: name,
    ...fields,
    ...(field(fields, 'job') === '' ? { job: newSecret() } : {}),
  });
const chat = () => readFileSync(join(root, S, 'chat.jsonl'), 'utf8');

describe('act and read', () => {
  it('a text that waits for the judge is answered later, once, and a lost job says so', async () => {
    process.env.JUDGE_MS = '1500';
    try {
      const before = chat().split('\n').length;
      expect(await act('send', { text: 'a slow one' })).toHaveProperty('ts');
      expect(chat().split('\n').length).toBe(before + 1);
      const waits = refusal(act('send', { text: 'nobody hears the end of it' }));
      await Bun.sleep(JOB_WAIT_MS * 2);
      srv.stop();
      expect((await waits).message).toContain('it may have done this already');
    } finally {
      delete process.env.JUDGE_MS;
      srv = startServer({ root, port: 0, lanPort: 0, setupPort: 0, jobWaitMs: JOB_WAIT_MS });
    }
    expect(await refusal(ask('/api/jobs/none'))).toMatchObject({ code: 'none' });
  });
});
