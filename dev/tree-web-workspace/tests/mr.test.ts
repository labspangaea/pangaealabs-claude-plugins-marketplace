import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ask,
  mrDraft,
  newSession,
  shot,
  signedText,
} from '../../../plugins/tree-web/skills/tree-web/scripts/tw';
import { softKey } from './softkey';
import { stubbed } from './stubbed';
import { git, storePasskey, write } from './testkit';

/** `tw mr`: the final text is the approved text with only the images swapped, or it is refused. */

setDefaultTimeout(20_000);
const { dirs, root, stub, tw, start, clean } = stubbed();
afterAll(clean);

const ORIGIN = 'http://localhost:0';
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
async function approved(s: string): Promise<string> {
  const { pane } = await mrDraft(root, s, 'app', PARTS);
  const signed: Promise<void>[] = [];
  const o = { action: 'mr', title: 'Open the MR', detail: 'd', minutes: 1, origin: ORIGIN };
  const pins = [`${pane.split('-')[0] ?? ''}.mr-app`];
  const { ask: id, answer } = await ask(root, s, { ...o, pins }, (asked) => {
    const file = join(root, s, 'asks', `${asked}.json`);
    const a = JSON.parse(readFileSync(file, 'utf8')) as Parameters<typeof signedText>[2];
    signed.push(
      key.sign(signedText(s, asked, a), ORIGIN).then((assertion) => {
        const by = { credential: key.id, answered_at: new Date().toISOString(), by: 'page' };
        writeFileSync(file, JSON.stringify({ ...a, state: 'approved', assertion, ...by }));
      }),
    );
  });
  await Promise.all(signed);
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
    TREE_WEB_PORT: '0',
  }).done;
  expect(cli).toMatchObject({ code: 2, err: expect.stringContaining('uploads.json, ') as string });
  const draft = await mrDraft(root, 'only', 'app', PARTS);
  expect(draft.text).toBe(pinned('only', id));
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
