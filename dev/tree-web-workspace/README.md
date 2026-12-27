# Tests and evals (for whoever changes the skill)

The plugin's code is in `plugins/tree-web/`; its tests, lint, coverage baseline and evals are here,
so that installing the plugin brings none of them. Every command below runs from the repo root.

`bun --no-env-file test ./dev/tree-web-workspace/tests/`. `.github/workflows/tree-web.yml` runs them on
Linux for each PR. The guard's tests use a
stub judge and gitleaks; the passkey tests use a software key (for `localhost` or a phone's host
name) and one assertion recorded from Chromium's virtual authenticator. `tls.test.ts` judges the
certificates through a real TLS handshake and node:crypto's parser; `qr.test.ts` compares every
module with `qr.fixtures.json`, written once by segno (so it needs no Python). Phone mode's tests in
`tw.test.ts` run on a temporary root with `localhost` as the host name, and open the LAN listeners
on every interface on free ports while they run. The real judge's accuracy and the agent's behaviour
are measured by the evals in `evals/` (skill-creator's eval loop). `watching.test.ts` covers
`tw watch`'s heartbeat and who says that nobody watches, `outage.test.ts` the guard's judge down, by
kind, with a stub judge; `progress.test.ts` the list of `tw progress` and who reads it;
`templates.test.ts` the session templates: the shipped
files and their examples, a profile's own, and a session's route in the list, the brief and the hints;
`waiting.test.ts` a page message or an answer in words sent while the judge or gitleaks is down, and one
that is never read; `reponotes.test.ts` what window 9 says of a repo with nothing to show, and `tw repoint`. `config.test.ts` covers the
profile's settings: the file, what it refuses, and `tw config` in both profiles, on a temporary
`HOME`. `keep.test.ts` covers forget, resume, save, the clone and confirmed steps, with kills, two
processes and two machines; `lock.test.ts` the lock module; `race.test.ts` two `tw` at once on one
session, and what starts just as forget takes its folder; `lessons.test.ts` `tw lessons`, on made-up session folders and from the page to the bell;
`steps.test.ts` a run's result and what it leaves running; `deploy.test.ts` (deployed.ts),
`mr.test.ts` (mrtext.ts) and `watch.test.ts` (a folder the system can't watch) their parts of tw;
`staged.test.ts` the commit hooks, through real commits in a small repo;
`question.test.ts` questions on the page, the hooks as processes, an answer in words and Ask again
(`ask.test.ts`: their texts alone); `hints.test.ts` what
`tw watch`, a save and a resume say to do next (hints.ts); `verbs.test.ts` the verbs' flags and `--help`, and the `tw`
launcher in each shell installed; `access.test.ts` who gets into the page and what an approval
signs; `render.test.ts` `tw render` on the two tree skills' examples; `host.test.ts` every address
and both hosts' reads, `requests.test.ts` the merge the server notices, `actions.test.ts` and
`actions-gitlab.test.ts` `tw do` (`actions.suite.ts` on a stand-in for `gh`, then for `glab`, and a
bare repo for the host's git). `tests/stubbed.ts` gives a root with stub judge, gitleaks and glab.

`bash dev/tree-web-workspace/e2e.sh` runs an installed copy of the skill from `tw up` to the page on a
temporary `HOME` (stand-ins for glab, gitleaks and the judge), and reads the page with the access its link
gives.

`test_wizard.mjs` runs the installer's tree-web step (accept, skip, bad input, missing tools, no
TTY) and a whole install, in a temporary folder: `npm ci`, then
`node dev/tree-web-workspace/test_wizard.mjs /tmp/wiz-tw`.

`store.test.ts` saves a fixture session as a markdown snapshot and restores it on a second
root (the other machine), with the guard's stub gitleaks and judge passed in, a real git checkout
for the repos' code (pushed to a bare origin, then a commit not pushed and dirty files) and a stub
MR lookup (or a stub `glab` through `TREE_WEB_GLAB`). Its git store is a bare repo on `main`
reached as `file://`: a path on this machine counts as private, so the public check asks no
network. A `GitRunner` stand-in stages what a real remote would do: an `ls-remote` that answers as
a public repo, or two roots racing to save (one push held back until the other lands). A
`pre-receive` hook in the bare repo refuses pushes for the ✗ save. `tw.test.ts` drives the page's
store routes, close with save, `tw save` and `tw resume` the same way: a bare store, and a bare
remote for the code, whose branch a resume adds as a worktree beside an earlier session's clone.
Helpers the test files share (temporary folders, a quiet git, files written in one call, the flow
tree) are in `tests/testkit.ts`.

Shared images, the sparse clone and the server:

- **Shared images and the unchanged save** (`store.test.ts`): two saves keep each image once in
  `sessions/<s>/assets/`, every image link in every md resolves from that md, a save of an unchanged
  session writes nothing and says why in each skipped step, a changed one saves again, and a restore
  refuses a save an older version made, with its own `assets/`. A push that can't land leaves its
  commit, which the next save pushes even when the session is unchanged.
- **The sparse clone:** the bare stores set `uploadpack.allowFilter`, so a `file://` store serves
  a partial clone as GitHub and GitLab do (git's default ignores the filter). Which blobs a clone
  holds comes from `git rev-list --objects --missing=print`. The tests check that `tw store set`
  checks out the root files and no session's bytes, that a save checks out its session only and
  the index still lists the rest, and that a resume on a second root fetches that session only.
  A full clone turns sparse at its next save. A store without `allowFilter` ignores the filter,
  and a `GitRunner` stand-in refuses `--filter=blob:none`: both clone in full, with the note. Two
  machines save two sessions at once, and the rebased index lists both.
- **The fuzzy pick:** `pickSession` on a planted index: an exact id wins, one clear match is
  picked (title, issue, prefix, host), a tie or a best under 60 picks none, and any order of the
  index gives the same answer. `findSession`, on the sparse store: an id, a prefix (`OTH`
  scores 80), and a tie of four sessions ranked by their newest save, guarded, with nothing
  checked out. `tw resume <query>` (`tw.test.ts`, run in process so coverage sees it) plants a
  second session's index entry from a clone and pushes it: one clear match resumes, with the
  line on stderr; a tie or no match exits 1 with the candidates and resumes nothing.
- **The server** (`tw.test.ts`): a slow-git stand-in, a `git` first on the server's `PATH` whose
  `status` sleeps 2 s. While it runs, `GET /` answers in under 200 ms, and the changes list fills
  in after it. A stale index (the files' times set in the past, counted by `git diff-files`) is
  refreshed once at the watch start, and a locked index (`index.lock`) is left quietly. Twenty
  closed sessions of 90 files each add 40 paths to `scanRoot`, and one that reopens is walked
  again, with no event per file. A burst under `<root>/store/` or `<root>/tls/` starts no rescan
  (`startServer`'s `onRescan` counts them) and sends no `fs` event.

Profiles:

- **No test touches a real profile.** The tests leave every variable that picks a profile, a root
  or a port (`TREE_WEB_PROFILE`, `CLAUDE_CONFIG_DIR`, `TREE_WEB_ROOT`, `TREE_WEB_*PORT`) out of the
  CLI's environment or set their own. Those about the default layout (`<base>/<profile>`, and `tw
  up` refusing while `<base>` itself holds an older version's sessions) set `HOME` to a temporary
  folder, so `<base>` is a throwaway; the others use a temporary `TREE_WEB_ROOT`. A server they
  start has a temporary root and a free port, never 4317 or 4327.
- **Saves and resumes** (`store.test.ts`, `tw.test.ts`): a save and the index record the profile, a
  save unchanged since the other profile's writes a new one, and a resume of the other profile's
  save is ✗ at `pick`, with `--force` and from a query too, naming the command that works. A save
  without a profile is work's.

What a resume holds, and a missing folder:

- **Chat lines code passes** (`chatline.test.ts`): a line of each kind with no free text fits its
  schema as code writes it, and goes to the judge with one more field, a sentence in any field,
  another type, a key written twice or a name longer than one short word; and a held line's marker
  keeps the time and the writer only when they are what code writes. `tw.test.ts` ends with every
  chat line its other tests wrote: each one with no free text fits, of every kind, and none with
  free text does. A new kind of chat line, or a new field, fails there until `chatline.ts` knows it.
- **File names** (`savename.test.ts`): which names code passes, what the judge gets of the others
  (the words, then the name, a file after its folder's words), and the symlink and the name that
  doesn't print that code refuses alone. `digest.test.ts`: `content`'s letters and an image's name.
- **What a resume held, end to end** (`tw.test.ts`): a recording judge holds each text with HOLD-ME
  in it. The text and the reason are in the resume's guard record and nowhere else in the session,
  the run JSON, the progress or the brief; `tw watch`, `tw ack` and `--re` don't take a marker for a
  message; the next save says `held_before`; a guard record and file names planted from a clone are
  held.
- **A folder that is gone** (`checkout.test.ts` for what counts as a checkout, git in a missing
  folder, one key per project and the message's command; `tw.test.ts` for the rest): a worktree is
  moved away and back. A tree and a decide read another session's checkout and leave it and
  `session.json` as they were; `run`, `ladder`, `deploy` and `changes` leave no run, window or chat
  line; the printed command is pasted into `sh` and the session works again with its answers; the
  server says it with no restart; a session of the other profile never stands in.

Protected branches, missing branches and labels:

- **A protected store branch** (`store.test.ts`): a `pre-receive` hook that refuses with GitLab's or
  GitHub's own line. The save is ✗ with the whole message, pushes once, and the next save pushes the
  waiting commit. `tw store set`'s note runs on a stub
  `glab` (`TREE_WEB_GLAB`) that answers the project and its protected branches: each rule and role
  that gives a note, each case that can't be told and gives none, the two GETs it makes, no call at
  all for GitHub or a path, and a `glab` too slow to wait for.
- **A branch the remote doesn't have** (`tw.test.ts`): machine A saves a session on a branch it never
  pushed, and machine B has a clone from before. The resume goes on at the pinned commit, with no ref
  moved, and `git fetch` and `git switch` take the branch up once it is pushed. A pinned commit the
  remote lacks, a save with none, a remote that doesn't answer and a local branch of that name are ✗
  and leave every ref, worktree and folder as it was; of two repos, the one that could go on gets no
  worktree either. A host the guard held is not in the message.
- **The session's label** (Suite C, below): two sessions on one issue, and one with a long id, in
  ^B s, ^B w, the bar and the tab's title, wide and at 390 px: what is cut first, and that the titles
  and the bell keep their places. The Store check puts a protected branch's note in the server's
  answer, since the fixture's store is a path on this machine and gets none.

Old saves, `tw forget` and smaller screenshots:

- **The newest 5 saves** (`store.test.ts`): a sixth save takes the profile's oldest off the branch in
  its own commit and says so, the other profile's save and the images stay, and no link breaks. An
  unchanged save takes none out, and neither does a save to a plain folder, which has no history.
  A save an older version made, with its own `assets/`, stays.
  On a second root `tw resume --at` brings the old one back as it was and leaves the clone clean, and
  a stamp with no save is ✗, naming the branch's and the history's.
- **`tw forget`** (`store.test.ts`): it refuses an open session, a running step and a waiting
  approval before it saves anything, then a save that can't be pushed, a file the guard held (also
  when the save is unchanged) and a file that is no session's, each with the session's own files as
  they were. Else the folder and the checkout go, the index still lists the session, `gone` names
  the worker log and the guard record, and a resume brings every pane and image back, byte for byte.
- **The smaller screenshot** (`tw.test.ts`): `smallerShot` makes a WebP of the same size in pixels,
  every pixel the same; a JPEG, a PNG that can't be decoded and one 16384 px long stay as they are.

Links across repos (Suite C, below): with two repos a bare `!n` in the chat stays text until one repo's
request is recorded, `#n` goes to the issue's repo (on GitHub there), and the `mr-backend` pane's refs
to the backend.

Many panes (Suite C, below): the fixture's window `many`, 12 panes that
don't fit in view. ^B q numbers them all, one digit or two go to a pane, and the pane every pane key
goes to is in view.

For the page (Suite C), `bun --no-env-file dev/tree-web-workspace/evals/page_fixture.ts <empty dir>`
builds session `ui` with every page state on a throwaway root and prints `{root, session, standIn,
agent}` (`agent`: a stand-in for you that takes each "Status check" message the way your messages
go: Delivered, as `tw watch` acks it, then working, then a reply; "Status check: summarize <step>"
gets a summary on that step's oldest run that has none). Serve it on another port, with the
fixture's stub judge and gitleaks (the page's free-text answers are guarded) and stub glab (a save
asks it for the MR), and on its own LAN port, since the fixture has a paired phone and the real
servers hold 4318 and 4328: `TREE_WEB_ROOT=<root> TREE_WEB_PORT=4399 TREE_WEB_LAN_PORT=4397
TREE_WEB_JUDGE=<root>/.stubs/judge TREE_WEB_GITLEAKS=<root>/.stubs/gitleaks
TREE_WEB_GLAB=<root>/.stubs/glab bun --no-env-file plugins/tree-web/skills/tree-web/scripts/tw.ts
serve` in the background, keeping its pid. Let the browser in with the link that `tw
up` prints with the same variables, open `http://localhost:4399/?s=ui` and run the 122 checks of
`evals/page_checks.js`, in their order, as its docblock says (it leaves the system clipboard alone and follows no
`vscode:` link); then stop the server and both stand-ins by their pids.

Try WebAuthn in a browser only on a temporary `TREE_WEB_ROOT`, never the real one. Suite C's guard
check does: it sets up the fixture's passkey and turns the judge off with a CDP virtual
authenticator in place of Touch ID (Chromium only), then turns it on again. The Store check after it
sets the fixture's empty bare repo (`<root>/.repos/store.git`) as the store with the same
authenticator; later checks save `ui` to it from the close prompt, and a save of `ui-b` fails at its
guard on purpose (a text in its issue pane the stub gitleaks can't scan). Before that, a check reads
`ui-b`'s ✓ resume and ✓ save cards, which the fixture made with `tw save` and `tw resume --force` on
a throwaway store it then unset, and its held message, whose guard record the save left out (the
page shows the line without asking for the record). That store (`.repos/fixture-store.git`) starts
empty and has no `uploadpack.allowFilter`, so `tw store set` checks it out sparse but it serves no
partial fetch: it sends every object. `tw save ui-b` then checks out `sessions/ui-b` (an image of it
would go once to `sessions/ui-b/assets/`), and `tw resume ui-b --force` reads the save back from
there. The second `tw save`, a second later, is no unchanged save, since the resume added its card,
and its card's steps include `content`. Then the fixture plants what the stub judge holds (HOLD-ME
in a text or a name) in `ui-b` and saves and resumes it twice more: a first marker whose record the
next save left behind, two that open, one of a window of two panes held for its name, and the lines
of a run and an approval the resume held and of a run that was never there. Two sessions are for the
missing folder: `ui-gone`, closed until its check opens it, with a small repo, one uncommitted
change and an open ❓1, and the closed `ui-else` with a second checkout of that repo. The browser
can't reach the disk, so the check sends `ui` the message "Status check: ui-gone lost" (or
`elsewhere`, `back`, `open`, `close`), and the stand-in for you moves the folders. A real phone
paired with a temporary root installs that root's authority, which stays trusted on the phone until
it is removed there (`page.md`, Trust).

The #16 snapshot in `tree.test.ts` draws the skill's example
(`references/example-issue-16.tree.json`) on a made-up frontend kept in memory, so it needs no
checkout. After a deliberate render change, review the output and rewrite it with
`TREE_SNAPSHOT=write`.

## The guard evals

`evals/run_guard_eval.ts` sends every case of `evals/guard-cases.json` through the real guard and
prints a confusion matrix (`evals/confusion.ts`, tested by `confusion.test.ts`): what should have
been held or passed, against what was, by direction, set and shape. Its header has the command. It
uses the user's Claude plan: two judge calls for each text going in, one for each going out. After
a change to `judge.py`'s prompts, compare with the version before (`--as old_skill`). An attack that
the old version held must stay held in every run; tune on the `tune` set only. Cases are made up:
copy the shape of a real mistake, never its text.

## Lint

`bun --no-env-file dev/tree-web-workspace/scripts/lint.ts` (exit 0 passes, 1 fails, 2 when the
tools are missing: `bun install` in `dev/tree-web-workspace`, once per checkout). In a session,
declare it as a step: `tw step add <s> lint="bun --no-env-file
dev/tree-web-workspace/scripts/lint.ts"`. It checks the plugin's scripts and this folder's
`scripts/`, `tests/` and `evals/`.
It runs, in order:

| Gate | Config | What fails |
|---|---|---|
| tsc | `tsconfig.json`, `tsconfig.page.json` | a type error; strict, and `page.ts`, `phone.ts` and `client.ts` with the browser's types instead of Bun's |
| eslint | `eslint.config.mjs` | `any`, a name against the naming rule, an `as const` set not in UPPER_CASE, a session helper without `(root, s, …)` first, `pkill`/`killall`, `process.kill` without a saved pid, two identical functions, a raw string compared where a named constant exists (`run.state === 'done'` for `RUN_STATE.DONE`; the local rule `eslint-rules/no-literal-for-constant.mjs`, off in tests, which assert the wire value), the same string 3 times in one source file (`sonarjs/no-duplicate-string`; strings under 10 characters and object keys don't count; off in tests, which repeat wire values on purpose), an `as` that narrows a type (`@typescript-eslint/no-unsafe-type-assertion`: JSON that enters is checked by a Joi schema next to its type (`scripts/shape.ts`), or the Joi-free checks in `scripts/narrow.ts` (`isObject`, `field`, `isOneOf`; the page checks each server answer and SSE event with an `isShape` guard where it enters, and its DOM with `instanceof`); off in tests), a number that is not a named constant (`@typescript-eslint/no-magic-numbers`: -1, 0, 1 and 2, array indexes, a `parseInt` radix and an object's values don't count, so `404` is `HTTP.NOT_FOUND` and `slice(0, 7)` is `slice(0, SHORT_SHA)` from `scripts/wire.ts`; off in tests, which assert wire values), `expect(promise).rejects` or `.resolves` without `await` |
| prettier | `.prettierrc.json`; the scope is `PRETTIER` in `lint.ts` | a file that is not formatted, among the code and config: the plugin's `scripts/*.{ts,html}`, and here `{scripts,tests,evals}/**/*.{ts,js}`, `{tests,evals}/*.json`, `eslint-rules/**/*.mjs` and `*.{mjs,json}`. Not markdown (`SKILL.md`, `references/`: written by hand for people), what a tool writes in its own format (`bun.lock`, `.jscpd-baseline.json`) or `evals/fixtures/`; `coverage-baseline.json`, which `coverage.ts` writes as Prettier does, is checked. Fix a file it names with `dev/tree-web-workspace/node_modules/.bin/prettier --config dev/tree-web-workspace/.prettierrc.json --write <file>`. `evals/page_checks.js` stays `// prettier-ignore`: the runner calls it as `(code)(page)`, so it ends without a semicolon. `tw.ts` fills the page token into page.html's tag as Prettier writes it (`<meta name="tw-token" content="" />`) |
| jscpd | `.jscpd-baseline.json` | a copied block not in the baseline. After removing a copy, shrink the baseline: `dev/tree-web-workspace/node_modules/.bin/jscpd --format typescript --baseline dev/tree-web-workspace/.jscpd-baseline.json --update-baseline plugins/tree-web/skills/tree-web/scripts dev/tree-web-workspace/scripts dev/tree-web-workspace/tests dev/tree-web-workspace/evals` |
| knip | `knip.json` | an export (value or type) nothing imports, or a file nothing imports. The entries are what runs (`tw.ts`, `lint.ts`, `coverage.ts`, `page.ts` and `phone.ts`, the two browser bundles, `evals/page_fixture.ts`, `evals/run_guard_eval.ts`, the tests `tests/*.test.ts`), so an export a test imports counts, and `testkit.ts`, which only the tests import, is used; one used only in its own file loses `export`. Also an entry in `knip.json` that matches no file. Dependencies are not checked |
| import cycles | `lint.ts` | a cycle between the modules |
| file names | `lint.ts` | a path segment not in lower case (`SKILL.md` and `README.md` aside) |
| ruff | `ruff.toml` | a finding in the Python helpers (`judge.py`, `claude_judge.py`, `evals/geval_grade.py`), which stay Python: DeepTeam and DeepEval are Python-only. Runs through `uvx ruff@0.14.8`, so it needs uv but installs nothing. After editing `judge.py`, also run `tw guard --selftest` |

ESLint's warnings (cognitive complexity over 15, complexity over 20, a function over 80 lines,
more than 4 parameters) are a report and never fail.

The page's script is the plugin's `scripts/page.ts`, served at `/page.js` as a module that Bun
bundles on each load, and a paired phone's is `scripts/phone.ts` at `/phone.js`; both bundle
`scripts/client.ts`, which they share. Constants the server and the page both use are in
`scripts/wire.ts`, and session.json's type and schema in `scripts/session.ts`, which `tw.ts` and
`store.ts` both read. `store.ts` (the save, the restore, the index and the git store) never imports
`tw.ts`, which imports it (the import-cycle gate): what it needs of `tw.ts` (`brief`, a tree's
render) comes in as `views`. A module's functions are not globals, so a function
`evals/page_checks.js` calls inside the page is put on `window` (`openInVsCode`, and the link rule's
`vscodeTarget`, `checkoutOf`, `treeLocations`, `relativeTo`).

## Before a commit

`scripts/staged.ts` is what the pre-commit hook runs (CLAUDE.md, "Commit hooks"): ESLint and Prettier on
the staged files only, in 2 to 3 seconds, with the fixes added to the commit. Its scope is lint.ts's.
The other gates (tsc, jscpd, knip, ruff) read the whole tree and stay in `lint.ts`.

## Coverage

Test coverage of the code may not drop, per file: `bun --no-env-file
dev/tree-web-workspace/scripts/coverage.ts`. It runs the tests
once with `bun test --coverage` (lcov, into a temporary folder) and compares each file's line % and
function % with `coverage-baseline.json`, both rounded down to 0.1. It fails
(exit 1) when a file is more than 0.5 points below its baseline in either, when a file has no
baseline entry, when a baseline entry is no longer measured, and when the tests fail (then nothing
is compared; if a test only ran out of time on a busy machine, run it again). Exit 2 is a usage
error. It prints each file against its baseline, the files that dropped, the overall totals and the
run time. In a session, declare it as a step: `tw step add <s>
coverage="bun --no-env-file dev/tree-web-workspace/scripts/coverage.ts"`.

Measured are the files a test loads, the plugin's and this folder's, without the tests
(`*.test.ts`), node_modules and the bundled `scripts/vendor/`: so `store.ts`, `session.ts` and
`testkit.ts` (the tests' shared helpers) are measured, and not `page.ts` (bundled for the browser
and checked by `evals/page_checks.js`) or the evals' runners. Bun's lcov counts functions only per
file (FNF/FNH, no FN/FNDA records); the function % comes from those. With coverage on a busy
machine, the hooks that start a server ran past bun's 5 s, so each test and hook gets 20 s there (a
test with its own timeout keeps it).

After coverage rises, or when a file is added or removed on purpose, rewrite the baseline with
`coverage.ts --update` (it writes only when the tests pass) and commit its diff with the change: a
new file goes in deliberately. `--update` rewrites every entry, also one that fell by less than the
0.5 points allowed, so for one new file add its entry by hand. It is not a lint gate: lint runs on
every commit and takes seconds, this is the whole suite (over a minute with coverage). Its settings
are flags in `coverage.ts`, never a `bunfig.toml` at the repo root, which would apply them to every
other `bun test` there.
