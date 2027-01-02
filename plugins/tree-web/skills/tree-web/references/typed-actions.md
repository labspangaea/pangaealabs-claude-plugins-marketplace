# Asking for an approval, and typed actions

Contents: [`tw ask`](#tw-ask) · [`actions.json`](#actionsjson) · [`tw do`](#tw-do)

## `tw ask`

- **It waits for the answer**, so run it in the background. Exit 0 only on approve. The title and the detail
  (at most 16 KB) pass the guard.
- **`--do actions.json`** asks for typed actions: code pins the commits and texts and adds the list to the
  detail, the passkey signs both, and `next` is then the whole `tw do` command. Leave `--action` out.
  A push is asked only this way: `--action push` is refused.
- **`--action <what> --pin <n>.<pane>`** is for the rest, such as creating an issue. A pin (md panes only)
  copies the pane once to `<root>/<s>/asks/<id>/`; the approval counts only while every copy is
  unchanged. Post the files in `pins`, nothing else.
- **`invalid`** also when the title, detail, action, expiry or pins changed since it was asked.
- **A paired phone** can approve with its own passkey (`device` in the answer), but only one set up before
  the ask: a phone paired meanwhile approves the next one.
- **`--again <s> <ask-id>`** asks an expired approval once more, the same in every part. Exit 1, with what
  changed, when an action would be planned otherwise, or a pinned pane or a repo's commit has moved: then ask
  anew. Exit 1 too while the same text waits already. The page's Ask again sends the event with this command.
- **`--cancel <s> <ask-id>`**: the user answered in the terminal. The card says so, and the waiting
  `tw ask` ends with `cancelled`.

## `actions.json`

`actions.json` is a list, carried out in its order. Any other verb or field is refused, and creating an
issue is none of them yet: ask for that with `--action other`. A push is one commit to one branch. A
merge, a forced push, a deletion and a push to a default or protected branch are the user's own to do:
`tw ask` refuses them, and `tw do` asks the host about the branch again right before the push. When the
host doesn't say (no login, offline), the push is refused too.

```json
[
  { "do": "push", "repo": "backend", "branch": "fix/21" },
  { "do": "open", "repo": "backend", "branch": "fix/21", "into": "main", "title": "Fix totals", "pin": "4.mr-backend" },
  { "do": "comment", "repo": "backend", "issue": 21, "pin": "4.note" },
  { "do": "edit", "repo": "backend", "issue": 21, "pin": "4.issue-text" },
  { "do": "close", "repo": "backend", "issue": 21 }
]
```

**`push` and `open` need `tw red`** (`runs.md`, "What `tw red` checks") of the same content, compared with the
branch the request goes into. The request shows its result. Refused (exit 1), with the next command in the
message, when:

- it was not checked, or the commit or the base changed since: a `reason` doesn't help, run `tw red`. A commit
  with only its message changed stays checked.
- the result is bad, or there is no new test: put it right, or add `"reason": "<one line, at most 500
  characters>"` to the action, such as `"clean-up, no new behaviour"`. The user reads and signs it with the rest.
- the user said no to a changed older test: no reason helps. Put the test back, or run `tw red` to ask again.

`--action mr` with a draft pinned needs it too, and has no place for a `reason`.

Without `tw red` go a commit of only texts and images, and a repo without tests of Bun, Vitest, Jest or Go:
the request says that nothing was proven.

`push` and `open` take the checkout's HEAD, or `commit`; `comment` takes `issue` or `request`. Before
each action code checks the signature and the pinned copies again, that the repo is still the
approved project, for `open` that the branch on the host is at the approved commit, and for `edit`
that nobody changed the issue's text since you asked. After it, it reads the result back. A push
refused for its login changes nothing and says which project it needs, how git went there and who is
logged in. A text with a line GitLab would obey (`/close`, `/merge`) is not asked. A push takes no
tags, submodules or push options along from the git settings, and `origin` must push to one address.

## `tw do`

It carries out exactly what the approval signed, in order, each once. It stops at the first that fails
(exit 1, `failed`), and goes on there when run again; exit 3 while another `tw do` works on it. With images
in a pinned MR text, add `--uploads uploads.json`.

Claude Code's permission rules see only the command line, so `tw do` must be given the actions in
words, all of them, in the approved order. `next` in the answer of `tw ask` (and of `tw watch`) is
the whole command:

```
tw do be-21 <ask-id> push github.com/acme/shop fix/21 comment github.com/acme/shop issue 21
```

| action | words |
| --- | --- |
| `push`, `open` | `push <project> <branch>`, `open <project> <branch>` (the branch it comes from) |
| `comment` | `comment <project> issue <n>` or `comment <project> request <n>` |
| `close`, `edit` | `close <project> issue <n>`, `edit <project> issue <n>` |

`<project>` is the repo's web address without `https://`, not its name in the session. Only a branch
name with characters a shell reads is quoted.

Another command than the approved one is exit 2, with the right one printed and nothing done. To keep
Claude from pushing or commenting this way at all: `commands.md`, "Permission rules for `tw do`".
