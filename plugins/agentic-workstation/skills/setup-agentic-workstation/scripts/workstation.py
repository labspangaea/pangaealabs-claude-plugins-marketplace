#!/usr/bin/env python3
"""Audit a workstation for agentic engineering with Claude Code, plus dry-run-first fixers.

    workstation.py doctor [--project DIR] [--json]        read-only report, grouped by phase
    workstation.py usage [--days 45] [--json]             read-only: which plugins / MCP servers
                                                          your sessions actually called
    workstation.py link-agents-md (--global | --project DIR) [--apply]
    workstation.py tmux-conf [--apply]                    write the starter ~/.tmux.conf
    workstation.py wezterm-conf [--apply]                 write the starter ~/.wezterm.lua
    workstation.py nvim-conf [--apply]                    add the agent-review drop-in to Neovim
    workstation.py --selfcheck

Stdlib only. `doctor` and `usage` never write. The fixers print what they would do unless --apply
is given, and refuse rather than overwrite anything that already exists.
"""
import argparse
import collections
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
TMUX_ASSET = HERE.parent / "assets" / "tmux.conf"
WEZTERM_ASSET = HERE.parent / "assets" / "wezterm.lua"
NVIM_ASSET = HERE.parent / "assets" / "nvim-agent.lua"
# ponytail: the video's budget. Every line of global memory rides in every session's system prompt.
MEMORY_LINE_BUDGET = 30
# ponytail: no source for this one; a project CLAUDE.md past ~200 lines is usually holding skill material.
PROJECT_MEMORY_BUDGET = 200
IMPORT_RE = re.compile(r"(?:^|\s)@([~./A-Za-z0-9_][^\s`]*)")
# Other agent CLIs and where each reads its GLOBAL memory (relative to HOME). Linking these to
# Claude's CLAUDE.md is what makes memory agent-agnostic; a file inside ~/.claude is read by nobody else.
HARNESSES = {"codex": ".codex/AGENTS.md", "opencode": ".config/opencode/AGENTS.md", "gemini": ".gemini/GEMINI.md"}
# Tools from the source video. Opt-in only; doctor just reports whether they are on PATH.
THIRD_PARTY = ["gnhf", "treehouse", "firstmate", "no-mistakes"]
BELL_CHANNELS = ("terminal_bell", "iterm2_with_bell")


def home():
    return Path(os.environ.get("HOME") or Path.home())


def _config_env():
    return (os.environ.get("CLAUDE_CONFIG_DIR") or "").strip()  # stray whitespace has bitten before


def config_dir():
    raw = _config_env()
    return Path(os.path.expanduser(raw)) if raw else home() / ".claude"


def claude_json():
    # The default profile's live file is ~/.claude.json, NOT ~/.claude/.claude.json (often a stale leftover).
    raw = _config_env()
    return Path(os.path.expanduser(raw)) / ".claude.json" if raw else home() / ".claude.json"


def detect_platform(proc_version=None, sysplat=None):
    sysplat = sysplat or sys.platform
    if sysplat == "darwin":
        return "macos"
    if proc_version is None:
        try:
            proc_version = Path("/proc/version").read_text()
        except OSError:
            proc_version = ""
    if "microsoft" in proc_version.lower():
        return "wsl"
    return "linux" if sysplat.startswith("linux") else sysplat


def tool_version(cmd, flag="--version"):
    if not shutil.which(cmd):
        return None
    try:
        out = subprocess.run([cmd, flag], capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.TimeoutExpired):
        return "installed"
    return (out.strip().splitlines() or ["installed"])[0]


TMUX_MIN = (3, 3)  # starter config: allow-passthrough needs 3.3, terminal-features 3.2


def tmux_version(text):
    """'tmux 3.7b' -> (3, 7); 'tmux next-3.4' -> (3, 4); unparseable -> None."""
    m = re.search(r"(\d+)\.(\d+)", text or "")
    return (int(m[1]), int(m[2])) if m else None


def read_json(path):
    try:
        return json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return {}


def git(project, *args):
    try:
        return subprocess.run(["git", "-C", str(project), *args], capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return None


def memory_lines(path, seen=None, depth=0):
    """Lines a CLAUDE.md costs every session, following @imports (they load too).

    ponytail: imports inside code fences are counted as real; Claude Code skips those. Close enough
    for a budget check; parse fences if someone's numbers come out wrong.
    """
    seen = set() if seen is None else seen
    if not path.is_file() or depth > 5:
        return 0, []
    real = path.resolve()
    if real in seen:
        return 0, []
    seen.add(real)
    text = path.read_text(errors="replace")
    total, files = len(text.splitlines()), [str(path)]
    for m in IMPORT_RE.finditer(text):
        target = Path(os.path.expanduser(m.group(1)))
        if not target.is_absolute():
            target = path.parent / target
        n, f = memory_lines(target, seen, depth + 1)
        total += n
        files += f
    return total, files


def link_state(link, target):
    if link.exists() and target.exists() and os.path.samefile(link, target):
        return "linked"
    if link.is_symlink() and not link.exists():
        return "broken-link"
    return "separate-file" if link.exists() else "missing"


def harness_links():
    """(cli, memory file, state) for each other agent CLI that is actually installed."""
    target = config_dir() / "CLAUDE.md"
    out = []
    for cli, rel in HARNESSES.items():
        if not shutil.which(cli):
            continue
        codex_home = os.environ.get("CODEX_HOME", "").strip()
        path = Path(os.path.expanduser(codex_home)) / "AGENTS.md" if cli == "codex" and codex_home else home() / rel
        out.append((cli, path, link_state(path, target)))
    return out


def doctor(project=None, platform=None):
    items = []

    def add(phase, check, status, detail, fix=""):
        items.append({"phase": phase, "check": check, "status": status, "detail": detail, "fix": fix})

    cdir = config_dir()
    settings = read_json(cdir / "settings.json")
    cj = read_json(claude_json())
    plat = platform or detect_platform()
    add(0, "platform", "info", plat)
    if plat == "wsl":
        for label, p in (("home", home()), ("project", project)):
            if p and str(Path(p).resolve()).startswith("/mnt/"):
                add(0, f"{label} location", "warn", f"{p} is on the Windows drive",
                    "keep repos and config under the Linux home: /mnt/c is slow and breaks symlinks and 0600 modes")

    # Phase 1: terminal-first
    term = os.environ.get("TERM_PROGRAM") or os.environ.get("WT_SESSION") and "Windows Terminal" or "unknown"
    add(1, "terminal emulator", "info", term)
    wez = shutil.which("wezterm") or next((str(p) for p in (
        Path("/Applications/WezTerm.app"), home() / "Applications/WezTerm.app",
        Path("/mnt/c/Program Files/WezTerm/wezterm.exe")) if p.exists()), None)
    add(1, "WezTerm", "ok" if wez else "todo", wez or "not installed",
        "" if wez else "install WezTerm (see references/terminal.md)")
    wconf = next((p for p in (home() / ".wezterm.lua", home() / ".config/wezterm/wezterm.lua") if p.exists()), None)
    add(1, "WezTerm config", "ok" if wconf else "todo", str(wconf) if wconf else "none (WezTerm defaults)",
        "" if wconf else "workstation.py wezterm-conf --apply")
    tmux = tool_version("tmux", "-V")
    tv = tmux_version(tmux)
    if not tmux:
        add(1, "tmux", "todo", "not installed", "install tmux (see references/terminal.md)")
    elif tv and tv < TMUX_MIN:
        add(1, "tmux", "warn", tmux, "older than 3.3: the starter config fails on allow-passthrough; "
            "install a newer tmux (see references/terminal.md)")
    else:
        add(1, "tmux", "ok", tmux)
    conf = next((p for p in (home() / ".tmux.conf", home() / ".config/tmux/tmux.conf") if p.exists()), None)
    add(1, "tmux config", "ok" if conf else "todo", str(conf) if conf else "none (tmux defaults)",
        "" if conf else "workstation.py tmux-conf --apply")
    if conf and "monitor-bell" not in conf.read_text(errors="replace"):
        add(1, "tmux flags a waiting agent", "todo", "monitor-bell not set", "append the bell lines from assets/tmux.conf")
    chan = settings.get("preferredNotifChannel") or cj.get("preferredNotifChannel") or "auto"
    add(1, "Claude Code notifications", "ok" if chan in BELL_CHANNELS else "todo", chan,
        "" if chan in BELL_CHANNELS else "/config → Notifications → terminal bell, so tmux can flag the session that is waiting")
    nvim = tool_version("nvim")
    add(1, "neovim", "ok" if nvim else "todo", nvim or "not installed", "" if nvim else "install Neovim (see references/terminal.md)")
    if nvim:
        reload = nvim_has_reload()
        add(1, "Neovim reloads agent edits", "ok" if reload else "todo",
            "checktime set up" if reload else "open files go stale when an agent edits them",
            "" if reload else "workstation.py nvim-conf --apply")

    # Phase 2: memory
    lines, files = memory_lines(cdir / "CLAUDE.md")
    if not files:
        add(2, "global memory", "todo", f"no {cdir / 'CLAUDE.md'}", "create it with the two global rules")
    else:
        add(2, "global memory size", "ok" if lines <= MEMORY_LINE_BUDGET else "warn",
            f"{lines} lines across {len(files)} file(s) (budget {MEMORY_LINE_BUDGET})",
            "" if lines <= MEMORY_LINE_BUDGET else "move conditional sections into skills (phase 3)")
    text = " ".join(Path(f).read_text(errors="replace").lower() for f in files)
    for name, pattern in (("rule: don't over-weight dev cost", r"development cost|dev cost"),
                          ("rule: reproduce bugs end-to-end", r"reproduc\w*[^.\n]{0,40}end[- ]to[- ]end|end[- ]to[- ]end[^.\n]{0,40}reproduc")):
        hit = re.search(pattern, text)
        add(2, name, "ok" if hit else "todo", "present" if hit else "absent", "" if hit else "append to global CLAUDE.md (ask first)")
    links = harness_links()
    if not links:
        add(2, "other agents share global memory", "info", "no other agent CLI installed (codex, opencode, gemini); nothing to link")
    for cli, path, state in links:
        status = {"linked": "ok", "missing": "todo"}.get(state, "warn")
        fix = {"missing": "workstation.py link-agents-md --global",
               "separate-file": f"merge {path} into CLAUDE.md, delete it, then link",
               "broken-link": f"remove the dangling {path}, then link"}.get(state, "")
        add(2, f"{cli} reads Claude's memory", status, f"{path}: {state}", fix)
    if project:
        p = Path(project)
        plines, _ = memory_lines(p / "CLAUDE.md")
        if plines:
            add(2, "project memory size", "ok" if plines <= PROJECT_MEMORY_BUDGET else "warn",
                f"{plines} lines (loads into every session and every subagent here)",
                "" if plines <= PROJECT_MEMORY_BUDGET else "move per-feature / maintainer sections into project skills")
        state = link_state(p / "AGENTS.md", p / "CLAUDE.md") if (p / "CLAUDE.md").exists() else "no-claude-md"
        add(2, "project AGENTS.md", {"linked": "ok", "no-claude-md": "info"}.get(state, "info" if state == "missing" else "warn"),
            state, f"only if this repo has Codex/Cursor users: workstation.py link-agents-md --project {p}" if state == "missing" else "")

    # Phase 3: what loads into every session
    enabled = sorted(k for k, v in (settings.get("enabledPlugins") or {}).items() if v)
    add(3, "globally enabled plugins", "warn" if len(enabled) > 10 else "ok",
        f"{len(enabled)}: {', '.join(enabled)}" if enabled else "0",
        "workstation.py usage shows which ones your sessions actually call" if enabled else "")
    skills_dir = cdir / "skills"
    n_skills = len([d for d in skills_dir.iterdir() if not d.name.startswith(".")]) if skills_dir.is_dir() else 0
    add(3, "user skills", "info", f"{n_skills} in {skills_dir} (each description loads every session)")
    model, effort = settings.get("model", "default"), settings.get("effortLevel", "default")
    add(3, "default model / effort", "info", f"{model} / {effort}",
        "xhigh/max effort and 1M-context models cost more per turn; raise them per task rather than by default"
        if effort in ("xhigh", "max") or "1m" in str(model).lower() else "")

    # Phase 4: voice
    if plat == "macos":
        app = any((p / "OpenSuperWhisper.app").exists() for p in (Path("/Applications"), home() / "Applications"))
        add(4, "OpenSuperWhisper", "ok" if app else "info", "installed" if app else "not installed", "" if app else "optional")
    else:
        add(4, "voice input", "info", "check manually", "any local Whisper dictation app; put project jargon in its initial prompt")

    # Phase 5: CLI over MCP
    servers = dict(cj.get("mcpServers") or {})
    if project:
        servers.update((cj.get("projects") or {}).get(str(Path(project).resolve()), {}).get("mcpServers") or {})
        servers.update(read_json(Path(project) / ".mcp.json").get("mcpServers") or {})
    add(5, "MCP servers (user + project)", "info", ", ".join(sorted(servers)) or "none",
        "workstation.py usage shows which ones were ever called" if servers else "")
    for cli, word in (("gh", "github"), ("glab", "gitlab")):
        have = tool_version(cli)
        dupes = [s for s in servers if word in s.lower()]
        if dupes and have:
            add(5, f"{word} MCP vs {cli}", "warn", f"{', '.join(dupes)} configured and {cli} is installed",
                f"prefer {cli}: the video measured ~3x tokens via MCP for the same GitHub tasks")
        else:
            add(5, f"{cli} CLI", "ok" if have else "info", have or "not installed")

    # Phase 6: validate loop
    gitv = tool_version("git")
    add(6, "git", "ok" if gitv else "todo", gitv or "not installed", "" if gitv else "install git")

    # Phase 7: parallel sessions and long runs
    if project and gitv:
        wt = git(project, "worktree", "list", "--porcelain")
        if wt and wt.returncode == 0:
            extra = wt.stdout.count("\nworktree ") + wt.stdout.startswith("worktree ") - 1
            add(7, "worktrees in project", "info", f"{extra} besides the main checkout",
                "parallel sessions: claude -w <name> -n <name> --tmux (one worktree + tmux session each)")
            ignored = git(project, "check-ignore", "-q", ".claude/worktrees/x")
            ok = bool(ignored and ignored.returncode == 0)
            add(7, ".claude/worktrees ignored by git", "ok" if ok else "todo", "yes" if ok else "no",
                "" if ok else "echo '**/.claude/worktrees/' >> ~/.config/git/ignore (ask first)")
    for tool in THIRD_PARTY:
        add(7, f"{tool} (opt-in)", "info", "on PATH" if shutil.which(tool) else "not installed")
    return items


def passive_plugins():
    """Plugins that work without being called (hooks, monitors, LSP), so call counts can't show their use.

    ponytail: name ending in -lsp is a heuristic; LSP plugins often declare lspServers only in the
    marketplace entry, not in their cached plugin dir.
    """
    installed = read_json(config_dir() / "plugins/installed_plugins.json").get("plugins") or {}
    out = set()
    for key, installs in installed.items():
        for inst in installs if isinstance(installs, list) else [installs]:
            p = Path(inst.get("installPath", ""))
            pj = read_json(p / ".claude-plugin/plugin.json")
            if ((p / "hooks/hooks.json").exists() or (p / "monitors").exists() or (p / ".lsp.json").exists()
                    or pj.get("hooks") or pj.get("lspServers") or key.split("@")[0].endswith("-lsp")):
                out.add(key)
    return out


CALL_RE = re.compile(r'"name":"mcp__([^"]+?)__|"(?:skill|subagent_type)":"([^":"]+):|<command-name>/([^:<\s]+):')


def usage(days=45, project=None):
    """Count calls per enabled plugin and per user-level MCP server across recent transcripts.
    With project, only that repo's sessions (and its worktrees') are counted."""
    cdir = config_dir()
    only = re.sub(r"[^A-Za-z0-9]", "-", str(Path(project).expanduser().resolve())) if project else None
    enabled = sorted(k for k, v in (read_json(cdir / "settings.json").get("enabledPlugins") or {}).items() if v)
    by_name = {k.split("@")[0]: k for k in enabled}
    servers = sorted(read_json(claude_json()).get("mcpServers") or {})
    calls = {k: collections.Counter() for k in enabled + [f"mcp:{s}" for s in servers]}
    cut, scanned = time.time() - days * 86400, 0
    for f in (cdir / "projects").glob("**/*.jsonl"):
        slug = f.relative_to(cdir / "projects").parts[0]
        if only and not slug.startswith(only):
            continue
        try:
            if f.stat().st_mtime < cut:
                continue
            text = f.read_text(errors="replace")
        except OSError:
            continue
        scanned += 1
        proj = re.sub(r"^-(Users|home)-[^-]+-(projects-)?", "", slug) or slug
        for m in CALL_RE.finditer(text):
            mcp, plugin = m.group(1), m.group(2) or m.group(3)
            if mcp and mcp.startswith("plugin_"):  # mcp__plugin_<plugin>_<server>__tool
                plugin = next((n for n in by_name if mcp[7:].startswith(n + "_")), None)
            elif mcp and f"mcp:{mcp}" in calls:
                calls[f"mcp:{mcp}"][proj] += 1
                continue
            if plugin in by_name:
                calls[by_name[plugin]][proj] += 1
    passive = passive_plugins()
    rows = []
    for key, c in calls.items():
        total = sum(c.values())
        bg = key in passive
        verdict = ("used" if len(c) > 1 else "used only here: enable per project" if total
                   else "no calls, but works in the background (hooks / LSP): check before disabling" if bg
                   else "unused: disable, or enable only in the project that needs it")
        rows.append({"name": key, "calls": total, "projects": dict(c.most_common(3)), "background": bg, "verdict": verdict})
    return {"days": days, "transcripts": scanned, "rows": sorted(rows, key=lambda r: (r["calls"], r["name"]))}


def render_usage(u):
    out = [f"Calls in {u['transcripts']} transcripts from the last {u['days']} days\n"]
    for r in u["rows"]:
        where = ", ".join(f"{p}:{n}" for p, n in r["projects"].items())
        out.append(f"  {r['calls']:6}  {r['name']:55} {r['verdict']}" + (f"  [{where}]" if where else ""))
    return "\n".join(out)


SYMBOL = {"ok": "✓", "todo": "○", "warn": "!", "info": "·"}
PHASES = {0: "Platform", 1: "Terminal-first", 2: "Memory", 3: "What loads into every session", 4: "Voice",
          5: "CLI over MCP", 6: "Validate loop", 7: "Parallel sessions + long runs"}


def render(items):
    out, phase = [], None
    for it in items:
        if it["phase"] != phase:
            phase = it["phase"]
            out.append(f"\n## Phase {phase}: {PHASES[phase]}")
        line = f"  {SYMBOL[it['status']]} {it['check']}: {it['detail']}"
        out.append(line + (f"\n      → {it['fix']}" if it["fix"] else ""))
    counts = {s: sum(i["status"] == s for i in items) for s in SYMBOL}
    out.append(f"\n{counts['ok']} ok, {counts['todo']} todo, {counts['warn']} warn, {counts['info']} info")
    return "\n".join(out).lstrip()


def link_agents_md(directory, apply):
    """Project: <dir>/AGENTS.md -> CLAUDE.md (relative, survives moving the repo)."""
    claude, agents = directory / "CLAUDE.md", directory / "AGENTS.md"
    if not claude.is_file():
        return 1, f"no CLAUDE.md in {directory}; nothing to link"
    state = link_state(agents, claude)
    if state == "linked":
        return 0, f"{agents} already points at CLAUDE.md"
    if state != "missing":
        return 1, f"{agents} exists ({state}); merge it into CLAUDE.md and remove it first. Not touching it."
    if not apply:
        return 0, f"dry run: would create {agents} -> CLAUDE.md (re-run with --apply)"
    agents.symlink_to("CLAUDE.md")
    return 0, f"linked {agents} -> CLAUDE.md"


def link_global(apply):
    """Each installed agent CLI's global memory file -> Claude's global CLAUDE.md."""
    target = config_dir() / "CLAUDE.md"
    if not target.is_file():
        return 1, f"no {target}; nothing to link"
    links = harness_links()
    if not links:
        return 0, "no other agent CLI installed (codex, opencode, gemini); nothing to link"
    msgs, code = [], 0
    for cli, path, state in links:
        if state == "linked":
            msgs.append(f"{cli}: {path} already points at {target}")
        elif state != "missing":
            code = 1
            msgs.append(f"{cli}: {path} exists ({state}); merge it into {target} and remove it first. Not touching it.")
        elif not apply:
            msgs.append(f"{cli}: dry run: would create {path} -> {target} (re-run with --apply)")
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.symlink_to(target)
            msgs.append(f"{cli}: linked {path} -> {target}")
    if IMPORT_RE.search(target.read_text(errors="replace")):
        msgs.append("note: other agents don't follow @imports, so imported files reach only Claude Code")
    return code, "\n".join(msgs)


def starter_conf(asset, targets, apply, next_step):
    existing = [p for p in targets if p.exists()]
    if existing:
        return 1, f"{existing[0]} already exists; compare it with {asset} and merge by hand. Not overwriting."
    if not apply:
        return 0, f"dry run: would write {targets[0]} from {asset} (re-run with --apply)\n\n{asset.read_text()}"
    targets[0].parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(asset, targets[0])
    return 0, f"wrote {targets[0]}. {next_step}"


def tmux_conf(apply):
    return starter_conf(TMUX_ASSET, [home() / ".tmux.conf", home() / ".config/tmux/tmux.conf"], apply,
                        "Load it: tmux source-file ~/.tmux.conf (or start a new tmux server)")


def wezterm_conf(apply):
    return starter_conf(WEZTERM_ASSET, [home() / ".wezterm.lua", home() / ".config/wezterm/wezterm.lua"], apply,
                        "Check it: wezterm --config-file ~/.wezterm.lua show-keys, then open WezTerm "
                        "and confirm tmux list-clients -t main shows it")


def nvim_dir():
    base = os.environ.get("XDG_CONFIG_HOME") or str(home() / ".config")
    return Path(base) / (os.environ.get("NVIM_APPNAME") or "nvim")


def nvim_has_reload():
    """True when the Neovim config already re-reads files changed on disk (checktime)."""
    d = nvim_dir()
    return d.is_dir() and any("checktime" in f.read_text(errors="replace")
                              for f in d.rglob("*.lua") if f.is_file())


def nvim_conf(apply):
    target = nvim_dir() / "plugin" / "agent-review.lua"
    if not target.exists() and nvim_has_reload():
        return 0, (f"{nvim_dir()} already reloads changed files (checktime found); nothing to add. "
                   f"For diffview, see references/terminal.md §4.")
    return starter_conf(NVIM_ASSET, [nvim_dir() / "plugin" / "agent-review.lua"], apply,
                        "Restart Neovim. Check: :DiffviewOpen exists (vim.pack configs), and a file "
                        "an agent edits reloads when you switch to the Neovim pane. Remove: delete the file.")


def selfcheck():
    saved = {k: os.environ.get(k) for k in ("HOME", "CLAUDE_CONFIG_DIR", "TMUX", "PATH", "CODEX_HOME", "XDG_CONFIG_HOME", "NVIM_APPNAME")}
    with tempfile.TemporaryDirectory() as tmp:
        try:
            h = Path(tmp)
            os.environ["HOME"] = tmp
            for k in ("CLAUDE_CONFIG_DIR", "TMUX", "CODEX_HOME"):
                os.environ.pop(k, None)
            c = h / ".claude"
            c.mkdir()
            (c / "CLAUDE.md").write_text("@RTK.md\nWhen making technical decisions, don't give too much weight to development cost.\n")
            (c / "RTK.md").write_text("x\n" * 40 + "mail me@example.com\n")
            assert memory_lines(c / "CLAUDE.md")[0] == 43, memory_lines(c / "CLAUDE.md")
            (h / ".claude.json").write_text(json.dumps({"mcpServers": {"github": {}, "idle-lsp": {}}}))
            (c / ".claude.json").write_text(json.dumps({"mcpServers": {"stale": {}}}))
            (c / "settings.json").write_text(json.dumps({"effortLevel": "xhigh", "preferredNotifChannel": "terminal_bell",
                                                         "enabledPlugins": {"foo@m": True, "bar@m": True, "baz-lsp@m": True, "off@m": False}}))
            items = {i["check"]: i for i in doctor(platform="linux")}
            assert items["global memory size"]["status"] == "warn"
            assert items["rule: don't over-weight dev cost"]["status"] == "ok"
            assert items["rule: reproduce bugs end-to-end"]["status"] == "todo"
            assert "github" in items["MCP servers (user + project)"]["detail"]
            assert "stale" not in items["MCP servers (user + project)"]["detail"]
            assert items["tmux config"]["status"] == "todo"
            assert items["Claude Code notifications"]["status"] == "ok"
            assert "xhigh" in items["default model / effort"]["fix"]
            # usage: skill call, plugin MCP call, typed slash command, user MCP server; baz-lsp is background
            proj = c / "projects" / "-Users-me-projects-app"
            proj.mkdir(parents=True)
            (proj / "s.jsonl").write_text('{"name":"Skill","input":{"skill":"foo:do"}}\n'
                                          '{"name":"mcp__plugin_foo_srv__x","input":{}}\n'
                                          '"<command-name>/foo:do</command-name>"\n'
                                          '{"name":"mcp__github__list","input":{}}\n'
                                          'escaped mention: \\"skill\\":\\"bar:x\\"\n')
            u = {r["name"]: r for r in usage(45)["rows"]}
            assert u["foo@m"]["calls"] == 3 and u["foo@m"]["projects"] == {"app": 3}, u["foo@m"]
            assert usage(45, "/Users/me/projects/app")["rows"] and \
                all(r["calls"] == 0 for r in usage(45, "/Users/me/projects/other")["rows"])
            assert u["bar@m"]["calls"] == 0 and u["bar@m"]["verdict"].startswith("unused")
            assert u["mcp:github"]["calls"] == 1 and u["mcp:idle-lsp"]["calls"] == 0
            assert "off@m" not in u
            render_usage(usage(45))
            # global links: nothing installed -> nothing to do; fake codex on PATH -> dry run, link, idempotent
            assert "no other agent CLI" in link_global(True)[1]
            bin_ = h / "bin"
            bin_.mkdir()
            (bin_ / "codex").write_text("#!/bin/sh\n")
            (bin_ / "codex").chmod(0o755)
            os.environ["PATH"] = f"{bin_}{os.pathsep}{saved['PATH'] or ''}"
            assert "dry run" in link_global(False)[1] and not (h / ".codex/AGENTS.md").exists()
            code, msg = link_global(True)
            assert code == 0 and os.path.samefile(h / ".codex/AGENTS.md", c / "CLAUDE.md") and "@imports" in msg
            assert "already" in link_global(True)[1]
            assert {i["check"]: i for i in doctor(platform="linux")}["codex reads Claude's memory"]["status"] == "ok"
            assert tmux_version("tmux 3.7b") == (3, 7) and tmux_version("tmux next-3.4") == (3, 4)
            assert tmux_version("tmux 3.2a") < TMUX_MIN <= tmux_version("tmux 3.3") and tmux_version("") is None
            # WezTerm: a wezterm on PATH counts as installed
            (bin_ / "wezterm").write_text("#!/bin/sh\n")
            (bin_ / "wezterm").chmod(0o755)
            assert {i["check"]: i for i in doctor(platform="linux")}["WezTerm"]["status"] == "ok"
            # project AGENTS.md: dry run writes nothing, apply links, a real file is refused
            p = h / "proj"
            p.mkdir()
            (p / "CLAUDE.md").write_text("a\n")
            assert link_agents_md(p, False)[0] == 0 and not (p / "AGENTS.md").exists()
            assert link_agents_md(p, True)[0] == 0 and "already" in link_agents_md(p, True)[1]
            q = h / "proj2"
            q.mkdir()
            (q / "CLAUDE.md").write_text("a\n")
            (q / "AGENTS.md").write_text("b\n")
            assert link_agents_md(q, True)[0] == 1 and (q / "AGENTS.md").read_text() == "b\n"
            # tmux: dry run, apply, then refuse to overwrite
            assert tmux_conf(False)[0] == 0 and not (h / ".tmux.conf").exists()
            assert tmux_conf(True)[0] == 0 and (h / ".tmux.conf").read_text() == TMUX_ASSET.read_text()
            assert tmux_conf(True)[0] == 1
            assert wezterm_conf(False)[0] == 0 and not (h / ".wezterm.lua").exists()
            assert wezterm_conf(True)[0] == 0 and (h / ".wezterm.lua").read_text() == WEZTERM_ASSET.read_text()
            assert wezterm_conf(True)[0] == 1
            os.environ.pop("XDG_CONFIG_HOME", None)
            os.environ.pop("NVIM_APPNAME", None)
            drop = h / ".config/nvim/plugin/agent-review.lua"
            assert not nvim_has_reload()
            assert nvim_conf(False)[0] == 0 and not drop.exists()
            assert nvim_conf(True)[0] == 0 and drop.read_text() == NVIM_ASSET.read_text() and nvim_has_reload()
            assert nvim_conf(True)[0] == 1
            drop.unlink()
            (h / ".config/nvim/init.lua").write_text("vim.cmd 'checktime'\n")
            assert "nothing to add" in nvim_conf(True)[1] and not drop.exists()
            assert detect_platform("Linux version 5.15 microsoft-standard-WSL2", "linux") == "wsl"
            assert detect_platform("Linux version 6.8 generic", "linux") == "linux"
            assert detect_platform("", "darwin") == "macos"
            render(doctor(project=str(p), platform="wsl"))
        finally:
            for k, v in saved.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
    print("selfcheck ok")
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--selfcheck", action="store_true")
    sub = ap.add_subparsers(dest="cmd")
    d = sub.add_parser("doctor")
    d.add_argument("--project")
    d.add_argument("--json", action="store_true")
    us = sub.add_parser("usage")
    us.add_argument("--days", type=int, default=45)
    us.add_argument("--project", help="count only this repo's sessions (and its worktrees')")
    us.add_argument("--json", action="store_true")
    l = sub.add_parser("link-agents-md")
    g = l.add_mutually_exclusive_group(required=True)
    g.add_argument("--global", dest="glob", action="store_true")
    g.add_argument("--project")
    l.add_argument("--apply", action="store_true")
    t = sub.add_parser("tmux-conf")
    t.add_argument("--apply", action="store_true")
    w = sub.add_parser("wezterm-conf")
    w.add_argument("--apply", action="store_true")
    n = sub.add_parser("nvim-conf")
    n.add_argument("--apply", action="store_true")
    a = ap.parse_args(argv)
    if a.selfcheck:
        return selfcheck()
    if a.cmd == "doctor":
        items = doctor(a.project)
        print(json.dumps(items, indent=2) if a.json else render(items))
        return 0
    if a.cmd == "usage":
        u = usage(a.days, a.project)
        print(json.dumps(u, indent=2) if a.json else render_usage(u))
        return 0
    if a.cmd == "link-agents-md":
        code, msg = link_global(a.apply) if a.glob else link_agents_md(Path(a.project), a.apply)
    elif a.cmd == "tmux-conf":
        code, msg = tmux_conf(a.apply)
    elif a.cmd == "wezterm-conf":
        code, msg = wezterm_conf(a.apply)
    elif a.cmd == "nvim-conf":
        code, msg = nvim_conf(a.apply)
    else:
        ap.print_help()
        return 2
    print(msg)
    return code


if __name__ == "__main__":
    sys.exit(main())
