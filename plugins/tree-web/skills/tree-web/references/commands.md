# tw: every verb, its output and its exit code

`tw` is the file of that name in the skill's own folder, as SKILL.md says; `tw --help` and `tw <verb>
--help` print the verbs, calls and flags. Here is what each does and prints in detail. Every command runs in a profile, `work`
or `personal`, which picks `<root>` and the ports below; each profile has its own server, serving
only its own sessions, and its own passkey and paired phones. The server listens on
`127.0.0.1:<port>` and the page is `http://localhost:<port>/?s=<s>` (localhost, not 127.0.0.1:
passkeys need a host name). Phone mode adds two listeners on the LAN, in the server: https on the
LAN port at `https://<host>.local` while a pairing code is live (`tw pair`, or Pair a phone on the
page) or a phone is paired, and http on the setup port only while a code is live, which serves only
the setup page and the authority to install. The verbs and flags are in `scripts/verbs.ts`;
the source of truth for shapes is the docblocks of `scripts/tw.ts`.

Contents:

- the environment variables, the run record, the exit codes and the table of verbs (below)
- [Session templates](#session-templates)
- [GitHub and GitLab](#github-and-gitlab)
- [Typed actions: `tw do`](#typed-actions-tw-do)
- [Result levels](#result-levels)
- [When a repo's folder is gone](#when-a-repos-folder-is-gone)
- [How `tw resume <query>` picks](#how-tw-resume-query-picks)
- [A resume whose branch the remote doesn't have](#a-resume-whose-branch-the-remote-doesnt-have)
- [A protected store branch](#a-protected-store-branch)
- [The newest 5 saves](#the-newest-5-saves)
- [`tw forget <s>`](#tw-forget-s)
- [A save in the store](#a-save-in-the-store)
- [Lessons from past sessions](#lessons-from-past-sessions)
- [The server's routes](#the-servers-routes)

| Variable | Default: work · personal | What |
|---|---|---|
| `TREE_WEB_PROFILE` | the folder name of `CLAUDE_CONFIG_DIR` (`.claude-work`, `.claude-personal`), else `work` | the profile; any other value exits 2, whatever the verb |
| `TREE_WEB_ROOT` | `~/.cache/tree-web/work` · `…/personal` | `<root>`, replaced whole (the profile still picks the ports) |
| `TREE_WEB_PORT` | 4317 · 4327 | the page's port (0: any free port, for tests; `up` needs a fixed one) |
| `TREE_WEB_LAN_PORT` | 4318 · 4328 | phone mode's https listener |
| `TREE_WEB_SETUP_PORT` | 4319 · 4329 | phone mode's setup listener (http) |
| `TREE_WEB_HOST` | `scutil --get LocalHostName` on macOS, else the host name up to its first dot; lowercased, with `.local` added | phone mode's host name, replaced whole |

A verb that runs a chain prints the run record as JSON: `{id, chain, steps: [{name, ok, ms,
note?}], output, ok, state, started, ended, pid, pane, re?, answered?, needs_summary}`. It leaves
out `input`, which you supplied; `<root>/<s>/runs/<id>.json` keeps it, and later your `summary`.
On ✗, `output` is null and the failing step's `note` says why, except for `run`, `ladder` and
`deploy`, whose output is kept.

- `needs_summary` is code's verdict on whether the card needs your summary: true for a `collect`,
  a tree put on a pane, and any ✗, ‼ or lost run, except a ladder's rungs (their record has
  `parent`).
- `re` is the page message the run was started for (`--re`). The chain marks that message
  working when it starts.
- `answered` says the chain also answered the message: a run or ladder for a page Run, a decide
  for an answer in words, and only when the run needs no summary. Otherwise answer it with
  `summarize --re` or `send --re`.

**Exit codes:** 0 done (✓, approved); 1 ✗, held by the guard, declined, expired or invalid;
2 a bad argument (or `TREE_WEB_PROFILE`); 3 not now (a step that runs alone is running, or one
would have to; `wait --minutes` with the run still running).

| Verb, example | Does | Stdout |
| --- | --- | --- |
| `up` / `down` | starts the profile's server detached unless `/health` answers, and waits until it does (exit 0), or until the server's process ends or 30 s pass (exit 1, with the end of `server.log`) / stops the profile's server by its pid file (`<root>/server.pid`, only when `ps` shows `tw.ts serve`). `up` names the profile and root on stderr first, and refuses a port something else holds, on 127.0.0.1 or `[::1]`. In work's own root it starts nothing (exit 1) while `~/.cache/tree-web` itself holds sessions of an older version, from before profiles: it names them, and that version converts them | `http://localhost:4317/enter#<code>` (personal's `:4327`), a link for one browser ([access](#access-to-the-page)) / `stopped (pid n)` or `not running` |
| `new-session be-21 --issue backend#21 --issue backend#22 --repo backend=<BE>@origin/main --repo frontend=<FE>@origin/main --step order-http="bun test …"` | the `collect` chain: pins each repo's sha; fetches each issue and all its comments, with `glab` or `gh` by the repo's host ([GitHub and GitLab](#github-and-gitlab)); guards them; downloads the images they show (`assets`); writes `session.json` and one pane per issue in window 0. `--issue`, `--repo` and `--step` repeat; `--step <repo>:<name>=…` picks the repo (default: the first). Run again, it refreshes: steps merge, the pane of an issue no longer given goes (other panes stay), and a step, the judge's mode or a close that came meanwhile is kept. `--template <name>` puts that template's route into the progress list ([templates](#session-templates)). With `on_remote: false` that repo's code links are 404: pin a sha that is on the remote | run JSON, output `{title, labels, notes, repos: [{name, sha, on_remote}], pane, issues?: [{ref, title, labels, notes, pane}], assets: {saved, failed}, guard: {run, checked, held}}`; the page URL to stderr |
| `template` / `template rca` | the templates of the profile, a line each / one in full ([templates](#session-templates)). A broken own file is exit 1 and names it; an unknown name is exit 2 | plain text |
| `new-window be-21 plan` | the next numbered window (never 9); an existing name is reused | `be-21:1` |
| `split-window be-21:1 ui-tree <file>.tree.json` | adds pane `ui-tree`, or replaces it in place. A `.tree.json` runs the `tree` chain (the pane changes only on ✓; a new pane's tree that is not valid prints its problems, exit 1, and leaves no run and no card); `.md` and `.log` are guarded and written. With `-` (stdin) the pane name carries the extension: `notes.md -`. A repo whose folder is gone is read elsewhere, as the `validate` step's note says ([folder gone](#when-a-repos-folder-is-gone)) | tree: run JSON, output `{ok, problems, ascii, questions: [{id, answered}], pane}`; else `{pane, guard}` |
| `brief be-21` | where a fresh conversation starts (after `/clear`): first `<s> · <title> · profile <p>`, then the session folder; a `watch:` line with the Monitor's command while no `tw watch` follows the session; a `progress:` line once the session has a list; with a template, what the window at hand and the next one need ([templates](#session-templates)); a `guard:` line while the guard can't run or its judge is off; the issues and the repos at their pinned sha, with their checkouts; a `folder gone:` line when one is not there, with the command to paste ([folder gone](#when-a-repos-folder-is-gone)); what a resume held, counted (`chat: 2 lines were held by the guard on a resume; …`, `files: left out on a resume: 2 files whose names were held; …`: no messages, nothing to answer); every window and its panes; what needs the user (pending approvals, open ❓; one answered in words that `waits for the guard` is neither open nor yours yet: don't ask or decide it); the page messages not answered yet, in the state the page shows (held and script lines too, and a failed Save and close's `save` line, whose `next:` is the summary of that save's run with `--re`); the last run of each step, the last ladder and deploy, and runs running, lost or to summarize; the MR panes (draft or final) and their approvals; the screens; then `next:`, the first thing to do (never a held or script line). Read-only: it writes nothing and acks nothing. Lists stop at 8 (`…and N more`) and texts at 160 characters; at most 6 KB. An unknown session exits 1, as in other verbs, and names the other profile when that has it | plain text |
| `watch be-21 [fe-16 …]` | the Monitor's command. First, each page message (`from: user`, with an `id`) that has neither an ack nor a reply, oldest first; then each new page line, as it is written. An approval's `answer` line is left out, unless it approved typed actions: then it carries `next`, the whole `tw do` command. A `merged` line (from the server: the host says a recorded request was merged; `repo`, `n`) carries `next`, the command that follows. After printing a message it appends a `delivered` ack (the page shows "✓✓ Delivered"), unless Claude already acked or answered it. A failed Save and close is a page line too (`kind: save`), handed on like any; the session stays open. Each has `next`, what to do about it, with the command (`scripts/hints.ts`), but an option that was applied and needs nothing more. A `decision` line also has `question` and the option's `label`. While no item of the session's list is `doing`, a text, a Run, a merge or an answer in words has `progress`, the command that says what you work on. While it runs it touches `<root>/.watching/<s>` every 5 s, which tells the page, `brief` and `sessions` that somebody watches. Exit 0 when stdout closes or its parent goes away, or once every session it follows was closed on the page (each after its `close` line is printed; after Save and close it carries `save: {run, level}`); 1 when a session folder is removed, or for an unknown session (at once); 2 for a closed one (at once) | one JSON line per page line, the chat line plus `s` |
| `run be-21 order-http [--detach] [--re <msg>]` | the `run` chain: the step from `session.json` runs with `sh -c` in its repo's work tree, streamed to `<n>-runs/<m>-<step>.log`; the failures and the result are read from the log. SIGINT/SIGTERM/SIGHUP stop the whole step and the run is still saved. `--detach` returns at once. Refused (exit 1, no run) when the folder of the step's repo is gone ([folder gone](#when-a-repos-folder-is-gone)) | output `{exit, ms, failures: [{kind, file?, line?, name}], result: {level, text, parts}, tail, pane, guard}`; ✗ when the exit is not 0. A run that needs no summary prints without `tail` (its record and the log pane keep it). `--detach`: `{id, chain, state: "running", pane, pid}` |
| `ladder be-21 order-http be-ci integration! [--keep-going] [--detach] [--re <msg>]` | the steps in this order, each as its own `run` (own card, log, result), under one `ladder` run; stops at the first ✗ unless `--keep-going`; `name!` runs alone. Refused before the first rung when the folder of any rung's repo is gone ([folder gone](#when-a-repos-folder-is-gone)) | output `{rungs: [{step, alone, run, level, text}], table}` (`table`: the whole ladder; an MR shows its own repo's rungs of it) |
| `wait be-21 <run-id> [--minutes n]` | waits for a run (a detached one) to end | the run JSON; `state: "lost"` when its process died; exit 3 with `{id, state: "running"}` after `--minutes` |
| `repoint be-21 frontend <path> [<repo> <path>]…` | the session reads and runs that repo in another checkout from now on: one of the same project that has the pinned commit (else exit 1 with what to do, and nothing changes). Steps, trees, answers and the pinned commit stay; no network. The page follows by itself | `<repo>: <path> (branch <b>)` |
| `step add be-21 [repo:]name="cmd"` | adds or replaces a step without collecting again; refuses a command that waits for the user ([steps from the store](#steps-from-the-store)) | `{steps: [names]}` |
| `step confirm be-21 [<code> \| --bell [--minutes 60]]` | the steps a resume brought that nobody confirmed here ([steps from the store](#steps-from-the-store)); no `--re` | `{steps: [{step, repo, cmd}], code, next}`; with the code `{confirmed: [names]}`; with `--bell` `{confirmed, answer, ask, reason?}`, exit 1 unless approved |
| `decide be-21:1.ui-tree q1 b [--re <msg>]` | the `decide` chain from the terminal: answers ❓1 with option b, applies its patches, renders again. With `--re` naming an answer in words, a ✓ decide answers it. A repo whose folder is gone is read elsewhere, as the `read` step's note says; with no other checkout the run is ✗ there and the tree stays as it was ([folder gone](#when-a-repos-folder-is-gone)) | output `{applied: {q, option, label}, open_questions, changed: [{node, before, after}], ascii, pane}` |
| `decide be-21:1.ui-tree q1 --new "<label>" [--set <node>.<field>="…"]… [--re <msg>]` | an answer in words: adds it as an option (the next free letter) with those patches, guarded, and picks it. Fields: `values` (JSON), `change`, `keep`, `exit`, `who`; an empty text removes one | as `decide` |
| `question be-21 "<text>" --option a="<label>" --option b="<label>" [--recommend a] [--context "<why it matters>"] [--priority high\|normal\|low] [--re <msg>]` | a plain question in the bell, as the next ❓ of pane `questions` in window `questions` (made when missing). The `tree` chain draws and guards it. No passkey: it approves nothing. The user picks an option (on a phone too) or, on the computer, answers in words. `--re` marks that page message working. Exit 3, with "ask in the terminal", when the session is closed or the page does not answer | the `tree` run's JSON |
| `sessions [--cwd <path>] [--json]` | the open sessions, the newest activity first; with `--cwd` those one of whose repos holds that folder. Read-only | one line each, or `[{s, title, page: up\|down, url, watch?}]`; `watch` (`no watch: …` on the line) is the Monitor's command, only while no `tw watch` follows the session |
| `hook` | what the plugin's `hooks/hooks.json` runs, with Claude Code's event on stdin: a line at `SessionStart`, a refusal of an `AskUserQuestion` dialog; nothing when no open session holds the folder, the page does not answer or the dialog's header is `terminal`. Always exit 0 | the hook's answer, or nothing |
| `summarize be-21 <run-id> ["text"\|-\|--file f] [--re <msg>]` | attaches your summary to a run (guarded), replacing an earlier one. `--re` names the page message it answers (exit 2 if no such message) | `{run, ts}` |
| `send be-21 ["text"\|-\|--file f] [--re <msg>]` | a chat line from you (guarded), shown as markdown (raw HTML escaped, unsafe links dropped, a link whose text is not its address followed by its host, a Copy button on each code block). `--re` names the page message it answers: the page marks that message Answered. Without it, as with `summarize`, stderr names each message still open and the `tw ack … done` that closes it | `{ts}`; `not_linked` names each bare `#n` or `!n` that stays text because no one repo has it, with what to write (`split-window` of an md pane too) |
| `progress be-21 "<item>"… todo\|doing\|done\|drop [--note "…"]` | what the page's progress window shows: sets items of the session's list, a new one last; `drop` takes one off. An item is named by its text (case and spaces aside) or its number in the list, which needs no guard check and so is the quick way. Several at once take one status; `--note` (one line, at most 200 characters) is for one item, stays while its status does, and `""` removes it. Anyone may set an item at any time, a subagent too: two at once both land. New texts are guarded; a held one changes nothing. Alone (`progress be-21`): the list, numbered | `4 of 12 done · doing: 5 … (12 min) · next: 6 …` |
| `ack be-21 <msg> received\|working\|done [--note "…"]` | how far you are with page message `<msg>` (its `id`, `m-<run id>`), for work that isn't a chain: a chain's `--re` writes `working` (and `done` when it answers), `tw watch` writes `delivered`. The page shows it under the message. `working` is refused (exit 2) on a `script` or `held` line, as is `--re` on a chain. The note is one line (≤ 200), guarded | `{ts}` |
| `shot be-21 <png> --screen "Manage Orders" --role "Admin Crew" --when before\|after\|dev [--note "…"]` | keeps a screenshot as a session image: a PNG as a lossless WebP at full size (every pixel the same, about a third of the bytes), so `asset` then ends in `.webp`; a JPEG as it is, and so is a PNG that would not get smaller, can't be decoded or has a side over WebP's 16383 px. `before`/`after` fill window `screens` (a before \| after table per screen and role), `dev` fills `deployment/dev-check.md` | `{asset, pane, shots}` |
| `mr be-21 backend --draft [--tree <n>.<pane>]… [--screen "S"]… [--what f] [--captures f] [--words f] [--followup f]` | the MR description from the session (`scripts/tw.ts` has the template) as pane `mr-backend` in window `ship`; parts still to write are `<!-- write: … -->`. Without `--tree`/`--screen` every tree of the repo that validates goes in, and every screenshot in a one-repo session (with two repos none: a screenshot records no repo); with either, only what they name (a named tree must be this repo's and validate, a named screen must exist: else exit 2). The test ladder is this repo's rungs of the newest ladder that ran any, else each of its steps' last run, else "No step of this repo ran." With a repo's folder gone its trees are read elsewhere, or no draft is written (exit 1; [folder gone](#when-a-repos-folder-is-gone)) | `{pane, file, text, assets: [{name, path}], screens_left_out: [screen]}` (each image to upload, as the session keeps it: a screenshot is often a `.webp`; the session's screens not in this text), and `elsewhere: [line]` when a tree's code was read in another checkout |
| `mr be-21 backend --final --uploads uploads.json --what f --captures f --words f [--tree …] [--screen …]` | the same with each image swapped for the GitLab markdown in `uploads.json` (`{"<asset name>": "![x](/uploads/…)"}`); refuses anything left to write or upload. Pass the draft's `--tree`/`--screen` again: it rebuilds from the session. It is the way after a yes in the terminal, whose cancelled ask `--ask` refuses: compare it with the pinned copy, `<root>/<s>/asks/<id>/<k>-<pane>.md`, where only the images may differ | `{pane, file, text, assets}`: post `file` |
| `mr be-21 backend --final --uploads uploads.json --ask <ask-id>` | the final from the draft that approval pinned (`ask --pin <n>.mr-backend`), not the live session: the approval must still hold (approved, its signature checked again, the copy unchanged), and only the images change. `--what`/`--tree`/… are refused with it (exit 2) | `{pane, file, text, assets}`: post `file` |
| `ask be-21 --action push\|mr\|comment\|close\|other --title "…" [--file detail.md\|-] [--pin <n>.<pane>]… [--minutes 60]` | asks the user on the page to approve an outward action and waits (run it in the background). The title and detail (≤ 16 KB) are guarded. The page on this Mac signs with its passkey, a paired phone with its own; `tw ask` checks the signature again against the passkeys it read when it asked (one set up since counts only for the local page, and only where it had none; a phone's must be set up before the ask, so a phone paired during an ask approves the next one). `--pin` (md panes only: an MR draft, a comment) copies each pane write-once to `<root>/<s>/asks/<id>/` after the guard read all of it in pieces it reads whole; the card shows the copies, and an approval counts only while every copy is unchanged | `{ask, action, answer: approve\|decline\|expired\|cancelled\|invalid, ts, proof?: "passkey", credential?, device?: {id, name}, pins?: [{pane, file, sha256}], reason?}`; `device` when it was approved on a paired phone; exit 0 only on approve. Post the `pins` files, nothing else |
| `ask --again be-21 <ask-id> [--minutes 60] [--re <msg>]` | an approval that expired, asked once more: a new record and signature for the same action, title, detail, pinned panes and typed actions. Exit 1, with what changed, unless its typed actions would be planned the same and every pinned pane and every session repo's commit is as when it was asked, or while the same text waits already. The page's Ask again sends the event that carries this command; `--re` marks it done once the new card is up | as `ask` |
| `mr be-21 backend --opened <url>` | records the MR or PR you opened: the server then reads its state every minute (read-only, quiet when offline, not for a closed session) and tells the chat and the watch once when it was merged. `tw do` records its own | `{opened, state}` |
| `ask be-21 --do actions.json --title "…"` | an approval of typed actions ([below](#typed-actions-tw-do)): code pins the commits and texts, adds the list to the detail, and the passkey signs both. `--action` may be left out | as `ask`, with `next` once approved: the whole `tw do` command |
| `do be-21 <ask-id> push <project> <branch> … [--uploads uploads.json]` | carries out exactly the actions that approval signed, in order, each once; the command must say the same actions, in words ([form](#the-command-says-what-it-does)), else exit 2 with the right command and nothing done. Stops at the first that fails, and goes on there when run again | `{done: [{action, url, before?}], failed?: {action, at, why}, next}`; exit 1 with `failed`, 3 while another `tw do` works on it |
| `ask --cancel be-21 <ask-id>` | the user answered in the terminal: the page's card says so, and the waiting `tw ask` ends with `cancelled` | `{ask, state}` |
| `deploy be-21 --app backend=<sha> --app frontend=<sha> [--minutes 30] [--detach] [--re <msg>]` | window `deployment`: fetches (and stops there, with git's message, when GitLab can't be reached), then polls each app's dev version URL (`config set deploy.<repo>`; none set: exit 2) every 30 s until dev runs a commit that contains the sha, or time runs out; logs every answer. Refused (exit 1, no run) when the folder of an app's repo is gone; one that goes while it waits ends it ✗ (`STOPPED` in the log; [folder gone](#when-a-repos-folder-is-gone)) | output `{apps: [{repo, target, deployed, state: deployed\|waiting\|rolling\|rolled-back\|reverted\|unreachable, after_ms?}], result, pane}` ([deploy](#what-tw-deploy-waits-for)); ✗ unless every app is deployed |
| `passkey reset` | forgets the local page's passkey (its entry in `<root>/passkeys.json`); the next one set up on the page is trusted. A phone's passkey goes with the phone (`revoke`) | `{removed}` |
| `pair` | phone mode, for every session of the profile (its server serves them all): makes `<root>/tls/` when needed (the authority once, named `tree-web <profile> on <host>`; one already there is kept; the host certificate again when missing, within 30 days of its expiry, made for another name or by another authority; each file a certificate and its key, 0600), then a one-time pairing code that replaces any earlier one, live 5 minutes, kept only as its SHA-256 in `<root>/pairing.json`. Stderr, for the person with the phone: the setup URL `http://<LAN IPv4>:4319/` (personal's 4329; install the authority once per phone), its SHA-256 to compare on the phone, and the pairing URL `https://<host>.local:4318/pair#<code>` (personal's 4328), each followed by its QR code (drawn for a dark terminal); first, a line when no server will act on it (the listeners run in the server): none running, a tree-web serving another root, or an older one without phone mode (`tw down`, then `tw up`). A paired phone answers the bell and nothing else: it sets up its own passkey (on its origin, RP ID `<host>.local`), approves or declines with it, and chooses a ❓'s option; a message, a run, words for a ❓, a kill or a close from it is 403 | `{host, lan_port, setup_port, setup_url, fingerprint, expires, server: up\|down\|other-root\|old}`; never the code |
| `devices` | the paired phones (`<root>/devices.json`) | `[{id, name, created, last_seen}]`; never the token or its hash |
| `revoke <device-id>` | forgets a paired phone and its passkey: its next request gets 401 and its open event stream ends; with no phone left and no code live, nothing listens on the LAN. An unknown id exits 1, a malformed one 2 | `{revoked, name, devices}` (`devices`: how many are left) |
| `render <f>.tree.json --repo <name>=<path>[@ref]… [--answer q1=b]…` | checks a tree.json at those commits and draws it, with the answers applied: no session, no issue, nothing written | the ASCII; each repo's commit on stderr. Exit 1: the tree's problems on stderr; 2: a bad argument |
| `tree be-21:1.ui-tree --ascii` | the tree's ASCII at the pinned sha. A repo whose folder is gone is read elsewhere, with a line on stderr that says where ([folder gone](#when-a-repos-folder-is-gone)) | the ASCII (problems to stderr, exit 1) |
| `changes be-21 [--base mr] --json` | every file whose work tree differs from HEAD, or with `--base mr` from the merge-base with each repo's base branch (the pinned remote branch, else `origin`'s default, else the only remote branch); the paths pass the guard. A repo with no such branch is in `no_base` and one git can't read in `failed`, each with a sentence and the command that helps; the others still show. Refused (exit 1) when the folder of any of the session's repos is gone ([folder gone](#when-a-repos-folder-is-gone)) | `{base, files: [{repo, path, state, add, del, hunks, deleted?}], guard: {run, held}}`; `deleted: true` when the work tree no longer has the file |
| `guard be-21 ["text"\|-] [--out]` / `guard --selftest` / `guard --install` | the guard on a text you fetched (or `--out`: are about to post) / each part of the guard, then the judge on one benign and one injected message, also while a usage limit is remembered / the judge's environment, made again (`tw up` makes it the first time) | the guard run (exit 1 when held) / `{ok, parts: {<part>: "ok"\|why not}, judge?}`, exit 1 when a part fails / progress on stderr |
| `guard be-21 --status` / `guard be-21 --on` | the session's LLM judge: `--status` prints it; `--on` turns it back on (a chat line from you; nothing when it is on). No verb turns it off: only the page does, with the user's passkey (`--off` exits 2). With it off, every guard skips the judge alone: redaction and code's holds still run, and the guard run records `judge: off` | `{s, mode, at?, by?, credential?}`; `--on` adds `changed` |
| `store` / `store set <url>` | the store, the git repo saves go to: `<root>/store.json` and its clone at `<root>/store/`. `set` first runs the public check: an anonymous `git ls-remote` on the URL's https form (`git@host:path` and `ssh://` map to `https://host/path`), with none of the user's or the system's git config, no credential and no prompt. An answer means anyone can read it: refused. Sign-in needed, not found or unreachable counts as private, and so does a path on this machine. Then the clone, partial and sparse (kept when its origin is that URL already; refused while the old clone holds commits not pushed; see "The clone" below), then `store.json` with `by: terminal`. Refused, exit 1: a public repo, a password or token in the URL (keep it in a credential helper), a remote helper (`<transport>::`), a relative path, a URL starting with `-`, one it can't clone. It takes `https://`, `ssh://`, `git@host:path`, `file://` and an absolute path. Last, with the store set, it looks whether a GitLab branch is protected against the user's push, and says so in `note` (below, "A protected store branch"). The page sets it with the local passkey instead (`page.md`) | `store`: `{url: null}`, or `{url, set, by: terminal\|page, clone, last: {commit, at, subject} \| null, ahead}` (`last`: the clone's newest commit, `save <s> <stamp> from <host>`; `ahead`: its commits not pushed) / `set`: `{url, set, by, cloned, note?}` (`note` when the store refused or ignored the partial clone, so it was cloned in full, and when a save's push would be refused or may be; both are joined with ` · `) |
| `config` / `config set <key> <value>` / `config unset <key>` | the profile's settings, `<root>/config.json` (`scripts/config.ts`): shows them / sets one / removes one, or a whole group (`deploy`, `jira`). It never asks anything. Keys: `hosts.<host name>` (`github` or `gitlab`, for a self-hosted one whose name and logins don't say), `deploy.<repo>`, the URL of a JSON whose `version` is the commit that repo's dev app runs; `jira.base`, what a Jira key is appended to; `jira.keys`, the projects whose keys are links, comma-separated. Every read checks the whole file: a bad value or an unknown key in it is exit 1 and names the file. `set` with a bad value is exit 1 and changes nothing; an unknown key or a wrong call is exit 2 | `{profile, file, config}`; stderr says so while only half of the Jira setting is there |
| `lessons` | counts what past sessions cost the user, compares it with the known lessons, and says what to propose ([lessons](#lessons-from-past-sessions)) | `{sessions, unreadable, propose: [{id, what, count, sessions, minutes, returned?, text?, window?, error?}], waiting: [{id, s}], to_file: [id], more, counts: [{id, count, sessions, state, minutes}]}` |
| `lessons add be-21 --from <msg> [--as <id>]` | keeps a page message as feedback, once, with the pane it quotes and the last chain that had failed, and acks it `done`; `--as`: one more hit of a feedback lesson. A held message is refused (exit 2) | `{id, count, state}` |
| `lessons propose be-21 <id> --title "<one line>" --file <text.md>` | checks the text ([below](#lessons-from-past-sessions)), writes it as pane `<id>` of window `lessons` and asks in the bell: File it, Not now, Never. Exit 1 when the text or the lesson is refused; 3 when the session is closed or the page does not answer | `{id, pane, q, private_words}` (`private_words`: how many it was checked against) |
| `lessons file <id> [--minutes 60]` | after File it: checks the text again, then `tw ask` with it pinned. Refused when the pane changed since. It posts nothing | as `ask` |
| `lessons set <id> open\|later\|declined\|filed\|fixed` | what the user said of a lesson, or what became of it | `{id, count, sessions, state, minutes}` |
| `save be-21` | the `save` chain: store, public (the check again, at every save), pull, read, code, runs, chat, asks, layout, assets, brief, content, guard, write, prune, index, commit, push. It holds the store's lock, so a save from the page waits its turn (up to 5 minutes, then exit 1). Pull: anything left uncommitted in the clone is thrown away, the remote fetched, the commits not pushed rebased onto it, and `sessions/<s>` added to what the clone checks out (git fetches its files then). Content hashes the session's own files (below); when that equals the newest save's `content`, and that save was made in this profile, the save is ✓ `<s> unchanged since <stamp>` and guard, write, prune, index and commit do nothing, each with the note `skipped: unchanged since <stamp>`; its push sends only commits an earlier save left waiting (`; pushed n commit(s) of an earlier save`, else skipped too). Otherwise it writes the images `sessions/<s>/assets/` lacks, then `sessions/<s>/<yyyymmdd-hhmmss>/` (UTC) whole or not at all (layout below), takes the session's saves past the newest 5 of this profile off the branch (prune: below, "The newest 5 saves"), rebuilds the index, commits `save <s> <stamp> from <host>` (with the user's git identity, else `tree-web@<host>`; no hook, no signature) and pushes. A push rejected because the remote moved is fetched, rebased (a conflict in `index.json` or `sessions.md` alone is regenerated) and tried again, up to 3 times; a conflict in another file (two machines saving the session in the same second) drops this save ("another save conflicts with this one in sessions/<s>/<stamp>: this save was dropped, save again"). A push refused because the store's branch is protected is not tried again: ✗, its note naming the setting the user changes (below, "A protected store branch"). Any other failure is ✗ too, and after either the commit stays in the clone for the next save to push. The guard: every file redacted, the run logs (`.log.md`) alone judged unless the session's judge is off (`guard.md`); a held file is `> Held by the guard (<label>)`, and a guard that can't run saves nothing. The guard's own records stay behind (`left_out`). No `--re`; no pane. Needs no summary unless ✗. On stderr, what the user has to know: the commits and files that stay on this machine, and what the guard held | run JSON, output `{dir, at, host, profile, unchanged, content, code: [{repo, branch, ahead, dirty, mr}], runs, chat, asks: {asks, pins}, layout: {windows, panes, logs, trees}, assets: {linked, written}, brief, guard: {checked, held, held_before, redactions, judge, judged}, left_out, pruned, index: {sessions, saves}, store: {url, branch, commit, pulled, discarded, tries}, result: {level, text}}`: `code` is where each repo's checkout stood (commits not pushed, dirty entries, the open MR; `missing: true` when it isn't there); `assets`, the images the save links and how many of them the shared folder did not have yet; `unchanged`, the stamp of the save this one equals, else null (then `dir` is that save's folder and `store.commit` null); `held_before`, how many texts an earlier resume held that the session, and so this save, lacks (`guard.md`; the result adds ` · n texts an earlier resume held are not in it`, on an unchanged save too, and the level stays as it was); `pruned`, the stamps of the older saves that left the branch with this one, newest first (the result adds ` · n older save(s) now only in the store's git history`; `[]` for an unchanged save); `result` is ▲ when the guard held a file |
| `forget be-21 [--redacted]` | frees this machine's disk of a closed session: saves it (the `save` chain, pushed, or nothing written when unchanged), then takes its saves out of the clone's checkout and deletes `<root>/<s>`. Below, "`tw forget <s>`": what goes for good, what a resume then holds, and each refusal. Exit 1, with one line on stderr and nothing removed, when refused; 2 without exactly one session. A chain or a `send` that ends just as the folder goes exits 1 with `no session <s>`, and leaves no folder | `{s, save, freed, gone: [path], back}`: `save`, the stamp of the save that has it; `freed`, the bytes of the folder; `gone`, the files in it that no save holds; `back`, the command that brings it back. With `--redacted` and a redacted file, in place of `freed`: `redacted`, `size`, `aside`, `until`, `remove` |
| `resume` | the store pulled (under the lock), then its sessions from `index.json`, newest first. Each session's title, issue and host pass the guard's in-check with the judge on: a held one reads `[held by the guard: <label>]`, its `url` null. Exit 1 with no store set or when the guard can't run; a flag without a session is exit 2 | `{store, branch, pulled, notes?, sessions: [{s, title, issue: "<repo>#<iid>", url, last, host, profile, state: open\|closed, saves, at: [<yyyymmdd-hhmmss>]}]}` (`at`: the stamp of each save on the store's branch, newest first, as `--at` takes it; `--at` takes an older one's too, from the store's history; `profile`: the last save's; `notes`: what the clone or the pull said, such as a clone made in full or turned sparse) |
| `resume <query> [--at <yyyymmdd-hhmmss>] [--repo <name>=<path>]… [--force]` | first the pick, in code: the store pulled under the lock, then the session the query names (below, "How `tw resume <query>` picks"). The words after `resume` are one query: `tw resume store growth` is `tw resume "store growth"`. An id the store holds is picked as it is, with nothing on stderr; a match prints `resume: "<query>" picks <s> (<score> of 100, the next <score>)` on stderr. No pick resumes nothing and exits 1. The pick looks at both profiles' sessions; resuming one of the other profile is then ✗ (next row). Each note of the clone or the pull goes to stderr as `resume: <note>`. Then the picked session is resumed as `resume <s>` (next row), with the flags given | no pick: `{s: null, query, store, candidates: [{s, title, issue, last, host, profile, score}], result: {level: "error", text}}`, the candidates best first (5 at most), their title, issue and host guarded as `tw resume` lists them; `text` is `n sessions match "<query>" within 20 points (of 100) of the best: show the user the candidates, and tw resume <s> the one they name`, or `no session matches "<query>" (the closest below): tw resume lists them all` (without the parenthesis when none scored) |
| `resume be-21 [--at <yyyymmdd-hhmmss>] [--repo <name>=<path>]… [--force]` | the `resume` chain: store; pull (under the lock: `sessions/<s>` added to what the clone checks out, so git fetches only that session's files; the newest save, or `--at`'s, read from the store's git history when it left the branch (the note: `sessions/<s>/<stamp> read from the store's git history`); ✗ when the store has none at that stamp, the note listing those on the branch and those in the history, when an older version made it, with its own `assets/` (`sessions/<s>/<stamp> was saved by an older version of tree-web (…): convert the store with that version first (…)`) or when the session's folder is a symlink; its files a restore reads copied out, and the images its `save.json` lists from `sessions/<s>/assets/`; the step's note, what the clone and the pull said; no note quotes a file name of the store, which anyone who can push writes: a git failure gives its reason alone, `check out sessions/<s>: git sparse-checkout failed (File name too long)`); pick (a save of the other profile is ✗, even with `--force`, its note naming both and `TREE_WEB_PROFILE=<p> tw resume <s> --at <stamp>`, which resumes it there; a save without `profile` is work's. A local `<s>` with text no save has is ✗ unless `--force`, which sets that session's folder aside: `output.aside`); guard (the files' names, then every text through the in-check with the judge on, each chat line on its own, its progress on stderr; code alone passes the chat lines with no free text and the names tree-web writes itself. A held md or chat line is a marker, a held JSON file is not restored (a held `session.json` or `save.json` is ✗), a file whose name is held is left out; a guard that can't run restores nothing: `guard.md`, "Saves and resumes"); repos (each repo's checkout: `--repo`, taken as it is (a folder inside a checkout means that checkout); else an earlier session's repo of the same name and remote (also as it is: either one on another branch than the save's `code.branch`, or on a detached HEAD, still resumes, ▲, with a line naming the repo, its branch and the saved one); else a worktree of the saved branch beside a checkout of that remote, named after the branch, or the worktree of it there already; none: ✗ naming the `--repo` to pass); worktrees (fetches every repo's branch, then adds the worktrees, so a fetch that fails adds none; commits never pushed from the other machine can't come, and a branch the remote doesn't have gets its worktree at the session's pinned commit, ▲: below, "A resume whose branch the remote doesn't have"); then read, check, runs, chat, assets, asks, layout, place (built beside `<root>/<s>`, then swapped in: open, the judge on, each repo at its checkout here, waiting approvals expired) and result. The local session changes only at place. The record is saved in the restored session (its card); a ✗ is printed and saved nowhere. Needs no summary unless ✗. `--at` not a stamp, a `--repo` folder that isn't there: exit 2 | run JSON, output `{dir, at, host, replaced, runs, chat, assets, screens, asks: {asks, pins, expired}, layout: {panes, logs, trees}, skipped, files, store: {url, branch, pulled, save}, guard: {texts, images, judged, by_code, names: {by_code, judged, held}, held, redactions, record?}, checkouts: [{name, path, from: given\|session\|worktree}], off_branch?: [{name, path, branch, saved}], not_on_remote?: [{name, branch, was_pushed, host, ahead?, path, sha, next}], result}`; ▲ when the guard held anything, a checkout is `off_branch` (`branch` null: a detached HEAD) or a branch is `not_on_remote`, each a part of `result.text` (`backend is on main, the save on feat/x`, `9 held by the guard (8 files whose names were held)`). `guard.held` has places only: `chat.jsonl:<line>`, a file's path in the save, and `n files whose names were held`; `by_code`, the chat lines code checked without the judge; `names.held`, the files left out for a name; `record`, the guard record with the held texts and why, which is the user's to open on the page, not yours. On ✓ or ▲, stderr ends with the page URL, `tw brief`'s text and what to do about held texts or a missing branch |

`run`, `ladder` and `deploy` refuse to start when `scripts/tw.ts` is run with plain `bun` (exit 2): it
would load the current directory's `.env` and a step would inherit it. The launcher `tw` doesn't.

## Access to the page

- `tw up` prints a link that lets one browser in, once, within 30 minutes; a second `tw up` leaves the
  earlier links good. That browser then opens every other link tw prints. Stderr has the profile, who
  can approve (this computer's passkey, each paired phone) and each missing tool (gitleaks, uv, glab)
  with how to install it. Beside a server of an older version it exits 1: `tw down`, then `tw up`.
- To cut every browser off: `tw down`, delete `<root>/.token`, `tw up`.
- `tw pair` exits 1 once this computer has a passkey: pair on the page (^B ?, Pair a phone), where the
  passkey agrees. Off macOS it says what a phone needs to find the computer (mDNS, port forwarding from
  WSL, `TREE_WEB_HOST`).
- `<root>` is 0700, an existing one too. In it: `.token`, `links.json` (hashes of unused links),
  `.locks/` (empty files: never remove them while a tw runs), `.steps/` (which steps were confirmed
  here), `.aside/` (what a forget or a resume set aside), `.<s>.resumed`.

## Steps from the store

Anyone who can push to the store can write a step. So every step of a resumed session is refused by
`run` and `ladder` until it was typed or confirmed on this machine, also one whose repo's web address
changed. `tw step add` refuses such a command typed again, and a refresh with it leaves it waiting.

- `tw step confirm <s> --bell` asks in the page's bell. The passkey signs the whole commands; if one
  changed meanwhile, nothing is confirmed. A command that can't be shown as it is (the guard would
  change it, over 16 KB in all, characters that don't show) isn't asked there.
- `tw step confirm <s> <code>`, after the user's yes in the terminal. The code stands for exactly the
  commands listed. It can't prove who gave it.

## Runs, decisions and approvals in detail

- `run`: a log with an error or a crash is ✗ (exit 1) also when the shell exits 0 (`bun test | tee
  log`). A step still running is refused with exit 3. A child that holds the step's output is stopped
  about 2 s after the shell ends: at least ▲, "left a process running, now stopped". The output has
  `commit` (`+ uncommitted changes`). When gitleaks could not read the log, the guard step's note says so.
- `decide`: decisions on one session wait for each other; one on a pane replaced meanwhile is ✗.
- `ask`: `invalid` also when the title, detail, action, expiry or pins changed since it was asked.
- `mr`: the ladder table has each rung's latest run since the newest ladder began, with its commit and
  time. `Refs` names an issue of another project as `group/project#n`, on another host by its URL. The
  draft's `local_links` (`line <n>: <link>`) are links to this machine, which the final refuses.
- `mr --final`: `uploads.json` holds the draft's images and nothing else, each value only the markdown
  GitLab returned: exit 2 for a wrong or unknown entry. Exit 1 for a missing upload, a part to write, a
  local link, or (with `--ask`) a line the guard would redact now. `--ask` takes only an approval asked
  with `--action mr`, and none whose draft a later ask pinned. The pane then stays as it was.
- `save`: with a save in the store later than this machine's clock, the new one is dated right after it
  (▲, `later_save`): check the clocks. A save whose push failed and that conflicts with another
  machine's of the same second is dropped, and the pull step's note names it: save that session again.
- `store set <new url>` sets the old clone aside (`note` says where), and is refused while it has
  commits not pushed. A broken `index.json` in the store is made again from the saves. "a git that was
  stopped left its lock file": remove the named file when no git runs there.
- A forget and a resume of one session take turns, up to 5 minutes.
- A kill of a window's last pane leaves the window when it holds files that are no pane (`kept`).

## What `tw deploy` waits for

- `deployed`: ten answers in a row, 2 s apart, have the merge in their history and no revert of it; with
  several apps, all of them at the same time. `rolling`: some answers have it. `rolled-back` and
  `reverted` end it at once (exit 1). `unreachable` (‼): the last answer named no commit. ▲ (exit 0): dev
  names fewer than 12 characters of its commit. The log ends DEPLOYED, STOPPED or TIMEOUT.
- `deployed` in the output is what dev ran at the last answer, null when that named no commit.
- Only a 2xx answer counts. Each request has `Cache-Control: no-cache`, a changing `tw=` query and its
  own connection. `version` is looked up as a commit id only, never as a branch or tag.
- A target that no commit of the repo begins with, or more than one, ends it after the fetch (exit 1).
- A revert is found by its message: git's, GitLab's or GitHub's; one that was itself reverted doesn't
  count. One made by hand, or of only one of the merge's commits, isn't seen.

## Session templates

A template is the usual route of one kind of work: its windows in order, and for each the usual panes,
what happens there, what the user decides, the skills to use and an example to open first. Shipped, in
the skill's `templates/`: `issue`, `rca`, `review`, `architecture`, `document`, `skill`, `release`.

- **A session starts with one** by `new-session … --template <name>`; `session.json` keeps the name. The
  progress list then begins with the route, an item per window (`plan: what changes, …`), the first one
  `doing`. No window is made: each appears with its first pane, as ever.
- **What comes next** is code's: the windows whose item is `doing`, and the first one not done, not
  dropped and not there yet. `new-session` prints them on stderr, and so does `progress … done` (or
  `drop`) when the next one changed; `brief` has them under `template <name>:`, and its last line says
  how to go on when nothing else waits. Drop the item of a window this work doesn't need.
- **Another template:** run `new-session` again with it. What is left of the old route goes, items that
  are done and your own stay. Without `--template` the session keeps the one it has.
- **A skill that isn't installed** is no error: go on without it.
- **A save** carries the name and the list, not the file. On a machine without that template the brief
  says so, and the work goes on by the list.

**A profile's own** are in `<root>/templates/<name>.json` and need no code; the example's path is
relative to that folder, or absolute. One of a shipped name takes its place. Either a whole one:

```json
{
  "about": "answer a customer's complaint",
  "rules": ["never promise a date"],
  "windows": [
    {
      "name": "facts",
      "does": "what happened to the order, each fact with its source",
      "panes": ["timeline"],
      "decide": "who pays for the parcel",
      "skills": ["request-flow-tree"],
      "examples": ["examples/facts.md"]
    }
  ]
}
```

(`rules`, `decide`, `skills` and `examples` may be left out), or one that extends a shipped one, by its
windows' names: `rules`, `panes` and `skills` are added, every other field replaces the shipped one.

```json
{ "extends": "rca", "windows": [{ "name": "evidence", "skills": ["our-log-search"] }] }
```

Every read checks the whole file, and a mistake in it stops the command with the file's name and what is
wrong. In a session that already has the template, `brief` says it in place of the route and goes on.

## GitHub and GitLab

A repo's host comes from its `origin`: the setting `hosts.<host name>`, else the name (`github.com`,
`*.ghe.com`, or `github` or `gitlab` as a part of it), else the one of `gh` and `glab` that is
signed in there. When none tells, `collect` is ✗ with the `tw config set` to run. An alias of
`~/.ssh/config` for github.com or gitlab.com counts as that host. GitHub goes through `gh`, GitLab
through `glab` (`TREE_WEB_GH` and `TREE_WEB_GLAB` name others), each with the login that is active:
when it can't see the repo, the error names that login, the others and the command to switch.

- **Images:** at most 10 MB each, only from the host's own attachment addresses. On GitHub these are
  read through the signed addresses GitHub puts in an issue's rendered text; on GitHub Enterprise one that needs a
  browser's login keeps its link.
- **Uploads:** GitHub has no command to upload an image. The user drops it into a comment box there
  and copies the markdown or `<img>` tag, which `uploads.json` takes; or leave the screens out.

## Typed actions: `tw do`

`actions.json` is a list, carried out in its order. Any other verb or field is refused. A push is one
commit to one branch. A merge, a forced push, a deletion and a push to a default or protected branch
are the user's own to do: `tw ask` refuses them, and `tw do` asks the host about the branch again
right before the push. When the host doesn't say (no login, offline), the push is refused too.

```json
[
  { "do": "push", "repo": "backend", "branch": "fix/21" },
  { "do": "open", "repo": "backend", "branch": "fix/21", "into": "main", "title": "Fix totals", "pin": "4.mr-backend" },
  { "do": "comment", "repo": "backend", "issue": 21, "pin": "4.note" },
  { "do": "edit", "repo": "backend", "issue": 21, "pin": "4.issue-text" },
  { "do": "close", "repo": "backend", "issue": 21 }
]
```

`push` and `open` take the checkout's HEAD, or `commit`; `comment` takes `issue` or `request`. Before
each action code checks the signature and the pinned copies again, that the repo is still the
approved project, for `open` that the branch on the host is at the approved commit, and for `edit`
that nobody changed the issue's text since you asked. After it, it reads the result back. A push
refused for its login changes nothing and says which project it needs, how git went there and who is
logged in. A text with a line GitLab would obey (`/close`, `/merge`) is not asked. A push takes no
tags, submodules or push options along from the git settings, and `origin` must push to one address.

### The command says what it does

Claude Code's permission rules see only the command line, so `tw do` must be given the actions in
words, all of them, in the approved order. `next` in the answer of `tw ask` (and of `tw watch`) is
the whole command:

```
tw do be-21 <ask-id> push github.com/acme/shop fix/21 comment github.com/acme/shop issue 21
```

| action | words |
| --- | --- |
| `push`, `open` | `push <project> <branch>`, `open <project> <branch>` (the branch it comes from) |
| `comment` | `comment <project> issue <n>` or `comment <project> request <n>` |
| `close`, `edit` | `close <project> issue <n>`, `edit <project> issue <n>` |

`<project>` is the repo's web address without `https://`, not its name in the session. Only a branch
name with characters a shell reads is quoted.

A rule for `git push` or `gh` does not cover `tw do`: to keep Claude from pushing or commenting this
way as well, add these to `permissions.deny` in the settings (or to `ask`):

```json
{ "permissions": { "deny": ["Bash(*/tree-web/*tw* do * push *)", "Bash(*/tree-web/*tw* do * comment *)"] } }
```

`Bash(*/tree-web/*tw* do * push github.com/acme/*)` covers one owner's projects. Each covers the
command tw prints (`…/tree-web/tw do …`) and the script behind it (`bun … …/tree-web/scripts/tw.ts do …`),
quoted or not, behind `VAR=value` and inside `a && b`. It leaves the other verbs alone (`tw ask
--action push` only asks), and commands without `/tree-web/` in them. A rule matches the command as
Claude writes it, so it is no wall around `tw`: it misses one called by another path, such as a
symlink or `./tw`
([permissions](https://code.claude.com/docs/en/permissions)).

## Result levels

The `result` of a run (and of a deploy) is read from the log by code, one part per command it ran
(`$ cmd` lines split a `ci:check` into lint, typecheck, tests, build …):

| level | glyph | means |
| --- | --- | --- |
| success  | ✓ | exit 0, nothing flagged |
| warning  | ▲ | exit 0 with lint warnings or skipped or todo tests |
| error | ✗ | a normal failure: failing tests, type or lint errors, a failed build, a deploy that timed out |
| critical | ‼ | it didn't run or didn't finish: killed (exit ≥ 128; 137 is likely out of memory), 126/127, no tests found, an error outside any test, a lost run, a `/version` that never answered |

Parsed: bun test, vitest, tsc/vue-tsc (`nuxt typecheck`), eslint, Prettier, madge. Anything else
counts by its exit only, and its `failures` stay empty: read `tail` or the log pane then.

## When a repo's folder is gone

A session repo's folder can go: a worktree removed after its merge, or a clone moved
(`scripts/checkout.ts`). "Gone" is a folder that is not there or is no git checkout
any more. Nothing is remembered, so a folder put back works at once, in the server too.

**Reading code at the pinned sha** (`split-window` of a tree, `decide`, `tree`, `mr`'s trees, and on
the page a tree, a ❓'s preview and the shas in a text) goes on in another checkout, because the
code at a commit is the same everywhere. It takes the first, by path, that a session of the same
root (so the same profile) has, closed ones too, whose `origin` is the same project and that has
the commit; never a partial clone, which could fetch. It only reads there, and `session.json` stays
as it was. It says where, once per repo:

```
backend: <path> is not there any more, so its code at 4f1c2ab was read in <other path> (session be-45)
```

A repo that no tree cites stops nothing.

**Work in the folder** is refused before it starts, with nothing run and no message acked: `run` and
`ladder` need the repos of their steps, `deploy` those of its `--app`s, `changes` all of the
session's. The same message comes from reading when no checkout has the commit:

```
backend: <path> is not there any more; <other path> (session be-45) has its commit 4f1c2ab. Put the folder back, or point session be-44 at another checkout with this command, which keeps everything else:
TREE_WEB_PROFILE=work <…>/tree-web/tw repoint be-44 backend <other path>
```

- **Where it shows:** stderr for `run`, `ladder`, `deploy`, `changes`, `tree` and `mr`; the failing
  step's `note` for `split-window` and `decide`; `tw brief`'s `folder gone:` line.
- **With no checkout known** it says "and no other session of profile work has a checkout of
  <host>/<project> with 4f1c2ab", and the command has `<path to a checkout>` for the person to
  fill in.
- **The command** moves only the repos whose folder is gone. It starts with `TREE_WEB_PROFILE=<p>`,
  or `TREE_WEB_ROOT=<root>` for a root that is no profile's, so it works in any terminal. It needs no
  network.
- **Any checkout with the commit will do for reading.** A step runs on what that checkout has
  checked out: see its branch first, and put the folder back (`git worktree add <path> <branch>`)
  when the step needs the old one.

Before removing a worktree, the open sessions that use it, in both profiles:
`grep -l '"path": "<its path>"' ~/.cache/tree-web/*/*/session.json | xargs -r grep -L '"closed":'`
(the path as `git rev-parse --show-toplevel` prints it there).
Point each at another checkout first, or the user closes it on the page.

## How `tw resume <query>` picks

Code picks, the same way for one index and one query every time (`pickSession` and `findSession`
in `scripts/store.ts`). The agent passes the user's words and never chooses
from the list itself.

1. **An id wins.** The query, trimmed and lower-cased, is a session folder in the store's HEAD
   (even one the index lacks): that session, with no score printed.
2. **Else a score out of 100 per session.** The query and the session are split into words
   (accents dropped, case folded, split at anything that is not a letter or a digit). The
   session's words are those of its id, its title, its issue as `<repo>#<iid>` and its last save's
   host. Each query word takes its best score against them: 100 exact; 80 when a word starts with
   it (2 letters or more); with 3 letters or more, 60 when a word holds it, and 40 when a word has
   its letters in order from the same first letter. A number scores only exactly (`4` is not
   issue 44). The session's score is the average over the query's words, rounded, so each word
   counts (one exact word of two is 50).
3. **A pick is clear of the rest.** The best session is picked when it scores at least 60
   (`MATCH.MIN`) and at least 20 (`MATCH.MARGIN`) above the second. Ranking is by score, then the
   newest save, then the id.
4. **Else no pick**, exit 1: the 5 best (`MATCH.SHOWN`) as `candidates`. Show them to the user
   and resume the one they name with `tw resume <s>`.

## A resume whose branch the remote doesn't have

The saved branch may be only on the machine that saved it: never pushed, or deleted from the remote
since. The resume then goes on at the session's pinned commit.

- **When:** the resume has to add the worktree, the branch's fetch fails, the remote answers that it
  has no such branch (`git ls-remote --heads`), and the checkout has no local branch of that name.
- **The worktree** goes in the folder the branch's would have, at the pinned commit (fetched by its
  sha when it isn't here), on no branch. No branch is made and no ref moves.
- **`not_on_remote`**, one entry per repo: `was_pushed` (the branch tracked its own name on the
  remote when it was saved, so it is gone since), `host` (the machine that saved it, and has the
  branch), `ahead` (its commits not pushed at the save; left out when the save doesn't say), `path`
  and `sha` (the worktree and the pinned commit) and `next`, the way on.
- **The line in `result.text`** (▲): `backend: fix/y was never pushed (2 commits not pushed, on
  desk): its worktree is at the pinned commit 4f1c2ab, on no branch; push fix/y on desk, then git
  fetch and git switch fix/y in <path>`. A branch gone since the save reads `fix/y is not on origin
  any more (…)`. The last part is `next`; for a remote not named origin it says `git fetch <remote>`.
- **After the push**, those two commands in that worktree take the branch up, tracking the remote's.
  A commit made there before the switch is on no branch, and the switch leaves it behind.
- **✗ at `worktrees`**, with nothing changed here, when the pinned commit is not on the remote
  either, or the save has none: `backend: fix/y was never pushed (2 commits not pushed, on desk), and
  its pinned commit 4f1c2ab is not on origin either: push fix/y on desk and resume again, or pass
  --repo backend=<path>`. A remote that doesn't answer is ✗ `can't fetch fix/y from origin in
  <checkout>: …; pass --repo backend=<path>`, and so is a failed fetch with a local branch of that
  name.

## A protected store branch

GitLab can protect the store's branch, often right after the project's first push, and then refuse
every save. tw says so and never changes a protection: that is the user's, in the project's
settings.

- **At a push:** GitLab's or GitHub's refusal for a protected branch is ✗ at once: `push failed: main
  is a protected branch of the store: the user allows their role to push or unprotects it in the
  project's settings (GitLab: Settings > Repository > Protected branches); the save's commit waits in
  <root>/store, and the next tw save pushes it`. For GitHub it names `GitHub: Settings > Branches`.
- **At `store set`**, from the terminal or the page: for a GitLab host `glab` is signed in to, it
  reads the project, its protected branches and the user's role (GET only, 8 s in all). The store is
  set either way. The `note`:
  - the user can't push: `main is a protected branch of the store, and its rule lets no one push, so
    a save's push will be refused: …`, or `…, and pushing to it takes Maintainer (your role:
    Developer), so …`, then what the user changes and where, as above;
  - the project is empty and its branch not protected yet: `the project is empty, and GitLab may
    protect main after its first push: if later saves are refused, …`.
- **No note is no promise.** It says nothing when it can't tell: GitHub, a path on this machine, no
  `glab` or not signed in to that host, an error or too slow, a rule that names a user, a group or a
  deploy key, a role it can't read, or a group the project is shared with that may give the access.

## The newest 5 saves

A save to the git store keeps the session's newest 5 saves (`KEPT_SAVES`) of its profile on the
branch. Older ones leave it in the save's own commit, so `index.json`, `sessions.md`
and `tw resume`'s list have only those kept. Nothing is lost:

- **They stay in the store's git history.** `tw resume <s> --at <stamp>` finds one there by itself;
  don't look for it with git. The stamps: `pruned` in the output of the save that took it out, or the
  ✗ of an `--at` with no such save, which lists the branch's and the history's.
- **The images stay** in `sessions/<s>/assets/`, so an older save still shows its own.
- **Each profile counts its own**: a save in work never takes out one of personal's.
- An unchanged save takes none out, and a save an older version made, with its own
  `assets/`, stays on the branch.

## `tw forget <s>`

Deletes a closed session's folder, `<root>/<s>`, once the store has it. Its saves
stay in the store and its index; `tw resume <s>` brings it back, open, as on another machine. The
session's repos, with their commits and files not committed, are not touched.

The closed sessions and their sizes, when the user asks for space and names none:
`grep -l '"closed":' <root>/*/session.json | xargs -n1 dirname | xargs du -sh`

**What doesn't come back the same**, to tell the user before you run it:

- **Files no save holds** go for good: a detached run's raw `runs/.<id>.worker.log` (its log pane is
  in the save), the guard's records (a held message's text among them), a dot file such as
  `.DS_Store`. `gone` lists them, after the fact.
- **Texts the guard holds on the way back.** A resume checks every text again, with the judge on
  (`guard.md`), also what this machine wrote itself, and may hold some, mostly the user's own chat
  lines. They come back as markers. The user can still read them in the store (the save's
  `chat.md`), and on the page from the resume's guard record.

- **A step whose command was redacted** comes back so, and won't run until `tw step add` sets it.

It compares every file here with the store's remote. All there as they are: the folder is deleted at
once. An "unchanged" save the store lost files of is saved again first. Only a redacted copy there: it
refuses, and `--redacted` (after the user's yes) sets the folder aside under `<root>/.aside/` for 30
days; the next forget or resume after that removes it, `remove` does it now.

**It refuses**, exit 1 with `<s> stays on this machine: <why>`, and removes nothing:

| `<why>` | The way on |
|---|---|
| `it is open, …` | the user closes it on the page (^B s, then `x` on its row) |
| `run <id> (<step>) is still running` | `tw wait <s> <id>`, then again |
| `approval <id> still waits (…)` | the user answers it, on the page or in the terminal; `tw ask --cancel` only once they did |
| `its save failed at <step>: <note>` | the note, as for a ✗ `tw save` (no store set, a push refused, the guard down) |
| `the guard held <files> in its save, so only this machine has it whole` | the user decides: the session stays, or they deal with the file themselves. Its save went through, with a marker for the file |
| `the store has only a redacted copy of <files> …` | name them to the user; `--redacted` on their yes |
| `it changed while it was being saved …` | run it again |
| `no save holds <files>: move what you need first` | files anywhere in the folder that are no session's (a dot file aside): the user moves or deletes them |

The first three are checked before the save, so those write nothing at all.

## A save in the store

The source of truth is the module docblock of `scripts/store.ts`. A save is one folder, laid out
like the session so GitHub or GitLab shows it, beside the images every save of the session shares:

```
<store>/sessions.md, index.json            the index, rebuilt from the saves at every save
<store>/sessions/<s>/assets/<name>         each image of the session, once (named by its bytes' sha256)
<store>/sessions/<s>/<yyyymmdd-hhmmss>/    one save (UTC):
  save.json                                session, time, host, profile, title, issue, closed,
                                           left out, the images it links (`assets`) and its `content`
                                           hash
  session.json  session.md                 the session; each repo with `code`, where its checkout stood
  brief.md                                 what `tw brief` printed
  chat.jsonl  chat.md                      the chat as is, and as a conversation (acks left out)
  screens.json  runs/<id>.json             the screenshots' list, every run record but the guard's
  progress.json                            the list of `tw progress`
  asks.md  asks/<id>.json                  the approvals, without their challenge, signature and keys
  asks/<id>/<k>-<pane>.md                  an approval's pinned copies
  <n>-<window>/<n>-<pane>.md               an md pane
  <n>-<window>/<n>-<pane>.log.md           a log pane, in a fenced block
  <n>-<window>/<n>-<pane>.tree.md          a tree's ASCII render at the pinned sha, fenced
  <n>-<window>/<n>-<pane>.tree.json        …and its input, so a resumed tree still takes `tw decide`
```

- In every md, a session image's link is made relative to `sessions/<s>/assets/`, so the store
  shows the image: `../assets/<name>` from the save's root, `../../assets/<name>` from a window,
  `../../../assets/<name>` from an ask's pinned copy. A resume turns it back. Images go in as they
  are (the guard reads text), and a save writes only those the folder lacks: `assets: {linked,
  written}` in its output. None is taken out when an older save leaves the branch.
- `content` is a sha256, written in the letters a to p so that the guard's redaction never takes a
  part of it for a phone number, over the session's own files as the save holds them (session.json
  with each repo's `code`, so a checkout that moved is a change; chat.jsonl, the runs, the asks and
  their pins, the panes, a tree's input but not its render, screens.json, progress.json, and each image's name). It
  leaves out the derived files (brief.md, chat.md, session.md, asks.md, save.json) and the save
  chain's own records with the chat lines that name them: every `tw save` adds those, so with them
  no session would ever be unchanged. A save whose `content` equals the newest save's writes
  nothing, when both are of one profile: after a save of the other profile it writes a new one,
  since a resume here would refuse the other's.
- A save an older version of tree-web made has its own `assets/`, and no `assets` or `content` in its
  save.json. A resume of it is ✗ at `pull`: only that version can convert the store (its `tw store
  migrate --push`; this one has no such verb). It stays on the branch however many newer saves there
  are, so that version can still find it.
- `code` per repo: path, branch, head, remote (its URL without a user or token), upstream, commits
  not pushed (`ahead`) and behind, dirty entries, and the open MR or PR (`glab`, `gh`, best effort).
  Commits not pushed and files not committed stay on the machine: a resume gets each branch as
  pushed, and the pinned commit for one the remote doesn't have (above).
- Left out: an ask's `challenge`, `assertion`, `credential` and `passkeys`, session.json's
  `guard.credential`, a detached run's `.worker.log` (raw output, never guarded), the guard's
  records (`runs/<id>.json` of chain `guard`: the texts it checked, and for a held message the
  attack and the judge's reason), the save's own run record (still running) and anything else in
  the session's folder; `save.json`'s `left_out` lists each with why. A held message's chat line
  stays: chat.md says its record stayed on the machine that saved it, and so does the page of a
  resumed session (the chat route marks the line `record: false`, so the page asks for none). The
  markers an earlier resume left stay too, and chat.md says their text is not here. The
  root's own files (the page token, passkeys, paired devices, `tls/`) are never read.
- The index: `index.json` is `{sessions: [{s, title, issue, closed, saves: [{at, host, profile,
  closed, dir}]}]}`, sessions by their latest save and saves newest first; `sessions.md` says the
  same for people, each save linking its `session.md`. Both are derived from the saves' `save.json`
  (one with no profile is work's), never appended, so a merge conflict in them is regenerated. A
  session the clone has not checked out keeps its entry from the committed index
  (`HEAD:index.json`; in a rebase, the branch rebased onto), so a sparse clone's index still lists
  every session. `tw resume` reads `index.json` (guarded).
- **The clone**: `<root>/store/` is cloned `--filter=blob:none --sparse`, in cone mode. It has every
  commit and tree, but checks out only the root files (index.json, sessions.md); a save or a resume
  adds `sessions/<s>`, and git fetches that session's files then, so a resume on a new machine
  downloads one session and not the whole store. A store that refuses the filter is cloned again in
  full, and one that ignores it (a server without it, or a `file://` repo without
  `uploadpack.allowFilter`) sends every object; either way it is checked out sparse, and the note of
  `store set` (or of the step that cloned) says why: `the store refused a partial clone (…)` or `the
  store ignored the partial clone (…)`, then `cloned in full (every save in .git), checked out
  sparse` (an empty store sends nothing to warn about, so its clone has no note). A clone that is
  not sparse yet turns sparse at its next pull, keeping its objects, and is partial for the fetches
  after; that pull says `the clone turned sparse, keeping its objects: …`.

## Lessons from past sessions

`tw lessons` (`scripts/lessons.ts`) reads each session's chat, the run records its cards name and its
approvals. It uses no clock, network or model, so the same files give the same counts. It never opens a
guard record: a held message counts by its line in the chat. What it can't read it passes over.

- **Counted:** `approval-expired`; `picked-up-late` (over 5 minutes); `no-reply` (picked up, never
  answered, and the session went on for 30 minutes); `message-held`; `failed-<chain>-<step>` for tw's
  own chains (not `run` and `ladder`); and, by a list of English phrases, `ask-on-page`,
  `progress-asked`, `cannot-see`, `merge-reported` and `asked-back` (an answer in words that asks). From
  `<root>/.commands.jsonl`, one `{ts, verb, exit}` per command that failed, with no argument and no session:
  `usage-<verb>` (exit 2) and `refused-text` (`send` or `summarize`, exit 1). `minutes` is a fixed
  guess per hit, used only to rank.
- **Known lessons** are in `<root>/lessons.json`, on this machine only. A signal becomes one at 3 hits. At
  most 3 proposals wait at a time, feedback first, then the most costly; the first count parks the rest as
  `later`. `later` (Not now) comes back when its count has doubled, `declined` (Never) not at all, and
  `fixed` with the first hit after it was set, as `returned: true`. A proposal whose session was closed or
  removed before an answer is open again.
- **The text** must be general. `propose` and `file` refuse one that names a session, a repo's host or
  project, an issue, a message or run id or the home folder, or that has five words in a row from a page
  message; then the guard reads it. The user's own list is `<root>/private-words.txt`: a word or name per
  line, `#` for a comment, matched in any case and spacing. The refusal names the line, not the word.
- **`next:`** `tw watch` adds the `lessons add` command to a message that clearly asks to be kept
  ("add this as feedback", "feedback: …"), `lessons file` to File it, and `lessons` to a `close` when
  there is something to propose.

## The server's routes

See the docblock of `startServer` in `scripts/tw.ts`, and `page.md` here. The page's bell reads
`GET /api/s/<s>/pending`: approvals (soonest to expire first), then open ❓ of every window by
priority, window, pane and number. A ❓ answered in words waits on you (not counted) until a
`decide --re` answers it, you reply to it (`send --re`, `summarize --re`) or you `ack … done` it;
a `delivered` ack never counts. `GET /api/s/<s>/pending/preview?pane=&q=` gives what each option
would redraw, with a line in `elsewhere` per repo read in another checkout, or is 410 with the
[folder gone](#when-a-repos-folder-is-gone) message when the code can be read nowhere.

The store's routes are the local page's alone (a script or a paired phone gets 403, GETs
included): `GET /api/store` (as `tw store`), `POST /api/store/challenge {url}` and `POST
/api/store {url, challenge, assertion}` (setting it with the passkey: `page.md`, Trust), and
`GET /api/s/<s>/store`, `{store: url | null, repos: [{name, branch, ahead, dirty, missing?}]}`
(`branch` null on a detached HEAD; a checkout that isn't there is `missing: true`, null, 0, 0),
which the close prompt warns from. `POST /api/s/<s>/close {save: true}` saves first, as `tw save`
(no passkey: it reaches only the store the user set): 409 with no store set; when the save is ✗,
a chat line `{from: user, source: page, kind: save, id, run, closed: false}` that `tw watch` hands
on, then 502 `{error, run}` (the session stays open, the run's card awaits your summary with
`--re` that line); else 200 with the close's chat line and `save: {run, url, branch, commit,
pulled, discarded, tries}`, the chat's `close` line carrying `save: {run, level}` (`success`, or
`warning` when the guard held files). Without `save`, it closes as before; a `save` that is not
true or false is 400, and a close already under way is 409.

Phone mode's two listeners are in the same docblock. The setup one serves `GET /` and
`GET /ca.crt` only. The LAN one checks Host `<host>.local:<lan port>` and a POST's Origin
`https://<host>.local:<lan port>` (403 otherwise), pairs at `/pair`, and answers 401 to anything
else without a paired phone's cookie (`tw_device`, personal's `tw_device_personal`). A paired
phone then takes the page's routes, but `/` is its own view (`phone.html`); `MAY_READ` in `tw.ts`
lets it read only what that view needs (any other GET is 403), and `MAY` decides what it may POST:
its own passkey, an approval with it or a decline, and a ❓'s option, each chat line naming it
(`device: {id, name}`; an option or an answer is also `source: page`); anything else is 403.
`GET /api/phone`, `POST /api/phone/pair` (the one answer with the code) and
`POST /api/phone/devices/:id/revoke` are the page's Pair a phone dialog, as `tw devices`, `tw pair`
and `tw revoke` (403 for a script or a phone). Unlike `tw pair`'s, whose code lives its 5 minutes,
the dialog's code goes when it closes with no phone paired by it: `POST /api/phone/pair/cancel
{code}` (the page's only too) drops it unless a newer code replaced it, and the listeners stop at
once (the LAN one stays for a paired phone).
