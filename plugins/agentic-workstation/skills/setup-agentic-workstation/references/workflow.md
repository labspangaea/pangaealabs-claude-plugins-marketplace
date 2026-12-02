# Phases 2–9: memory, skills, voice, tools, the loop, parallel work

Source: Kun Chen, "L8 Principal's Agentic Engineering Workflow" (YouTube `iQyg-KypKAA`, June 2026).
Read the section for the phase being worked on; no need to read the whole file.

## 1. Memory (phase 2)

**Keep it agent-agnostic.** The best harness changes month to month. One memory file, read by every
harness:

```bash
ln -s CLAUDE.md AGENTS.md          # per project, run in the repo root
workstation.py link-agents-md --global   # each installed agent CLI's global file -> ~/.claude/CLAUDE.md
```

Claude Code reads `CLAUDE.md`; Codex, OpenCode and Cursor read `AGENTS.md`; Gemini CLI reads
`GEMINI.md`. A symlink means they cannot drift. **Global files live in each tool's own directory**
(`~/.codex/AGENTS.md`, `~/.config/opencode/AGENTS.md`, `~/.gemini/GEMINI.md`), so the link goes
from there to Claude's file. An `AGENTS.md` inside `~/.claude` is read by nothing. Link only for
CLIs that are installed. Other tools don't follow `@imports`, so anything imported reaches Claude
Code only. If both files exist separately, merge into `CLAUDE.md` first (show the diff), then link.

**Global memory budget: about 30 lines.** Every line, including files pulled in with `@import`, is
in the system prompt of every session in every project. The doctor counts imports too. Over budget
→ move conditional material into skills (§2), don't just delete it.

**The two global rules worth their lines** (offer them; append only on a yes; keep the wording):

```markdown
- When making technical decisions, don't give too much weight to development cost.
- When fixing bugs, always start by reproducing the bug end to end, as close to the real user
  experience as possible.
```

Why: models trained on human estimates price work in human days, which biases them toward cheap,
unscalable designs; and left alone they "fix" bugs with unit tests that never exercise the product
path the user hit.

**Project memory is built by correction, not authored up front.** When an agent gets something
wrong: correct it, then tell it "remember this so you don't repeat it". Over time the project
`CLAUDE.md` holds what the project is, repo layout, terminology, how key parts work, how to run
E2E tests, and conventions. Don't generate a big speculative one on day one.

## 2. Skills as the compaction valve (phase 3)

Skills load in layers: only the `description` is in every session; the body loads when the agent
decides it needs it. So conditional knowledge (how to run E2E tests, how to release) belongs in a
project skill, not in always-loaded memory. The prompt that does it: *"extract the end-to-end
testing instructions in our CLAUDE.md into a project-level skill."*

The same logic applies to plugins: each globally enabled plugin puts its skill descriptions into
every session, and any hook it registers runs whether or not it is used. Narrow plugins (one
stack, one client, one workflow) should be enabled per project under `enabledPlugins` in that
repo's `.claude/settings.local.json` (private) or `.claude/settings.json` (shared with the team),
not globally. Decide from `workstation.py usage`, not from guesses. Propose a list; change settings
only on a yes.

Parallel work multiplies every per-session cost: three sessions pay for the same memory, plugin
descriptions and MCP tool lists three times, and so does every subagent. Trim before going parallel.

**Do not install skills from the internet on popularity.** A skill can tell the agent to run
anything on the machine, credentials included. And popular ones often make results worse: the video
benchmarked a skill from a 177k-star repo and measured more tokens and worse output. Install a skill
only from a source you trust and, ideally, with evidence it helps.

## 3. Voice and tools (phases 4–5)

- **Voice:** speech is roughly 3× faster than typing for prompts. Any local Whisper dictation app
  works (the video uses OpenSuperWhisper on macOS, free and open source). Put project names and
  jargon in its *initial prompt* field; that is what makes accuracy usable. Type URLs and paths.
- **CLI over MCP:** the video measured the GitHub MCP server at ~3× the tokens and >2× the latency of
  plain `gh` for the same tasks. Where a good CLI exists (`gh`, `glab`, `kubectl`, `aws`) and the
  agent can run shell commands, prefer it and consider dropping the duplicate MCP server. Keep MCP
  for things with no CLI. The general rule: measure what your tools cost in tokens.

## 4. The loop, long runs, parallel work (phases 6–9)

Spend human time at the two ends only: **plan → agent works alone → validate**. Reviewing every
raw diff caps your velocity at your reading speed; think like an engineering director who sets the
process and reads diffs only for high-risk changes.

Built-in first. The video's own tools are listed in the last column as an **opt-in** extra.

| Need | Built in / already common | Video's tool (opt-in) |
|---|---|---|
| Plan you can point at | plan mode; ask for the plan as an HTML page or Artifact | `lavish-axi` |
| Validate before a human looks | adversarial review in a **fresh context** (a subagent or `/code-review` if installed), E2E test that saves evidence (screenshot, log), lint, then PR | `no-mistakes` |
| Long unattended run with a hard cap | `/loop` or a script around `claude -p` with an iteration limit; always cap iterations or spend | `gnhf` |
| Parallel sessions | `claude -w <name> -n <name> --tmux`: a git worktree plus a tmux session per agent. On iTerm2 use `--tmux=classic`, or iTerm2 opens native panes and your tmux config (bell highlight, status bar) does not apply. Git-ignore `.claude/worktrees/`; clean up with `git worktree list` / `remove`. Plain `git worktree add` works with any agent. For a product split across repos, a session per module and a window per feature instead (`terminal.md` §5). | `treehouse` |
| One agent coordinating many | subagents / a workflow that fans out tasks, each in its own worktree | `firstmate` |
| Token-cheap GitHub ops | `gh` | `gh-axi` |

Validation pipeline worth copying regardless of tools: infer intent from the session → rebase on
latest main → adversarial review in a fresh context (fix the obvious, escalate product decisions)
→ E2E test with recorded evidence → docs → lint → push and open PR with a risk note → watch CI
until merged.

Overnight pattern for long runs, only with a cap set:

> "Use the app end to end as a first-time user. Find the first usability problem that would
> confuse you or stop you. If you find one, stop and fix it, then repeat."

Good for objectives that can be verified (page load time, E2E coverage) or where the agent's
judgment is trusted.

### Installing the opt-in tools

These are third-party repos under `github.com/kunchenguid`. Before installing any of them: open the
repo, read its README and the install script or package manifest, tell the user in two lines what
it will put on the machine and what it can run, and ask. Never `curl | sh` without that. They are
nice-to-have; everything in the table works without them.
