# After the fixes: backend !88

Read at `c77e210`, two commits after the review.

| # | Finding | Now | Proof |
|---|---|---|---|
| 1 | Crew can change orders of another warehouse | ✓ fixed | the same call answers 403; a test covers it |
| 2 | Two changes at once | ✗ not fixed | the check runs before the lock, so both still pass |
| 3 | The total is worked out twice | open | the author asks to do it later; your call |

**New since the review:** nothing else changed in these files.
