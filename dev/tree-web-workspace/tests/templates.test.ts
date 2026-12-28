import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readProgress } from '../../../plugins/tree-web/skills/tree-web/scripts/progress';
import {
  aheadLines,
  allTemplates,
  readTemplate,
  templateList,
  templateText,
  withRoute,
} from '../../../plugins/tree-web/skills/tree-web/scripts/templates';
import { brief, loadSession } from '../../../plugins/tree-web/skills/tree-web/scripts/tw';
import { stubbed } from './stubbed';
import { asTw, git, tempDirs, write } from './testkit';

/** Session templates: the files, `tw template`, and a session's route in the list, brief and hints. */

setDefaultTimeout(20_000);
const { root, repo, stub, tw, clean } = stubbed();
const own = tempDirs();
afterAll(() => {
  clean();
  own.clean();
});

const SKILL = join(import.meta.dir, '../../../plugins/tree-web/skills/tree-web');
const EXAMPLES = join(SKILL, 'templates/examples');
const NAMES = ['architecture', 'document', 'issue', 'rca', 'release', 'review', 'skill'];
/** What a public file may name: skills anybody can install. */
const SKILLS =
  /\b(request-flow-tree|ui-atomic-tree|code-review|security-review|deep-research|dataviz|humanizer|make-pdf|docx|pptx|pdf|skill-creator)\b/;
const run = (...args: string[]) => tw(args).done;
/** `tw new-session`, its collect summarized, so that the brief's `next:` is not that. */
const made = async (s: string, ...more: string[]) => {
  const r = await run('new-session', s, '--issue', 'app#7', '--repo', `app=${repo}`, ...more);
  const id = /"id": "([^"]+)"/.exec(r.out)?.[1];
  if (id !== undefined) expect((await run('summarize', s, id, 'read')).code).toBe(0);
  return r;
};
const items = (s: string) => readProgress(root, s).map((x) => `${x.status} ${x.item}`);

describe('the shipped templates', () => {
  const all = allTemplates(own.temp('tpl-'));

  it('are the seven, and each ends with a pane for what is left over', () => {
    expect(all.map((t) => t.name)).toEqual(NAMES);
    for (const t of all) expect(t.windows.at(-1)?.panes.at(-1)).toBe('next (what is left over)');
  });

  it('are listed with their route, which a session gets as items', () => {
    expect(templateList(all).split('\n')[6]).toBe(
      'skill         change a skill and measure it: issue → plan → change → evals → ship',
    );
    const [release, review] = [all[4], all[5]];
    if (!release || !review) throw new Error('no templates');
    const own = { item: 'call the reporter', status: 'doing' as const };
    const first = withRoute([own], release);
    expect(first.map((x) => x.status)).toEqual(['doing', 'todo', 'todo', 'todo', 'todo', 'doing']);
    const next = withRoute(first, review, release);
    expect(next.map((x) => x.item.split(':')[0])).toEqual([
      ...['scope', 'findings', 'drafts', 'ship', 'recheck'],
      'call the reporter',
    ]);
  });

  it('name only public skills, and examples that are there; no example is left out', () => {
    const windows = all.flatMap((t) => t.windows);
    for (const x of windows.flatMap((w) => w.skills)) expect(x).toMatch(SKILLS);
    const named = windows.flatMap((w) => w.examples);
    for (const f of named) expect(existsSync(f)).toBe(true);
    for (const f of readdirSync(EXAMPLES))
      expect(
        named.some((x) => x.replace(/\.\w+$/, '') === join(EXAMPLES, f).replace(/\.\w+$/, '')),
      ).toBe(true);
  });

  it('have the user check no text before humanizer, and stay small with their examples', () => {
    const texts = all.flatMap((t) => t.windows).filter((w) => /humanizer/.test(w.skills.join()));
    expect(texts.length).toBeGreaterThan(5);
    for (const w of texts) expect(w.skills.join()).toContain('before the user sees');
    const bytes = readdirSync(EXAMPLES).reduce((n, f) => n + statSync(join(EXAMPLES, f)).size, 0);
    expect(bytes).toBeLessThan(400_000);
  });
});

describe('a profile’s own templates', () => {
  const window = { name: 'look', does: 'what is there', panes: ['notes'] };
  const said = (files: Record<string, unknown>, name = 'mine') => {
    const dir = own.temp('tpl-');
    for (const [f, v] of Object.entries(files))
      write(dir, { [`templates/${f}`]: typeof v === 'string' ? v : JSON.stringify(v) });
    try {
      const t = readTemplate(dir, name);
      return t ? templateText(t).replaceAll(dir, '<root>') : 'none';
    } catch (err) {
      return String(err).replaceAll(dir, '<root>');
    }
  };

  it('a whole one, with an example beside it', () => {
    const w = { ...window, decide: 'go on?', skills: ['our-skill'], examples: ['old/x.md'] };
    expect(said({ 'mine.json': { about: 'ours', rules: ['be kind'], windows: [w] } })).toBe(
      `mine: ours (<root>/templates/mine.json)
1 look: what is there
    panes: notes
    the user decides: go on?
    skills (one that is not installed: go on without it): our-skill
    open first, as an example: <root>/templates/old/x.md
rules:
  - be kind`,
    );
    expect(said({})).toBe('none');
    expect(said({}, '../rca')).toBe('none');
  });

  it('one that extends a shipped one adds panes, skills and rules, and replaces the rest', () => {
    const more = {
      name: 'evidence',
      skills: ['our-map'],
      panes: ['metrics'],
      examples: ['/x/flow.md'],
    };
    const text = said(
      { 'rca.json': { extends: 'rca', rules: ['call first'], windows: [more] } },
      'rca',
    );
    expect(text).toContain('rca: find out why something broke (<root>/templates/rca.json)');
    expect(text).toContain('panes: flow (tree), queries, logs, metrics');
    expect(text).toContain('request-flow-tree, our-map');
    expect(text).toContain('open first, as an example: /x/flow.md');
    expect(text).toContain('6 report: the text to send');
    expect(text).toContain('rules:\n  - call first');
  });

  it('a broken one is an error that names the file and what is wrong', () => {
    const file = '<root>/templates/mine.json';
    const broken = (v: unknown) => said({ 'mine.json': v });
    const full = (w: object) => broken({ about: 'x', windows: [{ ...window, ...w }] });
    expect(broken('{"about": ')).toStartWith(`Error: ${file} is not JSON (`);
    expect(broken([])).toBe(`Error: ${file}: the template must be of type object`);
    expect(broken({ about: 'x' })).toBe(`Error: ${file}: windows is required`);
    expect(full({ skill: ['x'] })).toBe(`Error: ${file}: windows[0].skill is not allowed`);
    expect(full({ does: 'a\nb' })).toBe(`Error: ${file}: windows[0].does must be one line`);
    expect(full({ name: 'a b' })).toContain('windows[0].name must be letters, digits, - and _');
    expect(broken({ about: 'x', windows: [window, window] })).toBe(
      `Error: ${file}: windows[1] has the name of another window`,
    );
    expect(broken({ extends: 'mine', windows: [{ name: 'look' }] })).toBe(
      `Error: ${file}: extends must be a shipped template: ${NAMES.join(', ')}`,
    );
    expect(broken({ extends: 'rca', windows: [{ name: 'proof' }] })).toBe(
      `Error: ${file}: rca has no window proof: issue, timeline, evidence, cause, fix, report`,
    );
  });

  it('a misnamed one is an error too, not left out of the list', () => {
    const dir = own.temp('tpl-');
    write(dir, { 'templates/My Own.json': '{}' });
    expect(() => allTemplates(dir)).toThrow('My Own.json: a template’s name'.replace('’', "'"));
  });
});

describe('tw template', () => {
  it('lists them, a line each, and shows one', async () => {
    const list = (await run('template')).out.trim().split('\n');
    expect(list.map((x) => x.split(' ')[0])).toEqual(NAMES);
    expect(list[3]).toBe(
      'rca           find out why something broke: issue → timeline → evidence → cause → fix → report',
    );
    expect((await run('template', 'release')).out).toContain('the user decides: go or no-go');
    const none = await run('template', 'nope');
    expect(none).toMatchObject({ code: 2, out: '' });
    expect(none.err).toContain(`no template "nope": ${NAMES.join(', ')}`);
  });

  it('a broken own one stops the list and a new session', async () => {
    write(root, { 'templates/rca.json': '{}' });
    const file = join(root, 'templates/rca.json');
    for (const r of [await run('template'), await made('t-0', '--template', 'rca')]) {
      expect(r.code).toBe(1);
      expect(r.err).toContain(`${file}: about is required`);
    }
    expect(existsSync(join(root, 't-0'))).toBe(false);
    rmSync(join(root, 'templates'), { recursive: true });
  });
});

describe('a session with a template', () => {
  beforeAll(async () => {
    expect((await made('t-1', '--template', 'rca')).code).toBe(0);
  });
  const next = async () => asTw((await run('brief', 't-1')).out.trim().split('\n').at(-1) ?? '');

  it('starts with the route in its list, and makes no window for it', async () => {
    expect(loadSession(root, 't-1').template).toBe('rca');
    expect(items('t-1')).toEqual([
      'doing issue: what was reported, by whom, since when',
      'todo timeline: the events in order, each with its source',
      "todo evidence: the request's path and where it breaks; facts only, no guesses",
      'todo cause: each possible cause: proven, ruled out or open',
      'todo fix: the quick fix and the lasting fix, with what each costs',
      'todo report: the text to send',
    ]);
    const dirs = readdirSync(join(root, 't-1')).filter((f) => /^\d+-/.test(f));
    expect(dirs).toEqual(['0-issue']);
    expect(await next()).toBe('next: go on with window issue, then tw progress t-1 1 done');
  });

  it('says what the next window needs once one is done, and the brief says it again', async () => {
    const { err, out } = await run('progress', 't-1', '1', 'done');
    expect(out).toStartWith('1 of 6 done · next: 2 timeline');
    const line = `next: window timeline: the events in order, each with its source · panes: timeline · open first, as an example: ${EXAMPLES}/rca-timeline.md`;
    expect(err.trim()).toBe(line);
    expect((await run('brief', 't-1')).out).toContain(`template rca:\n  ${line}\n`);
    expect(await next()).toBe(
      'next: tw progress t-1 2 doing, and tw new-window t-1 timeline once it has a first pane',
    );
    // An item that is started, or is none of the route's, says nothing new.
    expect((await run('progress', 't-1', '2', 'doing')).err).toBe('');
    expect((await run('progress', 't-1', 'call the reporter', 'done')).err).toBe('');
  });

  it('while a window is worked on, the brief has it and the one after it', async () => {
    mkdirSync(join(root, 't-1', '1-timeline'));
    const text = brief(root, 't-1');
    expect(text).toContain('\n  now: window timeline: ');
    expect(text).toContain('\n  next: window evidence: ');
    expect(text).toContain('skills (one that is not installed: go on without it): request-flow');
    // A dropped one is left out.
    expect((await run('progress', 't-1', '3', 'drop')).err).toContain('next: window cause: ');
  });

  it('run again without --template it stays; with another, what is left of the old route goes', async () => {
    const before = items('t-1');
    await made('t-1');
    expect(items('t-1')).toEqual(before);
    await made('t-1', '--template', 'rca');
    expect(items('t-1')).toEqual(before);
    await made('t-1', '--template', 'release');
    expect(loadSession(root, 't-1').template).toBe('release');
    expect(items('t-1').map((x) => x.split(':')[0])).toEqual([
      'doing checklist',
      'todo changes',
      'todo before',
      'todo go-live',
      'todo after',
      'done issue',
      'done call the reporter',
    ]);
  });

  it('a route that is done says nothing', async () => {
    await run('progress', 't-1', '1', '2', '3', '4', '5', 'done');
    expect(brief(root, 't-1')).toEndWith('\nnext: nothing pending\n');
    expect(brief(root, 't-1')).not.toContain('template release:');
    expect(aheadLines([])).toEqual([]);
  });

  it('architecture has its rules in the brief and on the start', async () => {
    const { err } = await made('t-2', '--template', 'architecture');
    for (const text of [err, brief(root, 't-2')]) {
      expect(text).toContain('rule: no fact without its source');
      expect(text).toContain('rule: suggest up to three sessions');
      expect(text).toContain('now: window sources: ');
    }
  });

  it('without a template nothing is added', async () => {
    const { err } = await made('t-3');
    expect(err).not.toContain('window');
    expect(items('t-3')).toEqual([]);
    expect(brief(root, 't-3')).toEndWith('\nnext: nothing pending\n');
    expect(loadSession(root, 't-3')).not.toHaveProperty('template');
  });

  it('a switch away from a broken own one changes nothing, so it works once the file is right', async () => {
    const file = { about: 'x', windows: [{ name: 'look', does: 'what is there', panes: ['n'] }] };
    write(root, { 'templates/own.json': JSON.stringify(file) });
    await made('t-5', '--template', 'own');
    write(root, { 'templates/own.json': '{' });
    const stopped = await made('t-5', '--template', 'rca');
    expect(stopped.code).toBe(1);
    expect(stopped.out).toContain('own.json is not JSON');
    expect(loadSession(root, 't-5').template).toBe('own');
    expect((await made('t-5')).code).toBe(0); // a refresh doesn't need it
    rmSync(join(root, 'templates'), { recursive: true });
    expect((await made('t-5', '--template', 'rca')).code).toBe(0);
    expect(items('t-5')[0]).toStartWith('doing issue: ');
  });

  it('`templates` is no session', async () => {
    expect((await made('templates')).err).toContain("holds the profile's templates");
  });
});

describe('on another machine', () => {
  const windows = [{ name: 'look', does: 'what is there', panes: ['notes'] }];
  const mine = JSON.stringify({ about: 'ours', windows });

  it('a save brings the template’s name and the route; without its file, or with a broken one, the work goes on', async () => {
    write(root, { 'templates/mine.json': mine });
    expect((await made('t-4', '--template', 'mine')).code).toBe(0);
    const bare = join(stub, 'store.git');
    git(stub, 'init', '-q', '--bare', '-b', 'main', bare);
    const there = own.temp('tpl-there-');
    const other = { TREE_WEB_ROOT: there };
    expect((await run('store', 'set', `file://${bare}`)).code).toBe(0);
    expect((await tw(['store', 'set', `file://${bare}`], other).done).code).toBe(0);
    expect((await run('save', 't-4')).code).toBe(0);
    const back = await tw(['resume', 't-4', '--repo', `app=${repo}`], other).done;
    expect(back.code).toBe(0);
    const gone =
      'template mine:\n  mine is not on this machine; go on by the progress list, which has its route';
    expect(back.err).toContain(gone);
    expect(readProgress(there, 't-4')).toMatchObject([
      { item: 'look: what is there', status: 'doing' },
    ]);
    const done = await tw(['progress', 't-4', '1', 'done'], other).done;
    expect(done).toMatchObject({ code: 0, err: '' });
    write(there, { 'templates/mine.json': '{' });
    expect(brief(there, 't-4')).toContain(
      `template mine:\n  ${there}/templates/mine.json is not JSON (`,
    );
    expect(readFileSync(join(there, 't-4/session.json'), 'utf8')).toContain('"template": "mine"');
  });
});
