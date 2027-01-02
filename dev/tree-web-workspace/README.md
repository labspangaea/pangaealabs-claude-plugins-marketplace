# Tests and evals (for whoever changes the skill)

The plugin's code is in `plugins/tree-web/`; its tests, lint, coverage baseline and evals are here,
so that installing the plugin brings none of them. The page, its server, the guard and their tests are the app's,
in https://github.com/labspangaea/tree-web-app. Every command below runs from the repo root.

`bun --no-env-file dev/tree-web-workspace/scripts/test.ts [<file>…]` runs them side by side: each test file in a
process of its own, as many at once as the processor and the free memory allow, which it says. Two runs at the same time
share that number, also one of the app's repo, which has the same script. A file that can't run beside another gets a
line `// alone: <reason>`. `.github/workflows/tree-web.yml` runs them on Linux for
each PR. They run `tw` against the app it is pinned to (`PIN` in `scripts/agent/program.ts`):
`tests/app.suite.ts` fetches it once into `node_modules/.cache`, never into your `~/.cache/tree-web`.
`TREE_WEB_APP_REPO=<checkout>` runs them against that checkout instead: it has to have the pinned commit, and
to be at it, or `contract.test.ts` fails where its `shared/` differs from the plugin's copy.

## A new version of the app

1. In `program.ts`, set `commit` to the full id of a commit on the app's `main`, and `tree` to `git rev-parse <commit>^{tree}`.
2. Copy its `shared/` over `scripts/shared/`, and its two `example-issue-16.*` over those in `references/`.
3. Run the tests, `e2e.sh` and `test_wizard.mjs`.

## The tests

| File | What |
|---|---|
| `moved` | every verb through the command: what it prints and its exit code (`moved.fixtures.json`), held texts, the app off, a port it can't have |
| `fetch` | the app `tw` fetches, checks before each start and replaces when the plugin names another |
| `start`, `program` | the app a verb starts when it is off; the commands `tw` hands to the app's own program, and an app of an older version |
| `launcher` | nothing a `bunfig.toml` or `tsconfig.json` of the current folder names runs |
| `red` | what `tw red` runs on the old and the new code: small real repos with the real Bun, Vitest, Jest and Go (without Go its tests are skipped), and nothing left behind or changed |
| `redcmd` | `tw red` from the command to the push: the verdict, the user's yes or no in the bell, `tw ask --do` and `tw do` to a bare repo, ^C; the real app, git and Bun |
| `agent`, `act` | the agent part's requests: what is signed, strangers on the port, slow work |
| `testrun` | the script that runs the tests: how many at once, two runs, a file that crashes |
| `contract` | `agent/` loads all of itself and of `shared/` and nothing else; `shared/` is the pinned app's, byte for byte |
| `runner`, `deploy`, `steps` | a step, a ladder and a deploy over the two parts: an app killed meanwhile, lost and stopped runs |
| `follow` | `tw watch` and `tw hook` the same way (`follow.fixtures.json`) |
| `live` | what Claude Code's hooks run (`scripts/live.sh`): what is reported of the real one's events (`live.fixtures.json`), which session a conversation is on, the watch that wakes it, and that nothing is started, printed or held up otherwise |
| `asking` | `tw ask`, `tw step confirm --bell`, `tw lessons file`: files edited while they wait, another passkey, a restart, a slow guard |
| `jobs` | `tw save`, `tw forget`, `tw resume`: stopped in the middle, one job asked for twice |
| `collect`, `shipping`, `mr` | `tw new-session`; `tw shot` and `tw mr`; the final text is the approved one |
| `actions`, `actions-gitlab` | `tw do` on a stand-in for `gh`, then for `glab` (`actions.suite.ts`) |
| `question`, `paste`, `render`, `config`, `requests`, `tw`, `verbs` | one verb or message each; `verbs` has the flags, `--help` and the launcher in each shell |
| `lint`, `staged`, `coverage` | this folder's own scripts |

`stubbed.ts` gives a root with a stub judge, gitleaks and glab, and `serve()`, the app on it for a browser that has access
(`here`: in the test's process, for one that sets the clock). `runs.suite.ts` has `newSession`, `runStep`, `deploy`,
`shot`, `mrDraft` and `ask`, with `approveOnPage` for the user's yes. `chats.suite.ts` has sessions with a chat of their own. `testkit.ts` puts the stand-ins of `tests/bin` in
the place of gh and glab, so no test starts the real ones, and gives a verb that asks the app one on the test's root
(`withApp`); `appOf` is one the test kills and starts again.

**No test touches a real profile.** Each has a temporary `HOME` or `TREE_WEB_ROOT` and a free port
(`freePort`: below those the system gives out, so nothing takes it while the app is away), never 4317 or 4327.

`bash dev/tree-web-workspace/e2e.sh` runs an installed copy of the skill from `tw up` to the page on a
temporary `HOME` (stand-ins for glab, gitleaks and the judge), and reads the page with the access its link
gives. It fetches the app as a user's `tw` does, unless `TREE_WEB_APP_REPO` is set.

`test_wizard.mjs` runs the installer's tree-web step (accept, skip, bad input, missing tools, no
TTY) and a whole install, in a temporary folder and on a free port, never the user's page: `npm ci`, then
`node dev/tree-web-workspace/test_wizard.mjs /tmp/wiz-tw`.

## The evals

`evals/evals.json` (what an agent does with the skill, graded by `evals/geval_grade.py`, which takes its judge from the app at
`TREE_WEB_APP_REPO`) and `evals/skills/` (the two tree skills). The guard's evals and the page's checks are in the app's repo.

## Lint

`bun --no-env-file dev/tree-web-workspace/scripts/lint.ts` (exit 0 passes, 1 fails, 2 when the
tools are missing: `bun install` in `dev/tree-web-workspace`, once per checkout). In a session,
declare it as a step: `tw step add <s> lint="bun --no-env-file
dev/tree-web-workspace/scripts/lint.ts"`. It checks the plugin's scripts and this folder's
`scripts/` and `tests/`, and the Python in `evals/`.
It runs, in order:

| Gate | Config | What fails |
|---|---|---|
| tsc | `tsconfig.json` | a type error; strict |
| eslint | `eslint.config.mjs` | `any`, a name against the naming rule, an `as const` set not in UPPER_CASE, a session helper without `(root, s, …)` first, `pkill`/`killall`, `process.kill` without a saved pid, two identical functions, a raw string compared where a named constant exists (`run.state === 'done'` for `RUN_STATE.DONE`; the local rule `eslint-rules/no-literal-for-constant.mjs`, off in tests, which assert the wire value), the same string 3 times in one source file (`sonarjs/no-duplicate-string`; strings under 10 characters and object keys don't count; off in tests, which repeat wire values on purpose), an `as` that narrows a type (`@typescript-eslint/no-unsafe-type-assertion`: JSON that enters is checked by a Joi schema next to its type (`scripts/shared/shape.ts`), or the Joi-free checks in `scripts/shared/narrow.ts` (`isObject`, `field`, `isOneOf`); off in tests), a number that is not a named constant (`@typescript-eslint/no-magic-numbers`: -1, 0, 1 and 2, array indexes, a `parseInt` radix and an object's values don't count, so `404` is `HTTP.NOT_FOUND` and `slice(0, 7)` is `slice(0, SHORT_SHA)` from `scripts/shared/wire.ts`; off in tests, which assert wire values), a module of `scripts/agent/` that takes anything of the app's but `scripts/shared/`, and one of `shared/` that takes anything else, by import (a type's too) or by a path (the local rule `eslint-rules/border.mjs`: the app is a repository of its own, and `shared/` a copy in each; only `agent/launcher.ts` names the `tw` beside `scripts/`), `expect(promise).rejects` or `.resolves` without `await` |
| prettier | `.prettierrc.json`; the scope is `PRETTIER` in `lint.ts` | a file that is not formatted, among the code and config: the plugin's `scripts/{agent,shared}/*.ts`, and here `{scripts,tests}/**/*.ts`, `{tests,evals}/*.json`, `eslint-rules/**/*.mjs` and `*.{mjs,json}`. Not markdown (`SKILL.md`, `references/`: written by hand for people), what a tool writes in its own format (`bun.lock`, `.jscpd-baseline.json`); `coverage-baseline.json`, which `coverage.ts` writes as Prettier does, is checked. Fix a file it names with `dev/tree-web-workspace/node_modules/.bin/prettier --config dev/tree-web-workspace/.prettierrc.json --write <file>`. |
| jscpd | `.jscpd-baseline.json` | a copied block not in the baseline. After removing a copy, shrink the baseline: `dev/tree-web-workspace/node_modules/.bin/jscpd --format typescript --baseline dev/tree-web-workspace/.jscpd-baseline.json --update-baseline plugins/tree-web/skills/tree-web/scripts dev/tree-web-workspace/scripts dev/tree-web-workspace/tests` |
| knip | `knip.json` | an export (value or type) nothing imports, or a file nothing imports. The entries are what runs (`tw-cli.ts`, `lint.ts`, `staged.ts`, `coverage.ts`, `tests/*.test.ts`), so an export a test imports counts, and `testkit.ts`, which only the tests import, is used; one used only in its own file loses `export`. Also an entry in `knip.json` that matches no file. Dependencies are not checked, nor `scripts/shared/`: the app uses what `tw` doesn't |
| import cycles | `lint.ts` | a cycle between the modules |
| file names | `lint.ts` | a path segment not in lower case (`SKILL.md` and `README.md` aside) |
| ruff | `ruff.toml` | a finding in the Python of `evals/`, which stays Python: DeepEval is Python-only. Runs through `uvx ruff@0.14.8`, so it needs uv but installs nothing |

ESLint's warnings (cognitive complexity over 15, complexity over 20, a function over 80 lines,
more than 4 parameters) are a report and never fail.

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
(`*.test.ts`), node_modules and the bundled `scripts/shared/vendor/`; what only a `tw` in a process of its own runs
does not count. Bun's lcov counts functions only per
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
