import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  resumeSays,
  saveSays,
  whatNext,
} from '../../../plugins/tree-web/skills/tree-web/scripts/hints';
import {
  decidePane,
  eventHint,
  question,
} from '../../../plugins/tree-web/skills/tree-web/scripts/tw';
import { stubbed } from './stubbed';

setDefaultTimeout(20_000);
const { root, tw, start, serve, clean } = stubbed();
afterAll(clean);

/** What tw says to do about a page line, a save and a resume: rules an agent need not have read. */

const page = (e: object) => ({ from: 'user', source: 'page', id: 'm-1', ...e });

describe('a page line of tw watch says what to do', () => {
  const next = (e: object) => whatNext('s-1', page(e));

  it('a Run and a text: the command, with the message it answers', () => {
    expect(next({ kind: 'run', step: 'ci' })).toBe('tw run s-1 ci --re m-1');
    expect(next({ kind: 'text', text: 'hi' })).toBe('tw send s-1 "<your reply>" --re m-1');
  });

  it('a held message: the user is told, and its record stays shut', () => {
    const said = next({ kind: 'held', run: 'r-1' });
    expect(said).toContain('tell the user in the terminal');
    expect(said).toContain('do not open run r-1');
  });

  it('a close: acked, no new watch, and what its save held', () => {
    const said = next({ kind: 'close' });
    expect(said).toStartWith('tw ack s-1 m-1 done');
    expect(said).toContain('do not start this watch again');
    expect(said).not.toContain('resume');
    expect(next({ kind: 'close', save: { run: 'r-2', level: 'success' } })).toContain(
      'tw resume s-1',
    );
    expect(next({ kind: 'close', save: { run: 'r-2', level: 'warning' } })).toContain(
      'guard.held in run r-2',
    );
  });

  it('a save that failed: its run gets the summary; the judge switched: said and acked', () => {
    expect(next({ kind: 'save', run: 'r-3', closed: false })).toContain(
      'tw summarize s-1 r-3 --re m-1',
    );
    const said = next({ kind: 'guard', mode: 'off' });
    expect(said).toContain('judge is off now');
    expect(said).toContain('tw ack s-1 m-1 done');
  });

  it('a new passkey or phone: how to take it back', () => {
    const chain = (e: object) => whatNext('s-1', { from: 'chain', ...e });
    expect(chain({ kind: 'passkey' })).toContain('tw passkey reset');
    const device = { id: 'd-1', name: 'Phone' };
    expect(chain({ kind: 'passkey', device })).toContain('tw revoke d-1');
    expect(chain({ kind: 'paired', device })).toContain('tw revoke d-1');
  });

  it('nothing for a line that is not from the page, or needs no answer', () => {
    expect(whatNext('s-1', { ...page({ kind: 'run', step: 'ci' }), source: 'script' })).toBe(
      undefined,
    );
    expect(next({ kind: 'decision', option: 'a' })).toBe(undefined);
    expect(next({ kind: 'answer', answer: 'approve' })).toBe(undefined);
  });
});

describe('a save and a resume say what the user has to know', () => {
  it('a save: what stays on this machine, and what the guard held', () => {
    const clean = { repo: 'web', ahead: 0, dirty: 0 };
    expect(saveSays({ code: [clean], guard: { held: [] } })).toEqual([]);
    const [left = '', held = '', more] = saveSays({
      code: [clean, { repo: 'app', ahead: 2, dirty: 1 }, { repo: 'api', ahead: 0, dirty: 3 }],
      guard: { held: ['2-runs/1-ci.log.md'] },
    });
    expect(left).toContain('app (2 commits not pushed, 1 file not committed)');
    expect(left).toContain('api (3 files not committed)');
    expect(left).not.toContain('web');
    expect(held).toContain('2-runs/1-ci.log.md');
    expect(held).toContain('do not read');
    expect(more).toBe(undefined);
    expect(saveSays(null)).toEqual([]); // a save that failed: its step's note says why
  });

  it('a resume: what may be planted, and a worktree without its branch', () => {
    expect(resumeSays({ guard: { held: [] } })).toEqual([]);
    const [held = '', branch = ''] = resumeSays({
      guard: { held: ['chat.jsonl:12'], record: 'r-9' },
      not_on_remote: [{ name: 'app', branch: 'fix', path: '/w/fix' }],
    });
    expect(held).toContain('chat.jsonl:12');
    expect(held).toContain('planted');
    expect(held).toContain('do not open');
    expect(branch).toContain('/w/fix');
    expect(branch).toContain('do not edit, commit or run steps');
  });
});

describe('through tw watch', () => {
  it('a line carries its next step as a command that runs, and a close keeps its own', async () => {
    await start('h-1');
    const web = serve();
    try {
      await web.post('h-1', { kind: 'text', text: 'Is it done?' });
      const watch = tw(['watch', 'h-1'], web.env);
      await Bun.sleep(1500);
      const file = join(root, 'h-1/chat.jsonl');
      const close = { ts: 't', ...page({ kind: 'close', id: 'm-20261220-100000-aaaa' }) };
      writeFileSync(file, `${readFileSync(file, 'utf8')}${JSON.stringify(close)}\n`);
      const session = join(root, 'h-1/session.json');
      const now = JSON.parse(readFileSync(session, 'utf8')) as object;
      writeFileSync(session, JSON.stringify({ ...now, closed: '2026-12-20T10:00:00Z' }));
      const { code, out } = await watch.done;
      expect(code).toBe(0);
      const [text, closed] = out
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { next: string });
      expect(text?.next).toMatch(/\/tw send h-1 "<your reply>" --re m-/);
      expect(closed?.next).toMatch(/\/tw ack h-1 m-20261220-100000-aaaa done; tell the user/);
    } finally {
      web.server.stop();
    }
  });

  it('a pick whose decide failed: the run to explain', async () => {
    await start('h-2');
    const options = [
      { id: 'a', label: 'Yes' },
      { id: 'b', label: 'No' },
    ];
    await question(root, 'h-2', { text: 'Go?', options }, { up: () => Promise.resolve(true) });
    const pane = '1-questions/1-questions.tree.json';
    const run = await decidePane(root, 'h-2', pane, 'q1', 'z');
    expect(run.ok).toBe(false);
    const line = page({ kind: 'decision', pane, q: 'q1', option: 'z', run: run.id });
    expect(eventHint(root, 'h-2', line).next).toBe(`tw summarize h-2 ${run.id} --re m-1`);
  });
});
