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
nothing where no session is open, the page is down or `bun` is missing. The `npx` install has no such
hooks; there the skill's text asks the agent to do it.

In Claude Code more hooks tell the page what runs, for the line under its windows, and wake Claude when
you write there. Only a sentence on each step leaves them, never the command or its output. They start with
the first `tw` command that names a session, cost no tokens and start nothing in a conversation without one.
The `npx` install has them too, except for what a helper does in detail.

`tw` is a file in the `tree-web` skill's folder and runs from any folder. `tw --help` lists what it can
do, `tw <verb> --help` how.

## How it works

Two parts: this plugin, which your agent uses, and [the app](https://github.com/labspangaea/tree-web-app)
with the page, which you use.

```
 +---------------------------+            +----------------------------------+
 | YOU                       |            | YOUR AGENT  (Claude Code, ...)   |
 | browser, or paired phone  |            | prepares input, explains output  |
 +-------------+-------------+            +----------------+-----------------+
               |                                           | tree.json, step
               |                                           | names, issue refs
               |                                           v
               |                          +----------------------------------+
               |                          | PLUGIN  tree-web                 |
               |                          |   skills  what the agent does    |
               |                          |   hooks   questions go to page   |
               | read, choose,            |   tw      the command:           |
               | approve with             |     collect  run  ladder  deploy |
               | a passkey                |     shot  mr  do  watch          |
               |                          +------+--------------------+------+
               |                                 |                    |
               | http, localhost                 | http, 127.0.0.1    | sh, git,
               | https for a phone               | signed, versioned  | gh, glab
               v                                 v                    v
 +---------------------------------------------------------+  +--------------+
 | APP  tree-web-app                                       |  | YOUR REPOS   |
 |   page       sessions, windows, panes, chat, bell       |<-| GITHUB       |
 |   trees      check, draw, apply your decision           |  | GITLAB       |
 |   approvals  what may be pushed or posted               |  | DEV SERVER   |
 |   store      save, resume, forget                       |  +--------------+
 |   guard      every text: secrets, rules, then a judge   |
 +---------+-----------------------+----------------+------+
           |                       |                |
           v                       v                v
 +-------------------+  +-------------------+  +-------------------+
 | SESSION FILES     |  | STORE             |  | gitleaks          |
 | ~/.cache/tree-web |  | a private git     |  | claude -p, the    |
 |  /work, /personal |  | repo of yours     |  | only model asked  |
 +-------------------+  +-------------------+  +-------------------+
```

What happens between the agent's input and the output is code, the same way every time. The agent
prepares the input and says what the output means.

```
 INPUT                     CHAIN: code only, no model          OUTPUT
 issue refs, repos   --->  collect  read, guard, pin      ---> issue panes
 tree.json           --->  tree     check, draw           ---> tree, or errors
 your choice         --->  decide   apply, draw again     ---> changed lines
 step names          --->  run      run, read the log     ---> result, failures
                           ladder   the same, in order
 merged commit       --->  deploy   wait for dev          ---> live, or not
 session             --->  save     write markdown, push  ---> link in the store
```

The guard is the one place that asks a model: whether a text is safe. It can hold a text back, but never
picks the next step.

## What it needs

| Tool | For |
|---|---|
| `bun` | everything |
| `git` | the code of each repo, and [the app itself](https://github.com/labspangaea/tree-web-app): `tw` fetches it once from GitHub, at the version the plugin names, into `~/.cache/tree-web/app/` |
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
([how](skills/tree-web/references/templates.md#session-templates)).

## Platforms

- **macOS:** tested.
- **Linux and WSL:** not tested. The browser may offer no passkey there: then approve in the terminal.
- **Native Windows:** not supported, because tree-web needs `sh` and `ps`. Use WSL.

---

© [Pangaea Digital Labs](https://www.pangaea.id/)
