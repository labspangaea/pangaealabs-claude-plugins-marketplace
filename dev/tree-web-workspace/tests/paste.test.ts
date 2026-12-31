/**
 * What the page gives the user to paste (paste.ts, app/launcher.ts): into a terminal only commands of the
 * app's own program, which run as they are; into Claude Code a sentence that names the session. No path
 * of a program in either came from a request.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { APP_DIR } from './app.suite';
import { stubbed } from './stubbed';
import { write } from './testkit';

setDefaultTimeout(40_000);
const { root, tw, start, serve, clean } = stubbed();
let page: ReturnType<typeof serve>;
beforeAll(async () => {
  await start('s-1');
  page = serve();
});
afterAll(() => {
  page.server.stop();
  clean();
});

describe('a command of the app’s own program', () => {
  it('is not what tw prints for the agent: that names tw, with its path', async () => {
    write(root, {
      '.guard-down.json': JSON.stringify({ kind: 'setup', part: 'judge', at: Date.now() }),
    });
    const { out } = await tw(['brief', 's-1'], page.env).done;
    expect(out).toMatch(/^guard: .* TREE_WEB_ROOT=\S+ .*\/tree-web\/tw guard --install$/m);
    expect(out).not.toContain(join(APP_DIR, 'app/tree-web'));
    const code = await tw(['step', 'confirm', 's-1', 'abc'], page.env).done;
    expect(code.code).toBe(2);
    expect(code.err).toMatch(/\/tree-web\/tw step confirm s-1 --bell/);
  });
});
