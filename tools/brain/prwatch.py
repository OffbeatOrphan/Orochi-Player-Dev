"""How GitHub's tests stand on a pull request of Orochi-Player-Dev. It only reads: it never updates, merges or comments.

    python3 -I tools/brain/prwatch.py 14 --now                  one look
    python3 -I tools/brain/prwatch.py 14 --watch [--minutes 25]  waits until every required check has ended, or the time is up

The checks that count are those named in .github/required-checks.txt, on the pull request's newest commit, looked up anew each
time: a push while it waits starts the wait again, and while the pull request still shows an older commit than its branch on
GitHub (`git ls-remote`) it answers STILL RUNNING. `--watch` ends at once on a pull request that is closed or merged. The last
line says how it stands, and the exit code says the same:

    0  PASSED, or STILL RUNNING (also when the time is up): read the line, no exit code calls running tests a failure
    1  FAILED: one or more required checks did not pass (once the rest have ended, or the pull request closed/merged)
    2  CANNOT TELL: GitHub did not answer, there is no such pull request, or it closed/merged before checks finished
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time

REPO = 'OffbeatOrphan/Orochi-Player-Dev'
REQUIRED = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), '.github', 'required-checks.txt')
FIELDS = 'number,title,state,isDraft,mergeable,isCrossRepository,headRepository,headRepositoryOwner,headRefName,headRefOid,statusCheckRollup'
PASSED, RUNNING, FAILED, CANNOT_TELL = 'PASSED', 'STILL RUNNING', 'FAILED', 'CANNOT TELL'
EXITS = {PASSED: 0, RUNNING: 0, FAILED: 1, CANNOT_TELL: 2}
ZERO_TIME = '0001-01-01T00:00:00Z'  # Go's zero time, which gh prints when a field is unset


def required():
    with open(REQUIRED, encoding='utf-8') as f:
        return [line.strip() for line in f if line.strip() and not line.startswith('#')]


def _at(check):
    for key in ('completedAt', 'startedAt', 'createdAt'):
        value = check.get(key)
        if value and value != ZERO_TIME:
            return value
    return ''


def standing(name, checks):
    """How the check `name` stands: 'passed', 'running', 'not started' or, in GitHub's word, why it did not pass. A check that ran
    more than once counts by its newest run."""
    runs = [c for c in checks if name in (c.get('name'), c.get('context'))]
    if not runs:
        return 'not started'
    if any(c.get('status') and c['status'] != 'COMPLETED' or c.get('state') in ('PENDING', 'EXPECTED') for c in runs):
        return 'running'
    newest = max(runs, key=_at)
    ended = (newest.get('conclusion') or newest.get('state') or 'unknown').lower()
    return 'passed' if ended == 'success' else ended


def branch_repo(pr):
    """owner/name of the repo holding the pull request's branch, or raises when it cannot be known."""
    cross = pr['isCrossRepository']
    if not isinstance(cross, bool):
        raise ValueError('bad isCrossRepository')
    if not cross:
        return REPO
    head_repo = pr.get('headRepository') or {}
    owner = (pr.get('headRepositoryOwner') or {}).get('login')
    slug = head_repo.get('nameWithOwner') or (f"{owner}/{head_repo['name']}" if owner and head_repo.get('name') else '')
    if not isinstance(slug, str) or not re.fullmatch(r'[\w.-]+/[\w.-]+', slug):
        raise RuntimeError("cannot tell which repo the pull request's branch is in")
    return slug


def branch_commit(repo, branch):
    """The commit SHA of `branch` in `repo` on GitHub, '' when the branch is gone, or raises when GitHub did not answer."""
    ref = f'refs/heads/{branch}'
    done = subprocess.run(['git', 'ls-remote', '--', f'https://github.com/{repo}.git', ref], capture_output=True, text=True, timeout=60,
                          stdin=subprocess.DEVNULL, env={**os.environ, 'GIT_TERMINAL_PROMPT': '0'})
    if done.returncode:
        reason = (done.stderr.strip() or 'GitHub gave no reason').splitlines()[-1]
        raise RuntimeError(reason)
    for line in done.stdout.splitlines():
        sha, sep, name = line.partition('\t')
        if not sep or not re.fullmatch(r'[0-9a-fA-F]{40}', sha):
            raise ValueError('unexpected answer from git ls-remote')
        if name == ref:
            return sha.lower()
    return ''


def _look(number):
    """(the verdict, the line that says it, whether the pull request is already closed or merged)."""
    try:
        names = required()
        done = subprocess.run(['gh', 'pr', 'view', str(number), '-R', REPO, '--json', FIELDS], capture_output=True, text=True, timeout=60,
                              stdin=subprocess.DEVNULL)
        if done.returncode:
            return CANNOT_TELL, f"pull request {number}: {(done.stderr.strip() or 'GitHub gave no reason').splitlines()[-1]}", False
        pr = json.loads(done.stdout)
        state, head = pr['state'], pr['headRefOid']
        if not isinstance(state, str) or not state or not isinstance(head, str) or not head:
            raise ValueError('missing state or commit')
        ended = state != 'OPEN'
        if not ended:
            branch = pr['headRefName']
            if not isinstance(branch, str) or not branch:
                raise ValueError('missing branch')
            newest = branch_commit(branch_repo(pr), branch)
            if newest and newest != head.lower():
                return (RUNNING,
                        f"pull request {number} ({pr['title']}), branch {branch} is at {newest[:10]}, "
                        f"pull request still shows {head[:10]}: waiting for GitHub to update it",
                        False)
        found = {name: standing(name, pr['statusCheckRollup'] or []) for name in names}
        about = f"pull request {number} ({pr['title']}), newest commit {head[:10]}"
    except RuntimeError as e:
        return CANNOT_TELL, f'pull request {number}: {e}', False
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as e:
        return CANNOT_TELL, f'pull request {number}: {type(e).__name__}', False
    if not names:
        return CANNOT_TELL, f'{about}: .github/required-checks.txt names no check', ended
    if ended:
        about += f', {state.lower()}'
    waiting = [f'{name} ({how})' for name, how in found.items() if how in ('running', 'not started')]
    bad = [f'{name} ({how})' for name, how in found.items() if how not in ('passed', 'running', 'not started')]
    if waiting:
        if ended:
            if bad:
                return FAILED, f"{about}: {', '.join(bad)}; did not finish: {', '.join(waiting)}", ended
            return CANNOT_TELL, f"{about}: did not finish: {', '.join(waiting)}", ended
        more = f"; already ended without passing: {', '.join(bad)}" if bad else ''
        if pr.get('mergeable') == 'CONFLICTING':
            more += '; it has conflicts with main, and GitHub starts no tests until they are solved'
        return RUNNING, f"{about}: waiting for {', '.join(waiting)}{more}", ended
    if bad:
        return FAILED, f"{about}: {', '.join(bad)}", ended
    return PASSED, f'{about}: all {len(names)} required checks', ended


def look(number):
    """(the verdict, the line that says it) as GitHub has it now."""
    return _look(number)[:2]


def watch(number, minutes, every):
    """Looks until every required check has ended, the pull request is closed or merged, or `minutes` are over. A look that
    GitHub does not answer ends it only when it is the first: a wrong number is told at once."""
    end, last = time.monotonic() + minutes * 60, None
    while True:
        verdict, line, ended = _look(number)
        left = end - time.monotonic()
        if verdict in (PASSED, FAILED) or ended or left <= 0 or verdict == CANNOT_TELL and last is None:
            stopped = f' (stopped looking after {minutes:g} minutes)' if verdict == RUNNING and not ended else ''
            return verdict, line + stopped
        if line != last:
            print(f'... {line}', flush=True)
        last = line
        time.sleep(max(0, min(every, max(left, 0))))


def main(argv=None):
    ap = argparse.ArgumentParser(prog='prwatch.py', description="How GitHub's tests stand on a pull request. It only reads.")
    ap.add_argument('number', type=int, help="the pull request's number")
    how = ap.add_mutually_exclusive_group(required=True)
    how.add_argument('--now', action='store_true', help='one look')
    how.add_argument('--watch', action='store_true', help='wait until every required check has ended')
    ap.add_argument('--minutes', type=float, default=25, help='how long --watch waits (25)')
    ap.add_argument('--every', type=float, default=20, help='seconds between two looks of --watch (20)')
    a = ap.parse_args(argv)
    verdict, line = watch(a.number, a.minutes, a.every) if a.watch else look(a.number)
    print(f'{verdict}: {line}')
    return EXITS[verdict]


if __name__ == '__main__':
    sys.exit(main())
