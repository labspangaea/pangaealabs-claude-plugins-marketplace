# Runs, ladders and deployments

Contents: [the verbs](#the-verbs) · [what `tw red` checks](#what-tw-red-checks) · [result
levels](#result-levels) · [what `tw deploy` waits for](#what-tw-deploy-waits-for)

## The verbs

- **`run`** runs a step of `session.json` with `sh -c` in its repo's work tree and reads the result from
  the log. A log with an error or a crash is ✗ also when the shell exits 0 (`bun test | tee log`).
  - A step still running is refused with exit 3.
  - A child that holds the step's output is stopped about 2 s after the shell ends: at least ▲, "left a
    process running, now stopped".
  - ^C or a kill stops the whole step, and the run is still saved. A step goes on when the page's server
    stops or restarts; over 16 MB of output that waits for it is cut from the front, and a line over 1 MB
    is left out: the log says so, and the result is ▲ at best.
  - `failures` and `tail` are guarded. A run that needs no summary prints without `tail`: the log pane has
    it. The output has `commit` (`+ uncommitted changes`).
- **`ladder`** runs the steps in order, each as its own run with its own card, and stops at the first ✗
  unless `--keep-going`; `name!` runs alone.
- **`wait`**: `state: "lost"` when the run's process died, or nothing was heard of it for 2 minutes. Exit 3
  after `--minutes` with the run still going.
- **`step add`** adds or replaces a step without collecting again. It refuses a command that waits for the
  user (`resume.md`, "Steps from the store").
- **Refused before they start** (exit 1, no run): `run`, `ladder` and `deploy` when the folder of a repo they
  need is gone (`folder-gone.md`); and with exit 2 when `scripts/agent/tw-cli.ts` runs with plain `bun`,
  which would load the current folder's `.env` into the step. The launcher `tw` doesn't.

## What `tw red` checks

`tw red <s> <repo>` shows that the new tests prove the change. It compares the checkout's commit with where it
left the branch its request goes into (`--into <branch>` for another one; use the same one in `open`), and runs
the tests of Bun, Vitest, Jest and Go in two temporary copies. It can take minutes and then wait for the user, so
run it in the background. Commit first: other work in the checkout stays as it is and is not checked. Ignored
files, such as `.env` or generated code, are not in the copies; `node_modules` is.

Each new or changed test, in `output.tests`:

| state | means | then |
| --- | --- | --- |
| `proven` | fails in an expectation on the old code, passes now | good |
| `weaker` | fails there for another reason, such as a function that wasn't there yet | good; the user sees it |
| `passes-before` | passes on the old code too, so it proves nothing | fix the test. Only when it tests what was there already: `--keeps "<why>"`, which makes it `kept`. One reason counts for every such test of the run, so fix the others first |
| `fails`, `not-run` | on the new code | fix it; `said` and the log pane say why |
| `no-runner` | its file has none of the four runners | it needs a `reason` at the push |

- **`failing`**: older tests that fail now. The code is wrong until shown otherwise.
- **`older`**: what older tests lost: a changed or deleted test, an added `.skip` or `.only`, a changed helper.
  When only these are left, the command asks the user in the bell, old and new side by side, and waits
  (`--minutes`). Their answer is `asked`; exit 0 on a yes, which holds for just this change, in later commits
  too. A yes to a `tw question` doesn't count. A test that now expects less passes on the old code as well:
  it needs `--keeps` before the user is asked.
- **After a no:** put the test back and commit. Run it again with no change only when they say so: it asks again.
- **No new test**: exit 0 when the older ones pass, but the push needs a `reason`.
- **Nothing was proven**: only texts changed, or no test has one of the four runners. Exit 0.
- **^C or a kill** removes the copies and ends the run (exit 1). One test file has 5 minutes.
- The result counts for that content and base: after another commit or an update from main, run it again.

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

## What `tw deploy` waits for

It asks each app's dev version URL (`tw config set deploy.<repo> <url>`; none set: exit 2) every 30 s until
dev runs a commit that contains the sha, or time runs out (30 minutes, or `--minutes`). It logs every answer
in window `deployment`. ✗ unless every app is deployed. It fetches first, and stops there with git's message
when the host can't be reached.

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
