"""How GitHub's tests stand on a pull request of Orochi-Player-Dev. It only reads: it never updates, merges or comments.

    python3 -I tools/brain/prwatch.py 14 --now                  one look
    python3 -I tools/brain/prwatch.py 14 --watch [--minutes 25]  waits until every required check has ended, or the time is up

The checks that count are those named in .github/required-checks.txt, on the pull request's newest commit, looked up anew each
time: a push while it waits starts the wait again. The last line says how it stands, and the exit code says the same:

    0  PASSED, or STILL RUNNING (also when the time is up): read the line, no exit code calls running tests a failure
    1  FAILED: every required check has ended, and one or more did not pass
    2  CANNOT TELL: GitHub did not answer, or there is no such pull request
"""
import argparse
import json
import os
import subprocess
import sys
import time

REPO = 'OffbeatOrphan/Orochi-Player-Dev'
REQUIRED = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), '.github', 'required-checks.txt')
FIELDS = 'number,title,state,isDraft,mergeable,headRefOid,statusCheckRollup'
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


def look(number):
    """(the verdict, the line that says it) as GitHub has it now."""
    try:
        names = required()
        done = subprocess.run(['gh', 'pr', 'view', str(number), '-R', REPO, '--json', FIELDS], capture_output=True, text=True, timeout=60,
                              stdin=subprocess.DEVNULL)
        if done.returncode:
            return CANNOT_TELL, f"pull request {number}: {(done.stderr.strip() or 'GitHub gave no reason').splitlines()[-1]}"
        pr = json.loads(done.stdout)
        found = {name: standing(name, pr['statusCheckRollup'] or []) for name in names}
        about = f"pull request {number} ({pr['title']}), newest commit {pr['headRefOid'][:10]}"
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as e:
        return CANNOT_TELL, f'pull request {number}: {type(e).__name__}'
    if not names:
        return CANNOT_TELL, f'{about}: .github/required-checks.txt names no check'
    if pr['state'] != 'OPEN':
        about += f", {pr['state'].lower()}"
    waiting = [f'{name} ({how})' for name, how in found.items() if how in ('running', 'not started')]
    bad = [f'{name} ({how})' for name, how in found.items() if how not in ('passed', 'running', 'not started')]
    if waiting:
        more = f"; already ended without passing: {', '.join(bad)}" if bad else ''
        if pr.get('mergeable') == 'CONFLICTING':
            more += '; it has conflicts with main, and GitHub starts no tests until they are solved'
        return RUNNING, f"{about}: waiting for {', '.join(waiting)}{more}"
    if bad:
        return FAILED, f"{about}: {', '.join(bad)}"
    return PASSED, f'{about}: all {len(names)} required checks'


def watch(number, minutes, every):
    """Looks until every required check has ended or `minutes` are over. A look that GitHub does not answer ends it only when it
    is the first: a wrong number is told at once."""
    end, last = time.monotonic() + minutes * 60, None
    while True:
        verdict, line = look(number)
        left = end - time.monotonic()
        if verdict in (PASSED, FAILED) or left <= 0 or verdict == CANNOT_TELL and last is None:
            return verdict, line + (f' (stopped looking after {minutes:g} minutes)' if verdict == RUNNING else '')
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
