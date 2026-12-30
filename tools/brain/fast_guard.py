"""The fast check before every push of Orochi-Player-Dev (.githooks/pre-push runs it), also run by hand while building:
  1. The clean copy's word, ticket and quote check (`cleansearch.py`) on changed files of the app, and no file in no category.
  2. Plain English in what users read (`plainwords.py`).
  3. Changed Python and JavaScript files can be read (`py_compile`, `node --check`).
  4. `tsc` when files of the screens changed and `node_modules` is there.
  5. `cargo fmt --check` and `cargo clippy`, as GitHub runs them, when Rust files changed.
  6. No address of a home network in the changed files, nor in any commit GitHub does not have yet: its message, and each line it
     adds. An address taken out again in a later commit is still public in the first one.

    python3 -I tools/brain/fast_guard.py

Known limits of 6: it looks at the commits of the branch one is on, so a push of another branch (`git push origin other`) is not
searched; an address in a picture, a packed file or a tag's message is not seen.
"""
import argparse
import os
import py_compile
import re
import shutil
import subprocess
import sys

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(REPO, 'tools', 'brain'))
import cleancopy  # noqa: E402
import cleansearch  # noqa: E402
import plainwords  # noqa: E402

SCREENS = ('ui/', 'tsconfig.json', 'package.json', 'package-lock.json')
_PART = rb'(?:25[0-5]|2[0-4]\d|1?\d?\d)'
# 10.x, 172.16 to 172.31 and 192.168.x: a home's. Those made for examples (192.0.2.x, 198.51.100.x, 203.0.113.x) and 127.x are not.
HOME_ADDRESS = re.compile(rb'(?<![\d.])(?:10\.%b|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.%b\.%b(?!\.?\d)' % (_PART, _PART, _PART))
HUNK = re.compile(rb'@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@')
TAKE_OUT = ('An address of a home network is private, and everything pushed here is public. Write one made for examples in its place '
            '(192.0.2.1). A commit that holds it must be made anew, as a later commit does not take it away: `git reset --soft <the '
            'commit before it>`, take the address out, and commit again.')


class CannotLook(Exception):
    """Git did not give what is searched for home addresses."""


def _git_paths(repo, base, diff_filter, untracked):
    paths = set()
    for args in (
        ['diff', '--name-only', f'--diff-filter={diff_filter}', f'{base}...HEAD'],
        ['diff', '--name-only', f'--diff-filter={diff_filter}', '--cached'],
        ['diff', '--name-only', f'--diff-filter={diff_filter}'],
        *([['ls-files', '--others', '--exclude-standard']] if untracked else []),
    ):
        r = subprocess.run(['git', '-C', repo, *args], capture_output=True, text=True, timeout=30)
        if r.returncode == 0:
            paths.update(p.strip() for p in r.stdout.splitlines() if p.strip())
    return paths


def changed_files(repo, base='origin/main'):
    got = _git_paths(repo, base, 'ACMR', True)
    if not got:
        r = subprocess.run(['git', '-C', repo, 'ls-files'], capture_output=True, text=True, timeout=30)
        if r.returncode == 0:
            got.update(p.strip() for p in r.stdout.splitlines() if p.strip())
    return sorted(p for p in got if os.path.isfile(os.path.join(repo, p)))


def _git(repo, *args):
    r = subprocess.run(['git', '-C', repo, '-c', 'core.quotePath=false', *args], capture_output=True, timeout=120)
    if r.returncode:
        raise CannotLook(f"the search for home addresses could not run: git {args[0]}: {r.stderr.decode(errors='replace').strip()}")
    return r.stdout


def _lines_with_address(data):
    return [n for n, line in enumerate(data.split(b'\n'), 1) if HOME_ADDRESS.search(line)]


def added(diff):
    """(the file, the line's number, the line) for each line a diff without context (`-U0`) adds, and (None, 0, name) for each file."""
    path, header, pending, lines = b'', b'', None, iter(diff.split(b'\n'))
    for line in lines:
        if line.startswith(b'diff --git '):
            if pending is not None:
                yield None, 0, pending
            header, pending = line[11:], None
        elif line.startswith(b'new file mode '):
            pending = header
        elif line.startswith(b'+++ '):
            path, pending = line[4:].strip(b'"\t').removeprefix(b'b/'), None
            yield None, 0, path
        hunk = HUNK.match(line)
        if not hunk:
            continue
        gone, at, new = int(hunk[1] or 1), int(hunk[2]), int(hunk[3] or 1)
        while gone or new:  # counted, so that an added line that looks like a header is read as a line
            line = next(lines, None)
            if line is None:
                break
            if line.startswith(b'-'):
                gone -= 1
            elif line.startswith(b'+'):
                yield path.decode(errors='replace'), at, line[1:]
                at, new = at + 1, new - 1
    if pending is not None:
        yield None, 0, pending


def home_addresses(repo, files):
    """Where a home network's address stands, never the address: in `files` as they are now, and in every commit of this branch that
    GitHub (origin) does not have yet."""
    found = []
    for p in files:
        with open(os.path.join(repo, p), 'rb') as f:
            lines = _lines_with_address(f.read())
        if HOME_ADDRESS.search(p.encode('utf-8', 'surrogateescape')):
            found.append("a changed file's name")
        else:
            found += [f'{p}:{n}' for n in lines]
    for row in _git(repo, 'rev-list', '--parents', 'HEAD', '--not', '--remotes=origin').decode().splitlines():
        parts = row.split()
        sha, mode = parts[0], 'first-parent' if len(parts) > 3 else 'remerge'
        commit = f'commit {sha[:10]}'
        found += [f'{commit}, its message, line {n}' for n in _lines_with_address(_git(repo, 'show', '-s', '--format=%B', sha))]
        # `--text`: a file Git takes for no text too; `remerge`: of a 2-parent merge only what it changed itself (octopus: first-parent)
        diff = _git(repo, 'show', '--format=', '-p', '-U0', '--text', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames',
                    f'--diff-merges={mode}', '--src-prefix=a/', '--dst-prefix=b/', sha)
        for path, n, line in added(diff):
            if HOME_ADDRESS.search(line):
                named = path is None or HOME_ADDRESS.search(path.encode())
                found.append(f"{commit}, a file's name" if named else f'{commit}, {path}:{n}')
    return found


def cargo_path():
    return os.pathsep.join(p for p in (os.path.expanduser('~/.cargo/bin'), os.environ.get('PATH')) if p)


def screens_unseen(repo, files):
    """Whether files of the screens changed but `tsc` is not there to check them."""
    return any(p.startswith(SCREENS) for p in files) and not os.path.isdir(os.path.join(repo, 'node_modules'))


def run_checks(repo, files):
    errors = []
    app_files = []
    for p in files:
        try:
            if cleancopy.in_app(p):
                app_files.append(p)
        except cleancopy.Stop as e:
            errors.append(str(e))
    if app_files:
        # The same search the clean copy gets (cleancopy's repo check): each file as it ships, after cleancopy's EDITS.
        finds = {}
        look = cleansearch._Look(finds)
        look.written = True
        look.in_repo = True
        for p in app_files:
            with open(os.path.join(repo, p), 'rb') as f:
                data = f.read()
            try:
                data = cleancopy.edited(p, data)
            except cleancopy.Stop as e:
                errors.append(str(e))
                continue
            look.bytes(f'a file name, {p}', '', p.encode('utf-8', 'surrogateescape'))
            look.file(p, p, data)
        errors.extend(finds)

    try:
        found = home_addresses(repo, files)
        errors.extend(f'a home address: {where}' for where in found)
        errors.extend([TAKE_OUT] if found else [])
    except (CannotLook, subprocess.SubprocessError) as e:
        errors.append(str(e))

    py_files = [os.path.join(repo, p) for p in files if p.endswith('.py')]
    for pf in py_files:
        try:
            py_compile.compile(pf, doraise=True)
        except py_compile.PyCompileError as e:
            errors.append(str(e))

    js_files = [os.path.join(repo, p) for p in files if p.endswith(('.js', '.mjs'))]
    if js_files and shutil.which('node'):
        for jf in js_files:
            r = subprocess.run(['node', '--check', jf], capture_output=True, text=True)
            if r.returncode != 0:
                errors.append(f'{jf}: {r.stderr.strip()}')

    if any(p.startswith(SCREENS) for p in files) and not screens_unseen(repo, files):
        r = subprocess.run(['npx', '--no-install', 'tsc'], cwd=repo, capture_output=True, text=True)
        if r.returncode != 0:
            errors.append(f'npx tsc failed:\n{r.stdout.strip() or r.stderr.strip()}')

    if any(p.endswith(('.rs', 'Cargo.toml', 'Cargo.lock')) for p in files):
        env = {**os.environ, 'PATH': cargo_path()}
        if shutil.which('cargo', path=env['PATH']):
            if os.path.isfile(os.path.join(repo, 'Cargo.toml')):
                for cmd in (['cargo', 'fmt', '--all', '--check'],
                            ['cargo', 'clippy', '--workspace', '--tests', '--locked', '--', '-D', 'warnings']):
                    r = subprocess.run(cmd, cwd=repo, env=env, capture_output=True, text=True)
                    if r.returncode != 0:
                        errors.append(f"{' '.join(cmd)} failed:\n{r.stderr.strip() or r.stdout.strip()}")

    errors.extend(plainwords.finds(repo, '0.1.0'))
    return errors


def main(argv=None):
    ap = argparse.ArgumentParser(prog='fast_guard.py')
    ap.add_argument('--base', default='origin/main')
    ap.add_argument('--files', nargs='*')
    a = ap.parse_args(argv)
    files = a.files if a.files is not None else changed_files(REPO, a.base)
    errors = run_checks(REPO, files)
    if errors:
        print('\n'.join(errors), file=sys.stderr)
        return 1
    more = '; the screens were not type-checked: no node_modules here' if screens_unseen(REPO, files) else ''
    print(f'fast_guard: ok ({len(files)} file(s) checked{more})')
    return 0


if __name__ == '__main__':
    sys.exit(main())
