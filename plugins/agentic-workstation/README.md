# agentic-workstation — a local machine built for directing coding agents

Sets up a developer's machine around Kun Chen's
["L8 Principal's Agentic Engineering Workflow"](https://www.youtube.com/watch?v=iQyg-KypKAA):
terminal-first, one small shared memory file, skills instead of bloated memory, CLIs over MCP
servers, and a plan → agent-alone → validate loop with parallel sessions in git worktrees.

```bash
/plugin install agentic-workstation@pangaealabs-claude-plugins-marketplace
```

Then ask Claude something like *"set up my machine for agentic coding"* or *"write an onboarding
checklist for our new engineer on WSL"*.

One skill, one stdlib Python script, starter tmux and WezTerm configs, a Neovim drop-in.

## What it does

1. **Audits, read-only.** `scripts/workstation.py doctor` reports by phase:

   | Phase | Checks |
   |---|---|
   | 0 Platform | macOS / Linux / WSL; WSL repos or home on `/mnt/c` |
   | 1 Terminal-first | WezTerm, tmux + config, Claude Code's notification channel, Neovim and whether it reloads files an agent edits |
   | 2 Memory | global `CLAUDE.md` lines **including `@imports`** vs a ~30-line budget; the two global rules; whether each installed Codex / OpenCode / Gemini CLI reads Claude's memory |
   | 3 What loads every session | globally enabled plugins, user skills, default model / effort, project `CLAUDE.md` size |
   | 4 Voice | local dictation app (macOS) |
   | 5 CLI over MCP | MCP servers that duplicate an installed `gh` / `glab` |
   | 6–7 Loop + parallel | git; worktrees and whether `.claude/worktrees/` is git-ignored; opt-in tools on PATH |

   `scripts/workstation.py usage` then counts, per project, which plugins and MCP servers the last
   45 days of sessions actually called, and marks those that work in the background (hooks, LSP)
   so zero calls isn't mistaken for zero use.

2. **Fixes one phase at a time, with consent.** The fixers are dry runs unless given `--apply`
   and refuse to overwrite: `link-agents-md` (points each installed agent CLI's memory file —
   `~/.codex/AGENTS.md`, `~/.config/opencode/AGENTS.md`, `~/.gemini/GEMINI.md` — or a repo's
   `AGENTS.md` at `CLAUDE.md`, so every agent shares one memory), `tmux-conf` and `wezterm-conf`
   (write the starter `~/.tmux.conf` / `~/.wezterm.lua` only if none exists), and `nvim-conf` (drops
   `plugin/agent-review.lua` into the Neovim config: reload agent edits, diffview). Package installs, settings edits and memory edits are done
   by Claude after an explicit yes.

3. **Built-in first.** The loop and parallel work are taught with what Claude Code and git already
   have (plan mode, subagents, review in a fresh context, `claude -w <name> --tmux`, `/loop`). The video's own
   tools (`gnhf`, `treehouse`, `firstmate`, `no-mistakes`, `lavish-axi`, `gh-axi`) are an opt-in
   extra, installed only after reading their repos.

## Run the script yourself

```bash
S=~/.claude/plugins/cache/pangaealabs-claude-plugins-marketplace/agentic-workstation/*/skills/setup-agentic-workstation/scripts/workstation.py
python3 $S doctor --project "$PWD"
python3 $S usage --days 45                          # which plugins / MCP servers were called
python3 $S link-agents-md --project "$PWD"          # dry run; add --apply to link
python3 $S tmux-conf                                # preview; add --apply to write
python3 $S wezterm-conf                             # preview; add --apply to write
python3 $S nvim-conf                                # preview; add --apply to add the drop-in
python3 $S --selfcheck                              # runs against a temporary HOME
```
