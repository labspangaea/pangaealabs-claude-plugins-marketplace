// tree-web/few-mocks, exception-has-reason and title-says-behaviour: a test runs the real code and replaces
// only its edge, where tw meets the network, the clock, random numbers and the terminal.
import { ESLintUtils } from '@typescript-eslint/utils';

const rule = (type, messages, create) =>
  ESLintUtils.RuleCreator.withoutDocs({
    meta: { type, schema: [], messages },
    defaultOptions: [],
    create,
  });
const MAX = 2;
const TERMINAL = /^(console|process\.(stdout|stderr|stdin)|Bun\.(stdin|stdout|stderr))\./;
const EDGE =
  /^(globalThis\.(fetch|WebSocket|set(Timeout|Interval))|Date\.|performance\.|Math\.random$|crypto\.|(node:)?(https?|http2|net|tls|dns|dgram|timers)(\/|$))/;
const TESTS = new Set(['it', 'test']);
const HOOKS = new Set(['beforeEach', 'beforeAll']);

/** `it` of `it(…)`, `it.each(…)(…)` and `it.skipIf(…)(…)`. */
const rootOf = (n) => {
  while (n && n.type !== 'Identifier') n = n.type === 'CallExpression' ? n.callee : n.object;
  return n?.name;
};
const isFunction = (n) => /Function/.test(n.type);

export const fewMocks = rule(
  'problem',
  {
    own: "{{what}} is tw's own: use the real one. A test that replaces it proves nothing about it.",
    other:
      '{{what}} is not the edge (network, clock, random numbers): use the real one, or write why not: `// eslint-disable-next-line tree-web/few-mocks -- <why>`.',
    many: `This test replaces {{count}} things ({{what}}), more than ${MAX}: test a smaller part, or use the real ones.`,
  },
  (context) => {
    const text = (n) => context.sourceCode.getText(n);
    /** What is replaced, by the function or file it is replaced in. */
    const replaced = new Map();
    const tests = [];
    /** Whether `node` is a name this file imports from a file of its own repo. */
    const isOwn = (node) => {
      for (let s = context.sourceCode.getScope(node); s; s = s.upper) {
        const def = s.set.get(rootOf(node))?.defs[0];
        if (def) return def.type === 'ImportBinding' && def.parent.source.value.startsWith('.');
      }
      return false;
    };
    /** The test, group or file that `node` runs for; undefined in a helper. */
    const placeOf = (node) => {
      for (let n = node.parent; n; n = n.parent) {
        if (!isFunction(n)) continue;
        const name = n.parent.type === 'CallExpression' ? rootOf(n.parent.callee) : undefined;
        if (TESTS.has(name) || name === 'describe') return n;
        // ponytail: what a helper replaces is checked, but not counted for the tests that call it.
        if (!HOOKS.has(name)) return undefined;
      }
      return context.sourceCode.ast;
    };
    const replace = (node, what, own) => {
      if (TERMINAL.test(what)) return;
      if (own || !EDGE.test(what))
        context.report({ node, messageId: own ? 'own' : 'other', data: { what } });
      const place = placeOf(node);
      if (place) replaced.set(place, (replaced.get(place) ?? new Set()).add(what));
    };
    return {
      CallExpression(node) {
        const [first, second] = node.arguments;
        const called = text(node.callee).replace(/^(jest|vi)\./, '');
        if (called === 'setSystemTime') replace(node, 'Date.now');
        else if (first && /^(mock\.module|mock)$/.test(called) && first.type === 'Literal')
          replace(node, String(first.value), String(first.value).startsWith('.'));
        else if (first && called === 'spyOn')
          replace(node, `${text(first)}.${second?.value ?? text(second ?? first)}`, isOwn(first));
        else if (TESTS.has(rootOf(node.callee)) && node.arguments.some(isFunction))
          tests.push(node);
      },
      AssignmentExpression({ left }) {
        if (/^(globalThis|Date|Math)\./.test(text(left))) replace(left, text(left));
      },
      'Program:exit'() {
        for (const node of tests) {
          const all = new Set();
          for (let n = node.arguments.find(isFunction); n; n = n.parent)
            for (const what of replaced.get(n) ?? []) all.add(what);
          if (all.size > MAX)
            context.report({
              node,
              messageId: 'many',
              data: { count: all.size, what: [...all].join(', ') },
            });
        }
      },
    };
  },
);

/** Its own rule: an exception for the whole file would silence few-mocks here too. */
export const exceptionHasReason = rule(
  'problem',
  { reason: 'Write why this test replaces it: `… tree-web/few-mocks -- <why>`.' },
  (context) => ({
    Program() {
      for (const comment of context.sourceCode.getAllComments())
        if (/eslint-disable.*tree-web\/few-mocks(?!.*--\s*\S)/s.test(comment.value))
          context.report({ loc: comment.loc, messageId: 'reason' });
    },
  }),
);

/** `saveOrder`, `saveOrder()`, `store.save()`, `calls saveOrder()`. */
const ONLY_NAMES =
  /^((calls?|invokes?|runs?|returns?|tests?) )?([\w$]+\.)*([\w$]+\(\)|[a-z$]+[A-Z][\w$]*)$/;

export const titleSaysBehaviour = rule(
  'suggestion',
  { title: 'Say what happens and when, not which function it is.' },
  (context) => ({
    CallExpression({ callee, arguments: [title] }) {
      if (TESTS.has(rootOf(callee)) && ONLY_NAMES.test(title?.value ?? ''))
        context.report({ node: title, messageId: 'title' });
    },
  }),
);
