import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EDITING_MS,
  fileState,
  parseUnifiedDiff,
  type FileNow,
  type FileTrack,
} from '../../../plugins/tree-web/skills/tree-web/scripts/diff';

/**
 * diff.ts: `parseUnifiedDiff` on real `git diff` output (captured 25 Nov 2026, plus one live
 * `git diff --no-index`), and every `fileState` transition with the clock passed in. Not in CI
 * (CI checks src/, scripts/ and cmd/; the `./` matters, bun skips dot-folders otherwise):
 *   bun test ./dev/tree-web-workspace/tests/
 */

const SEVERAL_HUNKS = `diff --git a/multi.txt b/multi.txt
index e8823e1..1ae1915 100644
--- a/multi.txt
+++ b/multi.txt
@@ -1,13 +1,12 @@
 1
 2
-3
+three
 4
 5
 6
 7
 8
 9
-10
 11
 12
 13
@@ -22,7 +21,7 @@ export function detailHint
 22
 23
 24
-25
+twenty-five
 26
 27
 28
`;

describe('parseUnifiedDiff', () => {
  it('reads several hunks with their starts, counts, headers and lines', () => {
    const diff = parseUnifiedDiff(SEVERAL_HUNKS);
    expect([diff.add, diff.del]).toEqual([2, 3]);
    expect(
      diff.hunks.map(({ oldStart, oldLines, newStart, newLines, header }) => [
        oldStart,
        oldLines,
        newStart,
        newLines,
        header,
      ]),
    ).toEqual([
      [1, 13, 1, 12, ''],
      [22, 7, 21, 7, 'export function detailHint'],
    ]);
    expect(diff.hunks[0]!.lines.slice(1, 4)).toEqual([
      { kind: ' ', text: '2' },
      { kind: '-', text: '3' },
      { kind: '+', text: 'three' },
    ]);
    expect(diff.hunks[0]!.lines).toHaveLength(14);
    expect(diff.hunks[1]!.lines).toHaveLength(8);
  });

  it('a new file (new file mode, from /dev/null)', () => {
    const diff = parseUnifiedDiff(`diff --git a/new.txt b/new.txt
new file mode 100644
index 0000000..9d8f9d4
--- /dev/null
+++ b/new.txt
@@ -0,0 +1,2 @@
+fresh
+file
`);
    expect(diff).toEqual({
      add: 2,
      del: 0,
      hunks: [
        {
          oldStart: 0,
          oldLines: 0,
          newStart: 1,
          newLines: 2,
          header: '',
          lines: [
            { kind: '+', text: 'fresh' },
            { kind: '+', text: 'file' },
          ],
        },
      ],
    });
  });

  it('a deleted file (deleted file mode, to /dev/null)', () => {
    const diff = parseUnifiedDiff(`diff --git a/old.txt b/old.txt
deleted file mode 100644
index d3bc718..0000000
--- a/old.txt
+++ /dev/null
@@ -1,2 +0,0 @@
-gone
-bye
`);
    expect([diff.add, diff.del, diff.hunks[0]!.oldLines, diff.hunks[0]!.newLines]).toEqual([
      0, 2, 2, 0,
    ]);
    expect(diff.hunks[0]!.lines.map((l) => l.text)).toEqual(['gone', 'bye']);
  });

  it('skips "\\ No newline at end of file"', () => {
    const diff = parseUnifiedDiff(`diff --git a/nonl.txt b/nonl.txt
index 0a207c0..33d5d3b 100644
--- a/nonl.txt
+++ b/nonl.txt
@@ -1,2 +1,2 @@
 a
-b
\\ No newline at end of file
+B
\\ No newline at end of file
`);
    expect(diff.hunks[0]!.lines).toEqual([
      { kind: ' ', text: 'a' },
      { kind: '-', text: 'b' },
      { kind: '+', text: 'B' },
    ]);
  });

  it('a one-line hunk header leaves out the count of 1', () => {
    const diff = parseUnifiedDiff('--- /dev/null\n+++ b/one.txt\n@@ -0,0 +1 @@\n+x\n');
    expect(diff.hunks[0]).toMatchObject({ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1 });
    expect(diff.add).toBe(1);
  });

  it('reads no further than the counts: a next file header is not a change', () => {
    const two = `${SEVERAL_HUNKS}diff --git a/z.txt b/z.txt\n--- a/z.txt\n+++ b/z.txt\n`;
    expect([parseUnifiedDiff(two).add, parseUnifiedDiff(two).del]).toEqual([2, 3]);
  });

  it('empty input is an empty diff', () => {
    expect(parseUnifiedDiff('')).toEqual({ add: 0, del: 0, hunks: [] });
  });

  it('reads a live `git diff --no-index /dev/null <file>` (an untracked file)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tree-web-diff-'));
    try {
      writeFileSync(join(dir, 'untracked.txt'), 'only\none line here\n');
      const p = Bun.spawnSync(
        ['git', 'diff', '--no-color', '--no-index', '-U3', '/dev/null', 'untracked.txt'],
        {
          cwd: dir,
          stdout: 'pipe',
        },
      );
      expect(p.exitCode).toBe(1); // --no-index exits 1 when the files differ
      const diff = parseUnifiedDiff(p.stdout.toString());
      expect([diff.add, diff.del, diff.hunks.length]).toEqual([2, 0, 1]);
      expect(diff.hunks[0]!.lines.map((l) => l.text)).toEqual(['only', 'one line here']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('fileState', () => {
  const A = 'aaaaaaa';
  const B = 'bbbbbbb';
  const T = 1_000_000;
  const now = (at: number, more: Partial<FileNow> = {}): FileNow => ({
    at,
    lastWrite: T,
    head: A,
    empty: false,
    ...more,
  });
  /** Feeds the observations in order, as the server does, and returns each state. */
  const run = (...seen: FileNow[]) => {
    let track: FileTrack | null = null;
    return seen.map((s) => (track = fileState(track, s)).state);
  };

  it('editing while the last write is under 3 s old, even when the diff is empty', () => {
    expect(fileState(null, now(T + EDITING_MS - 1)).state).toBe('editing');
    expect(fileState(null, now(T + 10, { empty: true })).state).toBe('editing');
  });

  it('editing → changed once quiet for 3 s (3000 ms exactly is no longer editing) → committed when HEAD moves and the diff empties', () => {
    expect(run(now(T + 100), now(T + EDITING_MS), now(T + 9000, { head: B, empty: true }))).toEqual(
      ['editing', 'changed', 'committed'],
    );
  });

  it('committed also when the commit lands while the file is still editing', () => {
    expect(
      run(
        now(T + 100),
        now(T + 2000, { head: B, empty: true }),
        now(T + 3500, { head: B, empty: true }),
      ),
    ).toEqual(['editing', 'editing', 'committed']);
  });

  it('reverted: the diff is empty and HEAD did not move', () => {
    // `git checkout -- <file>` writes the file at T + 5000; seen 4 s later.
    expect(
      run(now(T + 100), now(T + 4000), now(T + 9000, { empty: true, lastWrite: T + 5000 })),
    ).toEqual(['editing', 'changed', 'reverted']);
  });

  it('committed and reverted stay until the file changes again; a new write is editing again', () => {
    const committed: FileTrack = { state: 'committed', head: A };
    expect(fileState(committed, now(T + 9000, { head: 'c'.repeat(7), empty: true })).state).toBe(
      'committed',
    );
    const reverted: FileTrack = { state: 'reverted', head: A };
    expect(fileState(reverted, now(T + 9000, { head: B, empty: true })).state).toBe('reverted');
    expect(fileState(committed, now(T + 9000, { lastWrite: T + 8999 })).state).toBe('editing');
  });

  it('a file reverted while editing stays reverted when a commit of another file lands before it settles', () => {
    // Written at T, written back to HEAD's content at T + 1000, another file committed at T + 2000.
    const back = { empty: true, lastWrite: T + 1000 };
    expect(
      run(
        now(T + 100),
        now(T + 1300, back),
        now(T + 2300, { ...back, head: B }),
        now(T + 4100, { ...back, head: B }),
      ),
    ).toEqual(['editing', 'editing', 'editing', 'reverted']);
  });

  it('HEAD is measured from when the file last had a diff to the first look that finds it empty', () => {
    expect(
      fileState({ state: 'changed', head: A }, now(T + 9000, { head: B, empty: true })),
    ).toEqual({ state: 'committed', head: A, emptyHead: B });
    expect(
      fileState({ state: 'committed', head: A }, now(T + 9000, { head: B, lastWrite: T + 8999 })),
    ).toEqual({ state: 'editing', head: B });
  });

  it('a first look with an empty diff and no recent write is reverted', () => {
    expect(fileState(null, now(T + 9000, { empty: true }))).toEqual({
      state: 'reverted',
      head: A,
      emptyHead: A,
    });
  });
});
