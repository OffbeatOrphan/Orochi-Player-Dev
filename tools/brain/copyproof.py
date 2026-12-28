"""The proof of the app's clean copy: verifies on GitHub in OffbeatOrphan/Kaiju-Player_Linux that clean-copy-proof.yml
passed on the exact Git tree of the clean copy before anything goes to OffbeatOrphan/codename-kaiju-player.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cleancopy  # noqa: E402

LAIR = 'OffbeatOrphan/Kaiju-Player_Linux'
WORKFLOW = 'clean-copy-proof.yml'
EVENTS = ('push', 'workflow_dispatch')
YES, NO, RUNNING, CANNOT_TELL = 'Yes', 'No', 'Still running', 'Cannot tell'
EXITS = {YES: 0, NO: 1, CANNOT_TELL: 2, RUNNING: 3}
SAID = re.compile(r'(The copy is|Proven copy) ([0-9a-f]{40})')
PAGE = 100


def gh_api(endpoint):
    r = subprocess.run(['gh', 'api', endpoint], capture_output=True, text=True, timeout=30, stdin=subprocess.DEVNULL)
    if r.returncode:
        raise RuntimeError(r.stderr.strip() or f'gh api {endpoint} exited {r.returncode}')
    return json.loads(r.stdout)


def tree_of(folder, commit='HEAD'):
    return cleancopy.git(folder, 'rev-parse', '--verify', f'{commit}^{{tree}}').decode().strip()


def tree_at(commit):
    with tempfile.TemporaryDirectory(prefix='kp-copyproof-') as top:
        folder = os.path.join(top, 'copy')
        cleancopy.make('0.0.0', commit, folder)
        return tree_of(folder)


def make(folder, tree=None):
    folder = os.path.abspath(folder)
    if os.path.lexists(folder) and (not os.path.isdir(folder) or os.listdir(folder)):
        raise cleancopy.Stop(f'{folder} is not empty')
    with tempfile.TemporaryDirectory(prefix='kp-copyproof-') as top:
        made = os.path.join(top, 'copy')
        cleancopy.make('0.0.0', folder=made)
        got = tree_of(made)
        if tree is not None and got != tree:
            raise cleancopy.Stop(f'the copy made here is {got}, not the {tree} that is being proven')
        os.makedirs(folder, exist_ok=True)
        for name in os.listdir(made):
            shutil.move(os.path.join(made, name), folder)
    return got


def listed(path, key):
    answer = gh_api(f'repos/{LAIR}/actions/{path}?per_page={PAGE}')
    return answer[key], answer['total_count'] <= len(answer[key])


def mains_own(commit):
    def at(sha):
        found = []
        for folder, name in (('', 'tools'), ('/.github/workflows', WORKFLOW)):
            there = {e['name']: e['sha'] for e in gh_api(f'repos/{LAIR}/contents{folder}?ref={sha}')}
            if not there:
                raise ValueError(f'an empty folder on {sha[:10]}')
            found.append(there.get(name))
        return found
    base_sha = gh_api(f'repos/{LAIR}/compare/main...{commit}?per_page=1')['merge_base_commit']['sha']
    right = at(base_sha)
    return None not in right and at(commit) == right


def judge(run, jobs, tree):
    url = run['html_url']
    if run['status'] != 'completed':
        return RUNNING, url
    if run['conclusion'] == 'cancelled':
        return None
    bad = [j['name'] for j in jobs if j['conclusion'] != 'success' and j['name'] != f'Proven copy {tree}']
    if run['conclusion'] != 'success':
        return NO, f"not passed: {', '.join(bad) or run['conclusion']} ({url})"
    if bad or not any(j['name'] == f'Proven copy {tree}' and j['conclusion'] == 'success' for j in jobs):
        return CANNOT_TELL, f'GitHub says the run passed, but not that every part of it did ({url})'
    return YES, url


def ask(tree):
    if not re.fullmatch('[0-9a-f]{40}', tree):
        return CANNOT_TELL, f'{tree!r} is no Git tree'
    try:
        runs, all_runs = listed(f'workflows/{WORKFLOW}/runs', 'workflow_runs')
        for run in runs:
            if run.get('event') not in EVENTS:
                continue
            jobs, all_jobs = listed(f"runs/{run['id']}/jobs", 'jobs')
            if not all_jobs:
                return CANNOT_TELL, f"run {run['id']} has more than {PAGE} jobs"
            trees = {m.group(2) for j in jobs for m in [SAID.fullmatch(j['name'])] if m}
            if tree not in trees:
                continue
            if len(trees) != 1:
                return CANNOT_TELL, f"run {run['id']} names more than one tree"
            if not mains_own(run['head_sha']):
                return NO, f"run {run['html_url']} modified tools/ or {WORKFLOW} outside main"
            ans = judge(run, jobs, tree)
            if ans is not None:
                return ans
        if not all_runs:
            return CANNOT_TELL, f'more than {PAGE} runs of {WORKFLOW}; older runs were not checked'
        return NO, f'no run of {WORKFLOW} in {LAIR} has proven tree {tree}'
    except Exception as e:  # noqa: BLE001
        return CANNOT_TELL, str(e)


def main(argv=None):
    ap = argparse.ArgumentParser(prog='copyproof.py')
    sub = ap.add_subparsers(dest='cmd', required=True)
    p_ask = sub.add_parser('ask')
    g = p_ask.add_mutually_exclusive_group(required=True)
    g.add_argument('--folder')
    g.add_argument('--commit')
    g.add_argument('--tree')
    p_make = sub.add_parser('make')
    p_make.add_argument('folder')
    p_make.add_argument('--tree')
    a = ap.parse_args(argv)
    if a.cmd == 'make':
        try:
            print(make(a.folder, a.tree))
            return 0
        except (cleancopy.Stop, OSError) as e:
            print(f'copyproof: {e}', file=sys.stderr)
            return 2
    try:
        target = a.tree or (tree_of(os.path.expanduser(a.folder)) if a.folder else tree_at(a.commit))
    except (cleancopy.Stop, OSError) as e:
        print(f'{CANNOT_TELL}: {e}')
        return EXITS[CANNOT_TELL]
    verdict, detail = ask(target)
    print(f'{verdict} ({target[:12]}): {detail}')
    return EXITS[verdict]


if __name__ == '__main__':
    sys.exit(main())
