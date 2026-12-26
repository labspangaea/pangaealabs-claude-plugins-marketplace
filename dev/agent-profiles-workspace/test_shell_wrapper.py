#!/usr/bin/env python3
"""Unit tests for the agent-profiles scripts. Stdlib only.

    python3 dev/agent-profiles-workspace/test_shell_wrapper.py          # from the repo root
    python3 -m unittest discover -s dev/agent-profiles-workspace -p 'test_*.py'

Covers the two things that can damage a real machine, because both have already
happened once:

  * `config_dir()` whitespace handling — a trailing space created a directory
    named '.claude-work  ' on a fresh install, and a leading space is worse,
    since expanduser leaves " ~/..." alone and the path then resolves against
    the current working directory.
  * `shell_wrapper.py` rc editing — a shell startup file is hand-curated and a
    bad edit breaks every future shell, so backup / marker / idempotency are
    asserted rather than assumed.

Everything runs against a temporary HOME. No test touches the real profiles.
"""

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SCRIPTS = REPO / "plugins/agent-profiles/skills/setup-claude-profiles/scripts"
sys.path.insert(0, str(SCRIPTS))

from _profiles import config_dir, unusable_profile_dir  # noqa: E402
import shell_wrapper as sw  # noqa: E402


class ConfigDirWhitespace(unittest.TestCase):
    """The bug that created '.claude-work  ' on a fresh install."""

    def test_trailing_space_is_stripped(self):
        self.assertEqual(config_dir("~/.claude-work  "), Path.home() / ".claude-work")

    def test_trailing_tab_is_stripped(self):
        self.assertEqual(config_dir("~/.claude-work\t"), Path.home() / ".claude-work")

    def test_leading_space_still_expands_tilde(self):
        # Without the strip, expanduser leaves " ~/..." untouched and the result
        # is relative to the cwd — a directory literally named '~'.
        self.assertEqual(config_dir(" ~/.claude-work"), Path.home() / ".claude-work")

    def test_blank_means_the_default_profile(self):
        self.assertEqual(config_dir("   "), Path.home() / ".claude")
        self.assertEqual(config_dir(None), Path.home() / ".claude")

    def test_normal_input_is_unchanged(self):
        self.assertEqual(config_dir("~/.claude-work"), Path.home() / ".claude-work")


class UnusableNames(unittest.TestCase):
    def test_unexpanded_tilde_is_rejected(self):
        self.assertIsNotNone(unusable_profile_dir("/tmp/~"))

    def test_padded_name_is_rejected(self):
        self.assertIsNotNone(unusable_profile_dir("/tmp/.claude-work "))

    def test_control_character_is_rejected(self):
        self.assertIsNotNone(unusable_profile_dir("/tmp/.claude\nwork"))

    def test_ordinary_name_is_accepted(self):
        self.assertIsNone(unusable_profile_dir("/tmp/.claude-work"))


class FunctionRendering(unittest.TestCase):
    def test_name_derives_from_the_directory(self):
        self.assertEqual(sw.function_name("/h/.claude-work"), "claude-work")
        self.assertEqual(sw.function_name("/h/.claude-client"), "claude-client")

    def test_bare_claude_dir_gets_a_fallback_name(self):
        self.assertEqual(sw.function_name("/h/.claude"), "claude-alt")

    def test_home_is_collapsed_so_the_block_is_portable(self):
        text = sw.function_text("/h/.claude-work", "/h")
        self.assertIn('CLAUDE_CONFIG_DIR="$HOME/.claude-work"', text)
        self.assertNotIn("/h/.claude-work", text)

    def test_launcher_is_a_function_not_an_alias(self):
        # An alias cannot run the MCP sync before launching.
        self.assertTrue(sw.function_text("/h/.claude-work", "/h").startswith("claude-work() {"))


class LauncherResolvesNewestVersion(unittest.TestCase):
    """The plugin cache keeps every installed version side by side.

    The launcher globs for sync_mcp.py across those version directories, so the
    picker has to choose the CURRENT one. A lexical `ls | head -1` picks the
    oldest — it shipped in 0.2.0 resolving to the 0.1.0 copy — and `tail -1`
    is no better, since lexically "0.10.0" sorts below "0.9.0".
    """

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        base = self.home / ".claude/plugins/cache/mkt/agent-profiles"
        # Created oldest-first, as a real install sequence would.
        self.paths = []
        for v in ("0.1.0", "0.2.0", "0.10.0"):
            d = base / v / "skills/setup-claude-profiles/scripts"
            d.mkdir(parents=True)
            (d / "sync_mcp.py").write_text("#\n", encoding="utf-8")
            self.paths.append(d / "sync_mcp.py")

    def tearDown(self):
        self.tmp.cleanup()

    def resolved(self):
        """Run the launcher's own resolution line and return what it picks."""
        line = [ln for ln in sw.function_text("/h/.claude-work", "/h").splitlines()
                if "sync=" in ln][0].strip()
        res = subprocess.run(
            ["sh", "-c", '%s; printf "%%s" "$sync"' % line],
            capture_output=True, text=True, env=dict(os.environ, HOME=str(self.home)),
        )
        return res.stdout.strip()

    def test_picks_the_most_recently_installed_version(self):
        picked = self.resolved()
        self.assertTrue(picked, "resolved to nothing")
        self.assertEqual(Path(picked), self.paths[-1],
                         "picked %s, want the newest install %s" % (picked, self.paths[-1]))

    def test_does_not_pick_the_oldest(self):
        self.assertNotEqual(Path(self.resolved()), self.paths[0])


ZSH = shutil.which("zsh")


@unittest.skipUnless(ZSH, "zsh not installed")
class LauncherIsShellSafe(unittest.TestCase):
    """The launcher has to survive the shell it is actually pasted into.

    zsh sets `nomatch` by default, so an unmatched glob is a hard ERROR raised by
    the shell during expansion — before `ls` ever runs, which is why a `2>/dev/null`
    on the command does not suppress it. A user on a fresh npx install saw:

        claude-work:2: no matches found: .../plugins/cache/*/claude-profiles/*/...

    and the function aborted. POSIX sh leaves an unmatched pattern literal instead,
    which is why this went unnoticed in earlier tests that used sh.
    """

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def sync_line(self):
        return [ln for ln in sw.function_text("/h/.claude-work", "/h").splitlines()
                if "sync=" in ln][0].strip()

    def run_in(self, shell):
        res = subprocess.run(
            [shell, "-c", '%s; printf "%%s" "$sync"' % self.sync_line()],
            capture_output=True, text=True, env=dict(os.environ, HOME=str(self.home)),
        )
        return res

    def make(self, rel):
        d = self.home / rel
        d.mkdir(parents=True, exist_ok=True)
        f = d / "sync_mcp.py"
        f.write_text("#\n", encoding="utf-8")
        return f

    def test_zsh_reports_no_error_when_nothing_is_installed(self):
        res = self.run_in(ZSH)
        self.assertNotIn("no matches found", res.stderr)
        self.assertEqual(res.stderr.strip(), "", "the launcher must stay silent, got: %s" % res.stderr)

    def test_zsh_resolves_nothing_gracefully(self):
        self.assertEqual(self.run_in(ZSH).stdout.strip(), "")

    def test_finds_an_npx_install(self):
        # `npx …` installs into the universal store, not the plugin cache.
        want = self.make(".agents/skills/setup-claude-profiles/scripts")
        for shell in filter(None, [ZSH, "/bin/sh"]):
            with self.subTest(shell=shell):
                self.assertEqual(Path(self.run_in(shell).stdout.strip()), want)

    def test_finds_a_plugin_install(self):
        want = self.make(".claude/plugins/cache/mkt/agent-profiles/0.2.2/skills/setup-claude-profiles/scripts")
        self.assertEqual(Path(self.run_in(ZSH).stdout.strip()), want)

    def test_prefers_the_newest_when_both_layouts_exist(self):
        self.make(".claude/plugins/cache/mkt/agent-profiles/0.1.0/skills/setup-claude-profiles/scripts")
        newest = self.make(".agents/skills/setup-claude-profiles/scripts")
        self.assertEqual(Path(self.run_in(ZSH).stdout.strip()), newest)


class BlockFromBeforeTheRename(unittest.TestCase):
    def test_old_block_is_replaced_not_doubled(self):
        # Written out literally: the markers on users' machines carry the old plugin name.
        old = ("export FOO=1\n# >>> claude-profiles >>>\nclaude-work() { :; }\n"
               "# <<< claude-profiles <<<\nexport BAR=2\n")
        new = sw.splice_block(old, sw.render_block(["/h/.claude-work"], "/h"))
        self.assertEqual(new.count("claude-work() {"), 1)
        self.assertIn("/agent-profiles/", new)
        self.assertTrue(new.startswith("export FOO=1\n") and new.endswith("\nexport BAR=2\n"))


class ExistingDefinitions(unittest.TestCase):
    def test_alias_is_detected(self):
        self.assertTrue(sw.existing_definitions("alias claude-work='claude'\n", "claude-work")["alias"])

    def test_function_is_detected(self):
        self.assertTrue(sw.existing_definitions("claude-work() {\n}\n", "claude-work")["func"])

    def test_function_keyword_form_is_detected(self):
        self.assertTrue(sw.existing_definitions("function claude-work() {\n}\n", "claude-work")["func"])

    def test_similar_name_is_not_a_false_positive(self):
        self.assertFalse(sw.existing_definitions("claude-worker() {}\n", "claude-work")["func"])


class Splicing(unittest.TestCase):
    def setUp(self):
        self.base = "export PATH=/usr/bin\nalias ll='ls -la'\n"
        self.block = sw.render_block(["/h/.claude-work"], "/h")

    def test_append_preserves_existing_content(self):
        out = sw.splice_block(self.base, self.block)
        self.assertTrue(out.startswith(self.base))
        self.assertIn("claude-work()", out)

    def test_reapplying_is_idempotent(self):
        once = sw.splice_block(self.base, self.block)
        twice = sw.splice_block(once, self.block)
        self.assertEqual(once, twice)
        self.assertEqual(twice.count(sw.BEGIN), 1)

    def test_changed_profile_set_replaces_the_block(self):
        once = sw.splice_block(self.base, self.block)
        grown = sw.splice_block(once, sw.render_block(["/h/.claude-work", "/h/.claude-client"], "/h"))
        self.assertEqual(grown.count(sw.BEGIN), 1)
        self.assertIn("claude-client()", grown)
        self.assertIn("claude-work()", grown)

    def test_append_to_empty_file(self):
        out = sw.splice_block("", self.block)
        self.assertEqual(out.count(sw.BEGIN), 1)


class Planning(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        self.rc = self.home / ".zshrc"

    def tearDown(self):
        self.tmp.cleanup()

    def test_first_run_is_an_append(self):
        self.rc.write_text("export PATH=/usr/bin\n", encoding="utf-8")
        self.assertEqual(sw.plan(["/h/.claude-work"], self.rc, "/h")["action"], "append")

    def test_second_run_is_an_update(self):
        self.rc.write_text(sw.splice_block("", sw.render_block(["/h/.claude-work"], "/h")), encoding="utf-8")
        self.assertEqual(sw.plan(["/h/.claude-work"], self.rc, "/h")["action"], "update")

    def test_our_own_block_is_not_reported_as_a_clash(self):
        self.rc.write_text(sw.splice_block("", sw.render_block(["/h/.claude-work"], "/h")), encoding="utf-8")
        self.assertEqual(sw.plan(["/h/.claude-work"], self.rc, "/h")["clashes"], [])

    def test_an_alias_clash_is_reported_and_explains_zsh_shadowing(self):
        self.rc.write_text("alias claude-work='claude'\n", encoding="utf-8")
        clashes = sw.plan(["/h/.claude-work"], self.rc, "/h")["clashes"]
        self.assertEqual(len(clashes), 1)
        self.assertIn("alias", clashes[0])

    def test_a_foreign_function_clash_is_reported(self):
        self.rc.write_text("claude-work() { claude; }\n", encoding="utf-8")
        self.assertEqual(len(sw.plan(["/h/.claude-work"], self.rc, "/h")["clashes"]), 1)

    def test_missing_rc_file_is_planned_for_creation(self):
        pl = sw.plan(["/h/.claude-work"], self.rc, "/h")
        self.assertFalse(pl["rc_exists"])
        self.assertEqual(pl["action"], "append")


class Applying(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        self.rc = self.home / ".zshrc"

    def tearDown(self):
        self.tmp.cleanup()

    def test_apply_writes_and_backs_up(self):
        self.rc.write_text("export PATH=/usr/bin\n", encoding="utf-8")
        backup = sw.apply(sw.plan(["/h/.claude-work"], self.rc, "/h"))
        self.assertIn("claude-work()", self.rc.read_text(encoding="utf-8"))
        self.assertIsNotNone(backup)
        self.assertEqual(Path(backup).read_text(encoding="utf-8"), "export PATH=/usr/bin\n")

    def test_apply_creates_a_missing_rc_without_a_backup(self):
        backup = sw.apply(sw.plan(["/h/.claude-work"], self.rc, "/h"))
        self.assertTrue(self.rc.exists())
        self.assertIsNone(backup)


class CommandLine(unittest.TestCase):
    """The CLI contract the installer wizard parses."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        (self.home / ".zshrc").write_text("export PATH=/usr/bin\n", encoding="utf-8")

    def tearDown(self):
        self.tmp.cleanup()

    def run_cli(self, *argv):
        env = dict(os.environ, HOME=str(self.home), SHELL="/bin/zsh")
        env.pop("CLAUDE_CONFIG_DIR", None)
        return subprocess.run(
            [sys.executable, str(SCRIPTS / "shell_wrapper.py"), *argv],
            capture_output=True, text=True, env=env,
        )

    def json_of(self, res):
        import json
        return json.loads(res.stdout)

    def test_dry_run_writes_nothing(self):
        before = (self.home / ".zshrc").read_text(encoding="utf-8")
        res = self.run_cli("--to", str(self.home / ".claude-work"), "--json")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(self.json_of(res)["status"], "dry-run")
        self.assertEqual((self.home / ".zshrc").read_text(encoding="utf-8"), before)

    def test_apply_reports_appended(self):
        res = self.run_cli("--to", str(self.home / ".claude-work"), "--apply", "--json")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(self.json_of(res)["status"], "appended")

    def test_reapply_reports_updated(self):
        self.run_cli("--to", str(self.home / ".claude-work"), "--apply", "--json")
        res = self.run_cli("--to", str(self.home / ".claude-work"), "--apply", "--json")
        self.assertEqual(self.json_of(res)["status"], "updated")

    def test_padded_target_resolves_to_the_clean_name(self):
        res = self.run_cli("--to", str(self.home / ".claude-work") + "  ", "--apply", "--json")
        self.assertEqual(res.returncode, 0, res.stderr)
        names = [e.name for e in self.home.iterdir()]
        self.assertNotIn(".claude-work  ", names)
        self.assertIn("claude-work", self.json_of(res)["names"][0])

    def test_unsalvageable_name_is_refused(self):
        res = self.run_cli("--to", str(self.home / "~"), "--apply")
        self.assertEqual(res.returncode, 2)
        self.assertIn("Refusing", res.stderr)

    def test_selfcheck_passes(self):
        res = self.run_cli("--selfcheck")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("0 failed", res.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
