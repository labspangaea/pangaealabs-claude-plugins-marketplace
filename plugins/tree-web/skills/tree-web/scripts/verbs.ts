/**
 * The verbs of `tw`: one table that the parser, `--help` and the errors all read, so a flag is
 * written down once. And how tw names itself in what it prints: the command to run it again.
 */
import { LAUNCHER, shellWord } from './checkout';

/** A bad call: the CLI exits 2. */
export class UsageError extends Error {}

/** What each flag takes ('' for a flag that is on or off) and does. */
const FLAGS = {
  action: ['push|mr|comment|close|other', 'what the approval is for'],
  again: ['', 'asks the same once more, after it expired'],
  answer: ['<q>=<option>', 'draws the tree with this ❓ answered; repeats'],
  app: ['<repo>=<sha>', 'the commit dev must run; repeats'],
  ascii: ['', 'as text (the only form)'],
  as: ['<id>', 'the known lesson it is one more hit of'],
  ask: ['<ask-id>', 'the approval whose pinned draft becomes the final text'],
  at: ['<yyyymmdd-hhmmss>', 'that save, not the newest'],
  base: ['mr', "against the branch's base, not only what is uncommitted"],
  bell: ['', "asks in the page's bell, signed with the passkey"],
  cancel: ['', 'takes an approval back: the user answered in the terminal'],
  captures: ['<file>', 'the captures part, in markdown'],
  context: ['"<why it matters>"', 'what changes for the user under each option'],
  cwd: ['<folder>', 'only those one of whose repos holds it'],
  detach: ['', 'returns at once; tw wait gets the result'],
  do: ['<actions.json>', 'typed actions to approve; tw do carries them out'],
  draft: ['', "writes the MR's description into window ship"],
  file: ['<file>', 'the text, from a file'],
  final: ['', 'the description with its images uploaded'],
  followup: ['<file>', 'the follow-up part, in markdown'],
  force: ['', 'replaces the session here; its folder is set aside'],
  from: ['<msg>', 'the page message to keep'],
  install: ['', "the judge's environment, made (again); it needs the network"],
  issue: ['<repo>#<iid>', 'an issue to collect; repeats'],
  json: ['', 'as JSON'],
  'keep-going': ['', 'runs the later steps after a ✗ too'],
  minutes: ['<n>', 'how long to wait'],
  new: ['"<label>"', 'the answer is a new option with this label'],
  note: ['"<text>"', 'a short note beside it'],
  off: ['', ''],
  on: ['', "turns the session's judge back on"],
  opened: ['<url>', 'the request you opened: the page says when it is merged'],
  option: ['<id>="<label>"', 'an answer to pick; at least two'],
  out: ['', 'the text goes out to the page, not in to the agent'],
  pin: ['<n>.<pane>', 'an md pane the approval covers as it is now; repeats'],
  priority: ['high|normal|low', 'high: the next step waits on it'],
  re: ['<msg>', 'the page message this works on or answers'],
  recommend: ['<id>', 'the option you would pick'],
  redacted: ['', 'also when the store has only a redacted copy'],
  repo: ['<name>=<path>', 'a checkout; repeats. With @<ref>, pinned there (not for resume)'],
  role: ['<role>', 'who sees the screen'],
  screen: ['<name>', 'the screen; for an MR it repeats'],
  selftest: ['', 'each part of the guard, then the judge on two messages'],
  set: [
    '<node>.<field>=<text>',
    'what the new option changes; no text takes the field out; repeats',
  ],
  status: ['', "whether the session's judge is on"],
  step: ['[<repo>:]<name>="<command>"', 'a step tw run may run; repeats'],
  template: ['<name>', "the session's route goes into its progress list (tw template)"],
  title: ['"<one line>"', 'what the user approves, at most 120 characters'],
  tree: ['<n>.<pane>', 'a tree to put in; repeats'],
  uploads: ['<file>', 'JSON: each image link in the draft, and its uploaded one'],
  what: ['<file>', 'the "what" part, in markdown'],
  when: ['before|after|dev', 'when it was taken'],
  words: ['<file>', 'the "in words" part, in markdown'],
  worker: ['<run-id>', ''],
} as const satisfies Record<string, readonly [string, string]>;
type Flag = keyof typeof FLAGS;
const isFlag = (name: string): name is Flag => Object.hasOwn(FLAGS, name);

interface Verb {
  /** Each way to call it, without `tw`. */
  use: readonly string[];
  does: string;
  flags?: readonly Flag[];
  /** Parsed, and not shown: tw's own, or refused with a reason by the verb. */
  hidden?: readonly Flag[];
}

const VERBS = {
  up: { use: ['up'], does: 'starts the page and prints a link that lets one browser in, once' },
  down: { use: ['down'], does: 'stops the page' },
  serve: { use: ['serve'], does: 'the server in the foreground (what up starts)' },
  'new-session': {
    use: ['new-session <s> --issue <repo>#<iid> --repo <name>=<path>[@<ref>]'],
    does: 'collects the issues, pins each repo and declares the steps; run again, it refreshes',
    flags: ['issue', 'repo', 'step', 'template'],
  },
  template: {
    use: ['template', 'template <name>'],
    does: 'lists the templates for a session / one in full: its windows, decisions, skills, examples',
  },
  'new-window': {
    use: ['new-window <s> <name>'],
    does: 'a window; prints <s>:<n>, also when it is there already',
  },
  'split-window': {
    use: ['split-window <s>:<n> <pane> [<file>|-]'],
    does: 'a pane from a .tree.json, .md or .log file (from stdin, the pane name ends in one)',
  },
  run: {
    use: ['run <s> <step>'],
    does: 'one step, its result read from the log',
    flags: ['detach', 're'],
    hidden: ['worker'],
  },
  ladder: {
    use: ['ladder <s> <step>[!]...'],
    does: 'the steps in order until the first ✗; ! runs a step alone',
    flags: ['keep-going', 'detach', 're'],
    hidden: ['worker'],
  },
  wait: {
    use: ['wait <s> <run-id>'],
    does: "a detached run's result, once it ends (exit 3: still running)",
    flags: ['minutes'],
  },
  repoint: {
    use: ['repoint <s> <repo> <path> [<repo> <path>]...'],
    does: 'the session reads that repo in another checkout; all else stays',
  },
  step: {
    use: ['step add <s> [<repo>:]<name>="<command>"', 'step confirm <s> [<code> | --bell]'],
    does: 'declares a step / the commands a resume brought, for the user to confirm',
    flags: ['bell', 'minutes'],
    hidden: ['re'],
  },
  question: {
    use: ['question <s> "<text>" --option a="<label>" --option b="<label>"'],
    does: "a plain question in the page's bell; it approves nothing",
    flags: ['option', 'recommend', 'context', 'priority', 're'],
  },
  decide: {
    use: ['decide <s>:<n>.<pane> <q> <option>', 'decide <s>:<n>.<pane> <q> --new "<label>"'],
    does: 'answers a ❓ of a tree and draws it again',
    flags: ['new', 'set', 're'],
  },
  ask: {
    use: [
      'ask <s> --action <what> --title "<one line>" [--file <detail.md>]',
      'ask <s> --do <actions.json> --title "<one line>"',
      'ask --again <s> <ask-id>',
      'ask --cancel <s> <ask-id>',
    ],
    does: 'asks the user to approve an outward action, and waits (exit 0: approved)',
    flags: ['action', 'do', 'title', 'file', 'pin', 'minutes', 'again', 're', 'cancel'],
  },
  do: {
    use: ['do <s> <ask-id> push <project> <branch> …'],
    does: 'carries out the typed actions an approval signed, named as tw ask printed them',
    flags: ['uploads'],
  },
  watch: {
    use: ['watch <s> [<s2>]...'],
    does: "each page message as a JSON line, until the session closes: the Monitor's command",
  },
  brief: { use: ['brief <s>'], does: 'where the work stands and what comes next (read-only)' },
  sessions: { use: ['sessions'], does: 'the open sessions', flags: ['cwd', 'json'] },
  summarize: {
    use: ['summarize <s> <run-id> ["<text>"|-]'],
    does: "your summary on a run's card",
    flags: ['file', 're'],
  },
  send: { use: ['send <s> ["<text>"|-]'], does: 'a chat line, in markdown', flags: ['file', 're'] },
  ack: {
    use: ['ack <s> <msg> received|working|done'],
    does: 'how far you are with a page message',
    flags: ['note'],
  },
  progress: {
    use: ['progress <s> "<item>"... todo|doing|done|drop', 'progress <s>'],
    does: "what the page's progress window shows: an item by its text or number / the list",
    flags: ['note'],
  },
  shot: {
    use: ['shot <s> <image> --screen <name> --role <role> --when before|after|dev'],
    does: 'a screenshot into window screens (dev: deployment)',
    flags: ['screen', 'role', 'when', 'note'],
  },
  mr: {
    use: [
      'mr <s> <repo> --draft',
      'mr <s> <repo> --final --uploads <file>',
      'mr <s> <repo> --opened <url>',
    ],
    does: "the MR's description from the session",
    flags: [
      ...(['draft', 'tree', 'screen', 'what', 'words', 'captures', 'followup'] as const),
      ...(['final', 'uploads', 'ask', 'opened'] as const),
    ],
  },
  deploy: {
    use: ['deploy <s> --app <repo>=<sha>'],
    does: 'waits until dev runs those commits',
    flags: ['app', 'minutes', 'detach', 're'],
    hidden: ['worker'],
  },
  tree: {
    use: ['tree <s>:<n>.<pane>'],
    does: 'a tree pane as text, at the pinned commit',
    flags: ['ascii'],
  },
  render: {
    use: ['render <file.tree.json> --repo <name>=<path>[@<ref>]'],
    does: 'checks and draws a tree without a session',
    flags: ['repo', 'answer'],
  },
  changes: {
    use: ['changes <s>'],
    does: "what changed in the session's repos",
    flags: ['base', 'json'],
  },
  guard: {
    use: [
      'guard <s> ["<text>"|-]',
      'guard <s> --status | --on',
      'guard --selftest',
      'guard --install',
    ],
    does: 'the guard on a text / its judge in the session / each of its parts, or its install',
    flags: ['out', 'file', 'status', 'on', 'selftest', 'install'],
    hidden: ['off'],
  },
  save: { use: ['save <s>'], does: 'the session into the store, as markdown' },
  resume: {
    use: ['resume', 'resume <s>|<words of its title>'],
    does: 'lists the saved sessions / brings one back',
    flags: ['at', 'repo', 'force'],
  },
  forget: {
    use: ['forget <s>'],
    does: 'saves a closed session, then removes it from this machine',
    flags: ['redacted'],
  },
  store: { use: ['store', 'store set <url>'], does: 'the git repo saves go to' },
  config: {
    use: ['config', 'config set <key> <value>', 'config unset <key>'],
    does: "the profile's settings: hosts.<name>, deploy.<repo>, jira.base, jira.keys",
  },
  lessons: {
    use: [
      'lessons',
      'lessons add <s> --from <msg>',
      'lessons propose <s> <id> --title "<one line>" --file <text.md>',
      'lessons file <id>',
      'lessons set <id> open|later|declined|filed|fixed',
    ],
    does: 'what past sessions cost the user, and which of it to propose as an improvement',
    flags: ['from', 'as', 'title', 'file', 'minutes'],
  },
  pair: { use: ['pair'], does: "a phone's pairing code, for 5 minutes" },
  devices: { use: ['devices'], does: 'the paired phones' },
  revoke: { use: ['revoke <device-id>'], does: 'cuts a paired phone off' },
  passkey: { use: ['passkey reset'], does: "forgets this computer's passkey" },
  hook: { use: ['hook'], does: "what the plugin's hooks run" },
} as const satisfies Record<string, Verb>;

const verbOf = (name: string): Verb | undefined =>
  Object.entries<Verb>(VERBS).find(([verb]) => verb === name)?.[1];

export const isVerb = (name: string): boolean => verbOf(name) !== undefined;

const flagText = (name: Flag) => `--${name}${FLAGS[name][0] && ` ${FLAGS[name][0]}`}`;

/** `tw --help`: every verb with what it does; `tw <verb> --help`: its calls and flags. */
export function helpText(name: string): string {
  const verb = verbOf(name);
  if (!verb) {
    const wide = Math.max(...Object.keys(VERBS).map((v) => v.length));
    const all = Object.entries<Verb>(VERBS).map(([v, { does }]) => `  ${v.padEnd(wide)}  ${does}`);
    return ['tw <verb> …; tw <verb> --help shows its flags', ...all].join('\n');
  }
  const flags = verb.flags ?? [];
  const wide = Math.max(0, ...flags.map((f) => flagText(f).length));
  return [
    ...verb.use.map((u) => `tw ${u}`),
    `  ${verb.does}`,
    ...flags.map((f) => `  ${flagText(f).padEnd(wide)}  ${FLAGS[f][1]}`),
  ].join('\n');
}

/** The arguments of a call, by its verb's flags; `help`: it asks for `helpText`. */
export function parseArgs(argv: readonly string[]) {
  const pos: string[] = [];
  const values = new Map<string, string[]>();
  const flags = new Set<string>();
  const [name = ''] = argv;
  const verb = verbOf(name);
  const known: readonly Flag[] = [...(verb?.flags ?? []), ...(verb?.hidden ?? [])];
  const isHelp = (arg: string) => arg === '--help' || arg === '-h';
  if (!verb)
    return isHelp(name)
      ? { pos, values, flags, help: true }
      : unknown(
          name ? `no verb ${JSON.stringify(name)}` : 'no verb',
          Object.keys(VERBS).join(', '),
        );
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (isHelp(arg)) return { pos, values, flags, help: true };
    if (!arg.startsWith('--') || arg.length === 2) {
      pos.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const flag = eq > 0 ? arg.slice(2, eq) : arg.slice(2);
    if (!isFlag(flag) || !known.includes(flag))
      return unknown(
        `unknown flag --${flag}`,
        `${name} takes ${(verb.flags ?? []).map(flagText).join(', ') || 'no flags'}`,
      );
    if (!FLAGS[flag][0]) {
      flags.add(flag);
      continue;
    }
    const value = eq > 0 ? arg.slice(eq + 1) : argv[++i];
    if (value === undefined) throw new UsageError(`--${flag} needs a value: ${flagText(flag)}`);
    values.set(flag, [...(values.get(flag) ?? []), value]);
  }
  return { pos, values, flags, help: false };
}

const unknown = (what: string, allowed: string): never => {
  throw new UsageError(`${what}: ${allowed}`);
};

// ---- the command itself ---------------------------------------------------------------------

/** What picks the profile and the page, when it was set for this call: the next needs the same. */
const PICKS = ['TREE_WEB_ROOT', 'TREE_WEB_PROFILE', 'TREE_WEB_PORT'];
const HINT = new RegExp(
  String.raw`(?<![\w/.-])((?:TREE_WEB_PROFILE=\S+ )?)tw (?=(?:${Object.keys(VERBS).join('|')}|--help)\b)(?!store migrate)`,
  'g',
);

/**
 * `text` with each `tw <verb>` in it as a command that runs as it is, from any folder: there is no
 * `tw` on the PATH. Only for what this call prints: a text that is kept, or that another machine
 * reads, says `tw`. An older version's `tw store migrate` is not this one's.
 */
export function runnable(text: string, env: Record<string, string | undefined> = process.env) {
  const picks = PICKS.flatMap((k) => (env[k] ? [`${k}=${shellWord(env[k])} `] : [])).join('');
  return text.replace(HINT, (_all, named: string) => `${named || picks}${shellWord(LAUNCHER)} `);
}
