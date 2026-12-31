/**
 * `tw shot`, `tw mr` and the count of failed commands over the two parts: what the app takes
 * of the agent part, what it refuses, and what is on disk then.
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { askApp } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/appclient';
import { countFailed } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/asks';
import { stubbed } from './stubbed';
import { refusal } from './agentkit';
import { freePort } from './testkit';

setDefaultTimeout(30_000);
const { dirs, root, tw, twIn, start, serve, clean } = stubbed();
const S = 'ship';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
const GIF = Buffer.from('GIF89a-one');
let page: ReturnType<typeof serve>;
let ask: (path: `/${string}`, body?: object) => Promise<unknown>;
beforeAll(async () => {
  await start(S);
  page = serve();
  ask = (path, body) => askApp({ root, port: page.server.port }, path, body);
});
afterAll(() => {
  page.server.stop();
  clean();
});

const assets = () => {
  const dir = join(root, S, 'assets');
  return existsSync(dir) ? readdirSync(dir) : [];
};

it('tw shot sends a PNG as a smaller WebP, and an image over 10 MB not at all', async () => {
  const file = join(dirs.temp('tw-shot-'), 'a.png');
  writeFileSync(file, await new Bun.Image(PNG).resize(640, 400).png().bytes());
  const call = ['shot', S, file, '--screen', 'M', '--role', 'C', '--when', 'after'];
  const good = await tw(call, page.env).done;
  expect(good).toMatchObject({ code: 0, err: '' });
  const { asset } = JSON.parse(good.out) as { asset: string };
  expect(asset).toEndWith('.webp');
  expect(assets()).toContain(asset);
  writeFileSync(file, Buffer.concat([GIF, Buffer.alloc(10 * 1024 * 1024)]));
  const big = await tw(call, page.env).done;
  expect(big).toEqual({ code: 1, out: '', err: 'the image is over 10 MB\n' });
});

const LOG = join(root, '.commands.jsonl');
const counted = () => (existsSync(LOG) ? readFileSync(LOG, 'utf8').trim().split('\n') : []);

it('a failed command is counted once by its verb and exit code, one that worked is not', async () => {
  const before = counted().length;
  expect((await tw(['send', S, 'secret words', '--re', 'm-1'], page.env).done).code).toBe(2);
  expect((await tw(['secret-verb'], page.env).done).code).toBe(2);
  expect((await tw(['brief', S], page.env).done).code).toBe(0);
  const lines = counted().slice(before);
  expect(lines.map((l) => JSON.parse(l) as unknown)).toEqual([
    { ts: expect.any(String) as string, verb: 'send', exit: 2 },
    { ts: expect.any(String) as string, verb: 'other', exit: 2 },
  ]);
  const wrong = [
    { exit: 0 },
    { exit: 1.5 },
    { exit: 256 },
    { exit: 1, args: 'x' },
    { exit: 1, verb: 'my words' },
    {},
  ];
  for (const more of wrong)
    expect((await refusal(ask('/api/act', { do: 'failed', verb: 'send', ...more }))).code).toBe(
      'usage',
    );
  expect(counted()).toHaveLength(before + 2);
});

it('a count that can’t be made changes nothing: no app is started, and a silent one is not waited for', async () => {
  const env = { ...process.env, TREE_WEB_PORT: freePort() };
  const off = await twIn(env, ['secret-verb']).done;
  expect(off).toMatchObject({ code: 2, out: '' });
  expect(off.err).not.toContain('starting it');
  await expect(fetch(`http://127.0.0.1:${env.TREE_WEB_PORT}/health`)).rejects.toThrow();
  const silent = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Promise<Response>(() => undefined),
  });
  try {
    const from = performance.now();
    await countFailed({ root, port: silent.port ?? 0 }, 'send', 1);
    expect(performance.now() - from).toBeLessThan(700);
    const said = await twIn({ ...env, TREE_WEB_PORT: String(silent.port) }, ['secret-verb']).done;
    expect(said).toEqual(off);
  } finally {
    void silent.stop(true); // it never ends while a request waits
  }
});
