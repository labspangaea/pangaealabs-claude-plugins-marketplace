# The store: `tw store` and `tw save`

What to do and tell the user is in `sessions.md`. Contents: [`tw store`](#tw-store) · [`tw
save`](#tw-save) · [a protected branch](#a-protected-store-branch) · [the newest 5
saves](#the-newest-5-saves)

## `tw store`

- **`store set <url>` is refused** (exit 1) once this computer has a passkey, because then only the page sets
  it. Refused too: a public repo (an anonymous `git ls-remote` answers), a password or token in the URL
  (keep it in a credential helper), a remote helper (`<transport>::`), a relative path, a URL that starts
  with `-`, and one it can't clone. It takes `https://`, `ssh://`, `git@host:path`, `file://` and an absolute
  path. A host that asks for a login, or can't be reached, counts as private.
- **A new URL** sets the old clone aside (`note` says where), and is refused while that clone holds commits
  not pushed.
- **`note`** also says when the clone had to be made in full, or a save's push would be refused.
- In the output of `tw store`, `last` is the clone's newest commit and `ahead` its commits not pushed.
- A broken `index.json` in the store is made again from the saves. "a git that was stopped left its lock
  file": remove the named file when no git runs there.

## `tw save`

- **The server does it.** A `tw save` that is stopped (^C, a kill) leaves it going, and its card says how it
  ends. Saves take turns: one waits up to 5 minutes for the store's lock, then is exit 1.
- **What stays here:** commits not pushed and files not committed, the guard's records, an approval's
  signature and keys. `left_out` lists files with why. A resume gets each branch as pushed.
- **Unchanged** (`unchanged` is a stamp): the session's own files equal the newest save's, made in this
  profile. Nothing is written, and only commits an earlier save left waiting are pushed.
- **The guard** redacts every file and judges the run logs (`guard.md`, "Saves and resumes"). A held file goes
  in as a marker, and the save is ▲; a guard that can't run saves nothing. `held_before` counts texts an
  earlier resume held, which this save lacks too.
- **The push** is tried up to 3 times when the remote moved. "another save conflicts with this one": two
  machines saved the session in the same second and this save was dropped; save again. After any other
  failed push the commit stays in the clone, and the next save sends it.
- **`later_save`** (▲): the store has a save later than this machine's clock, so the new one is dated right
  after it. Check the clocks.
- It takes no `--re`, makes no pane, and needs no summary unless ✗. `code` is where each repo's checkout stood
  (`missing: true` when it isn't there); `pruned`, the older saves that left the branch.

A save's files and the clone are described in the first docblock of `app/store.ts`, in the app's repo
(`~/.cache/tree-web/app/<commit>/`).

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
