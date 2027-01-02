# Worked example: backend #21–#23, one fix across both repos, issue to closed

A made-up web shop with a backend and a frontend repo. Three issues share one fix: the order
detail's product line should read "New · Shoes & Socks", with the category's name. `<BE>` and `<FE>`
are the two repos' checkouts (a worktree each, on the fix's branch); `tw` is written out as
SKILL.md says.

1. **Collect the three issues into one session** (they share the fix):

   ```
   tw new-session be-21 --issue backend#21 --issue backend#22 --issue backend#23 \
     --repo backend=<BE>@origin/main --repo frontend=<FE>@origin/main \
     --step backend:order-http="bun test src/order/order.http.test.ts" \
     --step backend:be-ci="bun run ci" --step backend:integration="bun run test:integration" \
     --step frontend:fe-test="bun run test" --step frontend:fe-ci="bun run ci"
   ```

   Window 1 gets one pane per issue, with the images attached to it. Give the user the page's link,
   start a Monitor only if `next:` says so, and summarize the collect run.
2. **Trees.** The request flow (the order detail endpoint, where `category_code` is lost) and the
   UI tree (the order detail popup's product line), each with `split-window be-21:2 flow
   <file>.tree.json` and `… ui <file>`. The user answers the ❓ on the page; each decide run lists
   the lines it changed.
3. **Reproduce and fix.** Before screenshots: `tw shot be-21 <png> --screen "Order detail" --role
   "Admin Crew" --when before`, per screen and role.
4. **The ladder:** `tw ladder be-21 order-http be-ci integration! fe-test fe-ci --detach`, then
   `tw wait be-21 <id>` in the background. The integration tests share a database, so they run
   alone (`!`). When a rung fails the ladder needs your summary (name the rung); its table goes into
   the MR draft either way. After screenshots: `tw shot … --when after`.
5. **The MR drafts:** `tw mr be-21 backend --draft --what what-be.md --captures caps.md --words
   words-be.md`, and the same for `frontend`. The page shows them in window `ship`.
6. **Approval:** first `tw red be-21 <repo>` for each repo, on the commit to push. `actions.json` lists
   two `push` and two `open` actions, each `open` with its draft as `pin` (`"<n>.mr-backend"`; the
   format: `typed-actions.md`). Then, in the background,
   `tw ask be-21 --do actions.json --title "Push both branches and open the two MRs"`. Code adds the
   branches and commits to the detail. Say in one terminal line that you wait for their passkey on the
   page, or a yes here. Approved: upload each image `tw mr` listed, write `uploads.json`, and run the
   printed `tw do` with `--uploads uploads.json`: it pushes, opens both MRs with the approved text and
   records them. A comment that links the MRs on the issues is one more ask, because the links exist
   only now.
7. **After the merge:** `tw deploy be-21 --app backend=<merge sha> --app frontend=<merge sha>
   --detach`, then `tw wait`. When it is deployed, check the change on dev: screenshots cropped to
   the evidence, each `tw shot … --when dev --note "<what it shows>"`. The deploy needs a
   summary only when its JSON says `needs_summary: true`.
8. **Close:** the dev result on the MRs and the issues, and closing #21–#23, are outward: put
   each comment in an md pane, list the `comment` actions and then the three `close` in `actions.json`,
   `tw ask be-21 --do actions.json --title "Post the dev result and close #21–#23"`, and run the `tw do`
   it prints.
