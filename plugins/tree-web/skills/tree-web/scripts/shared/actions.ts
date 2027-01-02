/**
 * The typed actions an approval signs (`tw ask --do <file>`) and `tw do` carries out: push a commit
 * to a branch, open a request, post a comment, close an issue, edit an issue's text. There is no
 * other: nothing here merges, forces a push, deletes, or pushes to a default or protected branch.
 * `planActions` pins each when it is asked (the commit, the project, the text now there),
 * `sayCommand` says them in the words of the command, `carryOut` does exactly that, once.
 */
import { createHash } from 'node:crypto';
import { git } from './git';
import { UsageError, shellWord } from './verbs';
import { REQUEST_STATE, hostOf, loginText, remoteWeb, type Host, type Thread } from './host';
import { HOST, WORDS, kindOf, numberIn, repoUrl, wordsOf, type OnHost } from './links';
import { TEXT } from './shape';
import Joi from './vendor/joi';
import { MS_PER_SECOND, SHORT_SHA } from './wire';

/** Every action there is. */
type ActionName = 'push' | 'open' | 'comment' | 'close' | 'edit';
const ACTIONS: readonly ActionName[] = ['push', 'open', 'comment', 'close', 'edit'];

/** One action, as asked and signed. What `planActions` adds is marked (pinned). */
export interface Action {
  do: ActionName;
  repo: string;
  /** The project on its host (pinned): a remote that points elsewhere since is refused. */
  web?: string;
  /** push, open: the branch, and the commit it must hold (HEAD when not given; pinned). */
  branch?: string;
  commit?: string;
  /** open: the branch it goes into, and its title. */
  into?: string;
  title?: string;
  /** close, edit, comment: the issue; comment: or the request. */
  issue?: number;
  request?: number;
  /** open, comment, edit: the pane that holds the text, `<n>.<pane>`. */
  pin?: string;
  /** edit: the SHA-256 of the issue's text when asked (pinned). */
  was?: string;
  /** push, open: why the commit may go without full proof from `tw red`; the user reads it. */
  reason?: string;
}
const NUMBER = Joi.number().integer().min(1);
const PINNED = { web: TEXT, commit: Joi.string().hex(), was: Joi.string().hex() };
const ACTION_SCHEMA = Joi.object<Action>({
  do: Joi.valid(...ACTIONS).required(),
  repo: Joi.string().required(),
  branch: Joi.string(),
  into: Joi.string(),
  title: Joi.string().pattern(/^[^\n\r]{1,255}$/),
  issue: NUMBER,
  request: NUMBER,
  pin: Joi.string(),
  reason: Joi.string().pattern(/^(?=.*\S)[^\n\r]{1,500}$/),
  ...PINNED,
});
export const ACTIONS_SCHEMA = Joi.array<Action[]>().items(ACTION_SCHEMA).min(1);

/** What each action needs, and may have, besides `do` and `repo`. */
const TAKES: Readonly<Record<Action['do'], readonly (keyof Action)[]>> = {
  push: ['branch'],
  open: ['branch', 'into', 'title', 'pin'],
  comment: ['pin'],
  close: ['issue'],
  edit: ['issue', 'pin'],
};
const MAY: Partial<Record<Action['do'], readonly (keyof Action)[]>> = {
  push: ['commit', 'reason'],
  open: ['commit', 'reason'],
  comment: ['issue', 'request'],
};

/** What no approval covers, said in each refusal of an action. */
export const LIMITS =
  "A push is one commit to one branch. A merge, a forced push, a deletion and a push to a default or protected branch are the user's own to do.";

/** How far an action is: kept in the ask's record, so a run that stopped half-way goes on. */
export interface Did {
  state: 'started' | 'done';
  /** A comment: how many with this very text there were before. */
  had?: number;
  url?: string;
}

/** A repo of the session, as far as an action needs it. */
export interface ActionRepo extends OnHost {
  name: string;
  path: string;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const plain = (text: string) => text.replaceAll('\r\n', '\n').trim();
const HEADS = 'refs/heads/';

/** A git command that failed, with what it said: the login is looked at only for these. */
class GitError extends Error {}

/** The value of a field `planActions` made sure of. */
function need<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`the action has no ${what}`);
  return value;
}

/** Why `text` can't be posted on `repo`'s host: GitLab obeys a line that is a quick action. */
export function obeyed(repo: OnHost, text: string): string | null {
  if (kindOf(repo) !== HOST.GITLAB) return null;
  const line = /^\s*(\/[a-z_]+)(?=\s|$)/m.exec(text)?.[1];
  return line === undefined
    ? null
    : `the line that starts with ${line} is a command to GitLab (a quick action): put a word before it`;
}

/** The one repo of the session an action names, its remote still the project `web`. */
export function repoFor<R extends ActionRepo>(repos: readonly R[], a: Action): R {
  const repo = repos.find((r) => r.name === a.repo);
  if (!repo) throw new Error(`${a.repo} is not a repo of the session`);
  if (a.web !== undefined && a.web !== repo.web)
    throw new Error(`${a.repo} is ${repo.web} now, not the approved ${a.web}`);
  return repo;
}

/** Throws when `branch` is the user's own to push to, or the host does not say. */
async function mayPush(repo: OnHost, branch: string): Promise<void> {
  const is = await hostOf(repo).guarded(branch);
  if (is)
    throw new Error(
      `push: ${branch} is ${is === 'default' ? 'the' : 'a'} ${is} branch of ${repo.web}. ${LIMITS}`,
    );
}

/** The repo action `a` is on, once it has just the fields it takes; without what `planActions` adds. */
function checkAction<R extends ActionRepo>(a: Action, repos: readonly R[]): R {
  const missing = TAKES[a.do].filter((k) => !(k in a));
  const takes = ['do', 'repo', ...TAKES[a.do], ...(MAY[a.do] ?? [])];
  const extra = Object.keys(a).filter((k) => !takes.includes(k));
  if (missing.length || extra.length)
    throw new Error(`--do ${a.do}: it takes ${takes.join(', ')}. ${LIMITS}`);
  if (a.do === 'comment' && (a.issue === undefined) === (a.request === undefined))
    throw new Error('--do comment: give issue or request, one of them');
  const repo = repoFor(repos, a);
  for (const name of [a.branch, a.into])
    if (
      name !== undefined &&
      (name.startsWith('-') || git(repo.path, ['check-ref-format', HEADS + name]).code !== 0)
    )
      throw new Error(`--do ${a.do}: ${name} is no branch name. ${LIMITS}`);
  return repo;
}

/** The commit `rev` is in `repo`, for action `a`; a throw when it has none. */
function commitOf(a: Action, repo: ActionRepo, rev: string): string {
  const at = git(repo.path, ['rev-parse', '--verify', `${rev}^{commit}`]);
  if (at.code !== 0) throw new Error(`--do ${a.do}: no commit ${rev} in ${a.repo}. ${LIMITS}`);
  return at.out.trim();
}

const WHOLE_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const WHOLE_HASH = /^[0-9a-f]{64}$/;
/**
 * The app's check of actions the agent part planned: what `planActions` checks without the host, and
 * that each is pinned to this session's project, a whole commit of its repo, or the text it replaces.
 */
export function checkPlanned(actions: readonly Action[], repos: readonly ActionRepo[]): void {
  for (const { web, was, ...a } of actions) {
    const repo = checkAction(a, repos);
    if (web !== repo.web)
      throw new Error(`--do ${a.do}: ${a.repo} is ${repo.web}, not ${web ?? 'given'}`);
    const { commit = '' } = a;
    if (
      a.branch !== undefined &&
      !(WHOLE_COMMIT.test(commit) && commitOf(a, repo, commit) === commit)
    )
      throw new Error(`--do ${a.do}: it is pinned to no whole commit`);
    if (a.do === 'edit' ? !WHOLE_HASH.test(was ?? '') : was !== undefined)
      throw new Error(`--do ${a.do}: only an edit is pinned to the text it replaces`);
  }
}

/** `raw` (the file of `tw ask --do`) checked and pinned to what is there now; a throw says what is wrong. */
export async function planActions(raw: unknown, repos: readonly ActionRepo[]): Promise<Action[]> {
  const read = ACTIONS_SCHEMA.validate(raw, { convert: false });
  if (read.error) throw new Error(`--do: ${read.error.message}. ${LIMITS}`);
  const planned: Action[] = [];
  for (const asked of read.value) {
    const { web: _web, was: _was, ...a } = asked;
    const repo = checkAction(a, repos);
    let more: Partial<Action> = {};
    if (a.branch !== undefined) more = { commit: commitOf(a, repo, a.commit ?? 'HEAD') };
    else if (a.do === 'edit')
      more = { was: sha256((await hostOf(repo).issue(need(a.issue, 'issue'))).body) };
    if (a.do === 'push') await mayPush(repo, need(a.branch, 'branch'));
    planned.push({ ...a, ...more, web: repo.web });
  }
  return planned;
}

const threadOf = (a: Action): Thread =>
  a.request === undefined
    ? { kind: 'issue', n: need(a.issue, 'issue') }
    : { kind: 'request', n: a.request };

/**
 * The actions in the words of the `tw do` command, which it must be given: a permission rule sees
 * only the command. `push|open <project> <branch>`, `comment|close|edit <project> issue|request <n>`.
 */
export const sayWords = (actions: readonly Action[]): string[] =>
  actions.flatMap((a) => {
    const project = need(a.web, 'project').replace(/^https?:\/\//, '');
    if (a.branch !== undefined) return [a.do, project, a.branch];
    const { kind, n } = threadOf(a);
    return [a.do, project, kind, String(n)];
  });
/** `sayWords` as they go into the command. */
export const sayCommand = (actions: readonly Action[]): string =>
  sayWords(actions).map(shellWord).join(' ');

/** One line of markdown for each action, which the approval shows and signs. */
export function sayActions(actions: readonly Action[], repos: readonly ActionRepo[]): string {
  const lines = actions.map((a) => {
    const repo = repoFor(repos, a);
    const { short } = wordsOf(repo);
    const on = a.do === 'push' || a.do === 'open' ? null : threadOf(a);
    const at = on ? repoUrl(repo, on.kind, on.n) : '';
    const branch = `\`${a.branch ?? ''}\``;
    // Whole: it comes from the agent part, and `tw do` pushes just this one.
    const commit = `\`${a.commit ?? ''}\``;
    const why =
      a.reason === undefined
        ? ''
        : `. Claude's reason to let it go without full proof: ${a.reason}`;
    switch (a.do) {
      case 'push':
        return `Push commit ${commit} to branch ${branch} of ${repo.web}${why}`;
      case 'open':
        return `Open a ${short} in ${repo.web} from ${branch} (at ${commit}) into \`${a.into ?? ''}\`, titled "${a.title ?? ''}", with the text of ${a.pin ?? ''}${why}`;
      case 'comment':
        return `Post the text of ${a.pin ?? ''} as a comment on ${at}`;
      case 'close':
        return `Close the issue ${at}`;
      case 'edit':
        return `Replace the text of the issue ${at} with ${a.pin ?? ''}`;
    }
  });
  return `**What \`tw do\` will carry out, and nothing else:**\n\n${lines.map((l, i) => `${String(i + 1)}. ${l}`).join('\n')}`;
}

// ---- carrying out -------------------------------------------------------------------------------

/** One approved action as the app gives it, once all of the approval held: how far it is, and its text. */
export interface Step {
  action: Action;
  repo: ActionRepo;
  text: string;
  did?: Did;
}
/** The app's side: it checks the approval again at each call, and keeps how far each action is. */
interface Work {
  /** Each action there is, by its name. */
  actions: readonly string[];
  /** Action `i`; throws once the approval no longer covers it. */
  step: (i: number) => Promise<Step>;
  /** Puts on record that action `i` begins, and gives it once more: just that is done then. */
  start: (i: number, had?: number) => Promise<Step>;
  done: (i: number, url: string) => Promise<void>;
  /** A request was opened: the session keeps it. */
  opened: (repo: string, url: string) => Promise<unknown>;
}
interface Done {
  action: string;
  url: string;
  /** Carried out by an earlier run. */
  before?: true;
}

/** What `origin` has at `branch`: a commit, or '' for no such branch. */
function remoteHead(repo: ActionRepo, branch: string): string {
  const all = git(repo.path, ['remote', 'get-url', '--push', '--all', 'origin']).out.trim();
  const [url = '', other] = new Set(all.split('\n'));
  if (other !== undefined)
    throw new Error(`origin of ${repo.path} pushes to more than one address`);
  if (remoteWeb(url) !== repo.web)
    throw new Error(`origin of ${repo.path} pushes to another project than ${repo.web}`);
  const r = git(repo.path, ['ls-remote', url, HEADS + branch]);
  if (r.code !== 0) throw new GitError(r.err);
  return r.out.split('\t')[0]?.trim() ?? '';
}

/** Why git could not reach or push to `repo`: which account it wants, and who is logged in. */
async function refused(repo: ActionRepo, err: string): Promise<Error> {
  const url = git(repo.path, ['remote', 'get-url', '--push', 'origin']).out.trim();
  const { hostname, pathname } = new URL(repo.web);
  const user = URL.canParse(url) ? new URL(url).username : '';
  const how = /^https?:/.test(url)
    ? `over https${user ? ` as ${decodeURIComponent(user).split(':')[0] ?? ''}` : ' with the login git keeps for the host'}`
    : `over ssh (${url.split(':')[0] ?? ''}), with this machine's ssh key`;
  const said = err.replace(/\/\/[^@/\s]*@/g, '//').trim();
  return new Error(
    `nothing was changed: the push to ${pathname.slice(1)} on ${hostname} was refused. It needs an account that may push there; git went ${how}. ${await loginText(hostname, kindOf(repo))}. git said: ${said}`,
  );
}

/** The address of action `a` once it is there; null when it is not. `tried`: a run began it. */
async function seen(a: Action, repo: ActionRepo, host: Host, text: string, tried?: Did) {
  const branch = a.branch ?? '';
  switch (a.do) {
    case 'push':
      return remoteHead(repo, branch) === a.commit ? repoUrl(repo, 'commit', a.commit) : null;
    case 'open': {
      const open = await host.requestsFrom(branch);
      const mine = open.find((r) => r.title === a.title && plain(r.body) === plain(text));
      if (mine) return mine.url;
      if (open[0]) throw new Error(`${branch} already has another open request: ${open[0].url}`);
      if (remoteHead(repo, branch) !== a.commit)
        throw new Error(
          `${branch} on ${repo.web} is not at the approved commit ${(a.commit ?? '').slice(0, SHORT_SHA)}: push it, or ask again`,
        );
      return null;
    }
    case 'comment': {
      const same = (await host.comments(threadOf(a))).filter((c) => plain(c.body) === plain(text));
      return tried && same.length > (tried.had ?? 0) ? (same.at(-1)?.url ?? null) : null;
    }
    case 'close': {
      const issue = await host.issue(need(a.issue, 'issue'));
      return issue.state === REQUEST_STATE.CLOSED ? issue.url : null;
    }
    case 'edit': {
      const issue = await host.issue(need(a.issue, 'issue'));
      if (plain(issue.body) === plain(text)) return issue.url;
      if (sha256(issue.body) !== a.was)
        throw new Error(`${issue.url} was edited since you asked: read it and ask again`);
      return null;
    }
  }
}

async function act({ action: a, repo, text }: Step): Promise<void> {
  const branch = a.branch ?? '';
  const host = hostOf(repo);
  switch (a.do) {
    case 'push': {
      await mayPush(repo, branch);
      // No force and a full commit id: git refuses what is no fast-forward, and nothing is deleted.
      // Nothing comes along from the git settings: tags, submodules, push options (GitLab obeys them).
      const args = [
        '-c',
        'push.pushOption=',
        'push',
        '--no-follow-tags',
        '--recurse-submodules=no',
        'origin',
        `${need(a.commit, 'commit')}:${HEADS}${branch}`,
      ];
      const r = git(repo.path, args);
      if (r.code !== 0) throw new GitError(r.err);
      return;
    }
    case 'open':
      return host.open({ branch, into: a.into ?? '', title: a.title ?? '', body: text });
    case 'comment':
      return host.comment(threadOf(a), text);
    case 'close':
      return host.close(need(a.issue, 'issue'));
    case 'edit':
      return host.edit(need(a.issue, 'issue'), text);
  }
}

const LOGIN = /permission|denied|authenticat|could not read|not found|not allowed|\b40[134]\b/i;
const READS = 4;

/** Action `i`, from what is there now to its address; a throw changed nothing it doesn't name. */
async function carry({ action: a, repo, text, did: was }: Step, i: number, w: Work): Promise<Done> {
  const host = hostOf(repo);
  const wrong = obeyed(repo, text);
  if (wrong !== null) throw new Error(wrong);
  if (was?.state === 'done') return { action: a.do, url: was.url ?? '', before: true };
  const finish = async (url: string): Promise<Done> => {
    try {
      if (a.do === 'open') await w.opened(a.repo, url);
      await w.done(i, url);
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      throw new Error(`it is there (${url}), but not on record yet: ${why}`, { cause: err });
    }
    return { action: a.do, url };
  };
  const there = await seen(a, repo, host, text, was);
  if (there !== null) return finish(there);
  const had =
    !was && a.do === 'comment'
      ? (await host.comments(threadOf(a))).filter((c) => plain(c.body) === plain(text)).length
      : undefined;
  const now = await w.start(i, had);
  if (now.did?.state !== 'started') throw new Error('the app did not put it on record');
  await act(now);
  // Read back: a host may take a moment to list what it just took.
  for (let n = 1; n <= READS; n++) {
    const url = await seen(a, repo, host, text, now.did);
    if (url !== null) return finish(url);
    await Bun.sleep(n * MS_PER_SECOND);
  }
  throw new Error(`${WORDS[kindOf(repo)].host} took it, but it is not there yet: run tw do again`);
}

/**
 * Carries out the approved actions in order, each once; stops at the first that fails. Run again, it
 * goes on there: what a stopped run began is looked up before it is done.
 */
export async function carryOut(w: Work) {
  const done: Done[] = [];
  for (const [i, action] of w.actions.entries()) {
    let step: Step | undefined;
    try {
      step = await w.step(i);
      done.push(await carry(step, i, w));
    } catch (err) {
      const said = err instanceof Error ? err.message : String(err);
      const login = err instanceof GitError && LOGIN.test(said) && step;
      const why = login ? (await refused(login.repo, said)).message : said.trim();
      return { done, failed: { action, at: i + 1, why } };
    }
  }
  return { done };
}

/** The number of the request of `repo` at `url`. */
export function requestIn(repo: OnHost, url: string): number {
  const n = numberIn(repo, 'request', url);
  if (n === null)
    throw new UsageError(`--opened ${url}: expected ${repoUrl(repo, 'request', '<n>')}`);
  return n;
}
