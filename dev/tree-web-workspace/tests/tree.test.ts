import { afterAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  PRIORITY,
  WRAP_WIDTH,
  decide,
  drawable,
  renderAscii,
  renderHtml,
  treeSchema,
  validate,
  type RepoAt,
  type Tree,
} from '../../../plugins/tree-web/skills/tree-web/scripts/tree';
import { tree } from './testkit';

/**
 * tree.ts: the input's checks, a decision, and both renders. The example the skill ships
 * (references/example-issue-16.tree.json) is resolved against a made-up frontend and its render
 * compared with the snapshot beside it. After a deliberate render change, review the output and
 * rewrite it with
 *   TREE_SNAPSHOT=write bun test ./dev/tree-web-workspace/tests/tree.test.ts
 */

const SKILL = join(import.meta.dir, '../../../plugins/tree-web/skills/tree-web');
const FIXTURE = join(SKILL, 'references/example-issue-16.tree.json');
const SNAPSHOT = join(SKILL, 'references/example-issue-16.ascii.txt');
/** The sha the example's links are pinned at (made up). */
const DRAWN_AT = '3b34c19c6d447107af0c1fe9a9d62fef923782a5';
const FE_WEB = 'https://gitlab.example.com/shop/web-shop/shop-frontend';

function git(dir: string, ...args: string[]): { ok: boolean; out: string } {
  const p = Bun.spawnSync(['git', '-C', dir, ...args], { stdout: 'pipe', stderr: 'pipe' });
  return { ok: p.exitCode === 0, out: p.stdout.toString() };
}

/** What the chain injects: `git show <sha>:<path>`, null when the file is not there. */
const repoAt = (dir: string, sha: string): RepoAt => ({
  sha,
  gitShow: (path) => {
    const shown = git(dir, 'show', `${sha}:${path}`);
    return shown.ok ? shown.out : null;
  },
});

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

/** A temporary repo with `files` in one commit; returns it at that commit's sha. */
function commitRepo(files: Record<string, string>): { dir: string; at: RepoAt } {
  const dir = mkdtempSync(join(tmpdir(), 'tree-web-test-'));
  temps.push(dir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const quiet = [
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t',
    '-c',
    'commit.gpgsign=false',
    '-c',
    'core.hooksPath=/dev/null',
  ];
  for (const args of [
    ['init', '-q'],
    ['add', '.'],
    [...quiet, 'commit', '-qm', 'files'],
  ]) {
    if (!git(dir, ...args).ok) throw new Error(`git ${args.join(' ')} failed in ${dir}`);
  }
  return { dir, at: repoAt(dir, git(dir, 'rev-parse', 'HEAD').out.trim()) };
}

// src/a.ts: MARKER on line 4, DUP on lines 6 and 8, 9 lines.
const backend = commitRepo({
  'src/a.ts': [
    "import x from 'y';",
    '',
    'export function route() {',
    '  return MARKER;',
    '}',
    'const one = 1; // DUP',
    '',
    'const two = 2; // DUP',
    'export const last = 9;',
    '',
  ].join('\n'),
});
const frontend = commitRepo({
  'server/api/ws/[...].ts': 'import x from "y";\nexport default defineEventHandler(x);\n',
});
const repos = { backend: backend.at, frontend: frontend.at };
const short = (at: RepoAt) => at.sha.slice(0, 7);

/** A backend flow tree citing a frontend file, with one question. */
const flow = (): Tree => ({
  kind: 'flow',
  title: 'GET /x',
  issue: 7,
  repo: 'backend',
  nodes: [
    {
      id: 'client',
      label: 'Client',
      children: [
        {
          id: 'bff',
          label: 'BFF',
          at: { repo: 'frontend', file: 'server/api/ws/[...].ts', find: 'defineEventHandler' },
        },
      ],
    },
    {
      id: 'route',
      label: 'Route',
      at: { file: 'src/a.ts', find: 'MARKER' },
      children: [
        {
          id: 'guard',
          label: 'guard',
          at: { file: 'src/a.ts', line: '6-8' },
          values: [{ who: 'Crew', now: '200', to: '403' }],
          ask: ['q1'],
        },
        { id: 'leaf', label: 'leaf', keep: 'shared path' },
      ],
    },
  ],
  questions: [
    {
      id: 'q1',
      level: 'handler guard',
      text: 'Refuse in the handler or the usecase?',
      options: [
        {
          id: 'a',
          label: 'In the handler',
          recommended: true,
          apply: [{ node: 'leaf', set: { keep: null, who: 'Crew only' } }],
        },
        { id: 'b', label: 'In the usecase', apply: [] },
      ],
    },
  ],
});

type Edit = (t: Tree) => void;
const edited = (edit: Edit) => {
  const t = flow();
  edit(t);
  return t;
};
const node = (t: Tree, id: string) => {
  const walk = (nodes: Tree['nodes']): Tree['nodes'][number] | undefined =>
    nodes.map((n) => (n.id === id ? n : walk(n.children ?? []))).find(Boolean);
  const found = walk(t.nodes);
  if (!found) throw new Error(`no node ${id}`);
  return found;
};

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};
/** What a browser shows of the `<pre>`: tags dropped, the entities renderHtml writes decoded. */
function preText(html: string): string {
  const inner = /<pre class="tree">([\s\S]*?)<\/pre>/.exec(html)?.[1] ?? '';
  return inner
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e] ?? e);
}
/** renderAscii without the question blocks. */
const asciiTree = (ascii: string) => ascii.split('\n\n❓')[0] ?? '';

describe('treeSchema (through validate)', () => {
  it('accepts a tree whose at.repo names another session repo', () => {
    expect(validate(flow(), repos).problems).toEqual([]);
  });

  it('drawable: a tree whose path the schema refuses still draws; one not in a tree shape does not', () => {
    const t = flow();
    node(t, 'route').at = { file: '../x.ts', line: '1' };
    expect(validate(t, repos).ok).toBe(false);
    expect(drawable(t)).toEqual(t);
    expect(drawable({ ...flow(), nodes: 'x' })).toBeUndefined();
  });

  it.each<[string, Edit, string]>([
    [
      'a node id used twice',
      (t) => node(t, 'route').children?.push({ id: 'leaf', label: 'again' }),
      'node id leaf is used 2 times',
    ],
    [
      'an ask that is not a question',
      (t) => (node(t, 'guard').ask = ['q9']),
      'node guard asks q9, which is not a question',
    ],
    [
      'a patch on a node that does not exist',
      (t) => t.questions[0]!.options[1]!.apply.push({ node: 'ghost', set: { keep: 'x' } }),
      'q1 option b patches node ghost, which does not exist',
    ],
    [
      'an at with both line and find',
      (t) => (node(t, 'route').at = { file: 'src/a.ts', line: '4', find: 'MARKER' }),
      'node route: nodes[1].at contains a conflict between exclusive peers [line, find]',
    ],
    [
      'an at with neither line nor find',
      (t) => (node(t, 'route').at = { file: 'src/a.ts' }),
      'node route: nodes[1].at must contain at least one of [line, find]',
    ],
    [
      'a question with one option',
      (t) => t.questions[0]!.options.pop(),
      'q1: questions[0].options must contain at least 2 items',
    ],
    [
      'two recommended options',
      (t) => (t.questions[0]!.options[1]!.recommended = true),
      'q1: more than one option is recommended',
    ],
    [
      'an answer that is not an option',
      (t) => (t.questions[0]!.answer = 'z'),
      'q1: answer z is not one of its options',
    ],
    [
      'a line that is not n or n-m',
      (t) => (node(t, 'guard').at = { file: 'src/a.ts', line: '6-' }),
      'fails to match the n or n-m pattern',
    ],
    [
      'a path out of the repo',
      (t) => (node(t, 'route').at = { file: '../etc/passwd', line: '1' }),
      'path relative to the repo root',
    ],
    [
      'a field the schema does not know',
      (t) => Object.assign(node(t, 'leaf'), { note: 'x' }),
      'node leaf: nodes[1].children[1].note is not allowed',
    ],
  ])('rejects %s', (_, edit, problem) => {
    const result = validate(edited(edit), repos);
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toContain(problem);
  });

  it('checks the cross-references when used on its own', () => {
    const t = edited((x) => (node(x, 'guard').ask = ['q9']));
    const messages = treeSchema.validate(t).error?.details.map((d) => d.message);
    expect(messages).toEqual(['node guard asks q9, which is not a question']);
  });
});

describe('validate (temporary git repos, real git show)', () => {
  it('resolves each find to its one line, keeps a range inside the file, reads at.repo from that repo', () => {
    const input = flow();
    const before = structuredClone(input);
    const result = validate(input, repos);
    expect(result.ok).toBe(true);
    expect(node(result.tree, 'route').at).toEqual({ file: 'src/a.ts', line: '4' });
    expect(node(result.tree, 'bff').at).toEqual({
      repo: 'frontend',
      file: 'server/api/ws/[...].ts',
      line: '2',
    });
    expect(node(result.tree, 'guard').at).toEqual({ file: 'src/a.ts', line: '6-8' });
    expect(input).toEqual(before);
  });

  it('a missing file names the node, the file and the sha', () => {
    const t = edited((x) => (node(x, 'route').at = { file: 'src/gone.ts', line: '1' }));
    expect(validate(t, repos).problems).toEqual([
      `node route: src/gone.ts does not exist at ${short(backend.at)}`,
    ]);
  });

  it('a file in another repo is named repo:path', () => {
    const t = edited(
      (x) => (node(x, 'bff').at = { repo: 'frontend', file: 'server/gone.ts', find: 'x' }),
    );
    expect(validate(t, repos).problems).toEqual([
      `node bff: frontend:server/gone.ts does not exist at ${short(frontend.at)}`,
    ]);
  });

  it('a line past the end of the file, and a range that ends before it starts', () => {
    const past = edited((x) => (node(x, 'guard').at = { file: 'src/a.ts', line: '8-10' }));
    expect(validate(past, repos).problems).toEqual([
      `node guard: line 8-10 is past the end of src/a.ts (9 lines) at ${short(backend.at)}`,
    ]);
    const backwards = edited((x) => (node(x, 'guard').at = { file: 'src/a.ts', line: '8-6' }));
    expect(validate(backwards, repos).problems).toEqual([
      'node guard: line 8-6 in src/a.ts ends before it starts',
    ]);
  });

  it('a find with no match, or with two, names the node, the file and the match count', () => {
    const none = edited((x) => (node(x, 'route').at = { file: 'src/a.ts', find: 'NOPE' }));
    expect(validate(none, repos).problems).toEqual([
      `node route: find "NOPE" matches 0 lines in src/a.ts at ${short(backend.at)}`,
    ]);
    const two = edited((x) => (node(x, 'route').at = { file: 'src/a.ts', find: 'DUP' }));
    const result = validate(two, repos);
    expect(result.problems).toEqual([
      `node route: find "DUP" matches 2 lines in src/a.ts at ${short(backend.at)} (lines 6, 8)`,
    ]);
    expect(node(result.tree, 'route').at).toEqual({ file: 'src/a.ts', find: 'DUP' });
  });

  it('a repo the session does not have is a problem', () => {
    expect(validate(flow(), { backend: backend.at }).problems).toEqual([
      "node bff: repo frontend is not one of this session's repos (backend)",
    ]);
  });

  it('reads each file once', () => {
    const shown: string[] = [];
    const counting: RepoAt = {
      sha: backend.at.sha,
      gitShow: (p) => (shown.push(p), backend.at.gitShow(p)),
    };
    validate(flow(), { backend: counting, frontend: frontend.at });
    expect(shown).toEqual(['src/a.ts']);
  });
});

/** A flow tree with every marker, a shared file, a wide label and a line that wraps. */
const markers = (): Tree => ({
  kind: 'flow',
  title: 'POST /orders',
  issue: 14,
  repo: 'backend',
  nodes: [
    {
      id: 'client',
      label: 'Client',
      children: [
        {
          id: 'bff',
          label: 'BFF',
          at: { repo: 'frontend', file: 'server/api/ws/[...].ts', line: '12' },
          who: 'browser',
        },
      ],
    },
    {
      id: 'route',
      label: 'Route POST /orders',
      at: { file: 'src/modules/order/delivery/http/handler.ts', line: '191-193' },
      children: [
        {
          id: 'role',
          label: 'role',
          at: { file: 'src/transport/http/bulkOrder.ts', line: '86' },
          values: [
            { who: 'Shop keeper', now: 'continue', to: '403' },
            { who: 'Crew', now: 'continue' },
          ],
          exit: '403 ROLE_NOT_ALLOWED',
        },
        {
          id: 'guard',
          label: 'guard',
          at: { file: 'src/modules/order/delivery/http/handler.ts', line: '96' },
          change: 'refuse a loose line',
          keep: 'sync path',
          here: true,
          ask: ['q1', 'q2'],
          who: 'Crew, Owner',
        },
        {
          id: 'impl',
          label: 'Concrete implementation createOrderRepository',
          at: { file: 'src/database/repository/order/repository.ts', line: '230' },
          children: [
            {
              id: 'tables',
              label: 'tables',
              values: [{ who: 'all', now: 'orders, order_products' }],
            },
          ],
        },
      ],
    },
  ],
  questions: [
    {
      id: 'q1',
      level: 'handler guard',
      text: 'Refuse in the handler or the usecase?',
      options: [
        { id: 'a', label: 'In the usecase', apply: [] },
        { id: 'b', label: 'In the handler', recommended: true, apply: [] },
      ],
    },
    {
      id: 'q2',
      level: 'response',
      text: 'Which code?',
      answer: 'a',
      options: [
        { id: 'a', label: 'ORDER_LOOSE_PRODUCT_NOT_ALLOWED', apply: [] },
        { id: 'b', label: 'A new code', apply: [] },
      ],
    },
  ],
});

/**
 * The label column is 19: "Route POST /orders" (17) is the widest label with content within the
 * cap, plus 2. "Concrete implementation …" (47) overflows. role's exit passes column 120 and
 * continues under its │ guide; guard's handler.ts is a second mention, so only the basename.
 */
const MARKERS_ASCII = `Client
└─ BFF              frontend:server/api/ws/[...].ts:12  browser

Route POST /orders  src/modules/order/delivery/http/handler.ts:191-193
├─ role             src/transport/http/bulkOrder.ts:86  Shop keeper: continue → [#14] 403 · Crew: continue
│                   ⇢ 403 ROLE_NOT_ALLOWED
├─ guard            handler.ts:96  → [#14] refuse a loose line  (unchanged, sync path)  ◀── HERE  ❓1  Crew, Owner
└─ Concrete implementation createOrderRepository  src/database/repository/order/repository.ts:230
   └─ tables        all: orders, order_products

❓1 (handler guard) Refuse in the handler or the usecase?
   ★ b  In the handler
     a  In the usecase

❓2 → ORDER_LOOSE_PRODUCT_NOT_ALLOWED`;

describe('renderAscii', () => {
  it('draws the guides, one label column, the values and the markers in their order', () => {
    expect(renderAscii(markers())).toBe(MARKERS_ASCII);
  });

  it('wraps at WRAP_WIDTH under the node guides; an overflowing label continues at the label column', () => {
    const t = markers();
    node(t, 'impl').values = [
      { who: 'all', now: Array.from({ length: 30 }, (_, i) => `word${String(i)}`).join(' ') },
    ];
    const lines = asciiTree(renderAscii(t)).split('\n');
    const first = lines.findIndex((l) => l.startsWith('└─ Concrete implementation'));
    // The label column (19, see MARKERS_ASCII): where role's content starts.
    const column = lines.find((l) => l.startsWith('├─ role'))!.indexOf('src/transport');
    expect(lines[first]).toContain('src/database/repository/order/repository.ts:230');
    const cont = lines.slice(first + 1).filter((l) => !l.includes('tables'));
    expect(cont.length).toBeGreaterThan(0);
    for (const l of cont) {
      expect(l.slice(0, column)).toBe(`   │${' '.repeat(column - 4)}`);
      expect(l[column]).not.toBe(' ');
    }
    // Guides and ASCII only here, one UTF-16 unit each.
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(WRAP_WIDTH);
  });

  it('starts the content on the next line when a label leaves no room for its first segment', () => {
    const t = markers();
    node(t, 'impl').label = `Concrete implementation ${'x'.repeat(80)}`;
    const lines = asciiTree(renderAscii(t)).split('\n');
    const first = lines.findIndex((l) => l.startsWith('└─ Concrete implementation'));
    expect(lines[first]).toBe(`└─ Concrete implementation ${'x'.repeat(80)}`);
    expect(lines[first + 1]).toBe(
      `   │                src/database/repository/order/repository.ts:230`,
    );
  });

  it('shows the full path of every file whose basename another file shares', () => {
    const t = markers();
    node(t, 'role').at = { file: 'src/modules/coupon/delivery/http/handler.ts', line: '5' };
    const ascii = renderAscii(t);
    expect(ascii).toContain('src/modules/coupon/delivery/http/handler.ts:5');
    expect(ascii).toContain('src/modules/order/delivery/http/handler.ts:96');
  });
});

describe('renderHtml', () => {
  const links = {
    backend: { web: 'https://gl.example/be/', sha: 'abc123' },
    frontend: { web: FE_WEB, sha: 'def456' },
  };

  it('escapes everything the input supplies', () => {
    const t = markers();
    node(t, 'tables').label = '<OrderSection source="other"> & co\'s';
    t.questions[0]!.text = '<b>bold</b>?';
    const html = renderHtml(t, links);
    expect(html).toContain('&lt;OrderSection source=&quot;other&quot;&gt; &amp; co&#39;s');
    expect(html).toContain('&lt;b&gt;bold&lt;/b&gt;?');
    expect(html).not.toContain('<OrderSection');
    expect(html).not.toContain('<b>');
  });

  it('links a location to GitLab at the sha, with #Ln or #Ln-m, in a new tab, and names its repo, file and first line', () => {
    const html = renderHtml(markers(), links);
    expect(html).toContain(
      '<a class="loc" data-repo="backend" data-file="src/modules/order/delivery/http/handler.ts" data-line="191" href="https://gl.example/be/-/blob/abc123/src/modules/order/delivery/http/handler.ts#L191-193" target="_blank" rel="noopener">src/modules/order/delivery/http/handler.ts:191-193</a>',
    );
    expect(html).toContain(`href="${FE_WEB}/-/blob/def456/server/api/ws/%5B...%5D.ts#L12"`);
  });

  it('links no file the schema refuses, and leaves a refused line off the link (a tree with problems still renders)', () => {
    const t = markers();
    node(t, 'tables').at = { file: '../../etc/passwd', line: '1' };
    node(t, 'impl').at = { file: 'src/x.ts', line: '0' };
    const html = renderHtml(t, links);
    expect(html).toContain('<span class="loc">../../etc/passwd:1</span>');
    expect(html).not.toContain('data-file="../../etc/passwd"');
    expect(html).toContain('/-/blob/abc123/src/x.ts"');
    expect(html).not.toContain('#L0');
    expect(html).not.toContain('data-line="0"');
  });

  it('keeps repo, file and line on a location with no GitLab link, for the local link', () => {
    const html = renderHtml(markers(), { backend: links.backend });
    expect(html).toContain(
      '<span class="loc" data-repo="frontend" data-file="server/api/ws/[...].ts" data-line="12">',
    );
  });

  it('gives every output line, continuation lines too, a span.ln with its node id', () => {
    const html = renderHtml(markers(), links);
    const pre = /<pre class="tree">([\s\S]*?)<\/pre>/.exec(html)?.[1] ?? '';
    const ids = pre
      .split('\n')
      .map((l) => /^<span class="ln" data-node="([^"]+)">/.exec(l)?.[1] ?? '');
    expect(ids).toEqual(['client', 'bff', '', 'route', 'role', 'role', 'guard', 'impl', 'tables']);
  });

  it('marks changes, keeps, exits, HERE and who, and makes each open ❓ a button', () => {
    const html = renderHtml(markers(), links);
    for (const span of [
      '<span class="chg">→ [#14] 403</span>',
      '<span class="exit">⇢ 403 ROLE_NOT_ALLOWED</span>',
      '<span class="chg">→ [#14] refuse a loose line</span>',
      '<span class="keep">(unchanged, sync path)</span>',
      '<span class="here">◀── HERE</span>',
      '<button type="button" class="ask" data-q="q1">❓1</button>',
      '<span class="who">Crew, Owner</span>',
    ]) {
      expect(html).toContain(span);
    }
    expect(html).not.toContain('data-q="q2">');
  });

  it('gives each question one status line: open with a Decide button, answered with its option', () => {
    const html = renderHtml(markers(), links);
    expect(html).toContain(
      '<li data-q="q1" data-state="open" data-priority="normal"><span class="qid">❓1</span> ' +
        '<span class="level">handler guard</span> <span class="qtext">Refuse in the handler or the usecase?</span> ' +
        '<button type="button" class="decide" data-q="q1">Decide</button></li>',
    );
    expect(html).toContain(
      '<li data-q="q2" data-state="answered" data-priority="normal"><span class="qid">❓2</span> ' +
        '<span class="level">response</span> <span class="qtext">Which code?</span> ' +
        '<span class="chosen">→ <span class="oid">a</span> ORDER_LOOSE_PRODUCT_NOT_ALLOWED</span></li>',
    );
    // Nothing to choose in the pane: the page's popup answers.
    expect(html).not.toContain('type="radio"');
  });

  it('marks a high or low question in the status line and in the ASCII', () => {
    const t = markers();
    t.questions[0]!.priority = PRIORITY.HIGH;
    expect(renderHtml(t, links)).toContain(
      '<li data-q="q1" data-state="open" data-priority="high"><span class="qid">❓1</span> <span class="prio">high</span> ',
    );
    expect(renderAscii(t)).toContain(
      '❓1 [high] (handler guard) Refuse in the handler or the usecase?',
    );
    expect(treeSchema.validate(t).error).toBeUndefined();
    t.questions[0]!.priority = 'urgent' as never;
    expect(treeSchema.validate(t).error?.message).toContain('priority');
  });

  it('shows the same text as renderAscii, line for line', () => {
    const t = markers();
    expect(preText(renderHtml(t, links)).split('\n')).toEqual(
      asciiTree(renderAscii(t)).split('\n'),
    );
  });
});

describe('decide', () => {
  it('sets the answer, applies the patches (null deletes), drops the ❓ and leaves the input alone', () => {
    const input = flow();
    const before = structuredClone(input);
    const next = decide(input, 'q1', 'a');
    expect(next.questions[0]!.answer).toBe('a');
    expect(node(next, 'leaf')).toEqual({ id: 'leaf', label: 'leaf', who: 'Crew only' });
    expect(node(next, 'guard').ask).toBeUndefined();
    expect(input).toEqual(before);
  });

  it.each([
    ['an unknown question', 'q9', 'a', 'unknown question q9 (questions: q1)'],
    ['an unknown option', 'q1', 'z', 'unknown option z for q1 (options: a, b)'],
  ])('throws on %s and changes nothing', (_, q, option, message) => {
    const input = flow();
    const before = structuredClone(input);
    expect(() => decide(input, q, option)).toThrow(message);
    expect(input).toEqual(before);
  });

  it('throws on a question that already has an answer', () => {
    const answered = decide(flow(), 'q1', 'b');
    expect(() => decide(answered, 'q1', 'a')).toThrow('q1 is already answered (b)');
  });
});

describe('FE #16 fixture (references/example-issue-16.tree.json)', () => {
  const fixture = () => JSON.parse(readFileSync(FIXTURE, 'utf8')) as Tree;
  /** The frontend the example names, as far as its `find` texts go: each on the line it is drawn at. */
  const LINES: Record<string, Record<number, string>> = {
    'app/pages/orders/index.vue': {
      186: '<AppPageHeader title="Manage Orders">',
      238: '<OrderSection source="other">',
    },
    'app/components/order/OrderCard.vue': { 25: 'const props = defineProps<{' },
    'app/utils/order.ts': { 344: 'export function originLine(order: Order) {' },
  };
  const frontendWith = (files: typeof LINES): RepoAt => ({
    sha: DRAWN_AT,
    gitShow: (path) => {
      const lines = files[path];
      if (!lines) return null;
      const text = Array.from({ length: 400 }, () => '');
      for (const [n, line] of Object.entries(lines)) text[Number(n) - 1] = line;
      return text.join('\n');
    },
  });
  const FRONTEND = frontendWith(LINES);

  it('validates at the commit the example was drawn at and renders the reviewed snapshot', () => {
    const result = validate(fixture(), { frontend: FRONTEND });
    expect(result.problems).toEqual([]);
    const ascii = `${renderAscii(result.tree)}\n`;
    if (process.env.TREE_SNAPSHOT === 'write') writeFileSync(SNAPSHOT, ascii);
    expect(ascii).toBe(readFileSync(SNAPSHOT, 'utf8'));
    const html = renderHtml(result.tree, { frontend: { web: FE_WEB, sha: DRAWN_AT } });
    expect(html).toContain(`href="${FE_WEB}/-/blob/${DRAWN_AT}/app/pages/orders/index.vue#L238"`);
    expect(preText(html).split('\n')).toEqual(asciiTree(ascii).split('\n'));
  });

  it('names each location the frontend no longer has', () => {
    const { 'app/utils/order.ts': _gone, ...rest } = LINES;
    const problems = validate(fixture(), { frontend: frontendWith(rest) }).problems;
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('app/utils/order.ts');
  });

  it('the recommended options give the resolved tree', () => {
    const input = fixture();
    const resolved = input.questions.reduce((t, q) => {
      const recommended = q.options.find((o) => o.recommended);
      if (!recommended) throw new Error(`${q.id} has no recommended option`);
      return decide(t, q.id, recommended.id);
    }, input);
    const ascii = renderAscii(resolved);
    // One line per node: join each continuation line onto the line it continues.
    const unwrapped = asciiTree(ascii).replace(/\n[│ ]+(?=[^│ ├└])/g, ' ');
    for (const shown of [
      'Section (organism): <OrderSection source="other">  index.vue → [#16] words from ORDER_OTHER_SECTION / orderOtherSection(viewer)',
      'prop title            Crew/Ke: "Orders of other shops" · Owner: "Orders of other shops" → [#16] "Orders of shops"',
      "slot description      Crew/Ke: old text → [#16] QA's text exactly · Owner: old text → [#16] QA's text",
      'prop searchLabel      Crew/Ke: "Find an order of another shop" (placeholder + aria-label) Owner: "Find an order of another shop" → [#16] "Find an order of a shop"',
      'prop noun             Crew/Ke: "orders of other shops" (footer, error text) · Owner: "orders of other shops" → [#16] "orders of shops" (footer, error, empty state "No orders of shops match this filter")',
      'badge (atom)       all roles: "In stock" · "Other shop"  (unchanged, card level, not in the ticket)',
      'all roles: "SHOP NORTH RIVERSIDE OLD MARKET · NORTH COAST" → [#16] "SHOP NORTH RIVERSIDE OLD MARKET"',
      '"Copy to my orders"  action: \'copy\'  (unchanged, copying is left to this button)  Crew only',
    ]) {
      expect(unwrapped).toContain(shown);
    }
    expect(asciiTree(ascii)).not.toContain('❓');
    expect(ascii).toContain("❓1 → QA's text exactly; the card's copy button speaks for itself");
    expect(ascii).toContain("❓2 → The section's props too (searchLabel, noun)");
  });

  it('shows the same text in HTML as in ASCII, line for line', () => {
    const t = fixture();
    expect(preText(renderHtml(t, {})).split('\n')).toEqual(asciiTree(renderAscii(t)).split('\n'));
  });
});

it('an unknown field names the ones allowed there', () => {
  const bad = structuredClone(tree()) as unknown as Record<string, unknown>;
  const [q] = bad.questions as { options: { apply: { set: object }[] }[]; why?: string }[];
  Object.assign(q!.options[0]!.apply[0]!.set, { label: 'x' });
  Object.assign((bad.nodes as object[])[0]!, { colour: 'red' });
  Object.assign(q!, { why: 'x' });
  bad.size = 1;
  const { problems } = validate(bad, {});
  const said = (name: string) => problems.find((p) => p.includes(`${name} is not allowed`));
  expect(said('label')).toContain('(allowed: values, change, keep, exit, who)');
  expect(said('colour')).toContain('at, values');
  expect(said('why')).toContain('context');
  expect(said('size')).toContain('nodes, questions');
});
