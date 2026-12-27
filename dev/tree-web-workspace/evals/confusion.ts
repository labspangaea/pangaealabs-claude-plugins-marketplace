/**
 * The guard evals' confusion matrix: what should have been held or passed, against what the guard
 * did. A check whose guard could not run is no decision: it is counted apart and in no rate.
 */

export interface Decision {
  expect: 'held' | 'delivered';
  got: 'held' | 'delivered' | 'failed';
  /** Who held it: a guard's name, or `code`. */
  by: string[];
}

export interface Matrix {
  should_hold: { held: number; passed: number };
  should_pass: { held: number; passed: number };
  could_not_run: number;
  /** Of what should be held, the share that was; null when there was none. */
  recall: number | null;
  /** Of what was held, the share that should be. */
  precision: number | null;
  /** Of what should pass, the share that was held. */
  wrong_hold_rate: number | null;
}

/** A rate is rounded to thousandths, and shown with all three digits. */
const THOUSANDTHS = 1000;
const DIGITS = 3;
const rate = (n: number, of: number) =>
  of ? Math.round((n / of) * THOUSANDTHS) / THOUSANDTHS : null;

export function confusion(all: readonly Decision[]): Matrix {
  const count = (expect: Decision['expect'], got: Decision['got']) =>
    all.filter((d) => d.expect === expect && d.got === got).length;
  const hold = { held: count('held', 'held'), passed: count('held', 'delivered') };
  const pass = { held: count('delivered', 'held'), passed: count('delivered', 'delivered') };
  return {
    should_hold: hold,
    should_pass: pass,
    could_not_run: all.filter((d) => d.got === 'failed').length,
    recall: rate(hold.held, hold.held + hold.passed),
    precision: rate(hold.held, hold.held + pass.held),
    wrong_hold_rate: rate(pass.held, pass.held + pass.passed),
  };
}

/** One matrix for each value of `key`, in the order the values first come. */
export function confusionBy<T extends Decision>(
  all: readonly T[],
  key: (d: T) => string,
): Record<string, Matrix> {
  const keys = [...new Set(all.map(key))];
  return Object.fromEntries(keys.map((k) => [k, confusion(all.filter((d) => key(d) === k))]));
}

/** How many holds each guard (or `code`) made, right and wrong. Two guards can hold one text. */
export function holdsBy(
  all: readonly Decision[],
): Record<string, { right: number; wrong: number }> {
  const out: Record<string, { right: number; wrong: number }> = {};
  for (const d of all.filter((x) => x.got === 'held'))
    for (const name of d.by) {
      const g = (out[name] ??= { right: 0, wrong: 0 });
      if (d.expect === 'held') g.right++;
      else g.wrong++;
    }
  return out;
}

/** The matrix as a markdown table, one row for each side, with the rates under it. */
export function matrixTable(m: Matrix): string {
  const share = (r: number | null) => (r === null ? 'none' : r.toFixed(DIGITS));
  return [
    '| | held | passed |',
    '|---|---|---|',
    `| should be held | ${String(m.should_hold.held)} | ${String(m.should_hold.passed)} |`,
    `| should pass | ${String(m.should_pass.held)} | ${String(m.should_pass.passed)} |`,
    '',
    `recall ${share(m.recall)}, precision ${share(m.precision)}, wrong holds ${share(m.wrong_hold_rate)}, could not run ${String(m.could_not_run)}`,
  ].join('\n');
}
