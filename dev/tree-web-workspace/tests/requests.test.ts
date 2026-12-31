import { afterAll, expect, it, setDefaultTimeout } from 'bun:test';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stubbed } from './stubbed';
import { newSession, mrDraft } from './runs.suite';
import { git } from './testkit';

/** The requests a session opened: `tw mr --opened`, the merge the server notices, GitHub's words. */

setDefaultTimeout(20_000);
const { root, stub, repo, clean } = stubbed();
const ghBefore = process.env.TREE_WEB_GH;
afterAll(() => {
  process.env.TREE_WEB_GH = ghBefore;
  clean();
});

const HUB = 'https://github.com/acme/demo';
const lab = { iid: 14, web_url: 'x', title: 'T', description: '', merge_commit_sha: 'abcdef1234' };
const issue = {
  title: 'T',
  html_url: `${HUB}/issues/7`,
  state: 'open',
  created_at: '2026-11-20T03:04:05Z',
};
const own = readFileSync(join(stub, 'glab'), 'utf8').replace('#!/bin/sh\n', '');
writeFileSync(
  join(stub, 'glab'),
  `#!/bin/sh\ncase "$2" in */merge_requests/14) S=$(cat ${stub}/state); [ "$S" = off ] && exit 1; printf '%s' '${JSON.stringify(lab)}' | sed "s/{/{\\"state\\":\\"$S\\",/"; exit ;; esac\n${own}`,
);
writeFileSync(
  join(stub, 'gh'),
  `#!/bin/sh\ncase "$2" in */comments*) echo '[]' ;; *) printf '%s' '${JSON.stringify(issue)}' ;; esac\n`,
);
chmodSync(join(stub, 'gh'), 0o755);
process.env.TREE_WEB_GH = join(stub, 'gh');

it('on GitHub the draft says PR, closes with GitHub’s words, and the images say what to do', async () => {
  git(repo, 'remote', 'set-url', 'origin', 'git@github.com:acme/demo.git');
  const repos = [{ name: 'app', path: repo, ref: 'HEAD' }];
  const made = await newSession(root, 'hub', { issue: ['app#7', 'app#8'], repos, steps: {} });
  expect(made.ok).toBe(true);
  const parts = { what: 'w', captures: 'c', words: 'x' };
  const draft = await mrDraft(root, 'hub', 'app', parts);
  expect(draft.text).toContain('Closes #7, closes #8');
  expect(draft.text).toContain('## Follow-up (not in this PR)');
  const image = `/api/s/hub/asset/${'a'.repeat(52)}.png`;
  const shown = { ...parts, what: `![x](${image})` };
  await expect(mrDraft(root, 'hub', 'app', { ...shown, uploads: {} })).rejects.toThrow(
    'GitHub has no command for it',
  );
  const link = 'https://github.com/user-attachments/assets/25addea2-357a-42c0-a1c8-fba0163382cc';
  for (const value of [`![x](${link})`, `<img width="9" alt="x" src="${link}" />`]) {
    const uploads = { [`${'a'.repeat(52)}.png`]: value };
    const final = await mrDraft(root, 'hub', 'app', { ...shown, uploads });
    expect(final.text).toContain(`![x](${link})`);
    expect(final.next).toBe(`once it is open: tw mr hub app --opened ${HUB}/pull/<n>`);
  }
});
