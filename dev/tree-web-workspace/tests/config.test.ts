import { afterAll, describe, expect, it } from 'bun:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  configFile,
  jiraOf,
  readConfig,
  setConfig,
} from '../../../plugins/tree-web/skills/tree-web/scripts/config';
import { jiraPattern, jiraUrl } from '../../../plugins/tree-web/skills/tree-web/scripts/wire';
import { tempDirs, write } from './testkit';

/** config.ts: the profile's settings file, and `tw config`, which shows and changes it. */

const TW = join(import.meta.dir, '../../../plugins/tree-web/skills/tree-web/scripts/tw.ts');
const { temp, clean } = tempDirs();
afterAll(clean);

const DEV = 'https://dev.shop.example.com/version';
const BASE = 'https://jira.example.com/browse/';

describe('the settings file, <root>/config.json', () => {
  it('without a file nothing is set', () => {
    const root = temp('tw-config-');
    expect(readConfig(root)).toEqual({});
    expect(jiraOf({})).toBeNull();
  });

  it('reads what it holds; Jira links need the base and the keys', () => {
    const root = temp('tw-config-');
    const config = { deploy: { backend: DEV }, jira: { base: BASE, keys: ['SHOP', 'WEB2'] } };
    write(root, { 'config.json': JSON.stringify(config) });
    expect(readConfig(root)).toEqual(config);
    expect(jiraOf(config)).toEqual(config.jira);
    expect(jiraOf({ jira: { base: BASE } })).toBeNull();
    expect(jiraOf({ jira: { keys: ['SHOP'] } })).toBeNull();
  });

  it('a file that is not valid throws, naming the file and what is wrong', () => {
    const root = temp('tw-config-');
    const file = configFile(root);
    const said = (text: string): string => {
      write(root, { 'config.json': text });
      try {
        readConfig(root);
      } catch (err) {
        return String(err);
      }
      return 'no error';
    };
    expect(said('{"deploy": ')).toStartWith(`Error: ${file} is not JSON (`);
    expect(said('[]')).toBe(`Error: ${file}: the settings must be a JSON object`);
    // A typo in a key is an error too, not a setting without effect.
    expect(said('{"deploys": {}}')).toBe(`Error: ${file}: there is no setting deploys`);
    expect(said('{"jira": {"bases": "x"}}')).toBe(`Error: ${file}: there is no setting jira.bases`);
    expect(said('{"deploy": {"Back End": "https://x.example.com"}}')).toBe(
      `Error: ${file}: deploy.Back End does not end in a repo name (small letters, digits and dashes, as new-session --repo takes it)`,
    );
    expect(said('{"deploy": {"backend": "dev.example.com"}}')).toBe(
      `Error: ${file}: deploy.backend must be an http(s) URL, such as https://dev.example.com/version`,
    );
    expect(said('{"deploy": {"backend": "file:///etc/hosts"}}')).toContain(
      'deploy.backend must be an http(s) URL',
    );
    expect(said('{"jira": {"base": "https://me:pw@jira.example.com/"}}')).toBe(
      `Error: ${file}: jira.base must be a URL without a user or a password in it`,
    );
    expect(said('{"jira": {"keys": ["shop"]}}')).toBe(
      `Error: ${file}: jira.keys[0] must be a Jira project key in capitals, such as SHOP`,
    );
    expect(said('{"jira": {"keys": []}}')).toBe(
      `Error: ${file}: jira.keys must name at least one project, such as SHOP`,
    );
  });

  it('a key is set and removed on its own, a group whole; an empty group goes, and no temp file stays', () => {
    const root = join(temp('tw-config-'), 'not', 'made', 'yet');
    expect(setConfig(root, 'deploy.backend', DEV)).toEqual({ deploy: { backend: DEV } });
    expect(setConfig(root, 'jira.keys', 'SHOP, WEB2')).toEqual({
      deploy: { backend: DEV },
      jira: { keys: ['SHOP', 'WEB2'] },
    });
    expect(setConfig(root, 'jira.base', BASE)?.jira).toEqual({
      base: BASE,
      keys: ['SHOP', 'WEB2'],
    });
    expect(setConfig(root, 'deploy.backend', null)).toEqual({
      jira: { base: BASE, keys: ['SHOP', 'WEB2'] },
    });
    expect(readConfig(root)).toEqual({ jira: { base: BASE, keys: ['SHOP', 'WEB2'] } });
    expect(setConfig(root, 'jira', null)).toEqual({});
    expect(readdirSync(root)).toEqual(['config.json']);
  });

  it('a key there is none of is undefined, a bad value throws; both leave the file as it was', () => {
    const root = temp('tw-config-');
    setConfig(root, 'deploy.backend', DEV);
    const before = readFileSync(configFile(root), 'utf8');
    for (const key of ['deploy', 'jira', 'jira.', 'jira.token', 'other.x', ''])
      expect(setConfig(root, key, 'x')).toBeUndefined();
    expect(setConfig(root, 'deploy.', null)).toBeUndefined();
    expect(() => setConfig(root, 'jira.base', 'nope')).toThrow('jira.base must be an http(s) URL');
    expect(() => setConfig(root, 'deploy.Back End', DEV)).toThrow('does not end in a repo name');
    expect(readFileSync(configFile(root), 'utf8')).toBe(before);
  });
});

describe('Jira links', () => {
  it('match the keys of the set projects only, under the base with or without its last slash', () => {
    const jira = { base: 'https://jira.example.com/browse', keys: ['SHOP', 'WEB2'] };
    const text = 'SHOP-12 and WEB2-3, not UTF-8, XSHOP-1 or SHOP-';
    expect(text.match(new RegExp(jiraPattern(jira), 'g'))).toEqual(['SHOP-12', 'WEB2-3']);
    expect(jiraUrl(jira, 'SHOP-12')).toBe(`${BASE}SHOP-12`);
    expect(jiraUrl({ ...jira, base: BASE }, 'SHOP-12')).toBe(`${BASE}SHOP-12`);
  });
});

describe('tw config, without a prompt', () => {
  const run = (home: string, args: string[], env: Record<string, string> = {}) => {
    const { TREE_WEB_ROOT: _r, TREE_WEB_PROFILE: _p, CLAUDE_CONFIG_DIR: _c, ...rest } = process.env;
    const p = Bun.spawnSync([process.execPath, '--no-env-file', TW, 'config', ...args], {
      env: { ...rest, HOME: home, ...env },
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
