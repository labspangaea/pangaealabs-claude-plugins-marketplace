import { afterAll, expect, it, setDefaultTimeout, spyOn } from 'bun:test';
import { watch, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import { startServer } from '../../../plugins/tree-web/skills/tree-web/scripts/tw';
import { stubbed } from './stubbed';
import { git, pageTokenOf, write } from './testkit';

/** A folder the system can't watch (Linux: more folders than inotify's limit) is polled, and named. */

setDefaultTimeout(20_000);
const { root, repo, start, clean } = stubbed();
afterAll(clean);

const NO_SPACE = Object.assign(
  new Error('ENOSPC: System limit for number of file watchers reached'),
  {
    code: 'ENOSPC',
  },
);
/** node:fs's watch, but the watch of `path` fails: at once, or as an `error` event soon after. */
const failing = (path: string, late: boolean) =>
  ((dir: string, o: { recursive: true }, on: () => void): FSWatcher => {
    if (dir !== path) return watch(dir, o, on);
    if (!late) throw NO_SPACE;
    const w = watch(dir, o, () => undefined); // tells nothing any more
    setTimeout(() => {
      w.emit('error', NO_SPACE);
      w.emit('error', NO_SPACE);
    }, 10);
    return w;
  }) as typeof watch;

it('a repo or a root that can’t be watched is named once, and its changes still show', async () => {
  await start('big');
  const top = git(repo, 'rev-parse', '--show-toplevel');
  for (const [path, late] of [
    [top, false],
    [top, true],
    [root, false],
  ] as const) {
    const errors = spyOn(console, 'error').mockImplementation(() => undefined);
    const server = startServer({ root, port: 0, pollMs: 100, watch: failing(path, late) });
    try {
      write(repo, { 'src/a.ts': `export const changed = ${String(Date.now())};\n` });
      write(join(root, 'big'), { '0-issue/9-new.md': 'new' });
      let seen = '';
      for (let i = 0; i < 50 && !seen.includes('src/a.ts'); i++) {
        await Bun.sleep(100);
        seen = await (
          await fetch(new URL('/api/s/big/changes', server.url), {
            headers: { 'X-Tree-Web-Token': pageTokenOf(root) },
          })
        ).text();
      }
      expect(seen).toContain('src/a.ts');
      const said = errors.mock.calls.map((c) => String(c[0]));
      expect(said).toEqual([
        `${path} is not watched (ENOSPC: System limit for number of file watchers reached): what changes in it shows at the next poll, every 0.1 s, not at once. On Linux, raise fs.inotify.max_user_watches and start tw again`,
      ]);
    } finally {
      errors.mockRestore();
      server.stop();
      git(repo, 'checkout', '-q', '.');
    }
  }
});
