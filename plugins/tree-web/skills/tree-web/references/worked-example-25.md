# Worked example: backend #25, investigation first, from Jira tickets to closed

The same made-up web shop. Two Jira tickets (SHOP-31, SHOP-34) say that a receipt "shows the wrong
price". Unlike #21, nothing says what to fix: the tickets need a reproduction, an investigation and
the user's decisions before any code.

1. **Reproduce before anything else**, on a local stack at the commit dev runs, in each role the
   tickets name. It splits the one complaint into three cases: an open cart follows price changes
   (it reads the product live, by design); a paid order's list keeps the price paid (a copy made at
   payment) while its receipt popup reads today's product; a cancelled cart follows price changes,
   also by design.
2. **One GitLab issue for the tickets.** There is no Jira-only session. Show the user the issue's
   exact text, create backend#25 on their yes, then `tw new-session be-25 --issue backend#25 --repo
   backend=<BE>@origin/main --repo frontend=<FE>@origin/main`.
3. **Investigation trees** in window `plan`: the receipt's request flow, where the order's status
   picks the source (paid → the copy, open → live), and the popup's. Each open ❓ becomes a decision
   on the page. When the user asks something in page text ("does the copy hold every product
   field?"), the answer goes in as a pane: what the copy keeps beside what the popup shows.
4. **Notes, approved by passkey.** The note on what is missing and the Decisions note go on #25, each
   in its own md pane. One `actions.json` with a `comment` action per note, its pane as `pin`; `tw ask
   be-25 --do actions.json --title "…"`; then the printed `tw do` posts exactly the pinned texts.
5. **A claim is checked before it is offered.** A fallback for "the product is gone" sounds right,
   but the code shows a product is only ever marked inactive. Look before you offer such an
   option, and say so when one is withdrawn. The decision here: a new endpoint for paid orders only,
   reading the copy; an open cart keeps today's call; what a payment stores doesn't change.
6. **The fix:** each repo in its own worktree and through its own ladder, with the endpoint's
   response captured before and after.
7. **The MRs.** `tw mr be-25 backend --draft --tree <n>.flow --what what.md …`, with only what a
   reviewer needs: without `--tree` and `--screen` a long session's draft takes every tree. Then
   `tw red be-25 <repo>` for each repo, and `tw ask be-25 --do actions.json --title "…"`, with a `push` and
   an `open` per repo, each `open` with its draft as `pin` (a pin has no 16 KB limit, the detail has). After
   the approval, upload the images and run the printed `tw do` with `--uploads uploads.json`.
8. **Deployed, checked on dev.** Two repos rarely reach dev together, whatever order they merged in,
   so `tw deploy` waits for both merges. Then the check: a paid order's popup calls the new route
   and shows the price paid; an open cart keeps the old call.
9. **What dev shows next.** A cause outside the fix, such as a setting that differs on dev, becomes a
   follow-up issue. Creating an issue has no typed action yet: pin its text and ask with `--action
   other`, or get a yes in the terminal to that exact text. The dev result on #25 and closing it are a
   `comment` and a `close` in one more `tw ask --do`.
