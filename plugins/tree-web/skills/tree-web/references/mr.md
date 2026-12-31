# Screenshots, changed files and the MR text, in detail

The order to do it in is in `shipping.md`. In a repo on GitHub everything here says PR.

- **`shot`** keeps a PNG as a lossless WebP at full size (every pixel the same, about a third of the bytes),
  so `asset` then ends in `.webp`. A JPEG stays as it is, and so does a PNG that would not get smaller,
  can't be decoded or has a side over 16383 px. `before` and `after` fill window `screens`, `dev` fills
  `deployment/dev-check.md`.
- **`changes`** lists what differs from HEAD, or with `--base mr` from the merge-base with each repo's base
  branch (the pinned remote branch, else `origin`'s default, else the only remote branch). A repo without
  one is in `no_base` and one git can't read in `failed`, each with the command that helps; the others still
  show. Refused (exit 1) when the folder of any of the session's repos is gone. The paths pass the guard.
- **`mr --draft`** writes pane `mr-<repo>` in window `ship`; parts still to write are `<!-- write: … -->`.
  - Without `--tree` and `--screen`, every tree of the repo that validates goes in, and in a one-repo
    session every screenshot (with two repos none: a screenshot records no repo). With either, only what
    they name; a tree of another repo, or one that doesn't validate, and an unknown screen are exit 2.
  - The test ladder is this repo's rungs of the newest ladder that ran any, each with its latest run since,
    commit and time; else each step's last run; else "No step of this repo ran."
  - `Refs` names an issue of another project as `group/project#n`, on another host by its URL.
    `local_links` (`line <n>: <link>`) are links to this machine, which the final refuses.
    `screens_left_out` are the session's screens not in this text.
  - With a repo's folder gone its trees are read elsewhere (`elsewhere`), or no draft is written (exit 1).
- **`mr --final`** swaps each image for the markdown in `uploads.json` (`{"<asset name>":
  "![x](/uploads/…)"}`: the draft's images and nothing else, each value only what the host returned; else
  exit 2). Exit 1 for a missing upload, a part to write, a local link, or (with `--ask`) a line the guard
  would redact now; the pane then stays as it was. Post the `file` it prints.
  - **`--ask <ask-id>`** builds it from the draft that approval pinned, not from the live session. The
    approval must still hold, have been asked with `--action mr`, and have no later ask that pinned the
    draft. `--what`, `--tree` and the like are refused with it (exit 2).
  - **Without `--ask`** it rebuilds from the session: pass the draft's `--tree` and `--screen` again. It is
    the way after a yes in the terminal, whose cancelled ask `--ask` refuses: compare it with the pinned
    copy, `<root>/<s>/asks/<id>/<k>-<pane>.md`, where only the images may differ.
- **`mr --opened <url>`** records an MR or PR you opened yourself. The server then reads its state every
  minute and says once, in the chat and the watch, when it was merged. `tw do` records its own.
