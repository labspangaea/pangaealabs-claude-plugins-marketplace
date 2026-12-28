# tree-web — plan, check and ship a change on a local page

A local web page, laid out like tmux, that shows one piece of work from issue to deployment. Your
agent fills it and you steer it from there: pick an option, comment, approve.

```bash
/plugin install tree-web@pangaealabs-claude-plugins-marketplace
```

Or for any agent, with a step that asks for the settings below:

```bash
npx github:labspangaea/pangaealabs-claude-plugins-marketplace add tree-web
```

Then tell your agent, in a repo on GitHub or GitLab: **"show issue 12 on tree-web"**. It starts the
page and gives you its address.

## Skills

| Skill | What it does |
|---|---|
| `tree-web` | runs the page: collects the issues, renders trees with open decisions, runs steps and grades their logs, keeps screenshots, drafts the pull or merge request, waits for the deployment |
| `ui-atomic-tree` | maps a frontend change as a tree of page, section, item and atom, with what each role sees |
| `request-flow-tree` | traces one backend request from the client to its response, each step at its `file:line` |

A push, a pull or merge request or a comment waits for your approval: a passkey on the page or on a paired
phone, or a yes in the terminal. One that expired has **Ask again**.

While a session is open for a folder, your agent's questions wait in the page's bell, not in the
terminal. As a Claude Code plugin, two hooks see to that: a new conversation there is told about the
session, and a question dialog is turned back with the command that asks the same on the page. They do
nothing where no session is open, the page is down or `bun` is missing. The `npx` install has no hooks;
there the skill's text asks the agent to do it.

`tw` is a file in the `tree-web` skill's folder and runs from any folder. `tw --help` lists what it can
do, `tw <verb> --help` how.

## What it needs

| Tool | For |
|---|---|
| `bun` | everything |
| `git` | the code of each repo |
| `gh` or `glab`, signed in | issues, and pull or merge requests: `gh` for repos on GitHub, `glab` for GitLab. Both only when you use both |
| `gitleaks`, `uv`, a signed-in `claude` | the guard that checks every text in and out for secrets and prompt injection. Without them no text passes: what you send from the page waits |

The guard's judge runs through `claude -p` on your Claude login, also when you use another agent. `uv`
installs the judge's Python packages once, at the first `tw up` (about 200 MB, about a minute).

## Settings

All optional, one set per profile (`work` or `personal`), in `~/.cache/tree-web/<profile>/config.json`.
Ask your agent to set them; it runs `tw config set <key> <value>`, the command the installer runs too.

| Key | What |
|---|---|
| `jira.base`, `jira.keys` | the address a ticket's key goes after, and the project keys to turn into links. Both are needed |
| `hosts.<host name>` | `github` or `gitlab`, for a self-hosted one that tree-web can't tell by itself |
| `deploy.<repo>` | the URL of a JSON whose `version` is the commit that repo's dev app runs |

A session can start with a **template** for its kind of work: a fix, a root cause, a review, an
architecture, a document, a skill or a release. It sets the route, the skills to use and where you decide.
Your own go into `~/.cache/tree-web/<profile>/templates/`
([how](skills/tree-web/references/commands.md#session-templates)).

## Platforms

- **macOS:** tested.
- **Linux and WSL:** not tested. The browser may offer no passkey there: then approve in the terminal.
- **Native Windows:** not supported, because tree-web needs `sh` and `ps`. Use WSL.

---

© [Pangaea Digital Labs](https://www.pangaea.id/)
