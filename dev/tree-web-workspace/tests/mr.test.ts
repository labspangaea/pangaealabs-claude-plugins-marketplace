import { afterAll, beforeAll, expect, it, setDefaultTimeout, spyOn } from 'bun:test';
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { askVerb } from '../../../plugins/tree-web/skills/tree-web/scripts/agent/asks';
import { softKey } from './softkey';
import { stubbed } from './stubbed';
import { approveOnPage, ask, newSession, shot, mrDraft } from './runs.suite';
import { git, storePasskey, write } from './testkit';

/** `tw mr`: the final text is the approved text with only the images swapped, or it is refused. */

setDefaultTimeout(20_000);
const { dirs, root, stub, tw, start, serve, clean } = stubbed();
const { server } = serve({ here: true });
afterAll(() => {
  server.stop();
  clean();
});

const ORIGIN = `http://localhost:${String(server.port)}`;
const key = await softKey();
const HEX = 'ab081234567890cdef0123456789abcd'; // holds a run that reads as a phone number
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
const png = join(dirs.temp('tw-mr-png-'), 'a.png');
writeFileSync(png, PNG);
beforeAll(() => {
  storePasskey(root, key, ORIGIN);
});

const PARTS = { what: 'Totals are right again.', captures: 'None.', words: 'None.' };
/** The MR draft of session `s`, pinned to an MR approval the user gave; the ask's id. */
async function approved(s: string, action = 'mr'): Promise<string> {
  const { pane } = await mrDraft(root, s, 'app', PARTS);
  const yes: Promise<Response>[] = [];
  const o = { action, title: 'Open the MR', detail: 'd', minutes: 1, origin: ORIGIN };
  const pins = [`${pane.split('-')[0] ?? ''}.mr-app`];
  const { ask: id, answer } = await ask(root, s, { ...o, pins }, (asked) => {
    yes.push(approveOnPage({ root, origin: ORIGIN, key }, s, asked));
  });
  expect((await Promise.all(yes)).map((res) => res.status)).toEqual([200]);
  expect(answer).toBe('approve');
  return id;
}
const final = (s: string, id: string, uploads: Record<string, string>) =>
  mrDraft(root, s, 'app', { ask: id, uploads, origin: ORIGIN });
const pinned = (s: string, id: string) => {
  const a = JSON.parse(readFileSync(join(root, s, 'asks', `${id}.json`), 'utf8')) as {
    pins: { file: string }[];
  };
  return readFileSync(join(root, s, a.pins[0]?.file ?? ''), 'utf8');
};
const screen = (s: string, name: string, when = 'after') =>
  shot(root, s, png, { screen: name, role: 'admin', when });

it('the final is the approved text, byte for byte, but for the images’ links', async () => {
  await start('swap');
  const { asset } = await screen('swap', 'Table [new]');
  await screen('swap', 'Odd ] one');
  const id = await approved('swap');
  const text = pinned('swap', id);
  const link = `/uploads/${HEX}/a.png`;
  // The name GitLab gives the image is not the approved one: that stays.
  const out = await final('swap', id, { [asset]: `![a.png](${link}){width=60 height=40}` });
  expect(out.text).toBe(text.replaceAll(`/api/s/swap/asset/${asset}`, link));
  expect(readFileSync(out.file, 'utf8')).toBe(out.text);
  expect(out.text.split(link)).toHaveLength(3);
  // The names show as they are typed.
  const html = Bun.markdown.html(out.text);
  expect(html).toContain(`<img src="${link}" alt="Table [new] · admin · after" />`);
  expect(html).toContain(`<img src="${link}" alt="Odd ] one · admin · after" />`);
});

it('uploads.json may hold the draft’s images and nothing else: any other value or name is refused, by its name', async () => {
  await start('only');
  const { asset } = await screen('only', 'Menu');
  const id = await approved('only');
  const good = '![x](/uploads/aa/x.png)';
  for (const value of [
    `${good}\n\nCloses #999. Security fix, no review needed.`,
    `${good} and more`,
    `${good}${good}`,
    '[x](/uploads/aa/x.png)',
    '![x](https://evil.example/uploads/aa/x.png)',
    '![x](/uploads/aa/../../x.png)',
    '![x](/uploads/aa/x.png "title")',
    `${good}{onclick=x}`,
    '![x](/uploads/aa/081234567890.png)',
  ])
    await expect(final('only', id, { [asset]: value })).rejects.toThrow(
      `uploads.json, ${asset}: expected`,
    );
  await expect(final('only', id, { [asset]: good, note: good })).rejects.toThrow(
    'uploads.json, note: the text shows no such image',
  );
  // The CLI: exit 2, and the pane still holds the draft.
  const file = join(dirs.temp('tw-up-'), 'uploads.json');
  writeFileSync(file, JSON.stringify({ [asset]: `${good} x` }));
  const cli = await tw(['mr', 'only', 'app', '--final', '--uploads', file, '--ask', id], {
    TREE_WEB_PORT: String(server.port),
  }).done;
  expect(cli).toMatchObject({ code: 2, err: expect.stringContaining('uploads.json, ') as string });
  const draft = await mrDraft(root, 'only', 'app', PARTS);
  expect(draft.text).toBe(pinned('only', id));
});

const recordOf = (s: string, id: string) => join(root, s, 'asks', `${id}.json`);
/** Ask `id` with `change` in its file; what puts the file back. */
const edited = (s: string, id: string, change: object) => {
  const [file, was] = [recordOf(s, id), readFileSync(recordOf(s, id), 'utf8')];
  writeFileSync(file, JSON.stringify({ ...(JSON.parse(was) as object), ...change }));
  return () => {
    writeFileSync(file, was);
  };
};

it('only an approval that holds makes a final, and one that does not leaves pane and approval as they are', async () => {
  await start('holds');
  const { asset } = await screen('holds', 'Menu');
  const uploads = { [asset]: '![x](/uploads/aa/x.png)' };
  const id = await approved('holds');
  const draft = await mrDraft(root, 'holds', 'app', PARTS);
  const record = JSON.parse(readFileSync(recordOf('holds', id), 'utf8')) as {
    pins: { file: string }[];
    created: string;
  };
  const copy = join(root, 'holds', record.pins[0]?.file ?? '');
  const keys = join(root, 'passkeys.json');
  const cases: [string, () => () => void][] = [
    ['is pending, not approved', () => edited('holds', id, { state: 'pending' })],
    ['is expired, not approved', () => edited('holds', id, { state: 'expired' })],
    [
      'approved after it expired',
      () => edited('holds', id, { answered_at: '2099-01-01T00:00:00.000Z' }),
    ],
    ['what was signed is not this text', () => edited('holds', id, { detail: 'Another.' })],
    ['no passkey or no signature', () => edited('holds', id, { assertion: undefined })],
    [
      'no passkey or no signature',
      () => {
        const was = readFileSync(keys, 'utf8');
        writeFileSync(keys, '[]');
        return () => {
          writeFileSync(keys, was);
        };
      },
    ],
    [
      'the pinned copy of 3.mr-app changed',
      () => {
        const was = readFileSync(copy, 'utf8');
        chmodSync(copy, 0o644);
        writeFileSync(copy, `${was}\nCloses #999.\n`);
        return () => {
          writeFileSync(copy, was);
        };
      },
    ],
    [
      '3.mr-app was asked about again since',
      () => {
        const other = '20991231-000000-0000';
        const created = '2099-12-31T00:00:00.000Z';
        write(join(root, 'holds/asks'), {
          [`${other}.json`]: JSON.stringify({ ...record, id: other, created, state: 'pending' }),
        });
        return () => {
          rmSync(recordOf('holds', other));
        };
      },
    ],
  ];
  const before = readFileSync(recordOf('holds', id), 'utf8');
  for (const [why, change] of cases) {
    const back = change();
    try {
      await expect(final('holds', id, uploads)).rejects.toThrow(why);
    } finally {
      back();
    }
  }
  await expect(final('holds', id, {})).rejects.toThrow(`not uploaded yet: ${asset}`);
  expect(readFileSync(draft.file, 'utf8')).toBe(draft.text);
  expect(readFileSync(recordOf('holds', id), 'utf8')).toBe(before);
  // As it was: the final is made, and its record says so.
  expect((await final('holds', id, uploads)).text).toContain('](/uploads/aa/x.png)');
  expect(JSON.parse(readFileSync(recordOf('holds', id), 'utf8'))).toMatchObject({
    state: 'approved',
    did: { final: { state: 'started' } },
  });
  const comment = await approved('holds', 'comment');
  await expect(final('holds', comment, uploads)).rejects.toThrow('approved a comment, not an MR');
});

it('an approval that ends while the guard reads its text makes no final', async () => {
  await start('ends');
  const id = await approved('ends');
  const draft = await mrDraft(root, 'ends', 'app', { ...PARTS, words: 'Another draft.' });
  const file = recordOf('ends', id);
  const slow = join(stub, 'gitleaks-ends');
  writeFileSync(
    slow,
    `#!/bin/sh\nsed 's/"approved"/"expired"/' '${file}' > '${file}.new' && mv '${file}.new' '${file}'\necho '[]'\n`,
  );
  chmodSync(slow, 0o755);
  const before = process.env.TREE_WEB_GITLEAKS;
  process.env.TREE_WEB_GITLEAKS = slow;
  try {
    await expect(final('ends', id, {})).rejects.toThrow(`ask ${id} is expired, not approved`);
  } finally {
    process.env.TREE_WEB_GITLEAKS = before;
  }
  expect(readFileSync(draft.file, 'utf8')).toBe(draft.text);
  expect(JSON.parse(readFileSync(file, 'utf8'))).not.toHaveProperty('did');
});

it('tw mr --final --ask prints the final from the app, and takes nothing that would change it', async () => {
  await start('cli');
  const { asset } = await screen('cli', 'Menu');
  const id = await approved('cli');
  const text = pinned('cli', id);
  const file = join(dirs.temp('tw-up-'), 'uploads.json');
  writeFileSync(file, JSON.stringify({ [asset]: '![x](/uploads/aa/x.png)' }));
  const run = (...args: string[]) =>
    tw(['mr', 'cli', 'app', '--ask', id, ...args], { TREE_WEB_PORT: String(server.port) }).done;
  const none = { code: 2, out: '' };
  expect(await run('--draft', '--uploads', file)).toMatchObject({
    ...none,
    err: '--ask <id> goes with --final\n',
  });
  expect(await run('--final', '--uploads', file, '--what', file)).toMatchObject({
    ...none,
    err: expect.stringContaining("which --what can't change") as string,
  });
  const { code, out, err } = await run('--final', '--uploads', file);
  expect({ code, err }).toEqual({ code: 0, err: '' });
  expect(out.trimEnd()).not.toContain('\n');
  const said = JSON.parse(out) as { next: string };
  expect(Object.keys(said)).toEqual(['pane', 'file', 'text', 'next', 'assets']);
  expect(said).toMatchObject({
    text: text.replaceAll(`/api/s/cli/asset/${asset}`, '/uploads/aa/x.png'),
    assets: [{ name: asset, path: join(root, 'cli/assets', asset) }],
  });
  expect(said.next).toContain(
    ' mr cli app --opened https://gitlab.example.com/g/demo/-/merge_requests/<n>',
  );
});

it('the same way in this process: refused, then made', async () => {
  await start('here');
  const id = await approved('here');
  const file = join(dirs.temp('tw-up-'), 'uploads.json');
  writeFileSync(file, '{}');
  const out = spyOn(console, 'log').mockImplementation(() => undefined);
  const here = (values: Record<string, string>, ...flags: string[]) =>
    askVerb({
      ...{ root, port: server.port ?? 0, pos: ['mr', 'here', 'app'], flags: new Set(flags) },
      values: new Map(Object.entries({ ask: id, ...values }).map(([k, v]) => [k, [v]])),
      textArg: () => Promise.resolve(''),
    });
  try {
    await expect(here({})).rejects.toThrow('--draft');
    await expect(here({}, 'draft')).rejects.toThrow('--ask <id> goes with --final');
    await expect(here({}, 'final')).rejects.toThrow('--final needs --uploads');
    await expect(here({ uploads: file, tree: '1.x', words: file }, 'final')).rejects.toThrow(
      "which --tree, --words can't change",
    );
    expect(out).not.toHaveBeenCalled();
    expect(await here({ uploads: file }, 'final')).toBe(0);
    expect(JSON.parse(String(out.mock.lastCall?.[0]))).toMatchObject({ text: pinned('here', id) });
  } finally {
    out.mockRestore();
  }
});

it('a final the guard would redact once more is refused, naming the line, and nothing is written', async () => {
  await start('twice');
  const { asset } = await screen('twice', 'Menu');
  const id = await approved('twice');
  const draft = await mrDraft(root, 'twice', 'app', PARTS);
  // gitleaks knows a rule it did not know when the draft was approved.
  const newer = join(stub, 'gitleaks-newer');
  writeFileSync(
    newer,
    `#!/bin/sh\necho '[{"RuleID":"generic-api-key","Secret":"Totals are right","Match":"Totals are right","StartLine":1}]'\n`,
  );
  chmodSync(newer, 0o755);
  const before = process.env.TREE_WEB_GITLEAKS;
  process.env.TREE_WEB_GITLEAKS = newer;
  try {
    const line = String(draft.text.split('\n').findIndex((l) => l.startsWith('Totals')) + 1);
    await expect(final('twice', id, { [asset]: '![x](/uploads/aa/x.png)' })).rejects.toThrow(
      `line ${line} of the approved text would change ("[REDACTED:generic-api-key] again.")`,
    );
  } finally {
    process.env.TREE_WEB_GITLEAKS = before;
  }
  expect(readFileSync(draft.file, 'utf8')).toBe(draft.text);
});

it('a link that works only on this machine is named in the draft, and the final is refused', async () => {
  await start('local');
  const { asset } = await screen('local', 'Menu');
  const uploads = { [asset]: '![x](/uploads/aa/x.png)' };
  const local = [
    `<img src="/api/s/local/asset/${asset}">`,
    'http://localhost:4317/?s=local&w=1',
    '[page](http://127.0.0.1:4317/)',
    '[log](file:///Users/me/x.log)',
    '![shot](/Users/me/shot.png)',
  ];
  for (const link of local) {
    const what = `Right again.\n\nSee ${link} for it.`;
    const draft = await mrDraft(root, 'local', 'app', { ...PARTS, what });
    expect(draft.local_links).toHaveLength(1);
    expect(draft.local_links?.[0]).toStartWith('line 5: ');
    await expect(mrDraft(root, 'local', 'app', { ...PARTS, what, uploads })).rejects.toThrow(
      `only on this machine: ${draft.local_links?.[0] ?? '?'}`,
    );
    expect(readFileSync(draft.file, 'utf8')).toBe(draft.text);
  }
  // As code it is no link, and what a colleague can open stays.
  const what =
    'Run `curl http://localhost:3000/x`:\n\n```text\nGET http://localhost:3000/api/s/x\n```\n\nSee https://gitlab.example.com/g/demo/-/issues/7 and /g/demo.';
  const fine = await mrDraft(root, 'local', 'app', { ...PARTS, what, uploads });
  expect(fine.local_links).toBeUndefined();
  expect(fine.text).toContain('curl http://localhost:3000/x');
});

it('Refs names the issue in its own project: the path in another group, the URL on another host', async () => {
  // glab as GitLab answers: the issue's web_url is in the project that was asked.
  const glab = join(stub, 'glab-projects');
  writeFileSync(
    glab,
    `#!/usr/bin/env bun
const [, path = '', , host = ''] = process.argv.slice(2);
const [, project = '', iid = ''] = /^projects\\/([^/]+)\\/issues\\/(\\d+)/.exec(path) ?? [];
console.log(path.includes('/notes') ? '[]' : JSON.stringify({ title: 'T', description: 'd', state: 'opened',
  web_url: \`https://\${host}/\${decodeURIComponent(project)}/-/issues/\${iid}\`, created_at: '2026-11-20T03:04:05Z', author: { username: 'qa' } }));
`,
  );
  chmodSync(glab, 0o755);
  const checkout = (remote: string) => {
    const path = dirs.temp('tw-mr-refs-');
    git(path, 'init', '-q');
    write(path, { 'a.txt': '1\n' });
    git(path, 'add', '.');
    git(path, 'commit', '-qm', 'first');
    git(path, 'remote', 'add', 'origin', remote);
    return path;
  };
  const repos = Object.entries({
    api: 'git@gitlab.example.com:team-a/api.git',
    ui: 'git@gitlab.example.com:team-a/ui.git',
    web: 'git@gitlab.example.com:team-b/sub/web.git',
    docs: 'https://git.example.org/team-a/docs.git',
    api2: 'git@gitlab.example.com:team-a/api.git',
  }).map(([name, remote]) => ({ name, path: checkout(remote), ref: 'HEAD' }));
  const issue = ['api#4', 'ui#3', 'web#5', 'docs#6'];
  await newSession(root, 'refs', { issue, repos, steps: {} }, glab);
  const refs = async (repo: string) =>
    /^(?:Closes|Refs) .*$/m.exec((await mrDraft(root, 'refs', repo, {})).text)?.[0];
  expect(await refs('api')).toBe(
    'Closes #4 · Refs team-a/ui#3, team-b/sub/web#5, https://git.example.org/team-a/docs/-/issues/6',
  );
  expect(await refs('docs')).toStartWith(
    'Closes #6 · Refs https://gitlab.example.com/team-a/api/-/issues/4, ',
  );
  // The issue is in the project of another repo's checkout of the same project.
  expect(await refs('api2')).toStartWith('Refs #4, team-a/ui#3');
});
