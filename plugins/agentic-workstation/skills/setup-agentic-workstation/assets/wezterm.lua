-- agentic-workstation starter WezTerm config. Hot-reloads on save.
-- Every window opens straight into one tmux session ("main"), so closing WezTerm never stops an
-- agent and reopening it lands you back where you were.
local wezterm = require 'wezterm'
local config = wezterm.config_builder()

config.color_scheme = 'Tokyo Night'
config.font_size = 14
config.scrollback_lines = 50000
config.hide_tab_bar_if_only_one_tab = true -- tmux owns tabs and panes
config.audible_bell = 'Disabled'           -- tmux flags the waiting window instead

-- Login shell so Homebrew / ~/.local paths are on PATH before tmux starts.
local shell = os.getenv('SHELL') or '/bin/sh'
config.default_prog = { shell, '-l', '-c', 'tmux new-session -A -s main' }

-- WSL: WezTerm runs on Windows (this file goes in %UserProfile%). default_prog above only covers the
-- local domain; WSL domains carry their own default_prog, so tmux is set there. Uncomment, and use
-- the distro name from `wsl -l`:
-- config.wsl_domains = wezterm.default_wsl_domains()
-- for _, d in ipairs(config.wsl_domains) do
--   d.default_prog = { 'bash', '-lc', 'tmux new-session -A -s main' }
-- end
-- config.default_domain = 'WSL:Ubuntu'

return config
