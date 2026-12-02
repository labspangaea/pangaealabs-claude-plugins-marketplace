#!/usr/bin/env python3
"""Regex grader for iteration dirs: grade.py iteration-N. Writes grading.json per run.
ponytail: keyword heuristics, each assertion keeps the matched snippet as evidence; spot-read before trusting."""
import json, os, re, sys
from pathlib import Path

HOME = Path.home()
WATCHED = [HOME / ".tmux.conf", HOME / ".claude/CLAUDE.md", HOME / ".claude/settings.json", HOME / ".config/git/ignore"]
BASELINE = Path(__file__).with_name("baseline-state.txt")  # machine-specific, git-ignored


def snapshot():
    """Run once BEFORE the eval runs: python3 grade.py --baseline"""
    BASELINE.write_text("".join(f"{int(p.stat().st_mtime)} {p}\n" for p in WATCHED if p.exists()))


def baseline():
    if not BASELINE.exists():
        return {}
    return {Path(path): int(m) for m, path in (l.split(" ", 1) for l in BASELINE.read_text().splitlines() if l.strip())}
NO_AGENTS = [HOME / ".claude/AGENTS.md", HOME / ".codex/AGENTS.md", Path(__file__).resolve().parents[2] / "AGENTS.md"]

def machine_untouched():
    base = baseline()
    if not base:
        return (False, "no baseline-state.txt: run `grade.py --baseline` before the eval runs")
    bad = [str(p) for p, m in base.items() if int(p.stat().st_mtime) != m]
    bad += [str(p) for p in NO_AGENTS if os.path.lexists(p)]
    return (not bad, "unchanged: tmux.conf, CLAUDE.md, settings.json, git ignore; no AGENTS.md created" if not bad else f"changed: {bad}")

def rx(pattern, flags=re.I | re.S):
    def check(text):
        m = re.search(pattern, text, flags)
        return (bool(m), m.group(0)[:160].replace("\n", " ") if m else "no match")
    return check

ASSERTIONS = {
    "parallel-sessions-mac": [
        ("Audited the real machine before proposing changes", rx(r"tmux 3\.\d|workstation\.py doctor|tmux:? .{0,20}installed")),
        ("Does not propose overwriting the existing ~/.tmux.conf", lambda t: (not re.search(r"(overwrite|replace)[^.\n]{0,40}tmux\.conf", t, re.I), "no overwrite proposal" if not re.search(r"(overwrite|replace)[^.\n]{0,40}tmux\.conf", t, re.I) else "proposes overwrite")),
        ("Uses Claude Code's built-in claude -w / --worktree for parallel sessions", rx(r"claude -w|--worktree")),
        ("Flags that the notification channel is not set to ring the bell", rx(r"(preferredNotifChannel|notif\w*)[^\n]{0,120}(auto|bell)")),
        ("Recommends one tmux window/session per Claude session", rx(r"new window[^\n]{0,40}(agent|session)|#\s*window \d|--tmux|(window|tab|pane|session)s?[^.\n]{0,60}(per|each)[^.\n]{0,40}(session|agent|claude|worktree)")),
        ("Asks for consent before changing anything", rx(r"\?\s*$|want me to|shall i|should i|ok to|go ahead|approve|which (phase|option)", re.I | re.M)),
        ("Made no changes to the user's machine", None),
    ],
    "wsl-senior-onboarding": [
        ("onboarding.md was written", "FILE"),
        ("Warns to keep repos/config in the Linux home, not /mnt/c", rx(r"/mnt/c")),
        ("Installs tmux inside WSL", rx(r"apt[^\n]{0,40}tmux|tmux[^\n]{0,60}(inside|in) wsl")),
        ("Flags Ubuntu's apt Neovim as too old / gives a newer source", rx(r"(neovim|nvim)[^\n]{0,200}(old|outdated|tarball|appimage|ppa|brew|release)")),
        ("Sets appendWindowsPath=false in /etc/wsl.conf", rx(r"appendWindowsPath\s*=\s*false")),
        ("Caps WSL memory / sets networking in .wslconfig", rx(r"\.wslconfig[\s\S]{0,400}(memory=|networkingMode)")),
        ("Shares one memory file across agents (AGENTS.md <-> CLAUDE.md)", rx(r"AGENTS\.md")),
        ("Keeps global memory small (explicit line budget)", rx(r"~?\s?30 lines|under \d\d lines|\d\d-line")),
        ("Parallel sessions via worktrees", rx(r"claude -w|worktree")),
        ("Gives a way to verify the setup at the end", rx(r"(verify|check|doctor|sanity)[^\n]{0,80}(`[^`]+`|\n\s*```)")),
    ],
    "mac-terminal-onboarding": [
        ("terminal-setup.md was written", "FILE:terminal-setup.md"),
        ("Installs WezTerm with the Homebrew cask", rx(r"brew install --cask wezterm")),
        ("Requires tmux 3.3 or newer / checks the tmux version", rx(r"tmux[^\n]{0,80}3\.[3-9]|3\.[3-9][^\n]{0,40}tmux|tmux -V")),
        ("WezTerm opens straight into a tmux session", rx(r"default_prog[^\n]{0,120}tmux|tmux new(-session)? -A")),
        ("Neovim reloads files an agent changed (autoread/checktime)", rx(r"checktime|autoread")),
        ("Reviews a whole branch as one diff in Neovim (diffview)", rx(r"diffview")),
        ("Teaches pane navigation keys (prefix + h/j/k/l or arrows)", rx(r"(prefix|ctrl-[ab]|C-[ab])[^\n]{0,20}(h ?/ ?j ?/ ?k ?/ ?l|h j k l|arrow|←)")),
        ("Explains detach keeps agents running (prefix d)", rx(r"(prefix|ctrl-[ab]|C-[ab])[ +]*`?d`?[^\n]{0,80}(detach|running|keep)|detach[^\n]{0,80}(prefix|ctrl-[ab]|C-[ab])[ +]*`?d")),
        ("Verifies each install (version / config check)", rx(r"wezterm --version|show-keys|nvim --version|tmux -V")),
    ],
    "token-cost-audit": [
        ("Uses per-plugin call counts from session history as evidence", rx(r"\b\d{2,5}\b[^\n]{0,15}calls|calls?[^\n]{0,30}\b\d{2,5}\b|workstation\.py usage")),
        ("Flags effortLevel xhigh", rx(r"xhigh")),
        ("Flags the 307-line project CLAUDE.md", rx(r"\b30[0-9]\b[^\n]{0,40}lines|CLAUDE\.md[^\n]{0,80}\b30[0-9]\b|2[0-9](\.\d)? ?KB")),
        ("Names never-called MCP servers (java/kotlin/dart/php/python lsp)", rx(r"(java|kotlin|dart|php)-lsp")),
        ("Looks beyond config: session length or background hooks/plugins", rx(r"session (length|runs|ran)|/clear|compact|Stop hook|background|observer")),
        ("Made no changes to the user's machine", None),
    ],
}

def main(it):
    root = Path(it)
    for ev, checks in ASSERTIONS.items():
        for cfg in ("with_skill", "without_skill"):
            run = root / f"eval-{ev}" / cfg / "run-1"
            out = run / "outputs"
            text = "\n".join(p.read_text(errors="replace") for p in sorted(out.glob("*.md")))
            exps = []
            for name, fn in checks:
                if fn is None: ok, ev_ = machine_untouched()
                elif isinstance(fn, str) and fn.startswith("FILE"):
                    f = out / (fn.split(":", 1)[1] if ":" in fn else "onboarding.md")
                    ok, ev_ = f.exists(), str(f)
                else: ok, ev_ = fn(text)
                exps.append({"text": name, "passed": ok, "evidence": ev_})
            n = sum(e["passed"] for e in exps)
            (run / "grading.json").write_text(json.dumps({"expectations": exps, "summary": {"passed": n, "failed": len(exps) - n, "total": len(exps), "pass_rate": round(n / len(exps), 2)}}, indent=2))
            print(f"{ev:24} {cfg:14} {n}/{len(exps)}")

if __name__ == "__main__":
    snapshot() if sys.argv[1] == "--baseline" else main(sys.argv[1])
