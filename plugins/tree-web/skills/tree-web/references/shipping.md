# Screenshots, the MR or PR, the deployment

In a repo on GitHub everything here says PR, and the verb stays `tw mr`. A refusal or a field that isn't clear:
`mr.md`; the deployment's states: `runs.md`.

## Screenshots

`tw shot <s> <png> --screen "<screen>" --role "<role>" --when before|after [--note "<what it shows>"]`,
once per screen and role. Window `screens` shows a before | after table. Crop to the evidence. After
the deploy, `--when dev` fills `deployment/dev-check`. A PNG is kept as a lossless WebP when that is
smaller (the same pixels), so its asset may end in `.webp`: upload that one.

## The description

`tw mr <s> <repo> --draft --what what.md --captures caps.md --words words.md` builds it in tw's
template: the repo's resolved trees, the screenshots, and this repo's rungs of the newest ladder that
ran any. It becomes pane `ship/mr-<repo>`. For the "what" part, `tw changes <s> --base mr --json` lists every
changed file the MR will hold (fetch the base branch first); without `--base`, what is not committed.

- **Name what a reviewer needs**, with `--tree <n>.<pane>` and `--screen "<screen>"` (each repeats).
  Leave out a tree that a later one replaced, and a "before" that has no "after".
- **Two repos:** a screenshot records no repo, so none goes in unless `--screen` names it. Name the
  frontend's screens on the frontend's MR. `screens_left_out` lists what you did not name.
- **Before you ask:** write the parts shown as `<!-- write: … -->` and fix the `local_links`, which only
  work on this machine. `assets` lists the images to upload.

## Posting it

Ask with typed actions (`tw ask --do`; `typed-actions.md`): the pane that `open` names is
pinned, so the description may be long, while the ask's own detail stays under 16 KB. After the
approval run the printed `tw do`.

**With images**, upload them once approved, write `uploads.json` (`{"<asset>": "<the markdown its host
made>"}`, nothing else) and add `--uploads uploads.json` to that `tw do`.

- GitLab: `glab api projects/<url-encoded path>/uploads --form file=@<path>` gives the markdown.
- GitHub: only the user can upload, in a comment box. Leave the screens out unless they matter.

**Without typed actions** (the draft was pinned with `--action mr --pin <n>.mr-<repo>`): `tw mr <s> <repo>
--final --uploads uploads.json --ask <ask-id>` swaps only the images in the approved copy. Post the
`file` it prints.

**After a yes in the terminal** there is no passkey approval for `--ask`: use `tw mr … --final --uploads
uploads.json` with the draft's own flags. It builds the text from the session again, so check that only
the images differ from the pinned copy, and never swap them in by hand.

An MR you opened yourself: `tw mr <s> <repo> --opened <url>`, and the page says when it is merged.

## The deployment

Once it is merged: `tw deploy <s> --app backend=<merge sha> [--app frontend=<sha>] --detach`, then `tw wait`
in the background. It reads each app's dev version URL until dev runs the merge, and ends early (✗) when
dev rolls back. The URL is the setting `deploy.<repo>`: ask the user for a missing one, never guess it
(`tw config set deploy.<repo> <url>`).

Then check the change itself on dev, per role, and keep it with `tw shot --when dev`. What you post about
it, and closing the issue, needs its own approval, also when the user already asked for it.
