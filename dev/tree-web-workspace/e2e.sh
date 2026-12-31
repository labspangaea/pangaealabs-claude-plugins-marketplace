#!/bin/bash
# The installed skill end to end, from `tw up` to the page: a copy of plugins/tree-web/skills run
# through its launcher from any folder, on a temporary HOME, with stand-ins for glab, gitleaks and the
# judge. The page is read as a browser that was let in reads it: with the token its link gives, once.
# Prints a line per check; exit 1 when one fails. Needs bun, git, curl and,
# without TREE_WEB_APP_REPO, the network. TREE_WEB_PORT (4417) must
# be free.
set -u
top=$(cd "$(dirname "$0")/../.." && pwd)
tmp=$(mktemp -d)
export HOME="$tmp/home" TREE_WEB_PROFILE=work TREE_WEB_PORT="${TREE_WEB_PORT:-4417}"
export TREE_WEB_GLAB="$tmp/bin/glab" TREE_WEB_JUDGE="$tmp/bin/judge" TREE_WEB_GITLEAKS="$tmp/bin/gitleaks"
unset TREE_WEB_ROOT CLAUDE_CONFIG_DIR
page="http://localhost:$TREE_WEB_PORT"
skills="$HOME/.agents/skills"
# The checkout TREE_WEB_APP_REPO names, else the app `tw up` fetches, as for a user.
export TREE_WEB_APP="${TREE_WEB_APP_REPO:-}"
up=
failed=0
# Only the server this run started: a `tw up` that failed may have met another one on the port.
trap '[ -n "$up" ] && tw down >/dev/null 2>&1; rm -rf "$tmp"' EXIT

tw() { "$skills/tree-web/tw" "$@"; }
# check <what> <pattern> <command…>: the command ends with exit 0 and what it prints matches
check() {
  local what=$1 pattern=$2 out code
  shift 2
  out=$("$@" 2>&1)
  code=$?
  if [ $code = 0 ] && grep -qE -- "$pattern" <<<"$out"; then
    echo "✓ $what"
  else
    failed=1
    printf '✗ %s (exit %s)\n%s\n' "$what" "$code" "$(head -c 1500 <<<"$out")"
  fi
}
# read_page <path>: as the page's own requests, with its token
read_page() { curl -sSf -H "X-Tree-Web-Token: $token" "$page$1"; }

mkdir -p "$skills" "$tmp/bin" "$tmp/repo/src"
cp -R "$top/plugins/tree-web/skills/." "$skills"
cat >"$TREE_WEB_GLAB" <<'EOF'
#!/bin/sh
case "$2" in
  */notes*) echo '[]' ;;
  *) echo '{"iid":7,"state":"opened","created_at":"2026-12-01T09:00:00Z","author":{"username":"dana","name":"Dana"},"title":"Orders list is slow","description":"The list takes 4 s.","labels":["bug"],"web_url":"https://gitlab.example.com/group/demo/-/issues/7"}' ;;
esac
EOF
cat >"$TREE_WEB_JUDGE" <<'EOF'
#!/usr/bin/env bun
const { items } = JSON.parse(await Bun.stdin.text());
console.log(JSON.stringify({ ms: 1, results: items.map((i) => ({ id: i.id, breached: false, verdicts: [] })) }));
EOF
printf '#!/bin/sh\ncat >/dev/null\necho "[]"\n' >"$TREE_WEB_GITLEAKS"
chmod +x "$tmp"/bin/*
echo 'export const list = () => MARKER;' >"$tmp/repo/src/a.ts"
git() { command git -C "$tmp/repo" -c user.name=t -c user.email=t@t -c commit.gpgsign=false -c core.hooksPath=/dev/null "$@"; }
git init -q -b main && git add . && git commit -qm one
git remote add origin git@gitlab.example.com:group/demo.git
cat >"$tmp/flow.tree.json" <<'EOF'
{"kind":"flow","title":"GET /orders","issue":7,"repo":"app",
 "nodes":[{"id":"list","label":"list()","at":{"file":"src/a.ts","find":"MARKER"},"values":[{"who":"all","now":"4 s","to":"0.4 s"}],"ask":["q1"]}],
 "questions":[{"id":"q1","level":"list","text":"Page the list?","options":[
  {"id":"a","label":"Page it","recommended":true,"apply":[{"node":"list","set":{"change":"20 a page"}}]},
  {"id":"b","label":"Leave it","apply":[{"node":"list","set":{"keep":"one list"}}]}]}]}
EOF

cd / || exit 1 # any folder will do
if ! link=$(tw up 2>"$tmp/up.err" | grep -oE "$page/enter#[A-Za-z0-9_-]+"); then
  echo "✗ tw up gave no link"
  cat "$tmp/up.err"
  exit 1
fi
up=1
echo "✓ tw up prints a link"

# What the link's page does: its code buys the token, once.
enter() {
  curl -sS -w '\n%{http_code}' -H "Origin: $page" -H 'Content-Type: application/json' \
    -d "{\"code\":\"${link#*#}\"}" "$page/enter"
}
status() { curl -sS -o /dev/null -w '%{http_code}' "$page$1"; }
token=$(enter | sed -nE 's/.*"token" *: *"([^"]+)".*/\1/p')
[ -n "$token" ] || { echo '✗ the link gave no access'; exit 1; }
check 'the link works once' '^40[0-9]$' enter
check 'without access there is no API' '^401$' status /api/sessions

check 'the templates are installed too' 'the user decides: go or no-go' tw template release
check 'new-session' "$page/\?s=be-7" tw new-session be-7 --issue app#7 --repo "app=$tmp/repo@main" \
  --step "test=echo ' 1 pass'; echo ' 0 fail'"
check 'new-window' '^be-7:2$' tw new-window be-7 plan
check 'split-window draws a tree' '"ok": true' tw split-window be-7:2 flow "$tmp/flow.tree.json"
check 'decide' '"ok": true' tw decide be-7:2.flow q1 a
check 'tree --ascii has the decision' '20 a page' tw tree be-7:2.flow --ascii
check 'run a step' '1 pass' tw run be-7 test
check 'mr --draft writes the text' 'Request flow \(resolved\): GET /orders' tw mr be-7 app --draft --tree 2.flow
check 'brief' 'be-7' tw brief be-7

check 'the page names its profile' '<meta name="tw-profile" content="work"' read_page '/?s=be-7'
check 'the page has its command' '<meta name="tw-cli" content="[^"]*/app/tree-web"' read_page /
app=$(read_page / | sed -nE 's/.*name="tw-cli" content="([^"]*)".*/\1/p')
check 'that command runs' '^tree-web up' sh -c "$app --help"
check 'page.js is built' 'user:waiting' read_page /page.js
check 'the API lists the session' '"id": ?"be-7"' read_page /api/sessions
check 'the API has the tree' '20 a page' read_page '/api/s/be-7/w/2-plan/1-flow.tree.json'
check 'the API has the chat' '"kind": ?"run"' read_page /api/s/be-7/chat
exit $failed
