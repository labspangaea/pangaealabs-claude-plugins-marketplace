/**
 * How the agent part asks the app. Of the server's code it imports the contract alone (contract.ts):
 * it is to live without the rest.
 *
 * Nothing but a random number is sent before the app proved that it holds the agent's key, for this
 * very port, since a request may hold an issue's text. Its answer is signed too: between the proof
 * and the request the app may stop, and another program take the port. What fails either check is
 * not the app, and nothing of it is used or printed.
 */
import {
  AGENT_HEADER,
  CODE,
  CONTRACT,
  agentProof,
  answerSignature,
  contractMisfit,
  exitOf,
  isAgentError,
  isAppHealth,
  newSecret,
  pastTheProxy,
  pickContract,
  readAgentKey,
  sameSecret,
  signRequest,
} from '../shared/contract';
import { arrayOf, field, isShape, isString, opt } from '../shared/narrow';
import { HTTP } from '../shared/wire';

const HOST = '127.0.0.1';
/** How long the proof may take, and a request. */
const PROOF_TIMEOUT_MS = 1000;
const REQUEST_TIMEOUT_MS = 30_000;
/** How long an app that holds the port may say nothing of a job it works on, asked this often. */
const BUSY_MS = 60_000;
const RETRY_MS = 1000;

/** The newest first: an app that speaks 1.1 has all but the live line, one of 1.0 no `tw red` either. */
const NEEDS = [CONTRACT, '1.1', '1.0'];

/** Where the app is, by the profile's root and its page's port. */
export interface App {
  root: string;
  port: number;
  /** The contract versions this `tw` can work with, the one it likes best first; tests give others. */
  needs?: readonly string[];
  /** How long a request may take; REQUEST_TIMEOUT_MS when not given. */
  answerMs?: number;
}

/** Why the app didn't do what it was asked; `tw` prints the message and ends with `exit`. */
export class AppError extends Error {
  constructor(
    text: string,
    /** The app's own code for it; none when no app answered. */
    readonly code?: string,
    readonly exit = 1,
    readonly next?: string,
  ) {
    super(text);
  }
}

/** The app and this part speak no version in common: waiting changes nothing. */
export class MisfitError extends AppError {}

/** No app to ask: something else holds its port, or nothing answers there. */
export class NoAppError extends AppError {
  constructor(text: string, exit = 1) {
    super(text, undefined, exit);
  }
}
/** Nothing listens on the app's port: it is off. */
export class AppOffError extends NoAppError {
  constructor(text: string, exit = 1) {
    super(text, exit);
  }
}

/** The answer, whole. A redirect is an answer like any other: the app sends none. */
async function send(app: App, path: string, ms: number, init: RequestInit = {}) {
  pastTheProxy();
  try {
    const res = await fetch(`http://${HOST}:${String(app.port)}${path}`, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(ms),
    });
    const { ok, status, headers } = res;
    return { ok, status, headers, body: await res.arrayBuffer() };
  } catch (err) {
    const said = `tree-web's app does not answer on port ${String(app.port)}: run tw up`;
    // Port 0 is never asked: `startApp` says why not.
    const off = !app.port || field(err, 'code') === 'ConnectionRefused';
    throw off ? new AppOffError(said) : new NoAppError(said);
  }
}

/** JSON as a value; undefined when it is none. */
function read(body: ArrayBuffer): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    return undefined;
  }
}

const notTheApp = ({ root, port }: App) =>
  new NoAppError(
    `what answers on port ${String(port)} is not the tree-web app of ${root}: nothing of it was used`,
  );

/** Makes the app prove itself with `key`; the contract version to speak with it. */
async function prove(app: App, key: string): Promise<string> {
  const n = newSecret();
  const ms = Math.min(PROOF_TIMEOUT_MS, app.answerMs ?? PROOF_TIMEOUT_MS);
  const health = read((await send(app, `/health?n=${n}`, ms)).body);
  if (!isAppHealth(health)) throw notTheApp(app);
  const { contract: serves, agent_proof: proof = '' } = health;
  if (!serves)
    throw new MisfitError('the running app is from before the split: run tw down, then tw up');
  if (!sameSecret(proof, agentProof(key, n, app.port, serves))) throw notTheApp(app);
  const needs = app.needs ?? NEEDS;
  const contract = pickContract(serves, needs);
  if (contract === null) throw new MisfitError(contractMisfit(serves, needs));
  return contract;
}

/** Whether an app runs that speaks one of `app.needs`. */
export async function speaks(app: App): Promise<boolean> {
  const key = readAgentKey(app.root);
  return (
    key !== null &&
    prove(app, key).then(
      () => true,
      () => false,
    )
  );
}

/**
 * What the app answers to a GET of `path`, or to a POST of `body` (JSON, or bytes as they are); an AppError when it refuses, can't,
 * or is not there. The key is read anew each time, so one that was replaced is never used again.
 * Slow work (a text at the guard) is asked for again by its job until it is done, and `say` gets the
 * lines it says meanwhile; a change is never sent twice, since the app may have made it before its
 * answer was lost. When the body names the job itself, a lost answer is asked for by that name.
 */
export async function askApp(
  app: App,
  path: `/${string}`,
  body?: object,
  say?: (line: string) => void,
): Promise<unknown> {
  const own = body && { status: HTTP.ACCEPTED, said: { job: field(body, 'job') } };
  let { status, said }: { status: number; said: unknown } = await askOnce(app, path, body).catch(
    (err: unknown) => {
      if (err instanceof LostError && own && isJob(own.said)) return own;
      throw err;
    },
  );
  let from = 0;
  let until = Infinity;
  try {
    while (status === HTTP.ACCEPTED && isJob(said)) {
      const { job, said: lines = [] } = said;
      if (say) lines.forEach(say);
      from += lines.length;
      try {
        ({ status, said } = await askOnce(app, `/api/jobs/${job}?from=${String(from)}`));
        until = Infinity;
      } catch (err) {
        // It is there and says nothing: busy for a moment.
        if (!(err instanceof NoAppError) || err instanceof AppOffError) throw err;
        until = Math.min(until, Date.now() + BUSY_MS);
        if (Date.now() >= until) throw err;
        await Bun.sleep(RETRY_MS);
        said = { job };
      }
    }
  } catch (err) {
    throw err instanceof AppError && (err.code === undefined || err.code === CODE.NONE)
      ? lost()
      : err;
  }
  return said;
}

const isJob = isShape<{ job: string; said?: string[] }>({
  job: isString,
  said: opt(arrayOf(isString)),
});
/** The app went away with the request: what it did is in the session, not here. */
class LostError extends AppError {}
const lost = () =>
  new LostError(
    'tree-web’s app stopped before it answered: it may have done this already. Look first (tw brief <s>), then run the command again if it is not there',
  );

/** One request and its answer; a status over 299 is an AppError. */
async function askOnce(app: App, path: `/${string}`, body?: object) {
  const key = readAgentKey(app.root);
  if (key === null) {
    await send(app, '/health', PROOF_TIMEOUT_MS); // off, it only has to be started
    throw new NoAppError(`${app.root} has no agent's key: run tw down, then tw up`);
  }
  const contract = await prove(app, key);
  const method = body ? 'POST' : 'GET';
  const sent = body instanceof Uint8Array ? body : body && JSON.stringify(body);
  // As the app reads it: a letter outside ASCII is encoded on the way.
  const { pathname, search } = new URL(`http://${HOST}${path}`);
  const asked = { method, path: pathname + search, port: app.port, contract };
  const { n, header } = signRequest(key, asked, sent);
  const res = await send(app, asked.path, app.answerMs ?? REQUEST_TIMEOUT_MS, {
    method,
    body: sent,
    headers: { [AGENT_HEADER.REQUEST]: header, [AGENT_HEADER.CONTRACT]: contract },
  }).catch((err: unknown) => {
    throw body ? lost() : err;
  });
  const signature = res.headers.get(AGENT_HEADER.ANSWER) ?? '';
  if (!sameSecret(signature, answerSignature(key, n, res.status, res.body))) throw notTheApp(app);
  const said = read(res.body);
  if (res.ok) return { status: res.status, said };
  const { error, code, next } = isAgentError(said) ? said : { error: 'the app failed', code: '' };
  throw new AppError(error, code, exitOf(res.status, code), next);
}
