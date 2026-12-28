/**
 * Session templates: the usual route of one kind of work, a JSON file each. Shipped ones are in the
 * skill's `templates/`, a profile's own in `<root>/templates/`; `<name>.json` there is the template
 * `<name>`, and wins over a shipped one of that name.
 *
 *   {
 *     "about": "find out why something broke",
 *     "rules": ["…"],                                      optional
 *     "windows": [
 *       { "name": "cause", "panes": ["causes (tree)"], "does": "each possible cause: proven or not",
 *         "decide": "agree on the cause", "skills": ["…"], "examples": ["examples/causes.md"] }
 *     ]                                                    decide, skills, examples: optional
 *   }
 *
 * An own file may instead extend a shipped one: `{ "extends": "rca", "windows": [{ "name":
 * "evidence", "skills": ["…"] }] }`. There `rules`, `panes` and `skills` are added to its own, and
 * any other field replaces it. An example is a file, relative to the template's folder.
 *
 * Every read checks the whole file, so one that is wrong is an error that names it. Nothing here
 * writes: `tw new-session --template` puts the route into the progress list, and `ahead` reads there
 * which window comes next.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { field } from './narrow';
import { findItem, withItem } from './progress';
import Joi from './vendor/joi';
import { PROGRESS, type ProgressItem } from './wire';

interface TemplateWindow {
  name: string;
  /** What happens there. With the name it is the window's item in the progress list. */
  does: string;
  panes: string[];
  /** What only the user can say there. */
  decide?: string;
  skills: string[];
  examples: string[];
}

interface Fields {
  about: string;
  rules: string[];
  windows: TemplateWindow[];
}

export interface Template extends Fields {
  name: string;
  file: string;
}

/** An own file that adds to a shipped template. */
interface Extension extends Partial<Omit<Fields, 'windows'>> {
  extends: string;
  windows: (Pick<TemplateWindow, 'name'> & Partial<TemplateWindow>)[];
}

/** The folder of a profile's own templates, in its root. */
export const TEMPLATES_DIR = 'templates';
const SHIPPED = join(import.meta.dir, '..', TEMPLATES_DIR);
const JSON_FILE = '.json';
const fileIn = (dir: string, name: string) => join(dir, `${name}${JSON_FILE}`);

/** A template's name. */
export const TEMPLATE_NAME = /^[a-z0-9][a-z0-9-]*$/;
const LINE_CHARS = 160;
const LINE = Joi.string()
  .max(LINE_CHARS)
  .pattern(/^[^\n\r]+$/)
  .messages({ 'string.pattern.base': '{{#label}} must be one line' });
const LINES = Joi.array().items(LINE);
const WINDOW_NAME = Joi.string()
  .pattern(/^[\w-]+$/)
  .required()
  .messages({ 'string.pattern.base': '{{#label}} must be letters, digits, - and _' });
const windowsOf = (window: Joi.ObjectSchema) =>
  Joi.array().items(window).min(1).unique('name').required().messages({
    'array.unique': '{{#label}} has the name of another window',
  });
const FULL_SCHEMA = Joi.object<Fields>({
  about: LINE.required(),
  rules: LINES.default([]),
  windows: windowsOf(
    Joi.object({
      name: WINDOW_NAME,
      does: LINE.required(),
      panes: LINES.min(1).required(),
      decide: LINE,
      skills: LINES.default([]),
      examples: LINES.default([]),
    }),
  ),
});
const EXTENSION_SCHEMA = Joi.object<Extension>({
  extends: Joi.string().required(),
  about: LINE,
  rules: LINES,
  windows: windowsOf(
    Joi.object({
      name: WINDOW_NAME,
      does: LINE,
      panes: LINES,
      decide: LINE,
      skills: LINES,
      examples: LINES,
    }),
  ),
});

function parsed(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`${file} is not JSON (${String(err)})`, { cause: err });
  }
}

/** `value` when it has `schema`'s shape, else a throw that names `file` and what is wrong in it. */
function checked<T>(file: string, value: unknown, schema: Joi.ObjectSchema<T>): T {
  const r = schema
    .label('the template')
    .validate(value, { convert: false, errors: { wrap: { label: false } } });
  if (r.error) throw new Error(`${file}: ${r.error.message}`);
  return r.value;
}

const at = (file: string, examples: readonly string[]) =>
  examples.map((x) => resolve(dirname(file), x));

function full(name: string, file: string, value: unknown): Template {
  const t = checked(file, value, FULL_SCHEMA);
  const windows = t.windows.map((w) => ({ ...w, examples: at(file, w.examples) }));
  return { ...t, name, file, windows };
}

function extended(name: string, file: string, value: unknown): Template {
  const own = checked(file, value, EXTENSION_SCHEMA);
  const shipped = namesIn(SHIPPED);
  if (!shipped.includes(own.extends))
    throw new Error(`${file}: extends must be a shipped template: ${shipped.join(', ')}`);
  const baseFile = fileIn(SHIPPED, own.extends);
  const base = full(own.extends, baseFile, parsed(baseFile));
  const names = base.windows.map((w) => w.name);
  const stray = own.windows.find((w) => !names.includes(w.name));
  if (stray)
    throw new Error(`${file}: ${own.extends} has no window ${stray.name}: ${names.join(', ')}`);
  return {
    name,
    file,
    about: own.about ?? base.about,
    rules: [...base.rules, ...(own.rules ?? [])],
    windows: base.windows.map((w) => {
      const more = own.windows.find((x) => x.name === w.name);
      return {
        ...w,
        ...more,
        panes: [...w.panes, ...(more?.panes ?? [])],
        skills: [...w.skills, ...(more?.skills ?? [])],
        examples: more?.examples ? at(file, more.examples) : w.examples,
      };
    }),
  };
}

const namesIn = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith(JSON_FILE))
        .map((f) => f.slice(0, -JSON_FILE.length))
        .sort()
    : [];

/** Template `name`, the profile's own first; undefined when there is none, a throw when it is broken. */
export function readTemplate(root: string, name: string): Template | undefined {
  if (!TEMPLATE_NAME.test(name)) return undefined;
  const file = [join(root, TEMPLATES_DIR), SHIPPED].map((d) => fileIn(d, name)).find(existsSync);
  if (file === undefined) return undefined;
  const value = parsed(file);
  return field(value, 'extends') === undefined
    ? full(name, file, value)
    : extended(name, file, value);
}

/** Every template of the profile, by name; a broken own one throws, and so does a file misnamed. */
export function allTemplates(root: string): Template[] {
  const own = join(root, TEMPLATES_DIR);
  return [...new Set([...namesIn(SHIPPED), ...namesIn(own)])].sort().map((name) => {
    const t = readTemplate(root, name);
    if (!t)
      throw new Error(`${fileIn(own, name)}: a template's name is small letters, digits and -`);
    return t;
  });
}

const own = (t: Template) => (dirname(t.file) === SHIPPED ? '' : ` (${t.file})`);

/** `tw template`: a line each. */
export function templateList(all: readonly Template[]): string {
  const wide = Math.max(...all.map((t) => t.name.length));
  const route = (t: Template) => t.windows.map((w) => w.name).join(' → ');
  return all.map((t) => `${t.name.padEnd(wide)}  ${t.about}: ${route(t)}${own(t)}`).join('\n');
}

/** What the agent needs in window `w`, a part each. */
const partsOf = (w: TemplateWindow): string[] => [
  `panes: ${w.panes.join(', ')}`,
  ...(w.decide === undefined ? [] : [`the user decides: ${w.decide}`]),
  ...(w.skills.length
    ? [`skills (one that is not installed: go on without it): ${w.skills.join(', ')}`]
    : []),
  ...(w.examples.length ? [`open first, as an example: ${w.examples.join(', ')}`] : []),
];

/** `tw template <name>`: all of it. */
export const templateText = (t: Template): string =>
  [
    `${t.name}: ${t.about}${own(t)}`,
    ...t.windows.flatMap((w, i) => [
      `${String(i + 1)} ${itemOf(w)}`,
      ...partsOf(w).map((x) => `    ${x}`),
    ]),
    ...(t.rules.length ? ['rules:', ...t.rules.map((r) => `  - ${r}`)] : []),
  ].join('\n');

// ---- the route in a session's progress list -------------------------------------------------

const itemOf = (w: TemplateWindow) => `${w.name}: ${w.does}`;

/**
 * `items` with the route of `t` before them, an item per window, the first one started. What is left
 * of `before`, the template the session had, goes.
 */
export function withRoute(
  items: readonly ProgressItem[],
  t: Template,
  before?: Template,
): ProgressItem[] {
  const old = before?.windows.map(itemOf) ?? [];
  const kept = items.filter((x) => x.status === PROGRESS.DONE || !old.includes(x.item));
  const route = t.windows
    .map(itemOf)
    .filter((item) => !findItem(kept, item))
    .reduce<ProgressItem[]>(
      (list, item, i) => withItem(list, item, { status: i ? PROGRESS.TODO : PROGRESS.DOING }),
      [],
    );
  return [...route, ...kept];
}

interface Ahead {
  window: TemplateWindow;
  /** Its number in the progress list. */
  n: number;
  doing: boolean;
}

/**
 * The windows of `t` to work on: those whose item is `doing`, and the first that is still to be made
 * (`made`: the names of the session's windows). One whose item is done or was dropped is behind.
 */
export function ahead(
  t: Template,
  items: readonly ProgressItem[],
  made: readonly string[],
): Ahead[] {
  const left = t.windows.flatMap((window) => {
    // By its name: the own file may word what it does differently by now.
    const i = items.findIndex((x) => x.item.startsWith(`${window.name}: `));
    const status = items[i]?.status;
    return status === undefined || status === PROGRESS.DONE
      ? []
      : [{ window, n: i + 1, doing: status === PROGRESS.DOING }];
  });
  const next = left.find((x) => !made.includes(x.window.name));
  return left.filter((x) => x === next || x.doing);
}

/** A line for each of `list`: the window, and what the agent needs there. */
export const aheadLines = (list: readonly Ahead[]): string[] =>
  list.map(
    ({ window, doing }) =>
      `${doing ? 'now' : 'next'}: window ${[itemOf(window), ...partsOf(window)].join(' · ')}`,
  );

/** What `tw brief` says to do when nothing else waits; undefined: the route is done. */
export function aheadDo(s: string, list: readonly Ahead[]): string | undefined {
  const x = list.find((y) => y.doing) ?? list[0];
  if (!x) return undefined;
  const { name } = x.window;
  return x.doing
    ? `go on with window ${name}, then tw progress ${s} ${String(x.n)} done`
    : `tw progress ${s} ${String(x.n)} doing, and tw new-window ${s} ${name} once it has a first pane`;
}
