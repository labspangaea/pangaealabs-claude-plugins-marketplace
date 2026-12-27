/**
 * The page messages and answers in words the guard could not check yet, because gitleaks or its judge
 * can't run (outage.ts). Nothing is wrong with them, so they wait: a `waiting` chat line names the guard
 * run whose record has the text, redacted, and the server asks the guard again. What becomes of one is a
 * later line that names it (`waited`): the text or the answer, `held` (with `failed`: given up, as the
 * guard reads other texts and never this one), or `dropped`. So the chat alone says which still wait,
 * also after a restart.
 */
import { outageOf } from './outage';
import { CHAT_KIND, FROM, MSG_ID, RUN_ID } from './wire';

type Line = Record<string, unknown>;

/** The `waiting` lines of a chat that nothing has settled yet, oldest first. */
export function waitingIn(lines: readonly Line[]): (Line & { id: string; run: string })[] {
  const settled = new Set(lines.map((e) => e.waited).filter((id) => id !== undefined));
  return lines.flatMap((e) => {
    const { id, run } = e;
    return e.from === FROM.USER &&
      e.kind === CHAT_KIND.WAITING &&
      typeof id === 'string' &&
      MSG_ID.test(id) &&
      typeof run === 'string' &&
      RUN_ID.test(run) &&
      !settled.has(id)
      ? [{ ...e, id, run }]
      : [];
  });
}

/**
 * Whether the guard is worth asking again now: a usage limit is waited for until its reset, any other
 * failure is tried again `everyMs` after the last one. With the judge off only gitleaks matters.
 */
export function mayAskAgain(
  root: string,
  everyMs: number,
  judgeOff: boolean,
  now = Date.now(),
): boolean {
  const o = outageOf(root, now);
  if (judgeOff && o?.part === 'judge') return true;
  return !o || (o.kind !== 'limit' && now - o.at >= everyMs);
}
