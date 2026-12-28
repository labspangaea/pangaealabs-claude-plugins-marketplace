# Shop 2.8: the same checks before and after

Live at 06:00, 9 commits. Way back: start 2.7 again (4 minutes, tried on dev yesterday).

| Check | Before (05:40) | After (06:25) | |
|---|---|---|---|
| Orders per 10 minutes | 31 | 33 | ✓ |
| Failed payments | 0.4 % | 0.5 % | ✓ |
| Slowest 5 % of the cart page | 420 ms | 910 ms | ✗ |
| Errors in the log per minute | 2 | 2 | ✓ |
| Test order, from cart to parcel label | ✓ | ✓ | ✓ |

**What it means:** orders and payments are as before. The cart page got slower, for a reason not known yet.
**Your call:** keep it and look for the cause now (I would, nobody is blocked), or go back to 2.7?
