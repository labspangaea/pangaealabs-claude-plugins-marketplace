# Lessons from past sessions

Judge each proposal of `tw lessons`: one cause or several, tw's fault or one slip of yours (`tw lessons set
<id> later`)? Put the rest in general words with `tw lessons propose`.

`tw lessons` reads each session's chat, the run records its cards name and its approvals. It uses no
clock, network or model, so the same files give the same counts. It never opens a guard record: a held
message counts by its line in the chat. What it can't read it passes over.

- **Counted:** `approval-expired`; `picked-up-late` (over 5 minutes); `no-reply` (picked up, never
  answered, and the session went on for 30 minutes); `message-held`; `failed-<chain>-<step>` for tw's
  own chains (not `run` and `ladder`); and, by a list of English phrases, `ask-on-page`,
  `progress-asked`, `cannot-see`, `merge-reported` and `asked-back` (an answer in words that asks). From
  `<root>/.commands.jsonl`, one `{ts, verb, exit}` per command that failed while the page was up, with no argument and no session:
  `usage-<verb>` (exit 2) and `refused-text` (`send` or `summarize`, exit 1). `minutes` is a fixed
  guess per hit, used only to rank.
- **Known lessons** are in `<root>/lessons.json`, on this machine only. A signal becomes one at 3 hits. At
  most 3 proposals wait at a time, feedback first, then the most costly; the first count parks the rest as
  `later`. `later` (Not now) comes back when its count has doubled, `declined` (Never) not at all, and
  `fixed` with the first hit after it was set, as `returned: true`. A proposal whose session was closed or
  removed before an answer is open again.
- **The text** must be general. `propose` and `file` refuse one that names a session, a repo's host or
  project, an issue, a message or run id or the home folder, or that has five words in a row from a page
  message; then the guard reads it. The user's own list is `<root>/private-words.txt`: a word or name per
  line, `#` for a comment, matched in any case and spacing. The refusal names the line, not the word.
- **`next:`** `tw watch` adds the `lessons add` command to a message that clearly asks to be kept
  ("add this as feedback", "feedback: …"), `lessons file` to File it, and `lessons` to a `close` when
  there is something to propose.

The verbs:

- **`lessons add <s> --from <msg>`** keeps a page message as feedback, once, with the pane it quotes and the
  last chain that had failed, and acks it `done`. `--as <id>`: one more hit of a feedback lesson. A held
  message is refused (exit 2).
- **`lessons propose`** checks the text, writes it as pane `<id>` of window `lessons` and asks in the bell:
  File it, Not now, Never. Exit 1 when the text or the lesson is refused; 3 when the session is closed or the
  page does not answer. `private_words` is how many of the user's words it was checked against.
- **`lessons file <id>`**, after File it, checks the text again and asks for the approval with it pinned. It is
  refused when the pane changed since. It posts nothing.
- **`lessons set <id> …`** records what the user said of a lesson, or what became of it.
