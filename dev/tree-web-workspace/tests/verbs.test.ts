import { afterAll, describe, expect, it } from 'bun:test';
import { cpSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  LAUNCHER,
  runnable,
  sayRunnable,
} from '../../../plugins/tree-web/skills/tree-web/scripts/agent/launcher';
import {
  UsageError,
  helpText,
  parseArgs,
} from '../../../plugins/tree-web/skills/tree-web/scripts/shared/verbs';
import { withApp } from './agentkit';
import { tempDirs } from './testkit';

/** verbs.ts: the verbs and their flags, `--help`, and the `tw` launcher every printed command names. */

const dirs = tempDirs();
afterAll(() => {
  dirs.clean();
});
const SKILL = resolve(import.meta.dir, '../../../plugins/tree-web/skills/tree-web');
const names = helpText('')
  .split('\n')
  .slice(1)
  .map((line) => line.trim().split(/\s+/)[0] ?? '');
const spawn = (cmd: string[], more: Record<string, string> = {}, cwd = dirs.temp('tw-cwd-')) => {
  // With an app, for the calls that ask one.
  const env = withApp(['sessions'], { ...process.env, TREE_WEB_ROOT: join(cwd, 'root'), ...more });
  const p = Bun.spawnSync(cmd, { cwd, env, stdout: 'pipe', stderr: 'pipe' });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
};

describe('--help', () => {
  it('lists every verb, and each verb its calls and flags, with exit 0', () => {
    expect(names).toContain('question');
    const all = spawn([LAUNCHER, '--help']);
    expect(all).toMatchObject({ code: 0, err: '' });
    for (const name of names) {
      expect(all.out).toContain(`  ${name} `);
      expect(parseArgs([name, '--help']).help).toBe(true);
      expect(helpText(name)).toStartWith(`tw ${name}`);
    }
    const one = spawn([LAUNCHER, 'run', 'x', '--help']);
    expect(one).toMatchObject({ code: 0, err: '' });
    expect(one.out).toContain('--detach');
    expect(one.out).toContain('--re <msg>');
    expect(one.out).not.toContain('--worker');
  });

  it('shows every flag a call in its own text uses', () => {
    for (const name of names)
      for (const [, flag = ''] of helpText(name).matchAll(/--([a-z-]+)/g))
        expect({ name, parsed: parseArgs([name, `--${flag}=x`]).pos }).toEqual({
          name,
          parsed: [name],
        });
  });
});

describe('a bad call', () => {
  it('names what is allowed', () => {
    const said = (argv: string[]) => {
      try {
        parseArgs(argv);
      } catch (err) {
        if (err instanceof UsageError) return err.message;
      }
      return '';
    };
    expect(said(['send', 's', '--title', 'x'])).toBe(
      'unknown flag --title: send takes --file <file>, --re <msg>',
    );
    expect(said(['up', '--fast'])).toBe('unknown flag --fast: up takes no flags');
    expect(said(['wait', 's', 'r', '--minutes'])).toContain('needs a value: --minutes <n>');
    expect(said(['stats'])).toContain('no verb "stats": up, down');
    expect(said([])).toStartWith('no verb: up');
    expect(spawn([LAUNCHER, 'stats']).code).toBe(2);
  });
});

describe('the launcher', () => {
  const skill = join(realpathSync(dirs.temp("tw it's a dir ")), 'tree web');
  cpSync(SKILL, skill, { recursive: true });
  const at = join(skill, 'tw');
  const quoted = `'${at.replaceAll("'", `'\\''`)}'`;
  const shells = ['sh', 'bash', 'zsh', 'fish'].filter((x) => Bun.which(x));

  it.each(shells)('runs from any folder in %s, its path with spaces and a quote', (shell) => {
    const r = spawn([shell, '-c', `${quoted} sessions --json`]);
    expect(r).toEqual({ code: 0, out: '[]\n', err: '' });
  });

  it('runs through a symlink, and passes its arguments on whole', () => {
    const bin = dirs.temp('tw-bin-');
    symlinkSync(at, join(bin, 'far'));
    symlinkSync('far', join(bin, 'tw'));
    const r = spawn(['sh', '-c', 'tw step add x "a b"'], {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
    });
    expect(r.code).toBe(1);
    expect(r.err).toContain('no session x');
  });

  it('leaves the .env of the current folder alone, and says when bun is missing', async () => {
    const cwd = dirs.temp('tw-env-');
    await Bun.write(join(cwd, '.env'), 'TREE_WEB_PROFILE=nobody\n');
    expect(spawn([LAUNCHER, 'sessions'], {}, cwd).code).toBe(0);
    const none = spawn([LAUNCHER, 'up'], { PATH: '/usr/bin:/bin' });
    expect(none.code).toBe(127);
    expect(none.err).toContain('needs bun');
  });

  it('is what a printed command names, and that runs as it is', () => {
    const r = spawn(['sh', '-c', `${quoted} guard x --off`]);
    expect(r.err).toContain(`${quoted} guard <s> --on`);
    const root = join(dirs.temp('tw-hint-'), 'a b');
    const hint = runnable('run tw sessions --json', { TREE_WEB_ROOT: root }).slice('run '.length);
    expect(spawn(['sh', '-c', hint], { TREE_WEB_ROOT: root })).toEqual({
      code: 0,
      out: '[]\n',
      err: '',
    });
  });

  it('is what the documented permission rules match, as is the script behind it, and nothing else', () => {
    // How Claude Code reads them was checked by running it: a `*` is any text (commands.md).
    const docs = readFileSync(join(SKILL, 'references/commands.md'), 'utf8');
    const [push = '', comment = ''] = [...docs.matchAll(/"Bash\(([^)]* do \* [^)]*)\)"/g)].map(
      (m) => m[1] ?? '',
    );
    const covers = (rule: string, command: string) =>
      new RegExp(
        `^${rule
          .split('*')
          .map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
          .join('.*')
          .replace(/ \.\*$/, '( .*)?')}$`,
      ).test(command);
    const said = 'do be-21 r1 push github.com/acme/demo fix/21';
    const script = join(SKILL, 'scripts/agent/tw-cli.ts');
    for (const command of [
      runnable(`tw ${said}`, { TREE_WEB_PROFILE: 'work' }),
      `"${LAUNCHER}" ${said}`,
      `bun --no-env-file "${script}" ${said}`,
    ]) {
      expect(covers(push, command)).toBe(true);
      expect(covers(comment, command)).toBe(false);
    }
    for (const other of ['ask be-21 --action push --title x', 'send be-21 "I push it"', 'up'])
      expect(covers(push, `${LAUNCHER} ${other}`)).toBe(false);
    expect(covers(push, 'for x in a; do git push origin b; done')).toBe(false);
  });

  it('is what a message for the terminal says, and nothing else is changed', () => {
    const { error } = console;
    const said: unknown[][] = [];
    console.error = (...all: unknown[]) => void said.push(all);
    try {
      sayRunnable();
      console.error('run tw up', 7);
    } finally {
      console.error = error;
    }
    expect(said).toEqual([[runnable('run tw up'), 7]]);
    expect(said[0]?.[0]).toContain(`${LAUNCHER} up`);
  });

  it('changes nothing but commands, and keeps a profile that is named', () => {
    const text = 'another tw has it; tree-web runs; its tw.ts; a tw migrate';
    expect(runnable(text, {})).toBe(text);
    const named = runnable('TREE_WEB_PROFILE=work tw resume x', { TREE_WEB_PROFILE: 'personal' });
    expect(named).toBe(`TREE_WEB_PROFILE=work ${LAUNCHER} resume x`);
  });
});
