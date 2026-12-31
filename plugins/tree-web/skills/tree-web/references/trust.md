# What the page trusts, and what that protects

For a user's question about safety, or when an approval or the store is refused.

## On this computer

- **Only this computer reaches the page:** its listener is on `127.0.0.1`, and refuses another `Host` or
  `Origin`. Phone mode has listeners of its own (below).
- **A browser gets in** with the link of `tw up`, good once and for 30 minutes. It then keeps a token
  (`<root>/.token`), which labels what it posts as `source: page`. The token is no secret from a process that
  can read the page.
- **The page runs nothing.** A page Run only adds a chat line, and `tw run` takes steps only from the session,
  never a command from the page. The server's one write to a remote is a save's push to the store: no MR,
  comment or other push.
- **Free text passes the guard** before it reaches the chat (`guard.md`). An answer in words changes no tree
  and approves nothing.
- **The page loads nothing from outside**, and shows an outside image as a link.

## Approvals and passkeys

- **An approval is a passkey's signature** (Touch ID or the Mac's password; Face ID or a fingerprint on a
  phone) over the session, ask id, action, title, detail, expiry and pinned copies of that one request. When
  one of these changed, it is refused or ends as `invalid`, so the text approved is the text posted. Decline
  needs no signature: it only blocks.
- **After a restart** the server holds no open ask: a waiting one ends as expired, and `tw ask` asks again for
  the time left.
- **Each place has one passkey:** this computer's, and one per paired phone. Each profile has its own, so one
  profile's can't approve the other's ask. The chat announces every new one.
- **A phone counts only when its passkey was there before the ask.** Otherwise a process could pair a device
  meanwhile and approve with its own key. This computer's first passkey is trusted as it comes.
- **Steps from the store** are confirmed by the approval itself, or not at all when they changed since they
  were shown.
- **The judge off** takes this computer's passkey, on the page only: no phone, script or `tw` verb can. On needs
  none, since it only puts the judge back.

## The store

A save pushes to the store without asking again, so setting its URL is the user's one decision: on the page with
the passkey, or in the terminal only while this computer has none. A public repo is refused when it is set and
again at every save, and so is a URL with a password in it. In the clone, git runs no hook, signs nothing and never
prompts.

## Phones

- **With no live code and no paired phone, nothing listens on the network.**
- **Pairing** takes this computer's passkey once there is one, and every open session's chat says it. The code
  is good once and for 5 minutes, and whoever opens the link first pairs. The setup page is plain http, so the
  user compares the SHA-256 on the phone before trusting the authority.
- **A phone may** set up its passkey, approve or decline, and pick a ❓'s option. It can't send a message or a
  run, answer in words, kill, close, or touch the judge, the pairing or the store.
- **A phone reads only what its bell shows:** each open session's id and count, its ❓ with the tree lines that ask
  them, its approvals with their pinned copies and the images in those. No panes, chat, runs or changes.
- **Revoke** (the page, or `tw revoke`) counts from the phone's next request. It doesn't remove the certificate
  authority: only the user can, on the phone. The authority's key, `<root>/tls/authority.pem`, is as sensitive as
  that trust.
- **The authority** signs for this computer's name alone, for 2 years. After that, or when the computer's name
  changes, a phone can't connect until it installs the new one: remove the old, Pair a phone (both codes), then
  revoke the old entry.
- Tested on iOS 18.7 Safari; Android is untested, and a Linux host needs Avahi for `.local`.

## What none of this stops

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
