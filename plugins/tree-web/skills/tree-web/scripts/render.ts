/**
 * `tw render <file>.tree.json --repo <name>=<path>[@<ref>]... [--answer q1=b]...`: checks a
 * tree.json and draws it with no session, for work that has no GitLab issue. The checks and the
 * drawing are the session's own (tree.ts). It reads git and the file, and writes nothing.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { commitOf, gitShow } from './checkout';
import { decide, renderAscii, treeSchema, validate, type RepoAt, type Tree } from './tree';
import { mustShape } from './shape';
import { SHORT_SHA } from './wire';

export const RENDER_USAGE =
  'render <file>.tree.json --repo <name>=<path>[@<ref>]... [--answer q1=b]...';

interface At {
  name: string;
  path: string;
  ref: string;
}

/** The tree in `file` with `answers` applied, and each repo's commit it was checked at. */
export function renderTree(
  file: string,
  repos: readonly At[],
  answers: readonly (readonly [question: string, option: string])[],
): { ascii: string; at: string[] } {
  const shas = repos.map(({ name, path, ref }) => {
    const sha = commitOf(path, ref);
    if (!sha) throw new Error(`${name}: no commit ${ref} in ${path}`);
    return { name, path, sha };
  });
  const at: Record<string, RepoAt> = Object.fromEntries(
    shas.map(({ name, path, sha }) => [name, { sha, gitShow: (f) => gitShow(path, sha, f) }]),
  );
  let input: unknown;
  try {
    input = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`${basename(file)} is not JSON: ${String(err)}`, { cause: err });
  }
  const check = (tree: unknown): Tree => {
    const v = validate(tree, at);
    if (!v.ok) throw new Error(v.problems.join('\n'));
    return v.tree;
  };
  const drawn = check(input);
  // As a session's decide does: the answers change the tree as written, which is then checked again.
  const tree = answers.length
    ? check(
        answers.reduce(
          (t, [q, option]) => decide(t, q, option),
          mustShape(file, input, treeSchema),
        ),
      )
    : drawn;
  return {
    ascii: renderAscii(tree),
    at: shas.map((x) => `${x.name} @ ${x.sha.slice(0, SHORT_SHA)}`),
  };
}
