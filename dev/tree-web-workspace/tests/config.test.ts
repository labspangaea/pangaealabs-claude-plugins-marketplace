import { afterAll, describe, expect, it } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { withApp } from './agentkit';
import { tempDirs, write } from './testkit';

/** config.ts: the profile's settings file, and `tw config`, which shows and changes it. */

const TW = join(
  import.meta.dir,
  '../../../plugins/tree-web/skills/tree-web/scripts/agent/tw-cli.ts',
);
const { temp, clean } = tempDirs();
afterAll(clean);

const DEV = 'https://dev.shop.example.com/version';
const BASE = 'https://jira.example.com/browse/';

describe('tw config, without a prompt', () => {
  const run = (home: string, args: string[], env: Record<string, string> = {}) => {
    const { TREE_WEB_ROOT: _r, TREE_WEB_PROFILE: _p, CLAUDE_CONFIG_DIR: _c, ...rest } = process.env;
    const p = Bun.spawnSync([process.execPath, '--no-env-file', TW, 'config', ...args], {
      env: withApp(['config', ...args], { ...rest, HOME: home, ...env }),
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
  };

  it("shows, sets and unsets the profile's own settings, as JSON on stdout", () => {
    const home = temp('tw-config-home-');
    const file = (profile: string) => join(home, '.cache', 'tree-web', profile, 'config.json');
    const shown = (res: { code: number; out: string }) => {
      expect(res.code).toBe(0);
      return JSON.parse(res.out) as unknown;
    };
    expect(shown(run(home, []))).toEqual({ profile: 'work', file: file('work'), config: {} });
    expect(existsSync(file('work'))).toBe(false);
    expect(shown(run(home, ['set', 'deploy.backend', DEV]))).toEqual({
      profile: 'work',
      file: file('work'),
      config: { deploy: { backend: DEV } },
    });
    const personal = { TREE_WEB_PROFILE: 'personal' };
    expect(shown(run(home, ['set', 'jira.keys', 'SHOP'], personal))).toEqual({
      profile: 'personal',
      file: file('personal'),
      config: { jira: { keys: ['SHOP'] } },
    });
    // Half of the Jira setting has no effect yet: it says so.
    expect(run(home, [], personal).err).toBe('Jira links are off until jira.base is set too\n');
    expect(run(home, ['set', 'jira.base', BASE], personal).err).toBe('');
    expect(run(home, ['unset', 'jira.keys'], personal).err).toBe(
      'Jira links are off until jira.keys is set too\n',
    );
    expect(shown(run(home, ['unset', 'deploy']))).toMatchObject({ config: {} });
  });

  it('a wrong call is a usage error (exit 2) that lists the keys; a bad value or file is exit 1', () => {
    const home = temp('tw-config-home-');
    for (const args of [
      ['set'],
      ['set', 'jira.base'],
      ['set', 'jira.token', 'x'],
      ['set', 'jira.base', BASE, 'more'],
      ['unset'],
      ['unset', 'nope'],
      ['get', 'jira'],
    ]) {
      const res = run(home, args);
      expect([args, res.code, res.out]).toEqual([args, 2, '']);
      expect(res.err).toContain('deploy.<repo> <url>');
    }
    expect(run(home, ['set', 'jira.base', 'nope'])).toEqual({
      code: 1,
      out: '',
      err: 'jira.base must be an http(s) URL, such as https://dev.example.com/version\n',
    });
    const root = join(home, '.cache', 'tree-web', 'work');
    write(root, { 'config.json': '{"deploys": {}}' });
    for (const args of [[], ['set', 'jira.base', BASE]])
      expect(run(home, args)).toEqual({
        code: 1,
        out: '',
        err: `${join(root, 'config.json')}: there is no setting deploys\n`,
      });
  });
});
