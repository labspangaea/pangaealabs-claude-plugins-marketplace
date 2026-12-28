# Timeline: orders stuck on "Waiting for payment", 12 November

| Time | What happened | Source |
|---|---|---|
| 08:55 | Crew deletes the coupon `AUTUMN` | audit log, entry 88120 |
| 09:02 | Order 5531 is paid; it still carries `AUTUMN` | payment log |
| 09:02 | The order worker stops, starts again, stops: 58 times | worker log |
| 09:40 | First customer writes "paid, but nothing happens" | ticket 771 |
| 10:47 | The worker is started without order 5531; 312 orders go through | release log |
| 10:58 | All 312 show "Paid" | query 3 |

**Down for 105 minutes** (09:02 to 10:47). Known after 38 minutes, through a customer and not an alarm.

Times are the shop's local time. The payment log runs 4 s ahead; its times are corrected here.
