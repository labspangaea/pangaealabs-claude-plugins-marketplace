---
name: setup-agentic-workstation
description: >
  Set up a developer's machine for Claude Code and other coding agents, following a principal
  engineer's agentic workflow: WezTerm + tmux + Neovim, one small shared memory file (CLAUDE.md /
  AGENTS.md, ~30 lines), skills instead of bloated memory, fewer global plugins, CLIs over MCP, and
  parallel sessions in git worktrees. Audits read-only first (doctor script, scan of which plugins
  and MCP servers sessions actually call), then fixes one phase at a time with consent and a
  progress board. Use when someone wants to set up, tune or audit their workstation for agents,
  onboard an engineer (incl. WSL) to agentic coding, run several Claude Code sessions in parallel,
  set up WezTerm / tmux / Neovim to work beside agents, asks if CLAUDE.md is too big, or why
  sessions are slow or expensive, or mentions Kun Chen's video or tools (gnhf, no-mistakes). Not for
  two Claude subscriptions on one machine, a single hook or permission, or a project's app stack.
---

# setup-agentic-workstation

Turns a normal dev machine into one built for directing coding agents. The ideas come from Kun
Chen's "L8 Principal's Agentic Engineering Workflow"; this skill keeps his concepts, prefers tools
the user already has, and treats his own tools as optional extras.

Bundled files (paths relative to this skill's directory):

- `scripts/workstation.py`: `doctor` (read-only audit), `usage` (read-only: which plugins and MCP
  servers your sessions actually called, per project, from the last 45 days of transcripts),
  `link-agents-md`, `tmux-conf`, `wezterm-conf`, `nvim-conf`. The fixers are dry runs unless given `--apply`,
  and refuse to overwrite. Stdlib Python 3.
- `assets/tmux.conf`, `assets/wezterm.lua`, `assets/nvim-agent.lua`: starter tmux and WezTerm
  configs, and a Neovim drop-in (reload agent edits, diffview).
- `references/terminal.md`: phase 1 (WezTerm, tmux, Neovim), install commands per platform.
- `references/workflow.md`: phases 2–9 (memory, skills, voice, CLI over MCP, the loop, parallel
  work, the opt-in third-party tools).

## Two modes; pick from the request

1. **This machine** ("set up my laptop", "audit my setup", "why are my sessions expensive"): run the
   doctor and work through phases with the user. Steps below.
2. **Someone else's machine** ("onboarding checklist for our new senior engineer", "what should a
   WSL user install"): you cannot audit their machine, so don't run the doctor. Write a phase-by-phase
   checklist for their platform from the two references: what to install, the commands, the memory
   and plugin habits, and the doctor command they can run themselves to check their result. Ask the
   platform if it is not stated.

## Steps for this machine

### 1. Audit, change nothing

```bash
python3 <skill-dir>/scripts/workstation.py doctor --project "$PWD"
```

It reports, by phase: platform hazards (WSL repos under `/mnt/c`); WezTerm and its config; tmux
(warns below 3.3), its config, whether it flags a waiting agent; Claude Code's notification channel;
Neovim and whether it reloads files an agent edits; global memory size including
`@imports`, the two global rules, whether each *installed* other agent CLI reads Claude's memory,
project `CLAUDE.md` size; globally enabled plugins, user skills, default model and effort; voice
app (macOS); MCP servers, and any that duplicate an installed `gh` / `glab`; git; worktrees and
whether `.claude/worktrees/` is git-ignored; whether the opt-in tools are on PATH. `--json` gives
the same data.

When the question is about cost, speed, or which plugins to keep, also run `workstation.py usage`
(add `--project "$PWD"` to count only this repo's sessions).
Its numbers are evidence, not orders: a plugin that only supplies files other plugins read (a rule
library, say) shows zero calls and is still needed. Ask when unsure.

**The script's checks are a floor, not the whole audit.** For "why are my sessions slow or
expensive", also look at what it can't see: how long sessions run before `/clear` or compaction,
plugins that hook every turn (a Stop or PreToolUse hook runs on every turn whether or not the plugin
is used), background services that spend the same subscription (a memory or observer plugin), and
settings that apply everywhere but describe one repo. Report the biggest cost first, even when it is
outside the script's list.

### 2. Summarise, choose, and show the board

Give the user a short summary: what is already in place, what is missing, and anything flagged `!`.
Then ask which phases to work on (multi-select), recommending the cheap high-value ones first:
memory (phase 2), what loads every session (3), the terminal (1). Skip phases the doctor already
shows as done.

Then show a **progress board**, and show it again after every phase finishes, so the user always
knows where the run is:

```markdown
| Phase | Status |
|---|---|
| 1 Terminal | ✅ done |
| 2 Memory | 🔄 you are here |
| 3 What loads every session | ⏳ next |
| 0, 4, 5 … | ⏭ not in this run (one-line reason) |
```

If a persistent to-do tool is available (a work-state or task tool), mirror the board there too, so
the next session can see what is done and what is left.

### 3. Work each chosen phase

Read the relevant reference section first. For every change: say what will change and why in one
or two lines, back up the file, get a yes, do it, verify it (re-run the doctor line, or load the
config), then show the result and the updated board. Keep all backups for the run in one folder
(e.g. `~/.claude/backups/agentic-workstation-<timestamp>/`) and tell the user where it is. Treat
installs and edits to the user's own dotfiles as theirs to approve; a yes to one phase is not a yes
to the next.

- **Phase 1, terminal:** WezTerm, tmux and Neovim are all part of it; each one has a job (the
  window, sessions that outlive it, reading what the agent changed). Install from the platform
  package manager (`references/terminal.md` §2) and verify each before moving on, because a config
  applied to the wrong or too-old binary fails in confusing ways:
  - **WezTerm:** the version runs; `wezterm-conf` writes the starter `~/.wezterm.lua`; the config
    validates and the app opens into tmux. The user can keep their old terminal installed.
  - **tmux:** 3.3 or newer (the starter config uses options older tmux rejects); `tmux-conf`.
  - **Neovim:** `nvim-conf` adds a drop-in that reloads agent edits and adds diffview
    (`references/terminal.md` §4); offer getting the config into the user's own git repo with the
    lockfile tracked.

  The three fixers preview by default; `--apply` each only when no config of that kind exists. When
  one exists, show which starter lines it lacks and offer to add those after a backup. Then teach
  the first-day keys and, for products split across several repos, the layout in
  `references/terminal.md` §5.
- **Phase 2, memory:** offer the two global rules verbatim from `references/workflow.md` §1. If
  global memory is over budget, name the conditional sections and propose moving them, word for
  word, into a user skill, leaving a one-line pointer in `CLAUDE.md` ("before X, load the Y skill")
  so the rules still fire. Show the diff before writing. Don't delete the user's memory content to
  hit a number. Memory sharing: `link-agents-md --global` links each *installed* other agent CLI's
  global file (`~/.codex/AGENTS.md`, `~/.config/opencode/AGENTS.md`, `~/.gemini/GEMINI.md`) to
  Claude's `CLAUDE.md`; if none is installed there is nothing to do, so say so and move on. A
  project `AGENTS.md` link is a repo change others will see; offer it only when the repo has users
  of other agents.
- **Phase 3, what loads every session:** use `usage` to propose, per plugin, keep global / enable
  only in named projects / disable. Per-project enabling goes in that repo's
  `.claude/settings.local.json` (private) unless the team should share it
  (`.claude/settings.json`). Mention the default effort and model if they are at the expensive
  end. Edit settings only on a yes, after a backup. Changes apply from the next session.
- **Phase 4, voice:** recommend; nothing to configure here.
- **Phase 5, CLI over MCP:** where the doctor flags an MCP server duplicating an installed CLI,
  explain the token cost and offer to remove that server. MCP servers `usage` shows as never called
  are candidates to remove or move to the one project that uses them. Leave the rest alone.
- **Phases 6–9, the loop:** teach the built-in versions (`references/workflow.md` §4). For parallel
  sessions the built-in is `claude -w <name> -n <name> --tmux` (a worktree and a tmux session per
  agent); make sure `.claude/worktrees/` is git-ignored and the notification channel rings the bell.
  Offer the third-party tools only if asked or once the built-ins are in use, and follow the
  read-first rule in that section before installing any of them.

### 4. Re-run the doctor

Run `doctor` again and show the before/after counts and the final board. List what was deliberately
skipped, what the user still has to do by hand (e.g. a `/config` setting, restarting sessions), and
where the backups are.

## Things that look harmless and aren't

- **WSL:** repos and config under `/mnt/c` make file I/O several times slower and break symlinks
  and file permissions. Move them into the Linux home before anything else.
- **The default profile's live config is `~/.claude.json`.** `~/.claude/.claude.json` is often a
  stale leftover; the doctor reads the right one (and `$CLAUDE_CONFIG_DIR/.claude.json` when that
  is set). Never edit account fields in either file.
- **Global memory imports count.** A 1-line `CLAUDE.md` that `@imports` a 60-line file costs 61
  lines in every session.
- **A tmux upgrade does nothing until the server restarts.** The running server keeps the old
  binary until every session is closed; warn before suggesting `tmux kill-server`, which stops any
  agent running in it.
- **A window named `[tmux]` is not tmux inside tmux.** It is the default name of a window whose pane
  is showing a tmux list or scroll mode. Check `tmux list-panes -a -F '#{pane_current_command}'`
  before telling the user something is nested.
- **Popular skills and plugins are not vetted.** Installing one can run arbitrary commands with the
  user's credentials. Recommend nothing from the internet on star count alone.
