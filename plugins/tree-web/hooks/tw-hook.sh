#!/bin/sh
# Runs `tw hook` on Claude Code's event (stdin). Says nothing and exits 0 where tree-web was never
# used, where bun is missing and when anything fails: a hook must never get in a session's way.
[ -d "${TREE_WEB_ROOT:-$HOME/.cache/tree-web}" ] || exit 0
command -v bun >/dev/null 2>&1 || exit 0
"${0%/*}/../skills/tree-web/tw" hook 2>/dev/null
exit 0
