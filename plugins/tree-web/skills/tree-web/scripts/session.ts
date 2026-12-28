/**
 * `<root>/<s>/session.json`: its type and the shape every read checks. Its own module so store.ts
 * (a session saved to a git store and restored) reads it without importing tw.ts, which
 * calls store.ts (lint.ts refuses an import cycle).
 */
import Joi from './vendor/joi';
import { HOSTS, type HostKind } from './links';
import { TEXT } from './shape';
import { TEMPLATE_NAME } from './templates';
import { GUARD_MODE, type GuardMode } from './wire';

export interface Repo {
  name: string;
  /** The checkout's top level. */
  path: string;
  ref: string;
  /** `ref` resolved by the last new-session: code checks and links use it. */
  sha: string;
  /** The project's web URL, read from `origin`. */
  web: string;
  /** Which host it is on; none in a session from before GitHub repos (links.ts `kindOf`). */
  host?: HostKind;
  /** Whether a remote branch contains `sha`; its links 404 when none does. */
  on_remote: boolean;
}

const REPO_SCHEMA = Joi.object<Repo>({
  name: TEXT.required(),
  path: TEXT.required(),
  ref: TEXT.required(),
  sha: TEXT.required(),
  web: TEXT.required(),
  host: Joi.valid(...HOSTS),
  on_remote: Joi.boolean().required(),
});

/** A merge or pull request the session opened (requests.ts); its address comes from the repo. */
export interface RequestRef {
  repo: string;
  n: number;
  state: 'open' | 'merged' | 'closed';
  /** The commit it was merged as. */
  merged?: string;
}

export interface StepDef {
  repo: string;
  cmd: string;
}

const STEP_DEF_SCHEMA = Joi.object<StepDef>({ repo: TEXT.required(), cmd: TEXT.required() });

/** `<s>/session.json`. */
export interface Session {
  title: string;
  /** The (first) issue. */
  issue: { repo: string; iid: number; url: string };
  /** Every issue, when the session has more than one (issues that share one fix). */
  issues?: { repo: string; iid: number; url: string; title: string }[];
  repos: Repo[];
  steps: Record<string, StepDef>;
  requests?: RequestRef[];
  /** The template its progress list started with (templates.ts); this machine may not have it. */
  template?: string;
  /**
   * When the page closed it (^B s, then x): it leaves the session list, the page posts nothing to
   * it, and its `tw watch` ends. Nothing is deleted; `new-session` again reopens it.
   */
  closed?: string;
  /** The guard's judge, once the page turned it off or anything turned it on again; none: on. */
  guard?: SessionGuard;
}

/**
 * session.json `guard`: whether the guard's LLM judge reads this session's texts. Off only
 * from the page with the user's passkey, and it stays off (no expiry) until the page or
 * `tw guard <s> --on` turns it on; `new-session` again keeps it.
 */
export interface SessionGuard {
  mode: GuardMode;
  /** When it was turned to `mode`. */
  at: string;
  /** Where: the page, or the terminal (`tw guard <s> --on`, which only ever turns it on). */
  by: 'page' | 'terminal';
  /** Off: the passkey that signed it, the local page's (a paired phone can't turn it off). */
  credential?: string;
}

export const GUARD_MODES: readonly GuardMode[] = Object.values(GUARD_MODE);
const ISSUE_KEYS = { repo: TEXT.required(), iid: Joi.number().required(), url: TEXT.required() };
/** session.json's shape, checked on every read (`loadSession`). */
export const SESSION_SCHEMA = Joi.object<Session>({
  title: TEXT.required(),
  issue: Joi.object(ISSUE_KEYS).required(),
  issues: Joi.array().items(Joi.object({ ...ISSUE_KEYS, title: TEXT.required() })),
  repos: Joi.array().items(REPO_SCHEMA).required(),
  steps: Joi.object().pattern(Joi.string(), STEP_DEF_SCHEMA).required(),
  requests: Joi.array().items(
    Joi.object<RequestRef>({
      repo: TEXT.required(),
      n: Joi.number().integer().min(1).required(),
      state: Joi.valid('open', 'merged', 'closed').required(),
      merged: Joi.string().hex(),
    }),
  ),
  template: Joi.string().pattern(TEMPLATE_NAME),
  closed: TEXT,
  guard: Joi.object<SessionGuard>({
    mode: Joi.valid(...GUARD_MODES).required(),
    at: TEXT.required(),
    by: Joi.valid('page', 'terminal').required(),
    credential: TEXT,
  }),
});
