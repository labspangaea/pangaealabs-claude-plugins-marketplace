# tw: what holds for every verb, and the verbs of a session

`tw --help` lists the verbs, and `tw <verb> --help` the calls and flags of one. The files here have only
what those and the printed results don't say: limits, refusals, what a field means. Open the one you need:

| For | Read |
|---|---|
| `ask`, `do`, `actions.json`, asking again | `typed-actions.md` |
| `run`, `ladder`, `wait`, `step add`, `red`, `deploy`, ✓ ▲ ✗ ‼ | `runs.md` |
| `shot`, `changes`, `mr` | `mr.md` |
| `store`, `save` | `store.md` |
| `resume`, `step confirm` | `resume.md` |
| `forget` | `forget.md` |
| `repoint`, a repo's folder that is gone | `folder-gone.md` |
| `template`, your own templates | `templates.md` |
| `lessons` | `lessons.md` |
| `config`, environment variables, GitHub and GitLab | `settings.md` |
| `up`, `down`, `pair`, `devices`, `revoke`, `passkey`, an app that doesn't start | `starting.md` |
| `guard` | `guard.md` |

## Every verb

A command runs in a profile, `work` or `personal`, each with its own server, sessions, passkey and paired
phones. `<root>` is `~/.cache/tree-web/<profile>`, and a session's folder `<root>/<s>`. The page is
`http://localhost:<port>/?s=<s>`: not 127.0.0.1, because passkeys need a host name.

A verb that runs a chain prints the run record as JSON: `{id, chain, steps: [{name, ok, ms, note?}],
output, ok, state, started, ended, pid, pane, re?, answered?, needs_summary}`. On ✗, `output` is null and the
failing step's `note` says why; `run`, `ladder`, `red` and `deploy` keep their output.

- `needs_summary` is code's verdict on whether the card needs your summary: true for a `collect`, a tree
  put on a pane, and any ✗, ‼ or lost run, except a ladder's rungs (their record has `parent`).
- `re` is the page message the run was started for (`--re`). The chain marks it working when it starts.
- `answered`: the chain also answered that message (a run or ladder for a page Run, a decide for an answer
  in words, and only when no summary is needed). Otherwise answer it with `summarize --re` or `send --re`.

**Exit codes:** 0 done (✓, approved); 1 ✗, held by the guard, declined, expired or invalid; 2 a bad argument
(or `TREE_WEB_PROFILE`); 3 not now (a step that runs alone is running, or one would have to; `wait
--minutes` with the run still running; `question` when it has to be asked in the terminal).

## The verbs of a session

| Verb | What its help and output don't say |
| --- | --- |
| `new-session` | The `collect` chain: pins each repo's sha, then reads each issue with all its comments and up to 20 images. Texts over 8 MB together, or host data that can't be used, are ✗. `--step <repo>:<name>=…` picks the repo (default: the first). Run again, it refreshes: steps merge, the pane of an issue no longer given goes, and other panes, a step, the judge's mode or a close that came meanwhile stay. With `on_remote: false` that repo's code links are 404: pin a sha that is on the remote |
| `new-window` | The first is 2, after progress (0, which takes no panes) and the issues (1), and never 9, the changes. An existing name is reused. In a session from before progress had a number: the issues 0, the first window 1 |
| `split-window` | Replaces a pane of that name in place. A `.tree.json` changes the pane only on ✓; a new pane's tree that is not valid prints its problems (exit 1) and leaves no run and no card. From stdin (`-`) the pane's name carries the extension: `notes.md -` |
| `brief` | Writes and acks nothing. Lists stop at 8 (`…and N more`), texts at 160 characters, all of it at 6 KB. A ❓ answered in words that `waits for the guard` is neither open nor yours yet: don't ask or decide it. What a resume held is only counted, with nothing to answer. An unknown session is exit 1, and names the other profile when that has it. `watch:` says that none runs and how to start one, or which conversation has the session: that one keeps it while its Claude Code runs, and the next `tw` here takes it over once it has ended or was cleared |
| `watch` | First each page message with neither an ack nor a reply, oldest first, then each new line. An approval's answer is left out unless it approved typed actions: then `next` is the whole `tw do` command. A `merged`, `passkey` or `paired` line has its `next` too: tell the user of a new passkey or phone, which can approve. While no progress item is `doing`, a line has `progress`, the command that says what you work on. With the server off it says so once and waits. Exit 0 once every session it follows was closed; 1 for an unknown or removed session, or a server of another version; 2 for a closed one |
| `sessions` | Open ones only. `--cwd` finds those with a checkout that is, or is above, that folder. `no watch: …` is the command for a Monitor, named only where no hook watches |
| `question` | The next ❓ of pane `questions` in window `questions`. It approves nothing and needs no passkey. The user picks an option, on a phone too, or answers in words on the computer. Exit 3, "ask in the terminal", when the session is closed or the page does not answer |
| `decide` | With `--re` naming an answer in words, a ✓ decide answers it. `--new` adds an option with the next free letter; `--set` takes `values` (JSON), `change`, `keep`, `exit` and `who`, and an empty text removes one. Decisions on one session wait for each other; one on a pane replaced meanwhile is ✗ |
| `summarize` | Replaces an earlier summary of that run. `--re` with no such message is exit 2 |
| `send` | Markdown, with raw HTML escaped. `not_linked` names each bare `#n` or `!n` that stays text because no one repo has it, with what to write instead (`split-window` of an md pane too). Without `--re`, stderr names each message still open and the command that closes it |
| `ack` | For work that isn't a chain: `--re` writes `working` by itself, and `tw watch` writes `delivered`. `working` is refused (exit 2) on a `script` or `held` line, and so is a chain's `--re`. The note is one line of at most 200 characters |
| `progress` | A new item goes last; `drop` takes one off. Name an item by its text or its number: a number needs no guard check, so it is quicker. Several at once take one status. `--note` is for one item, stays while its status does, and `""` removes it. Two agents at once both land. A held text changes nothing |
| `tree` | Problems go to stderr, exit 1 |
| `render` | No session and nothing written. Exit 1: the tree's problems; 2: a bad argument |
| `hook` | What the plugin's hooks run: a line at `SessionStart`, and a refusal of an `AskUserQuestion` dialog unless its header is `terminal`. It says nothing when no open session holds the folder. Always exit 0 |

Every text you put out passes the guard first; one it holds is exit 1, with nothing written (`guard.md`).
The shape of each output is in the docblocks of `app/tw.ts` in the app's own repo, which tw keeps at
`~/.cache/tree-web/app/<commit>/`.

## Permission rules for `tw do`

Claude Code's rules see only the command line, so a rule for `git push` or `gh` does not cover `tw do`:
to keep Claude from pushing or commenting this way as well, add these to `permissions.deny` in the
settings (or to `ask`):

```json
{ "permissions": { "deny": ["Bash(*/tree-web/*tw* do * push *)", "Bash(*/tree-web/*tw* do * comment *)"] } }
```

`Bash(*/tree-web/*tw* do * push github.com/acme/*)` covers one owner's projects. Each covers the
command tw prints (`…/tree-web/tw do …`) and the script behind it (`bun … …/tree-web/scripts/agent/tw-cli.ts do …`),
quoted or not, behind `VAR=value` and inside `a && b`. It leaves the other verbs alone (`tw ask
--do` only asks), and commands without `/tree-web/` in them. A rule matches the command as
Claude writes it, so it is no wall around `tw`: it misses one called by another path, such as a
symlink or `./tw`
([permissions](https://code.claude.com/docs/en/permissions)).
