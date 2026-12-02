# Phase 1: terminal-first (WezTerm, tmux, Neovim)

Read this when the user is on phase 1, asks what any of the three tools are, or needs install
commands for their platform.

## 1. What each layer is

```
┌─ terminal emulator (WezTerm / iTerm2 / Windows Terminal) ─ the app window ─────┐
│ ┌─ tmux ─ sessions, windows (tabs) and panes, owned by a background server ──┐ │
│ │ ┌ pane: claude ─────┐ ┌ pane: nvim ───────┐ ┌ pane: shell / logs ───────┐ │ │
│ │ └───────────────────┘ └───────────────────┘ └───────────────────────────┘ │ │
│ └─────────────────────────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────────────────┘
```

- **WezTerm (terminal emulator).** Draws the window. Part of phase 1, not optional: the workflow
  standardises on it because one Lua config (`~/.wezterm.lua`, hot-reloaded) works on macOS, Linux
  and Windows, so every machine and every teammate gets the same setup. It also avoids iTerm2's
  native-tmux mode, where `claude --tmux` opens iTerm panes and your tmux config doesn't apply. Keep
  the old terminal installed; just make WezTerm the one agents run in.
- **tmux.** The layer that matters for agents. Sessions live in a server process, not in the
  window, so:
  - closing the window, a crashed GUI, or a dropped SSH connection does not stop a running agent;
  - `tmux attach` reattaches from another machine, or from a phone over SSH;
  - one tmux **window** per Claude Code session, each in its own git worktree, gives parallel
    agents you switch between with `prefix + 1..9`;
  - the status bar flags a window whose agent rang the bell, i.e. who needs you.
  Default tmux is plain and awkward; the starter config in `assets/tmux.conf` fixes the worst of it.
- **Neovim.** A keyboard-only editor that runs in a pane next to the agent, so reviewing what an
  agent changed never needs the mouse or another app. Part of phase 1: install it even if the user
  keeps VS Code or JetBrains for bigger work. Verify with `nvim --version` (check it against the minimum in LazyVim's README;
  `command -v nvim` should be the package manager's, e.g. `/opt/homebrew/bin/nvim`). For a config,
  point them at a distribution (LazyVim, `git clone https://github.com/LazyVim/starter
  ~/.config/nvim` after backing up any existing `~/.config/nvim`) rather than a hand-built one;
  learning the keys is the real cost.

## 2. Install commands

Show the command, get a yes, then run it. Never pipe a remote script into a shell for these; every
one is available from the platform package manager.

| Tool | macOS (Homebrew) | Debian / Ubuntu / WSL | Fedora |
|---|---|---|---|
| tmux | `brew install tmux` | `sudo apt install tmux` | `sudo dnf install tmux` |
| Neovim | `brew install neovim` | see note | `sudo dnf install neovim` |
| WezTerm | `brew install --cask wezterm` (see below) | wezterm.org/install/linux.html | wezterm.org/install/linux.html |
| gh | `brew install gh` | GitHub's apt repo (cli.github.com) | `sudo dnf install gh` |

- **WezTerm on macOS** (source: wezterm.org/install/macos.html#installing-on-macos). Pick one:
  - Homebrew, stable: `brew install --cask wezterm`. Upgrade with `brew upgrade --cask wezterm`.
  - Homebrew, nightly: `brew install --cask wezterm@nightly`. Uninstall an old `wezterm-nightly`
    cask first. A plain `brew upgrade` skips it, so upgrade with
    `brew upgrade --cask wezterm@nightly --greedy-latest`.
  - MacPorts: `sudo port selfupdate && sudo port install wezterm`.
  - No package manager: download the stable or nightly `WezTerm-macos-*.zip` from wezterm.org,
    unzip it and drag `WezTerm.app` into `/Applications`.

  It's a universal binary (Apple Silicon and Intel), notarized, and runs on Mojave or later. The
  Homebrew install passes Gatekeeper as is; a hand-downloaded zip may need right-click → **Open**
  once. Verify: `/Applications/WezTerm.app/Contents/MacOS/wezterm --version` and
  `spctl -a -vv /Applications/WezTerm.app` (expect `accepted`, `Notarized Developer ID`).
  The Homebrew cask links `wezterm` into `$(brew --prefix)/bin`, so the CLI just works (check:
  `command -v wezterm`). Only for a zip or MacPorts install is it missing from PATH; then add this
  to `~/.zshrc` after a backup:

  ```bash
  export PATH="$PATH:/Applications/WezTerm.app/Contents/MacOS"
  ```

  Stable has been `20240203-110809-5046fc22` for a long time; nightly is where fixes land. Stay on
  stable unless a bug you hit is fixed only in nightly.
- **WezTerm config.** `workstation.py wezterm-conf` previews `assets/wezterm.lua`; `--apply`
  writes it to `~/.wezterm.lua`, and refuses if that or `~/.config/wezterm/wezterm.lua` exists (then
  show the user which starter lines theirs lacks and offer to add them after a backup). The starter
  opens every window straight into one tmux session, `main`, through the login shell, so closing
  WezTerm never stops an agent and reopening it lands back where you were. Verify before saying it
  works: `wezterm --config-file ~/.wezterm.lua show-keys` exits 0, then open WezTerm and check
  `tmux list-clients -t main` shows it. On WSL, uncomment its `default_domain` line and copy it to
  `%UserProfile%\.wezterm.lua` on the Windows side.

- **tmux version: 3.3 or newer.** The starter config uses `allow-passthrough` (3.3+) and
  `terminal-features` (3.2+); older tmux stops at those lines with "invalid option". Homebrew and
  Fedora ship current tmux. Ubuntu 22.04 `apt` is 3.2a and Debian 11 is 3.1c: there, use Homebrew on
  Linux (`brew install tmux`), or upgrade the distro (Ubuntu 24.04 ships 3.4). Verify after
  install: `tmux -V`, and `command -v tmux` should be the package manager's (e.g.
  `/opt/homebrew/bin/tmux`). Upgrade with `brew upgrade tmux`; a running tmux server keeps the old
  binary until every session is closed (`tmux kill-server`), so tell the user before suggesting it.
- **Neovim on Ubuntu:** the `apt` package lags well behind and is often too old for LazyVim.
  Prefer the official release tarball / AppImage from the Neovim GitHub releases, or Homebrew on
  Linux. Check `nvim --version` after install.
- **WSL:** WezTerm runs on the Windows side (wezterm.org/install/windows.html, e.g.
  `winget install wez.wezterm`, or `scoop install wezterm` from the extras bucket); set `config.default_domain = 'WSL:Ubuntu'` (the distro name from
  `wsl -l`) so new tabs open in Linux. Put `.wezterm.lua` in `%UserProfile%`, not in WSL. tmux,
  Neovim, git and Claude Code go **inside** WSL. Keep repos and config in the Linux home (`~`), never under `/mnt/c`: file I/O
  there is several times slower and symlinks and file modes silently misbehave. Two config files
  matter before anything else:

  ```ini
  # Windows side: %UserProfile%\.wslconfig   (then: wsl --shutdown)
  [wsl2]
  memory=8GB                 # cap it; parallel agents plus Docker will otherwise take the host
  networkingMode=mirrored    # Windows 11 22H2+: localhost works both ways, survives VPN clients
  dnsTunneling=true

  # Linux side: /etc/wsl.conf   (sudo; then: wsl --shutdown)
  [boot]
  systemd=true               # services like docker start normally
  [interop]
  appendWindowsPath=false    # stops Windows node/npm/git shadowing the Linux ones
  ```

  Pick the memory cap from the laptop's RAM (about half). After installing Claude Code inside WSL,
  run `claude doctor` and `/terminal-setup` (Shift+Enter for newlines in the terminal).
- **No admin rights** (locked-down corporate laptops): Homebrew needs a writable prefix; on Linux
  the Neovim tarball and a user-local tmux build work from `~/.local`. Say what needs IT approval
  instead of working around policy.

## 3. tmux starter config

`scripts/workstation.py tmux-conf` (dry run) prints `assets/tmux.conf`; `--apply` writes it to
`~/.tmux.conf`, and refuses if `~/.tmux.conf` or `~/.config/tmux/tmux.conf` already exists. When
one exists, read it, show the user which starter settings it lacks, and offer to append only those
lines after a backup (`cp ~/.tmux.conf ~/.tmux.conf.bak-$(date +%Y%m%d%H%M%S)`).

What the starter sets: prefix `Ctrl-a`; mouse on; windows numbered from 1; splits (`|`, `-`) and
new windows that open in the current directory (the current worktree); `h/j/k/l` pane moves;
`prefix r` reloads; low escape time and focus events for Neovim; true colour; a bell-flagged
window highlighted in the status bar.

For the bell to mean "an agent is waiting on you", set Claude Code's notifications to the terminal
bell in `/config` (setting `preferredNotifChannel`: `terminal_bell`, or `iterm2_with_bell` on
iTerm2; the default `auto` does not ring). The doctor reports the current value.

On iTerm2, `claude --tmux` opens iTerm2's **native** tmux panes, where your `~/.tmux.conf` status
bar and bell highlight don't apply; use `claude -w <name> --tmux=classic` to get the real tmux
setup. iTerm2's own notifications only reach through tmux with `allow-passthrough on` (in the
starter config).

## 4. Neovim beside the agent

Neovim's job in this workflow is reading what the agent changed. Two settings make that work, both
in `assets/nvim-agent.lua`. `workstation.py nvim-conf` previews it; `--apply` drops it in as
`~/.config/nvim/plugin/agent-review.lua` (honours `XDG_CONFIG_HOME` and `NVIM_APPNAME`). Neovim
loads every file in `plugin/` after `init.lua`, so it works with any config without editing
`init.lua`, and removing it is deleting one file. It refuses to overwrite, and says there is nothing
to add when the config already calls `checktime`. The doctor's "Neovim reloads agent edits" line
shows which. What the file does:

**Reload files the agent changed.** Without this, a file open in Neovim stays stale after the agent
edits it. `FocusGained` fires when the user switches to the Neovim pane (tmux needs
`focus-events on`, which the starter config sets):

```lua
vim.o.autoread = true
vim.api.nvim_create_autocmd({ 'FocusGained', 'BufEnter', 'CursorHold' }, {
  desc = 'Reload files changed outside Neovim',
  group = vim.api.nvim_create_augroup('agent-reload', { clear = true }),
  callback = function()
    if vim.fn.mode() ~= 'c' and vim.fn.getcmdwintype() == '' then vim.cmd 'checktime' end
  end,
})
```

Testing it: `:checktime` run from an autocommand is postponed until Neovim next waits for input
(`:help :checktime`), so a headless script that reads the buffer straight after firing the event
sees the old text and looks like a failure. Test against a running instance instead
(`nvim --listen <sock>`, change the file, `nvim --server <sock> --remote-expr 'execute("doautocmd
FocusGained")'`, then read `getline(1)`).

**Review a branch as one diff, not file by file:** diffview.nvim
(`github.com/sindrets/diffview.nvim`). The drop-in installs it with Neovim 0.12's built-in manager
(`vim.pack`) unless it is already loaded or the config uses lazy.nvim, which manages its own
plugins: there, add a `{ 'sindrets/diffview.nvim' }` spec. When the config already had `checktime`
and `nvim-conf` added nothing, add diffview the same way by hand.

| Review step | Command |
|---|---|
| the agent's uncommitted changes | `:DiffviewOpen` |
| everything the branch changed | `:DiffviewOpen origin/main...HEAD` |
| next / previous change in a file | `]c` / `[c` |
| back to normal | `:DiffviewClose` |

Read in Neovim, tell the agent what to change; editing a file the agent is editing at the same time
means one of you overwrites the other.

**Keep the config in the user's own git repo.** A config cloned from kickstart.nvim or the LazyVim
starter still has the template as `origin`. Point `origin` at a repo of the user's own (private to
start), keep the template as `upstream` for updates, and **track the plugin lockfile**
(`nvim-pack-lock.json` for `vim.pack`, `lazy-lock.json` for lazy.nvim) so a bad plugin update can be
rolled back. kickstart.nvim's `.gitignore` ignores `nvim-pack-lock.json`, and says to un-ignore it in
a personal copy. Before the first push: the template clone is often shallow (`git fetch
--unshallow <template-url>`, or GitHub rejects the push), and scan the files for tokens and internal
hostnames.

## 5. First-day keys to teach

| Do | Keys (starter config) |
|---|---|
| start / reattach | `tmux new -s work` / `tmux a -t work` |
| new window (new agent session) | `prefix c` |
| jump to window N | `prefix N` |
| pick a session from a list (one per module / agent) | `prefix s`: arrows + Enter; `x` kills the highlighted one |
| pick a window from a list (every window in every session) | `prefix w`: arrows + Enter; a window name of `[tmux]` there just means that pane is showing this list |
| split side by side / stacked | `prefix \|` / `prefix -` |
| move between panes | `prefix ←/↓/↑/→` (built in) or `prefix h/j/k/l` (starter config); both repeat: one prefix, then several presses; or click |
| next pane / last pane | `prefix o` (other: cycles) / `prefix ;` |
| jump to a pane by number | `prefix q`: a big number appears on each pane for 3 s (starter config; tmux default is 1 s); press the number |
| zoom a pane to full screen and back | `prefix z` |
| detach, leaving agents running | `prefix d` |
| scroll back | `prefix [` then arrows / `Ctrl-u`, `q` to leave |

The target shape: three or more Claude Code sessions, each in its own worktree and tmux session
(`claude -w <name> -n <name> --tmux`, see `workflow.md` §4), switched by keybind
(`tmux a -t <name>`, or `prefix s` to pick from a list), with the status bar showing which one is
waiting.
