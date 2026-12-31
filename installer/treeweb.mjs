// tree-web settings wizard, and what the machine is missing for it.
//
// Same division of labour as profile.mjs: the prompts only collect answers, and the plugin's own
// command writes them (`tw config set <key> <value>`), so someone who installed with
// `/plugin install` gets the same file from the same command. That command also judges each
// answer while it is typed, against a throwaway root: the rules are in the plugin alone.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { displayPath } from "./install.mjs";

// `brew` on a Mac, else where the tool's own install page is.
const TOOLS = [
  { cmd: "bun", why: "runs tree-web, and without it nothing starts", brew: "oven-sh/bun/bun", url: "https://bun.sh/docs/installation" },
  { cmd: "git", why: "pins each repo's code and shows its changes", brew: "git", url: "https://git-scm.com/downloads" },
  { cmd: "glab", why: "reads and opens issues and merge requests on GitLab; only needed for repos there (then: glab auth login)", brew: "glab", url: "https://gitlab.com/gitlab-org/cli#installation" },
  { cmd: "gh", why: "reads and opens issues and pull requests on GitHub; only needed for repos there (then: gh auth login)", brew: "gh", url: "https://cli.github.com" },
  { cmd: "gitleaks", why: "the guard searches for secrets with it, and without it every page message waits", brew: "gitleaks", url: "https://github.com/gitleaks/gitleaks#installing" },
  { cmd: "uv", why: "installs the guard's judge when the page first starts (about 200 MB, once), and until then every page message waits", brew: "uv", url: "https://docs.astral.sh/uv/getting-started/installation/" },
  { cmd: "claude", why: "the guard's judge runs on it, whichever agent you use, and without it every page message waits", url: "https://code.claude.com/docs/en/setup" },
];

const run = (cmd, argv, env, cwd) =>
  spawnSync(cmd, argv, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15_000, env: { ...process.env, ...env } });

/** One line for each thing tree-web would miss on this machine. Installs nothing. */
export function treeWebNotes({ env = process.env, platform = process.platform } = {}) {
  if (platform === "win32") {
    return ["Native Windows is not supported: tree-web needs sh and ps. Install and run it inside WSL (not tested there yet)."];
  }
  const missing = TOOLS.filter((t) => run(t.cmd, ["--version"], env).error?.code === "ENOENT");
  const has = (cmd) => !missing.some((t) => t.cmd === cmd);
  const lines = missing
    .filter((t) => !(t.cmd === "gh" && has("glab")) && !(t.cmd === "glab" && has("gh"))) // one of the two is enough
    .map((t) => `${t.cmd} is missing: ${t.why}.\n  Install: ${platform === "darwin" && t.brew ? `brew install ${t.brew}` : t.url}`);
  // Only a clear "no" counts: an older CLI may not know the command.
  if (has("claude") && /"loggedIn":\s*false/.test(run("claude", ["auth", "status"], env).stdout || "")) {
    lines.push("claude is not signed in. The guard's judge runs on that login: without it every page message waits.\n  Sign in: claude auth login");
  }
  if (platform !== "darwin") {
    lines.push("tree-web was only tested on macOS. Elsewhere the browser may offer no passkey: then approve in the terminal.");
  }
  return lines;
}

/** The command that starts the page, for the installed copy in `skillDir`. */
export function startCommand(skillDir, { home = os.homedir(), profile } = {}) {
  const file = path.join(skillDir, "tw");
  const shown = displayPath(file, home);
  const word = /^[\w~./-]+$/.test(shown) ? shown : `'${file.replaceAll("'", `'\\''`)}'`;
  return `${profile ? `TREE_WEB_PROFILE=${profile} ` : ""}${word} up`;
}

/**
 * Run the interactive wizard. Returns { status, ... } where status is one of:
 *   'written' | 'dry-run' | 'skipped' | 'cancelled' | 'unavailable' | 'error'
 * with `profile` when the user picked another one than this shell's.
 */
export async function runTreeWebWizard(p, { scriptPath, env = process.env, dryRun = false, platform = process.platform }) {
  if (platform === "win32") return { status: "unavailable", message: "native Windows is not supported" };
  if (!process.stdin.isTTY) return { status: "unavailable", message: "no TTY" };

  const tw = (argv, extra) => run("bun", ["--no-env-file", scriptPath, ...argv], { ...env, ...extra }, path.dirname(scriptPath)); // not this folder: its bunfig.toml or tsconfig.json could name code to run
  const why = (r) => (r.stderr || r.error?.message || "tw config failed").trim();
  const settings = (extra) => {
    const r = tw(["config"], extra);
    return r.status === 0 ? JSON.parse(r.stdout) : { failed: r };
  };

  const here = settings();
  if (here.failed?.error?.code === "ENOENT") return { status: "unavailable", message: "bun is missing" };
  if (here.failed) return { status: "error", message: why(here.failed) };

  const want = await p.confirm({
    message: "Set up tree-web's optional settings now? (Jira links, where to see what is deployed)",
    initialValue: true,
  });
  if (p.isCancel(want)) return { status: "cancelled" };
  if (!want) return { status: "skipped" };

  const picked = await p.select({
    message: "For which tree-web profile? Each has its own page, sessions and settings",
    options: [
      { value: "work", label: "work", hint: "the default" },
      { value: "personal", label: "personal", hint: "used when CLAUDE_CONFIG_DIR ends in .claude-personal" },
    ],
    initialValue: here.profile,
  });
  if (p.isCancel(picked)) return { status: "cancelled" };
  const profile = picked === here.profile ? undefined : picked;
  const as = { TREE_WEB_PROFILE: picked };
  const now = settings(as);
  if (now.failed) return { status: "error", message: why(now.failed) };

  const answers = []; // [key, value]
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "tree-web-check-"));
  // Undefined when the plugin takes the setting, else what it says is wrong with it.
  const refused = (key, value) => {
    const r = tw(["config", "set", key, value], { ...as, TREE_WEB_ROOT: scratch });
    return r.status === 0 ? undefined : why(r);
  };
  /** A setting's new value, "" when skipped, or null when cancelled. */
  const ask = async (message, current, check) => {
    const val = await p.text({
      message: `${message} (blank = ${current ? "keep the current one" : "skip"})`,
      placeholder: current, // Tab types it in, so only ever a real value
      defaultValue: current ? undefined : " ", // else clack prints a skipped answer as "undefined"
      validate: (v) => (v?.trim() ? check(v.trim()) : undefined),
    });
    return p.isCancel(val) ? null : (val || "").trim();
  };

  try {
    const { jira = {}, deploy = {} } = now.config;
    const base = await ask(
      "Jira: the address a ticket's key goes after, such as https://jira.example.com/browse/",
      jira.base,
      (v) => refused("jira.base", v)
    );
    if (base === null) return { status: "cancelled" };
    if (base) answers.push(["jira.base", base]);
    if (base || jira.base) {
      const keys = await ask(
        "Jira: the project keys to turn into links, comma-separated, such as SHOP,PAY",
        jira.keys?.join(","),
        (v) => refused("jira.keys", v)
      );
      if (keys === null) return { status: "cancelled" };
      if (keys) answers.push(["jira.keys", keys]);
    }
    for (;;) {
      const repo = await ask(
        "Deployment check: a repo's short name, as you will give it to tree-web, such as backend",
        undefined,
        (v) => refused(`deploy.${v}`, "https://example.com/")
      );
      if (repo === null) return { status: "cancelled" };
      if (!repo) break;
      const key = `deploy.${repo}`;
      const url = await ask(
        `${repo}: the URL of a JSON whose "version" is the commit its dev app runs`,
        deploy[repo],
        (v) => refused(key, v)
      );
      if (url === null) return { status: "cancelled" };
      if (url) answers.push([key, url]);
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }

  if (!answers.length) return { status: "skipped", profile };
  if (dryRun) return { status: "dry-run", profile, file: now.file, answers };
  let said = "";
  for (const [key, value] of answers) {
    const r = tw(["config", "set", key, value], as);
    if (r.status !== 0) return { status: "error", profile, message: why(r) };
    said = r.stderr.trim(); // such as: Jira links are off until jira.keys is set too
  }
  return { status: "written", profile, file: now.file, answers, said };
}
