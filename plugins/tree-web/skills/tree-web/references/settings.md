# Settings, environment variables, GitHub and GitLab

## `tw config`

The profile's settings, in `<root>/config.json`. `unset` also takes a whole group (`deploy`, `jira`).

| Key | What |
|---|---|
| `hosts.<host name>` | `github` or `gitlab`, for a self-hosted one whose name and logins don't say |
| `deploy.<repo>` | the URL of a JSON whose `version` is the commit that repo's dev app runs |
| `jira.base` | what a Jira key is appended to |
| `jira.keys` | the projects whose keys are links, comma-separated. Both Jira settings are needed |

Every read checks the whole file: a bad value or an unknown key in it is exit 1 and names the file. `set`
with a bad value is exit 1 and changes nothing; an unknown key is exit 2.

## Environment variables

| Variable | Default: work · personal | What |
|---|---|---|
| `TREE_WEB_PROFILE` | the folder name of `CLAUDE_CONFIG_DIR` (`.claude-work`, `.claude-personal`), else `work` | the profile; any other value exits 2, whatever the verb |
| `TREE_WEB_ROOT` | `~/.cache/tree-web/work` · `…/personal` | `<root>`, replaced whole (the profile still picks the ports) |
| `TREE_WEB_PORT` | 4317 · 4327 | the page's port (0: any free port, for tests; starting the app needs a fixed one) |
| `TREE_WEB_LAN_PORT` | 4318 · 4328 | phone mode's https listener |
| `TREE_WEB_SETUP_PORT` | 4319 · 4329 | phone mode's setup listener (http) |
| `TREE_WEB_HOST` | `scutil --get LocalHostName` on macOS, else the host name up to its first dot; lowercased, with `.local` added | phone mode's host name, replaced whole |
| `TREE_WEB_APP` | none | only for developing the app: a checkout of it to run, unchecked, in place of the fetched one. Never set it to get past a failed fetch |

## GitHub and GitLab

A repo's host comes from its `origin`: the setting `hosts.<host name>`, else the name (`github.com`,
`*.ghe.com`, or `github` or `gitlab` as a part of it), else the one of `gh` and `glab` that is
signed in there. When none tells, `collect` is ✗ with the `tw config set` to run. An alias of
`~/.ssh/config` for github.com or gitlab.com counts as that host. GitHub goes through `gh`, GitLab
through `glab` (`TREE_WEB_GH` and `TREE_WEB_GLAB` name others; which host a repo is on, the running app
finds out with the ones it was started with), each with the login that is active:
when it can't see the repo, the error names that login, the others and the command to switch.

- **Images:** at most 10 MB each, only from the host's own attachment addresses. On GitHub these are
  read through the signed addresses GitHub puts in an issue's rendered text; on GitHub Enterprise one that needs a
  browser's login keeps its link.
- **Uploads:** GitHub has no command to upload an image. The user drops it into a comment box there
  and copies the markdown or `<img>` tag, which `uploads.json` takes; or leave the screens out.
