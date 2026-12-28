# Orders stuck on "Waiting for payment" on 12 November

**What customers saw.** Between 09:02 and 10:47, 312 paid orders kept showing "Waiting for payment".
No payment was lost and nobody paid twice. All 312 went out the same day.

**Why.** One order carried a coupon that had been deleted seven minutes earlier. The program that
marks orders as paid could not handle that, stopped, and tried the same order again. The orders behind
it had to wait.

**What we did.** We set that order aside and started the program again.

| What changes | Who | By |
|---|---|---|
| An order that fails is set aside, and the others go on | backend team | 14 November, live |
| A coupon in use can no longer be deleted | backend team | 21 November |
| An alarm after 5 minutes without a paid order | operations | 21 November |

**Still open.** An alarm existed and nobody saw it. We are finding out where its mail went.
