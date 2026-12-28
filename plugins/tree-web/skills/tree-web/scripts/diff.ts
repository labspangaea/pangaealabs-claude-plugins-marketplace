/**
 * The `changes` chain's pure core: `parseUnifiedDiff` reads one file's `git diff` into hunks, and
 * `fileState` decides a changed file's state from timestamps and HEAD passed in, so it needs no
 * clock. The states follow the plan's table:
 *
 * | state     | rule                                                                     |
 * |-----------|--------------------------------------------------------------------------|
 * | editing   | the last write landed less than `EDITING_MS` (3 s) ago                   |
 * | changed   | quiet for 3 s, and the file's diff is not empty                          |
 * | committed | the diff turned empty after HEAD moved (since the file last had a diff)  |
 * | reverted  | the diff turned empty while HEAD stayed                                  |
 *
 * Committed or reverted is decided at the first look that finds the diff empty (`emptyHead`), not
 * when the file settles: a file reverted while still `editing` stays reverted when another file's
 * commit lands before it settles.
 *
 *   const diff = parseUnifiedDiff(text); // git diff --no-color -U3 HEAD -- <file>
 *   track = fileState(track, { at: Date.now(), lastWrite, head, empty: diff.hunks.length === 0 });
 *   // keep `track` and pass it back next time; re-run 3 s after the last write to leave `editing`
 */

interface DiffLine {
  kind: ' ' | '+' | '-';
  text: string;
}

export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** The text after the second `@@` (git's function context), often empty. */
  header: string;
  lines: DiffLine[];
}

export interface ParsedDiff {
  add: number;
  del: number;
  hunks: Hunk[];
}

/** `@@ -436,9 +436,7 @@ export function detailHint`; a count of 1 may be left out (`@@ -0,0 +1 @@`). */
const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;
/** `\ No newline at end of file` follows the line it is about. */
const NO_NEWLINE = '\\';

/**
 * One file's unified diff, as `git diff` prints it, including `new file mode`, `deleted file mode`
 * and `git diff --no-index /dev/null <file>`. File headers are skipped, each hunk is read for
 * exactly the line counts its header gives, and empty input gives no hunks.
 */
export function parseUnifiedDiff(text: string): ParsedDiff {
  const diff: ParsedDiff = { add: 0, del: 0, hunks: [] };
  let hunk: Hunk | null = null;
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of text.split('\n')) {
    const m = HUNK_HEADER.exec(line);
    if (m) {
      hunk = {
        oldStart: Number(m[1]),
        oldLines: m[2] === undefined ? 1 : Number(m[2]),
        newStart: Number(m[3]),
        newLines: m[4] === undefined ? 1 : Number(m[4]),
        header: m[5] ?? '',
        lines: [],
      };
      oldLeft = hunk.oldLines;
      newLeft = hunk.newLines;
      diff.hunks.push(hunk);
      continue;
    }
    if (!hunk || (oldLeft <= 0 && newLeft <= 0) || line.startsWith(NO_NEWLINE)) continue;
    if (line.startsWith('+')) {
      hunk.lines.push({ kind: '+', text: line.slice(1) });
      diff.add++;
      newLeft--;
    } else if (line.startsWith('-')) {
      hunk.lines.push({ kind: '-', text: line.slice(1) });
      diff.del++;
      oldLeft--;
    } else {
      // Context; an empty line is a context line whose leading space was stripped.
      hunk.lines.push({ kind: ' ', text: line.slice(1) });
      oldLeft--;
      newLeft--;
    }
  }
  return diff;
}

/** A write this recent means the file is still being edited. */
export const EDITING_MS = 3000;

type FileState = 'editing' | 'changed' | 'committed' | 'reverted';

/** What `fileState` returns; pass it back as `prev` next time. */
export interface FileTrack {
  state: FileState;
  /** HEAD when the file last had a diff: what "HEAD moved" is measured against. */
  head: string;
  /** While the diff is empty: HEAD at the first look that found it empty. */
  emptyHead?: string;
}

/** One look at the file. */
export interface FileNow {
  /** The current time, ms since the epoch. */
  at: number;
  /** When the last write to the file landed, ms since the epoch (0 if never seen). */
  lastWrite: number;
  /** HEAD's sha now. */
  head: string;
  /** Whether the file's uncommitted diff (`git diff HEAD -- <file>`) is empty now. */
  empty: boolean;
}

/** The file's next state (table in the module docblock); `prev` is null the first time. */
export function fileState(prev: FileTrack | null, now: FileNow): FileTrack {
  const editing = now.at - now.lastWrite < EDITING_MS;
  if (!now.empty) return { state: editing ? 'editing' : 'changed', head: now.head };
  // The diff is empty: committed or reverted, by where HEAD was when it first turned empty,
  // decided once and kept until the file changes again.
  const head = prev?.head ?? now.head;
  const emptyHead = prev?.emptyHead ?? now.head;
  if (editing) return { state: 'editing', head, emptyHead };
  if (prev?.state === 'committed' || prev?.state === 'reverted')
    return { state: prev.state, head, emptyHead };
  return { state: emptyHead !== head ? 'committed' : 'reverted', head, emptyHead };
}
