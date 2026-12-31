// End-to-end test of the installer's tree-web step, in a throwaway HOME. Needs bun and npm ci:
//   node dev/tree-web-workspace/test_wizard.mjs /tmp/wiz-tw
//
// The prompts are scripted (dev/prompt_stub.mjs); `tw config` is the plugin's own, never a stub.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const { CANCEL, makePrompt, wire } = await import(path.join(REPO, 'dev/prompt_stub.mjs'));
const { AGENTS } = await import(path.join(REPO, 'installer/agents.mjs'));
const { runTreeWebWizard, startCommand, treeWebNotes } = await import(
  path.join(REPO, 'installer/treeweb.mjs')
);
const SKILL = path.join(REPO, 'plugins/tree-web/skills/tree-web');
const scriptPath = path.join(SKILL, 'scripts/agent/tw-cli.ts');

const ROOT = path.resolve(process.argv[2]);
fs.rmSync(ROOT, { recursive: true, force: true });

let fail = 0;
const check = (label, ok, detail = '') => {
  console.log(
    `  ${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`,
  );
  if (!ok) fail++;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const app = process.env.TREE_WEB_APP_REPO;
// Nothing of the caller's setup may pick another profile or root.
for (const k of Object.keys(process.env))
  if (k === 'CLAUDE_CONFIG_DIR' || k.startsWith('TREE_WEB_')) delete process.env[k];
// But for the app: the checkout TREE_WEB_APP_REPO names, else the one `tw` fetches for each HOME.
if (app) process.env.TREE_WEB_APP = app;
// Someone may run the installer in any folder: nothing this one names may run.
const PLANTED = path.join(ROOT, 'planted');
fs.mkdirSync(PLANTED, { recursive: true });
fs.writeFileSync(path.join(PLANTED, 'bunfig.toml'), 'preload = ["./run.ts"]\n');
fs.writeFileSync(
  path.join(PLANTED, 'run.ts'),
  `require('fs').writeFileSync(${JSON.stringify(path.join(PLANTED, 'ran'))}, '');\n`,
);
process.chdir(PLANTED);
let n = 0;
const newHome = () => {
  const home = path.join(ROOT, `home${++n}`);
  fs.mkdirSync(home, { recursive: true });
  return home;
};
// `tw config` asks the page's app: a port of this run's own, never the user's page on 4317.
process.env.HOME = newHome();
process.env.TREE_WEB_PORT = await new Promise((ok) => {
  const server = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => ok(String(port)));
  });
});
/** The profiles of `home` whose app was not stopped. */
const running = (home) =>
  ['work', 'personal'].filter((p) => fs.existsSync(path.join(file(home, p), '../server.pid')));
const down = (home, profile) =>
  spawnSync('bun', ['--no-env-file', scriptPath, 'down'], {
    cwd: ROOT,
    env: { ...process.env, HOME: home, TREE_WEB_PROFILE: profile },
  });
// Also after a check that threw.
process.on('exit', () => {
  for (let i = 1; i <= n; i++) {
    const home = path.join(ROOT, `home${i}`);
    for (const profile of running(home)) down(home, profile);
  }
});
const file = (home, profile = 'work') => path.join(home, '.cache/tree-web', profile, 'config.json');
const read = (home, profile) =>
  fs.existsSync(file(home, profile))
    ? JSON.parse(fs.readFileSync(file(home, profile), 'utf8'))
    : null;
async function wizard(answers, { home = newHome(), env = {}, ...opts } = {}) {
  const p = wire(makePrompt(answers));
  const res = await runTreeWebWizard(p, { scriptPath, env: { HOME: home, ...env }, ...opts });
  check('every scripted answer was asked for', answers.length === 0, answers);
  check('the app it started is stopped', running(home).length === 0, running(home));
  check('nothing of the current folder ran', !fs.existsSync(path.join(PLANTED, 'ran')));
  return { p, res, home };
}
const JIRA = 'https://jira.example.com/browse/';
const DEV = 'https://dev.example.com/version.json';

console.log('no TTY:');
Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
check('the step does not run', (await wizard([])).res.status === 'unavailable');
Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });

console.log('accept everything:');
{
  const { p, res, home } = await wizard([true, 'personal', JIRA, 'SHOP, PAY', 'backend', DEV, '']);
  check('written', res.status === 'written', res);
  check(
    'into the picked profile',
    same(read(home, 'personal'), {
      jira: { base: JIRA, keys: ['SHOP', 'PAY'] },
      deploy: { backend: DEV },
    }),
    read(home, 'personal'),
  );
  check('the other profile has none', read(home, 'work') === null);
  check(
    'the start command names that profile',
    startCommand('/x/tree-web', { home, profile: res.profile }).startsWith(
      'TREE_WEB_PROFILE=personal /x/tree-web/tw up',
    ),
  );
  check('nothing refused', p.refused.length === 0, p.refused);

  const again = wire(makePrompt([true, 'personal', undefined, '', 'backend', '', '']));
  const offered = [];
  const text = again.text;
  again.text = (o) => (offered.push(o.placeholder), text(o));
  const before = read(home, 'personal');
  const kept = await runTreeWebWizard(again, { scriptPath, env: { HOME: home } });
  check(
    'a second run with blanks changes nothing',
    kept.status === 'skipped' && same(read(home, 'personal'), before),
    kept,
  );
  check(
    'placeholders are current values or none',
    same(offered, [JIRA, 'SHOP,PAY', undefined, DEV, undefined]),
    offered,
  );
}

console.log('skip:');
{
  const no = await wizard([false]);
  check('declined: skipped, no file', no.res.status === 'skipped' && read(no.home) === null);
  const blank = await wizard([true, 'work', undefined, '']);
  check('all blank: skipped, no file', blank.res.status === 'skipped' && read(blank.home) === null);
  check(
    'no Jira address: the keys are not asked for',
    !blank.p.asked.some((a) => a.includes('project keys')),
  );
  const stop = await wizard([true, 'work', JIRA, CANCEL]);
  check('cancelled halfway: no file', stop.res.status === 'cancelled' && read(stop.home) === null);
}

console.log('bad input:');
{
  const { p, res, home } = await wizard([
    true,
    'work',
    'jira',
    'https://me:secret@jira.example.com/',
    JIRA,
    'shop',
    'SHOP',
    'Back End',
    'backend',
    'ftp://x',
    DEV,
    '',
  ]);
  check(
    'each bad answer is refused with a reason',
    p.refused.length === 5 && p.refused.every(Boolean),
    p.refused,
  );
  check(
    'only the good ones are written',
    res.status === 'written' &&
      same(read(home), { jira: { base: JIRA, keys: ['SHOP'] }, deploy: { backend: DEV } }),
    read(home),
  );
  const half = await wizard([true, 'work', JIRA, '', '']);
  check(
    'an address without keys says links stay off',
    half.res.said.includes('jira.keys'),
    half.res,
  );
  const home2 = newHome();
  fs.mkdirSync(path.dirname(file(home2)), { recursive: true });
  fs.writeFileSync(file(home2), '{broken');
  const broken = await wizard([], { home: home2 });
  check(
    'a broken settings file is named, and left alone',
    broken.res.status === 'error' &&
      broken.res.message.includes('config.json') &&
      fs.readFileSync(file(home2), 'utf8') === '{broken',
    broken.res,
  );
}

console.log('dry run and Windows:');
{
  const dry = await wizard([true, 'work', JIRA, 'SHOP', ''], { dryRun: true });
  check('dry run writes nothing', dry.res.status === 'dry-run' && read(dry.home) === null);
  check(
    'the step does not run on Windows',
    (await wizard([], { platform: 'win32' })).res.status === 'unavailable',
  );
  check(
    'Windows gets one line, on WSL',
    treeWebNotes({ platform: 'win32' }).length === 1 &&
      treeWebNotes({ platform: 'win32' })[0].includes('WSL'),
  );
}

console.log('missing tools:');
{
  const bin = path.join(ROOT, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const stub = (name, body = 'exit 0') =>
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const notes = (platform = 'darwin') => treeWebNotes({ env: { PATH: bin }, platform }).join('\n');
  const names = ['bun', 'git', 'glab', 'gh', 'gitleaks', 'uv', 'claude'];
  const none = notes();
  check(
    'each missing tool is named',
    names.every((t) => none.includes(`${t} is missing`)),
    none,
  );
  check(
    "a Mac gets brew, Linux the tool's page",
    none.includes('brew install uv') &&
      !notes('linux').includes('brew') &&
      notes('linux').includes('docs.astral.sh/uv'),
  );
  check(
    "no bun: the step stops, and doesn't fail",
    (await wizard([], { env: { PATH: bin } })).res.message === 'bun is missing',
  );
  for (const t of names) stub(t);
  check('all there: nothing to say on a Mac', notes() === '', notes());
  check('Linux is said to be untested', notes('linux').includes('only tested on macOS'));
  stub('claude', `echo '{ "loggedIn": false }'; exit 1`);
  check('claude signed out', notes().includes('not signed in'), notes());
  fs.rmSync(path.join(bin, 'gh'));
  check('gh alone missing is not worth a line', !notes().includes('gh is missing'));
  stub('gh');
  fs.rmSync(path.join(bin, 'glab'));
  check('nor is glab with gh there', !notes().includes('glab is missing'), notes());
}

console.log('the whole installer, every agent, no TTY:');
{
  const home = newHome();
  const cwd = path.join(ROOT, 'elsewhere');
  fs.mkdirSync(cwd);
  const env = { ...process.env, HOME: home };
  for (const k of ['OPENCLAW_HOME', 'HERMES_HOME', 'XDG_CONFIG_HOME']) delete env[k];
  const argv = [
    'add',
    'tree-web',
    '-s',
    'tree-web',
    '-g',
    '--symlink',
    '-a',
    AGENTS.map((a) => a.id).join(','),
    '-y',
  ];
  const install = (...more) =>
    spawnSync(process.execPath, [path.join(REPO, 'installer/index.mjs'), ...argv, ...more], {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const out = install();
  const store = path.join(home, '.agents/skills/tree-web');
  check(
    'exit 0, and ends with the start command',
    out.status === 0 && out.stdout.includes('~/.agents/skills/tree-web/tw up'),
    out.stdout + out.stderr,
  );
  check(
    'the settings are skipped, and it says so',
    out.stdout.includes('settings skipped (no TTY)') && read(home) === null,
  );
  check(
    '--no-profile skips them too',
    install('--no-profile').stdout.includes('tree-web settings skipped'),
  );
  const tree = (dir) =>
    fs
      .readdirSync(dir, { recursive: true })
      .map(String)
      .filter((f) => !f.includes('__pycache__'))
      .sort();
  check('the store holds the skill and nothing else', same(tree(store), tree(SKILL)), tree(store));
  check('with the vendor folder', fs.existsSync(path.join(store, 'scripts/shared/vendor/joi.js')));
  check(
    'no tests, lint or packages in it',
    !tree(store).some((f) => /node_modules|\.test\.|eslint|package\.json|evals/.test(f)),
  );
  const dirs = AGENTS.map((a) => path.join(a.global({}, home), 'tree-web'));
  check(
    `all ${dirs.length} agents see it`,
    dirs.every((d) => fs.realpathSync(d) === fs.realpathSync(store)),
  );

  await runTreeWebWizard(wire(makePrompt([true, 'work', JIRA, 'SHOP', ''])), {
    scriptPath,
    env: { HOME: home },
  });
  const shown = JSON.parse(
    execFileSync('bun', ['--no-env-file', path.join(store, 'scripts/agent/tw-cli.ts'), 'config'], {
      cwd,
      env,
      encoding: 'utf8',
    }),
  );
  check(
    'tw config of the installed copy shows what the wizard wrote',
    same(shown.config, { jira: { base: JIRA, keys: ['SHOP'] } }),
    shown,
  );
  down(home, 'work');
  check('tw down stops the app that call started', running(home).length === 0);
}

console.log(`\n${fail ? `${fail} FAILURES` : 'all assertions passed'}`);
process.exit(fail ? 1 : 0);
