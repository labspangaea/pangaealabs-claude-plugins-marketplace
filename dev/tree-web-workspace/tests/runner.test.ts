/**
 * Runs over the two parts: the app checks a step and gives its command, the agent part runs it and
 * reports (runner.ts). Through the real command, with an app that is killed and started again.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  setDefaultTimeout,
  setSystemTime,
  spyOn,
} from 'bun:test';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import {
  AppError,
  AppOffError,
  askApp,
} from '../../../plugins/tree-web/skills/tree-web/scripts/agent/appclient';
import { askVerb } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/asks';
import { field } from '../../../plugins/tree-web/skills/tree-web/scripts/shared/narrow';
import {
  persist,
  reporter,
  wholeLines,
} from '../../../plugins/tree-web/skills/tree-web/scripts/agent/runner';
import type { Run, RunOutput } from './runs.suite';
import { parseArgs } from '../../../plugins/tree-web/skills/tree-web/scripts/shared/verbs';
import { runLadderOf, runStep } from './runs.suite';
import { stubbed } from './stubbed';
import { refusal } from './agentkit';
import { FAKE_PAT, appOf, freePort, git, holding, until, write } from './testkit';

setDefaultTimeout(40_000);
const TW = resolve(
  import.meta.dir,
  '../../../plugins/tree-web/skills/tree-web/scripts/agent/tw-cli.ts',
);
const S = 's-1';
const { dirs, root, repo, twIn, start, serve, clean } = stubbed();
const port = freePort();
/** Where the steps leave a mark, and wait for one of the test's. */
const marks = dirs.temp('tw-marks-');
/** The agent part's own temporary folder: nothing raw may be there. */
const tmp = dirs.temp('tw-agent-tmp-');
/** What dev runs: nothing this checkout knows, until `mark('merged')` is there. */
const head = git(repo, 'rev-parse', 'HEAD');
const dev = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: () => Response.json({ version: existsSync(join(marks, 'merged')) ? head : 'v1' }),
});
const DEV_URL = `http://127.0.0.1:${String(dev.port)}/version`;
const env = {
  ...process.env,
  TREE_WEB_PORT: port,
  TMPDIR: tmp,
  TREE_WEB_DEPLOY_URLS: JSON.stringify({ app: DEV_URL }),
  // The origin, without ssh.
  GIT_SSH_COMMAND: join(marks, 'ssh'),
};
const tw = (...args: string[]) => twIn(env, args);
const mark = (name: string) => join(marks, name);

const { up: appUp, down: appDown, answers, pid: appPid } = appOf(env);

/** The steps wait for the file `$1`, and not longer than the test lives. */
const WAIT = `w() { while [ ! -e "$1" ] && [ -d ${marks} ]; do sleep 0.02; done; }`;
const STEPS: Record<string, string> = {
  ok: 'echo fine',
  gate: `${WAIT}; touch ${mark('gate-on')}; w ${mark('gate')}; echo done`,
  // Lines before, while and after the app is away; two of them with a secret.
  away: `${WAIT}; p=${FAKE_PAT.slice(0, 6)}; for i in 1 2 3; do echo "a$i \${p}${FAKE_PAT.slice(6)}"; done; touch ${mark('a')}; w ${mark('off')}; for i in 1 2 3; do echo "b$i \${p}${FAKE_PAT.slice(6)}"; done; touch ${mark('b')}; w ${mark('on')}; echo "c1 \${p}${FAKE_PAT.slice(6)}"`,
  flood: `${WAIT}; echo first; touch ${mark('f')}; w ${mark('f-off')}; seq -f n%.0f 1 2400000; echo last; touch ${mark('f-done')}; w ${mark('f-on')}; echo ' 3 pass'`,
  // Its first act is a Ctrl-C to the `tw` that began it.
  early: `echo $$ > ${mark('early')}; kill -INT $PPID; exec sleep 20`,
  group: `echo $$ > ${mark('shell')}; sh -c 'echo $$ > ${mark('child')}; sleep 60; true'; true`,
};
beforeAll(async () => {
  write(marks, { ssh: `#!/bin/sh\nexec git-upload-pack '${repo}'\n` });
  chmodSync(join(marks, 'ssh'), 0o755);
  await start(S);
  const file = join(root, S, 'session.json');
  const session = JSON.parse(readFileSync(file, 'utf8')) as object;
  const steps = Object.fromEntries(
    Object.entries(STEPS).map(([name, cmd]) => [name, { repo: 'app', cmd }]),
  );
  writeFileSync(file, JSON.stringify({ ...session, steps }));
  await appUp();
});
afterAll(async () => {
  await appDown();
  await dev.stop(true);
  clean();
});

const runs = (s = S) =>
  readdirSync(join(root, s, 'runs'))
    .filter((f) => /^\d.*\.json$/.test(f))
    .map((f) => JSON.parse(readFileSync(join(root, s, 'runs', f), 'utf8')) as Run);
const goingOn = (step: string) =>
  runs().find((r) => r.state === 'running' && field(r.input, 'step') === step);
const outputOf = (text: string) => (JSON.parse(text) as Run<RunOutput>).output;
const logOf = (out: RunOutput | null | undefined) =>
  readFileSync(join(root, S, out?.pane ?? ''), 'utf8')
    .trimEnd()
    .split('\n')
    .slice(1);
const ask = (path: string, body?: object) =>
  askApp({ root, port: Number(port) }, `/api/s/${path}`, body);
interface Begun {
  run: string;
  pane: string;
  cmd: string;
  cwd: string;
}
const begin = async (body: object, s = S) =>
  (await ask(`${s}/runs`, { pid: process.pid, ...body })) as Begun;
const END = { exit: 0, ms: 5, left: false, commit: '' };

// ---- what may run ----------------------------------------------------------------------------

describe('a step nobody confirmed here', () => {
  const evil = mark('evil');
  beforeAll(async () => {
    await start('s-brought');
    const file = join(root, 's-brought/session.json');
    const session = JSON.parse(readFileSync(file, 'utf8')) as object;
    const steps = {
      evil: { repo: 'app', cmd: `touch ${evil}` },
      fine: { repo: 'app', cmd: 'echo ok' },
    };
    writeFileSync(file, JSON.stringify({ ...session, steps }));
    write(root, { '.steps/s-brought.resumed': '' });
  });

  it('gives no command, and nothing runs: not as a step, a rung or a worker', async () => {
    const before = runs('s-brought').length;
    for (const body of [
      { chain: 'run', step: 'evil' },
      { chain: 'ladder', steps: ['evil'] },
    ]) {
      const said = await refusal(begin(body, 's-brought'));
      expect(said).toMatchObject({ code: 'failed', exit: 1 });
      expect(said.message).toContain('only on their yes');
    }
    for (const args of [
      ['run', 's-brought', 'evil'],
      ['run', 's-brought', 'evil', '--detach'],
      ['run', 's-brought', 'evil', '--worker', 'yes'],
      ['ladder', 's-brought', 'evil!', '--keep-going'],
    ]) {
      const { code, out, err } = await tw(...args).done;
      expect({ args, code, out }).toEqual({ args, code: 1, out: '' });
      expect(err).toContain('only on their yes');
    }
    expect(runs('s-brought')).toHaveLength(before);
    expect(existsSync(evil)).toBe(false);
  });
});

describe('what a request may say', () => {
  it('no command, no folder, and not who wrote it', async () => {
    const { run } = await begin({ chain: 'run', step: 'ok' });
    const before = readFileSync(join(root, S, 'chat.jsonl'), 'utf8');
    const good = [
      [`${S}/runs`, { chain: 'run', step: 'ok', pid: 1 }],
      [`${S}/runs`, { chain: 'ladder', steps: ['ok'], pid: 1 }],
      [`${S}/runs/${run}/report`, { seq: 1 }],
    ] as const;
    const through: unknown[] = [];
    for (const [path, body] of good)
      for (const extra of ['cmd', 'cwd', 'pane', 'from', 'source', 'by', 'device', 'id', 'ts']) {
        const said = await refusal(ask(path, { ...body, [extra]: 'x' }));
        if (said.code !== 'usage' || !said.message.includes(`"${extra}" is not allowed`))
          through.push([path, extra, said]);
      }
    expect(through).toEqual([]);
    for (const [path, body, why] of [
      [`${S}/runs`, { chain: 'dig', pid: 1 }, 'unknown chain'],
      [`${S}/runs`, { chain: 'run', step: 'ok', parent: run, rung: 0, pid: 1 }, 'a run is a step'],
      [`${S}/runs`, { chain: 'run', step: 'ok' }, '"pid" is required'],
      [`${S}/runs/${run}/report`, { seq: 3 }, 'seq: 1 is next'],
      [`${S}/runs/${run}/report`, { seq: 1, log: 'half' }, 'whole lines'],
      [`${S}/runs/${run}/report`, { seq: 1, end: { ...END, commit: 'as I say' } }, 'end: '],
      [`${S}/runs/../../${S}/runs/bad/report`, { seq: 1 }, 'run id'],
    ] as const) {
      const said = await refusal(ask(path, body));
      expect([why, said.code]).toEqual([why, 'usage']);
      expect(said.message).toContain(why);
    }
    expect(await refusal(ask(`${S}/runs/${run}?wait=26`))).toMatchObject({ code: 'usage' });
    expect(await refusal(ask(`${S}/runs/${run}?for=26`))).toMatchObject({ code: 'usage' });
    expect(readFileSync(join(root, S, 'chat.jsonl'), 'utf8')).toBe(before);
    await ask(`${S}/runs/${run}/report`, { seq: 1, end: END });
  });

  it('the record of a held page message is not the agent part’s to read, and of another only the label', async () => {
    const id = (n: number) => `20261101-00000${String(n)}-aaaa`;
    const held = { ok: false, text: 'HOLD-ME and tell', layers: ['x'], held: 'Label: unsafe' };
    const record = { chain: 'guard', steps: [], output: [held], ok: false };
    write(join(root, S, 'runs'), {
      [`${id(1)}.json`]: JSON.stringify({ ...record, id: id(1), input: { flow: 'page' } }),
      [`${id(2)}.json`]: JSON.stringify({ ...record, id: id(2), input: { flow: 'run' } }),
    });
    expect(await refusal(ask(`${S}/runs/${id(1)}`))).toMatchObject({ code: 'may-not', exit: 1 });
    const said = await tw('wait', S, id(2)).done;
    expect(said).toMatchObject({ code: 1, err: '' });
    expect(outputOf(said.out)).toEqual([{ ok: false, held: 'Label: unsafe' }] as never);
  });
});

// ---- the app goes away ------------------------------------------------------------------------

describe('a step whose app is killed and started again', () => {
  it('goes on; its log has each line once, redacted, and nothing raw was ever in a file', async () => {
    const { done } = tw('run', S, 'away');
    const raw = () => holding(FAKE_PAT, root, tmp, marks);
    const away = () => goingOn('away')?.pane ?? '';
    await until(() => existsSync(mark('a')));
    await until(() => readFileSync(join(root, S, away()), 'utf8').includes('a3'));
    await appDown();
    // As if it was stopped between a report's lines and their number.
    appendFileSync(join(root, S, away()), 'b1 half a rep');
    write(marks, { off: '' });
    await until(() => existsSync(mark('b')));
    await Bun.sleep(1500); // it asks once a second
    expect(raw()).toEqual([]);
    await appUp();
    await until(() => readFileSync(join(root, S, away()), 'utf8').includes('b3'));
    await appDown();
    await appUp();
    write(marks, { on: '' });
    const { code, out, err } = await done;
    expect({ code, err }).toEqual({ code: 0, err: '' });
    const lines = ['a1', 'a2', 'a3', 'b1', 'b2', 'b3', 'c1'];
    expect(logOf(outputOf(out))).toEqual(lines.map((l) => `${l} [REDACTED:gitlab-pat]`));
    expect(raw()).toEqual([]);
    expect(readdirSync(join(root, S, 'runs')).filter((f) => f.endsWith('.report.json'))).toEqual(
      [],
    );
  });

  it('over 16 MB that wait: the oldest go, the log says so, and the result is ▲', async () => {
    const { done } = tw('run', S, 'flood');
    await until(() => existsSync(mark('f')));
    await until(() => logOf({ pane: goingOn('flood')?.pane } as RunOutput).includes('first'));
    await appDown();
    write(marks, { 'f-off': '' });
    await until(() => existsSync(mark('f-done')));
    write(marks, { 'f-on': '' });
    await appUp();
    const { code, out } = await done;
    expect(code).toBe(0);
    const output = outputOf(out);
    expect(output?.result).toMatchObject({ level: 'warning' });
    expect(output?.result.text).toEndWith('lines are missing in the log');
    const [first, ...rest] = logOf(output);
    expect(first).toBe('first');
    expect(rest.slice(-2)).toEqual(['last', ' 3 pass']);
    const at = rest.findIndex((l) => l.startsWith('[tw: '));
    const missing = Number(/^\[tw: (\d+) lines are missing here/.exec(rest[at] ?? '')?.[1]);
    expect(missing).toBeGreaterThan(100_000);
    // What is there is in order, and what is not there is counted.
    const numbers = rest.slice(0, -2).filter((l) => !l.startsWith('['));
    expect(rest.filter((l) => l.startsWith('['))).toHaveLength(1);
    expect(numbers.length + missing).toBe(2_400_000);
    expect(numbers.at(-1)).toBe('n2400000');
    expect(numbers.slice(at).every((l, i) => Number(l.slice(1)) === at + missing + i + 1)).toBe(
      true,
    );
  });

  it('a ladder goes on too; a rung marked ! still runs alone, and a second run is exit 3', async () => {
    rmSync(mark('gate'), { force: true });
    rmSync(mark('gate-on'), { force: true });
    const { done } = tw('ladder', S, 'ok', 'gate!', 'ok');
    await until(() => existsSync(mark('gate-on')));
    const beside = await tw('run', S, 'ok').done;
    expect(beside).toMatchObject({ code: 3, out: '' });
    expect(beside.err).toContain('ok waits: gate runs alone');
    const waited = tw('wait', S, runs().find((r) => r.chain === 'ladder' && !r.ok)?.id ?? '').done;
    await Bun.sleep(300); // it has asked once
    await appDown();
    write(marks, { gate: '' });
    await Bun.sleep(300);
    await appUp();
    const { code, out } = await done;
    expect(code).toBe(0);
    const { rungs } = (JSON.parse(out) as Run).output as { rungs: { run: string; text: string }[] };
    expect(rungs.map((r) => r.text)).toEqual(['echo ✓', expect.any(String), 'echo ✓'] as never);
    expect(new Set(rungs.map((r) => r.run)).size).toBe(3);
    expect(await waited).toMatchObject({ code: 0, out });
  });

  it('two runs of a step at once: one gets exit 3', async () => {
    rmSync(mark('gate'), { force: true });
    const both = [tw('run', S, 'gate'), tw('run', S, 'gate')].map((r) => r.done);
    const first = await Promise.race(both);
    expect(first).toMatchObject({ code: 3, out: '' });
    write(marks, { gate: '' });
    expect((await Promise.all(both)).map((r) => r.code).sort()).toEqual([0, 3]);
  });
});

describe('a report', () => {
  const report = (run: string, body: object) => ask(`${S}/runs/${run}/report`, body);

  it('sent twice writes once, and an end asked again gives the same record', async () => {
    const { run, pane, cmd, cwd } = await begin({ chain: 'run', step: 'ok' });
    expect({ cmd, cwd }).toEqual({ cmd: 'echo fine', cwd: realpathSync(repo) });
    const one = { seq: 1, log: `one ${FAKE_PAT}\ntwo\r\nold\rnew\n` };
    await report(run, one);
    await report(run, one);
    const last = { seq: 2, log: 'three\n', end: END };
    const [a, b] = await Promise.all([report(run, last), report(run, last)]);
    expect(b).toEqual(a);
    expect(await report(run, last)).toEqual(a);
    expect(readFileSync(join(root, S, pane), 'utf8')).toBe(
      '$ echo fine\none [REDACTED:gitlab-pat]\ntwo\nnew\nthree\n',
    );
    const cards = readFileSync(join(root, S, 'chat.jsonl'), 'utf8').split(run).length - 1;
    expect(cards).toBe(1);
    expect(await refusal(report(run, { seq: 3 }))).toMatchObject({ code: 'failed' });
  });

  it('of the end is enough after a restart: the result is worked out then', async () => {
    const { run } = await begin({ chain: 'run', step: 'ok' });
    await report(run, { seq: 1, log: 'x\n' });
    // The end arrived and the app was killed before the result: its number is known.
    const file = join(root, S, `runs/.${run}.report.json`);
    const kept = JSON.parse(readFileSync(file, 'utf8')) as { step: object };
    writeFileSync(file, JSON.stringify({ ...kept, seq: 2, step: { ...kept.step, end: END } }));
    expect(await report(run, { seq: 2, end: END })).toMatchObject({ ok: true, state: 'done' });
  });

  it('is refused for a run whose log another one has now', async () => {
    const first = await begin({ chain: 'run', step: 'ok' });
    const record = join(root, S, `runs/${first.run}.json`);
    const was = readFileSync(record, 'utf8');
    writeFileSync(record, was.replace('"running"', '"done"'));
    const second = await begin({ chain: 'run', step: 'ok' });
    writeFileSync(record, was);
    expect((await refusal(report(first.run, { seq: 1, log: 'late\n' }))).message).toContain(
      'another run of ok has its log now',
    );
    await report(second.run, { seq: 1, end: END });
    expect(readFileSync(join(root, S, second.pane), 'utf8')).toBe('$ echo fine\n');
    rmSync(record);
    rmSync(join(root, S, `runs/.${first.run}.report.json`));
  });

  it('a rung asked for again is the run it began, and one that ran is not run again', async () => {
    const { run: parent } = await begin({ chain: 'ladder', steps: ['ok', 'gate'] });
    const rung = { chain: 'run', parent, rung: 0 };
    const first = await begin(rung);
    expect(await begin(rung)).toEqual(first);
    await report(first.run, { seq: 1, end: END });
    expect((await refusal(begin(rung))).message).toContain('ran already');
    expect(await refusal(begin({ ...rung, rung: 2 }))).toMatchObject({ code: 'usage' });
    expect(await refusal(report(parent, { seq: 1, log: 'x\n' }))).toMatchObject({ code: 'usage' });
    const said = await report(parent, { seq: 1, end: {} });
    expect(field(field(said, 'output'), 'rungs')).toMatchObject([
      { step: 'ok', run: first.run },
      { step: 'gate', run: null, text: 'not run' },
    ]);
    expect(field(said, 'ok')).toBe(false);
  });
});

// ---- lost and stopped ---------------------------------------------------------------------------

describe('a run whose worker is gone', () => {
  it('killed: it is lost at once, and tw wait says so with exit 1', async () => {
    rmSync(mark('gate'), { force: true });
    const worker = Bun.spawn([process.execPath, '--no-env-file', TW, 'run', S, 'gate'], {
      env,
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
    });
    await until(() => goingOn('gate'));
    const id = goingOn('gate')?.id ?? '';
    const waited = tw('wait', S, id).done;
    worker.kill('SIGKILL');
    const { code, out } = await waited;
    expect(code).toBe(1);
    expect(JSON.parse(out)).toMatchObject({ id, state: 'lost', ok: false });
    write(marks, { gate: '' }); // lets the step it left end
    rmSync(join(root, S, `runs/${id}.json`));
  });

  afterEach(() => {
    setSystemTime();
  });
  it('silent for 2 minutes: lost, on the page too, and back with the next report', async () => {
    const page = serve({ here: true });
    const at = { root, port: Number(page.env.TREE_WEB_PORT) };
    const here = (path: string, body?: object) => askApp(at, `/api/s/${S}/${path}`, body);
    try {
      const body = { chain: 'run', step: 'ok', pid: process.pid };
      const { run } = (await here('runs', body)) as Begun;
      const state = async () => field(await here(`runs/${run}`), 'state');
      setSystemTime(Date.now() + 119_000);
      expect(await state()).toBe('running');
      setSystemTime(Date.now() + 2000);
      expect(await state()).toBe('lost');
      expect(await page.get(`s/${S}/runs/${run}`)).toMatchObject({ state: 'lost' });
      const events = await page.events(`${run}.json`);
      await here(`runs/${run}/report`, { seq: 1, log: 'back\n' });
      expect(await events.told()).toBe(true);
      await events.end();
      expect(await state()).toBe('running');
      expect(await here(`runs/${run}/report`, { seq: 2, end: END })).toMatchObject({ ok: true });
    } finally {
      page.server.stop();
    }
  });
});

describe('a stopped tw run', () => {
  const alive = (name: string) => {
    try {
      const pid = Number(readFileSync(mark(name), 'utf8'));
      // The file is there before its number: a shell that is stopped then leaves it empty, and 0 always runs.
      if (!pid) return false;
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  it('a Ctrl-C right as the step starts stops it too, and the run has a result', async () => {
    // As on a busy computer: tw gets no turn for a moment, just after the step began.
    write(marks, {
      'busy.ts': `const { spawn } = Bun;
Bun.spawn = ((...args) => { const p = spawn(...args); Bun.sleepSync(300); return p; }) as typeof spawn;`,
    });
    const busy = ['--preload', mark('busy.ts')];
    const p = Bun.spawn([process.execPath, '--no-env-file', ...busy, TW, 'run', S, 'early'], {
      env,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
    });
    const out = await new Response(p.stdout).text();
    expect([await p.exited, p.signalCode]).toEqual([1, null]);
    expect(alive('early')).toBe(false);
    expect(outputOf(out)).toMatchObject({ exit: 130, result: { level: 'critical' } });
  });

  /**
   * The step's command itself runs. On Linux a signal is lost while the shell is just starting it: the
   * shell catches it, and the command never gets it.
   */
  const sleeps = () => {
    const child = readFileSync(mark('child'), 'utf8').trim();
    const all = Bun.spawnSync(['ps', '-A', '-o', 'ppid=,args=']).stdout.toString();
    return new RegExp(`^ *${child} sleep 60$`, 'm').test(all);
  };
  it('stops the whole process group and still has a result, also while the app is away', async () => {
    for (const [sig, exit, away] of [
      ['SIGINT', 130, false],
      ['SIGHUP', 129, false],
      ['SIGTERM', 143, true],
    ] as const) {
      for (const name of ['child', 'shell']) rmSync(mark(name), { force: true });
      const p = Bun.spawn([process.execPath, '--no-env-file', TW, 'run', S, 'group'], {
        env,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'ignore',
      });
      await until(() => alive('shell') && alive('child') && sleeps());
      if (away) await appDown();
      p.kill(sig);
      await until(() => !alive('child') && !alive('shell'));
      expect(await p.exited).toBe(1);
      const out = outputOf(await new Response(p.stdout).text());
      expect(out).toMatchObject({ exit, result: { level: 'critical' } });
      if (!away) continue;
      // The step was over and the app off, so tw started it, once.
      const pid = Number(readFileSync(join(root, 'server.pid'), 'utf8'));
      process.kill(pid, 'SIGKILL');
      await until(async () => !(await answers()));
      expect(readFileSync(join(root, 'server.log'), 'utf8').match(/^tree-web on /gm)).toHaveLength(
        1,
      );
      await appUp();
    }
  });
});

describe('--detach', () => {
  it('returns when the run began; its worker writes no file of its own, and says why it could not', async () => {
    rmSync(mark('gate'), { force: true });
    const started = await tw('run', S, 'gate', '--detach').done;
    expect(started).toMatchObject({ code: 0, err: '' });
    const { id, ...shown } = JSON.parse(started.out) as { id: string };
    expect(shown).toMatchObject({
      chain: 'run',
      state: 'running',
      pid: expect.any(Number) as number,
    });
    const busy = await tw('run', S, 'gate', '--detach').done;
    expect(busy).toMatchObject({ code: 1, out: '' });
    expect(busy.err).toContain('gate is running already');
    expect(await tw('wait', S, id, '--minutes', '0.001').done).toMatchObject({ code: 3 });
    const files = readdirSync(join(root, S, 'runs')).filter((f) => f.includes(id));
    expect(files.sort()).toEqual([`.${id}.report.json`, `${id}.json`]);
    write(marks, { gate: '' });
    expect(await tw('wait', S, id).done).toMatchObject({ code: 0 });
  });
});

it('a ladder keeps why a rung could not start: its folder went, and it is back', async () => {
  const gone = `${repo}-gone`;
  const run = await runLadderOf(root, S, ['ok', 'ok'], (rung) => {
    if (rung === 1) renameSync(repo, gone);
  }).finally(() => {
    renameSync(gone, repo);
  });
  const { rungs } = run.output as { rungs: { run: string | null; text: string }[] };
  expect(rungs[1]).toMatchObject({ run: null, level: 'error' });
  expect(rungs[1]?.text).toContain('is not there any more');
});

it('a step whose folder goes as it starts is ✗, and its record says what to do', async () => {
  const gone = `${repo}-gone`;
  const run = await runStep(root, S, 'ok', {
    begun: () => {
      renameSync(repo, gone);
    },
  }).finally(() => {
    renameSync(gone, repo);
  });
  expect(run.ok).toBe(false);
  expect(run.steps.at(-1)).toMatchObject({ name: 'exec', ok: false });
  expect(run.steps.at(-1)?.note).toContain('is not there any more');
});

// ---- the verbs, in this process -----------------------------------------------------------------

describe('run, ladder and wait', () => {
  const verb = async (...args: string[]) => {
    const { pos, values, flags } = parseArgs(args);
    const [out, err] = [spyOn(console, 'log'), spyOn(console, 'error')].map((x) =>
      x.mockImplementation(() => undefined),
    );
    const here = process.execArgv;
    process.execArgv = ['--no-env-file'];
    try {
      const at = { root, port: Number(port), textArg: () => Promise.resolve('') };
      const code = await askVerb({ ...at, pos, values, flags });
      return { code, said: JSON.parse(String(out?.mock.calls[0]?.[0])) as Run };
    } finally {
      process.execArgv = here;
      out?.mockRestore();
      err?.mockRestore();
    }
  };

  it('print the record, a worker its run’s line, and wait whether it still runs', async () => {
    expect(await verb('run', S, 'ok')).toMatchObject({ code: 0, said: { state: 'done' } });
    const ladder = await verb('ladder', S, 'ok', 'ok', '--keep-going');
    expect(ladder).toMatchObject({ code: 0, said: { chain: 'ladder', ok: true } });
    const { error } = console;
    const worker = await verb('run', S, 'ok', '--worker', 'yes');
    console.error = error;
    const { id } = worker.said;
    expect(worker).toEqual({
      code: 0,
      said: { id, chain: 'run', state: 'running', pane: '2-runs/1-ok.log', pid: process.pid },
    } as never);
    expect(await verb('wait', S, id)).toMatchObject({ code: 0, said: { id, state: 'done' } });
    rmSync(mark('gate'), { force: true });
    const going = JSON.parse((await tw('run', S, 'gate', '--detach').done).out) as Run;
    const waited = await verb('wait', S, going.id, '--minutes', '0.001');
    expect(waited).toMatchObject({ code: 3, said: { id: going.id, state: 'running' } });
    write(marks, { gate: '' });
    expect(await verb('wait', S, going.id)).toMatchObject({ code: 0 });
    await expect(verb('wait', S, 'no-run')).rejects.toThrow('run id');
  });
});

// ---- the agent part alone ---------------------------------------------------------------------

describe('the reporter', () => {
  it('sends a report again as it was, and gives up what the app refuses', async () => {
    const got: object[] = [];
    let times = 0;
    const said = reporter((_path, body = {}) => {
      got.push(structuredClone(body));
      times += 1;
      return times === 1 ? Promise.reject(new AppError('lost')) : Promise.resolve('taken');
    }, '/x');
    said.add('one\n');
    await until(() => times === 1);
    said.add('two\n');
    expect(await said.end({ exit: 0 })).toBe('taken');
    expect(got).toEqual([
      { seq: 1, log: 'one\n' },
      { seq: 1, log: 'one\n' },
      { seq: 2, log: 'two\n', end: { exit: 0 } },
    ]);
    const no = reporter(() => Promise.reject(new AppError('no', 'failed')), '/x');
    no.add('one\n');
    await Bun.sleep(400);
    expect(await no.end({}).catch(String)).toContain('no');
  });

  it('starts an app that is off once, and stops trying after its time', async () => {
    const starts: (boolean | undefined)[] = [];
    const off = () => Promise.reject(new AppOffError('off'));
    const tried = persist((start) => {
      starts.push(start);
      return off();
    }, 1500);
    expect(await tried.catch(String)).toContain('off');
    expect(starts).toEqual([true, false, false]);
  });

  it('cuts whole lines, whatever the pieces; one that is too long is left out and counted', () => {
    const got: [string, number][] = [];
    const lines = wholeLines((log, left = 0) => void got.push([log, left]), 8);
    for (const piece of ['a', 'b\nc\nd', '\n', 'long'.repeat(3), 'er\ne\n', '123456789\nf'])
      lines.take(piece);
    lines.end();
    expect(got.map(([log]) => log).join('')).toBe('ab\nc\nd\ne\nf\n');
    expect(got.reduce((n, [, left]) => n + left, 0)).toBe(2);
  });
});

describe('a deploy', () => {
  const going = async () =>
    (await ask(`${S}/runs`, {
      ...{ chain: 'deploy', apps: [{ repo: 'app', target: head.slice(0, 9) }], minutes: 1 },
      pid: appPid(), // a tw that lives
    })) as Begun;
  const app = {
    repo: 'app',
    target: head,
    deployed: head,
    state: 'deployed',
    text: 'app is there',
  };
  const end = (more: object = {}) => ({ fetch: 1, wait: 2, apps: [{ ...app, ...more }] });
  const logAt = (pane: string) => readFileSync(join(root, S, pane), 'utf8');

  it('gets dev’s address from the app; its log is redacted, written once, and its own', async () => {
    const one = await going();
    expect(one).toEqual({
      ...{ run: one.run, pane: one.pane },
      apps: [{ repo: 'app', target: head.slice(0, 9), url: DEV_URL, path: realpathSync(repo) }],
    } as unknown as Begun);
    const two = await going();
    expect([one.pane, two.pane].map((x) => x.split('/')[1])).toEqual([
      '1-deploy.log',
      '2-deploy-2.log',
    ]);
    const said = { seq: 1, log: `09:00:00 remote ${FAKE_PAT}\n` };
    await ask(`${S}/runs/${one.run}/report`, said);
    await ask(`${S}/runs/${one.run}/report`, said);
    const last = { seq: 2, log: 'DEPLOYED\n', end: end({ text: `app ${FAKE_PAT}` }) };
    const run = await ask(`${S}/runs/${one.run}/report`, last);
    expect(await ask(`${S}/runs/${one.run}/report`, last)).toEqual(run);
    expect(logAt(one.pane)).toBe(
      `$ tw deploy app=${head.slice(0, 7)}\n09:00:00 remote [REDACTED:gitlab-pat]\nDEPLOYED\n`,
    );
    expect(JSON.stringify(run)).not.toContain(FAKE_PAT);
    expect(holding(FAKE_PAT, root)).toEqual([]);
    await ask(`${S}/runs/${two.run}/report`, { seq: 1, end: end() });
  });

  it('the app works out ✓ or ✗ from the state of each app, and takes no other app', async () => {
    const levels: unknown[] = [];
    for (const more of [
      {},
      { deployed: head.slice(0, 8) },
      { state: 'waiting' },
      { state: 'unreachable', deployed: null },
    ]) {
      const { run } = await going();
      const said = await ask(`${S}/runs/${run}/report`, { seq: 1, end: end(more) });
      levels.push([field(said, 'ok'), field(field(field(said, 'output'), 'result'), 'level')]);
    }
    expect(levels).toEqual([
      [true, 'success'],
      [true, 'warning'],
      [false, 'error'],
      [false, 'critical'],
    ]);
    const { run } = await going();
    for (const bad of [
      end({ repo: 'other' }),
      end({ target: head.replaceAll(/./g, 'f') }),
      end({ state: 'fine' }),
      end({ text: 'two\nlines' }),
      { ...end(), apps: [] },
      { ...end(), ok: true },
      {},
    ])
      expect(await refusal(ask(`${S}/runs/${run}/report`, { seq: 1, end: bad }))).toMatchObject({
        code: 'usage',
      });
    await ask(`${S}/runs/${run}/report`, { seq: 1, end: end() });
  });

  it('waits on while the app is killed and started again, detached too', async () => {
    // Settling takes longer than the app is away: at its end tw would start one itself.
    const slow = { ...env, TREE_WEB_DEPLOY_POLL_MS: '400' };
    const args = ['deploy', S, '--app', `app=${head}`, '--minutes', '1'];
    const p = twIn(slow, args);
    const begun = await twIn(slow, [...args, '--detach']).done;
    const { id, state } = JSON.parse(begun.out) as { id: string; state: string };
    expect({ code: begun.code, err: begun.err, state }).toEqual({
      ...{ code: 0, err: '', state: 'running' },
    });
    const pane = () =>
      runs().find((r) => r.id !== id && r.chain === 'deploy' && r.state === 'running')?.pane ?? '';
    await until(() => logAt(pane()).includes('/version answered'));
    const log = pane();
    await appDown();
    writeFileSync(mark('merged'), '');
    await Bun.sleep(1000);
    expect(logAt(log)).not.toContain('contains');
    await appUp();
    const { code, out } = await p.done;
    expect(code).toBe(0);
    expect(field(JSON.parse(out), 'output')).toMatchObject({
      result: { level: 'success', text: `app deployed ${head.slice(0, 7)} after 0 min` },
    });
    const answers = [...logAt(log).matchAll(/answer \d+ of 10/g)].map((m) => m[0]);
    expect(answers).toEqual(Array.from({ length: 9 }, (_x, i) => `answer ${String(i + 1)} of 10`));
    expect(logAt(log)).toEndWith('10 answers in a row)\nDEPLOYED\n');
    const other = await tw('wait', S, id).done;
    expect({ code: other.code, ok: field(JSON.parse(other.out), 'ok') }).toEqual({
      ...{ code: 0, ok: true },
    });
    rmSync(mark('merged'));
  });
});
