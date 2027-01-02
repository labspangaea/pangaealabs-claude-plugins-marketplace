# What the page posts, as chat lines

`tw watch` prints these lines with a `next`, so read this only when a line is unclear.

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
| a passkey set up, or a phone paired | `{from: chain, kind: passkey, created, device?}`, `{from: chain, kind: paired, device}` | tell the user now, as its `next` says: it can approve from here on |
| Pair a phone (opening the dialog, New code, closing it unused) / Revoke | none: `POST /api/phone/pair` makes a code as `tw pair` does; `POST /api/phone/pair/cancel` drops it unused; `POST /api/phone/devices/:id/revoke` is `tw revoke` | nothing |
| a kill (^B x, ^B &, or `x` on a ^B w window row, after Yes) | none: `POST kill/:w[/:p]` deletes the pane or the window dir | nothing; it stays gone until a chain writes there again |
| a close (`x` on a session row of ^B s or ^B w, or ^B & / ^B x on its last window or pane, after Yes or Close without saving) | `{from: user, source: page, kind: close, id}`, then `closed` in session.json (`POST close`) | the watch prints it and ends: don't re-arm it; `tw ack <s> <id> done` it |
| Save and close (the close prompt with a store set, `s`) | the save's card (`{from: chain, kind: run, run}`, chain `save`), then the close line as above with `save: {run, level}` (`POST close {save: true}`); a ✗ save writes its card, then `{from: user, source: page, kind: save, id, run, closed: false}` and no close line (502) | as for a close, and say it was saved (▲ `warning`: name the held files). For `save`: the session stays open; summarize that run with `--re <id>` |
| Save, comment and close (the same prompt, `c`, then Touch ID) | as Save and close; the server itself leaves the comments (`POST close/challenge`, then `POST close {save: true, comment: true}` with the signature), and only the prompt says which issue got none | as for Save and close. Don't post the link yourself |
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
