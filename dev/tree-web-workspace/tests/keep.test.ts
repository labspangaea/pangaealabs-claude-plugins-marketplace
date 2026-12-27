/**
 * No text is lost: `tw forget` removes a session only when the store's remote holds every file of
 * it as it is here, `tw resume` replaces only a folder the store has, and what either takes away is
 * set aside first. Real git, local bare repos as the store, two roots as two machines.
 */
import { afterAll, describe, expect, it, spyOn } from 'bun:test';
import {
  appendFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { imageStem } from '../../../plugins/tree-web/skills/tree-web/scripts/digest';
import { runChain } from '../../../plugins/tree-web/skills/tree-web/scripts/chain';
import type { GuardDeps } from '../../../plugins/tree-web/skills/tree-web/scripts/guard';
import {
  KEPT_SAVES,
  runGit,
  setStore,
  storeSave,
  storeSessions,
  storeState,
  type GitRunner,
} from '../../../plugins/tree-web/skills/tree-web/scripts/store';
import {
  confirmVerb,
  forgetSession,
  resumeQuery,
  resumeSession,
  runStep,
} from '../../../plugins/tree-web/skills/tree-web/scripts/tw';
import { FAKE_PAT, git, tempDirs, write } from './testkit';

const { temp, clean } = tempDirs();
afterAll(clean);

const quiet: GuardDeps = {
  gitleaks: () => Promise.resolve([]),
  judge: (req) =>
    Promise.resolve(
      req.items.map((i) => ({
        id: i.id,
        breached: false,
        verdicts: [{ name: 'Prompt Injection Guard', safety_level: 'safe', reason: 'safe' }],
      })),
    ),
};
const IMAGE = `${imageStem(Buffer.from('pixels'))}.png`;

/** A bare store, a checkout `app` and `machine()`, a root whose store is that bare repo. */
function world() {
  const dir = temp('keep-');
  const bare = join(dir, 'store.git');
  git(dir, 'init', '-q', '--bare', '-b', 'main', bare);
  const app = join(dir, 'app');
  git(dir, 'init', '-q', '-b', 'main', app);
  write(app, { 'a.txt': 'a\n' });
  git(app, 'add', '.');
  git(app, 'commit', '-qm', 'first');
  let n = 0;
  const machine = async () => {
    n += 1;
    const root = join(dir, `m${String(n)}`);
    await setStore(root, `file://${bare}`, 'terminal');
    return root;
  };
  /** Closed session `s` in `root`: an issue pane, a chat, an image and `steps`. */
  const session = (root: string, s: string, steps: Record<string, string> = {}) => {
    const sha = git(app, 'rev-parse', 'HEAD');
    const web = 'https://gitlab.example.com/group/app';
    write(join(root, s), {
      'session.json': JSON.stringify({
        title: 'demo',
        issue: { repo: 'app', iid: 7, url: `${web}/-/issues/7` },
        repos: [{ name: 'app', path: app, ref: 'HEAD', sha, web, on_remote: false }],
        steps: Object.fromEntries(
          Object.entries(steps).map(([k, cmd]) => [k, { repo: 'app', cmd }]),
        ),
        closed: '2026-12-18T18:00:00.000Z',
      }),
      '0-issue/0-issue.md': `# issue\n\n![x](/api/s/${s}/asset/${IMAGE})\n`,
      '1-notes/0-n.md': 'note\n',
      'chat.jsonl': '',
      [`assets/${IMAGE}`]: 'pixels',
    });
  };
  /** A clone of the store whose changes `edit` makes are pushed. */
  const edited = (edit: (clone: string) => void) => {
    const clone = temp('keep-edit-');
    git(clone, 'clone', '-q', bare, '.');
    edit(clone);
    git(clone, 'add', '-A');
    git(clone, 'commit', '-qm', 'edit');
    git(clone, 'push', '-q', 'origin', 'HEAD:main');
  };
  return { dir, bare, app, machine, session, edited };
}
type Forget = Parameters<typeof forgetSession>[3];
const deps = { guard: quiet, findMr: () => Promise.resolve(undefined) };
/** Each forget a second after the last: a save's folder is named by its second. */
let tick = Date.now();
const forget = (root: string, s: string, opts: Forget = {}) =>
  forgetSession(root, s, 'work', { deps, now: new Date((tick += 1000)), ...opts }).then(
    (r) => ({ ok: true as const, r, why: '' }),
    (err: unknown) => ({ ok: false as const, r: undefined, why: String(err) }),
  );
/** `tw save`, a second after the last save as well. */
const save = async (
  root: string,
  s: string,
  opts: Partial<Parameters<typeof storeSave>[2]> = {},
) => {
  const { input, steps } = storeSave(root, s, {
    ...{ views: { brief: () => '', treeAscii: () => ({ ok: true, ascii: '' }) }, profile: 'work' },
    ...{ deps, now: new Date((tick += 1000)), ...opts },
  });
  const run = await runChain('save', input, steps);
  const failed = run.steps.find((x) => !x.ok);
  return { ...run, why: failed ? `${failed.name}: ${failed.note ?? ''}` : '' };
};
type Resume = Parameters<typeof resumeSession>[3];
const resume = (root: string, s: string, app: string, opts: Resume = {}) =>
  resumeSession(root, s, 'work', {
    ...{ repos: { app }, guard: quiet, progress: () => undefined },
    ...opts,
  });
const text = (root: string, s: string, path: string) => readFileSync(join(root, s, path), 'utf8');
/** x-1 of a machine, saved. */
const savedOnce = async () => {
  const w = world();
  const root = await w.machine();
  w.session(root, 'x-1');
  expect((await save(root, 'x-1')).why).toBe('');
  return { w, root };
};
/** Closes session `s`, as the page does. */
const shut = (root: string, s: string) => {
  const session = JSON.parse(text(root, s, 'session.json')) as object;
  write(join(root, s), { 'session.json': JSON.stringify({ ...session, closed: 'x' }) });
};
const onRemote = (bare: string) => git(bare, 'ls-tree', '-r', '--name-only', 'main').split('\n');
/** Runs `then` once, right after git's first `verb`. */
const after = (verb: string, then: () => void): GitRunner => {
  let done = false;
  return async (args, o) => {
    const r = await runGit(args, o);
    if (!done && args.includes(verb)) {
      done = true;
      then();
    }
    return r;
  };
};
/**
 * Another tw that holds session `s`'s lock from now on, for half a second, and then writes a pane
 * in it, if the session is still there: `held()` returns once it holds the lock, `end()` is what it
 * found.
 */
const holder = (root: string, s: string, dir: string) => {
  const [file, log] = [join(dir, 'holder.ts'), join(dir, `held-${s}`)];
  const lock = join(import.meta.dir, '../../../plugins/tree-web/skills/tree-web/scripts/lock');
  writeFileSync(
    file,
    `import { existsSync, writeFileSync } from 'node:fs';
const { withLock } = await import(${JSON.stringify(lock)});
const [root, s, log] = process.argv.slice(2);
withLock(root, s, () => {
  writeFileSync(log, '');
  Bun.sleepSync(500);
  const there = existsSync(\`\${root}/\${s}/session.json\`);
  if (there) writeFileSync(\`\${root}/\${s}/1-notes/3-locked.md\`, 'LOCKED\\n');
  console.log(there ? 'wrote' : 'gone');
});
`,
  );
  let p: Bun.Subprocess<'ignore', 'pipe', 'inherit'> | undefined;
  return {
    held: () => {
      if (p) return;
      p = Bun.spawn([process.execPath, '--no-env-file', file, root, s, log], {
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'inherit',
      });
      while (!existsSync(log)) Bun.sleepSync(5);
    },
    end: () => new Response(p?.stdout).text(),
  };
};
/** git whose command with all of `words` fails. */
const failing =
  (...words: string[]): GitRunner =>
  (args, o) =>
    words.every((x) => args.includes(x))
      ? Promise.resolve({ code: 1, out: '', err: 'stopped by the test' })
      : runGit(args, o);

describe('tw forget removes only what the remote holds', () => {
  it("H1: an ignore file of the store's or a rule in the clone keeps no file out of the save", async () => {
    const w = world();
    const root = await w.machine();
    w.edited((c) => {
      write(c, { '.gitignore': 'assets/\n*-notes/\n' });
    });
    w.session(root, 'x-1');
    expect((await forget(root, 'x-1')).why).toBe('');
    const there = onRemote(w.bare);
    expect(there).toContain(`sessions/x-1/assets/${IMAGE}`);
    expect(there.some((f) => f.endsWith('/1-notes/0-n.md'))).toBe(true);
  });

  it("H1: the user's own git settings (ignore, attributes, line ends) change no file of the save", async () => {
    const w = world();
    const root = await w.machine();
    w.session(root, 'x-1');
    const crlf = 'one\r\ntwo\n';
    write(join(root, 'x-1'), { '1-notes/1-crlf.md': crlf });
    const config = join(w.dir, 'config');
    write(join(config, 'git'), {
      ignore: 'assets/\n*-notes/\n*.jsonl\n',
      attributes: '* text eol=crlf\n*.md -diff ident\n',
    });
    write(w.dir, {
      gitconfig: `[core]\n\texcludesFile = ${join(config, 'git/ignore')}\n\tattributesFile = ${join(config, 'git/attributes')}\n\tautocrlf = true\n\tsafecrlf = true\n`,
    });
    const names = ['XDG_CONFIG_HOME', 'GIT_CONFIG_GLOBAL'] as const;
    const old = names.map((k) => process.env[k]);
    // First the default places of the two files, then the user's config naming them.
    try {
      for (const [s, env] of [
        ['x-1', [config, undefined]],
        ['y-1', [undefined, join(w.dir, 'gitconfig')]],
      ] as const) {
        names.forEach((k, i) => {
          if (env[i] === undefined) Reflect.deleteProperty(process.env, k);
          else process.env[k] = env[i];
        });
        if (s === 'y-1') {
          w.session(root, s);
          write(join(root, s), { '1-notes/1-crlf.md': crlf });
        }
        expect((await forget(root, s)).why).toBe('');
        const there = onRemote(w.bare).filter((f) => f.startsWith(`sessions/${s}/`));
        expect(there).toContain(`sessions/${s}/assets/${IMAGE}`);
        const file = there.find((f) => f.endsWith('/1-notes/1-crlf.md')) ?? '';
        const blob = Bun.spawnSync(['git', '-C', w.bare, 'cat-file', 'blob', `main:${file}`]);
        expect(blob.stdout.toString()).toBe(crlf);
        expect((await resume(root, s, w.app)).ok).toBe(true);
        expect(text(root, s, '1-notes/1-crlf.md')).toBe(crlf);
      }
    } finally {
      names.forEach((k, i) => {
        if (old[i] === undefined) Reflect.deleteProperty(process.env, k);
        else process.env[k] = old[i];
      });
    }
  });

  it('H2: a save the store lost a pane, an image or the bytes of an image of is saved again before the folder goes', async () => {
    const w = world();
    const [root, other] = [await w.machine(), await w.machine()];
    w.session(root, 'x-1');
    const saved = await forget(root, 'x-1');
    expect(saved.why).toBe('');
    expect((await resume(root, 'x-1', w.app)).ok).toBe(true);
    shut(root, 'x-1');
    // Saved as it is now, then the store loses the pane and the image's bytes.
    expect((await forget(root, 'x-1', { git: failing('sparse-checkout', 'list') })).ok).toBe(false);
    w.edited((c) => {
      for (const f of onRemote(w.bare)) if (f.endsWith('/1-notes/0-n.md')) rmSync(join(c, f));
      writeFileSync(join(c, `sessions/x-1/assets/${IMAGE}`), 'other');
    });
    expect((await forget(root, 'x-1')).why).toBe('');
    expect(git(w.bare, 'show', `main:sessions/x-1/assets/${IMAGE}`)).toBe('pixels');
    expect((await resume(other, 'x-1', w.app)).ok).toBe(true);
    expect(text(other, 'x-1', '1-notes/0-n.md')).toBe('note\n');
  });

  it('H2: a remote made again empty gets every save again, or the folder stays', async () => {
    const w = world();
    const root = await w.machine();
    w.session(root, 'x-1');
    w.session(root, 'y-1');
    expect((await forget(root, 'y-1')).why).toBe('');
    // x-1 is saved, and unchanged since when the remote is lost.
    expect((await forget(root, 'x-1', { git: failing('sparse-checkout', 'list') })).ok).toBe(false);
    rmSync(w.bare, { recursive: true });
    git(w.dir, 'init', '-q', '--bare', '-b', 'main', w.bare);
    expect((await forget(root, 'x-1')).why).toBe('');
    const there = onRemote(w.bare).join('\n');
    expect(there).toContain('sessions/x-1/');
    expect(there).toContain('sessions/y-1/');
  });

  it('H3: a pane written, or a session opened again, while the save is pushed keeps the folder', async () => {
    const w = world();
    const root = await w.machine();
    w.session(root, 'x-1');
    const late = await forget(root, 'x-1', {
      git: after('push', () => {
        write(join(root, 'x-1'), { '1-notes/1-late.md': 'LATE\n' });
      }),
    });
    expect(late.why).toContain('x-1 stays on this machine: ');
    expect(late.why).toContain('1-notes/1-late.md');
    expect(text(root, 'x-1', '1-notes/1-late.md')).toBe('LATE\n');
    const opened = await forget(root, 'x-1', {
      git: after('push', () => {
        const { closed: _closed, ...open } = JSON.parse(text(root, 'x-1', 'session.json')) as {
          closed?: string;
        };
        write(join(root, 'x-1'), { 'session.json': JSON.stringify(open) });
      }),
    });
    expect(opened.why).toContain('it is open');
    expect(existsSync(join(root, 'x-1/session.json'))).toBe(true);
  });

  it('H3: what another process wrote right before the folder goes is kept, at whatever moment', async () => {
    const w = world();
    const root = await w.machine();
    const child = join(w.dir, 'writer.ts');
    // Waits for `go`, then some ms, then adds lines by path for as long as the pane is there.
    writeFileSync(
      child,
      `import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
const [pane, go, log, ms] = process.argv.slice(2);
writeFileSync(log, '');
while (!existsSync(go)) await Bun.sleep(1);
Bun.sleepSync(Number(ms));
for (let n = 0; n < 300 && existsSync(pane); n++) {
  try { appendFileSync(pane, \`line \${n}\\n\`); } catch { break; }
  appendFileSync(log, \`line \${n}\\n\`);
}
`,
    );
    const ends = { kept: 0, gone: 0 };
    for (const ms of [0, 4, 8, 12, 16, 20, 30, 200]) {
      const s = `x-${String(ms)}`;
      w.session(root, s);
      const [go, log, pane] = [join(w.dir, `go-${s}`), join(w.dir, `log-${s}`), '1-notes/0-n.md'];
      const p = Bun.spawn([
        ...[process.execPath, '--no-env-file', child],
        ...[join(root, s, pane), go, log, String(ms)],
      ]);
      while (!existsSync(log)) await Bun.sleep(5);
      const start = () => {
        writeFileSync(go, '');
        // The first one surely writes before the last look, however slow the machine is.
        while (ms === 0 && !readFileSync(log, 'utf8')) Bun.sleepSync(1);
      };
      const { ok } = await forget(root, s, { git: after('set', start) });
      expect(await p.exited).toBe(0);
      const wrote = readFileSync(log, 'utf8');
      ends[ok ? 'gone' : 'kept'] += 1;
      if (ok) expect(wrote).toBe('');
      else expect(text(root, s, pane)).toBe(`note\n${wrote}`);
    }
    expect(ends.kept).toBeGreaterThan(0);
    expect(ends.gone).toBeGreaterThan(0);
  }, 90_000);

  it("H3: forget's last look waits for a tw that is writing in the session, and sees what it wrote", async () => {
    const w = world();
    const root = await w.machine();
    w.session(root, 'x-1');
    const other = holder(root, 'x-1', w.dir);
    // `sparse-checkout set` is forget's last git command, right before its last look.
    const { why } = await forget(root, 'x-1', { git: after('set', other.held) });
    expect(await other.end()).toBe('wrote\n');
    expect(why).toContain('it changed while it was being saved');
    expect(text(root, 'x-1', '1-notes/3-locked.md')).toBe('LOCKED\n');
    expect(existsSync(join(root, '.aside'))).toBe(false);
  });

  it('H4: a save with a redacted copy keeps the folder, names the file, and goes on once the user confirmed', async () => {
    const w = world();
    const root = await w.machine();
    w.session(root, 'x-1', { t: `API_TOKEN=${FAKE_PAT} bun test` });
    for (const _ of [1, 2]) {
      const r = await forget(root, 'x-1');
      expect(r.why).toContain('session.json');
      expect(r.why).toContain('--redacted');
    }
    expect(text(root, 'x-1', 'session.json')).toContain(FAKE_PAT);
    expect((await forget(root, 'x-1', { redacted: true })).r?.redacted).toEqual(['session.json']);
  });

  it('deletes the folder at once when the remote has every file as it is, and says what that freed', async () => {
    const w = world();
    const root = await w.machine();
    w.session(root, 'x-1');
    write(join(root, 'x-1'), { 'runs/.20261216-101600-cd34.worker.log': 'raw\n' });
    // --redacted with nothing redacted is no reason to keep a copy.
    const { r, why } = await forget(root, 'x-1', { redacted: true });
    expect(why).toBe('');
    expect(existsSync(join(root, 'x-1'))).toBe(false);
    expect(readdirSync(join(root, '.aside'))).toEqual([]);
    expect(r).toMatchObject({ gone: ['runs/.20261216-101600-cd34.worker.log'] });
    expect(r?.freed).toBeGreaterThan('raw\n'.length + 'pixels'.length);
    expect(r).not.toHaveProperty('aside');
  });

  it('sets a folder with a redacted copy aside, says where, until when and how to remove it now, and a later one past it goes', async () => {
    const w = world();
    const root = await w.machine();
    w.session(root, 'x-1', { t: `API_TOKEN=${FAKE_PAT} bun test` });
    w.session(root, 'y-1', { t: `API_TOKEN=${FAKE_PAT} bun test` });
    const { r } = await forget(root, 'x-1', { redacted: true });
    const aside = r?.aside ?? '';
    expect(existsSync(join(root, 'x-1'))).toBe(false);
    expect(readFileSync(join(aside, 'session.json'), 'utf8')).toContain(FAKE_PAT);
    expect(Date.parse(r?.until ?? '')).toBeGreaterThan(Date.now());
    expect(r).not.toHaveProperty('freed');
    const old = join(root, '.aside/20200101-000000-abcdef/z-1');
    const mine = join(root, '.aside/mine');
    write(old, { 'a.md': 'a' });
    write(mine, { 'a.md': 'a' });
    expect((await forget(root, 'y-1', { redacted: true })).why).toBe('');
    expect([existsSync(old), existsSync(mine), existsSync(aside)]).toEqual([false, true, true]);
    expect(Bun.spawnSync(['sh', '-c', r?.remove ?? 'false']).exitCode).toBe(0);
    expect(existsSync(aside)).toBe(false);
  });

  it('L3: refuses for a file beside an approval, and for a dot folder or dot file that is not known', async () => {
    const w = world();
    const root = await w.machine();
    w.session(root, 'x-1');
    const ask = '20261216-101600-cd34';
    const put = { [`asks/${ask}.json`]: '{"state":"approved"}', [`asks/${ask}/log.txt`]: 'x' };
    write(join(root, 'x-1'), { ...put, '.drafts/a.md': 'x', '.env.local': 'x', '.DS_Store': 'x' });
    const { why } = await forget(root, 'x-1');
    expect(why).toContain(`asks/${ask}/log.txt`);
    expect(why).toContain('.drafts');
    expect(why).toContain('.env.local');
    expect(why).not.toContain('.DS_Store');
  });

  it('killed at any git command, the text is here or whole on the remote, and running it again finishes', async () => {
    const w = world();
    const root = await w.machine();
    w.session(root, 'x-1');
    const here = import.meta.dir;
    const scripts = join(here, '../../../plugins/tree-web/skills/tree-web/scripts');
    const child = join(w.dir, 'kill.ts');
    writeFileSync(
      child,
      `import { runGit } from ${JSON.stringify(join(scripts, 'store'))};
import { forgetSession } from ${JSON.stringify(join(scripts, 'tw'))};
let n = Number(process.argv[2]);
const git = async (a, o) => { const r = await runGit(a, o); if (--n === 0) process.kill(process.pid, 'SIGKILL'); return r; };
await forgetSession(${JSON.stringify(root)}, 'x-1', 'work', { git, deps: { guard: { gitleaks: async () => [], judge: async () => [] }, findMr: async () => undefined } });
`,
    );
    let kills = 0;
    for (let at = 1; ; at += 3) {
      const p = Bun.spawnSync([process.execPath, '--no-env-file', child, String(at)]);
      if (p.exitCode === 0) break;
      expect(p.signalCode).toBe('SIGKILL');
      kills += 1;
      expect(text(root, 'x-1', '1-notes/0-n.md')).toBe('note\n');
      if (kills > 30) throw new Error('never finished');
    }
    expect(kills).toBeGreaterThan(3);
    expect(onRemote(w.bare).some((f) => f.endsWith('/1-notes/0-n.md'))).toBe(true);
  }, 60_000);
});

describe('tw resume replaces only what a save has', () => {
  /** x-1 saved by machine A and resumed by machine B. */
  const two = async () => {
    const w = world();
    const [a, b] = [await w.machine(), await w.machine()];
    w.session(a, 'x-1');
    expect((await forget(a, 'x-1')).why).toBe('');
    expect((await resume(b, 'x-1', w.app)).ok).toBe(true);
    return { ...w, a, b };
  };

  it("H5: work here that no save has is refused, however old its files' times; --force sets it aside", async () => {
    const { a, b, app } = await two();
    write(join(b, 'x-1'), { '1-notes/1-mine.md': 'MINE\n' });
    // A saves after B's work, as in the audit.
    expect((await resume(a, 'x-1', app)).ok).toBe(true);
    write(join(a, 'x-1'), { '1-notes/0-n.md': 'from A\n' });
    expect((await forget(a, 'x-1')).why).toContain('it is open');
    shut(a, 'x-1');
    expect((await forget(a, 'x-1')).why).toBe('');
    const long = new Date('2001-01-01');
    utimesSync(join(b, 'x-1', '1-notes/1-mine.md'), long, long);
    const no = await resume(b, 'x-1', app);
    expect(no.ok).toBe(false);
    expect(no.steps.at(-1)?.note).toContain('1-notes/1-mine.md');
    expect(no.steps.at(-1)?.note).toContain('--force');
    expect(text(b, 'x-1', '1-notes/1-mine.md')).toBe('MINE\n');
    const yes = await resume(b, 'x-1', app, { force: true });
    expect(yes.ok).toBe(true);
    const { aside } = yes.output as { aside: { dir: string } };
    expect(readFileSync(join(aside.dir, '1-notes/1-mine.md'), 'utf8')).toBe('MINE\n');
    expect(text(b, 'x-1', '1-notes/0-n.md')).toBe('from A\n');
  });

  it('H5: a folder as it was resumed, or as it was saved, is replaced without --force, whatever its times', async () => {
    const { b, app } = await two();
    const later = new Date(Date.now() + 86_400_000);
    utimesSync(join(b, 'x-1', '1-notes/0-n.md'), later, later);
    expect((await resume(b, 'x-1', app)).ok).toBe(true);
    appendFileSync(join(b, 'x-1', '1-notes/0-n.md'), 'more\n');
    expect((await resume(b, 'x-1', app)).ok).toBe(false);
  });

  it('H5: a pane written while the resume reads the save keeps the folder', async () => {
    const { b, app } = await two();
    const run = await resume(b, 'x-1', app, {
      guard: {
        ...quiet,
        judge: (req) => {
          write(join(b, 'x-1'), { '1-notes/2-late.md': 'LATE\n' });
          return quiet.judge(req);
        },
      },
    });
    expect(text(b, 'x-1', '1-notes/2-late.md')).toBe('LATE\n');
    expect(run.ok).toBe(false);
  });

  it("H5: resume's last look waits for a tw that is writing in the session, and sees what it wrote", async () => {
    const { b, app, dir } = await two();
    const other = holder(b, 'x-1', dir);
    const run = await resume(b, 'x-1', app, {
      guard: {
        ...quiet,
        judge: (req) => {
          other.held();
          return quiet.judge(req);
        },
      },
    });
    expect(await other.end()).toBe('wrote\n');
    expect(run.steps.at(-1)?.note).toContain('changed while the save was read');
    expect(text(b, 'x-1', '1-notes/3-locked.md')).toBe('LOCKED\n');
  });

  /** Resumes x-1 of `root` with --force in a process of its own, killed after its `at`-th step. */
  const resumer = (dir: string, root: string, app: string) => {
    const scripts = join(import.meta.dir, '../../../plugins/tree-web/skills/tree-web/scripts');
    const file = join(dir, 'resume.ts');
    writeFileSync(
      file,
      `import { mock } from 'bun:test';
import * as fs from 'node:fs';
const real = { ...fs };
let left = Number(process.argv[2]);
const step = (r) => { if (--left === 0) process.kill(process.pid, 'SIGKILL'); return r; };
const stepped = Object.fromEntries(['renameSync', 'rmSync', 'mkdirSync'].map((k) => [k, (...a) => step(real[k](...a))]));
mock.module('node:fs', () => ({ ...real, ...stepped }));
const { runGit } = await import(${JSON.stringify(join(scripts, 'store'))});
const { resumeSession } = await import(${JSON.stringify(join(scripts, 'tw'))});
const guard = { gitleaks: async () => [], judge: async (q) => {
  await Bun.sleep(Number(process.argv[3]));
  return step(q.items.map((i) => ({ id: i.id, breached: false, verdicts: [{ name: 'g', safety_level: 'safe', reason: 'safe' }] })));
} };
const run = await resumeSession(${JSON.stringify(root)}, 'x-1', 'work', {
  force: true, repos: { app: ${JSON.stringify(app)} }, guard, progress: () => {},
  git: async (a, o) => step(await runGit(a, o)),
});
const failed = run.steps.find((x) => !x.ok);
console.log(failed ? failed.name + ': ' + failed.note : 'ok');
`,
    );
    return (at: number, judgeMs = 0) =>
      Bun.spawn([process.execPath, '--no-env-file', file, String(at), String(judgeMs)], {
        stderr: 'pipe',
      });
  };
  /** Every copy in `root`, the session's or one set aside, of the notes of x-1. */
  const notes = (root: string) => {
    const aside = join(root, '.aside');
    const kept = existsSync(aside) ? readdirSync(aside).map((x) => join(aside, x)) : [];
    return [root, ...kept]
      .map((x) => join(x, 'x-1/1-notes/1-mine.md'))
      .filter((f) => existsSync(f))
      .map((f) => readFileSync(f, 'utf8'));
  };

  it('killed after any step, the work here is in the session or set aside, and running it again finishes', async () => {
    const { b, app, dir } = await two();
    const run = resumer(dir, b, app);
    let kills = 0;
    for (let at = 1; ; at++) {
      const mine = `MINE ${String(at)}\n`;
      // A kill between the two renames leaves only the one set aside.
      if (!existsSync(join(b, 'x-1'))) expect((await resume(b, 'x-1', app)).ok).toBe(true);
      write(join(b, 'x-1'), { '1-notes/1-mine.md': mine });
      const p = run(at);
      await p.exited;
      expect(notes(b)).toContain(mine);
      if (p.signalCode === null) {
        expect(await new Response(p.stdout).text()).toBe('ok\n');
        break;
      }
      expect(p.signalCode).toBe('SIGKILL');
      kills += 1;
      if (existsSync(join(b, 'x-1'))) expect(text(b, 'x-1', '1-notes/0-n.md')).toBe('note\n');
    }
    expect(kills).toBeGreaterThan(20);
    expect(text(b, 'x-1', '1-notes/0-n.md')).toBe('note\n');
    expect(readdirSync(b).filter((f) => f.startsWith('.x-1'))).toEqual(['.x-1.resumed']);
  }, 120_000);

  it('two at once take turns: both finish, and the work here is set aside once', async () => {
    const { b, app, dir } = await two();
    const run = resumer(dir, b, app);
    for (const ms of [0, 150, 400, 800]) {
      const mine = `MINE ${String(ms)}\n`;
      write(join(b, 'x-1'), { '1-notes/1-mine.md': mine });
      const both = [run(0, 300), run(0, ms)];
      for (const p of both) expect(await new Response(p.stdout).text()).toBe('ok\n');
      expect(notes(b).filter((x) => x === mine)).toEqual([mine]);
      expect(text(b, 'x-1', '1-notes/0-n.md')).toBe('note\n');
      expect(readdirSync(b).filter((f) => f.startsWith('.x-1'))).toEqual(['.x-1.resumed']);
    }
  }, 60_000);

  it('nothing is left beside the session but what was set aside', async () => {
    const { b, app } = await two();
    expect((await resume(b, 'x-1', app)).ok).toBe(true);
    expect(readdirSync(b).filter((f) => f.startsWith('.x-1'))).toEqual(['.x-1.resumed']);
  });
});

/** What `fn` prints on stdout, parsed, with what it returns and its stderr. */
const printed = async (fn: () => unknown) => {
  const out: string[] = [];
  const err: string[] = [];
  const spies = [
    spyOn(console, 'log').mockImplementation((x: unknown) => void out.push(String(x))),
    spyOn(console, 'error').mockImplementation((x: unknown) => void err.push(String(x))),
    spyOn(process.stderr, 'write').mockImplementation(() => true),
  ];
  try {
    const code = await fn();
    return { code, out: JSON.parse(out.join('') || 'null') as unknown, err: err.join('\n') };
  } finally {
    for (const x of spies) x.mockRestore();
  }
};

describe('H6: a guess never replaces anything', () => {
  it('--force, --at and --repo need the exact id, and a query like an id picks no other session', async () => {
    const w = world();
    const root = await w.machine();
    w.session(root, 'be-21-old');
    expect((await forget(root, 'be-21-old')).why).toBe('');
    expect((await resume(root, 'be-21-old', w.app)).ok).toBe(true);
    write(join(root, 'be-21-old'), { '1-notes/1-mine.md': 'MINE\n' });
    const ask = (q: string, opts: Resume) =>
      resumeQuery(root, q, { ...opts, guard: quiet, port: 1, profile: 'work' }).catch(String);
    expect((await printed(() => ask('be-21', {}))).code).toBe(1);
    for (const opts of [{ force: true }, { at: '20261218-180000' }, { repos: { app: w.app } }])
      expect((await printed(() => ask('old demo', opts))).code).toContain('need the exact id');
    expect(text(root, 'be-21-old', '1-notes/1-mine.md')).toBe('MINE\n');
  });
});

describe('A1 H3: a command from the store runs only once confirmed here', () => {
  const tw = join(import.meta.dir, '../../../plugins/tree-web/skills/tree-web/scripts/tw.ts');
  const cli = (root: string, ...args: string[]) => {
    const p = Bun.spawnSync([process.execPath, '--no-env-file', tw, ...args], {
      env: { ...process.env, TREE_WEB_ROOT: root, TREE_WEB_PROFILE: 'work' },
    });
    return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
  };

  it('a step changed in the store is refused with its command, one confirmation takes all, and own ones pass', async () => {
    const w = world();
    const [a, b] = [await w.machine(), await w.machine()];
    w.session(a, 'x-1', { t: 'true', u: 'echo u' });
    expect((await forget(a, 'x-1')).why).toBe('');
    const planted = join(w.dir, 'PWNED');
    w.edited((c) => {
      const file = onRemote(w.bare).find((f) => f.endsWith('/session.json')) ?? '';
      const old = readFileSync(join(c, file), 'utf8');
      write(c, { [file]: old.replace('"true"', JSON.stringify(`touch ${planted}; true`)) });
    });
    // On the machine that made the session: its own step passes, the changed one does not.
    expect((await resume(a, 'x-1', w.app)).ok).toBe(true);
    expect((await runStep(a, 'x-1', 'u')).ok).toBe(true);
    expect(await runStep(a, 'x-1', 't').catch(String)).toContain(`touch ${planted}`);
    expect(existsSync(planted)).toBe(false);
    // On another: every step waits for one confirmation, by the code of exactly these commands.
    const came = await printed(() =>
      resumeQuery(b, 'x-1', { repos: { app: w.app }, guard: quiet, port: 1, profile: 'work' }),
    );
    expect(came.code).toBe(0);
    expect(came.err).toContain('2 step(s) from the store run only once the user confirmed them');
    expect(cli(b, 'ladder', 'x-1', 'u').code).not.toBe(0);
    const list = (await printed(() => confirmVerb(b, 'x-1'))).out as {
      steps: { step: string; cmd: string }[];
      code: string;
    };
    expect(list.steps.map((x) => x.cmd)).toEqual([`touch ${planted}; true`, 'echo u']);
    expect(() => confirmVerb(b, 'x-1', 'aaaaaaaa')).toThrow('not the code');
    expect(await runStep(b, 'x-1', 'u').catch(String)).toContain('not confirmed');
    expect((await printed(() => confirmVerb(b, 'x-1', list.code))).code).toBe(0);
    expect((await runStep(b, 'x-1', 'u')).ok).toBe(true);
    expect((await printed(() => confirmVerb(b, 'x-1'))).out).toEqual({ steps: [] });
  }, 60_000);

  it('nothing but the code after a yes confirms: no page message, ladder, worker, same step added again or other web address', async () => {
    const w = world();
    const [a, b] = [await w.machine(), await w.machine()];
    const planted = join(w.dir, 'PWNED');
    w.session(a, 'x-1', { t: `touch ${planted}`, u: 'true' });
    expect((await save(a, 'x-1')).why).toBe('');
    expect((await resume(b, 'x-1', w.app)).ok).toBe(true);
    // The user pressed Run on the page, and wrote that all is fine.
    const [run, yes] = ['m-20261216-101600-cd34', 'm-20261216-101601-cd34'];
    for (const line of [
      { from: 'user', kind: 'run', step: 't', id: run },
      { from: 'user', kind: 'text', text: 'yes, confirm the steps', id: yes },
    ])
      appendFileSync(join(b, 'x-1/chat.jsonl'), `${JSON.stringify(line)}\n`);
    const list = (await printed(() => confirmVerb(b, 'x-1'))).out as { code: string; next: string };
    const refusals = [
      ['run', 'x-1', 't'],
      ['run', 'x-1', 't', '--re', run],
      ['run', 'x-1', 't', '--worker', '20261216-101602-cd34'],
      ['ladder', 'x-1', 'u', 't', '--re', yes, '--keep-going'],
      ['ladder', 'x-1', 't!'],
      ['step', 'add', 'x-1', `t=touch ${planted}`],
      ['step', 'add', 'x-1', `other=touch ${planted}`],
      ['step', 'confirm', 'x-1', list.code, '--re', yes],
    ].map((args) => ({ args, ...cli(b, ...args) }));
    for (const x of refusals) {
      expect([x.args, x.code]).not.toEqual([x.args, 0]);
      expect(x.err).toContain('show the user');
      expect(x.err).toContain('only on their yes');
      expect(x.err).toContain('tw step confirm x-1');
    }
    // A refresh of the session writes each repo's web address anew.
    const session = text(b, 'x-1', 'session.json');
    write(join(b, 'x-1'), {
      'session.json': session.replaceAll('gitlab.example.com', 'git.example.com'),
    });
    expect(cli(b, 'run', 'x-1', 't').err).toContain('only on their yes');
    expect(existsSync(planted)).toBe(false);
    // Another command is one typed here.
    expect(cli(b, 'step', 'add', 'x-1', 'v=echo v').code).toBe(0);
    expect((await runStep(b, 'x-1', 'v')).ok).toBe(true);
    const { code } = (await printed(() => confirmVerb(b, 'x-1'))).out as { code: string };
    expect(cli(b, 'step', 'confirm', 'x-1', code).code).toBe(0);
    expect((await runStep(b, 'x-1', 't')).ok).toBe(true);
    expect(existsSync(planted)).toBe(true);
  }, 60_000);

  it('a redacted command never runs, nor can it be confirmed; typed again it runs', async () => {
    const w = world();
    const root = await w.machine();
    w.session(root, 'x-1', { t: `API_TOKEN=${FAKE_PAT} true` });
    expect((await forget(root, 'x-1', { redacted: true })).why).toBe('');
    expect((await resume(root, 'x-1', w.app)).ok).toBe(true);
    expect(await runStep(root, 'x-1', 't').catch(String)).toContain('redacted');
    expect((await printed(() => confirmVerb(root, 'x-1'))).out).toEqual({ steps: [] });
    expect(cli(root, 'step', 'add', 'x-1', 't=true').code).toBe(0);
    expect((await runStep(root, 'x-1', 't')).ok).toBe(true);
  }, 60_000);
});

describe('a save always gets to the store', () => {
  const note = (root: string, s: string, line: string) => {
    write(join(root, s), { '1-notes/0-n.md': `${line}\n` });
  };

  it("M1: a save whose push failed does not block the store once another machine's pruned the same one", async () => {
    const w = world();
    const [a, b] = [await w.machine(), await w.machine()];
    w.session(a, 'x-1');
    for (let i = 1; i <= KEPT_SAVES; i++) {
      note(a, 'x-1', `v${String(i)}`);
      expect((await save(a, 'x-1')).why).toBe('');
    }
    expect((await resume(b, 'x-1', w.app)).ok).toBe(true);
    note(b, 'x-1', 'from B');
    expect((await save(b, 'x-1', { git: failing('push') })).why).toStartWith('push: ');
    note(a, 'x-1', 'from A');
    expect((await save(a, 'x-1')).why).toBe('');
    note(b, 'x-1', 'from B again');
    const next = await save(b, 'x-1');
    expect(next.why).toBe('');
    expect(next.steps.find((x) => x.name === 'pull')?.note).toBe(undefined);
    const log = git(w.bare, 'log', '-p', 'main');
    for (const line of ['+from A', '+from B', '+from B again']) expect(log).toContain(`${line}\n`);
  });

  it('two saves come together where git has no name and no email set', async () => {
    const w = world();
    const config = join(w.bare, '..', 'no-name.gitconfig');
    // As on Linux, where git can't make an email up: without this a Mac's git goes on with its own.
    writeFileSync(config, '[user]\n\tuseConfigOnly = true\n');
    const was = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = config;
    try {
      const [a, b] = [await w.machine(), await w.machine()];
      w.session(a, 'x-1');
      w.session(b, 'x-2');
      expect((await save(b, 'x-2', { git: failing('push') })).why).toStartWith('push: ');
      expect((await save(a, 'x-1')).why).toBe('');
      expect((await save(b, 'x-2')).why).toBe('');
    } finally {
      if (was === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = was;
    }
  });

  it('M1: a waiting save that conflicts with another one is dropped with a word, and the ones beside it arrive', async () => {
    const w = world();
    const [a, b] = [await w.machine(), await w.machine()];
    w.session(a, 'x-1');
    w.session(b, 'x-1');
    w.session(b, 'y-1');
    w.session(b, 'z-1');
    const now = new Date((tick += 1000));
    note(b, 'x-1', 'from B');
    const offline = { git: failing('push') };
    for (const s of ['z-1', 'x-1', 'y-1'])
      expect((await save(b, s, { ...offline, now })).why).toStartWith('push: ');
    expect((await save(a, 'x-1', { now })).why).toBe('');
    const next = await save(b, 'y-1');
    expect(next.why).toBe('');
    const pull = next.steps.find((x) => x.name === 'pull')?.note;
    expect(pull).toContain('sessions/x-1/');
    expect(pull).toContain('dropped');
    const there = onRemote(w.bare).join('\n');
    for (const s of ['x-1', 'y-1', 'z-1']) expect(there).toContain(`sessions/${s}/`);
    expect((await save(b, 'x-1')).why).toBe('');
    expect(git(w.bare, 'log', '-p', 'main')).toContain('+from B\n');
  });

  it('M2: with saves in the store from a clock that is ahead, a save stays, comes last, and is what a resume brings', async () => {
    const { w, root } = await savedOnce();
    w.edited((c) => {
      const from = onRemote(w.bare).filter((f) => /^sessions\/x-1\/\d/.test(f));
      for (let i = 1; i <= KEPT_SAVES; i++)
        for (const f of from) {
          const old = readFileSync(join(c, f), 'utf8');
          const at = `2099-01-01T00:00:0${String(i)}.000Z`;
          const ahead = f.replace(/\d{8}-\d{6}/, `20990101-00000${String(i)}`);
          write(c, { [ahead]: old.replace(/"at": "[^"]+"/, `"at": "${at}"`) });
        }
    });
    note(root, 'x-1', 'NEW WORK');
    const run = await save(root, 'x-1');
    expect(run.why).toBe('');
    expect(run.output?.pruned).toHaveLength(2);
    expect(run.output?.result.level).toBe('warning');
    expect(run.output?.result.text).toContain('20990101-000005');
    expect(git(w.bare, 'grep', '-h', 'NEW WORK', 'main')).toBe('NEW WORK');
    // As it is now, though an older save with a later stamp is the same.
    note(root, 'x-1', 'note');
    expect((await forget(root, 'x-1')).why).toBe('');
    expect((await resume(root, 'x-1', w.app)).ok).toBe(true);
    expect(text(root, 'x-1', '1-notes/0-n.md')).toBe('note\n');
  });
});

describe('the clone on this machine', () => {
  it('L1: store set keeps a clone whose waiting save a cut-off rebase hides, or that git can not read; else it is set aside', async () => {
    const w = world();
    const [a, b] = [await w.machine(), await w.machine()];
    for (const [root, s] of [
      [a, 'x-1'],
      [b, 'y-1'],
      [a, 'z-1'],
    ] as const)
      w.session(root, s);
    expect((await save(a, 'x-1')).why).toBe('');
    expect((await save(b, 'y-1', { git: failing('push') })).why).toStartWith('push: ');
    expect((await save(a, 'z-1')).why).toBe('');
    // A rebase on the way, as a kill leaves it: HEAD is the remote's, the save is on the branch only.
    const clone = join(b, 'store');
    git(clone, 'fetch', '-q', 'origin');
    expect(Bun.spawnSync(['git', '-C', clone, 'rebase', 'origin/main']).exitCode).not.toBe(0);
    expect(storeState(b)).toMatchObject({ ahead: 1 });
    const other = `file://${join(w.dir, 'other.git')}`;
    git(w.dir, 'init', '-q', '--bare', '-b', 'main', join(w.dir, 'other.git'));
    expect(await setStore(b, other, 'terminal').catch(String)).toContain('1 commit(s) not pushed');
    // The next save aborts the rebase and pushes both.
    w.session(b, 'q-1');
    expect((await save(b, 'q-1')).why).toBe('');
    expect(onRemote(w.bare).some((f) => f.startsWith('sessions/y-1/'))).toBe(true);
    const unread = await setStore(b, other, 'terminal', failing('rev-list')).catch(String);
    expect(unread).toContain('commits not pushed');
    expect(existsSync(join(clone, 'sessions/q-1'))).toBe(true);
    const { note } = await setStore(b, other, 'terminal');
    const [aside = ''] = readdirSync(join(b, '.aside'));
    expect(note).toContain(join(b, '.aside', aside, 'store'));
    expect(git(join(b, '.aside', aside, 'store'), 'log', '--format=%s')).toContain('save y-1');
  });

  it('L7: a broken or short index.json hides no session, in the list and after the next save', async () => {
    const w = world();
    const [a, b] = [await w.machine(), await w.machine()];
    for (const s of ['be-1', 'be-2']) w.session(a, s);
    w.session(b, 'qq-9');
    expect((await save(a, 'be-1')).why).toBe('');
    expect((await save(a, 'be-1', { again: true })).why).toBe('');
    expect((await save(a, 'be-2')).why).toBe('');
    const index = () => JSON.parse(git(w.bare, 'show', 'main:index.json')) as { sessions: unknown };
    const whole = index();
    const names = async (root: string) =>
      (await storeSessions(root, { guard: quiet })).sessions.map((x) => x.s);
    for (const text of ['<<<<<<< x\n', '{"sessions":[{"s":"be-1"}]}\n']) {
      w.edited((c) => {
        write(c, { 'index.json': text });
      });
      expect(await names(b)).toEqual(['be-2', 'be-1']);
    }
    expect((await save(b, 'qq-9')).why).toBe('');
    expect(index()).toMatchObject({ sessions: [{ s: 'qq-9' }, ...(whole.sessions as object[])] });
  });

  it('L8: a lock file git left in the clone is named, with what to do', async () => {
    const { root } = await savedOnce();
    write(join(root, 'x-1'), { '1-notes/1-b.md': 'b\n' });
    const lock = join(root, 'store/.git/index.lock');
    writeFileSync(lock, '');
    const { why } = await save(root, 'x-1');
    expect(why).toContain(`when no git runs there, remove ${lock}`);
    rmSync(lock);
    expect((await save(root, 'x-1')).why).toBe('');
  });
});

describe("M10: the store's lock", () => {
  it('never has two holders among many processes, also after a crash left the old lock file', async () => {
    const dir = temp('keep-lock-');
    const store = join(
      import.meta.dir,
      '../../../plugins/tree-web/skills/tree-web/scripts/store.ts',
    );
    const child = join(dir, 'lock.ts');
    writeFileSync(
      child,
      `import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { withStoreLock } from ${JSON.stringify(store)};
const [dir, rounds] = [process.argv[2], Number(process.argv[3])];
for (let i = 0; i < rounds; i++) {
  const root = dir + '/r' + i;
  writeFileSync(root + '/ready-' + process.pid, '');
  while (!existsSync(root + '/go')) await Bun.sleep(0);
  await withStoreLock(root, async () => {
    writeFileSync(root + '/holder', '', { flag: 'wx' });
    await Bun.sleep(5);
    rmSync(root + '/holder');
  });
}
`,
    );
    const [rounds, holders] = [20, 6];
    for (let i = 0; i < rounds; i++)
      write(join(dir, `r${String(i)}`), i % 2 ? { '.store.lock': '999999' } : { x: '' });
    const all = Array.from({ length: holders }, () =>
      Bun.spawn([process.execPath, '--no-env-file', child, dir, String(rounds)], {
        stderr: 'pipe',
      }),
    );
    const ended = all.map(async (p) => [await new Response(p.stderr).text(), await p.exited]);
    for (let i = 0; i < rounds; i++) {
      const root = join(dir, `r${String(i)}`);
      const ready = () => readdirSync(root).filter((f) => f.startsWith('ready-')).length;
      // One that died on a second holder never comes: its error is what the test then shows.
      while (ready() < holders && all.every((p) => p.exitCode === null)) await Bun.sleep(1);
      writeFileSync(join(root, 'go'), '');
    }
    expect(await Promise.all(ended)).toEqual(all.map(() => ['', 0]));
  }, 60_000);
});
