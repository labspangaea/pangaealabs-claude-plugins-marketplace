import { expect, it } from 'bun:test';
import {
  hookOutput,
  withQuestion,
} from '../../../plugins/tree-web/skills/tree-web/scripts/question';
import { validate, withOption } from '../../../plugins/tree-web/skills/tree-web/scripts/tree';
import { tree } from './testkit';

/** question.ts and tree.ts `withOption` by themselves; question.test.ts drives them through `tw`. */

const AT = { issue: 7, repo: 'app' };
const OPTIONS = [
  { id: 'a', label: 'Yes' },
  { id: 'b', label: 'No' },
];
const session = (s: string, page: 'up' | 'down' = 'up') => ({ s, title: 'T', page, url: `u/${s}` });

it('each question is the next ❓ of a tree that validates', () => {
  const first = withQuestion(null, AT, { text: 'One?', options: OPTIONS, recommend: 'b' });
  const second = withQuestion(first.tree, AT, {
    text: 'Two?',
    options: OPTIONS,
    context: 'why',
    priority: 'high',
  });
  expect([first.q, second.q]).toEqual(['q1', 'q2']);
  expect(validate(second.tree, {}).problems).toEqual([]);
  expect(second.tree.questions).toMatchObject([
    { options: [{ id: 'a' }, { id: 'b', recommended: true }] },
    { context: 'why', priority: 'high' },
  ]);
});

it('a new option takes the first free letter, and none is left after z', () => {
  const added = withOption(tree(), 'q1', 'Neither', [{ node: 'guard', set: { exit: 'x' } }]);
  expect(added.option).toBe('c');
  let full = added.tree;
  for (let k = 0; k < 23; k++) full = withOption(full, 'q1', 'More', []).tree;
  expect(() => withOption(full, 'q1', 'One more', [])).toThrow('no letter left');
});

it('a refused dialog gives one command per question, and names the other sessions', () => {
  const question = (text: string, multiSelect: boolean) => ({
    question: text,
    header: 'H',
    multiSelect,
    options: [{ label: 'It’s A (Recommended)', description: 'd' }, { label: 'B' }],
  });
  const event = {
    hook_event_name: 'PreToolUse',
    tool_name: 'AskUserQuestion',
    tool_input: { questions: [question('-- One\ntwo?', false), question('Which?', true)] },
  };
  const said = hookOutput(event, [session('x', 'down'), session('y'), session('z')], 'tw');
  const { hookSpecificOutput: out } = JSON.parse(said) as {
    hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string };
  };
  expect(out.permissionDecision).toBe('deny');
  const [, one, two, , last] = out.permissionDecisionReason.split('\n');
  expect(one).toStartWith("tw question y 'One two?' --option");
  expect(one).toContain('--recommend a');
  expect(two).toContain('answer in words to choose several');
  expect(last).toContain('"terminal"');
  expect(out.permissionDecisionReason).toContain('Also open here: z.');
  const start = { hook_event_name: 'SessionStart' };
  expect(hookOutput(start, [session('y')], 'tw')).toContain('tw question y');
  expect(hookOutput(start, [session('x', 'down')], 'tw')).toBe('');
  expect(hookOutput({ ...event, tool_input: {} }, [session('y')], 'tw')).toBe('');
});
