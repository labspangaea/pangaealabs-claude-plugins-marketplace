# Checked on dev (backend#41)

Dev runs `4f2a9c1`, the merged commit, since 14:20.

| What I did | As | Expected | Seen |
|---|---|---|---|
| Paid an order whose coupon was deleted | Customer | Paid | ✓ paid in 2 s |
| Opened that order | Crew | total without the coupon, and a note | ✓ |
| Paid an order with a valid coupon | Customer | as before | ✓ |

**Left:** two test orders on dev (`T-1093`, `T-1094`). I delete them once you close the issue.
