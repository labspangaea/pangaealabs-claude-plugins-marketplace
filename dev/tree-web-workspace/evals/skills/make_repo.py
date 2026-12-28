"""Unpacks a made-up repo for the tree skills' evals into a new folder and commits it.

    python3 make_repo.py fixtures/shop-backend.txt <new folder>

A bundle is plain text: a line `=== <path>` starts each file. The dates are fixed, so the commit
(and what a render says about it) is the same on every machine.
"""

import os
import subprocess
import sys
from pathlib import Path

DATE = "2026-01-05T09:00:00Z"


def main(bundle: str, target: str) -> None:
    root = Path(target)
    root.mkdir(parents=True)
    for part in ("\n" + Path(bundle).read_text()).split("\n=== ")[1:]:
        path, _, body = part.partition("\n")
        file = root / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(body.rstrip("\n") + "\n")
    env = {**os.environ, "GIT_AUTHOR_DATE": DATE, "GIT_COMMITTER_DATE": DATE}
    who = ["-c", "user.name=Example", "-c", "user.email=dev@example.com"]
    quiet = ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"]
    for args in (["init", "-q", "-b", "main"], ["add", "-A"], ["commit", "-q", "-m", "Example"]):
        subprocess.run(["git", *who, *quiet, *args], cwd=root, env=env, check=True)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
