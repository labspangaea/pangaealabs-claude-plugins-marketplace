import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { stubbed } from './stubbed';

/** Questions to the user: `tw question`, the hooks, `tw decide --new` and why a question matters. */

setDefaultTimeout(20_000);
const { dirs, repo, tw, start, serve, clean } = stubbed();
let page: ReturnType<typeof serve>;
beforeAll(async () => {
  await start('q-1');
  page = serve();
});
afterAll(() => {
  page.server.stop();
  clean();
});

interface Pending {
  items: {
    q: string;
    text: string;
    context?: string;
    pane: string;
    options: { id: string; label: string; recommended?: true }[];
  }[];
}
const pending = async (s: string) => ((await page.get(`s/${s}/pending`)) as Pending).items;

const run = async (args: string[], more = {}, stdin = '') =>
  tw(args, { ...page.env, ...more }, stdin).done;

describe('the hooks', () => {
  const HOOK = resolve(import.meta.dir, '../../../plugins/tree-web/hooks/tw-hook.sh');
  const hook = async (event: object, more: Record<string, string> = {}) => {
    const p = Bun.spawn([HOOK], {
      env: { ...process.env, ...page.env, ...more },
      stdin: Buffer.from(JSON.stringify({ cwd: join(repo, 'src'), ...event })),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [code, out, err] = await Promise.all([
      p.exited,
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
    ]);
    expect({ code, err }).toEqual({ code: 0, err: '' });
    return out;
  };
  const dialog = (header = 'Route', question = "Keep the user's\nroute?") => ({
    hook_event_name: 'PreToolUse',
    tool_name: 'AskUserQuestion',
    tool_input: {
      questions: [
        {
          header,
          question,
          multiSelect: false,
          options: [
            { label: 'Keep (Recommended)', description: 'Old links work' },
            { label: 'Drop', description: '' },
          ],
        },
      ],
    },
  });

  it('a dialog in an open session’s folder is refused, with a command that runs as it is', async () => {
    const said = JSON.parse(await hook(dialog())) as {
      hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string };
    };
    expect(said.hookSpecificOutput.permissionDecision).toBe('deny');
    const command = said.hookSpecificOutput.permissionDecisionReason.split('\n')[1] ?? '';
    const p = Bun.spawn(['sh', '-c', command], {
      env: { ...process.env, ...page.env },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(await p.exited).toBe(0);
    const item = (await pending('q-1')).find((x) => x.text === "Keep the user's route?");
    expect(item?.options).toEqual([
      { id: 'a', label: 'Keep: Old links work', recommended: true },
      { id: 'b', label: 'Drop' },
    ]);
  });

  it('a start says where questions go, in one line', async () => {
    const said = await hook({ hook_event_name: 'SessionStart', source: 'startup' });
    expect(said.trim().split('\n')).toHaveLength(1);
    expect(said).toContain('question q-1');
  });

  it('says nothing for another folder, a dead page, the terminal header, another tool, no bun and no tree-web', async () => {
    const elsewhere = dirs.temp('tw-else-');
    const start = { hook_event_name: 'SessionStart' };
    expect(await hook({ ...dialog(), cwd: elsewhere })).toBe('');
    expect(await hook({ ...start, cwd: elsewhere })).toBe('');
    expect(await hook(dialog(), { TREE_WEB_PORT: '1' })).toBe('');
    expect(await hook(start, { TREE_WEB_PORT: '1' })).toBe('');
    expect(await hook(dialog('terminal'))).toBe('');
    expect(await hook(dialog('terminal-only'))).toBe('');
    expect(await hook({ ...dialog(), tool_name: 'Bash' })).toBe('');
    expect(await hook(dialog(), { PATH: '/usr/bin:/bin' })).toBe('');
    expect(await hook(dialog(), { TREE_WEB_ROOT: join(elsewhere, 'none') })).toBe('');
    expect(await hook({ cwd: 7 })).toBe('');
  });

  it('tw sessions lists the open ones for a folder, a closed one never', async () => {
    const all = JSON.parse((await run(['sessions', '--json'])).out) as object[];
    expect(all).toMatchObject([{ s: 'q-1', page: 'up' }]);
    const here = await run(['sessions', '--cwd', realpathSync(repo)]);
    expect(here.out).toContain('q-1 · T · page up');
    expect((await run(['sessions', '--cwd', dirs.temp('tw-no-')])).out).toBe('');
  });
});
