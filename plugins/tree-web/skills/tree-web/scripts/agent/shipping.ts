/**
 * What `tw shot`, `tw mr` and `tw do` do on the agent part's side: they read the image file and the host, and
 * send what they found. The app checks, guards and writes it, and says what of an approval may be done.
 */
import { existsSync, readFileSync } from 'node:fs';
import { carryOut, requestIn, type Did, type Step } from '../shared/actions';
import { MR_PARTS, newSecret, type Material } from '../shared/contract';
import { MAX_IMAGE, TOO_BIG, hostOf } from '../shared/host';
import { smallerShot } from '../shared/images';
import { HOSTS, wordsOf, type OnHost } from '../shared/links';
import { arrayOf, field, isObject, isOneOf, isShape, isString, opt } from '../shared/narrow';
import { persist, type Ask } from './runner';
import { UsageError, shellWord } from '../shared/verbs';
import { MS_PER_SECOND } from '../shared/wire';

type At = `/${string}`;

/** `tw shot`: sends the image in `file`, a PNG made smaller first; what the app answers. */
export async function sendShot(
  ask: Ask,
  at: At,
  file: string,
  { note, ...shows }: { screen: string; role: string; when: string; note?: string | undefined },
): Promise<unknown> {
  if (!existsSync(file)) throw new UsageError(`no file ${file}`);
  const bytes = await smallerShot(readFileSync(file));
  if (bytes.length > MAX_IMAGE) throw new Error(TOO_BIG);
  const query = new URLSearchParams({ ...shows, ...(note === undefined ? {} : { note }) });
  return ask(`${at}/assets?${query.toString()}`, bytes);
}

/** The request at `url` as its host has it now. */
const readOpened = (repo: OnHost, url: string) => hostOf(repo).request(requestIn(repo, url));

const isOnHost = isShape<OnHost>({
  web: isString,
  host: opt((x): x is (typeof HOSTS)[number] => isOneOf(HOSTS, x)),
});
/** `tw mr <s> <repo> --opened <url>`. */
export async function sendOpened(ask: Ask, at: At, repo: string, url: string): Promise<unknown> {
  const on = await ask(`${at}/read/repo?name=${encodeURIComponent(repo)}`);
  if (!isOnHost(on)) throw new Error(`the app did not say where ${repo} is`);
  const { state, merged } = await readOpened(on, url);
  return ask(`${at}/act`, { do: 'request', repo, url, state, merged });
}

const isMaterial = isShape<Material>({
  repo: isOnHost,
  refs: isString,
  trees: isString,
  screens: isString,
  ladder: isString,
  left_out: arrayOf(isString),
  elsewhere: arrayOf(isString),
});
/** The parts of the text the agent wrote, and what goes in and makes it the final (`--uploads`). */
export interface MrParts {
  what?: string | undefined;
  captures?: string | undefined;
  words?: string | undefined;
  followup?: string | undefined;
  trees?: string[] | undefined;
  screens?: string[] | undefined;
  uploads?: Record<string, string> | undefined;
}
/** A part the agent gave, trimmed; undefined when it gave none or only blanks. */
const given = (text: string | undefined) => (text?.trim() ? text.trim() : undefined);

/** `tw mr <s> <repo> --draft`, and `--final` without `--ask`: puts the text together, and sends it. */
export async function sendMr(ask: Ask, at: At, repo: string, o: MrParts): Promise<object> {
  const query = new URLSearchParams({ repo });
  for (const x of o.trees ?? []) query.append('tree', x);
  for (const x of o.screens ?? []) query.append('screen', x);
  const made = await ask(`${at}/read/mr?${query.toString()}`);
  if (!isMaterial(made)) throw new Error(`the app did not say what is in the text of ${repo}`);
  const { short } = wordsOf(made.repo);
  const { what, captures, words } = MR_PARTS;
  const parts = [
    what.heading,
    given(o.what) ??
      `${what.todo}, what changed and why; the decision source; cross-repo: the other ${short} and the merge order -->`,
    made.refs,
    captures.heading,
    given(o.captures) ??
      `${captures.todo}, one <details> per call; or "None: no endpoint changed." -->`,
    made.trees,
    made.screens,
    '## Test ladder',
    made.ladder,
    words.heading,
    given(o.words) ?? `${words.todo}; "needs decision" items -->`,
    `## Follow-up (not in this ${short})`,
    given(o.followup) ?? 'None.',
  ];
  const text = `${parts.filter(Boolean).join('\n\n')}\n`;
  const said = field(await ask(`${at}/act`, { do: 'mr', repo, text, uploads: o.uploads }), 'mr');
  return {
    ...(isObject(said) ? said : {}),
    screens_left_out: made.left_out,
    ...(made.elsewhere.length ? { elsewhere: made.elsewhere } : {}),
  };
}

const isStarted = isShape<{ actions: string[] }>({ actions: arrayOf(isString) });
const isStep = isShape<Step>({
  action: (x): x is Step['action'] => isObject(x) && isString(field(x, 'do')),
  repo: (x): x is Step['repo'] => isOnHost(x) && isString(field(x, 'path')),
  text: isString,
  did: opt((x): x is Did => isObject(x)),
});
/** How long `tw do` waits for an app that went away meanwhile; run again, it goes on where it was. */
const CARRY_TRY_S = 30;

/**
 * `tw do`: carries out what approval `id` signed, action by action, each just as the app gives it
 * (`POST asks/:id/carry`) once it checked the approval again. How it went, and the next command.
 */
export async function sendDo(
  ask: Ask,
  { s, id, ...command }: { s: string; id: string; said: string[]; uploads: Record<string, string> },
) {
  const at: At = `/api/s/${s}`;
  const body = { claim: newSecret(), pid: process.pid, ...command };
  const path: At = `${at}/asks/${id}/carry`;
  const begun = await ask(path, body);
  if (!isStarted(begun)) throw new Error('the app did not say what to do');
  const say = (i: number, did?: Did) =>
    persist((start) => ask(path, { ...body, at: i, did }, start), CARRY_TRY_S * MS_PER_SECOND);
  const step = async (i: number, did?: Did) => {
    const given = await say(i, did);
    if (!isStep(given)) throw new Error('the app did not say what to do');
    return given;
  };
  const out = await carryOut({
    actions: begun.actions,
    step: (i) => step(i),
    start: (i, had) => step(i, { state: 'started', ...(had === undefined ? {} : { had }) }),
    done: async (i, url) => void (await say(i, { state: 'done', url })),
    opened: (repo, url) => sendOpened(ask, at, repo, url),
  });
  const again = `tw do ${s} ${id} ${command.said.map(shellWord).join(' ')}`;
  return { ...out, next: out.failed ? again : `tw send ${s} -` };
}
