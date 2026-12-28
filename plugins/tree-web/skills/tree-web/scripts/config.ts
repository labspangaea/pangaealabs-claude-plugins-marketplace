/**
 * The profile's settings, `<root>/config.json`: what tree-web can't read from a repo. Without the
 * file nothing is set, and what needs a setting says so (`tw deploy`) or stays off (Jira links).
 *
 *   {
 *     "deploy": { "<repo>": "<URL of the dev app's version JSON>" },
 *     "jira": { "base": "https://jira.example.com/browse/", "keys": ["SHOP"] },
 *     "hosts": { "git.example.com": "github" }
 *   }
 *
 * `tw config` shows and changes it without a prompt (an installer runs it too). Every read checks
 * the whole file, unknown keys included, so a typo made by hand is an error that names it.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Joi from './vendor/joi';
import { HOSTS, type HostKind } from './links';
import type { Jira } from './wire';

export interface Config {
  /** Each app's dev version URL, by the session's repo name: its JSON's `version` is a commit. */
  deploy?: Record<string, string>;
  /** Where Jira keys link to, and which projects' keys are links: both, or no key is a link. */
  jira?: Partial<Jira>;
  /** Which host a self-hosted one is, by its name, when neither its name nor a login says. */
  hosts?: Record<string, HostKind>;
}

const CONFIG_FILE = 'config.json';
export const configFile = (root: string) => join(root, CONFIG_FILE);

/** A repo's name, as `new-session --repo` takes it. */
const REPO_NAME = /^[a-z0-9][a-z0-9-]*$/;
/** A host's name, as in a remote's address. */
const HOST_NAME = /^[a-z0-9][a-z0-9.-]*$/;
const JIRA_PROJECT = /^[A-Z][A-Z0-9_]*$/;

/** An http(s) URL with no user or password in it: the page and an MR show it. */
const URL_SCHEMA = Joi.string().custom((value: string, helpers) => {
  const url = URL.canParse(value) ? new URL(value) : null;
  const said =
    url === null || !/^https?:$/.test(url.protocol)
      ? '{{#label}} must be an http(s) URL, such as https://dev.example.com/version'
      : url.username !== '' || url.password !== ''
        ? '{{#label}} must be a URL without a user or a password in it'
        : null;
  return said === null ? value : helpers.message({ custom: said });
});
const CONFIG_SCHEMA = Joi.object<Config>({
  deploy: Joi.object().pattern(REPO_NAME, URL_SCHEMA).messages({
    'object.unknown':
      '{{#label}} does not end in a repo name (small letters, digits and dashes, as new-session --repo takes it)',
  }),
  jira: Joi.object({
    base: URL_SCHEMA,
    keys: Joi.array()
      .items(
        Joi.string().pattern(JIRA_PROJECT).messages({
          'string.pattern.base': '{{#label}} must be a Jira project key in capitals, such as SHOP',
        }),
      )
      .min(1)
      .messages({ 'array.min': '{{#label}} must name at least one project, such as SHOP' }),
  }),
  hosts: Joi.object().pattern(HOST_NAME, Joi.valid(...HOSTS)),
})
  .label('the settings')
  .messages({
    'object.base': '{{#label}} must be a JSON object',
    'object.unknown': 'there is no setting {{#label}}',
  });

/** `value` as a Config, or a throw that names the first setting that is wrong, after `where`. */
function checked(value: unknown, where = ''): Config {
  const r = CONFIG_SCHEMA.validate(value, { convert: false, errors: { wrap: { label: false } } });
  if (r.error) throw new Error(`${where}${r.error.message}`);
  return r.value;
}

/** The profile's settings ({} without a file); throws, naming the file, when it isn't valid. */
export function readConfig(root: string): Config {
  const file = configFile(root);
  if (!existsSync(file)) return {};
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`${file} is not JSON (${String(err)}): fix it, or delete it to start again`, {
      cause: err,
    });
  }
  return checked(value, `${file}: `);
}

/** The Jira links' setting, or null while either half of it is missing: then no key is a link. */
export function jiraOf(config: Config): Jira | null {
  const { base, keys } = config.jira ?? {};
  return base !== undefined && keys !== undefined ? { base, keys } : null;
}

export const CONFIG_KEYS =
  'deploy.<repo> <url> | jira.base <url> | jira.keys <KEY>[,<KEY>]... | hosts.<host> github|gitlab';

/** `config` with `key` set to `value`, or removed (null); undefined when there is no such key. */
function withKey(
  config: Config,
  key: string,
  value: string | null,
): Record<string, unknown> | undefined {
  const dot = key.indexOf('.');
  const [group, name] = dot < 0 ? [key, ''] : [key.slice(0, dot), key.slice(dot + 1)];
  if (group !== 'deploy' && group !== 'jira' && group !== 'hosts') return undefined;
  if (name === '') return dot < 0 && value === null ? { ...config, [group]: undefined } : undefined;
  if (group === 'jira' && name !== 'base' && name !== 'keys') return undefined;
  const list = group === 'jira' && name === 'keys';
  const typed = list ? value?.split(',').map((k) => k.trim()) : (value ?? undefined);
  const next = { ...config[group], [name]: typed };
  const empty = Object.values(next).every((v) => v === undefined);
  return { ...config, [group]: empty ? undefined : next };
}

/**
 * Sets `key` (CONFIG_KEYS) to `value`, or with null removes it, or a whole group (`deploy`,
 * `jira`); returns the settings after it, or undefined for a key there is none of. A value that
 * isn't valid throws and leaves the file as it was, and so does a file that already isn't.
 */
export function setConfig(root: string, key: string, value: string | null): Config | undefined {
  const next = withKey(readConfig(root), key, value);
  if (next === undefined) return undefined;
  const config = checked(JSON.parse(JSON.stringify(next))); // JSON drops the undefined ones
  const file = configFile(root);
  mkdirSync(root, { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(config, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
  return config;
}
