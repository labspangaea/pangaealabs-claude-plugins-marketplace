# Decisions

| # | Date | Decision | Because | Touches |
|---|---|---|---|---|
| D-01 | 4 Nov | Start with the small size | 170 orders an hour at the peak (C-01) | sizes, cost |
| D-02 | 4 Nov | Orders and stock are two services | the warehouse owns the count (S-02) | data flow 0 and 1 |
| D-03 | 6 Nov | Design for 1 hour down a month | Requirements, p. 14 | sizes, risks |

## Conflict: D-03 goes against a source

The contract draft (p. 3) says 99.95 %, which is 22 minutes a month. We follow the requirements until the
client answers question 1. If they choose the draft, the normal size becomes the starting point, and
D-01 is replaced.
