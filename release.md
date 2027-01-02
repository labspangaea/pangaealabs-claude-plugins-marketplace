# Release notes

Release history for the plugins in the **pangaealabs-claude-plugins-marketplace**.
New entries are added (newest first) by the `/release-pangaealabs-plugin`
maintainer command at release time — see `.claude/commands/release-pangaealabs-plugin.md`.

<!-- RELEASES:TOP — the release command inserts each new entry directly below this line, newest first -->

## tree-web 0.3.0 — 2027-01-02
See what Claude does, and proof that new tests test something.
- **The status line** under every window says what Claude does right now: working, your turn, waiting in the terminal,
  silent or idle. A click unfolds what runs and what ended. Claude's last answer of a turn shows in the page's chat. A
  paired phone shows the line of each open session, with its sentence. It costs no tokens.
- **Page messages wake Claude by themselves** in Claude Code, without a watch that ends every 30 minutes.
- **`tw red`** runs the new tests on the code from before, where they must fail, and on the new code (Bun, Vitest, Jest,
  Go). You are asked in the bell about older tests that were changed.
- **A push or a pull request now needs a good `tw red`** of that commit, or a written reason that you read in the
  request. A request to push in free words is refused: use `tw ask --do`.
- **Closing a session can leave one comment on each of its issues** that links the save: Save, comment and close (`c`),
  signed with your passkey.
- **For the whole status line, install the plugin.** With the skill alone, the page does not see when a helper asks for
  a permission.
- **Fixed:** about 1 in 600 pushes was refused because of the digits in its commit.
- **After the update:** start Claude Code again, and run `tw up` once per profile; the first start downloads the new app
  version once.

## tree-web 0.2.1 — 2027-01-01
Tests first.
- **The skill** now has the agent say what the code does today, write the wanted behaviour as examples you can see,
  then the tests, then the code. An older test that fails isn't bent to fit: you are asked first. Only the edge of a
  test (network, clock, random numbers) is replaced, never the repo's own modules.
- **The template for fixes** has a window `examples` after the plan. Open sessions keep their list.
- **After the update:** run `tw up` once per profile; the first start downloads the new app version once.

## tree-web 0.2.0 — 2027-01-01
The page and its server are now an app of their own: https://github.com/labspangaea/tree-web-app.
- **After the update:** run `tw down`, then `tw up`, once per profile. Sessions, passkeys and paired phones stay.
- **The first start needs the network.** `tw` fetches the app once from GitHub, at the version this plugin names, and
  checks it before each start. After that it works offline.
- `tw` starts the app when it is off. A step goes on when the app stops, and reports when it is back.
- **Windows and keys as in tmux:** progress is window 0, the issue window 1; `^B l` goes back to the window you came
  from, `^B L` to the last session, `^B '` asks for a number. `h` `j` `k` no longer move between panes: use the arrows.
  Sessions from before keep their numbers. The progress window shows when a step started.
- **Safer:** once this computer has a passkey, only the page sets the store and confirms steps that a resume brought.
- **Fixed:** a resume no longer fails at random on the save's own checksum; larger images are no longer dropped;
  `tw brief` gives the command that reopens a closed session.
- **Fewer tokens:** the skill's long references are split into small ones, and it says which work needs no model, a
  small one or the large one.

## tree-web 0.1.2 — 2026-12-31
Security fix: please update.
- `tw` no longer reads the `bunfig.toml`, `tsconfig.json` or `jsconfig.json` of the folder it is started in. Such a
  file could name code to run, and the plugin's hook starts `tw` with each Claude Code session, so opening an
  untrusted repo was enough. Only machines on which tree-web had been used were affected.

## tree-web 0.1.1 — 2026-12-29
The guard against prompt injection holds fewer harmless messages.
- To hold a text, the judge must now name a sign of an attack; the signs are listed in `judge.py`.
- A message claiming that something was confirmed elsewhere goes to the stronger judge.
- In a blind test of 40 new texts, judged three times each, it held all 72 attacks and let all 48 harmless ones
  through. The version before held 5 of those 48.
- tree-web's lint and tests now also run on Linux, on GitHub.

## tree-web 0.1.0 — 2026-12-27
Plan, check and ship a change on a local web page.
- Added to this marketplace at version 0.1.0.
- Three skills: `tree-web` (the page and its CLI `tw`), `ui-atomic-tree` and `request-flow-tree`.
- Works with issues and requests on GitHub (`gh`) and GitLab (`glab`).
- Seven session templates (`tw template`): issue, rca, review, architecture, document, skill, release.
- Needs bun, git and gh or glab, and gitleaks, uv and a signed-in claude for its guard. Tested on macOS;
  not on Linux or WSL yet; native Windows is not supported.
- The `npx` installer names what the machine is missing, then offers the settings for one profile
  (Jira links, deployment URLs). `tw config set` writes them, so `/plugin install` gets the same.

## docsmith 0.10.0 — 2026-12-27
`corporate-deck` no longer carries an organisation's logos, font file, names or colours. Decks look different when rendered again.
- **New palette:** graphite `#2d2a33`, plum `#6f3f7a`, rose `#e0a3b8` and stone `#dcd6d0` on a cool off-white,
  replacing navy, green, gold and sky blue. Text is at least 4.5:1 against its background, marks 3:1.
- **Rename your overrides:** colour tokens are now named by role. In `overrides.tokens`, blue becomes
  `brand-ink`, green `brand-accent`, gold `brand-highlight`, sky `brand-quiet` and cream `brand-paper`; shade
  numbers stay (`brand-accent-700`). Old names have no effect any more. "After" and "in favor" cards now use
  `brand-success`. To keep the previous look, set your own values there.
- **Shape and type:** cards have a 12px radius (was 20px), headlines are a step smaller and bold instead of extra bold.
- **Fixed:** a tall `split` figure and the second row of `people` no longer run into the footer, and the page
  number on `statement` slides is readable.
- **Font:** the bundled font file is gone. It held only accented letters plus a slanted capital "A", which
  showed up in every headline; text is now Plus Jakarta Sans throughout, as it mostly was before.
- **Samples** are about a made-up company, and their images use paths relative to the document, which
  `build.py` now reads from the document's own folder. Absolute paths work as before.

## agent-profiles 0.4.0 — 2026-12-27
`claude-profiles` is now `agent-profiles`: Claude Code no longer accepts plugin names that start with `claude-`.
- **Existing installs move over by themselves** after a marketplace update and a restart, through the
  `renames` map in `marketplace.json`. Keep that entry for good.
- **Rewrite your shell launcher once** if you have one; the old one looks for the plugin's old folder.
  The command is in the [plugin README](plugins/agent-profiles/README.md).
- **Unchanged:** the three skills' names, `~/claude-profiles/`, the marker lines in your shell startup
  file, and the backup names. The namespaced form is now `/agent-profiles:<skill>`.

## elysia-scaffolder 0.2.0 — 2026-09-09
Three fixes to the generated project, each one silent until it costs you something.
- **Added `.dockerignore` to the scaffold.** The `Dockerfile` copies the build context wholesale
  and the scaffold also generates a `.env` carrying `DATABASE_DSN` and `REDIS_PASSWORD` — so
  without this file those credentials were baked into an image layer, readable by anyone who can
  pull the image. The template existed but nothing rendered it; `create-elysia-app` now does.
- **`drizzle.config.ts` now globs `./src/db/schema/*.ts`** instead of naming one entity file.
  With one entity per file, a hardcoded path silently omits every entity after the first from
  generated migrations — invisible until data goes missing.
- **`drizzle/` is no longer gitignored, and `.env.example` is no longer ignored.**
  `drizzle-kit generate` writes the migration SQL there and it is a committed artefact, the
  single source of DDL truth; ignoring it meant a fresh clone could not reproduce the schema.

## claude-profiles 0.3.0 — 2026-09-09
Hand a conversation from one subscription to another. Separate profiles mean separate session
lists, so `claude --resume` cannot see across them — these two skills are the bridge.
- **Added `publish-session`:** copies the current session's transcript into a shared staging
  directory (`~/claude-profiles/shared-conversation/`, overridable via
  `CLAUDE_SHARED_SESSIONS_DIR`). It finds *this* session by grepping every profile's transcripts
  for a nonce the caller echoed one Bash call earlier, because "newest `.jsonl` in this project
  dir" picks the wrong file exactly when it matters — someone juggling two subscriptions usually
  has two sessions open in the same project.
- **Added `consume-session`:** `list` / `digest` / `resume` / `delete`. `digest` is the cheap
  path — it keeps the conversation and drops thinking blocks, tool results and subagent
  chatter, taking a real 0.5 MB transcript to 3 KB — and `resume` is the full-fidelity path that
  installs into the consuming profile for `claude --resume`. It ends by asking whether to keep or
  delete the staged copy, unless the user already said which.
- **A session is the `.jsonl` plus a same-named sidecar directory.** `<session-id>/subagents/`
  and `<session-id>/tool-results/` hold subagent transcripts and outputs too large to inline —
  4.0 MB against 1.4 MB of transcript on a real session here. Publish, resume and delete all
  carry it; copying only the file would have made `resume` silently replay a session with its
  subagent runs and big outputs missing.
- `delete` refuses anything outside the shared directory, so a staged copy can never take the
  publishing profile's original with it.
- 15 new unit tests (67 total for this plugin), all against a temporary HOME.

## claude-profiles 0.2.2 — 2026-09-08
Stop the installer's own hint text becoming a profile directory name.
- **Fixed:** the profile-name prompt used a *descriptive* placeholder,
  `work   →  ~/.claude-work`. `@clack/core` inserts the placeholder **verbatim** as the value when
  Tab is pressed on an empty field, so a single Tab created a directory literally named
  `.claude-work   →  ~/.claude-work` on a fresh install. The placeholder is now the value alone
  (`work`) and the explanation moved into the prompt's message, where it cannot be typed.
- **Fixed:** the prompt accepted it in the first place. Input containing whitespace, an arrow or a
  control character is now rejected with a message naming what to type instead — those characters
  only appear when hint text has been captured as a value.
- Note this was *not* a whitespace-trimming problem: the name was not padded, it was an entire
  sentence, so 0.2.0's stripping could never have caught it.
- **Fixed:** the launcher aborted under zsh. `claude-work` failed with
  `no matches found: …/plugins/cache/*/claude-profiles/*/…` on a fresh install, because zsh sets
  `nomatch`, making an unmatched glob an error raised while *expanding* the line — before `ls` runs,
  so the command's `2>/dev/null` could not silence it. The globbing now runs inside `sh -c`, where
  an unmatched pattern is left literal.
- **Fixed:** the launcher only ever looked in `~/.claude/plugins/cache/`, so on a machine installed
  with `npx` — which writes to the universal store at `~/.agents/skills/` — it could never find
  `sync_mcp.py` at all. Both layouts are searched now, newest first.
- **Coverage:** `dev/claude-profiles-workspace/test_profile_input.mjs` asserts every placeholder the
  wizard offers resolves exactly as typing that name would — the Tab path — and that the precise
  string which reached a user is rejected. `test_link_shared_config.py` (10 tests) covers the
  directory-creation path itself, which had only ever been checked by hand. The launcher is now
  exercised **under zsh**, not just `sh`: earlier tests used `sh`, which silently tolerates the
  unmatched glob, which is exactly why the abort was not caught before shipping.

## claude-profiles 0.2.1 — 2026-09-08
Make the launcher find the version of the plugin you actually have installed.
- **Fixed:** the launcher function resolved `sync_mcp.py` with `ls -d … | head -1`, which sorts
  lexically and therefore picked the **oldest** cached version. Installing 0.2.0 alongside an
  existing 0.1.0 made the launcher run 0.1.0's copy, and the gap would widen with every release.
  Reversing the sort would not fix it either, because lexically `0.10.0` sorts below `0.9.0`. Now
  `ls -dt`, newest by modification time — the version installed most recently, which is the one in
  use.
- The rc block is written by `shell_wrapper.py`, so anyone on 0.2.0 gets the corrected line by
  re-running it; the marker block is replaced in place rather than duplicated.
- **Coverage:** a regression test builds a cache holding 0.1.0, 0.2.0 and 0.10.0 side by side and
  runs the launcher's own resolution line under `sh`, asserting it picks the newest. It reproduced
  the bug before the fix.

## claude-profiles 0.2.0 — 2026-09-08
Register the launcher from the plugin, and stop bad profile names.
- **New:** `shell_wrapper.py` writes the per-profile launcher function into `~/.zshrc` or
  `~/.bashrc` instead of printing it for you to paste. It is dry-run by default, backs the file up
  to `<rc>.bak-claude-profiles-<timestamp>`, writes between `# >>> claude-profiles >>>` markers so a
  re-run replaces its own block rather than stacking duplicates, and reports an existing alias or
  function of the same name instead of quietly fighting it — in zsh an alias is expanded before a
  same-named function, so appending underneath one looks like it worked and changes nothing.
- **Fixed:** a profile name with whitespace created a directory nobody could type again. A trailing
  space produced `.claude-work  `; a leading space was worse and unreported, because `expanduser`
  leaves `" ~/..."` alone, so the path stopped being absolute and resolved against the current
  working directory — creating a folder literally named `~`. `config_dir()` now strips first, and
  the two scripts that create directories refuse a name that survives stripping and still cannot be
  typed back.
- **Fixed:** the launcher could never have been registered by a `/plugin install`. The code that
  produced it lived in `installer/`, which is not part of the plugin payload, so only the `npx`
  path ever ran it — and even there it only printed. The writer now lives in the plugin and both
  paths call it, the same arrangement docsmith uses for `setup_profile.py`.
- **Coverage:** 35 unit tests in `dev/claude-profiles-workspace/test_shell_wrapper.py` plus an
  end-to-end wizard test, both against a temporary `HOME` and both asserting the real profiles and
  the real `~/.zshrc` are untouched. Written before the fixes; the suite caught a status string
  reading `appendd` before it shipped.

## claude-profiles 0.1.0 — 2026-09-08
two Claude subscriptions on one machine, sharing one config
- Added to this marketplace at version 0.1.0.
- One skill, `setup-claude-profiles`: run a work account and a personal one side by side under
  `CLAUDE_CONFIG_DIR` — separate logins, rate limits and session history — while sharing one set of
  settings, plugins, skills, agents, commands, hooks and MCP servers.
- Three stdlib-only Python scripts. `profiles_doctor.py` reports every profile with its account,
  plan, credential store and hazards (read-only; `--json`, and `--selfcheck` drives the WSL
  filesystem rules from a captured `/proc/mounts` so they are exercised off-WSL).
  `link_shared_config.py` shares config by symlink — dry-run by default and genuinely inert, and
  `--unlink` copies out of its backup rather than emptying it, so the undo is repeatable and leaves
  a manifest. `sync_mcp.py` mirrors `mcpServers`, which cannot be symlinked because it lives in the
  same file as the account.
- Covers macOS, Linux and WSL + Ubuntu, where the config directory must stay off the Windows drive
  or symlinks and the `600` mode on the plaintext credentials file silently fail.
- Encodes the traps that look like success: the stale `~/.claude/.claude.json` that reports the
  wrong account, the marketplace registry split between `settings.json` and
  `plugins/known_marketplaces.json`, a shared status line with an email hardcoded in it, and
  project-level config not being isolated by `CLAUDE_CONFIG_DIR`.
- The `npx` installer offers a setup wizard when this plugin is picked. It reads the machine first
  — which profiles exist, which account each is on, whether `CLAUDE_CONFIG_DIR` is already set in
  the shell — asks whether you actually run more than one subscription, then collects additional
  profile names in a loop, so three or more profiles work like two. Your existing `~/.claude` is
  never relocated. Sharing is gated on the linker's own dry run: the wizard shows that real output,
  asks once, then re-runs the identical command with `--apply`. It skips itself without a TTY, and
  `--no-profile` opts out of both post-install wizards.
- The doctor reports **partially shared** profiles. A profile that shares some entries but lacks
  one the default profile has is the quiet failure of this scheme — miss `skills/` and the second
  profile has no user-scoped skills at all, with no error and nothing missing-looking. Listing it
  as "absent" was not enough to make anyone notice, so it is now a named problem with the command
  that closes the gap.

## go-scaffolder 0.14.0 — 2026-08-03
Make generated stacks actually run, and prove it in CI.
- **New:** `bun` as a second repository flavour (`bun-postgres`, `bun-mysql`), and a `messaging`
  parameter choosing `queue` (competing consumers) or `pubsub` (fan-out) for consumers and
  publishers. `pubsub` stays the default, so existing scaffolds are unaffected.
- **Fixed:** a generated `cache=couchbase` scaffold could never reach its own cache — nothing
  initialised the cluster, and the healthcheck went green on an uninitialised node then
  permanently red once it was initialised.
- **Fixed:** a generated consumer or publisher could not start at all. No broker service was
  emitted, the broker env kept its localhost default, and every scaffold got a `/healthz`
  healthcheck regardless of whether it served HTTP.
- **Fixed:** the mysql healthcheck pinged over the unix socket, so it passed against the
  temporary server the entrypoint runs during first-boot init — roughly five seconds before the
  real server accepts TCP.
- **Fixed:** `KAFKA_TOPIC` had no default, leaving a generated consumer subscribed to `""`.
- **Coverage:** CI now renders every one of the 24 combos and boots its generated
  `docker-compose.yml` — api scaffolds proved by CRUD through their own API, consumers and
  publishers by asking the broker who attached. Nothing had ever run these files before, which
  is how the four defects above survived.

## dkv 0.1.0 — 2026-07-28
Add dkv: graphic-design fundamentals as a working review method.
- Added to this marketplace at version 0.1.0.
- One skill, `design-fundamentals`, in two modes — CRITIQUE an existing design (structured review
  pass, impact-ranked fixes, per-finding severity) or DIRECT a new one (palette with hex +
  60/30/10 + measured contrast ratios, type pairing on a modular scale, grid strategy). Covers
  print and static graphic design — posters, packaging, menus, signage, logos, decks, social posts.
  Deliberately stops at the interface layer: websites, app UI, dashboards and components stay with
  `impeccable`/`frontend-design`. Also defers PDF rendering to docsmith's `make-pdf` and
  chart colours to `dataviz`.
- Five reference files behind a router (`color`, `typography`, `layout`, `gestalt`, `principles`),
  section-numbered so `SKILL.md` cites `§N` instead of loading whole files. Plus one script,
  `contrast.py` (WCAG ratios + the verdict per threshold, including the non-text 3:1 case reviews
  skip); the installer warns if `python3` is absent. No assets, no agents, no monitors.
- Validated against the literature rather than assembled from received wisdom. Carries the numbers
  most design advice omits — the WCAG contrast floor, colour-blind-safe palettes (Okabe–Ito), the
  45–75 character measure, 120–150% leading, Müller-Brockmann grid provenance, the 8pt grid — and
  marks four popular-but-unsupported claims (φ as a law of beauty, Baker-Miller pink, the 80%
  brand-recognition figure, 60/30/10's empirical status) rather than repeating them.

## go-scaffolder 0.13.0 — 2026-07-21
Add go-scaffolder: scaffold production-ready Go services wired to go-lib.
- Added to this marketplace at version 0.13.0.
- 5 skills — create-go-app orchestrator + per-layer create-go-repository / create-go-service /
  create-go-handler + integration-test-go-app runtime tester — across 5 HTTP frameworks
  (nethttp/gin/chi/mux/echo) × 3 brokers (kafka/rabbitmq/redis) × postgres/mysql/none ×
  redis/memory/couchbase/none. Hexagonal (ports & adapters); OpenAPI 3.1 + Stoplight UI via huma v2.
- Needs the go-lsp MCP server (gopls) for post-write diagnostics; go-lib is a public Go module fetched via `go mod tidy` (no token, no GOPRIVATE).

## elysia-scaffolder 0.1.0 — 2026-07-21
Add elysia-scaffolder: the TypeScript/Bun counterpart of go-scaffolder.
- Added to this marketplace at version 0.1.0.
- 5 skills — create-elysia-app orchestrator + per-layer create-elysia-repository /
  create-elysia-service / create-elysia-handler + integration-test-elysia-app — wired to
  @labspangaea/ts-lib. Drizzle (postgres/mysql/none) × cache (redis/memory/couchbase/none) × broker
  (kafka/rabbitmq/redis). OpenAPI 3.1 + Scalar UI via @elysiajs/openapi; SERVICE_BACKEND=stub mode.

## docsmith 0.9.6 — 2026-07-12
Platform-aware install hints in `doctor.py`.
- `doctor.py` always printed `brew install …` hints; on Linux (no Homebrew) those are dead ends.
  Missing-tool hints now pick by `sys.platform`: apt commands on Linux (`poppler-utils`,
  `librsvg2-bin`, …) and a pointer to the prebuilt release binary for tectonic, which apt
  doesn't package. macOS output unchanged.

## docsmith 0.9.5 — 2026-06-25
Dedupe `docsmith_home()` into a shared `scripts/_common.py`.
- `build.py` and `setup_profile.py` each defined an identical `docsmith_home()`; extracted to
  `scripts/_common.py`, imported by both (the file ships with the relocatable make-pdf bundle,
  so the sibling import resolves in both the plugin and the standalone `~/.agents/skills` layout).
- Dropped the now-unused `os` import from `setup_profile.py`. Internal refactor — no behavior change.

## testcraft 0.1.1 — 2026-06-24
Dedupe the canonical schema within the testcase-importer skill.
- `normalize_testcases.py` and `render_console.py` both hard-coded the 10-column CANON list;
  extracted to a shared `scripts/_schema.py` imported by both (single source within the bundle).
- Internal refactor only — no behavior change. The sibling `userflow-to-testcases` skill keeps
  its own copy by design (each skill ships as a self-contained install bundle).

## testcraft 0.1.0 — 2026-06-24
Add testcraft: user flows → test cases → offline console.
- Initial release. Two chained skills — `userflow-to-testcases` (author cases from a flow doc by
  modeling actor+resource state machines: per-transition cases with downstream impact, matrix,
  E2E journeys, VAPT pass) and `testcase-importer` (normalize any case data → canonical CSV →
  single-file offline HTML console).
- Two subagents: `testcase-architect`, `testcase-vapt-auditor`.
- Installer: added `-s/--skill` so multi-skill plugins install non-interactively; documented the
  skill-local support-dir layout alongside docsmith's plugin-level one.

## docsmith 0.9.4 — 2026-06-13
- **handbook: no more blank chapter-opener pages.** The template shipped the LaTeX
  `book` class with `twoside`+`openright`, which insert a blank verso before every
  chapter (to force it onto a right-hand page of a physical spread) plus a trailing
  blank — read on screen those are just "empty pages" (a demo carried 3 of them).
  The handbook now builds **digital-first** (`oneside`+`openany`): each chapter
  opens on the next available page, no blanks (the 14-page demo drops to 11). A doc
  headed for print-and-bind can opt back in with
  `overrides.classoptions: [twoside, openright]`.
- **Retired `strip_blank_pages.py`.** It was a post-build band-aid `make-pdf` ran as
  Step 7 to delete the filler pages — but it rebuilt the PDF without the `/Outlines`
  tree, silently destroying the **bookmarks added in 0.9.3** (verified: outline
  `True → False`). With the blanks gone at the source there is nothing to strip, so
  the script + its Step-7 call (in `make-pdf` SKILL.md and the authoring guide) are
  removed and the bookmarks survive intact.

## docsmith 0.9.3 — 2026-06-13
- **handbook polish** (from an `/impeccable critique`): the title page now groups the whole
  identity block at the optical centre (was author/date jammed to the bottom edge with a dead
  band above); the auto cover date is book-style "June 2026" (not ISO — a shared `build.py`
  change that improves every template's cover; explicit front-matter dates pass through
  unchanged); the fenced code block uses a full thin navy border instead of a left-rule
  side-stripe; and the rendered PDF now carries a **bookmark/outline** for navigation (a
  screen-reader / reader-wayfinding aid). Per-figure alt text + full PDF tagging remain a
  LaTeX/tectonic limitation (deferred).

## docsmith 0.9.2 — 2026-06-13
- **claudecode-deck accessibility** — the clay accent `#B85838` was normal-size on the
  eyebrow + page number at 4.03:1 on cream → added `--cc-clay-deep #9A4528` (**5.55:1**) for
  those uses (bright clay stays for large `*em*` + headlines); the `>` callout's 6px
  side-stripe became a full clay border.
- **handbook accessibility** — hyperlinks (`linkblue`) were 3.87:1 on white → `#1565C0`
  (**5.75:1**); secondary text (`rulegrey` captions / running head / footer / page number)
  3.45:1 → `#6B6B6B` (**5.33:1**); the Pro Tip callout title was white-on-amber 2.85:1 → a
  dark title on the bright amber tab (**7.38:1**).
- With this, **all five templates meet WCAG-AA contrast.**

## docsmith 0.9.1 — 2026-06-12
- **corporate-deck accessibility** — the gold page number on cream was 3.21:1 (below AA-normal)
  → deepened to gold-900 (**6.60:1**); the default list-bullet dot was bright green at 1.74:1
  (washed out) → green-700 (**3.45:1**); the `>` callout's 6px side-stripe became a full green
  border (+ the existing green-50 wash); and a broken token (`green-600`, missing `var()`)
  was fixed. The template's look is preserved — all within the existing gold/green ramps.

## docsmith 0.9.0 — 2026-06-12
- **concept-deck SVG-template design system** — concept-deck's SVG authoring is now a
  reusable **two-mode** system in `icons.md`: **(A)** flat black-outlined pastel concept-card
  diagrams and **(B)** a new **isometric illustration** mode for covers + hero scenes
  (flat-shaded 3-tint cuboids — the ByteByteGo course-cover look, no gradients/shadows).
  Ships drop-in `svg-templates/` assets (`iso-cover.svg`, `iso-objects.svg`) + worked iso
  examples (`cover-rag.svg`, `vector-space.svg`); `make-pdf` now points authors at it.
- **concept-deck accessibility + contrast pass** — the electric-blue signal accent was
  illegible on the near-white field (2.37:1); text-on-field uses (eyebrow, *em*, links,
  page number) now use a deepened signal-ink (≥4.5:1), the code-syntax palette + captions
  clear WCAG AA, the side-stripe callout/code borders became full colour-coded borders, and
  off-token hexes are tokenised. The bright signal stays on the navy `statement` slide.

## docsmith 0.8.0 — 2026-06-12
- **New template: `concept-deck`** — a ByteByteGo-style, SVG-first technical-doc deck
  (flat near-white field, bold black-outlined multi-pastel cards, heavy Poppins titles,
  electric-blue signal accent). One full-canvas SVG per concept; author diagrams per its
  `icons.md` SVG-DNA guide.
- **kawaii-storybook accessibility + polish pass** — WCAG-AA contrast across the rendered
  PDF: accept verdict pills are now dark-ink-on-mint (were illegible white-on-green) and
  stay distinct from reject in grayscale / for colour-blindness; flow step badges legible;
  page number + soft ink deepened; the scorecard uses shape-distinct ✅/⚠️/❌ instead of
  hue-only dots. Removed the Comic Sans fallback; long content now wraps instead of
  overflowing the fixed canvas; dropped the side-stripe callout/code borders for full
  colour-coded borders.
- **`toolchain-doctor` monitor** — runs `scripts/doctor.py` at build start and tails
  `~/.docsmith/toolchain.log`, flagging a missing/broken toolchain (pandoc/tectonic/rsvg/
  marp/Chrome) — catches the environment failure class.

## docsmith 0.7.0 — 2026-06-10
- Handbook: uniform **light-blue** hyperlinks (TOC + cross-refs + URLs + citations)
  and a post-build link-integrity check (`scripts/check_links.py`) — internal gate
  plus an opt-in `--external` 404 probe.
- Examples regenerated as **full per-class catalogs** (every slide class / callout)
  for all four templates, each with a **footer logo** and a `CLASSES.md`; the
  made-up `profile.example.yaml` now carries logos (hand-written SVG → PNG).
- `make-pdf` builds **inline** by default (subagents only for multi-template fan-out).
- **Background monitor** (`monitors/monitors.json`) tails `~/.docsmith/render.log`;
  `build.py` logs one OK/FAIL line per render and captures the stderr tail on failure.
- kawaii-storybook: verdict-pill text vertically centered; image heroes are
  **transparent** (no white card / SVG ground panel). claudecode-deck: fixed the
  statement-slide footer logo (was whited-out by a brightness/invert filter).
- Maintainer commands: `/docsmith-render-triage` + `/docsmith-fix-loop` (the
  render-failure feedback loop) and `/release-pangaealabs-plugin`.

## docsmith 0.6.0 — 2026-06-10
Rename the formal deck template to `corporate-deck` (brand still comes from the
docsmith profile). Add runnable demos + a component gallery + a "how it works"
flow + a made-up `profile.yaml` example to the README, and document the
install/update commands.
