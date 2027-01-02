#!/bin/sh
# What Claude Code's hooks run, with their event on stdin:
#   live.sh          the line under the page's windows gets to know of the event
#   live.sh resumed  (SessionStart) a conversation that had ended is on its session again
#   live.sh ended    (SessionEnd)
#   live.sh wait     waits for the page's next message and wakes Claude with it (exit 2)
#   live.sh wait resumed  (SessionStart) the same, also when the conversation had ended or the app was away
# A conversation that no tw put on a session has no file <root>/.live/<its id>: this ends then, and has
# started nothing. All that is from outside stays a value; whatever fails, it is silent and exits 0.
LC_ALL=C
export LC_ALL
mode=$1
kinds=x
[ "$mode" != resumed ] || kinds=.over
[ "$*" != 'wait resumed' ] || kinds='x .away .over'
id=$CLAUDE_CODE_SESSION_ID
case $id in '' | *[!A-Za-z0-9-]*) exit 0 ;; esac
base=$HOME/.cache/tree-web
if [ -n "$TREE_WEB_ROOT" ]; then set -- "$TREE_WEB_ROOT"; else set -- "$base/work" "$base/personal"; fi
for root; do
  file=$root/.live/$id
  for kind in $kinds; do
    [ ! -f "$file${kind#x}" ] || break 2
  done
  # It ends while the app is off: its watch has to go as well.
  [ "$mode" != ended ] || [ ! -f "$file.away" ] || mv -f "$file.away" "$file.over" 2>/dev/null
  root=
done
[ -n "$root" ] || exit 0
command -v bun >/dev/null 2>&1 || exit 0
# The profile is the one that has the file, whatever this environment says.
[ -n "$TREE_WEB_ROOT" ] || export TREE_WEB_PROFILE="${root##*/}"
if [ "$mode" = wait ]; then
  # `claude -p` would not end before its watch does. An older Claude Code says neither.
  [ "$CLAUDE_CODE_SESSION_ATTENDED" = 1 ] && [ -n "$CLAUDE_PID" ] || exit 0
  # One is there already: its process id and its Claude Code's are the first line. After a crash the first
  # may be another program's.
  if [ -f "$file.wait" ]; then
    read -r pid claude <"$file.wait"
    [ "$claude" = "$CLAUDE_PID" ] || pid=
    case $pid in '' | *[!0-9]*) ;; *) kill -0 "$pid" && exit 0 ;; esac
  fi 2>/dev/null
fi
# All of it is read before Claude Code goes on, and nothing keeps its pipe open.
{ event=$(cat); } 2>/dev/null
# As `tw` does it: no bunfig.toml of the current folder names code to run.
cd "${0%/*}/agent" 2>/dev/null || exit 0
if [ "$mode" = wait ]; then
  printf '%s' "$event" | bun --no-env-file live.ts wait
  [ $? -ne 2 ] || exit 2
  exit 0
fi
{ printf '%s' "$event" | bun --no-env-file live.ts; } >/dev/null 2>&1 &
exit 0
