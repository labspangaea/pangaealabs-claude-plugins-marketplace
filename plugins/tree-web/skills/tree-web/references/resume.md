# `tw resume` and the steps it brings

What to do and tell the user is in `sessions.md`. Contents: [the verb](#the-verb) · [how it
picks](#how-tw-resume-query-picks) · [a branch the remote doesn't
have](#a-resume-whose-branch-the-remote-doesnt-have) · [steps from the store](#steps-from-the-store)

## The verb

- **`tw resume`** alone lists the store's sessions, the newest first; `at` has the stamps `--at` takes (it takes
  an older save's too). A title the guard held reads `[held by the guard: <label>]`. Exit 1 with no store set
  or a guard that can't run; a flag without a session is exit 2.
- **The words after `resume` are one query**, matched over both profiles' sessions. No pick is exit 1, and
  resumes nothing.
- **✗, with the session here as it was:**
  - no save at that stamp (the note lists those there are), or one an older version made: convert the store
    with that version first;
  - a save of the other profile, also with `--force`: the note has the command that resumes it there;
  - a local session with text no save has. `--force` sets its folder aside (`output.aside`);
  - no checkout of a repo: the note names the `--repo <name>=<path>` to pass;
  - a held `session.json` or `save.json`, or a guard that can't run.
- **Each repo's checkout** is the `--repo` you give, else that of an earlier session with the same name and
  remote, else a worktree of the saved branch, added beside a checkout of that remote. The first two are taken
  as they are: one on another branch than the save's is ▲ and in `off_branch`.
- **Commits never pushed from the other machine can't come.**
- **After it**, the session is open, its judge on, and its waiting approvals are expired. `^C` or a kill before
  the last step leaves the local session unchanged. It needs no summary unless ✗.
- **`guard.held`** has places only (`chat.jsonl:<line>`, a file's path, how many files stayed out for their
  names). `guard.record` holds the texts: it is the user's to open on the page, not yours. A forget and a
  resume of one session take turns, up to 5 minutes.

## How `tw resume <query>` picks

Code picks, the same way for one index and one query every time. Pass the user's words, and never choose
from the list yourself.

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
3. **A pick is clear of the rest.** The best session is picked when it scores at least 60 and at least 20
   above the second. Ranking is by score, then the newest save, then the id.
4. **Else no pick**, exit 1: the 5 best as `candidates`. Show them to the user and resume the one they
   name with `tw resume <s>`.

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

## Steps from the store

Anyone who can push to the store can write a step. So every step of a resumed session is refused by
`run` and `ladder` until it was typed or confirmed on this machine, also one whose repo's web address
changed. `tw step add` refuses such a command typed again, and a refresh with it leaves it waiting.

- `tw step confirm <s> --bell` asks in the page's bell. The passkey signs the whole commands; if one
  changed meanwhile, nothing is confirmed. A command that can't be shown as it is (the guard would
  change it, over 16 KB in all, characters that don't show) isn't asked there.
- `tw step confirm <s> <code>`, after the user's yes in the terminal, only while this computer has no
  passkey. The code stands for exactly the commands listed. It can't prove who gave it, so with a passkey
  it is refused and not shown.
- With a passkey, a command the bell can't show can't be confirmed at all. Tell the user which it is and
  leave it to them: they run it in a terminal of their own, or word the command that takes its place, for
  `tw step add`. Don't word one yourself: a step you add runs without anyone's yes.
