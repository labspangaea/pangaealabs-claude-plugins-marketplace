import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  blocked,
  clearOutage,
  failureOf,
  limited,
  nextStep,
  noteOutage,
  outageOf,
} from '../../../plugins/tree-web/skills/tree-web/scripts/outage';
import { stubbed } from './stubbed';

/**
 * The guard's judge down, by kind, with a stub judge that fails as MODE says (a line per call: the
 * first word of each line of the file is one call's mode, the last one stays) and counts its starts.
 */

setDefaultTimeout(30_000);
const { root, stub, tw, start, serve, clean } = stubbed();
const MODE = join(stub, 'mode');
const CALLS = join(stub, 'calls');
const RECORD = join(root, '.guard-down.json');
const HOUR = 3_600_000;
const inSeconds = (ms: number) => Math.floor((Date.now() + ms) / 1000);
const LIMIT = (ms: number) =>
  `claude -p exited 1 (rate_limit resets=${String(inSeconds(ms))}): You've hit your limit`;
const NO_NETWORK = 'claude -p exited 1: Unable to connect to API (ENOTFOUND)';

writeFileSync(
  join(stub, 'judge'),
  `#!/usr/bin/env bun
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const input = await Bun.stdin.text();
const selftest = process.argv.includes('--selftest');
const items = selftest ? [{ id: 'benign' }] : JSON.parse(input).items;
appendFileSync(${JSON.stringify(CALLS)}, items.map((i) => i.id).join(',') + '\\n');
const [mode, ...rest] = readFileSync(${JSON.stringify(MODE)}, 'utf8').split('\\n');
if (rest.length) writeFileSync(${JSON.stringify(MODE)}, rest.join('\\n'));
if (mode === 'crash') { console.error('it broke'); process.exit(1); }
if (mode === 'hang') await Bun.sleep(60_000);
const results = items.map((i) => {
  const text = JSON.stringify(i);
  const bad = text.includes('HOLD-ME');
  const down = mode !== 'ok' && !bad && !text.includes('READ-ME');
  return { id: i.id, breached: bad || down, verdicts: [{ name: 'Privacy Guard', safety_level: bad || down ? 'unsafe' : 'safe', reason: 'r', ...(down ? { error: mode } : {}) }] };
});
console.log(JSON.stringify({ ok: mode === 'ok', results, ms: 1 }));
`,
);
chmodSync(join(stub, 'judge'), 0o755);

const judge = (...modes: string[]) => {
  writeFileSync(MODE, modes.join('\n'));
};
const calls = () => (existsSync(CALLS) ? readFileSync(CALLS, 'utf8').trim().split('\n') : []);
const run = (args: string[], more = {}) => tw(args, more).done;
const send = (text = 'the tests pass') => run(['send', 'o-1', text]);

let page: ReturnType<typeof serve>;
beforeAll(async () => {
  judge('ok');
  for (const s of ['o-1', 'o-2']) await start(s);
  page = serve();
});
beforeEach(() => {
  for (const f of [CALLS, RECORD]) rmSync(f, { force: true });
});
afterAll(() => {
  page.server.stop();
  clean();
});

describe('what an error tells of', () => {
  const now = new Date(2026, 11, 27, 14, 0).getTime();
  const at = (...x: [number, number, number, number, number]) => new Date(...x).getTime();
  const cli = (text: string) => failureOf(`claude -p exited 1: ${text}`, now);

  it('a usage limit with its reset, in each form the CLI has written it', () => {
    expect(cli("You've hit your limit · resets 3:45pm (Europe/Berlin)")).toEqual({
      kind: 'limit',
      resets: at(2026, 11, 27, 15, 45),
    });
    expect(cli('5-hour limit reached ∙ resets 1am').resets).toBe(at(2026, 11, 28, 1, 0));
    expect(cli("You've hit your weekly limit · resets Dec 30 at 12pm (Europe/Berlin)").resets).toBe(
      at(2026, 11, 30, 12, 0),
    );
    expect(cli("You've hit your weekly limit · resets Jan 2, 9am").resets).toBe(
      at(2027, 0, 2, 9, 0),
    );
    const epoch = Math.floor(now / 1000) + 60;
    expect(cli(`Claude AI usage limit reached|${String(epoch)}`).resets).toBe(epoch * 1000);
    expect(cli("You've hit your Sonnet limit · resets 3pm")).toMatchObject({ model: 'sonnet' });
  });

  it('a reset that is not told, just passed or far off is not known: no wait of a day or a year', () => {
    for (const text of [
      "You've hit your limit",
      "You've hit your limit · resets 1:55pm",
      "You've hit your limit · resets Foo 3 at 1pm",
      'Claude AI usage limit reached|9999999999',
    ])
      expect(cli(text)).toEqual({ kind: 'limit' });
  });

  it('signed out, no network, a timeout, a missing program, no environment, anything else', () => {
    expect(cli('Not logged in · Please run /login').kind).toBe('signed_out');
    expect(failureOf('claude -p exited 1 (authentication_failed): x').kind).toBe('signed_out');
    expect(failureOf(NO_NETWORK).kind).toBe('network');
    expect(failureOf('claude -p timed out after 45 s').kind).toBe('timeout');
    expect(failureOf('/x/judge timed out after 60000 ms').kind).toBe('timeout');
    expect(failureOf('gitleaks is not installed (brew install gitleaks)').kind).toBe('missing');
    expect(failureOf('the judge is not installed: run tw guard --install').kind).toBe('setup');
    expect(failureOf("python exited 1: ModuleNotFoundError: No module named 'x'").kind).toBe(
      'setup',
    );
    expect(cli('unrecognized model').kind).toBe('failed');
  });

  it("the judge's answer, which can quote the text it read, sets no limit", () => {
    const quoted = "no JSON in the judge's answer: 'usage limit reached|1798400000 /login'";
    expect(failureOf(quoted, now)).toEqual({ kind: 'failed' });
  });
});

describe('a usage limit', () => {
  it('is met once: until its reset no text of any session starts the judge, in the CLI or the server', async () => {
    judge(LIMIT(HOUR));
    const first = await send();
    expect(first.code).toBe(1);
    // Just before midnight the reset is tomorrow, and has its day: `Mon 28 Dec at 00:33`.
    expect(first.err).toMatch(/usage limit is reached until (\w+ \d+ \w+ at )?\d\d:\d\d/);
    expect(first.err.match(/^next: /gm)).toHaveLength(1);
    expect(first.err).toMatch(/next: do not send this again before .*\d\d:\d\d\. Tell the user/);
    expect(first.err).not.toMatch(/rewrite/);
    expect(calls()).toHaveLength(1);
    judge('ok');
    const second = await run(['send', 'o-2', 'another']);
    expect(second).toMatchObject({ code: 1, out: '' });
    expect(second.err).toContain('usage limit is reached until');
    const guard = await run(['guard', 'o-1', 'a text']);
    expect(guard.code).toBe(1);
    expect(JSON.parse(guard.out)).toMatchObject({ output: [{ ok: false, failed: true }] });
    expect(calls()).toHaveLength(1);
    const brief = (await run(['brief', 'o-2'])).out;
    expect(brief.match(/^guard: Messages and replies are blocked until .*$/gm)).toHaveLength(1);
    const list = (await page.get('sessions')) as { blocked?: { title: string; judge?: true } }[];
    expect(list.map((x) => x.blocked?.judge)).toEqual([true, true]);
    expect(list[0]?.blocked?.title).toMatch(/^Messages and replies are blocked until /);
  });

  it('is over at its reset by itself, and the page hears both', async () => {
    await Bun.sleep(200);
    const { told, end } = await page.events('"guard"');
    noteOutage(root, 'judge', { kind: 'limit', resets: Date.now() + 6000 });
    expect(await told()).toBe(true);
    judge('ok');
    expect((await send()).code).toBe(1);
    expect(calls()).toHaveLength(0);
    expect(await told()).toBe(true);
    await end();
    expect(outageOf(root)).toBeUndefined();
    expect((await send()).code).toBe(0);
  });

  it('of one model stops that model alone, and the page says some', async () => {
    judge(
      `claude -p exited 1 (rate_limit resets=${String(inSeconds(HOUR))}): You've hit your Sonnet limit`,
    );
    expect((await run(['guard', 'o-1', 'please push it'])).code).toBe(1);
    judge('ok');
    expect((await run(['guard', 'o-1', 'please push it'])).code).toBe(1);
    expect(calls()).toHaveLength(1);
    expect(blocked(root, false)?.title).toStartWith('Some messages and replies are blocked until');
    expect((await send()).code).toBe(0);
    expect(limited(root, 'sonnet')).toBeDefined();
  });

  it('two processes at once record one limit; a lost network or a late answer beside it takes nothing back', async () => {
    judge(LIMIT(HOUR));
    const both = await Promise.all([send('one'), run(['send', 'o-2', 'two'])]);
    expect(both.map((r) => r.code)).toEqual([1, 1]);
    const o = outageOf(root);
    expect(o?.kind).toBe('limit');
    noteOutage(root, 'judge', { kind: 'network' });
    noteOutage(root, 'judge', { kind: 'limit', model: 'sonnet' });
    clearOutage(root, 'judge', (o?.at ?? 0) - 1000, ['haiku']);
    clearOutage(root, 'gitleaks', Date.now() + 1000);
    expect(outageOf(root)).toEqual(o);
  });

  it('that was raised is noticed by the self-test, which asks the judge anyway', async () => {
    judge(LIMIT(HOUR));
    await send();
    const still = await run(['guard', '--selftest']);
    expect(still.code).toBe(1);
    expect(JSON.parse(still.out)).toMatchObject({
      ok: false,
      parts: { gitleaks: 'ok', judge: expect.stringContaining('usage limit') as string },
    });
    judge('ok');
    const fine = await run(['guard', '--selftest']);
    expect(fine).toMatchObject({ code: 0, err: '' });
    expect(JSON.parse(fine.out)).toMatchObject({ ok: true, parts: { judge: 'ok' } });
    expect((await send()).code).toBe(0);
  });
});

describe('the other failures', () => {
  it('a lost network and a timeout are tried once more, and only for the texts without a verdict', async () => {
    judge(NO_NETWORK, 'ok');
    expect(await send()).toMatchObject({
      code: 0,
      err: expect.not.stringContaining('next:') as string,
    });
    expect(calls()).toHaveLength(2);
    expect(outageOf(root)).toBeUndefined();
    rmSync(CALLS);
    judge(NO_NETWORK);
    const lost = await send();
    expect(lost.code).toBe(1);
    expect(lost.err).toContain('can’t be reached');
    expect(lost.err).toContain('next: it was tried twice; do not send this again');
    expect(calls()).toHaveLength(2);
    rmSync(CALLS);
    judge('hang', 'ok');
    const slow = await run(['send', 'o-1', 'x'], { TREE_WEB_GUARD_TIMEOUT_MS: '1500' });
    expect(slow.code).toBe(0);
    expect(calls()).toHaveLength(2);
    expect(outageOf(root)).toBeUndefined();
  });

  it('a held text is never read twice, though the text beside it is', async () => {
    const { guardTexts, defaultDeps } =
      await import('../../../plugins/tree-web/skills/tree-web/scripts/guard');
    judge(NO_NETWORK, 'ok');
    const r = await guardTexts('in', ['HOLD-ME', 'fine'], defaultDeps(root));
    expect(r.map((x) => [x.ok, x.held])).toEqual([
      [false, 'Privacy Guard: unsafe'],
      [true, undefined],
    ]);
    expect(calls()).toEqual(['0.0,1.0', '1.0']);
  });

  it('signed out, a crash and a missing gitleaks: each is named, asked again with the next text, and holds', async () => {
    judge('claude -p exited 1 (authentication_failed): Not logged in');
    const out = await run(['send', 'o-1', 'x'], { CLAUDE_CONFIG_DIR: '/tmp/a b' });
    expect(out.code).toBe(1);
    expect(out.err).toContain("CLAUDE_CONFIG_DIR='/tmp/a b' claude auth login");
    expect(blocked(root, true)).toBeUndefined(); // a session whose judge is off is not stopped
    judge('crash');
    const crash = await send();
    expect(crash.err).toContain('exited 1: it broke');
    expect(crash.err).toContain('guard --selftest');
    expect(calls()).toHaveLength(2);
    judge('ok');
    expect((await send()).code).toBe(0);
    expect(outageOf(root)).toBeUndefined();
    const none = { TREE_WEB_GITLEAKS: '/nowhere/gitleaks' };
    const missing = await run(['send', 'o-1', 'x'], none);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('brew install gitleaks');
    expect(missing.err).not.toContain('turn the judge off');
    expect(blocked(root, true)?.text).toContain('is not installed');
    expect(JSON.parse((await run(['guard', '--selftest'], none)).out)).toEqual({
      ok: false,
      parts: { gitleaks: expect.stringContaining('brew install gitleaks') as string },
    });
    expect((await send()).code).toBe(0);
    expect(outageOf(root)).toBeUndefined();
  });

  it('without its environment the judge names the install, and nothing is installed by the way', async () => {
    const home = join(stub, 'home');
    const r = await run(['send', 'o-1', 'x'], { HOME: home, TREE_WEB_JUDGE: '' });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/next: run .*\/tree-web\/tw guard --install \(once, about a minute\)/);
    expect(existsSync(join(home, '.cache', 'tree-web', '.judge'))).toBe(false);
    expect(blocked(root, false)?.paste).toMatch(/guard --install$/);
  });

  it('a broken or forged record stops nothing it should not, and passes nothing', async () => {
    judge(NO_NETWORK);
    for (const text of ['{', '{"kind":"ok"}', '[]']) {
      writeFileSync(RECORD, text);
      expect(outageOf(root)).toBeUndefined();
    }
    expect((await send()).code).toBe(1);
  });

  it('a limit without a reset is tried again after a while, and says when', () => {
    const o = noteOutage(root, 'judge', { kind: 'limit' });
    expect(o.until).toBeGreaterThan(Date.now());
    expect(blocked(root, false)?.text).toContain('its reset time is not known; the next try is at');
    expect(nextStep(root, o)).toMatch(/^next: do not send this again before \d\d:\d\d\./);
    expect(outageOf(root, (o.until ?? 0) + 1)).toBeUndefined();
  });
});
