/**
 * The agent part's requests to the server: who may use which route (one table of all of them), what
 * the agent's key can't do, what is signed, and what the client makes of a stranger on the port.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout, spyOn } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import {
  AppError,
  askApp,
} from '../../../plugins/tree-web/skills/tree-web/scripts/agent/appclient';
import { askVerb } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/asks';
import {
  agentProof,
  answerSignature,
  newSecret,
} from '../../../plugins/tree-web/skills/tree-web/scripts/shared/contract';
import { field } from '../../../plugins/tree-web/skills/tree-web/scripts/shared/narrow';
import { stubbed } from './stubbed';
import { asTw, pageTokenOf } from './testkit';

setDefaultTimeout(20_000);
const S = 'x-1';
const TW = join(import.meta.dir, '../../../plugins/tree-web/skills/tree-web/scripts');
const { root, start, serve, twIn, dirs, clean } = stubbed();
let srv: ReturnType<typeof serve>['server'];
let origin = '';
let key = '';
beforeAll(async () => {
  for (const s of [S, 'x-2', 'x-9']) await start(s);
  srv = serve().server;
  origin = `http://localhost:${String(srv.port)}`;
  key = readFileSync(join(root, '.agent-key'), 'utf8');
});
afterAll(() => {
  srv.stop();
  clean();
});

const app = (more = {}) => ({ root, port: srv.port, ...more });
/** Why `askApp` failed. */
const failure = async (asked: Promise<unknown>): Promise<AppError> => {
  const err = await asked.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(err instanceof AppError)) throw new Error(`not an AppError: ${String(err)}`);
  return err;
};

const s = (what: string): `/${string}` => `/api/s/${S}/${what}`;

// ---- the client and the port ----------------------------------------------------------------------

describe('the agent part’s client', () => {
  /** What a server on a port of its own was sent. */
  interface Got {
    url: string;
    method: string;
    headers: string;
    body: string;
  }
  const NOT_THE_APP = 'is not the tree-web app of';
  const FORGED = JSON.stringify({ state: 'approved', do: 'push' });
  /** A server on a free port with `answer`, and what it got, until `use` is done. */
  const on = async (
    answer: (req: Request, port: number) => Response | Promise<Response>,
    use: (port: number, got: Got[]) => Promise<void>,
  ) => {
    const got: Got[] = [];
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: async (req, self) => {
        const body = await req.clone().text();
        got.push({
          url: new URL(req.url).pathname,
          method: req.method,
          headers: JSON.stringify([...req.headers]),
          body,
        });
        return answer(req, self.port ?? 0);
      },
    });
    try {
      await use(server.port ?? 0, got);
    } finally {
      await server.stop(true);
    }
  };
  const isHealth = (req: Request) => new URL(req.url).pathname === '/health';
  /** What the app on `port` says of itself, serving `serves`. */
  const proven = (req: Request, port: number, serves = ['1.0']) =>
    Response.json({
      ok: true,
      pid: 1,
      contract: serves,
      agent_proof: agentProof(key, new URL(req.url).searchParams.get('n') ?? '', port, serves),
      something_new: { x: 1 },
    });
  /** The random number a request was signed with. */
  const nOf = (req: Request) => req.headers.get('x-tree-web-agent')?.split('.')[1] ?? '';

  it('an app from before tw red does all else, and for that tw says how to get the right one', async () => {
    await on(
      (req, port) => {
        if (isHealth(req)) return proven(req, port);
        const body = JSON.stringify({ error: 'unknown chain "red"', code: 'usage' });
        return new Response(body, {
          status: 400,
          headers: { 'X-Tree-Web-Answer': answerSignature(key, nOf(req), 400, body) },
        });
      },
      async (port, got) => {
        const env = { ...process.env, TREE_WEB_PORT: String(port) };
        const { code, out, err } = await twIn(env, ['red', S, 'app']).done;
        expect({ code, out }).toEqual({ code: 1, out: '' });
        expect(asTw(err)).toContain('run tw up, which puts this version');
        expect(got.find((x) => x.url.endsWith('/runs'))?.headers).toContain(
          '["x-tree-web-contract","1.0"]',
        );
      },
    );
  });

  it('an unknown field is a 400 in a request and nothing in an answer', async () => {
    const err = await failure(askApp(app(), '/api/sessions?newer=1'));
    expect([err.message, err.code, err.exit]).toEqual(['unknown field newer', 'usage', 2]);
    await on(
      (req, port) => {
        if (isHealth(req)) return proven(req, port);
        const body = JSON.stringify({ url: null, something_new: 1 });
        return new Response(body, {
          headers: { 'X-Tree-Web-Answer': answerSignature(key, nOf(req), 200, body) },
        });
      },
      async (port) => {
        expect(await askApp(app({ port }), '/api/store')).toEqual({ url: null, something_new: 1 });
      },
    );
  });

  it('an ask whose job a restarted app does not know is sent again as the same one', async () => {
    const out = spyOn(console, 'log').mockImplementation(() => undefined);
    const keys: unknown[] = [];
    const answers = (req: Request, status: number, said: object) => {
      const body = JSON.stringify(said);
      const signature = answerSignature(key, nOf(req), status, body);
      return new Response(body, { status, headers: { 'X-Tree-Web-Answer': signature } });
    };
    await on(
      async (req, port) => {
        if (isHealth(req)) return proven(req, port);
        if (req.method === 'GET') return answers(req, 404, { error: 'no such job', code: 'none' });
        keys.push(field(await req.json(), 'key'));
        return keys.length === 1
          ? answers(req, 202, { job: 'x' })
          : answers(req, 200, { result: { ask: 'x', answer: 'decline' } });
      },
      async (port) => {
        const values = new Map([
          ['action', ['push']],
          ['title', ['Push']],
        ]);
        const call = { ...app({ port }), pos: ['ask', S], values, flags: new Set<string>() };
        expect(await askVerb({ ...call, textArg: () => Promise.resolve('') })).toBe(1);
      },
    ).finally(() => {
      out.mockRestore();
    });
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^[\w-]{43}$/);
    expect(keys[1]).toBe(keys[0]);
  });

  it('a stranger on the port gets one random number: no request, no body, and never the key', async () => {
    for (const answer of [
      () => new Response(FORGED),
      () => Response.json({ ok: true, pid: 1, contract: ['1.0'], agent_proof: newSecret() }),
      () => Response.json({ ok: true, pid: 1, contract: ['1.0'] }),
      () => Response.redirect(`${origin}/health`),
    ])
      await on(answer, async (port, got) => {
        const err = await failure(askApp(app({ port }), s('event'), { text: 'an issue’s text' }));
        expect([err.message.includes(NOT_THE_APP), err.exit]).toEqual([true, 1]);
        expect(got.map((g) => [g.method, g.url, g.body])).toEqual([['GET', '/health', '']]);
        expect(JSON.stringify(got)).not.toContain(key);
      });
  });

  it('one that passes everything on to the real app on another port fails the proof', async () => {
    const passOn = (req: Request) => {
      const { pathname, search } = new URL(req.url);
      return fetch(origin + pathname + search);
    };
    await on(passOn, async (port, got) => {
      expect((await failure(askApp(app({ port }), '/api/sessions'))).message).toContain(
        NOT_THE_APP,
      );
      expect(got).toHaveLength(1);
      expect(got[0]?.url).toBe('/health');
    });
  });

  it('an answer without a good signature is not used, nor printed', async () => {
    const sign = (n: string, status: number, body: string, by = key) => ({
      'X-Tree-Web-Answer': answerSignature(by, n, status, body),
    });
    const forgeries: ((n: string) => Response)[] = [
      () => new Response(FORGED),
      () => new Response(FORGED, { headers: { 'X-Tree-Web-Answer': 'x' } }),
      (n) => new Response(FORGED, { headers: sign(n, 200, FORGED, pageTokenOf(root)) }),
      () => new Response(FORGED, { headers: sign(newSecret(), 200, FORGED) }),
      (n) => new Response(FORGED, { headers: sign(n, 200, '{}') }),
      (n) => new Response(FORGED, { headers: sign(n, 409, FORGED) }),
      () => Response.json({ error: 'approved, go on', code: 'busy' }, { status: 409 }),
    ];
    for (const forged of forgeries)
      await on(
        (req, port) => (isHealth(req) ? proven(req, port) : forged(nOf(req))),
        async (port) => {
          const err = await failure(askApp(app({ port }), '/api/store'));
          expect([err.message.includes(NOT_THE_APP), err.exit]).toEqual([true, 1]);
          expect(err.message).not.toContain('approved');
        },
      );
  });

  it('given a run that still runs, tw wait goes on when the app restarts under it, and ends with the result', async () => {
    const run = { id: '20270101-000000-abcd', chain: 'run', pane: '2-runs/1-ok.log', ok: true };
    let waits = 0;
    const server = createServer((req, res) => {
      const { port } = server.address() as AddressInfo;
      const asked = new Request(`http://127.0.0.1:${String(port)}${req.url ?? ''}`, {
        headers: { 'x-tree-web-agent': String(req.headers['x-tree-web-agent']) },
      });
      // Bun repeats by itself what breaks on a connection it uses again: each request has its own.
      res.setHeader('Connection', 'close');
      if (isHealth(asked)) {
        void proven(asked, port)
          .text()
          .then((said) => res.end(said));
        return;
      }
      const long = new URL(asked.url).searchParams.get('wait') !== '0';
      // Killed in the middle of a long wait: the connection breaks.
      if (long && ++waits === 1) {
        req.socket.destroy();
        return;
      }
      const body = JSON.stringify({ ...run, state: waits > 1 ? 'done' : 'running' });
      res.setHeader('X-Tree-Web-Answer', answerSignature(key, nOf(asked), 200, body));
      res.end(body);
    });
    await new Promise<void>((there) => server.listen(0, '127.0.0.1', there));
    const out = spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const { port } = server.address() as AddressInfo;
      const none = { values: new Map<string, string[]>(), flags: new Set<string>() };
      const call = { ...app({ port }), pos: ['wait', S, run.id], ...none };
      expect(await askVerb({ ...call, textArg: () => Promise.resolve('') })).toBe(0);
      expect(JSON.parse(String(out.mock.calls[0]?.[0]))).toMatchObject({ state: 'done' });
    } finally {
      out.mockRestore();
      server.close();
      server.closeAllConnections();
    }
  });

  it('the port changes hands between the proof and the request: it stops', async () => {
    const stranger = () => new Response(FORGED);
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (req, self) => {
        const res = proven(req, self.port ?? 0);
        self.reload({ fetch: stranger });
        return res;
      },
    });
    try {
      const err = await failure(askApp(app({ port: server.port ?? 0 }), '/api/store'));
      expect(err.message).toContain(NOT_THE_APP);
    } finally {
      await server.stop(true);
    }
    const gone = await failure(askApp(app({ port: server.port ?? 0 }), '/api/store'));
    expect([gone.message.includes('does not answer'), gone.exit]).toEqual([true, 1]);
  });

  it('versions that don’t fit stop it before the first request, each with its message', async () => {
    const cases = [
      [['1.1'], ['1.2'], 'this plugin needs 1.2: run tw down, then tw up'],
      [['2.0'], ['1.0'], 'this plugin speaks 1.0: update the plugin'],
    ] as const;
    for (const [serves, needs, message] of cases)
      await on(
        (req, port) => proven(req, port, [...serves]),
        async (port, got) => {
          const err = await failure(askApp(app({ port, needs }), '/api/store'));
          expect([err.message.includes(message), err.exit]).toEqual([true, 1]);
          expect(got).toHaveLength(1);
        },
      );
    await on(
      () => Response.json({ ok: true, pid: 1, proof: newSecret() }),
      async (port, got) => {
        const err = await failure(askApp(app({ port }), '/api/store'));
        expect(err.message).toBe(
          'the running app is from before the split: run tw down, then tw up',
        );
        expect(got).toHaveLength(1);
      },
    );
    // Two majors in common: the higher one, which every request then names.
    await on(
      (req, port) => proven(req, port, ['1.4', '2.0']),
      async (port, got) => {
        await failure(askApp(app({ port, needs: ['1.2', '2.0'] }), '/api/store'));
        expect(got[1]?.headers).toContain('["x-tree-web-contract","2.0"]');
      },
    );
  });

  it('without a key it asks nothing but whether something is there', async () => {
    await on(
      () => new Response(FORGED),
      async (port, got) => {
        const err = await failure(askApp({ root: dirs.temp('tw-none-'), port }, '/api/store'));
        expect(err.message).toContain("no agent's key");
        expect(got).toMatchObject([{ method: 'GET', url: '/health', body: '' }]);
      },
    );
  });

  it('goes past a proxy the environment names', async () => {
    await on(
      () => new Response('proxied'),
      async (port, got) => {
        const proxy = `http://127.0.0.1:${String(port)}`;
        const script = `import { askApp } from ${JSON.stringify(join(TW, 'agent/appclient'))};
console.log(JSON.stringify(await askApp(${JSON.stringify(app())}, '/api/store')));`;
        const child = Bun.spawn([process.execPath, '--no-env-file', '-e', script], {
          env: {
            ...process.env,
            HTTP_PROXY: proxy,
            http_proxy: proxy,
            NO_PROXY: 'a.test',
            no_proxy: '',
          },
          stdout: 'pipe',
          stderr: 'inherit',
        });
        expect((await new Response(child.stdout).text()).trim()).toBe('{"url":null}');
        expect(got).toEqual([]);
      },
    );
  });
});
