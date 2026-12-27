import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import {
  beat,
  GRACE_MS,
  isWatched,
  unwatched,
  WATCHING_DIR,
} from '../../../plugins/tree-web/skills/tree-web/scripts/watching';
import { stubbed } from './stubbed';

/** Who watches a session: the heartbeat of `tw watch`, and who says so when there is none. */

setDefaultTimeout(20_000);
const { root, tw, start, serve, clean } = stubbed();
let page: ReturnType<typeof serve>;
beforeAll(async () => {
  for (const s of ['w-1', 'w-2']) await start(s);
  page = serve();
});
afterAll(() => {
  page.server.stop();
  clean();
});

const file = (s: string) => join(root, WATCHING_DIR, s);
const age = (path: string, ms: number) => {
  const at = new Date(Date.now() - ms);
  utimesSync(path, at, at);
};
const run = (args: string[]) => tw(args, page.env).done;
const said = async (s: string) => {
  const list = (await page.get('sessions')) as {
    id: string;
    unwatched?: { text: string; paste: string };
  }[];
  return list.find((x) => x.id === s)?.unwatched;
};
const until = async (ok: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 200; i++) {
    if (await ok()) return true;
    await Bun.sleep(50);
  }
  return false;
};

describe('who watches a session', () => {
  it('tw watch leaves a heartbeat, and brief and sessions stop printing its command', async () => {
    const command =
      /watch: none is running, .*Monitor: TREE_WEB_ROOT=\S+ \S+\/tree-web\/tw watch w-1\n/;
    expect((await run(['brief', 'w-1'])).out).toMatch(command);
    expect((await run(['sessions'])).out).toMatch(
      /w-1 · .* · no watch: TREE_WEB_ROOT=\S+ \S+\/tree-web\/tw watch w-1\n/,
    );
    const watch = tw(['watch', 'w-1'], page.env);
    expect(await until(() => existsSync(file('w-1')))).toBe(true);
    expect((await run(['brief', 'w-1'])).out).not.toContain('watch: none');
    const listed = JSON.parse((await run(['sessions', '--json'])).out) as object[];
    expect(listed.find((x) => 's' in x && x.s === 'w-1')).not.toHaveProperty('watch');
    expect(listed.find((x) => 's' in x && x.s === 'w-2')).toHaveProperty('watch');
    watch.kill();
    await watch.done;
    age(file('w-1'), GRACE_MS / 2);
    expect((await run(['brief', 'w-1'])).out).toMatch(command);
  });

  it('the page hears it only after the grace, and again when a watch is back', async () => {
    beat(root, 'w-2');
    age(file('w-2'), GRACE_MS / 2);
    expect(isWatched(root, 'w-2')).toBe(false);
    expect(await said('w-2')).toBeUndefined();
    await Bun.sleep(200); // the server's poll has seen it watched
    const { told, end } = await page.events('w-2/session.json');
    age(file('w-2'), GRACE_MS + 1000);
    expect(await told()).toBe(true);
    const heard = await said('w-2');
    expect(heard?.text).toContain('What you send waits until Claude picks this session up');
    expect(heard?.paste).toMatch(
      /^Continue tree-web session w-2: run .*\/tree-web\/tw brief w-2 and go on/,
    );
    beat(root, 'w-2');
    expect(await told()).toBe(true);
    expect(await said('w-2')).toBeUndefined();
    await end();
  });

  it('a session never watched gets the grace from its start', () => {
    mkdirSync(join(root, 'w-3'));
    expect(unwatched(root, 'w-3')).toBeUndefined();
    const made = join(root, 'w-1', 'session.json');
    expect(readFileSync(made, 'utf8')).toContain('"title"');
  });
});
