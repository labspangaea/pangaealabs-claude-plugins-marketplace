import Joi from './vendor/joi';
import { codeUrl, type OnHost } from './links';
import { field } from './narrow';
import { SHORT_SHA } from './wire';

/**
 * The `tree` chain's pure core: the `tree.json` schema, `validate` (files, line ranges and `find`
 * checked at a pinned sha through an injected `gitShow`), the two renders (`renderAscii` for the
 * terminal, an issue "Decisions" note or an MR description; `renderHtml` for the page's tree pane)
 * and `decide` (answer a ❓ by applying its option's patches). The only I/O is `gitShow`.
 *
 *   const { ok, problems, tree } = validate(input, { frontend: { sha, gitShow } });
 *   console.log(renderAscii(tree));
 *   pane.innerHTML = renderHtml(tree, { frontend: { web, sha } });
 *   const next = decide(input, 'q1', 'b'); // then validate and render `next` again
 *
 * ASCII layout, decided here so every tree reads the same:
 * - One line per node: the guides (`├─ `, `└─ `, `│  `, three characters per level; top-level
 *   nodes have none and a blank line between them), the label, then the content: `file:line`, the
 *   values (`who: now → [#issue] to`, joined with ` · `), then the markers in this order:
 *   `→ [#issue] change`, `(unchanged, keep)`, `⇢ exit`, `◀── HERE`, `❓n`, `who`. Two spaces
 *   separate these segments (one space between two `❓`).
 * - Label column: the content starts two spaces after the widest guides + label of at most
 *   `LABEL_CAP` (30) characters, counting only lines that have content. A wider label overflows:
 *   its first segment starts two spaces after it when it fits there, else on the next line at the
 *   label column. Lines without content are not padded.
 * - Wrap at `WRAP_WIDTH` (120) characters: a segment that would pass it starts a continuation
 *   line, which carries the node's `│` guide and starts at the label column (also under a label
 *   that overflows, so its values keep the same room as every other node's). A segment wider than
 *   a whole line breaks at its spaces. Labels never wrap, and a word longer than the room left
 *   stays whole. Widths count characters as a reader does (grapheme clusters); a terminal may
 *   still draw ❓ two columns wide.
 * - Paths: a file's first mention shows its path from the repo root; later mentions show only the
 *   basename, unless two files in the tree share it. `repo:` comes first when `at.repo` is not
 *   the tree's repo.
 * - The questions follow the tree, a blank line apart: an open one as `❓n (level) text` with its
 *   options below (recommended first, starred), an answered one as `❓n → <option label>`; its
 *   nodes no longer show `❓n`. A `high` or `low` question shows it: `❓n [high] (level) text`.
 */

type TreeKind = 'ui' | 'flow';

/** A code location: exactly one of `line` (`n` or `n-m`) and `find` (matches exactly one line). */
interface At {
  /** Defaults to the tree's repo; a backend flow tree may cite the frontend BFF. */
  repo?: string;
  file: string;
  line?: string;
  find?: string;
}

/** What one role, caller or input gets: `who: now`, plus `→ [#issue] to` when the ticket changes it. */
interface Value {
  who: string;
  now: string;
  to?: string;
}

export interface TreeNode {
  /** Unique in the tree; questions and patches refer to it. */
  id: string;
  label: string;
  at?: At;
  values?: Value[];
  /** `→ [#issue] <change>`: a change that is not one value's. */
  change?: string;
  /** `(unchanged, <keep>)`. */
  keep?: string;
  /** `⇢ <exit>`: the request leaves the flow here, e.g. `403 ROLE_NOT_ALLOWED`. */
  exit?: string;
  /** Who sees the element or gets the step: `Crew only`, `all roles`. */
  who?: string;
  /** `◀── HERE`. */
  here?: true;
  /** Open questions about this node, by id (`q1` shows as `❓1`). */
  ask?: string[];
  children?: TreeNode[];
}

/** The node fields a patch may set. */
export const PATCH_FIELDS = ['values', 'change', 'keep', 'exit', 'who'] as const;
type PatchField = (typeof PATCH_FIELDS)[number];

export interface Patch {
  node: string;
  /** A shallow set of the listed fields; `null` deletes the field. */
  set: { [F in PatchField]?: TreeNode[F] | null };
}

interface Option {
  id: string;
  label: string;
  recommended?: true;
  apply: Patch[];
}

/**
 * How soon a question needs an answer: `high` when the next step waits on it. The page's "waiting
 * on you" list shows `high` first; `normal` when left out.
 */
export const PRIORITY = { HIGH: 'high', NORMAL: 'normal', LOW: 'low' } as const;
export const PRIORITIES = [PRIORITY.HIGH, PRIORITY.NORMAL, PRIORITY.LOW] as const;
export type Priority = (typeof PRIORITIES)[number];

export interface Question {
  /** `q<n>`, shown as `❓n`. */
  id: string;
  /** Where the decision lives, e.g. `section → description, Crew/Ke`. */
  level: string;
  text: string;
  /** Why it matters, and what changes for the reader under each option. */
  context?: string;
  options: Option[];
  /** Left out: `normal`. */
  priority?: Priority;
  /** The chosen option's id; `decide` sets it. */
  answer?: string;
}

export interface Tree {
  kind: TreeKind;
  title: string;
  issue: number;
  repo: string;
  nodes: TreeNode[];
  questions: Question[];
}

/** Lines wrap at this many characters. */
export const WRAP_WIDTH = 120;
/** Guides + labels up to this width share one label column; wider ones overflow. */
const LABEL_CAP = 30;
/** Between the label column and the content, and between two content segments. */
const GAP = '  ';
/** Between two values. */
const VALUE_SEP = ' · ';
/** Indent of a question's continuation lines and of its options. */
const QUESTION_INDENT = '   ';
const GUIDE = { branch: '├─ ', last: '└─ ', pipe: '│  ', blank: '   ', down: '│' } as const;
const MARK = { ask: '❓', exit: '⇢', here: '◀── HERE', star: '★' } as const;
/** A `find` problem lists at most this many of the lines it matched. */
const MAX_HITS_SHOWN = 5;

// ---- schema -------------------------------------------------------------------------------

const ONE_LINE = /^[^\t\r\n]+$/;
const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const QUESTION_ID = /^q[1-9]\d*$/;
const LINE_SPEC = /^[1-9]\d*(-[1-9]\d*)?$/;
/** Relative to the repo root: no leading `/`, no `..` segment. */
const REPO_PATH = /^(?!\/)(?!(?:.*\/)?\.\.(?:\/|$))[^\t\r\n]+$/;

const text = Joi.string().pattern(ONE_LINE, 'single-line text');
const slug = Joi.string().pattern(SLUG, 'lowercase slug');
const values = Joi.array()
  .items(Joi.object({ who: text.required(), now: text.required(), to: text }))
  .min(1);

export const allNodes = (nodes: readonly TreeNode[]): TreeNode[] =>
  nodes.flatMap((n) => [n, ...allNodes(n.children ?? [])]);

/** A Joi rule reporting what `check` finds, as one error (several findings joined by `; `). */
function rule<T>(check: (value: T) => string[]) {
  return (value: T, helpers: Joi.CustomHelpers): T | Joi.ErrorReport => {
    const found = check(value);
    return found.length
      ? helpers.message({ custom: '{#problem}' }, { problem: found.join('; ') })
      : value;
  };
}

const nodeSchema = Joi.object({
  id: slug.required(),
  label: text.required(),
  at: Joi.object({
    repo: slug,
    file: Joi.string().pattern(REPO_PATH, 'path relative to the repo root').required(),
    line: Joi.string().pattern(LINE_SPEC, 'n or n-m'),
    find: text,
  }).xor('line', 'find'),
  values,
  change: text,
  keep: text,
  exit: text,
  who: text,
  here: Joi.valid(true),
  ask: Joi.array().items(Joi.string().pattern(QUESTION_ID, 'q<n>')).unique(),
  children: Joi.array().items(Joi.link('#node')),
}).id('node');

const questionSchema = Joi.object({
  id: Joi.string().pattern(QUESTION_ID, 'q<n>').required(),
  level: text.required(),
  text: text.required(),
  context: text,
  options: Joi.array()
    .items(
      Joi.object({
        id: slug.required(),
        label: text.required(),
        recommended: Joi.valid(true),
        apply: Joi.array()
          .items(
            Joi.object({
              node: slug.required(),
              set: Joi.object({
                values: values.allow(null),
                change: text.allow(null),
                keep: text.allow(null),
                exit: text.allow(null),
                who: text.allow(null),
              })
                .min(1)
                .required(),
            }),
          )
          .required(),
      }),
    )
    .min(2)
    .unique('id')
    .required(),
  priority: Joi.valid(...PRIORITIES),
  answer: slug,
})
  .custom(
    rule((q: Question) =>
      q.options.filter((o) => o.recommended).length > 1
        ? ['more than one option is recommended']
        : [],
    ),
  )
  .custom(
    rule((q: Question) =>
      q.answer !== undefined && !q.options.some((o) => o.id === q.answer)
        ? [`answer ${q.answer} is not one of its options`]
        : [],
    ),
  );

/** `tree.json`: its shape, plus unique node ids and every `ask` and patch `node` existing. */
export const treeSchema = Joi.object<Tree>({
  kind: Joi.valid('ui', 'flow').required(),
  title: text.required(),
  issue: Joi.number().integer().min(1).required(),
  repo: slug.required(),
  nodes: Joi.array().items(nodeSchema).min(1).required(),
  questions: Joi.array().items(questionSchema).unique('id').required(),
})
  .custom(
    rule((tree: Tree) => {
      const counts = new Map<string, number>();
      for (const n of allNodes(tree.nodes)) counts.set(n.id, (counts.get(n.id) ?? 0) + 1);
      return [...counts].flatMap(([id, n]) =>
        n > 1 ? [`node id ${id} is used ${String(n)} times`] : [],
      );
    }),
  )
  .custom(
    rule((tree: Tree) => {
      const ids = new Set(tree.questions.map((q) => q.id));
      return allNodes(tree.nodes).flatMap((n) =>
        (n.ask ?? [])
          .filter((q) => !ids.has(q))
          .map((q) => `node ${n.id} asks ${q}, which is not a question`),
      );
    }),
  )
  .custom(
    rule((tree: Tree) => {
      const ids = new Set(allNodes(tree.nodes).map((n) => n.id));
      return tree.questions.flatMap((q) =>
        q.options.flatMap((o) =>
          o.apply
            .filter((p) => !ids.has(p.node))
            .map((p) => `${q.id} option ${o.id} patches node ${p.node}, which does not exist`),
        ),
      );
    }),
  );

const JOI_OPTIONS: Joi.ValidationOptions = {
  abortEarly: false,
  convert: false,
  errors: { wrap: { label: false } },
};

const keysOf = (schema: Joi.Schema) => Object.keys(field(schema.describe(), 'keys') ?? {});

/** The fields the object holding the unknown field at `path` may have; none known: empty. */
function allowedFields(path: Joi.ValidationErrorItem['path']): readonly string[] {
  if (path.length === 1) return keysOf(treeSchema);
  // The holder's own key, and the list it is in when that key is an index.
  const [last, list] = path.slice(0, -1).reverse();
  if (last === 'set') return PATCH_FIELDS;
  if (typeof last !== 'number') return [];
  if (list === 'nodes' || list === 'children') return keysOf(nodeSchema);
  return list === 'questions' ? keysOf(questionSchema) : [];
}

/** A Joi error as a problem line, prefixed with the node or question it sits in. */
function schemaProblem(input: unknown, detail: Joi.ValidationErrorItem): string {
  let value: unknown = input;
  let owner = '';
  detail.path.forEach((key, i) => {
    value = field(value, key);
    const id = field(value, 'id');
    const parent = detail.path[i - 1];
    if (typeof key !== 'number' || typeof id !== 'string') return;
    if (parent === 'nodes' || parent === 'children') owner = `node ${id}: `;
    else if (parent === 'questions') owner = `${id}: `;
  });
  const allowed = detail.type === 'object.unknown' ? allowedFields(detail.path) : [];
  return owner + detail.message + (allowed.length ? ` (allowed: ${allowed.join(', ')})` : '');
}

// ---- validate -----------------------------------------------------------------------------

export interface RepoAt {
  sha: string;
  /** The file's text at `sha` (`git show <sha>:<path>`), or null when it does not exist there. */
  gitShow: (path: string) => string | null;
}

/**
 * `tree`: a copy of the input with each `find` that resolved replaced by its `line`, ready to
 * render. After a schema problem it is the input as given (a `T`). Keep the input tree for the
 * next run: a run at another sha must resolve `find` again.
 */
export type Validated<T = unknown> =
  { ok: true; problems: string[]; tree: Tree } | { ok: false; problems: string[]; tree: Tree | T };

/** `<repo>:<file>` when the location is in another repo than the tree's, else `<file>`. */
const repoPath = (tree: Tree, at: At) =>
  `${at.repo && at.repo !== tree.repo ? `${at.repo}:` : ''}${at.file}`;

function fileLines(content: string | null): string[] | null {
  if (content === null) return null;
  const lines = content.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * `input` as a tree the page can draw: it has a tree's shape, though content rules may have failed
 * (a path with `..`, an absolute path, a line spec, multi-line text). Such a tree still draws, its
 * refused locations as plain text (page.ts's link rule). Undefined when the shape itself is wrong.
 */
export function drawable(input: unknown): Tree | undefined {
  const r = treeSchema.validate(input, JOI_OPTIONS);
  if (!r.error) return r.value;
  if (!r.error.details.every((d) => d.type.startsWith('string.pattern'))) return undefined;
  // eslint-disable-next-line @typescript-eslint/no-unsafe-return -- Joi types a failed result's value as any; only string patterns failed (checked above), so its shape is the schema's
  return r.value;
}

/**
 * Checks `input` against `treeSchema`, then each node's `at` against the repo's file at its sha:
 * the file exists, `n`/`n-m` lies inside it (m ≥ n), and `find` matches exactly one line, which
 * becomes the node's `line`. Every problem names the node id.
 */
export function validate<T>(input: T, repos: Readonly<Record<string, RepoAt>>): Validated<T> {
  const checked = treeSchema.validate(input, JOI_OPTIONS);
  if (checked.error) {
    return {
      ok: false,
      problems: checked.error.details.map((d) => schemaProblem(input, d)),
      tree: input,
    };
  }
  const tree = structuredClone(checked.value);
  const problems: string[] = [];
  const files = new Map<string, string[] | null>();
  for (const node of allNodes(tree.nodes)) {
    const at = node.at;
    if (!at) continue;
    const name = at.repo ?? tree.repo;
    const repo = repos[name];
    const where = repoPath(tree, at);
    if (!repo) {
      const known = Object.keys(repos).join(', ') || 'none';
      problems.push(`node ${node.id}: repo ${name} is not one of this session's repos (${known})`);
      continue;
    }
    const key = `${name}:${at.file}`;
    let lines = files.get(key);
    if (lines === undefined) {
      lines = fileLines(repo.gitShow(at.file));
      files.set(key, lines);
    }
    const sha = repo.sha.slice(0, SHORT_SHA);
    if (lines === null) {
      problems.push(`node ${node.id}: ${where} does not exist at ${sha}`);
      continue;
    }
    if (at.find !== undefined) {
      const find = at.find;
      const hits = lines.flatMap((l, i) => (l.includes(find) ? [i + 1] : []));
      if (hits.length === 1) {
        at.line = String(hits[0]);
        delete at.find;
        continue;
      }
      const shown = hits.length
        ? ` (lines ${hits.slice(0, MAX_HITS_SHOWN).join(', ')}${hits.length > MAX_HITS_SHOWN ? ', …' : ''})`
        : '';
      problems.push(
        `node ${node.id}: find ${JSON.stringify(find)} matches ${String(hits.length)} lines in ${where} at ${sha}${shown}`,
      );
    } else if (at.line !== undefined) {
      const [n = 0, m = n] = at.line.split('-').map(Number);
      if (m < n)
        problems.push(`node ${node.id}: line ${at.line} in ${where} ends before it starts`);
      else if (m > lines.length) {
        problems.push(
          `node ${node.id}: line ${at.line} is past the end of ${where} (${String(lines.length)} lines) at ${sha}`,
        );
      }
    }
  }
  return problems.length ? { ok: false, problems, tree } : { ok: true, problems, tree };
}

// ---- layout (shared by both renders) ------------------------------------------------------

type RunKind = 'loc' | 'chg' | 'keep' | 'exit' | 'here' | 'who' | 'ask';
/** A piece of an output line; `kind` becomes the HTML class. */
interface Run {
  text: string;
  kind?: RunKind;
  q?: string;
  loc?: { repo: string; file: string; line?: string };
}
/** One content segment; `sep` goes before it unless it starts a line. */
interface Item {
  sep: string;
  run: Run;
}
/** One output line; `node` is null for the blank line between top-level nodes. */
interface Line {
  node: string | null;
  runs: Run[];
}

const graphemes = new Intl.Segmenter();
/** Characters as a reader counts them (grapheme clusters). */
const width = (s: string) => Array.from(graphemes.segment(s)).length;
const lineText = (runs: readonly Run[]) => runs.map((r) => r.text).join('');
const pad = (s: string, column: number) => s + ' '.repeat(Math.max(0, column - width(s)));
const askMark = (questionId: string) => `${MARK.ask}${questionId.slice(1)}`;
const basename = (file: string) => file.slice(file.lastIndexOf('/') + 1);
const recommendedFirst = (options: readonly Option[]) => [
  ...options.filter((o) => o.recommended),
  ...options.filter((o) => !o.recommended),
];

/** Each located node's `file:line` text, by the path rule in the module docblock. */
function locTexts(tree: Tree): Map<TreeNode, string> {
  const located = allNodes(tree.nodes).flatMap((node) => (node.at ? [{ node, at: node.at }] : []));
  const keysByBase = new Map<string, Set<string>>();
  for (const { at } of located) {
    const base = basename(at.file);
    keysByBase.set(base, (keysByBase.get(base) ?? new Set()).add(repoPath(tree, at)));
  }
  const seen = new Set<string>();
  const texts = new Map<TreeNode, string>();
  for (const { node, at } of located) {
    const key = repoPath(tree, at);
    const base = basename(at.file);
    const short = seen.has(key) && keysByBase.get(base)?.size === 1;
    seen.add(key);
    const repo = at.repo && at.repo !== tree.repo ? `${at.repo}:` : '';
    texts.set(node, `${repo}${short ? base : at.file}${at.line ? `:${at.line}` : ''}`);
  }
  return texts;
}

function nodeItems(
  tree: Tree,
  node: TreeNode,
  loc: string | undefined,
  answered: ReadonlySet<string>,
) {
  const items: Item[] = [];
  const add = (sep: string, run: Run) => items.push({ sep, run });
  const changed = (to: string) => `→ [#${String(tree.issue)}] ${to}`;
  if (node.at && loc !== undefined) {
    const { file, line } = node.at;
    add(GAP, {
      text: loc,
      kind: 'loc',
      loc: { repo: node.at.repo ?? tree.repo, file, ...(line ? { line } : {}) },
    });
  }
  node.values?.forEach((v, i) => {
    add(i === 0 ? GAP : VALUE_SEP, { text: `${v.who}: ${v.now}` });
    if (v.to !== undefined) add(' ', { text: changed(v.to), kind: 'chg' });
  });
  if (node.change !== undefined) add(GAP, { text: changed(node.change), kind: 'chg' });
  if (node.keep !== undefined) add(GAP, { text: `(unchanged, ${node.keep})`, kind: 'keep' });
  if (node.exit !== undefined) add(GAP, { text: `${MARK.exit} ${node.exit}`, kind: 'exit' });
  if (node.here) add(GAP, { text: MARK.here, kind: 'here' });
  (node.ask ?? [])
    .filter((q) => !answered.has(q))
    .forEach((q, i) => add(i === 0 ? GAP : ' ', { text: askMark(q), kind: 'ask', q }));
  if (node.who !== undefined) add(GAP, { text: node.who, kind: 'who' });
  return items;
}

/**
 * Lays `items` out after `first`, starting a line (`cont`) before an item that would pass
 * WRAP_WIDTH, and breaking inside an item, at its spaces, only when it is wider than a whole line.
 */
function wrap(items: readonly Item[], first: string, cont: string): Run[][] {
  let line: Run[] = [{ text: first }];
  const lines = [line];
  /** The line holds more than its prefix, so the next segment needs its separator. */
  const started = () => line.length > 1;
  const fits = (sep: string, s: string) =>
    width(lineText(line)) + (started() ? width(sep) : 0) + width(s) <= WRAP_WIDTH;
  const put = (sep: Run, run: Run) => {
    if (started()) line.push(sep);
    line.push(run);
  };
  const newLine = () => {
    line = [{ text: cont }];
    lines.push(line);
  };
  for (const { sep, run } of items) {
    if (started() && !fits(sep, run.text)) newLine();
    if (fits(sep, run.text)) {
      put({ text: sep }, run);
      continue;
    }
    run.text.split(' ').forEach((word, i) => {
      // A space inside a run keeps the run's kind, so the HTML keeps one span per line.
      const space = i === 0 ? { text: sep } : { ...run, text: ' ' };
      if (started() && !fits(space.text, word)) newLine();
      put(space, { ...run, text: word });
    });
  }
  return lines;
}

function layout(tree: Tree): Line[] {
  const answered = new Set(tree.questions.flatMap((q) => (q.answer === undefined ? [] : [q.id])));
  const locs = locTexts(tree);
  const rows: ({ node: TreeNode; head: string; cont: string; items: Item[] } | null)[] = [];
  const walk = (nodes: readonly TreeNode[], prefix: string, top: boolean) => {
    nodes.forEach((node, i) => {
      const last = i === nodes.length - 1;
      if (top && i > 0) rows.push(null);
      const inner = top ? '' : prefix + (last ? GUIDE.blank : GUIDE.pipe);
      rows.push({
        node,
        head: (top ? '' : prefix + (last ? GUIDE.last : GUIDE.branch)) + node.label,
        cont: inner + (node.children?.length ? GUIDE.down : ''),
        items: nodeItems(tree, node, locs.get(node), answered),
      });
      walk(node.children ?? [], inner, false);
    });
  };
  walk(tree.nodes, '', true);
  const aligned = rows.flatMap((r) =>
    r?.items.length && width(r.head) <= LABEL_CAP ? [width(r.head)] : [],
  );
  const labelColumn = Math.max(0, ...aligned) + GAP.length;
  return rows.flatMap((r): Line[] => {
    if (!r) return [{ node: null, runs: [] }];
    if (!r.items.length) return [{ node: r.node.id, runs: [{ text: r.head }] }];
    const line = (runs: Run[]): Line => ({ node: r.node.id, runs });
    const column = Math.max(labelColumn, width(r.head) + GAP.length);
    // Continuation lines start at the label column, under an overflowing label too: starting them
    // at its end left a long label's values one word per line.
    const cont = pad(r.cont, labelColumn);
    const first = r.items[0];
    if (column > labelColumn && first && column + width(first.run.text) > WRAP_WIDTH)
      return [line([{ text: r.head }]), ...wrap(r.items, cont, cont).map(line)];
    return wrap(r.items, pad(r.head, column), cont).map(line);
  });
}

// ---- renders --------------------------------------------------------------------------------

const wrapText = (s: string, first: string, cont: string) =>
  wrap([{ sep: '', run: { text: s } }], first, cont).map(lineText);

function questionLines(q: Question): string[] {
  if (q.answer !== undefined) {
    const chosen = q.options.find((o) => o.id === q.answer);
    return wrapText(`${askMark(q.id)} → ${chosen?.label ?? q.answer}`, '', QUESTION_INDENT);
  }
  const prio = q.priority && q.priority !== PRIORITY.NORMAL ? ` [${q.priority}]` : '';
  const lines = wrapText(`${askMark(q.id)}${prio} (${q.level}) ${q.text}`, '', QUESTION_INDENT);
  if (q.context !== undefined) lines.push(...wrapText(q.context, QUESTION_INDENT, QUESTION_INDENT));
  for (const o of recommendedFirst(q.options)) {
    const head = `${QUESTION_INDENT}${o.recommended ? `${MARK.star} ` : '  '}${o.id}  `;
    lines.push(...wrapText(o.label, head, ' '.repeat(width(head))));
  }
  return lines;
}

/** The tree, then one block per question (see the module docblock for the layout). */
export function renderAscii(tree: Tree): string {
  const treeText = layout(tree)
    .map((l) => lineText(l.runs))
    .join('\n');
  return [treeText, ...tree.questions.map((q) => questionLines(q).join('\n'))].join('\n\n');
}

/**
 * Each node's rendered text, as `renderAscii` draws it (a node's continuation lines joined by a
 * newline), keyed by node id: what a decision changed is the nodes whose text differs.
 */
export function nodeTexts(tree: Tree): Map<string, string> {
  const out = new Map<string, string>();
  for (const l of layout(tree)) {
    if (l.node === null) continue;
    const text = lineText(l.runs);
    const had = out.get(l.node);
    out.set(l.node, had === undefined ? text : `${had}\n${text}`);
  }
  return out;
}

/** Where a repo's code links point: its place on its host and the pinned sha. */
export interface RepoLink extends OnHost {
  sha: string;
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c] ?? c);

/** Joins neighbouring runs that render the same, so a wrapped segment is one element per line. */
function merged(runs: readonly Run[]): Run[] {
  const out: Run[] = [];
  for (const r of runs) {
    const prev = out[out.length - 1];
    if (prev && prev.kind === r.kind && prev.q === r.q && prev.loc === r.loc) prev.text += r.text;
    else out.push({ ...r });
  }
  return out;
}

function runHtml(r: Run, links: Readonly<Record<string, RepoLink>>): string {
  const t = esc(r.text);
  if (r.kind === undefined) return t;
  if (r.kind === 'ask')
    return `<button type="button" class="ask" data-q="${esc(r.q ?? '')}">${t}</button>`;
  if (r.kind !== 'loc') return `<span class="${r.kind}">${t}</span>`;
  // A tree with problems still renders: a file the schema refuses links nowhere, and a line it
  // refuses is left off the link.
  const loc = r.loc && REPO_PATH.test(r.loc.file) ? r.loc : undefined;
  if (!loc) return `<span class="loc">${t}</span>`;
  const line = loc.line && LINE_SPEC.test(loc.line) ? loc.line : undefined;
  // Where it is, for the page's own link to the local checkout (VS Code): repo, file, first line.
  const first = line?.split('-')[0];
  const at = ` data-repo="${esc(loc.repo)}" data-file="${esc(loc.file)}"${first ? ` data-line="${esc(first)}"` : ''}`;
  const link = links[loc.repo];
  if (!link) return `<span class="loc"${at}>${t}</span>`;
  const href = codeUrl(link, link.sha, loc.file, line);
  return `<a class="loc"${at} href="${esc(href)}" target="_blank" rel="noopener">${t}</a>`;
}

/**
 * One status line per question; the page answers them in its "waiting on you" popup, so there is
 * nothing to choose here (no radios: two trees on one page would share a radio group). An open
 * question has a Decide button; an answered one shows the option chosen.
 */
function questionsHtml(tree: Tree): string {
  const items = tree.questions.map((q) => {
    const priority = q.priority ?? PRIORITY.NORMAL;
    const chosen = q.options.find((o) => o.id === q.answer);
    const end = chosen
      ? `<span class="chosen">→ <span class="oid">${esc(chosen.id)}</span> ${esc(chosen.label)}</span>`
      : `<button type="button" class="decide" data-q="${esc(q.id)}">Decide</button>`;
    const prio = priority === PRIORITY.NORMAL ? '' : ` <span class="prio">${priority}</span>`;
    return (
      `<li data-q="${esc(q.id)}" data-state="${chosen ? 'answered' : 'open'}" data-priority="${priority}">` +
      `<span class="qid">${esc(askMark(q.id))}</span>${prio} <span class="level">${esc(q.level)}</span> ` +
      `<span class="qtext">${esc(q.text)}</span> ${end}</li>`
    );
  });
  return `<section class="questions"><ol class="qlist">${items.join('\n')}</ol></section>`;
}

/**
 * The page's tree pane: a `<pre class="tree">` whose visible text equals the tree part of
 * `renderAscii` line for line (one `span.ln[data-node]` per line, continuation lines included; the
 * blank line between top-level nodes is bare), then `<section class="questions">` with one status
 * line per question. Code locations link to the host (links.ts `codeUrl`) and carry
 * `data-repo`, `data-file` and `data-line` (the first line), also when there is no such link,
 * from which the page makes its link to the local checkout. Everything from the input is
 * HTML-escaped.
 */
export function renderHtml(tree: Tree, links: Readonly<Record<string, RepoLink>>): string {
  const lines = layout(tree).map((l) =>
    l.node === null
      ? ''
      : `<span class="ln" data-node="${esc(l.node)}">${merged(l.runs)
          .map((r) => runHtml(r, links))
          .join('')}</span>`,
  );
  return `<pre class="tree">${lines.join('\n')}</pre>\n${questionsHtml(tree)}`;
}

// ---- decide -------------------------------------------------------------------------------

/**
 * `tree` with one more option on question `qId`, an answer in words made one: `label`, and the
 * patches that apply it. Its id is the first letter the question has not used.
 */
export function withOption(
  tree: Tree,
  qId: string,
  label: string,
  apply: Patch[],
): { tree: Tree; option: string } {
  const next = structuredClone(tree);
  const q = next.questions.find((x) => x.id === qId);
  const used = q?.options.map((o) => o.id) ?? [];
  const option = [...'abcdefghijklmnopqrstuvwxyz'].find((id) => !used.includes(id));
  if (option === undefined) throw new Error(`${qId} has no letter left for another option`);
  q?.options.push({ id: option, label, apply });
  return { tree: next, option };
}

/**
 * Answers `qId` with `optionId`: returns a new tree with `answer` set, the option's patches
 * applied (a shallow set of each listed field; `null` deletes it) and `qId` gone from every node's
 * `ask`. The input is never changed. Throws on an unknown question or option, or a question that
 * already has an answer.
 */
export function decide(tree: Tree, qId: string, optionId: string): Tree {
  const question = tree.questions.find((q) => q.id === qId);
  if (!question) {
    throw new Error(
      `unknown question ${qId} (questions: ${tree.questions.map((q) => q.id).join(', ') || 'none'})`,
    );
  }
  if (question.answer !== undefined)
    throw new Error(`${qId} is already answered (${question.answer})`);
  const option = question.options.find((o) => o.id === optionId);
  if (!option) {
    throw new Error(
      `unknown option ${optionId} for ${qId} (options: ${question.options.map((o) => o.id).join(', ')})`,
    );
  }
  const next = structuredClone(tree);
  const nodes = new Map(allNodes(next.nodes).map((n) => [n.id, n]));
  for (const patch of option.apply) {
    const node = nodes.get(patch.node);
    if (!node)
      throw new Error(`${qId} option ${optionId} patches node ${patch.node}, which does not exist`);
    for (const field of PATCH_FIELDS) {
      const value = patch.set[field];
      // `field` is one of PATCH_FIELDS, a closed list of TreeNode keys.
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      if (value === null) delete node[field];
      else if (value !== undefined) Object.assign(node, { [field]: structuredClone(value) });
    }
  }
  for (const node of nodes.values()) {
    if (!node.ask) continue;
    node.ask = node.ask.filter((q) => q !== qId);
    if (!node.ask.length) delete node.ask;
  }
  for (const q of next.questions) if (q.id === qId) q.answer = optionId;
  return next;
}
