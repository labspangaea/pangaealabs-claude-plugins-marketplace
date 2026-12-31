# `tw forget <s>`

Deletes a closed session's folder, `<root>/<s>`, once the store has it. Its saves
stay in the store and its index; `tw resume <s>` brings it back, open, as on another machine. The
session's repos, with their commits and files not committed, are not touched.

The closed sessions and their sizes, when the user asks for space and names none:
`grep -l '"closed":' <root>/*/session.json | xargs -n1 dirname | xargs du -sh`

**What doesn't come back the same**, to tell the user before you run it:

- **Files no save holds** go for good: the raw `runs/.<id>.worker.log` an older version kept of a detached run (its log pane is
  in the save), the guard's records (a held message's text among them), a dot file such as
  `.DS_Store`. `gone` lists them, after the fact.
- **Texts the guard holds on the way back.** A resume checks every text again, with the judge on
  (`guard.md`), also what this machine wrote itself, and may hold some, mostly the user's own chat
  lines. They come back as markers. The user can still read them in the store (the save's
  `chat.md`), and on the page from the resume's guard record.

- **A step whose command was redacted** comes back so, and won't run until `tw step add` sets it.

It compares every file here with the store's remote. All there as they are: the folder is deleted at
once. An "unchanged" save the store lost files of is saved again first. Only a redacted copy there: it
refuses, and `--redacted` (after the user's yes) sets the folder aside under `<root>/.aside/` for 30
days; the next forget or resume after that removes it, `remove` does it now.

**It refuses**, exit 1 with `<s> stays on this machine: <why>`, and removes nothing:

| `<why>` | The way on |
|---|---|
| `it is open, …` | the user closes it on the page (^B s, then `x` on its row) |
| `run <id> (<step>) is still running` | `tw wait <s> <id>`, then again |
| `approval <id> still waits (…)` | the user answers it, on the page or in the terminal; `tw ask --cancel` only once they did |
| `its save failed at <step>: <note>` | the note, as for a ✗ `tw save` (no store set, a push refused, the guard down) |
| `the guard held <files> in its save, so only this machine has it whole` | the user decides: the session stays, or they deal with the file themselves. Its save went through, with a marker for the file |
| `the store has only a redacted copy of <files> …` | name them to the user; `--redacted` on their yes |
| `it changed while it was being saved …` | run it again |
| `no save holds <files>: move what you need first` | files anywhere in the folder that are no session's (a dot file aside): the user moves or deletes them |

The first three are checked before the save, so those write nothing at all.

A `tw forget` that is stopped (^C, a kill) removes nothing any more; its save may still go to the store. Without
exactly one session it is exit 2.
