/**
 * What the app and the agent part say to each other for `tw red`: the app reads from git what has to be
 * proven and sends it, the agent part runs the tests on the old and the new code and reports one result
 * for each. The verdict is the app's.
 */
import { arrayOf, isKeyOf, isNumber, isShape, isString } from './narrow';

/** The test runners there are; with another one nothing is proven. */
export const RUNNER = { BUN: 'bun', VITEST: 'vitest', JEST: 'jest', GO: 'go' } as const;
export type Runner = (typeof RUNNER)[keyof typeof RUNNER];

/**
 * A test file to run on the new code, and on the old code too when it has tests to prove. Each test of it is
 * reported, also a skipped one: an older test without a result counts as switched off.
 */
export interface RedFile {
  /** From the repo's folder, as `cwd`: the folder it runs in, '' for the repo's own. */
  path: string;
  runner: Runner;
  cwd: string;
  /** Its new and changed tests, by the line they start at in the commit. */
  tests: { name: string; line: number }[];
}
/** What the agent part runs: `base` is the old code, `commit` the new. */
export interface RedPlan {
  base: string;
  commit: string;
  files: RedFile[];
  /** What the old code gets from `commit` before the tests run there; a file that one lacks goes. */
  carry: string[];
}
export const isRedPlan = isShape<RedPlan>({
  base: isString,
  commit: isString,
  files: arrayOf(
    isShape<RedFile>({
      path: isString,
      runner: isKeyOf<Runner>({ bun: true, vitest: true, jest: true, go: true }),
      cwd: isString,
      tests: arrayOf(isShape({ name: isString, line: isNumber })),
    }),
  ),
  carry: arrayOf(isString),
});

/** The longest name of a test in a report, and the longest first line of what it said. */
export const MAX_RED_CHARS = 500;
/** One test as it ran; a table's rows are one each. */
export interface RedResult {
  name: string;
  /** Where it starts in its file, by which the app knows it; in Go the name says it. */
  line?: number | undefined;
  state: 'pass' | 'fail' | 'skip';
  /** It failed in an expectation, and not for anything else. */
  expected?: true | undefined;
  /** The first line of why it failed. */
  said?: string | undefined;
}
export interface RedRan {
  path: string;
  tests: RedResult[];
  /** The first line of why the file did not load. */
  broken?: string;
}
/** How the tests ran on the old and the new code, and how long that took; `failed`: why they could not. */
export type RedEnd = { ms: number; old: RedRan[]; now: RedRan[] } | { failed: string };
