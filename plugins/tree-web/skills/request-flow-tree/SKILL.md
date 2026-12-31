---
name: request-flow-tree
description: Trace one backend request from the client to its response as a tree before changing or debugging it. Every step it runs through (gateway, route, middleware, validation, business rule, database, queue) sits at its real file:line with what each caller gets there, the exact response of every outcome, what changes, what is still to be decided and what stays. For any language or architecture, REST, GraphQL, RPC, webhooks and queue consumers included. Use it whenever someone plans, reviews or debugs server behaviour, even if they don't say tree. Typical asks are "trace this request", "what happens when POST /orders is called", "why does this return 403", "where is this checked", "which layer should this rule go in", "who else calls this", or a ticket about an endpoint, status or error code, permission, validation, or data written. Not for what a screen shows per role (ui-atomic-tree), measuring speed, or running the page the trees appear on (tree-web).
---

# A backend request as one flow tree

A backend question is usually "who refuses this, where, and what does the caller get back". The
answer is spread over several files. One tree, read top to bottom in the order the request runs,
puts every step at its real `file:line`, shows each branch the request can take and ends each one
at its exact response. The reader sees where a new rule belongs and what else passes through the
same code. Make it before a plan, and before you ask the user to choose between backend options.

Everything up to the decisions is read-only.

## 1. Find this codebase's own steps

Architectures differ, so derive the steps from the code. Read the project's CLAUDE.md, README or
architecture notes first, then start where the process starts (the main file, the server or app
object, the gateway or function config) and follow the request in.

| Step | Question it answers | Where it may hide |
|---|---|---|
| client | who calls this, and with what identity? | a browser through its own proxy, another service, a job, a webhook sender |
| entry | what maps the address to code? | a gateway or ingress config, a router, a URL list, annotations, a topic subscription |
| before | what runs before the handler, in which order? | a middleware list, decorators, filters, interceptors, a gateway's own auth and rate limits |
| handler | what turns the request into a call, and the result into a response? | a controller, view, resolver, function |
| validation | which input is refused, and how? | a schema, a form, the parser itself |
| rule | what does the business allow? | a service, a use case, a model method, a stored procedure |
| data and other systems | what is read, written, sent? | a repository, ORM hooks and signals, constraints and triggers, an outbox, an API client |
| after | what changes the response on its way out? | the same middleware in reverse, an error mapper, a serializer |

Use the project's own names, in the order they really run, and leave out a step that isn't there. A
small app may do all of this in one function: then the steps are lines of it.

## 2. Collect the facts

- **The ask.** The ticket and its comments, or the exact question.
- **The code at the commit the change will start from**, usually the remote's default branch after
  a fetch. When you debug a deployed system, take the commit that runs there instead.
- **Every way out.** Follow each condition that changes the outcome: caller, role, ownership, body,
  state of the data, flag, repeated request. For each, the exact response: status, code, body. A
  rule that raises an error doesn't decide the response; find what maps it.
- **The order things run in**, which is not always the order they are written in. Stacked
  decorators, a framework's own checks and nested middleware each have a rule; when two of them can
  refuse the same request, the order decides which answer the caller gets.
- **What a refusal looks like here.** It may not be a 4xx: a redirect with a message, a 200 with an
  error in the body, or nothing at all.
- **What happens after the response.** With a queue or a job the caller hears "accepted" and the
  outcome comes later: follow it to where the caller finds out.
- **Who else gets here.** Search for the other callers of each shared function the change touches:
  routes, jobs, commands, consumers. That decides which step may hold a new rule.
- **Settings as deployed.** A flag's default in the code may not be its value where it runs. Say
  which one you read.

When a decision hangs on it, send one real request to a local or test instance and quote the
response. Never to production, unless the user asks for that.

## 3. Write `tree.json` and render it

The `tree-web` skill's `references/tree-format.md` has the format, and its code checks every file and line,
draws the tree and applies the answers. So write the facts as `tree.json` (`kind: "flow"`), and let
the code draw: a tree drawn by hand has no checked lines and can't be answered. What is yours to
judge:

- **One request per tree**, plus what a reader would ask about: the other callers of a shared
  function, the table it writes. Two routes that differ only in their method can share one tree.
- **Order over folders.** Top-level nodes are the steps as they run; children are what happens
  inside a step. What happens after the response is a top-level step below it.
- **An outcome at the step where the request leaves** (`exit`), so the reader sees which check came
  first. End with the success response. Write a part that varies as `<date>`, not as an
  invented value.
- **What each caller or input gets** as `values`, with `who` the thing that makes the difference: a
  role, "no token", "already cancelled".
- **What stays, and why** (`keep`), above all for shared code: "the warehouse uses it too".
- **What is a question** (`ask`): mostly which step owns a rule, and what the caller should get.
  Put it on the step where it lives. An option can change a node's `values`, `change`, `keep` and
  `who` but not its `exit`, so write a response that is still open as a value.
- **Where a line points** (`at`): prefer `find`. When its text is on several lines, take a longer
  piece of the line; failing that use `line`, and check it yourself: the code sees that a line
  exists, not that it is the right one.
- **The answer to "where does it stop"** gets `here`.

To render it:

- **With a GitHub or GitLab issue**, through a `tree-web` session, as that skill describes: the tree goes on
  the page, where the user can answer the questions.
- **Without one** (another tracker, or only a question), in the terminal, with `TREE_WEB`
  the `tree-web` skill's folder (beside this one: `${CLAUDE_SKILL_DIR}/../tree-web`):

  ```
  "TREE_WEB/tw" render plan.tree.json --repo api=<checkout>@origin/main
  ```

  `issue` takes a number: the ticket's own (12 for SHOP-12, with the full key in `title`). It shows
  only beside what changes, so with no ticket at all use 1 and say that it stands for nothing.

A step in another repo, such as the frontend's proxy, gets that repo's name in its `at.repo`, and
the repo a `--repo` of its own.

Before you show the render, go through the code once more and look for each early return,
raised error and constraint on the way: one that isn't in the tree is a missing outcome. Mark what you concluded or
couldn't find (a gateway's own error body, a framework default) as such.

## 4. Settle the open questions

**In a `tree-web` session** the page asks each ❓ and applies the choice, so ask nothing here: put what
the bullets below say into the question's `text` and `context`, and go on when the answer comes.

**Without a session**, ask here:

- Say in one short paragraph per ❓ at which step it lives, what the options are, and what moving
  the rule to another step would change ("in the shared function it also refuses the warehouse").
- Ask the user, recommended option first. A question has to make sense to someone who has not read
  the tree: name the request, the step, the caller, and the current and the new response.
- Apply the answer with `--answer q1=a` on `tw render`, not by hand.

Either way, use the resolved render in the plan and the merge or pull request. Posting it anywhere is
the user's call.

## Example

`references/example-cancel-order.md`: a made-up shop's `POST /orders/:code/cancel`, from the ticket
to the resolved tree, with the input in `references/example-cancel-order.tree.json`. Read it before
your first tree.
