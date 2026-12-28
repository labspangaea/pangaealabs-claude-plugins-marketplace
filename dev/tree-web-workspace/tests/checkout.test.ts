import { afterAll, describe, expect, it } from 'bun:test';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  git as run,
  gitOut,
  isCheckout,
  remoteKey,
} from '../../../plugins/tree-web/skills/tree-web/scripts/checkout';
import { git, tempDirs, write } from './testkit';
import { splitCommand, withCommand } from '../../../plugins/tree-web/skills/tree-web/scripts/wire';

/**
 * checkout.ts's parts on their own: what counts as a checkout, git in a folder that is not there,
 * and one key per project. What the chains, the CLI and the server make of them (reading code in
 * another session's checkout, refusing, the message's command pasted) is in tw.test.ts ("a repo
 * whose folder is gone"); a resume's use of them in store.test.ts.
 */
const { temp, clean } = tempDirs();
afterAll(clean);

const repo = () => {
  const dir = realpathSync(temp('checkout-'));
  write(dir, { 'a.txt': '1\n' });
  git(dir, 'init', '-q');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'first');
  return dir;
};

describe('isCheckout', () => {
  it('a clone and a worktree are; a missing folder, a file, a plain folder and one inside a repo are not', () => {
    const main = repo();
    const tree = join(main, '..', `${main.split('/').pop() ?? ''}-wt`);
    git(main, 'worktree', 'add', '-q', '-b', 'b', tree);
    write(main, { 'sub/b.txt': '' });
    expect([main, tree].map(isCheckout)).toEqual([true, true]);
    expect([`${main}-no`, join(main, 'a.txt'), join(main, 'sub')].map(isCheckout)).toEqual([
      false,
      false,
      false,
    ]);
    // A worktree whose clone is gone keeps a `.git` file that leads nowhere.
    rmSync(main, { recursive: true });
    expect(isCheckout(tree)).toBe(false);
    rmSync(tree, { recursive: true });
    mkdirSync(join(tree, '.git'), { recursive: true });
    expect(isCheckout(tree)).toBe(false);
    rmSync(join(tree, '.git'), { recursive: true });
    writeFileSync(join(tree, '.git'), 'not a git file\n');
    expect(isCheckout(tree)).toBe(false);
  });
});

describe('git', () => {
  it('in a folder that is not there fails and names the folder, instead of throwing', () => {
    const none = join(repo(), 'none');
    expect(run(none, ['status'])).toEqual({ code: 128, out: '', err: `${none}: no such folder` });
    expect(gitOut(none, ['status'])).toBeNull();
  });

  it('reads its stdin when given', () => {
    const dir = repo();
    const head = git(dir, 'rev-parse', 'HEAD');
    expect(run(dir, ['cat-file', '--batch-check=%(objecttype)'], `${head}\n`).out).toBe('commit\n');
  });
});

it('remoteKey is one key for every way to write a remote', () => {
  for (const url of [
    'git@Host.example:g/x.git',
    'ssh://git@host.example:2222/g/x.git',
    'https://oauth2:secret@host.example/g/x/',
    'https://host.example/g/x',
  ])
    expect(remoteKey(url)).toBe('host.example/g/x');
  expect(remoteKey('file:///a/b.git')).toBe('/a/b');
});

it('splitCommand takes off the command withCommand put on the last line, and nothing else', () => {
  for (const command of [
    "TREE_WEB_PROFILE=work bun --no-env-file /x/tw.ts new-session a --repo 'a=/b@c'",
    "TREE_WEB_ROOT='/a b' bun --no-env-file /x/tw.ts new-session a",
  ])
    expect(splitCommand(withCommand('It is gone.', command))).toEqual({
      said: 'It is gone.',
      command,
    });
  for (const text of ['', 'one line', 'bun --no-env-file x', 'two\nlines of problems'])
    expect(splitCommand(text)).toEqual({ said: text, command: null });
});
