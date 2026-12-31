# The app, access to the page, and phones

Contents: [the app](#the-app-and-how-tw-starts-it) · [access](#access-to-the-page) · [phones and
passkeys](#phones-and-passkeys)

## The app, and how `tw` starts it

The page's server is a program of its own (github.com/labspangaea/tree-web-app). tw runs exactly one commit
of it, fetched on the first use and compared with that commit before each start. Any verb that needs it
starts it when it is off, but `watch`, which says so once and waits, and the hooks. On stderr:

- `fetching tree-web's app, once, …` and `tree-web's page was off: starting it …`: nothing to do.
- `<folder> was changed: fetching tree-web's app again`: a file there differed, so tw replaces the folder.
  Never edit or add one there.
- `tree-web's app could not be fetched from <url> (<why>)`: exit 1, and 3 for `question`, which you then ask
  in the terminal. Solve the why, or tell the user, and run the command again. The fetch is https to
  github.com with none of git's settings; a proxy comes from `HTTPS_PROXY`. `up` goes on with an app of
  another version that runs already.
- `tree-web's app speaks …, this plugin needs …`: the app that runs is of another version.
  `tw down`, then `tw up` starts the right one, which comes with the plugin.
- `tree-web’s app stopped before it answered: it may have done this already`: exit 1. Look with `tw brief
  <s>` first, and run the command again only if it is not there.

An app that a verb started has only the basics of that terminal's environment (`PATH`, proxies, its
`TREE_WEB_…` variables but `TREE_WEB_HOST`). `tw up` passes on all of it: when a save needs `GIT_SSH_COMMAND` or
`GH_TOKEN`, run `tw down`, then `tw up` with it set.

`up` waits until the server answers, and is exit 1 when it ends or 30 s pass (with the end of `server.log`),
or while `~/.cache/tree-web` itself holds sessions from before profiles, which that older version has to
convert. It refuses a port something else holds. `down` stops only the profile's own server; a save, forget
or resume it is at ends there.

## Access to the page

- `tw up` prints a link that lets one browser in, once, within 30 minutes; a second `tw up` leaves the
  earlier links good. That browser then opens every other link tw prints. Stderr has the profile, who can
  approve (this computer's passkey, each paired phone) and each missing tool (gitleaks, uv, glab) with
  how to install it, also when the page runs already. An app of another version that runs is replaced,
  unless a run is going or an approval waits there: then tw says so and that one goes on, until you run
  `tw up` again. One from before the app had its own repo
  stays too, and no other verb works beside it: `tw down`, then `tw up`.
- To cut every browser off: `tw down`, delete `<root>/.token`, `tw up`.
- `tw pair` exits 1 once this computer has a passkey: pair on the page (^B ?, Pair a phone), where the
  passkey agrees. Off macOS it says what a phone needs to find the computer (mDNS, port forwarding from
  WSL, `TREE_WEB_HOST`).
- `<root>` is 0700, an existing one too. In it: `.token`, `.agent-key` (the agent part of tree-web signs
  its requests to the server with it; damaged or gone, the server makes a new one at its next start),
  `links.json` (hashes of unused links), `.locks/` (empty files: never remove them while a tw runs), `.steps/` (which steps were confirmed
  here), `.aside/` (what a forget or a resume set aside), `.<s>.resumed`.

## Phones and passkeys

- **`pair`** is for every session of the profile. It makes a one-time code, live 5 minutes, that replaces any
  earlier one. The setup and pairing links, their QR codes and the SHA-256 to compare go to stderr, for the
  person with the phone; stdout never has the code. When no server will act on it, a line first says why.
- **A paired phone answers the bell and nothing else:** it sets up its own passkey, approves or declines
  with it, and picks a ❓'s option. A message, a run, words for a ❓, a kill or a close from it is refused.
- **`revoke <device-id>`** forgets a phone and its passkey at once; `tw devices` has the ids. An unknown id is
  exit 1, a malformed one 2. The certificate authority stays on the phone until it is removed there.
- **`passkey reset`** forgets this computer's passkey; the next one set up on the page is trusted. A phone's
  goes with `revoke`.
