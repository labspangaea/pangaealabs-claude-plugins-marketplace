import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { chmodSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  branchAt,
  noBaseOf,
  repointed,
  troubleOf,
  type RepoNote,
} from '../../../plugins/tree-web/skills/tree-web/scripts/reponotes';
import type { Repo } from '../../../plugins/tree-web/skills/tree-web/scripts/session';
import { changesFromGit } from '../../../plugins/tree-web/skills/tree-web/scripts/tw';
import { repoint } from '../../../plugins/tree-web/skills/tree-web/scripts/tw';
import { stubbed } from './stubbed';
import { git, write } from './testkit';

/** What window 9 says of a repo with nothing to show, and `tw repoint`, which its hint names. */

setDefaultTimeout(20_000);
const { dirs, root, tw, start, serve, clean } = stubbed();
const page = serve();
afterAll(() => {
  page.server.stop();
  clean();
});

const URL = 'git@gitlab.example.com:g/demo.git';
/** A repo with one commit on `main`, known as origin/main too. */
const made = () => {
  const dir = realpathSync(dirs.temp('rn-'));
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, { 'a.txt': 'one\n' });
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'first');
  git(dir, 'remote', 'add', 'origin', URL);
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return dir;
};
const file = (s: string) => join(root, s, 'session.json');
const session = (s: string) =>
  JSON.parse(readFileSync(file(s), 'utf8')) as { repos: Repo[] } & Parameters<
    typeof changesFromGit
  >[0];
/** Session `s` on the repos `at` (name → folder), as new-session would leave it. */
const on = async (s: string, at: Record<string, string>) => {
  await start(s);
  const was = session(s);
  const [first] = was.repos;
  const repos = Object.entries(at).map(([name, path]) => ({
    ...first!,
    name,
    path,
    ref: 'origin/main',
    sha: git(path, 'rev-parse', 'HEAD'),
  }));
  writeFileSync(file(s), JSON.stringify({ ...was, repos }));
};
interface List {
  files: { repo: string; path: string }[];
  failed?: RepoNote[];
  no_base?: RepoNote[];
}
const list = async (s: string, view: string) =>
  (await page.get(`s/${s}/changes?base=${view}`)) as List;
const why = async (s: string, view: string) =>
  ((await page.get(`s/${s}/changes?base=${view}&why=1`)) as { notes: RepoNote[] }).notes;
const until = async (ok: () => Promise<boolean>) => {
  for (let i = 0; i < 100; i++) {
    if (await ok()) return true;
    await Bun.sleep(50);
  }
  return false;
};
const paths = (l: List) => l.files.map((f) => `${f.repo}:${f.path}`).sort();

describe('an empty view says why', () => {
  it('nothing yet; then committed on this branch, with the view that has it', async () => {
    const dir = made();
    await on('e-1', { app: dir });
    const NOTHING = 'app: nothing has changed yet. Each write there shows here as it lands.';
    expect(await why('e-1', 'HEAD')).toEqual([{ repo: 'app', text: NOTHING }]);
    expect(await why('e-1', 'mr')).toEqual([
      { repo: 'app', text: 'app: nothing on this branch yet that origin/main does not have.' },
    ]);
    write(dir, { 'a.txt': 'two\n' });
    expect(await why('e-1', 'HEAD')).toEqual([]); // it has something to show
    git(dir, 'commit', '-qam', 'second');
    expect(await why('e-1', 'HEAD')).toEqual([
      {
        repo: 'app',
        text: 'app: everything is committed: 1 commit on this branch.',
        view: 'mr',
      },
    ]);
    expect(await why('e-1', 'mr')).toEqual([]);
  });

  it('another worktree has the changes: the command it prints shows them here, and keeps the rest', async () => {
    const dir = made();
    const other = `${dir}-other work`;
    const theirs = `${dir}-theirs`;
    const fewer = `${dir}-a-few`;
    git(dir, 'worktree', 'add', '-q', '--detach', fewer);
    write(fewer, { 'a.txt': 'four\n' });
    git(dir, 'worktree', 'add', '-q', '-b', 'fix/x', other);
    git(dir, 'worktree', 'add', '-q', '-b', 'fix/y', theirs);
    write(other, { 'a.txt': 'two\n', 'b.txt': 'new\n' });
    write(theirs, { 'a.txt': 'three\n' });
    await on('e-2', { app: dir });
    await on('e-3', { app: theirs }); // another session's work is no hint
    const notes = await why('e-2', 'HEAD');
    expect(notes.map((x) => x.text)).toEqual([
      'app: nothing has changed yet. Each write there shows here as it lands.',
      `app: another folder has 2 changed files: ${other} (branch fix/x). To show that one here, run this:`,
      `app: another folder has 1 changed file: ${fewer}. To show that one here, run this:`,
    ]);
    const command = notes[1]?.command ?? '';
    expect(command).toStartWith('TREE_WEB_ROOT=');
    const before = session('e-2');
    const p = Bun.spawnSync(['sh', '-c', command], { stdout: 'pipe', stderr: 'pipe' });
    expect({ code: p.exitCode, err: p.stderr.toString() }).toEqual({ code: 0, err: '' });
    expect(p.stdout.toString()).toBe(`app: ${other} (branch fix/x)\n`);
    expect(session('e-2')).toEqual({ ...before, repos: [{ ...before.repos[0]!, path: other }] });
    expect(await until(async () => (await list('e-2', 'HEAD')).files.length === 2)).toBe(true);
    git(dir, 'worktree', 'remove', '--force', other);
    git(dir, 'worktree', 'remove', '--force', theirs);
    git(dir, 'worktree', 'remove', '--force', fewer);
  });
});

describe('one repo git can’t show never hides the others', () => {
  it('one with only main, one with no remote, one in a merge, one git can’t read: files or a sentence', async () => {
    const [main, alone, merging, broken] = [made(), made(), made(), made()] as const;
    write(main, { 'a.txt': 'main\n' });
    git(alone, 'remote', 'remove', 'origin');
    write(alone, { 'a.txt': 'alone\n' });
    git(merging, 'checkout', '-q', '-b', 'fix');
    write(merging, { 'a.txt': 'fix\n' });
    git(merging, 'commit', '-qam', 'fix');
    git(merging, 'checkout', '-q', 'main');
    write(merging, { 'a.txt': 'other\n' });
    git(merging, 'commit', '-qam', 'other');
    expect(() => git(merging, 'merge', 'fix')).toThrow();
    await on('m-1', { main, alone, merging, broken });
    const index = join(broken, '.git', 'index');
    const whole = readFileSync(index);
    writeFileSync(index, 'not an index');

    const head = () => list('m-1', 'HEAD');
    expect(await until(async () => (await head()).failed !== undefined)).toBe(true);
    const uncommitted = await head();
    expect(paths(uncommitted)).toEqual(['alone:a.txt', 'main:a.txt', 'merging:a.txt']);
    const branch = await list('m-1', 'mr');
    expect(paths(branch)).toEqual(['main:a.txt', 'merging:a.txt']);
    expect(branch.no_base).toEqual([
      { repo: 'alone', text: 'alone: it has no remote, so there is no branch to compare with.' },
    ]);
    for (const { failed } of [uncommitted, branch]) {
      expect(failed).toMatchObject([
        {
          repo: 'broken',
          text: 'broken: git could not read it. This says more:',
          command: `git -C ${broken} status`,
        },
      ]);
      expect(failed?.[0]?.details).toContain('index');
    }
    // Neither the sentence nor the command line's output has git's own words.
    const said = await tw(['changes', 'm-1', '--base', 'mr', '--json'], page.env).done;
    expect(said.code).toBe(0);
    expect(said.out).toContain('git could not read it');
    expect(said.out).not.toContain('details');
    // Read again once it can be, without a word from the user.
    writeFileSync(index, whole);
    expect(await until(async () => (await head()).failed === undefined)).toBe(true);
  });

  it('each known failure is one plain sentence with what to do', () => {
    const at = { name: 'app', path: '/x/my app' };
    const said = (err: string) => troubleOf(at, err);
    expect(said('Executable not found in $PATH: "git"')).toEqual({
      repo: 'app',
      text: 'app: git was not found on this computer, so no changes can be read. Install it, then start the page again.',
      details: 'Executable not found in $PATH: "git"',
    });
    expect(said("fatal: detected dubious ownership in repository at '/x'").command).toBe(
      "git config --global --add safe.directory '/x/my app'",
    );
    expect(said("fatal: ambiguous argument 'HEAD': unknown revision").text).toBe(
      'app: it has no commit yet, so there is nothing to compare with.',
    );
    const repo = (path: string): Repo => ({ ...session('m-1').repos[0]!, name: 'app', path });
    const dir = made();
    expect(noBaseOf(repo(dir), 'origin/main')).toMatchObject({
      text: 'app: this branch and origin/main have no commit in common here. Fetch the rest:',
      command: `git -C ${dir} fetch origin`,
    });
    expect(noBaseOf(repo(dir), null).command).toBe(`git -C ${dir} remote set-head origin --auto`);
    git(dir, 'update-ref', '-d', 'refs/remotes/origin/main');
    expect(noBaseOf(repo(dir), null).text).toBe(
      'app: no branch of its remote is here yet. Fetch them:',
    );
  });

  it('a repo with no commit yet says so, and one whose first commit comes shows', async () => {
    const dir = made();
    await on('n-1', { app: dir });
    git(dir, 'update-ref', '-d', 'refs/heads/main');
    const failed = async () => (await list('n-1', 'HEAD')).failed?.[0]?.text;
    expect(await until(async () => (await failed())?.includes('no commit yet') ?? false)).toBe(
      true,
    );
    expect(await why('n-1', 'mr')).toEqual([]);
  });
});

describe('tw repoint', () => {
  it('moves the repos it is given, to the top of their checkout, and leaves the others', async () => {
    const [app, web] = [made(), made()];
    await on('r-2', { app, web });
    const twin = `${app}-twin`;
    git(app, 'worktree', 'add', '-q', '-b', 'twin', twin);
    write(twin, { 'src/b.txt': 'b\n' });
    const was = session('r-2');
    const now = repointed(was, new Map([['app', join(twin, 'src')]]));
    expect(now.repos).toEqual([{ ...was.repos[0]!, path: twin }, was.repos[1]!]);
    expect(branchAt(twin)).toBe('twin');
    expect(repoint(root, 'r-2', new Map([['app', twin]])).map((r) => r.path)).toEqual([twin]);
    expect(session('r-2').repos).toEqual(now.repos);
    const to = (path: string) => () => repointed(was, new Map([['app', path]]));
    expect(to(join(root, 'nowhere'))).toThrow('is no git checkout');
    const later = { ...was, repos: [{ ...was.repos[0]!, sha: 'a'.repeat(40) }] };
    expect(() => repointed(later, new Map([['app', app]]))).toThrow('does not have commit aaaaaaa');
    git(web, 'remote', 'set-url', 'origin', 'git@gitlab.example.com:g/other.git');
    expect(to(web)).toThrow('is no checkout of gitlab.example.com/g/demo');
    expect(() => repointed(was, new Map([['api', app]]))).toThrow('no repo api in this session');
    git(app, 'worktree', 'remove', '--force', twin);
  });

  it('takes a checkout whose remote is an ssh alias of GitHub', async () => {
    const dir = made();
    await on('r-3', { app: dir });
    const hub = readFileSync(file('r-3'), 'utf8').replace(
      /"web":\s*"[^"]*"/,
      '"web": "https://github.com/g/demo"',
    );
    writeFileSync(file('r-3'), hub);
    git(dir, 'remote', 'set-url', 'origin', 'git@github.com-work:g/demo.git');
    const bin = dirs.temp('rn-bin-');
    write(bin, { ssh: '#!/bin/sh\necho "hostname github.com"\n' });
    chmodSync(join(bin, 'ssh'), 0o755);
    const env = { ...page.env, PATH: `${bin}:${process.env.PATH ?? ''}` };
    const said = await tw(['repoint', 'r-3', 'app', dir], env).done;
    expect(said).toMatchObject({ code: 0, err: '' });
    expect(said.out).toStartWith(`app: ${dir} (branch `);
  });

  it('refuses what is no checkout of the project, or lacks the commit, and changes nothing', async () => {
    const dir = made();
    const [stranger, behind] = [made(), made()];
    git(stranger, 'remote', 'set-url', 'origin', 'git@gitlab.example.com:g/other.git');
    write(dir, { 'a.txt': 'two\n' });
    git(dir, 'commit', '-qam', 'only here');
    await on('r-1', { app: dir });
    const before = readFileSync(file('r-1'), 'utf8');
    const plain = realpathSync(dirs.temp('rn-plain-'));
    for (const [args, why] of [
      [['app', plain], `${plain} is no git checkout`],
      [['app', stranger], `${stranger} is no checkout of gitlab.example.com/g/demo`],
      [['app', behind], `Fetch it: git -C ${behind} fetch origin`],
      [['web', dir], 'no repo web in this session: app'],
      [['app'], 'repoint <s> <repo> <path>'],
    ] as const) {
      const said = await tw(['repoint', 'r-1', ...args], page.env).done;
      expect(said.code).toBeGreaterThan(0);
      expect(said.err).toContain(why);
    }
    expect(readFileSync(file('r-1'), 'utf8')).toBe(before);
  });
});
