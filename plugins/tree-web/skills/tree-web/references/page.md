# The page: what it shows, what it posts, what it trusts

Contents:

- [What the user sees](#what-the-user-sees)
- [What a paired phone sees](#what-a-paired-phone-sees)
- [What the page posts](#what-the-page-posts)
- [Trust](#trust): the listeners, approvals, the store, phone mode, what none of it stops
- [Routes](#routes)

## What the user sees

- **Tabs** (windows) and **panes**. A window a chain is writing to shows dashes marching along its
  tab's bottom edge (still under reduced motion, with "running" for screen readers); the pane it
  writes shows the same dashes under its header and `running · 1:42`. When the run ends, a log
  pane's header shows its result as a chip, and a window you are not on gets a dot in the level's
  colour (✓ accent, ▲ amber, ✗ oxide, ‼ oxide filled). A narrow pane's header gives up its run
  state, then its time, before its name. A tab says how many panes are in its window when there are
  two or more (`plan (10)`; "10 panes" for screen readers).
- **Progress**, the first tab of every session (^B t; it has no number, and `?w=progress` opens it),
  drawn by the page: **Now** (each item `doing`, since when, with its note, and each step that runs),
  **For you** (the first thing that waits for you and how many more, with Review or Answer, or
  "Nothing waits for you."), **Next** (the first item to do), then every item with its status and
  note, and the last run of each step, ladder and deploy, whose name opens its log. `tw progress` changes the items; the tab
  counts them (`progress 4/12`), and a session that has some opens there the first time. All of it
  changes without a reload.
- **`runs`** is listed before the first run too, and says "Nothing has run yet."
- **Layout:** a window with two or more trees shows them first, side by side in equal shares (at
  least 28rem each; each tree scrolls sideways inside itself), and its md and log panes in rows
  of their own after them. On a narrow screen one pane shows at a time, picked from a strip that
  lists them in that same order (^B o goes through them in it too, and a window opens on its
  active pane: see below); the strip, like the window tabs, scrolls to keep the one shown in view.
- **Moving between panes**, with tmux's keys after ^B (the keys popup, ^B ?, lists them): `o` the
  next pane; `← ↓ ↑ →` or `h j k l` the pane that way, as `select-pane` (the nearest that overlaps
  the active one across the move, of several the one left last; past the edge it wraps); `;` the
  pane left last; `q` shows each pane's number, from 1 in `o`'s order, big for 3 s, and typing one
  goes there, with the top of that pane at the top of the view (or as near as the window scrolls).
  With 10 panes or more a digit that can start a longer number (`1`, for 10 to 19) waits 0.8 s for
  the next one, showing only the numbers it can become; Enter goes at once. `o`, `;` and the arrows
  scroll only when the pane is not all in view. With one pane at a time (narrow, or a pane zoomed)
  `← ↑` go to the previous pane and `→ ↓` to the next. A click works too. The active pane shows as
  tmux shows it: its 1 px rule turns accent all round and its title bar takes the accent's tint, at
  once (only with panes to tell apart: not in a window of one pane, zoomed, or narrow, where the
  picker marks it). Each window keeps its active pane, as tmux's does: back on a window, or after a
  reload, the pane you left it on is active again (the first, in a window you have not been in).
- **Sessions and windows**, after ^B: `0`–`9` a window, `n` `p` the next or previous, `(` `)` the
  previous or next session. `s` lists the sessions and `w` lists them with their windows under them
  (`├─> 2: flows`), as tmux's choose-tree; another session's windows are fetched as the list opens.
  Each row shows its key, `(0)` to `(9)` then `(a)` to `(z)` but `x`, which picks it; ↑ ↓ Home End
  and Enter work too, and a window row opens its session on that window. A session's row has its
  label (next bullet) and its counts, the title on a line of its own under them, then its repos at
  their pinned commits and how long ago it changed; a window's row is one line. `x` on a row opens
  what it names and asks exactly as ^B & does (one prompt, the same tint): a window row (in `w`, any
  session's; never 9 changes) is ^B & on that window, and a session row asks "Close session fe-27?"
  over the window it shows. Closing deletes nothing: the session leaves the lists, the server
  refuses messages to it (409), its `tw watch` hands on the `close` line and ends, which stops
  Claude's Monitor, and the next session shows (with none left, the page empties: no tabs, changes
  or chat, and no `?s=`). The same holds when Claude or another page closes the session shown, and
  when a closed or unknown session's link is opened, or reached with back or forward: the latest
  session shows, at its own `?s=`, or with none open the page is empty at `/`. An empty page says
  "No sessions yet", with a `new-session` command to paste that names this server's own `tw` and
  profile. Its chat column has no help line, and the message box and Send stay disabled: the box
  says "No session to write to", the status line "No session. Start one from the terminal, and it
  shows up here." `tw new-session` again reopens a closed session. The server watches the repos of
  open sessions only, so a closed session's repos cost nothing at start, and reopening it watches
  them again. Its rescan of `<root>` (the `fs` events) reads a closed session's `session.json`
  alone, not its windows, runs or asks. A session that closes or reopens sends one event, its
  `session.json`'s, and the page reads the session list again. Writes under `<root>/store/` (a save
  writes thousands of files there) and `<root>/tls/` start no rescan.
- **A session's label** is its id, then its issue: `be-44 · BE #44`, or `ui · BE #21 +1` with one
  more issue (two sessions can share an issue, never an id). It is the
  same in ^B s and ^B w, in the session bar and at the start of the browser tab's title. Short of
  room, the issue is cut first and the id last. In the bar the session's title gives way before the
  label, down to 6rem (on a narrow screen it has the row below), and the bell keeps its place.
- **The profile**: the server's, `work` or `personal`, in a small chip beside the session
  picker (narrow, on the title's row) and at the end of the tab's title (`be-21 · BE #21 · tree web ·
  work`). Each profile has its own server on its own port, so a page lists only its profile's
  sessions, and its bell, Approvals, Your phone and Store are that profile's.
- **Killing**, after ^B: `x` the active pane and `&` the window, as tmux, once a prompt gets a
  Yes. The prompt sits over what it would kill, which turns oxide, and says what goes ("Kill pane
  flow?", "Deletes `1-flow.tree.json` from window 10 review"); like tmux's `(y/n)` it is there at
  once, with no motion. `y` or Yes kills; `n`, `Esc` or No cancels, and No has the focus. The
  server deletes the pane file or the window dir, and a window goes with its last pane; when the
  window shown goes, the one before it shows. The session's last window (or the last pane of it)
  goes only with the session, as in tmux: ^B & or ^B x there asks "Close session fe-27?" and
  closes it, as `x` on its row in ^B s does. Never window 9 or progress, nor what a running chain writes to:
  the prompt shows the server's refusal ("Not killed: run … is writing to …. Try again once it
  ends."). A chain that writes there again brings it back.
- **Closing with a store**. A close prompt first reads `GET /api/s/<s>/store`, a moment
  during which Yes is off. With a store set it asks "Save session fe-27 to the store?": either
  way it closes; saved, `tw resume fe-27` picks it up on another machine; then the store's URL
  (a long one ends in … and shows whole on hover). Under it, a line per repo whose commits are
  not pushed or whose files are not committed ("backend on feat/x: 2 commits not pushed; the
  other device won't see them"). The keys read `s/y/n`: Save and close (`s`), Close without
  saving (`y`), Cancel (`n`, Esc; it has the focus).
  - Save and close posts `close` with `{save: true}`. While it saves (seconds to minutes) the
    buttons are off, Esc does nothing, and the prompt says "Saving fe-27 to the store… A save
    takes seconds to minutes; its card comes in the chat." A save that lands closes the session
    as Yes does, and the `close` line Claude's watch hands on carries the save (`save: {run,
    level}`).
  - A ✗ save (502) keeps the session open and the prompt up: "Not saved, so the session stays
    open: <step>: <why>. Its run <id> is in the chat." The chat gets your line for it, "Save and
    close: not saved, so the session stays open (run <id>)", with its status row: Claude's watch
    hands it on, and Claude answers with a summary in that save's card. A 409 (the store is gone)
    says "Not saved: no store set…" and asks again as with none.
  - With no store set, the prompt is the one above, with a line more: "Set a store under ^B ? to
    save sessions." When the store can't be read: "Can't tell whether a store is set (…), so this
    closes without saving."
- **Resizing:** drag the handle between two panes of a row (the left one's width), between two
  rows (the upper one's height), or on the chat's left edge (the chat's width). Each handle is a
  separator you can reach with Tab: arrow keys move it 16 px, Shift 80 px; Home or a double-click
  resets it. Sizes are remembered per session and window (the chat's width once). There are no
  handles on a narrow screen or while a pane is zoomed.
- **Run cards** in the chat, from the start for `run`, `ladder` and `deploy` (`running · m:ss`), at
  the end for `collect`, `tree`, `decide`, `save` and `resume` (a save's says where it went, a
  resume's where it came from, ▲ when the guard held anything, or for a resume when a checkout taken
  as it is is on another branch than the save's, or the remote doesn't have the saved branch: its
  line names the machine that does, and the way on). A save that took older ones off the store's
  branch adds how many. An unchanged save's says `<s> unchanged since <stamp>`, each step it skipped
  with the note `skipped: unchanged since <stamp>`. A save's output counts its images as `assets:
  {linked, written}` and a resume's as a number; the card shows neither. Expanded: the steps (each
  with what it does as a tooltip, and the note a step left, also on a step that went on), the result
  per command, a decision's − / + lines, a ladder's rungs, the pane link. "Open …" always lands: the
  pane scrolls into view and its header flashes. Only a run that needs Claude's summary
  (`needs_summary`: a collect, a new tree, any ✗, ‼ or lost run, never a ladder's rung) shows "◌
  awaiting summary" until Claude writes one; a summary Claude adds to any other run fades in.
- **A record that isn't here**: a run or an approval whose record the session
  lacks is one line in place of its card, with nothing to press and nothing fetched: "Run <id>:
  held by the guard on resume" ("Approval <id>: …"), or "…: its record isn't here" when no resume
  held it.
- **Links** made from plain text: URLs, Jira keys of the projects in the profile's settings (`tw
  config`: `jira.base` and `jira.keys`; without both they stay text), `#n` and `!n` (below),
  `shop-backend#21` and `frontend!113`, and commit shas once the server confirms a session repo has
  them (asked in another session's checkout when the repo's folder is gone). Code spans are never
  linked. An issue's pane and an MR description's (`mr-<repo>`) link a bare `#n` and `!n` to their
  own repo, as its host does. Anywhere else a bare ref links only when one repo has it: the session's
  only repo, the repo of the session's issue `#n`, or the one whose recorded MR or PR has that number.
  Otherwise it stays text with a dotted line, whose tooltip (hover, focus or tap) says why and what
  to write: `<repo>!14`.
- **Merged:** when the host says a recorded MR or PR was merged, the chat gets one line, "backend!14 was
  merged" ("backend#14" on GitHub) (`tw mr --opened`, `tw do`).
- **Images:** only the session's own (an issue's uploads that `collect` fetched, `tw shot`);
  any other image stays a link, so the page makes no external request.
- **Code opens in VS Code** (`vscode://file<checkout>/<file>:<line>`), in the session repo's
  local checkout: a tree's code location (a small GitLab or GitHub icon beside it opens the pinned commit
  online), each file and hunk in window 9 (a hunk at its first new line; a deleted file has no
  link), and a run's failure `file:line` (in that step's repo). The page builds these links only
  from session data (a repo's path and a file from a tree, the changes list or a failure), never
  from text, and refuses a file outside the repo; a `vscode:` link in markdown goes nowhere. A repo
  whose folder is gone has none.
- **The bell** in the session bar counts what waits on the user in this session: pending
  approvals, then every open ❓ in any window (a ❓ answered in words waits on Claude, and is not
  counted, until Claude answers it: a decide or a reply that names it, or an ack done). Its name
  reads "3 waiting on you", a rise is announced ("1 new decision waiting"), and the session list
  shows each session's count.
- **"Waiting on you"**, a popup opened by the bell (or ^B b, there at once with no motion), a ❓ in
  a tree, or Decide on a ❓'s status line. One item at a time: approvals first, then ❓ by priority
  (high first), window, pane and number, with numbered chips (an amber dot on high). `n` `p` or
  ← → go to the next or previous item and `1`–`9` to that chip; on an option the arrows move
  between its options, while `n` `p` and the digits still page (the Other box keeps them as
  text). The order holds while it is open: an answered item keeps its place, marked, and a new
  one joins at the end. A decision shows where it is, the question, the tree lines that ask it, its
  options (★ recommended, each with a −/+ preview of what it redraws) and **Other**, an answer in
  words (a plain question, `tw question`, has no tree lines, previews or Show in tree); then Decide, Show in tree and Later, which leaves the item waiting and shows the next one
  still on you (on the last, it closes; × and Esc close). An approval opens its card in the chat
  (Review in chat).
- **A repo whose folder is gone** (`commands.md`, "When a repo's folder is gone")
  shows without a reload, and so does its return:
  - A ❓'s preview read in another session's checkout draws as ever, with a line under it: which
    folder is gone and where the code was read. With no such checkout the preview says what to do,
    ending with the `new-session` command in a block with Copy, and has no "Try again": unfolding
    it asks again. A Decide then says the same under the options ("Not applied: …"), the ❓ stays
    open, and its card's ✗ step has the command too.
  - A tree drawn before the folder went stays as it was. One whose code can be read nowhere is
    drawn without it, under "1 problem in this tree" with the same message.
- **9 changes:** the list of changed files (uncommitted, or against the MR's base) and the diff of
  the one picked. A repo with hundreds of changed files, or a slow one, never holds the page: the
  rest fill in within a few seconds, and opening the list or a file makes any still missing on the
  spot. With a repo's folder gone, its files go from the list, which says "No changes from backend:
  its folder is gone.", the other repos' files stay, and the message with the command takes the
  diff's place; an open file of that repo says it too ("folder gone").
- **Nothing to show in 9 changes** says why, a sentence per repo: its commits are on this branch (with
  a button to the view that has them), another folder of the repo has the changes (with the
  `tw repoint` command that shows them here), it has no branch to compare with, git can't read it, or
  there is nothing yet. A command has Copy; git's own words are behind Details. A repo that can't be
  shown never hides the others: its sentence is under their files.
- **Trees:** under each tree, one status line per ❓: its level and question with a Decide
  button, or the chosen option once answered, or "answered in words · waiting on Claude". In a
  tree, ↑ ↓ move between lines, Enter quotes one, and Tab goes through the line's links and ❓
  before leaving the tree.
- **Approvals:** an approval card (action, title, the detail of what will happen, expiry), a bar
  pinned over the chat while one waits, "Approve (Touch ID)" and "Decline". While it waits, the
  card shows what it would post, the same folds as a paired phone's card (one shared
  piece of code, `client.ts` `pinFolds`): one per pane the ask pinned, "Show what will be posted"
  with the pane's name, closed until opened; open, the pinned copy as an md pane draws it (links,
  Copy on code blocks, the session's own images fitting the card), scrolling inside the fold past
  24rem. A copy that changed since it was asked says on its fold, closed or open, "Changed since
  it was asked: this approval can't count.", and that line describes Approve to a screen reader.
  No event says a copy changed: the card shows it when it is next read (a reload, or Approve,
  whose 409 reads the approval again and keeps the server's reason under the buttons, as a phone
  does). An answered card says how, without the folds. The first time,
  "Set up Touch ID for approvals" (also in the `?` popover). One answered on a phone says so
  ("✓ Approved on iPhone with its passkey."), and a phone's passkey set up shows in the chat as
  "set up on the paired iPhone (d-…)", with Pair a phone and `tw revoke <id>` to undo it.
- **The keys popover** (`?`, or ^B ?): the keys, then Approvals, The guard, Store and Your phone.
  It scrolls inside itself, below the bar it opens from, so those last sections stay reachable on
  a laptop screen.
- **The guard's judge**, under The guard in the keys popover: a switch, "LLM judge", on by
  default, with a note on what it does now. Off asks for this Mac's passkey (Touch ID) over a
  challenge made for it, the same check as an approval; with no passkey set up it says to set one
  up under Approvals and posts nothing. On needs no passkey. While it is off, the session bar shows
  "guard off" (amber, the guard's shield) with the time it went off, and a click on it opens the
  switch; it stays off, across reloads and `tw new-session`, until turned on here or with `tw guard
  <s> --on`. Off skips the LLM judge alone: redaction and code's holds still run on every text, and
  the guard pill still shows while a line is checked. The chat shows each change as your line.
- **Store**, in the keys popover, read each time the popover opens: "Saves go to <url> (set
  here on <date>). Last save: <s> <stamp> from <host>, <time>." ("set in the terminal" when `tw
  store set` set it), and how many commits are not pushed yet; or "No store set. …". Set… (Change…
  once one is set) opens a "Private repo URL" field with Cancel and "Set with passkey", which says
  "Checking the repo…" (the server's public check, before anything is signed), "Waiting for Touch
  ID…", "Cloning…", then "✓ Set: closing a session can save it there." What the set notes follows
  the ✓, this once: "Note: main is a protected branch of the store, and …" when the user's pushes
  will be refused, that an empty project's branch may get protected (`commands.md`, "A protected
  store branch"), or that the clone was made in full. A refusal (a public repo, a URL the store
  refuses, a clone that fails) shows the server's reason there and sets nothing; with no passkey set
  up it says to set up Touch ID under Approvals. Only on `localhost`, as passkeys are. Setting the
  store writes no chat line.
- **Your phone**, in the keys popover: the paired phones, read each time the popover opens,
  as Approvals reads the passkey. Each row shows the name, the id, when it paired and was last
  seen, and Revoke, which asks first, in the row; with none, "No phone paired yet." A pairing is
  the server's, not a session's, so every session shows the same list. Opening the popover makes
  no code.
- **Pair a phone…** (Your phone in the keys popover, or the link in a phone's passkey note) opens
  a dialog and makes a new one-time code, which replaces any live one, as `tw pair` does:
  1. Trust this computer, once per phone: the setup page's QR and URL, and the authority's
     SHA-256 in four lines of eight bytes, to compare with what the phone shows before trusting it.
  2. Pair, "works once, on the same Wi-Fi as `<host>`": the pairing link's QR and URL, its
     countdown, and New code. Once the code is used ("✓ iPhone paired with this code", then "New
     code for another phone"), expired, or replaced by a newer one (`tw pair`, or the dialog in
     another tab), its QR fades so nobody scans it.
  3. On the phone: set up Face ID or a fingerprint; approvals asked before that are answered on
     the computer.

  Under them, the paired devices: name, id, when paired and last seen, and Revoke, which asks
  again in its row ("Revoke iPhone? It is signed out at once and its passkey is forgotten…",
  Keep or Revoke iPhone). While open, the dialog reads the list every 2 s, so a phone that pairs
  shows at once. When the code can't be made or the LAN listeners can't start (a port taken),
  it says "Pairing didn't start: …" with Try again. Done, × or Esc close it; closing drops its
  code when no phone used it (`POST /api/phone/pair/cancel`, with that code: a newer one from
  `tw pair` stays), so with no phone paired nothing listens on the LAN from then on. A code from
  `tw pair` lives its 5 minutes.
- **Who wrote what:** "You" for the page, "You on iPhone" for a paired phone (its device id as
  the tip), "Script" (dashed) for an event posted without the page's token, "Claude" for `send`
  and summaries.
- **What the guard held on a resume**: the marker of a held line stands in that
  line's place, under who wrote it (You, Chain, Claude, or Unknown) and its time. It is a fold,
  closed until you open it: "Held by the guard on resume. Claude doesn't get it. Open it to read the
  text and why."; open, the line's text, its other fields and the guard's reason, from the resume's
  guard record. A file or a window left out for its name has its marker at the chat's end, under
  "The guard": "2 files were left out for a name, which Claude doesn't get.", and opens to the name
  and why. No status row under any of them: they are no messages. After the next save and resume
  that record is elsewhere, so the marker says the text "stayed on the machine that resumed it" and
  opens nothing. A held run or approval is one line (above), and a held pane shows its marker line.
- **The guard's check before a line is sent** (a few seconds, up to a minute): under the message
  box, an accent pill with a shield, "Checking with the guard…" and the time so far. The
  composer's top edge marches and the box holds still until the line passes (then it is cleared)
  or is held (the text stays to edit). An answer in words in "Waiting on you" shows the same pill.
- **Where Claude is with each line you send**, in a row under it that changes in place:
  - Sent;
  - Delivered (a grey ✓✓: `tw watch` handed it to Claude);
  - Read by Claude (the accent ✓✓: Claude's own ack);
  - Claude is working: <its note>, with the marching dashes (a chain Claude starts with `--re`
    writes it, naming the chain);
  - then Answered ↓, or ↑ when the answer is above (a run's card or Claude's reply), or Done.

  A held line shows nothing until Claude gets it, then "Claude was told it was held", or "Claude
  saw that it was held" once Claude acks it. A late Delivered never moves a row back. Claude's
  acks never show as messages or count as unread.
- **Claude's messages** render as markdown: raw HTML is escaped, an unsafe link goes nowhere, an
  outside image stays a link, and a link whose text is not its own address shows its host after
  it (so do `user:password@` and punycode hosts). **Your messages** stay as typed, except code:
  fenced blocks and inline code render as code, with redaction chips inside them too.
- **Copy** on every code block, in the chat and in md panes, in a band across the block's top so
  it never covers a line (shown on hover or Tab, always on touch): it copies the text with
  `[REDACTED:kind]` where a chip is, and without the last newline, so a pasted command does not
  run by itself.
- **Messages and replies are blocked until <time>**, a fold over the message box, while the
  guard can't run (`guard.md`, "When the guard can't run"): open, it says why and what to do. While only
  the judge is down it has a button to the judge's switch; without gitleaks it has the line that
  installs it. A message or an answer in words sent meanwhile waits in the chat with its text and says
  until when; once the guard can check it, it goes to you by itself, in order.
- **Nobody is watching: messages wait**, a fold over the message box, while no `tw watch` follows the
  session: open, it has the line to paste into Claude Code that picks the session up, with Copy. A
  watch ends after 30 minutes at most and is started again, so it shows only after a minute without
  one, and goes when one is back, both without a reload.
- **Run lines** (the Run buttons) show "Run <step>" and the status row under it: Delivered, working
  on the run, then Answered with the run's card, or with Claude's summary when the run needs one.
- **Paste with its source:** lines copied from one pane and pasted into the message box arrive
  as `From window 2-flows › pane detail-flow (ui:2.detail-flow):` and the lines in a fenced
  block, still editable; `ui:2.detail-flow` is the ref `tw tree` takes. Pasted anywhere else
  they are just the lines.

## What a paired phone sees

A paired phone opens `https://<host>.local:4318/` (personal's 4328) and gets its own view
(`phone.html`, which loads `/phone.js`), never the page: the bell of every open session of that
profile and nothing else. The header says "Waiting on you" with the count and the connection
(Connecting, Live, Reconnecting…, Offline, Not paired); the foot names the computer and how many
sessions are open. It stays live through `/events` while it is open, and reads what waits again
when it comes back to the front. It gets no push notifications.

- **Approvals** first, the soonest to expire first: the action, the session, the time left, the
  title and the detail, then what it would post (the computer's card has the same folds):
  one fold per pane the ask pinned (`tw ask --pin`, an MR description or a GitLab comment), "Show
  what will be posted" with the pane's name, closed until opened. Open, it shows the pinned copy as
  the server renders it (`markdownHtml`, the same HTML `asks/:id` gives the page): long lines wrap,
  code blocks and tables scroll sideways, the session's own images fit the card (any other image is
  a link, as on the page). A copy that changed since it was asked says on its fold, closed or open,
  "Changed since it was asked: this approval can't count." (from the phone's next read of what
  waits: a copy changing sends the phone no event; Approve on it gets the server's 409, and the
  phone reads again); that line describes Approve to a screen reader. Then Approve (the phone's own
  passkey: Face ID or a fingerprint) and Decline (no passkey needed). You approve what you can read
  here.
- **❓** next, open ones only (one answered in words waits on Claude): its number (and "high"),
  session › window › pane, the question, the tree lines that ask it and its options (★
  recommended). Pick one, then Decide `<id>`.
- An answered card says how ("✓ Approved. Claude goes on.", "Declined. Claude won't do it.", "✓ b
  · its label. Claude goes on with it.") for a moment, then goes; an expired approval says so and
  has no buttons.

Its states:

- **Loading:** a skeleton. **Nothing waiting:** "Nothing waits on you".
- **Needs a passkey:** while the phone has none, the card "Approve from this phone" offers "Set
  up Face ID / fingerprint for approvals" (it goes through an open session's route, so it shows
  only while one is open). Approval cards meanwhile offer Decline only, and say to answer this one
  on the computer.
- **Asked before the passkey:** an approval made before the phone set up its passkey offers
  Decline only: "answer this one on the computer; the next ones work here". The phone tells from
  the two times, and the server's 409 on Approve says the same (see Trust).
- **Not paired (401):** "This phone is not paired any more" (revoked, or its cookie no longer
  pairs), with how to pair again; nothing else works.
- **Offline or reconnecting:** a banner; the cards stay, their buttons off while offline.
- **Nobody is watching** a session that waits on you: a banner names it. An answer is kept, and Claude
  sees it when it picks the work up.

## What the page posts

Every request carries the page's token (`X-Tree-Web-Token`), else the server answers 401; a post's
line is `source: page` (old sessions can hold `source: script` ones). A paired phone has no token: the LAN listener knows it
by its cookie (`tw_device`, personal's `tw_device_personal`), and its lines (an option, an
approval's answer, its passkey set up) are the ones below with `device: {id, name}` added
(`source: page` where the page's have it); it posts nothing else. Every line the user's side
writes gets an `id` (`m-<run id>`), which `tw ack` and `--re` name.

| Event | Chat line | You |
|---|---|---|
| a message | `{from: user, source, kind: text, id, text, guard, quote?}` or `kind: held` (in a resumed session the chat route adds `record: false`: the guard record stayed on the machine that saved it, so the line says so and the page fetches nothing) | see SKILL.md, "Page events" |
| Run | `{from: user, source, kind: run, id, step}` | run it with `--re <id>` (page only) |
| an option chosen for a ❓ | `{from: user, source, kind: decision, id, pane, q, option, run}` | nothing, unless the run the server made needs a summary (✗) |
| an answer in words for a ❓ (Other) | `{from: user, source, kind: decision, id, pane, q, other, guard}` or `kind: held`; the tree is unchanged, and the server refuses it (409) for a ❓ already answered | make it a tree change (`tw decide … --re <id>` answers it) or reply (`send --re <id>`) |
| Approve / Decline | `{from: user, source: page, kind: answer, ask, answer, device?}` | nothing: `tw watch` leaves it out, and `tw ask` prints the answer (with `device` when a phone approved) |
| a passkey set up | `{from: chain, kind: passkey, created, device?}` | nothing (the user sees it) |
| Pair a phone (opening the dialog, New code, closing it unused) / Revoke | none: `POST /api/phone/pair` makes a code as `tw pair` does; `POST /api/phone/pair/cancel` drops it unused; `POST /api/phone/devices/:id/revoke` is `tw revoke` | nothing |
| a kill (^B x, ^B &, or `x` on a ^B w window row, after Yes) | none: `POST kill/:w[/:p]` deletes the pane or the window dir | nothing; it stays gone until a chain writes there again |
| a close (`x` on a session row of ^B s or ^B w, or ^B & / ^B x on its last window or pane, after Yes or Close without saving) | `{from: user, source: page, kind: close, id}`, then `closed` in session.json (`POST close`) | the watch prints it and ends: don't re-arm it; `tw ack <s> <id> done` it |
| Save and close (the close prompt with a store set, `s`) | the save's card (`{from: chain, kind: run, run}`, chain `save`), then the close line as above with `save: {run, level}` (`POST close {save: true}`); a ✗ save writes its card, then `{from: user, source: page, kind: save, id, run, closed: false}` and no close line (502) | as for a close, and say it was saved (▲ `warning`: name the held files). For `save`: the session stays open; summarize that run with `--re <id>` |
| Set with passkey (^B ?, Store) | none: `POST /api/store/challenge {url}`, then `POST /api/store` with the signature; `store.json` gets `by: page` | nothing |
| the guard's judge off (the switch, then Touch ID) or on | `guard: {mode, at, by: page, credential?}` in session.json first (`POST guard`; off with the passkey's signature over `POST guard/challenge`'s challenge), then `{from: user, source: page, kind: guard, id, mode}` | say so in the terminal; `tw ack <s> <id> done` it |

A resume's markers are `{ts, from: guard, kind: held, was?, run, n, files?}`: `run` the resume's
guard record, `n` the place in its output, `was` who wrote the held line, `files` how many files a
held name kept out. They have no `id`, so nothing acks or answers them, and `tw watch` never prints
them.

Your side of the chat: `{from: claude, kind: text, text, re?}` (`send`; the page renders it as
markdown), `{from: claude, kind: summary, run, re?}`, `{from: claude, kind: guard, mode: on}`
(`tw guard <s> --on`, shown as a note), and `{from: claude, kind: ack, re, state, note?, run?}`,
which the page shows under the message it names, never as a message. Acks come from three
writers: `tw ack`; `tw watch` (`delivered`); and a chain started with `--re` (`working`, then
`done` with the `run` that answered it).

## Trust

- The page's listener binds `127.0.0.1` only; it answers 403 to a foreign `Host` on any request
  and to a foreign or missing `Origin` on a POST, and checks every session id, pane path, run id,
  ask id and image name against fixed patterns. Phone mode's two listeners are below.
- It never runs a step: a page `run` only adds a chat line, and `tw run` takes steps only from
  `session.json`, never a command string from the page. Its one write to a remote is a save's push
  to the store (Save and close), below: no MR, comment, issue or other push.
- Free text from the page, a message or an answer in words, passes the guard before it reaches
  the chat (`guard.md`). An answer in words never changes a tree and never approves anything.
- **Pinned approvals:** `tw ask --pin` copies each pane write-once (read-only) under
  `<root>/<s>/asks/<id>/`. The server refuses an approval (409) once a copy no longer hashes to
  what was asked, and `tw ask` checks again, so the text approved is the text posted.
- **The token** (`<root>/.token`, 0600, kept across restarts) is in the served page, never in a
  phone's view. It labels events; it is no secret from a process that can read the page.
- **A kill** needs the page's token (403 without one), names a window or pane the server lists
  (404 otherwise: no paths, never window 9) and nothing a running chain writes to (409). Like the
  token, it stops a stray script, not a process that can read the page or delete the files.
- **The passkeys** (`<root>/passkeys.json`, 0600, a list): one per place, ES256. The local page's is
  registered on `http://localhost:<port>` (RP ID `localhost`: WebAuthn can't use an IP address);
  each paired phone's on its own origin `https://<host>.local:<lan port>` (RP ID `<host>.local`). A
  place that has one gets 409 for another, and a challenge made for one place registers nothing for
  another. Every registration is announced in the chat, a phone's naming it. `tw passkey reset`
  drops only the local page's key; `tw revoke` drops the phone and its key (under the same lock, so
  a phone revoked while it registers gets none). Each profile has its own `passkeys.json`, and an
  approval is checked against that file only, so one profile's passkey can't approve the other's
  ask. A passkey is named `tree-web (<profile>)`, so the Passwords app tells them apart.
- **An approval** is a passkey's signature over a challenge made for that one request. The server
  gives a caller the options for its own key only, and checks the challenge, the origin, the
  rpIdHash, user presence and verification (Touch ID or the Mac password; on a phone, Face ID or
  a fingerprint, or what else it accepts) and the signature, then records it once (with `device`
  when a phone signed). Another place's key is 400; a phone's key reached on another origin than
  it was set up on (a new port or name) is 409: revoke it and pair again. `tw ask` checks it again
  against the challenge it kept in memory and the passkeys it read when it asked, so an edited
  record or a copied old signature is `invalid`. Decline needs no signature: it only blocks.
- **The judge off** is the local page's passkey signing a challenge the server made for that
  session (good once, for 2 minutes), checked as an approval's (400 when it doesn't hold; 409 with
  no passkey set up). On needs no signature: it only puts the judge back. Only the local page may
  do either (403 for a script or a paired phone), and the CLI has no off (`tw guard --off` exits
  2), so neither a posted text nor the agent can drop the judge. `session.json` then keeps
  `guard: {mode, at, by, credential?}` (`by`: `page`, or `terminal` for `tw guard --on`;
  `credential`: the passkey that signed an off), which every guard reads; any other value reads
  as on.
- **The store** is the one remote the server writes to: a save pushes there with no passkey of its
  own (Save and close; in the terminal `tw save`, and the save `tw forget` makes first), so setting
  its URL is the user's one decision. On the page it is the local page's passkey signing a challenge
  the server made for that URL (good once, for 2 minutes; 400 when the signature doesn't hold or the
  challenge was made for another URL, 409 with no passkey set up); in the terminal it is `tw store
  set`. A script or a paired phone gets 403 on the store's routes, GETs included. A public repo is
  refused: when the challenge is made, again before anything is written, and at every save. A URL
  with a password or token is refused (it belongs in a credential helper, not `store.json`), and so
  is a remote helper. In the clone, git runs no hook of the user's, signs nothing and never prompts.
- **The snapshot rule:** `tw ask` trusts a phone's passkey only if the file had it when it asked.
  Otherwise a process that can write `<root>` could pair a device during the ask and approve with
  a key of its own. The server refuses that approval too (409), so the phone never shows approved
  while `tw ask` says `invalid`. The local page keeps trust on first use: its key set up during an
  ask counts, but only where the local page had none when it asked.
- **`MAY`** (`scripts/tw.ts`) is the one table of what each caller may POST, else 403. The local
  page: everything. A paired phone: set up its own passkey, approve with it or decline, and pick a
  ❓'s option; never a message, a run, an answer in words, a kill, a close, the guard's judge, a
  pairing, the device list or the store. **`MAY_READ`**, next to it, is the same for a GET: the page
  reads everything, a paired
  phone only what its bell needs (below).

Access and approvals:

- **Who gets in.** GET / without access is a small page that says to run `tw up`. The link's code is
  traded once for the token, which the browser keeps in localStorage, per port. Images and `/page.js`
  use the cookie `tw_sub_<port>`; `/events` needs that cookie and a key. 127.0.0.1 goes to localhost
  when it has no access of its own.
- **What an approval signs:** a hash of the session, ask id, action, title, detail, expiry and pinned
  copies. When that changed after the card was drawn, Approve is refused ("changed since it was shown")
  and the card is drawn again.
- **Every page has a Content-Security-Policy**: own files only, no inline script but the way-in page's
  and the pairing page's, by hash.
- A repo or root the system can't watch (Linux: `fs.inotify.max_user_watches`) is named in the server's
  log; its changes then show at the next poll, every 2 s.

Phone mode:

- **Pair a phone** asks for the passkey first, once one is set up. Every open session's chat says that
  a phone was paired.
- **The authority** signs for this computer's name alone (no other name, no IP address, no further
  authority), for 2 years. A phone paired with an older version's, or after the 2 years or a change of
  the computer's name, can't connect until it installs the new one: remove the old, Pair a phone
  (both codes), then revoke the old entry.
- **The listeners** bind every interface, and run only as `<root>`'s files say (checked on every
  change there and every 2 s): with no live code and no paired phone, nothing listens on the LAN.
  Pair a phone closed with its code unused drops the code and syncs them at once, so the setup
  listener stops then, and the LAN one too unless a phone is paired. Tested on iOS 18.7 Safari;
  Android is untested (`.local` resolution varies there), and a Linux host needs Avahi for `.local`.
  The setup listener (http, 4319, personal's 4329) runs only while a pairing code is live and
  serves `GET /` (how to install the authority, and its SHA-256) and `GET /ca.crt` (the
  authority, DER), 404 for anything else. Nothing there is private, but it is plain http: someone
  on the network could swap the file on the way, which is why the user compares the SHA-256 on the
  phone before trusting it. The LAN listener (https, 4318, personal's 4328, the host
  certificate) runs while a code is live or a phone is paired.
- **Per profile**: each profile pairs its own phones, with its own ports, cookie, authority,
  `devices.json` and passkeys. A phone paired with both has installed both authorities. The cookies
  have two names because a cookie ignores the port: with one, pairing with one profile would
  overwrite the phone's cookie for the other.
- **The LAN gate:** `Host` must be exactly `<host>:<lan port>` (lowercased, as browsers send it)
  and a POST's `Origin` `https://<host>:<lan port>`, else 403 (against DNS rebinding). `/pair` is
  the one route open without pairing; every other request needs a paired phone's cookie, else
  401, and then takes the page's routes (`/` is the phone's view, `MAY_READ` and `MAY` decide its
  GETs and POSTs). `devices.json` is read on every request, so a revoke counts from the phone's
  next request, and the server ends a revoked phone's event stream at its next sync (at most 2 s).
- **The pairing code:** 32 random bytes; `<root>/pairing.json` (0600) keeps only its SHA-256,
  compared in constant time. One is live at a time (a new one replaces it), for 5 minutes, and
  pairing uses it up; Pair a phone closed with it unused drops it. It rides in the pairing URL's
  fragment, which no server sees: `GET /pair` is a page that reads it, drops it from the history
  and POSTs it once (no referrer). `tw pair` prints it on stderr only, never stdout, and
  `POST /api/phone/pair` (the page's only) is the one answer that carries it. Whoever opens the
  link first, within the 5 minutes, pairs.
- **A paired phone** holds a token, 32 random bytes, in its profile's cookie (`tw_device`,
  personal's `tw_device_personal`; HttpOnly, Secure, SameSite=Strict, a year).
  `<root>/devices.json` (0600) keeps its SHA-256, compared in constant time, with its name from
  the User-Agent at pairing (`iPhone`, `Android`, …: a label, not proof), when it paired and when
  it was last seen.
- **The certificate authority:** `<root>/tls/authority.pem` (its certificate and key in one 0600
  file, in a 0700 folder), made once in-process by `tls.ts` (no openssl), valid ten years, named
  `tree-web <profile> on <host>`; one already there is kept, whatever its name. It
  signs `<root>/tls/host.pem`, the host certificate for the host name alone (397 days; made again
  when missing, within 30 days of its expiry, for another name or by another authority). The
  authority can sign for any name, so a phone that trusts it trusts
  whatever its key signs: the key file is as sensitive as that trust. Nothing revokes a
  certificate: removing the authority from the phone is the only undo; `tw revoke` doesn't touch
  it. Delete the folder and a new authority is made, which each phone must install again, while
  the old one stays trusted on the phones until removed there.
- **What a paired phone can read:** only what its bell view requests, for every open session: `/`
  (its view), `/phone.js`, `/health` (`{ok}` alone), `/events` (`ping`, and the `fs` events that can
  change the bell: a session's dir, `session.json`, `chat.jsonl`, its asks, a window's dir, a tree
  pane; no `changes` or `repos`, no md pane, run or log), `/api/sessions` (each session's id,
  pending count and whether nobody watches it), and under `/api/s/:s` `pending`, `asks/:id` (with its pinned copies' HTML),
  `passkey`, and `asset/:name` only for an image that a pinned copy of an open approval in that
  session shows (an `<img>` of the copy, not a link to it or its URL in text), while that approval
  is pending, not expired, and the copy still as asked. `MAY_READ` decides that from the ask records
  on every request, with nothing cached: from the request after an answer, a cancel or the expiry
  the image is 403 again, and the phone is told not to store it (`no-store`). Any other GET is 403:
  panes, previews, chat, runs, changes, commits, any other session image, the page's script, the
  device list. What waits still shows each ❓'s text, options and the tree lines that ask it, and an
  approval its title, detail and pinned copies.

What none of this stops:

- A process running as the user can write `passkeys.json` or `devices.json` before an ask (only a
  registration through the server shows in the chat), run `tw pair` itself, or read the
  authority's key. An agent that ignores approvals can act without one, and one that writes
  `session.json` can set `guard` off with no passkey (no chat line says so then; the bar still
  shows "guard off").
- On the network: someone who sees the pairing QR or link and opens it first, or who swaps the
  authority on the setup page when the SHA-256 isn't compared.
- Someone holding the phone unlocked reads what its bell reads (above); approving still needs the
  phone's user verification, whatever the phone accepts for it (the server checks only that it was
  done).
- The store: a process running as the user can write `store.json` itself (a save still refuses a
  public repo), and anyone who can push to the store can edit a save. That is why `tw resume`
  passes every text of a save through the guard with the judge on (`guard.md`).

Approvals stop fake approvals (a text, a script, an injection), not a compromised agent or
machine; the guard and the terminal stay the backstop.

## Routes

The docblock of `startServer` in `scripts/tw.ts` lists them: `/`, `/page.js`, `/phone.js`,
`/health`, `/events` (SSE: `fs`, `changes`, `repos`, `ping`), `/api/sessions`, `/api/phone` (GET,
and POST `pair`, `pair/cancel` and `devices/:id/revoke`: the Pair a phone dialog, the page's only),
`/api/store` (GET, and POST with the passkey, after POST `challenge`: ^B ?'s Store, the page's
only), and under `/api/s/:s`: `windows`, `w/:w/:p`, `pending[/preview]`, `chat`, `runs[/:id]`,
`changes`, `commits`, `asset/:name`, `passkey[/challenge|register]`, `asks/:id[/challenge|answer]`,
`event`, `kill/:w[/:p]`, `close` (`{save: true}` saves first), `store` (the close prompt's: the
store's URL and each repo's commits not pushed and dirty entries; the page's only),
`guard[/challenge]`. A repo's folder that goes or comes back, or a session pointed at another
checkout, sends `repos` `{s}`, and the page reads the sessions, changes, previews and trees again.
`/api/sessions` marks that repo `gone: true`; `changes` lists the other repos' files with `gone:
{repos, text}`; a file of it, and a preview whose code can be read nowhere, are 410 with the
message. `chat` marks a line whose run, approval or guard record isn't here `record: false`, and
`resume_held: true` when a resume held it. The store's routes and `close {save}`, with their bodies
and statuses: `commands.md`, "The server's routes". The LAN listener adds `/pair` (GET, POST) and
serves a paired phone the same routes as far as `MAY_READ` and `MAY` let it, with `phone.html` at
`/`; the setup listener serves `GET /` and `GET /ca.crt` only. `page.ts` and `phone.ts` share
`client.ts` (elements, the JSON fetch, the pending and ask records, the passkey calls).
