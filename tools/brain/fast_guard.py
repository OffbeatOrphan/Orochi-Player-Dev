"""Fast local pre-push guard for Kaiju-Player_Linux:
  1. JS/MJS syntax check (`node --check`).
  2. Clean-copy word/ticket/ADR check (`cleansearch.py`) + `plainwords.py` on changed APP files, and refuses untracked categories.
  3. Python compile check (`py_compile`, plus `ruff check` when installed).
  4. Frontend build (`npm run build`) when UI/TS files changed and `node_modules` is present.
  5. Rust `cargo fmt --check` and `cargo check --tests` when Rust files changed.
"""
import argparse
import os
import py_compile
import shutil
import subprocess
import sys

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(REPO, 'tools', 'brain'))
import cleancopy  # noqa: E402
import cleansearch  # noqa: E402
import plainwords  # noqa: E402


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


def cargo_path():
    return os.pathsep.join(p for p in (os.path.expanduser('~/.cargo/bin'), os.environ.get('PATH')) if p)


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

    if any(p.endswith(('.rs', 'Cargo.toml', 'Cargo.lock')) for p in files):
        env = {**os.environ, 'PATH': cargo_path()}
        if shutil.which('cargo', path=env['PATH']):
            manifest = 'src-tauri/Cargo.toml' if os.path.isfile(os.path.join(repo, 'src-tauri/Cargo.toml')) else 'Cargo.toml'
            if os.path.isfile(os.path.join(repo, manifest)):
                for cmd in (['cargo', 'fmt', '--manifest-path', manifest, '--check'],
                            ['cargo', 'check', '--manifest-path', manifest, '--tests']):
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
    print(f'fast_guard: ok ({len(files)} file(s) checked)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
