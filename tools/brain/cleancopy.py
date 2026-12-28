"""Makes the app's clean copy for OffbeatOrphan/codename-kaiju-player: extracts APP files from a commit of
Kaiju-Player_Linux as one stand-in-authored commit in ~/code/codename-kaiju-player, installs the Door 1 pre-push hook
(apppush.py), and checks the copy with cleansearch.py and plainwords.py. Never pushes.

    python3 -I tools/brain/cleancopy.py VERSION [--commit C] [--folder F]
    python3 -I tools/brain/cleancopy.py VERSION --allow-new PATH...
    python3 -I tools/brain/cleancopy.py VERSION --dry-run
"""
import argparse
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import tempfile

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(REPO, 'tools', 'brain'))
import apppush  # noqa: E402
import cleansearch  # noqa: E402
import freshfolder  # noqa: E402
import plainwords  # noqa: E402

FOLDER = '~/code/' + apppush.APP.partition('/')[2]
APP_NAME = 'Codename: Kaiju Player'

APP = (
    'src/', 'src-tauri/', 'ui/', 'tests/', 'installer/', 'release/', 'scripts/',
    '.github/workflows/', 'docs/assets/',
    '.gitignore', 'Cargo.toml', 'Cargo.lock', 'DEVELOPING.md', 'INSTALLATION.md',
    'LICENSE', 'README.md', 'SECURITY.md', 'SETUP.md',
    'package.json', 'package-lock.json', 'tsconfig.json',
)
LAIR = (
    'tools/', 'docs/', '.claude/', '.agents/', '.githooks/', 'CLAUDE.md', 'GLOSSARY.md',
    '.github/workflows/clean-copy-proof.yml',
    '.github/required-checks.txt',
)

DROP = object()
EDITS = (
    ('.github/workflows/ci.yml',
     '# Three jobs side by side (app, release, brain) plus Small tests, which passes only when all three do.\n',
     '# Two jobs side by side (app, release) plus Small tests, which passes only when both do.\n'),
    ('.github/workflows/ci.yml',
     '# .github/required-checks.txt names each job: change a name there too.\n',
     ''),
    ('.github/workflows/ci.yml', re.compile(r'\n  brain:\n.*?(?=\n  small-tests:\n)', re.S), ''),
    ('.github/workflows/ci.yml', '    needs: [app, release, brain]\n', '    needs: [app, release]\n'),
    ('.github/workflows/ci.yml', '      - name: All three Small-tests jobs passed\n', '      - name: Both Small-tests jobs passed\n'),
    ('.github/workflows/ci.yml',
     '          echo "app=${{ needs.app.result }} release=${{ needs.release.result }} brain=${{ needs.brain.result }}"\n',
     '          echo "app=${{ needs.app.result }} release=${{ needs.release.result }}"\n'),
    ('.github/workflows/ci.yml', '          test "${{ needs.brain.result }}" = success\n', ''),
    ('README.md', ' The decisions behind it are in [docs/adr](docs/adr/).', ''),
    ('DEVELOPING.md',
     'How Codename: Kaiju Player is built, tested and checked, and how a Version is made.',
     'How Codename: Kaiju Player is built and tested.'),
    ('DEVELOPING.md', 'bash tools/brain/check.sh  # clean-copy and guard checks\n', ''),
    ('DEVELOPING.md', 'How a Version is made', DROP),
)


class Stop(Exception):
    pass


def git(repo, *args, env=None):
    r = subprocess.run(['git', '-C', repo, *args], capture_output=True, env={**os.environ, **(env or {})})
    if r.returncode:
        raise Stop(f"git {args[0]}: {r.stderr.decode(errors='replace').strip()}")
    return r.stdout


def listed(path, entries):
    return max((len(e) for e in entries if path == e or e.endswith('/') and path.startswith(e)), default=0)


def in_app(path):
    app, lair = listed(path, APP), listed(path, LAIR)
    if not app and not lair:
        raise Stop(f'{path} is in neither list: put it, or its folder, in APP or LAIR (tools/brain/cleancopy.py)')
    return app > lair


def edited(path, data):
    for name, old, new in EDITS:
        if name != path:
            continue
        text = data.decode()
        if new is DROP:
            changed = re.sub(rf'^## {re.escape(old)}\n.*?(?=^## |\Z)', '', text, count=1, flags=re.M | re.S)
        elif isinstance(old, str):
            changed = text.replace(old, new, 1)
        else:
            changed = old.sub(new, text, count=1)
        if changed == text:
            raise Stop(f'{path} no longer holds what an edit changes: {str(getattr(old, "pattern", old))[:80]!r} (EDITS, tools/brain/cleancopy.py)')
        data = (changed.rstrip('\n') + '\n').encode()
    return data


def app_files(commit, repo=None):
    repo = repo or REPO
    files = {}
    with tarfile.open(fileobj=io.BytesIO(git(repo, 'archive', '--format=tar', commit))) as tar:
        for m in tar:
            if m.isdir() or not in_app(m.name):
                continue
            if not m.isfile():
                raise Stop(f'{m.name} is a link: the app takes plain files only')
            files[m.name] = (0o755 if m.mode & 0o100 else 0o644, edited(m.name, tar.extractfile(m).read()))
    missing = {name for name, *_ in EDITS} - set(files)
    if missing:
        raise Stop(f"an edit names a file that is not in the app: {', '.join(sorted(missing))}")
    return files


def base_of(folder):
    if os.path.realpath(git(folder, 'rev-parse', '--show-toplevel').decode().strip()) != os.path.realpath(folder):
        raise Stop(f'{folder} is inside another Git repo: the copy goes outside every repo')
    if git(folder, 'status', '--porcelain').strip():
        raise Stop(f'{folder} has changes of its own: look at it first')
    has_commits = subprocess.run(['git', '-C', folder, 'rev-parse', '--verify', 'HEAD'], capture_output=True).returncode == 0
    if not has_commits:
        return None
    if git(folder, 'symbolic-ref', '-q', 'HEAD').strip() != b'refs/heads/main':
        raise Stop(f'{folder} is not on main: look at it first')
    pushed = git(folder, 'for-each-ref', '--format=%(objectname)', 'refs/remotes/origin/main').decode().strip() or None
    mine = git(folder, 'log', '--format=%an <%ae> %s', *([f'{pushed}..main'] if pushed else ['main'])).decode().splitlines()
    author = '{} <{}> {} '.format(*cleansearch.STAND_IN, APP_NAME)
    if len(mine) > 1 or not all(line.startswith(author) for line in mine):
        raise Stop(f'{folder} has commits that are not pushed and not a copy made here: look at them first')
    return pushed


def new_files(folder, base, files):
    if base is None:
        return []
    there = set(git(folder, 'ls-tree', '-r', '-z', '--name-only', base).decode().split('\0')[:-1])
    return sorted(set(files) - there)


WILDCARD = re.compile(r'[*?\[]')


def read_allow_new_file(path):
    try:
        with open(os.path.expanduser(path), encoding='utf-8') as f:
            lines = f.read().splitlines()
    except OSError as e:
        raise Stop(f'--allow-new-file {path}: {e.strerror or e}') from e
    return [line.strip() for line in lines if line.strip() and not line.lstrip().startswith('#')]


def check_allow_new(allow_new, added, require_all=True):
    wild = [p for p in allow_new if WILDCARD.search(p)]
    if wild:
        raise Stop(f"wildcards are not allowed in --allow-new / --allow-new-file: {', '.join(wild)}. Name each new file one by one")
    allowed = set(allow_new)
    if require_all:
        unseen = [p for p in added if p not in allowed]
        if unseen:
            raise Stop(f"{len(unseen)} file(s) would go to the app's public repo for the first time: {', '.join(unseen)}. Nothing was made. "
                       'Look at each: once it belongs there, make the copy again with --allow-new (or --allow-new-file) and every path it names')
    not_new = sorted({p for p in allow_new if p not in set(added)})
    if not_new:
        raise Stop(f"path(s) in --allow-new / --allow-new-file are not new: {', '.join(not_new)}. Nothing was made")


def make(version, commit='HEAD', folder=FOLDER, repo=None, allow_new=()):
    repo = repo or REPO
    if not re.fullmatch(r'\d+\.\d+\.\d+(-test\.\d+)?', version):
        raise Stop(f'{version} is no Version: 0.1.0 or 0.1.0-test.1')
    folder = os.path.abspath(os.path.expanduser(folder))
    files = app_files(commit, repo)
    if os.path.lexists(folder):
        base = base_of(folder)
        check_allow_new(allow_new, new_files(folder, base, files))
    else:
        if subprocess.run(['git', '-C', os.path.dirname(folder), 'rev-parse'], capture_output=True).returncode == 0:
            raise Stop(f'{folder} is inside a Git repo: the copy goes outside every repo')
        check_allow_new(allow_new, [])
        os.makedirs(folder)
        git(folder, 'init', '-q', '-b', 'main', '--template=')
        for key, value in zip(('user.name', 'user.email'), cleansearch.STAND_IN):
            git(folder, 'config', key, value)
        base = None
    with tempfile.TemporaryDirectory(prefix='kp-cleancopy-') as tmp:
        for name, (mode, data) in files.items():
            path = os.path.join(tmp, 'app', name)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, 'wb') as f:
                f.write(data)
            os.chmod(path, mode)
        env = {f'GIT_{w}_{k}': v for w in ('AUTHOR', 'COMMITTER') for k, v in zip(('NAME', 'EMAIL'), cleansearch.STAND_IN)}
        env |= {'GIT_INDEX_FILE': os.path.join(tmp, 'index'), 'TZ': 'UTC'}
        git(folder, '-c', 'core.autocrlf=false', f'--work-tree={tmp}/app', 'add', '-A', '-f', f'{tmp}/app', env=env)
        tree = git(folder, 'write-tree', env=env).decode().strip()
        made = git(folder, 'commit-tree', tree, *(['-p', base] if base else []), '-m', f'{APP_NAME} {version}', env=env).decode().strip()
    apppush.install(folder)
    git(folder, 'update-ref', 'refs/heads/main', made)
    git(folder, 'reset', '-q', '--hard')
    return made


LINK = re.compile(r'\]\((?!\w+:|#)<?([^)#>\s]+)')


def broken_links(folder):
    out = []
    for page in git(folder, 'ls-files', '-z', '*.md').decode().split('\0')[:-1]:
        with open(os.path.join(folder, page), encoding='utf-8') as f:
            out += [f'{page}:{n}: a link to {to}, which is not here' for n, line in enumerate(f, 1) for to in LINK.findall(line)
                    if not os.path.exists(os.path.join(folder, os.path.dirname(page), to))]
    return out


def _version_issues_from_bytes(files_bytes, version):
    number, out = version.split('-')[0], []
    notes = f'release/notes/{number}.md'
    written = files_bytes.get(notes, b'').decode('utf-8').strip()
    if not written:
        out.append(f'{notes}: the notes of this Version are not written')
    for manifest in ('package.json', 'src-tauri/tauri.conf.json'):
        if manifest in files_bytes:
            own = json.loads(files_bytes[manifest].decode('utf-8')).get('version')
            if own != number:
                out.append(f'{manifest}: the number there is {own}, not {number}')
    return out


def not_ready_in_files(files, version):
    return _version_issues_from_bytes({k: v[1] for k, v in files.items()}, version)


def not_ready(folder, version):
    files_bytes = {}
    number = version.split('-')[0]
    for rel in (f'release/notes/{number}.md', 'package.json', 'src-tauri/tauri.conf.json'):
        full = os.path.join(folder, rel)
        if os.path.isfile(full):
            with open(full, 'rb') as f:
                files_bytes[rel] = f.read()
    return _version_issues_from_bytes(files_bytes, version)


def dry_run(version, commit='HEAD', folder=FOLDER, repo=None):
    repo = repo or REPO
    if not re.fullmatch(r'\d+\.\d+\.\d+(-test\.\d+)?', version):
        raise Stop(f'{version} is no Version: 0.1.0 or 0.1.0-test.1')
    folder = os.path.abspath(os.path.expanduser(folder))
    files = app_files(commit, repo)
    if os.path.lexists(folder):
        base = base_of(folder)
        added = new_files(folder, base, files)
    else:
        parent = os.path.dirname(folder)
        if os.path.isdir(parent) and subprocess.run(['git', '-C', parent, 'rev-parse'], capture_output=True).returncode == 0:
            raise Stop(f'{folder} is inside a Git repo: the copy goes outside every repo')
        base, added = None, []
    return files, base, added, not_ready_in_files(files, version)


def more_finds(folder, version):
    return broken_links(folder) + not_ready(folder, version) + plainwords.finds(folder, version)


def main(argv=None):
    ap = argparse.ArgumentParser(prog='cleancopy.py', description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('version')
    ap.add_argument('--commit', default='HEAD')
    ap.add_argument('--folder', default=FOLDER)
    ap.add_argument('--allow-new', action='extend', nargs='+', default=[], metavar='PATH')
    ap.add_argument('--allow-new-file', action='append', default=[], metavar='FILE')
    ap.add_argument('--dry-run', action='store_true')
    a = ap.parse_args(argv)
    if why := freshfolder.refusal(REPO):
        print(f'cleancopy: {why}\nNothing was made.', file=sys.stderr)
        return 2
    folder = os.path.abspath(os.path.expanduser(a.folder))
    try:
        allow_new = list(a.allow_new)
        for path in a.allow_new_file:
            allow_new.extend(read_allow_new_file(path))
    except (Stop, OSError) as e:
        print(f'cleancopy: {e}', file=sys.stderr)
        return 2
    if a.dry_run:
        try:
            files, base, added, issues = dry_run(a.version, a.commit, folder, REPO)
            if allow_new:
                check_allow_new(allow_new, added, require_all=False)
        except (Stop, OSError) as e:
            print(f'cleancopy: {e}', file=sys.stderr)
            return 2
        print(f"Dry run: {folder} from {git(REPO, 'rev-parse', a.commit).decode()[:10]} ({len(files)} files); nothing changed.")
        print(f'Edits: all {len(EDITS)} fit.')
        if added:
            print(f'New files ({len(added)}):')
            for path in added:
                print(f'  {path}')
        elif base is None:
            print('New files: none (no pushed commit yet).')
        else:
            print('New files: none.')
        if issues:
            print('Not ready:')
            for issue in issues:
                print(f'  {issue}')
        else:
            print(f"Ready: notes and version number ({a.version.split('-')[0]}) are ready.")
        return 0
    try:
        made = make(a.version, a.commit, folder, REPO, allow_new)
        more = more_finds(folder, a.version)
    except (Stop, OSError) as e:
        print(f'cleancopy: {e}', file=sys.stderr)
        return 2
    print(f"Made {folder} from {git(REPO, 'rev-parse', a.commit).decode()[:10]}: {len(git(folder, 'ls-files').splitlines())} files, commit {made}.")
    print(f'  is it proven: python3 -I tools/brain/copyproof.py ask --folder {folder}')
    return cleansearch.say(cleansearch.search(cleansearch.Repo(folder)) + more)


if __name__ == '__main__':
    sys.exit(main())
