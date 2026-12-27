import { afterAll, afterEach, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  hostOf,
  pickHost,
  remoteWeb,
} from '../../../plugins/tree-web/skills/tree-web/scripts/host';
import {
  ambiguousRefs,
  codeUrl,
  kindOf,
  numberIn,
  projectOf,
  repoOfRef,
  repoUrl,
  type OnHost,
} from '../../../plugins/tree-web/skills/tree-web/scripts/links';
import { newSession } from '../../../plugins/tree-web/skills/tree-web/scripts/tw';
import { stubbed } from './stubbed';
import { git, write } from './testkit';

/** links.ts (every address) and host.ts (GitHub's and GitLab's reads), on stub `gh` and `glab`. */

setDefaultTimeout(20_000);
const { dirs, root, clean } = stubbed();
const realFetch = globalThis.fetch;
const env = { gh: process.env.TREE_WEB_GH, glab: process.env.TREE_WEB_GLAB };
afterEach(() => {
  globalThis.fetch = realFetch;
  process.env.TREE_WEB_GLAB = env.glab;
});
afterAll(() => {
  if (env.gh === undefined) Reflect.deleteProperty(process.env, 'TREE_WEB_GH');
  clean();
});

const HUB = { web: 'https://github.com/acme/shop' };
const LAB = { web: 'https://gitlab.example.com/g/shop' };
const OWN = { web: 'https://git.example.com/acme/shop', host: 'github' as const };

/** A stand-in for `gh` or `glab`: `cases` is sh, by `$2` (the endpoint); each call is logged. */
function tool(name: 'TREE_WEB_GH' | 'TREE_WEB_GLAB', cases: string): () => string {
  const dir = dirs.temp('tw-host-');
  const bin = join(dir, 'tool');
  writeFileSync(bin, `#!/bin/sh\necho "$*" >> "${dir}/calls"\ncase "$2" in\n${cases}\nesac\n`);
  chmodSync(bin, 0o755);
  process.env[name] = bin;
  return () => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8') : '');
}
const said = (value: unknown) => `printf '%s' '${JSON.stringify(value)}' ;;`;

describe('addresses', () => {
  const sha = '4f1c2ab';
  const TABLE: [OnHost, 'issue' | 'request' | 'commit', string | number, string][] = [
    [LAB, 'issue', 21, '/-/issues/21'],
    [LAB, 'request', 14, '/-/merge_requests/14'],
    [LAB, 'commit', sha, '/-/commit/4f1c2ab'],
    [HUB, 'issue', 21, '/issues/21'],
    [HUB, 'request', 14, '/pull/14'],
    [HUB, 'commit', sha, '/commit/4f1c2ab'],
    [OWN, 'request', 14, '/pull/14'],
  ];
  it('each kind, as each host writes it', () => {
    for (const [repo, kind, ref, path] of TABLE) {
      expect(repoUrl(repo, kind, ref)).toBe(`${repo.web}${path}`);
      if (kind !== 'commit') expect(numberIn(repo, kind, `${repo.web}${path}`)).toBe(Number(ref));
    }
  });

  it('code, with its lines as each host reads them', () => {
    expect(codeUrl(LAB, sha, 'src/a b.ts', '4-9')).toBe(
      `${LAB.web}/-/blob/4f1c2ab/src/a%20b.ts#L4-9`,
    );
    expect(codeUrl(HUB, sha, 'src/a.ts', '4-9')).toBe(`${HUB.web}/blob/4f1c2ab/src/a.ts#L4-L9`);
    expect(codeUrl(HUB, sha, 'src/a.ts')).toBe(`${HUB.web}/blob/4f1c2ab/src/a.ts`);
  });

  it('a request of another project, another kind or with more after it is none of the repo', () => {
    for (const url of [
      'https://github.com/acme/other/pull/14',
      `${HUB.web}/issues/14`,
      `${HUB.web}/pull/14/files`,
      `${HUB.web}/pull/0`,
    ])
      expect(numberIn(HUB, 'request', url)).toBeNull();
    expect(projectOf(`${HUB.web}/issues/3`)).toBe(HUB.web);
    expect(projectOf(`${LAB.web}/-/issues/3`)).toBe(LAB.web);
  });

  it('a bare ref names a repo only when one has it, and is never guessed', () => {
    const repos = [{ name: 'backend' }, { name: 'frontend' }];
    const s = { repos, issue: { repo: 'backend', iid: 21 } };
    expect(repoOfRef({ repos: [{ name: 'app' }] }, '!', 14)).toBe('app');
    expect(repoOfRef(s, '#', 21)).toBe('backend');
    expect(repoOfRef(s, '#', 22)).toBeNull();
    expect(repoOfRef(s, '!', 21)).toBeNull(); // the issue's number, not a request's
    const requests = [{ repo: 'frontend', n: 14 }];
    expect(repoOfRef({ ...s, requests }, '!', 14)).toBe('frontend');
    expect(
      repoOfRef({ ...s, requests: [...requests, { repo: 'backend', n: 14 }] }, '!', 14),
    ).toBeNull();
    expect(ambiguousRefs(s, 'See #21, !14 and backend!14, not `!15`.')).toEqual([
      '!14 is ambiguous, so it is no link: write backend!14 or frontend!14',
    ]);
  });
});

describe('which host', () => {
  it('reads the project from a remote, an ssh alias of a public host too', () => {
    const alias = (name: string) => (name === 'github.com-work' ? 'ssh.github.com' : name);
    expect(remoteWeb('git@github.com-work:acme/shop.git', alias)).toBe(HUB.web);
    expect(remoteWeb('git@github.com:acme/shop.git', alias)).toBe(HUB.web);
    expect(remoteWeb('ssh://git@git.example.com:22/acme/shop', alias)).toBe(OWN.web);
  });

  it('by its name, the setting, or the one tool signed in there; else it says what to set', () => {
    tool('TREE_WEB_GH', `token) case "$*" in *hub.corp*) echo x ;; *) exit 1 ;; esac ;;`);
    tool('TREE_WEB_GLAB', `get) case "$*" in *lab.corp*) echo x ;; esac ;;`);
    expect(pickHost(HUB.web)).toBe('github');
    expect(pickHost(LAB.web)).toBe('gitlab');
    expect(pickHost('https://acme.ghe.com/a/b')).toBe('github');
    expect(pickHost('https://hub.corp/a/b')).toBe('github');
    expect(pickHost('https://lab.corp/a/b')).toBe('gitlab');
    expect(pickHost('https://lab.corp/a/b', { 'lab.corp': 'github' })).toBe('github');
    expect(() => pickHost('https://git.corp/a/b')).toThrow('tw config set hosts.git.corp github');
    expect(kindOf({ web: 'https://git.corp/a/b' })).toBe('gitlab'); // a session from before
  });
});

describe('GitHub', () => {
  const ID = '25addea2-357a-42c0-a1c8-fba0163382cc';
  const SIGNED = `https://private-user-images.githubusercontent.com/1/2-${ID}.png?jwt=a`;
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64',
  );
  const at = '2026-11-20T03:04:05Z';
  const issue = {
    title: 'Totals are wrong',
    body: `Look:\n<img width="9" alt="the [table]" src="https://github.com/user-attachments/assets/${ID}" />\n![x](https://evil.example/a.png)`,
    body_html: `<p><img src="${SIGNED}&amp;b=1"><img src="https://evil.example/${ID}.png"></p>`,
    html_url: `${HUB.web}/issues/7`,
    state: 'open',
    created_at: at,
    user: { login: 'qa' },
    labels: [{ name: 'bug' }],
  };
  const comment = (n: number) => ({
    body: `c${String(n)}`,
    html_url: `${HUB.web}/issues/7#issuecomment-${String(n)}`,
    created_at: `2026-11-21T00:00:00.${String(n).padStart(3, '0')}Z`,
    user: null,
  });
  const page1 = JSON.stringify(Array.from({ length: 100 }, (_, i) => comment(i)));

  it('collects an issue, all its comments and its images, asking only GitHub’s own store', async () => {
    const calls = tool(
      'TREE_WEB_GH',
      `*page=2*) ${said([comment(100)])}\n*/comments*) printf '%s' '${page1}' ;;\n*) ${said(issue)}`,
    );
    const asked: string[] = [];
    globalThis.fetch = Object.assign(
      (url: string | URL | globalThis.Request) => {
        asked.push(String(url instanceof Request ? url.url : url));
        return Promise.resolve(new Response(PNG));
      },
      { preconnect: realFetch.preconnect },
    );
    const repo = dirs.temp('tw-hub-');
    write(repo, { 'a.ts': 'x\n' });
    git(repo, 'init', '-q');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'first');
    git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git');
    const run = await newSession(root, 'hub', {
      issue: 'shop#7',
      repos: [{ name: 'shop', path: repo, ref: 'HEAD' }],
      steps: {},
    });
    expect(run.steps.filter((x) => !x.ok)).toEqual([]);
    expect(run.output).toMatchObject({ notes: 101, assets: { saved: 1, failed: [] } });
    expect(asked).toEqual([`${SIGNED}&b=1`]);
    const pane = readFileSync(join(root, 'hub/0-issue/1-issue.md'), 'utf8');
    expect(pane).toMatch(/!\[the table\]\(\/api\/s\/hub\/asset\/[a-z2-7]{52}\.png\)/);
    expect(pane).toContain('c100');
    expect(pane).toContain('**@?**'); // a deleted account
    expect(JSON.parse(readFileSync(join(root, 'hub/session.json'), 'utf8'))).toMatchObject({
      issue: { url: `${HUB.web}/issues/7` },
      repos: [{ web: HUB.web }],
    });
    expect(calls()).toContain('api repos/acme/shop/issues/7 --hostname github.com');
  });

  it('gives an image up past the size limit, and one with no signed address', async () => {
    tool('TREE_WEB_GH', `*) ${said(issue)}`);
    const host = hostOf(HUB);
    const [unread] = host.images(issue.body);
    await expect(unread?.bytes()).rejects.toThrow('GitHub gave no address');
    await host.issue(7);
    const big = new Response(new Uint8Array(10 * 1024 * 1024 + 1));
    globalThis.fetch = Object.assign(() => Promise.resolve(big), {
      preconnect: realFetch.preconnect,
    });
    await expect(host.images(issue.body)[0]?.bytes()).rejects.toThrow('over 10 MB');
  });

  it('says which login is active when it can’t see the repo, and the others', async () => {
    tool(
      'TREE_WEB_GH',
      `status) printf 'github.com\\n  ✓ Logged in to github.com account me-work (keyring)\\n  - Active account: false\\n  ✓ Logged in to github.com account me (keyring)\\n  - Active account: true\\n' ;;
*) echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;;`,
    );
    await expect(hostOf(HUB).issue(7)).rejects.toThrow(
      "The login in use can't see acme/shop: gh uses the login me on github.com; also logged in: me-work (gh auth switch --hostname github.com --user me-work)",
    );
  });

  it('a missing issue in a repo it can see is only that, and a pull request is no issue', async () => {
    tool(
      'TREE_WEB_GH',
      `*/issues/8) ${said({ ...issue, pull_request: {} })}\n*/issues/*) echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;;\n*) echo '{}' ;;`,
    );
    await expect(hostOf(HUB).issue(9)).rejects.toThrow(/^GitHub repos\/.*Not Found \(HTTP 404\)$/);
    await expect(hostOf(HUB).issue(8)).rejects.toThrow('acme/shop#8 is a pull request');
  });
});

it('a request’s state, on both hosts', async () => {
  const hub = { number: 4, html_url: `${HUB.web}/pull/4`, title: 'T', body: null, state: 'closed' };
  const lab = { iid: 4, web_url: `${LAB.web}/-/merge_requests/4`, title: 'T', description: '' };
  const read = async (more: object, on: object) => {
    tool('TREE_WEB_GH', `*) ${said({ ...hub, ...more })}`);
    tool('TREE_WEB_GLAB', `*) ${said({ ...lab, ...on })}`);
    return Promise.all([hostOf(HUB).request(4), hostOf(LAB).request(4)]);
  };
  const merged = { merged_at: '2026-11-20T03:04:05Z', merge_commit_sha: 'abc' };
  for (const r of await read(merged, { state: 'merged', merge_commit_sha: 'abc' }))
    expect(r).toMatchObject({ n: 4, state: 'merged', merged: 'abc' });
  // GitHub fills merge_commit_sha before the merge too: that is no merge.
  for (const r of await read({ state: 'open', merge_commit_sha: 'abc' }, { state: 'opened' })) {
    expect(r.state).toBe('open');
    expect(r.merged).toBeUndefined();
  }
  for (const r of await read({}, { state: 'closed' })) expect(r.state).toBe('closed');
  // A fast-forward has no merge commit: the branch's own.
  const [, ff] = await read({}, { state: 'merged', merge_commit_sha: null, sha: 'tip' });
  expect(ff.merged).toBe('tip');
});

it('all of GitLab’s notes are read, page by page', async () => {
  const note = (id: number) => ({ id, body: 'n', system: id === 0, created_at: `t${String(id)}` });
  const first = Array.from({ length: 100 }, (_, i) => note(i));
  tool('TREE_WEB_GLAB', `*page=2*) ${said([note(100)])}\n*) ${said(first)}`);
  const notes = await hostOf(LAB).comments({ kind: 'issue', n: 7 });
  expect(notes).toHaveLength(100); // 101, without the system's
  expect(notes.at(-1)?.url).toBe(`${LAB.web}/-/issues/7#note_99`);
});
