"""The owner's commands for OffbeatOrphan/codename-kaiju-player: only the owner types them, with `ck-owner` in their
own terminal window (`ck-owner python3 -I ~/code/Kaiju-Player_Linux/tools/brain/release.py <open|ship|withdraw> X.Y.Z`).
Agents may only run `--practice`, which changes nothing (enforced by appguard.py).
"""
import argparse
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(os.path.dirname(os.path.dirname(HERE)), 'release')]
import cleancopy  # noqa: E402
import cleansearch  # noqa: E402
import copyproof  # noqa: E402
import freshfolder  # noqa: E402
import versionfile  # noqa: E402

REPO = versionfile.REPO
NUMBER = re.compile(r'^[0-9]+\.[0-9]+\.[0-9]+(-test\.[0-9]+)?$')


class Stop(Exception):
    pass


def check_ready(version, folder):
    if not NUMBER.fullmatch(version):
        raise Stop(f'{version!r} is no Version (use 0.1.0 or 0.1.0-test.1)')
    if why := freshfolder.refusal(HERE):
        raise Stop(why)
    if not os.path.isdir(os.path.join(folder, '.git')):
        raise Stop(f'no clean copy at {folder}: run tools/brain/cleancopy.py {version} first')
    finds = cleansearch.search(cleansearch.Repo(folder)) + cleancopy.more_finds(folder, version)
    if finds:
        raise Stop('the clean copy has finds:\n  ' + '\n  '.join(finds[:10]))
    tree = copyproof.tree_of(folder)
    verdict, detail = copyproof.ask(tree)
    if verdict != copyproof.YES:
        raise Stop(f'clean copy tree {tree[:12]} is not proven in {copyproof.LAIR} ({verdict}: {detail})')
    return tree


def main(argv=None):
    ap = argparse.ArgumentParser(prog='release.py')
    ap.add_argument('word', choices=('open', 'ship', 'withdraw'))
    ap.add_argument('number')
    ap.add_argument('--practice', action='store_true')
    a = ap.parse_args(argv)
    folder = os.path.expanduser(cleancopy.FOLDER)
    try:
        if a.word in ('open', 'ship'):
            tree = check_ready(a.number, folder)
            if a.practice:
                print(f'Practice ok for {a.word} {a.number}: clean copy {tree[:12]} is proven and clean; nothing pushed.')
                return 0
            branch = f'release-{a.number}'
            if a.word == 'open':
                subprocess.run(['git', '-C', folder, 'push', 'origin', f'HEAD:refs/heads/{branch}'], check=True)
                subprocess.run(['gh', 'pr', 'create', '-R', REPO, '--head', branch, '--base', 'main',
                                '--title', f'{cleancopy.APP_NAME} {a.number}',
                                '--body', f'Release {a.number}'], check=True)
            else:
                tag = versionfile.tag(a.number)
                subprocess.run(['git', '-C', folder, 'push', 'origin', 'HEAD:refs/heads/main'], check=True)
                subprocess.run(['git', '-C', folder, 'tag', '-a', tag, '-m', f'{cleancopy.APP_NAME} {a.number}'], check=True)
                subprocess.run(['git', '-C', folder, 'push', 'origin', f'refs/tags/{tag}'], check=True)
        elif a.word == 'withdraw':
            branch = f'release-{a.number}'
            if a.practice:
                print(f'Practice ok for withdraw {a.number}: would delete branch {branch} in {REPO}; nothing changed.')
                return 0
            subprocess.run(['git', '-C', folder, 'push', 'origin', f':refs/heads/{branch}'], check=True)
    except (Stop, subprocess.CalledProcessError) as e:
        print(f'release.py {a.word}: {e}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
