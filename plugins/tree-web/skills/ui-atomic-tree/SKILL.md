---
name: ui-atomic-tree
description: Map a frontend change as an atomic-design tree before it is planned or coded (page, section, item, atom, prop), each line at its real file:line with what every role sees today, what changes, what is still to be decided and what stays. For any UI code, such as React, Vue, Svelte, server-rendered templates, Flutter or native. Use it whenever someone plans, scopes or asks about what a screen shows, even if they don't say tree. Typical asks are a ticket, mockup or screenshot about wording, labels, titles, buttons, badges, cards, tabs or empty states, "plan this UI ticket", "which component is this text in", "what does an admin see here and a guest not", "where else does this label show up", "break this screen down", or a choice between UI options to put to the user. Not for what the server does with a request (request-flow-tree), how a screen should look (a design skill), moving or splitting components with no change on screen, or running the page the trees appear on (tree-web).
---

# A frontend change as an atomic-design tree

People who read a UI ticket think in screens and roles; the code thinks in components and props.
One tree joins the two: every line is a real component or prop at a real `file:line`, with what
each role sees today and what the ticket changes. The reader sees the scope (what changes, what
deliberately doesn't) and can answer the open questions without opening the code. Make it before a
plan, and before you ask the user to choose between UI options.

Everything up to the decisions is read-only.

## 1. Find this codebase's own levels

Every project names and places these differently, so look before you map. Read its CLAUDE.md,
README or contributing guide first, then open one screen near the change and follow it down.

| Level | What it is | How to find it |
|---|---|---|
| role | whatever makes two people see different things: a role, permission, plan, signed-in or not, feature flag, locale | the session or user object, then its uses in templates |
| page | what a URL or navigation target opens | the router, the pages folder, the URL list, the navigation graph |
| section | a named part of the page: header, list, form, dialog | the page's own template, one level down |
| item | what repeats or stands alone in a section: card, row, field group | the loop's body, the partial it includes |
| atom | the smallest thing with a name: button, badge, hint, tab | the shared component folder or design system |
| prop | the text or setting a person notices: label, title, placeholder, aria-label | the attribute, or the constant, helper or translation key it comes from |

Use the project's own words in the labels (`<OrderCard>`, `_row.html`, `RerouteTile`). A codebase
that isn't built in atomic levels still has them: a partial is an item, an inline `<span
class="badge">` an atom. Skip a level that isn't there rather than inventing one.

## 2. Collect the facts

- **The ask.** The ticket, its comments and its images. List each difference it asks for, per role.
- **The code at the commit the change will start from**, usually the remote's default branch after
  a fetch. An old checkout gives line numbers that mislead the reader.
- **From the screen inward.** The quickest way in is to search for the visible text. Then go back
  to the template that shows it and read inward from its binding, since the first helper that
  contains the text may not be the one that runs: a wrapper can return earlier for one role or
  state, and that role never sees the text you found.
- **Who sees what.** Follow each branch on role, permission, flag and state. When a value differs
  per role, show every role's value. When an element is there for some roles only, say for whom.
- **Where else it shows.** Search for the other uses of each constant, component and translation
  key the change touches. A shared label also changes a menu two pages away, and a shared row
  changes every page that includes it: that is no "unchanged", and often the real question in the
  ticket.
- **Translations.** Show the text in the project's source language and name its key. Add the other
  languages when the ticket is about them, or as one line saying they need the new text too.

When you can't see a state running (no such data, no such account), say the value was read from the
code.

## 3. Write `tree.json` and render it

The `tree-web` skill's `references/tree-format.md` has the format, and its code checks every file and line,
draws the tree and applies the answers. So write the facts as `tree.json` (`kind: "ui"`), and let
the code draw: a tree drawn by hand has no checked lines and can't be answered. What is yours to
judge:

- **What goes in.** What the ticket touches, plus the neighbours a reader would ask about: the
  button beside a changed label, a counter that already differs per role. A tree of the whole page
  hides the change.
- **What stays, and why** (`keep`), for each neighbour someone could expect to change. "Not in the
  ticket", "already per role" and "changed by another issue" save a review comment.
- **What is a question** (`ask`). Two readings of the ticket, text that contradicts something one
  level up or down, a shared value the ticket doesn't mention. Put it on the node where it lives.
  What the code or the ticket answers is no question.
- **Where a line points** (`at`): the element's use on this page, or its definition when that is
  what changes. Prefer `find`. When its text is on several lines, take a longer piece of the line;
  failing that use `line`, and check it yourself: the code sees that a line exists, not that it is
  the right one.
- **The answer to "which component is this"** gets `here`.

To render it:

- **With a GitHub or GitLab issue**, through a `tree-web` session, as that skill describes: the tree goes on
  the page, where the user can answer the questions.
- **Without one** (another tracker, or only a question), in the terminal, with `TREE_WEB`
  the `tree-web` skill's folder (beside this one: `${CLAUDE_SKILL_DIR}/../tree-web`):

  ```
  "TREE_WEB/tw" render plan.tree.json --repo web=<checkout>@origin/main
  ```

  `issue` takes a number: the ticket's own (12 for SHOP-12, with the full key in `title`). It shows
  only beside what changes, so with no ticket at all use 1 and say that it stands for nothing.

Before you show the render, read it against the code once more. Every value should be one you saw
there; mark what you concluded or couldn't find as such.

## 4. Settle the open questions

**In a `tree-web` session** the page asks each ❓ and applies the choice, so ask nothing here: put what
the bullets below say into the question's `text` and `context`, and go on when the answer comes.

**Without a session**, ask here:

- Say in one short paragraph per ❓ where it lives ("section → hint, keeper"), what the options
  are, and what each means one level up or down ("the card's menu still says Delete").
- Ask the user, recommended option first. A question has to make sense to someone who has not read
  the tree: name the page, the section, the role, and the current and the new text.
- Apply the answer with `--answer q1=a` on `tw render`, not by hand.

Either way, use the resolved render in the plan and the merge or pull request. Posting it anywhere is
the user's call.

## Example

`references/example-order-actions.md`: a made-up shop's ticket about one button, from the ticket to
the resolved tree, with the input in `references/example-order-actions.tree.json`. Read it before
your first tree.
