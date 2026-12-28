# Runs: orders with a deleted coupon (backend#41)

| Step | Before the fix | After the fix |
|---|---|---|
| repro: pay an order whose coupon was deleted | ✗ the worker stops, the order stays "Waiting for payment" | ✓ paid in 2 s |
| test | ✓ 418 passed (no test covered this) | ✓ 420 passed, 2 of them new |
| lint | ✓ | ✓ |
| ci | - | ✓ 6 min |

**What it means:** the bug is shown and gone. The two new tests fail without the fix.
**Not covered:** a coupon deleted while the customer is paying. It needs its own issue.
