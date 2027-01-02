# The page: where things are, and what a key does

What the page trusts and why: `trust.md`. What it posts to the chat: `page-events.md`.

Contents: [What the user sees](#what-the-user-sees) · [What a paired phone
sees](#what-a-paired-phone-sees)

## What the user sees

Tabs (windows) with panes under them, the chat on the right with the message box below it, and a bar on
top with the session picker, the profile (`work` or `personal`), the bell and `?`. Everything changes
without a reload.

**Windows**

- **0 progress:** what you do now, what waits for the user, what is next, every item of `tw progress`, and
  the last run of each step (its name opens the log).
- **1 issues**, then the numbered windows you make, and `runs` for the logs. A window a chain writes to has
  dashes along its tab; when the run ends, a dot in the result's colour (✓ accent, ▲ amber, ✗ and ‼ oxide).
- **9 changes:** the changed files, uncommitted or against the MR's base, and the diff of the one picked.
  When there is nothing to show it says why, per repo.
- Under each tree is a line per ❓ with **Decide**. A code location opens the file in VS Code, and the small
  icon beside it the pinned commit online.

**Keys**, after ^B as in tmux (^B ? lists them):

| Key | Does |
|---|---|
| `0`–`9`, `'`, `n` `p` `l` | a window by number, one numbered 10 and up, the next, the previous, the one you were in before |
| `s`, `w`, `(` `)` `L` | the sessions; the sessions with their windows; the previous, the next, the one you were in before |
| `o`, `;`, arrows, `q` | the next pane, the one you left last, the one that way, the panes' numbers to type |
| `t` | progress |
| `b` | the bell |
| `x`, `&` | kills the pane, or the window, after a Yes. A chain that writes there again brings it back |
| `?` | the keys, then Approvals, The guard, Store and Your phone |

**Closing a session:** ^B s, then `x` on its row; or ^B & on its last window. Closing deletes nothing, and
`tw new-session` opens it again. With a store set, the prompt offers **Save and close** (`s`), Close without
saving (`y`) and Cancel (`n`), and names each repo with commits not pushed or files not committed. A save that
fails keeps the session open.

With a passkey and a store on the web it offers **Save, comment and close** (`c`) too, else it says why not.
It shows the comment, its issues and who can open the link, and Touch ID signs just that. After the close
each issue gets one comment that links the save; a later close changes it. An issue that got none is named
in the prompt, with the reason.

**The bell** counts what waits on the user in this session. It opens "Waiting on you", one item at a time:
approvals first, then each ❓ by priority. A ❓ shows its context, its options (★ recommended) with what each
would redraw, and **Other** for an answer in words. Later leaves it waiting. An answer in words waits on you,
and is not counted.

**Approvals:** a card in the chat, with a bar over the chat while one waits: the action, the title, the
detail, a fold per pinned pane with what would be posted, then Approve (Touch ID) and Decline. A pinned copy that
changed says so, and can't be approved. An expired one has **Ask again**. The first time, "Set up Touch ID for
approvals" is there and under ^B ?, Approvals.

**Under ^B ?**

- **The guard:** the switch of the LLM judge. Off takes the passkey; while it is off the bar shows "guard
  off".
- **Store:** where saves go, the last save, and Set… or Change…, which takes the passkey.
- **Your phone:** the paired phones with Revoke, and **Pair a phone…**: a QR code to trust this computer, once
  per phone, with a SHA-256 to compare, then one to pair, good once and for 5 minutes on the same Wi-Fi.

**The chat**

- A card per run: open it for the steps, the failures and a link to its pane. One that needs your summary says
  "awaiting summary" until you write it.
- Under each message of the user, how far it is: Sent, Delivered (✓✓ grey), Read (✓✓ accent), Claude is
  working, then Answered or Done. Before that, "Checking with the guard…" for a few seconds, up to a minute.
- "Script" marks a line that was not posted from the page.
- Lines copied from a pane and pasted into the box say which pane they come from (`ui:2.detail-flow`, the
  ref `tw tree` takes).
- A held line of a resumed session is a fold that the user can open, to read the text and why.
- Links: URLs, commits, `backend#21` and `backend!14`, and Jira keys once set (`settings.md`). A bare `#n`
  links only when one repo has it; else its tooltip says what to write.

**Folds over the message box**

- **"Nobody is watching: messages wait":** nothing has followed the session for a minute, neither Claude
  Code's hooks nor a `tw watch`. It has the line to paste into Claude Code.
- **"Messages and replies are blocked until …":** the guard can't run (`guard.md`, "When the guard can't
  run"). Messages sent meanwhile wait, and arrive in order.

**Size:** drag the line between two panes, or the chat's left edge; a double-click resets it. On a narrow screen
one pane shows at a time, picked from a strip.

## What a paired phone sees

A paired phone opens `https://<host>.local:4318/` (personal's 4328) and gets its own view
(`phone.html`, which loads `/phone.js`), never the page: the bell of every open session of that
profile, the status line of each, and nothing else. The header says "Waiting on you" with the count and the connection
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

- **The status line** of each open session, under what waits, in the words of the page's line: its state,
  the session, since when, and the sentence. Never the lists of what runs and what ended, nor Claude's
  answers. While the phone is offline, or just back from sleep, only the session's name shows.

Its states:

- **Loading:** a skeleton. **Nothing waiting:** "Nothing to answer here" (the terminal may still wait: the line says so).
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
