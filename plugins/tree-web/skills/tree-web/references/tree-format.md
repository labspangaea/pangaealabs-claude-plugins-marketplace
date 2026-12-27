# The `tree.json` format

The types and the schema are in `scripts/tree.ts`; a full example is `example-issue-16.tree.json`,
drawn as `example-issue-16.ascii.txt`. Code checks every field, file and line, and a ✗ names each
problem.

```
Tree  { kind: "ui"|"flow", title, issue: 16, repo: "frontend", nodes: [Node], questions: [Q] }
Node  { id, label, at?, values?: [{ who, now, to? }], change?, keep?, exit?, who?, here?: true,
        ask?: ["q1"], children?: [Node] }
at    { repo?, file, line: "n"|"n-m" }   or   { repo?, file, find: "text on exactly one line" }
Q     { id: "q1", level, text, context?, priority?: "high"|"normal"|"low",
        options: [{ id, label, recommended?: true, apply: [Patch] }], answer? }
Patch { node: "<node id>", set: { values?, change?, keep?, exit?, who? } }      (null deletes a field)
```

- **`at`** takes `line` or `find`, not both. Prefer `find`: it is looked up again at a new commit,
  while a `line` is only checked against the file's length. `file` is relative to the repo's root;
  `repo` defaults to the tree's and must be a session repo.
- **Ids** are lowercase slugs, node ids unique, and text fields one line. A question has at least two
  options and at most one `recommended`; every `ask` and every patch's `node` must exist.
- **Markers:** `values[].to` → `→ [#issue] to`, `change` → `→ [#issue] change`, `keep` → `(unchanged,
  keep)`, `exit` → `⇢ exit`, `here` → `◀── HERE`, `ask` → `❓n`, and `who` as written (`Crew only`).
- **`context`** says in plain words what changes for the reader under each option. The page shows it
  with the question, and the run is ▲ without it.
- **Patches:** give every option those that apply it, so that choosing it resolves the tree without
  you; the decide run lists the lines it changed. A patch replaces each field it sets whole (`values`
  is not merged), so give each ❓ its own node: two that patch one node's `values` overwrite each other.
- **`priority: "high"`** lists a ❓ before the others in the bell (`[high]` in the drawing): the next
  step waits on it. `low` can wait; else leave it out.
- **To change a tree after a decision**, edit the pane's own file,
  `<root>/<s>/<window>/<n>-<pane>.tree.json`, which holds the answers, and put it on the same pane again
  with `split-window`. Your first file would lose them.
- **An answer in words** that no option covers: `tw decide <pane> <q> --new "<label>" --set
  <node>.change="…"`. It adds the option with its patches and picks it.
