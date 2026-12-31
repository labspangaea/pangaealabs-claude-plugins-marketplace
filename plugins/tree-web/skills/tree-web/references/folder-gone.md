# When a repo's folder is gone

A session repo's folder can go: a worktree removed after its merge, or a clone moved. "Gone" is a folder
that is not there or is no git checkout any more. Nothing is remembered, so a folder put back works at
once, in the server too.

**Reading code at the pinned sha** (`split-window` of a tree, `decide`, `tree`, `mr`'s trees, and on
the page a tree, a ❓'s preview and the shas in a text) goes on in another checkout, because the
code at a commit is the same everywhere. It takes the first, by path, that a session of the same
root (so the same profile) has, closed ones too, whose `origin` is the same project and that has
the commit; never a partial clone, which could fetch. It only reads there, and `session.json` stays
as it was. It says where, once per repo:

```
backend: <path> is not there any more, so its code at 4f1c2ab was read in <other path> (session be-45)
```

A repo that no tree cites stops nothing.

**Work in the folder** is refused before it starts, with nothing run and no message acked: `run` and
`ladder` need the repos of their steps, `deploy` those of its `--app`s, `changes` all of the
session's. The same message comes from reading when no checkout has the commit:

```
backend: <path> is not there any more; <other path> (session be-45) has its commit 4f1c2ab. Put the folder back, or point session be-44 at another checkout with this command, which keeps everything else:
TREE_WEB_PROFILE=work <…>/tree-web/tw repoint be-44 backend <other path>
```

- **On the page** the command is a sentence to paste into Claude Code instead ("Point repo backend of
  tree-web session be-21 to <path>"): run `tw repoint` for it.
- **Where it shows:** stderr for `run`, `ladder`, `deploy`, `changes`, `tree` and `mr`; the failing
  step's `note` for `split-window` and `decide`; `tw brief`'s `folder gone:` line.
- **With no checkout known** it says "and no other session of profile work has a checkout of
  <host>/<project> with 4f1c2ab", and the command has `<path to a checkout>` for the person to
  fill in.
- **The command** moves only the repos whose folder is gone. It starts with `TREE_WEB_PROFILE=<p>`,
  or `TREE_WEB_ROOT=<root>` for a root that is no profile's, so it works in any terminal. It needs no
  network.
- **Any checkout with the commit will do for reading.** A step runs on what that checkout has
  checked out: see its branch first, and put the folder back (`git worktree add <path> <branch>`)
  when the step needs the old one.

Before removing a worktree, the open sessions that use it, once per profile: `TREE_WEB_PROFILE=work tw
sessions --cwd <its path>`, then the same with `personal`. A session whose checkout is a folder above it
is listed too: `tw brief <s>` names each path. Closed sessions are not listed, and need nothing: their
trees are read in another checkout. Point each open one at another checkout first, or the user closes it
on the page.

**`tw repoint`** takes a checkout of the same project that has the pinned commit; else it is exit 1 with what
to do, and nothing changes. Steps, trees, answers and the pinned commit stay.
