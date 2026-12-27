/**
 * A plain question to the user, asked on the page: one node and one ❓ of the session's `questions`
 * pane (window `questions`), so the bell, the popup and a phone's options work as for any ❓. It
 * approves nothing. Also what the plugin's hooks say, so that a question reaches the page and not
 * the terminal while a session is open for the folder. Nothing here reads or writes a file.
 */
import { field, isObject } from './narrow';
import { shellWord } from './checkout';
import type { Priority, Tree } from './tree';

/** The window and the pane that hold them. */
export const QUESTIONS = 'questions';

/** A dialog's header that lets it through: what the page may not decide. At most 12 characters fit. */
const TERMINAL_HEADERS = ['terminal', 'terminal-only'];

export interface Asked {
  text: string;
  options: { id: string; label: string }[];
  recommend?: string | undefined;
  context?: string | undefined;
  priority?: Priority | undefined;
}

/** `tree` (none yet: a new one) with the question as its next ❓. */
export function withQuestion(
  tree: Tree | null,
  at: { issue: number; repo: string },
  asked: Asked,
): { tree: Tree; q: string } {
  const old: Tree = tree ?? { kind: 'flow', title: 'Questions', ...at, nodes: [], questions: [] };
  const n = Math.max(0, ...old.questions.map((x) => Number(x.id.slice(1)))) + 1;
  const q = `q${String(n)}`;
  const question = {
    id: q,
    level: 'question',
    text: asked.text,
    ...(asked.context === undefined ? {} : { context: asked.context }),
    options: asked.options.map((o) => ({
      ...o,
      ...(o.id === asked.recommend ? { recommended: true as const } : {}),
      apply: [],
    })),
    ...(asked.priority === undefined ? {} : { priority: asked.priority }),
  };
  return {
    tree: {
      ...old,
      nodes: [...old.nodes, { id: q, label: `Question ${String(n)}`, ask: [q] }],
      questions: [...old.questions, question],
    },
    q,
  };
}

/** An open session whose repos hold the folder a command was run in, the newest activity first. */
export interface ActiveSession {
  s: string;
  title: string;
  /** Whether this profile's page answers: with it down, nobody would see a question there. */
  page: 'up' | 'down';
  /** The Monitor's command, only while no watch follows the session. */
  watch?: string;
  url: string;
}

const oneLine = (text: unknown) =>
  String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
/** One line that a command line does not take for a flag. */
const argument = (text: unknown) => shellWord(oneLine(text).replace(/^-+\s*/, ''));

/** `tw question` with one dialog question's own text and options. */
function questionCommand(tw: string, s: string, question: unknown): string {
  const listed = field(question, 'options');
  const options = Array.isArray(listed) ? listed : [];
  const words = [tw, 'question', s, argument(field(question, 'question'))];
  const RECOMMENDED = /\s*\(recommended\)\s*$/i;
  for (const [i, option] of options.entries()) {
    const id = String.fromCharCode('a'.charCodeAt(0) + i);
    const label = oneLine(field(option, 'label'));
    const about = oneLine(field(option, 'description'));
    const said = [label.replace(RECOMMENDED, ''), about].filter(Boolean).join(': ');
    words.push('--option', shellWord(`${id}=${said}`));
    if (RECOMMENDED.test(label)) words.push('--recommend', id);
  }
  if (field(question, 'multiSelect') === true)
    words.push('--context', shellWord('Pick one, or answer in words to choose several.'));
  return words.join(' ');
}

const allow = '';

/**
 * What a hook prints for Claude Code's `event`: at a session's start one line on the open session,
 * and for a question dialog a refusal with the commands that ask the same on the page. Empty: the
 * hook has nothing to say, and Claude Code goes on as without it.
 */
export function hookOutput(event: unknown, sessions: readonly ActiveSession[], tw: string): string {
  const [first, ...rest] = sessions.filter((x) => x.page === 'up');
  if (!first) return allow;
  const others = rest.length ? ` Also open here: ${rest.map((x) => x.s).join(', ')}.` : '';
  const name = field(event, 'hook_event_name');
  if (name === 'SessionStart')
    return (
      `tree-web session ${first.s} is open for this folder: ${first.url}.${others} ` +
      `Ask the user every question on its page, not in the terminal: ${tw} question ${first.s} ` +
      `"<text>" --option a="<label>" --option b="<label>" --context "<why it matters>". ` +
      `The answers come through ${tw} watch ${first.s}; where the work stands: ${tw} brief ${first.s}`
    );
  if (name !== 'PreToolUse' || field(event, 'tool_name') !== 'AskUserQuestion') return allow;
  const input = field(event, 'tool_input');
  const listed = field(input, 'questions');
  const questions = Array.isArray(listed) ? listed.filter(isObject) : [];
  const stays = (q: unknown) =>
    TERMINAL_HEADERS.includes(oneLine(field(q, 'header')).toLowerCase());
  if (!questions.length || questions.some(stays)) return allow;
  const reason = [
    `tree-web session ${first.s} is open for this folder, so ask on its page instead:`,
    ...questions.map((q) => questionCommand(tw, first.s, q)),
    `The answer comes through ${tw} watch ${first.s} (arm it with Monitor when it is not running).${others}`,
    'If the command fails, or the page may not decide this, ask here again with the header "terminal".',
  ].join('\n');
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  });
}
