-- agentic-workstation: Neovim beside a coding agent.
-- Installed as ~/.config/nvim/plugin/agent-review.lua; Neovim loads every file in plugin/ on
-- startup, after init.lua, so this works with any config (kickstart, LazyVim, hand-written).
-- Remove it by deleting this file.

-- 1. Reload files the agent changed on disk. FocusGained fires when you switch to this tmux pane
--    (tmux needs `set -g focus-events on`); BufEnter / CursorHold catch the rest. Buffers with
--    unsaved edits are not overwritten: Neovim asks instead.
vim.o.autoread = true
vim.api.nvim_create_autocmd({ 'FocusGained', 'BufEnter', 'CursorHold' }, {
  desc = 'Reload files changed outside Neovim (agent edits)',
  group = vim.api.nvim_create_augroup('agent-review-reload', { clear = true }),
  callback = function()
    if vim.fn.mode() ~= 'c' and vim.fn.getcmdwintype() == '' then vim.cmd 'checktime' end
  end,
})

-- 2. diffview.nvim: review a branch or the agent's uncommitted work as one diff.
--      :DiffviewOpen                     uncommitted changes
--      :DiffviewOpen origin/main...HEAD  everything this branch changed
--      :DiffviewClose                    back to normal
--    Installed here only with Neovim's built-in plugin manager (vim.pack, 0.12+). A lazy.nvim
--    config (LazyVim) manages its own plugins: add { 'sindrets/diffview.nvim' } to its specs.
if vim.fn.exists ':DiffviewOpen' == 0 and not package.loaded['lazy'] and vim.pack then
  vim.pack.add { 'https://github.com/sindrets/diffview.nvim' }
end
