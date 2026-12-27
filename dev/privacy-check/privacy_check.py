#!/usr/bin/env python3
"""Stops private text, secrets and unreviewed binaries from being committed or pushed.

  privacy_check.py staged            what `git commit` would record
  privacy_check.py message <file>    a commit message
  privacy_check.py range <A>..<B>    every commit in the range, one by one, messages included
  privacy_check.py selftest

The words live outside the repo, because the list is itself private: denylist.txt in
$PRIVACY_CHECK_DIR (default ~/.config/privacy-check), one case-insensitive regex per line.
A binary can't be searched, so each one is refused until a person has looked at it and added its
git blob id to ok-binaries.txt there. No list, an empty list or no gitleaks is a failure.
"""
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

# Diffs exactly as stored: no textconv, no external diff, no renames hiding a file's content.
DIFF = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--text', '-U0',
        '--src-prefix=a/', '--dst-prefix=b/']


def git(*args, cwd=None):
    p = subprocess.run(['git', '-c', 'core.quotePath=false', *args], cwd=cwd, capture_output=True)
    if p.returncode:
        sys.exit(f'privacy-check: git {args[0]} failed: {p.stderr.decode(errors="replace").strip()}')
    return p.stdout.decode('utf-8', 'replace')


def config():
    d = Path(os.environ.get('PRIVACY_CHECK_DIR') or Path.home() / '.config' / 'privacy-check')
    try:
        lines = (d / 'denylist.txt').read_text().splitlines()
    except OSError as e:
        sys.exit(f'privacy-check: no word list, so nothing passes: {e}')
    words = [x.strip() for x in lines if x.strip() and not x.lstrip().startswith('#')]
    if not words:
        sys.exit('privacy-check: the word list is empty, so nothing passes')
    ok = d / 'ok-binaries.txt'
    return ([re.compile(w, re.I) for w in words],
            {x.split()[0] for x in ok.read_text().splitlines() if x.strip()} if ok.exists() else set())


def hits(text, words, where):
    return [f'{where}: "{m.group(0)}"' for w in words for m in [w.search(text)] if m]


def changed(raw, cwd):
    """(path, blob) of each file added or changed, from `git diff --raw -z --no-abbrev`."""
    parts = raw.split('\0')
    for meta, path in zip(parts[::2], parts[1::2]):
        blob, status = meta.split()[3:5]
        if status != 'D' and not meta.split()[1] == '160000':
            yield path, blob


def check_diff(diff_args, label, words, ok, cwd=None):
    """diff_args: the git command that names the change, e.g. ['diff', '--cached']."""
    bad = []
    raw = git(*diff_args, '--raw', '-z', '--no-abbrev', '--no-renames', cwd=cwd).lstrip('\n')
    for path, blob in changed(raw, cwd):
        bad += hits(path, words, f'{label}{path} (file name)')
        data = subprocess.run(['git', 'cat-file', 'blob', blob], cwd=cwd, capture_output=True, check=True).stdout
        if b'\0' in data:
            if blob not in ok:
                bad.append(f'{label}{path}: binary, look at it, then add {blob} to ok-binaries.txt')
            continue
        line = 0
        for row in git(*diff_args, *DIFF, '--', f':(top,literal){path}', cwd=cwd).split('\n'):
            at = re.match(r'@@ -\S+ \+(\d+)', row)
            if at:
                line = int(at[1])
            elif line and row.startswith('+'):
                bad += hits(row[1:], words, f'{label}{path}:{line}')
                line += 1
    return bad


def leaks(args, cwd=None):
    try:
        p = subprocess.run(['gitleaks', 'git', '--no-banner', '--redact', '-v', *args], cwd=cwd,
                           capture_output=True, text=True)
    except FileNotFoundError:
        return ['gitleaks is not installed, so secrets were not checked']
    return [] if p.returncode == 0 else [f'gitleaks (exit {p.returncode}):\n{p.stdout}{p.stderr}']


def staged(cwd=None):
    words, ok = config()
    return check_diff(['diff', '--cached'], '', words, ok, cwd) + leaks(['--staged'], cwd)


def message(text):
    return [h for n, row in enumerate(text.splitlines(), 1) if not row.startswith('#')
            for h in hits(row, config()[0], f'commit message:{n}')]


def commit_range(rng, cwd=None):
    words, ok = config()
    bad = []
    for sha in git('rev-list', rng, cwd=cwd).split():
        at = f'{sha[:9]} '
        bad += [at + h for h in message(git('show', '-s', '--format=%B', sha, cwd=cwd))]
        bad += check_diff(['show', '--format=', '-m', '--first-parent', sha], at, words, ok, cwd)
    return bad + leaks([f'--log-opts={rng}'], cwd)


def selftest():
    with tempfile.TemporaryDirectory() as t:
        conf, repo = Path(t, 'conf'), Path(t, 'repo')
        conf.mkdir()
        repo.mkdir()
        os.environ['PRIVACY_CHECK_DIR'] = str(conf)

        def refuses(f):
            try:
                f()
            except SystemExit:
                return True
            return False

        def commit(msg):
            git('add', '-A', cwd=repo)
            git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false',
                '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', msg, cwd=repo)

        def put(name, data):
            Path(repo, name).write_bytes(data)
            git('add', '-A', cwd=repo)

        git('init', '-q', cwd=repo)
        put('old.txt', b'acme was here before\n')
        assert refuses(lambda: staged(repo)), 'no list'
        (conf / 'denylist.txt').write_text('# only a comment\n')
        assert refuses(lambda: staged(repo)), 'empty list'
        (conf / 'denylist.txt').write_text('acme\n')
        commit('base')
        put('a b.txt', b'one\ntwo\n')
        assert staged(repo) == [], staged(repo)
        put('a b.txt', b'one\nfrom ACME corp\n')
        assert staged(repo) == ['a b.txt:2: "ACME"'], staged(repo)
        commit('adds it')
        put('a b.txt', b'one\n')
        assert staged(repo) == [], 'taking a word out is fine'
        commit('takes it out')
        got = commit_range('HEAD~2..HEAD', repo)
        assert len(got) == 1 and 'a b.txt:2' in got[0], f'a word removed later is still in the history: {got}'
        put('acme.md', b'x\n')
        assert len(staged(repo)) == 1, 'file name'
        commit('about Acme')
        assert len(commit_range('HEAD~1..HEAD', repo)) == 2, 'name and message'
        put('pic.png', b'\x89PNG\0\0')
        assert 'binary' in staged(repo)[0]
        (conf / 'ok-binaries.txt').write_text(git('hash-object', 'pic.png', cwd=repo).strip() + ' looked at\n')
        assert staged(repo) == []
        put('key.txt', b'token = "ghp_' + b'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dF3gH5' + b'"\n')
        assert any('gitleaks' in b for b in staged(repo)), 'secret'
    print('privacy-check: selftest ok')


def main(argv):
    if argv == ['selftest']:
        return selftest()
    if argv == ['staged']:
        bad = staged()
    elif len(argv) == 2 and argv[0] == 'message':
        bad = message(Path(argv[1]).read_text())
    elif len(argv) == 2 and argv[0] == 'range':
        bad = commit_range(argv[1])
    else:
        sys.exit(__doc__)
    if bad:
        print(*bad, sep='\n', file=sys.stderr)
        sys.exit(f'privacy-check: {len(bad)} finding(s), refused')
    print('privacy-check: clean')


if __name__ == '__main__':
    main(sys.argv[1:])
