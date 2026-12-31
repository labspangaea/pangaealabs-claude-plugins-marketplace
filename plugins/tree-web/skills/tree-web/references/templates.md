# Session templates

`tw template` lists them, `tw template <name>` prints one in full. A broken file of your own is exit 1 and
named; an unknown name is exit 2.

A template is the usual route of one kind of work: its windows in order, and for each the usual panes,
what happens there, what the user decides, the skills to use and an example to open first. Shipped, in
the app's `app/templates/`: `issue`, `rca`, `review`, `architecture`, `document`, `skill`, `release`.

- **A session starts with one** by `new-session … --template <name>`; `session.json` keeps the name. The
  progress list then begins with the route, an item per window (`plan: what changes, …`), the first one
  `doing`. No window is made: each appears with its first pane, as ever.
- **What comes next** is code's: the windows whose item is `doing`, and the first one not done, not
  dropped and not there yet. `new-session` prints them on stderr, and so does `progress … done` (or
  `drop`) when the next one changed; `brief` has them under `template <name>:`, and its last line says
  how to go on when nothing else waits. Drop the item of a window this work doesn't need.
- **Another template:** run `new-session` again with it. What is left of the old route goes, items that
  are done and your own stay. Without `--template` the session keeps the one it has.
- **A skill that isn't installed** is no error: go on without it.
- **A save** carries the name and the list, not the file. On a machine without that template the brief
  says so, and the work goes on by the list.

**A profile's own** are in `<root>/templates/<name>.json` and need no code; the example's path is
relative to that folder, or absolute. One of a shipped name takes its place. Either a whole one:

```json
{
  "about": "answer a customer's complaint",
  "rules": ["never promise a date"],
  "windows": [
    {
      "name": "facts",
      "does": "what happened to the order, each fact with its source",
      "panes": ["timeline"],
      "decide": "who pays for the parcel",
      "skills": ["request-flow-tree"],
      "examples": ["examples/facts.md"]
    }
  ]
}
```

(`rules`, `decide`, `skills` and `examples` may be left out), or one that extends a shipped one, by its
windows' names: `rules`, `panes` and `skills` are added, every other field replaces the shipped one.

```json
{ "extends": "rca", "windows": [{ "name": "evidence", "skills": ["our-log-search"] }] }
```

Every read checks the whole file, and a mistake in it stops the command with the file's name and what is
wrong. In a session that already has the template, `brief` says it in place of the route and goes on.
