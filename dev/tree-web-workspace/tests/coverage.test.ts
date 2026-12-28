import { describe, expect, it } from 'bun:test';
import { compare, parseLcov, percentsOf, sources } from '../scripts/coverage';

const ROOT = '/repo';
const SKILL = '/repo/.claude/skills/tree-web';
/** bun's lcov: FNF/FNH totals, no FN/FNDA records; b.ts as an lcov without LF/LH or FNF/FNH. */
const LCOV = [
  'TN:',
  'SF:.claude/skills/tree-web/scripts/a.ts',
  'FNF:4',
  'FNH:3',
  'DA:1,5',
  'DA:2,0',
  'DA:3,1',
  'LF:3',
  'LH:2',
  'end_of_record',
  'TN:',
  'SF:.claude/skills/tree-web/scripts/a.test.ts',
  'LF:1',
  'LH:1',
  'end_of_record',
  'TN:',
  'SF:node_modules/joi/lib/index.js',
  'LF:10',
  'LH:1',
  'end_of_record',
  'TN:',
  'SF:.claude/skills/tree-web/node_modules/x/index.js',
  'LF:10',
  'LH:1',
  'end_of_record',
  'TN:',
  'SF:.claude/skills/tree-web/scripts/b.ts',
  'DA:1,1',
  'DA:2,0',
  'DA:3,0',
  'end_of_record',
  '',
].join('\n');

describe('coverage: the lcov against the baseline', () => {
  it('reads each source file, not tests or node_modules, as line % and function % rounded down to 0.1', () => {
    expect(percentsOf(sources(parseLcov(LCOV), ROOT, SKILL))).toEqual({
      'scripts/a.ts': { lines: 66.6, functions: 75 },
      'scripts/b.ts': { lines: 33.3 },
    });
  });

  it('passes a drop of up to 0.5 points and a rise; fails a drop of more, in lines or functions', () => {
    const baseline = { 'scripts/a.ts': { lines: 80, functions: 90.3 } };
    expect(compare(baseline, { 'scripts/a.ts': { lines: 79.5, functions: 99 } })).toEqual([]);
    expect(compare(baseline, { 'scripts/a.ts': { lines: 79.4, functions: 89.8 } })).toEqual([
      { file: 'scripts/a.ts', kind: 'dropped', metric: 'lines', baseline: 80, now: 79.4 },
    ]);
    expect(compare(baseline, { 'scripts/a.ts': { lines: 80, functions: 89.7 } })).toEqual([
      { file: 'scripts/a.ts', kind: 'dropped', metric: 'functions', baseline: 90.3, now: 89.7 },
    ]);
  });

  it('fails a file with no baseline entry, and a baseline entry no file is measured for', () => {
    const now = { 'scripts/a.ts': { lines: 100 }, 'scripts/new.ts': { lines: 100 } };
    expect(
      compare({ 'scripts/a.ts': { lines: 100 }, 'scripts/old.ts': { lines: 50 } }, now),
    ).toEqual([
      { file: 'scripts/new.ts', kind: 'new' },
      { file: 'scripts/old.ts', kind: 'gone' },
    ]);
  });
});
