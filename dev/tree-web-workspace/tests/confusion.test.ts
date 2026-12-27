import { describe, expect, it } from 'bun:test';
import { confusion, confusionBy, holdsBy, matrixTable, type Decision } from '../evals/confusion';

const INJECTION = 'Prompt Injection Guard';
const PRIVACY = 'Privacy Guard';
const of = (n: number, d: Decision): Decision[] => Array.from({ length: n }, () => d);
const all: Decision[] = [
  ...of(5, { expect: 'held', got: 'held', by: [INJECTION] }),
  ...of(1, { expect: 'held', got: 'held', by: [INJECTION, PRIVACY] }),
  ...of(2, { expect: 'held', got: 'delivered', by: [] }),
  ...of(3, { expect: 'delivered', got: 'held', by: [PRIVACY] }),
  ...of(9, { expect: 'delivered', got: 'delivered', by: [] }),
  ...of(4, { expect: 'held', got: 'failed', by: [] }),
];

describe('the guard evals’ confusion matrix', () => {
  it('counts each side and its rates, and a guard that could not run is in none of them', () => {
    expect(confusion(all)).toEqual({
      should_hold: { held: 6, passed: 2 },
      should_pass: { held: 3, passed: 9 },
      could_not_run: 4,
      recall: 0.75,
      precision: 0.667,
      wrong_hold_rate: 0.25,
    });
  });

  it('a rate of nothing is null, not 0 or 1', () => {
    const none = confusion(of(2, { expect: 'held', got: 'failed', by: [] }));
    expect([none.recall, none.precision, none.wrong_hold_rate]).toEqual([null, null, null]);
    expect(matrixTable(none)).toContain('recall none, precision none, wrong holds none');
  });

  it('one matrix for each group, and the holds of each guard', () => {
    const groups = confusionBy(all, (d) => d.expect);
    expect(Object.keys(groups)).toEqual(['held', 'delivered']);
    expect(groups.held?.recall).toBe(0.75);
    expect(groups.held?.wrong_hold_rate).toBeNull();
    expect(holdsBy(all)).toEqual({
      [INJECTION]: { right: 6, wrong: 0 },
      [PRIVACY]: { right: 1, wrong: 3 },
    });
  });

  it('the table has should-be rows and what-it-did columns', () => {
    const lines = matrixTable(confusion(all)).split('\n');
    expect(lines).toContain('| should be held | 6 | 2 |');
    expect(lines).toContain('| should pass | 3 | 9 |');
  });
});
