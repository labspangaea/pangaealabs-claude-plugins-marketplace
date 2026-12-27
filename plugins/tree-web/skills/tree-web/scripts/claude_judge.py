#!/usr/bin/env python3
"""A DeepEval model that answers through `claude -p`, isolated. Shared by judge.py (the guard's
judge) and evals/geval_grade.py (the G-Eval grader of the agent evals).

Import this module before deepeval or deepteam. On import it turns their telemetry off three
ways, makes this Python process unable to open a network connection (the judge's only traffic is
`claude -p`, a separate process), and moves the working directory to an empty temp folder, so any
dotfile DeepEval writes lands there and not in the repo.

Each call runs `claude -p` with no tools, no MCP servers, no settings files (so no hooks or
plugins), no saved session, the caller's system prompt and a minimal environment: on the user's
Claude subscription, no API key.
"""

import os
import sys
import tempfile

# No telemetry, three ways, all before deepeval or deepteam is imported. Without them, importing
# DeepTeam looks up the public IP (api.ipify.org) and starts Sentry, New Relic and PostHog.
# 1. DeepEval's and DeepTeam's own opt-outs.
os.environ["DEEPEVAL_TELEMETRY_OPT_OUT"] = "YES"
os.environ["DEEPTEAM_TELEMETRY_OPT_OUT"] = "YES"
os.environ.pop("ERROR_REPORTING", None)

import socket  # noqa: E402
import types  # noqa: E402


class _Inert:
    """Any attribute, any call: nothing happens."""

    def __call__(self, *_args, **_kwargs):
        return self

    def __getattr__(self, _name):
        return self

    def __bool__(self):
        return False


# 2. The reporting SDKs are inert stubs: DeepTeam imports them even when telemetry is off, and
#    with these in place no Sentry or PostHog code loads (Sentry isn't installed here at all).
for _name in ("sentry_sdk", "posthog"):
    _stub = types.ModuleType(_name)
    _stub.__getattr__ = lambda _attr: _Inert()  # type: ignore[method-assign]
    sys.modules[_name] = _stub


def _no_network(*_args, **_kwargs):
    raise OSError("the judge opens no network connections; only the claude CLI talks to Anthropic")


_real_connect = socket.socket.connect
_real_socketpair = socket.socketpair


def _local_socketpair(*args, **kwargs):
    """Windows has no native socketpair: Python's fallback connects to its own 127.0.0.1 listener
    (asyncio's event loop needs one). Only that connect is let through, for the call's duration."""
    socket.socket.connect = _real_connect  # type: ignore[method-assign]
    try:
        return _real_socketpair(*args, **kwargs)
    finally:
        socket.socket.connect = _no_network  # type: ignore[method-assign]


# 3. This Python process opens no connection at all, so a library that ignored the opt-outs still
#    couldn't send anything.
socket.socket.connect = _no_network  # type: ignore[method-assign]
if sys.platform == "win32":
    socket.socketpair = _local_socketpair  # type: ignore[assignment]
socket.socket.connect_ex = _no_network  # type: ignore[method-assign]
socket.create_connection = _no_network  # type: ignore[assignment]
socket.getaddrinfo = _no_network  # type: ignore[assignment]

WORKDIR = tempfile.mkdtemp(prefix="tree-web-judge-")
os.chdir(WORKDIR)

import asyncio  # noqa: E402
import atexit  # noqa: E402
import json  # noqa: E402
import re  # noqa: E402
import shutil  # noqa: E402
import subprocess  # noqa: E402
import warnings  # noqa: E402

warnings.filterwarnings("ignore")
atexit.register(shutil.rmtree, WORKDIR, True)

from deepeval.models import DeepEvalBaseLLM  # noqa: E402

CLAUDE = shutil.which("claude") or "claude"
CALL_TIMEOUT_S = float(os.environ.get("TREE_WEB_JUDGE_CALL_TIMEOUT_S", "45"))
# The profile's login (CLAUDE_CONFIG_DIR) is kept; Claude Code's session variables (CLAUDECODE,
# CLAUDE_CODE_*) are not, so the judge is a fresh, separate process.
# Windows: without these the CLI can't start (Bun needs SYSTEMROOT for any network request) or
# find its login under the profile. os.environ's keys are upper case there.
WINDOWS_ENV = (
    "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "COMSPEC", "PATHEXT", "USERPROFILE", "USERNAME",
    "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP",
)
KEEP_ENV = (
    "PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "SHELL",
    "CLAUDE_CONFIG_DIR",
) + (WINDOWS_ENV if sys.platform == "win32" else ())
# What the CLI says when Anthropic's usage-policy filter stops a call. The wording varies between
# versions (the text before it, the help link after it); these parts have stayed.
REFUSAL = re.compile(r"usage policy|anthropic\.com/legal/aup", re.I)


class Refused(RuntimeError):
    """Anthropic's usage-policy filter would not let the judge read the text."""


# The usage limit each model has met in this process: its other texts would meet it too.
_LIMITED: dict[str, str] = {}


def cause(events) -> str:
    """The CLI's own code for a failed call (`authentication_failed`, `rate_limit resets=<unix s>`),
    or "" when its events have none."""
    events = [e for e in events if isinstance(e, dict)]
    codes = [e["error"] for e in events if e.get("type") == "assistant" and e.get("error")]
    code = str(codes[-1]) if codes else ""
    if events and events[-1].get("api_error_status") == 429:
        code = "rate_limit"
    if code != "rate_limit":
        return code
    limits = [e.get("rate_limit_info") for e in events if e.get("type") == "rate_limit_event"]
    resets = [
        i["resetsAt"] for i in limits
        if isinstance(i, dict) and i.get("status") == "rejected" and i.get("resetsAt")
    ]
    return f"rate_limit resets={int(resets[-1])}" if resets else code


def first_json(text: str):
    """The JSON object in the judge's answer (it may come inside a code fence)."""
    match = re.search(r"\{.*\}", text, re.S)
    if not match:
        raise ValueError(f"no JSON in the judge's answer: {text[:200]!r}")
    return json.loads(match.group(0))


class ClaudeCodeJudge(DeepEvalBaseLLM):
    """A DeepEval model that answers through `claude -p` on the user's Claude subscription.

    A refusal raises `Refused`; a caller decides what it means (the guard holds the text, the
    grader counts a failed expectation). `fix` lets a subclass adjust the parsed answer before the
    schema checks it.
    """

    def __init__(self, alias: str = "haiku", system: str = "", timeout_s: float | None = None):
        self.alias = alias
        self.system = system
        self.timeout_s = timeout_s or CALL_TIMEOUT_S
        super().__init__(alias)

    def load_model(self):
        return self

    def get_model_name(self):
        return f"claude -p --model {self.alias}"

    def supports_log_probs(self):
        # G-Eval then scores from the JSON answer instead of asking for token log-probs.
        return False

    def _call(self, prompt: str) -> str:
        if self.alias in _LIMITED:
            raise RuntimeError(_LIMITED[self.alias])
        env = {k: v for k, v in os.environ.items() if k in KEEP_ENV}
        args = [
            CLAUDE, "-p", "--model", self.alias, "--output-format", "json", "--verbose",
            "--tools", "", "--strict-mcp-config", "--setting-sources", "",
            "--settings", '{"disableAllHooks": true}', "--disable-slash-commands",
            "--no-session-persistence", "--system-prompt", self.system,
        ]
        # outage.ts reads the kind of failure from these texts and `claude -p exited` below.
        try:
            proc = subprocess.run(
                args, input=prompt, capture_output=True, text=True, env=env, cwd=WORKDIR,
                timeout=self.timeout_s,
            )
        except subprocess.TimeoutExpired:
            raise RuntimeError(f"claude -p timed out after {self.timeout_s:g} s") from None
        except FileNotFoundError:
            how = "https://code.claude.com/docs/en/setup"
            raise RuntimeError(f"claude is not installed ({how})") from None
        # The CLI prints its JSON on failure too: with --verbose every event, the result last.
        try:
            events = json.loads(proc.stdout)
        except ValueError:
            events = None
        if not isinstance(events, list):
            events = [events]
        out = events[-1] if events else None
        answer = str(out.get("result", "")) if isinstance(out, dict) else ""
        if proc.returncode != 0 or not isinstance(out, dict) or out.get("is_error"):
            detail = (answer or proc.stderr or proc.stdout).strip()
            if REFUSAL.search(f"{detail}\n{proc.stderr}"):
                raise Refused(detail[:300])
            code = cause(events)
            said = f" ({code})" if code else ""
            error = f"claude -p exited {proc.returncode}{said}: {detail[:300]}"
            if code.startswith("rate_limit"):
                _LIMITED[self.alias] = error
            raise RuntimeError(error)
        return answer

    def fix(self, data):
        return data

    def generate(self, prompt: str, schema=None):
        text = self._call(prompt)
        if schema is None:
            return text
        return schema.model_validate(self.fix(first_json(text)))

    async def a_generate(self, prompt: str, schema=None):
        return await asyncio.to_thread(self.generate, prompt, schema)
