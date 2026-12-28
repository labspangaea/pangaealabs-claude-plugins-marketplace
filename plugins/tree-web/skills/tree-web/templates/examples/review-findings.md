# Findings: backend !88, "Crew can change an order"

Read at `a81c0de`: 14 files, all of them. 2 to fix before the merge, 1 to think about.

| # | Severity | Where | Finding |
|---|---|---|---|
| 1 | high | `orders/update.ts:42` | Crew can change orders of another warehouse |
| 2 | medium | `orders/update.ts:67` | two changes at once: the second one wins silently |
| 3 | low | `orders/form.ts:120` | the total is worked out in two places |

## 1. Crew can change orders of another warehouse (high)

The route checks the role and not the warehouse:

    if (user.role !== 'crew') throw forbidden();

**Proof:** logged in as crew of North, `PATCH /orders/5531` (an order of South) answers 200.
**Fix:** compare `order.warehouse` with `user.warehouse`, as `orders/read.ts:31` does.
