"""prwatch.py as an agent runs it, with stand-in `gh` and `git` that give one answer after another.

    python3 -I -m unittest discover -s tools/brain -p 'test_prwatch.py'
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import prwatch  # noqa: E402

OLD, NEW = 'a' * 40, 'b' * 40
STAND_IN = '''#!/bin/sh
echo "$*" >> "$KP_ANSWERS/asked"
n="$(grep -c '' "$KP_ANSWERS/asked")"
[ -f "$KP_ANSWERS/$n" ] || n=last
[ -s "$KP_ANSWERS/$n" ] || { echo "no answer from GitHub" >&2; exit 1; }
cat "$KP_ANSWERS/$n"
'''


STAND_IN_GIT = '''#!/bin/sh
echo "$*" >> "$KP_ANSWERS/git_asked"
n="$(grep -c '' "$KP_ANSWERS/git_asked")"
[ -f "$KP_ANSWERS/git_$n" ] || n=last
if [ -f "$KP_ANSWERS/git_fail_$n" ]; then
  echo "fatal: could not read from remote" >&2
  exit 128
fi
cat "$KP_ANSWERS/git_$n"
'''


def answer(commit=NEW, state='OPEN', mergeable='MERGEABLE', branch='feature-x', cross=False, head_repo=prwatch.REPO, other=(), **ends):
    """What `gh pr view --json` gives: every required check passed but those in `ends` (app='FAILURE', brain=None: running,
    release='absent')."""
    checks = list(other)
    for name in prwatch.required():
        end = ends.get(name.rpartition(' ')[2] if ':' in name else 'all', 'SUCCESS')
        if end != 'absent':
            checks.append({'name': name, 'status': 'COMPLETED' if end else 'IN_PROGRESS', 'conclusion': end or '',
                           'startedAt': '2026-12-30T12:00:00Z', 'completedAt': '2026-12-30T12:05:00Z' if end else None})
    owner, _, repo_name = (head_repo or '').partition('/')
    return {'number': 14, 'title': 'A title', 'state': state, 'isDraft': False, 'mergeable': mergeable,
            'isCrossRepository': cross,
            'headRepository': {'name': repo_name, 'nameWithOwner': head_repo} if head_repo else None,
            'headRepositoryOwner': {'login': owner} if owner else None,
            'headRefName': branch, 'headRefOid': commit, 'statusCheckRollup': checks}


class PrwatchTest(unittest.TestCase):
    def run_it(self, answers, *args, remote=(NEW,), branch='feature-x', repo=prwatch.REPO):
        """(the exit code, the lines printed, what `gh` was asked) with `answers` and `remote` branch commits given in turn."""
        with tempfile.TemporaryDirectory(prefix='kp-prwatch-') as top:
            for i, given in enumerate(answers, 1):
                for name in {str(i), 'last'} if i == len(answers) else {str(i)}:
                    with open(os.path.join(top, name), 'w', encoding='utf-8') as f:
                        f.write(json.dumps(given) if given else '')
            for i, sha in enumerate(remote, 1):
                for name in {str(i), 'last'} if i == len(remote) else {str(i)}:
                    if sha is None:
                        with open(os.path.join(top, f'git_fail_{name}'), 'w', encoding='utf-8') as f:
                            f.write('1')
                    else:
                        with open(os.path.join(top, f'git_{name}'), 'w', encoding='utf-8') as f:
                            f.write(f'{sha}\trefs/heads/{branch}\n' if sha else '')
            for prog, body in (('gh', STAND_IN), ('git', STAND_IN_GIT)):
                path = os.path.join(top, prog)
                with open(path, 'w', encoding='utf-8') as f:
                    f.write(body)
                os.chmod(path, 0o755)
            done = subprocess.run([sys.executable, '-I', os.path.join(HERE, 'prwatch.py'), '14', *args], capture_output=True, text=True,
                                  timeout=60, env={**os.environ, 'PATH': f"{top}:{os.environ['PATH']}", 'KP_ANSWERS': top})
            self.assertEqual(done.stderr, '')
            with open(os.path.join(top, 'asked'), encoding='utf-8') as f:
                asked = f.read().splitlines()
            git_log = os.path.join(top, 'git_asked')
            if os.path.exists(git_log):
                with open(git_log, encoding='utf-8') as f:
                    git_asked = f.read().splitlines()
            else:
                git_asked = []
        self.assertTrue(all(a.startswith('pr view 14 -R OffbeatOrphan/Orochi-Player-Dev --json ') for a in asked), asked)
        self.assertTrue(all(a == f'ls-remote -- https://github.com/{repo}.git refs/heads/{branch}' for a in git_asked), git_asked)
        return done.returncode, done.stdout.splitlines(), asked

    def now(self, given, remote=(NEW,), branch='feature-x', repo=prwatch.REPO):
        code, lines, _ = self.run_it([given], '--now', remote=remote, branch=branch, repo=repo)
        self.assertEqual(len(lines), 1)
        return code, lines[0]

    def test_one_look(self):
        old_failure = {'name': 'Small tests', 'status': 'COMPLETED', 'conclusion': 'FAILURE', 'completedAt': '2026-12-30T11:00:00Z'}
        zero_completed = {'name': 'Small tests', 'status': 'COMPLETED', 'conclusion': 'FAILURE', 'startedAt': '2026-12-30T12:10:00Z',
                          'completedAt': '0001-01-01T00:00:00Z'}
        run_again = {'name': 'Small tests: app', 'status': 'QUEUED', 'conclusion': '', 'startedAt': '0001-01-01T00:00:00Z'}
        not_required = {'name': 'Something else', 'status': 'COMPLETED', 'conclusion': 'FAILURE', 'completedAt': '2026-12-30T12:00:00Z'}
        for given, code, start, piece in (
            (answer(), 0, 'PASSED: ', NEW[:10]),
            (answer(state='MERGED'), 0, 'PASSED: ', 'merged'),
            (answer(app=None), 0, 'STILL RUNNING: ', 'Small tests: app (running)'),
            (answer(app='absent', all='absent'), 0, 'STILL RUNNING: ', 'Small tests (not started)'),
            (answer(app='FAILURE', all=None), 0, 'STILL RUNNING: ', 'without passing: Small tests: app (failure)'),
            (answer(mergeable='CONFLICTING', all='absent'), 0, 'STILL RUNNING: ', 'conflicts with main'),
            (answer(app='FAILURE', all='FAILURE'), 1, 'FAILED: ', 'Small tests: app (failure), Small tests (failure)'),
            (answer(brain='CANCELLED'), 1, 'FAILED: ', 'Small tests: brain (cancelled)'),
            (answer(brain='SKIPPED'), 1, 'FAILED: ', 'Small tests: brain (skipped)'),
            (answer(other=[old_failure, not_required]), 0, 'PASSED: ', NEW[:10]),
            (answer(other=[zero_completed]), 1, 'FAILED: ', 'Small tests (failure)'),
            (answer(other=[run_again]), 0, 'STILL RUNNING: ', 'Small tests: app (running)'),
            (None, 2, 'CANNOT TELL: ', 'no answer from GitHub'),
            ({'number': 14}, 2, 'CANNOT TELL: ', 'KeyError'),
        ):
            with self.subTest(start + piece):
                got, line = self.now(given)
                self.assertEqual((got, line[:len(start)]), (code, start), line)
                self.assertIn(piece, line)

    def test_it_waits_for_the_newest_commit(self):
        code, lines, asked = self.run_it([answer(OLD, all=None), None, answer(NEW, all='absent'), answer(NEW)], '--watch', '--every', '0.01')
        self.assertEqual((code, len(asked)), (0, 4))
        self.assertTrue(lines[-1].startswith('PASSED: ') and NEW[:10] in lines[-1], lines)
        self.assertTrue(all(line.startswith('... ') for line in lines[:-1]), lines)

    def test_it_says_when_they_fail(self):
        code, lines, _ = self.run_it([answer(all=None), answer(all='FAILURE')], '--watch', '--every', '0.01')
        self.assertEqual((code, lines[-1][:8]), (1, 'FAILED: '))

    def test_a_wrong_number_is_told_at_once(self):
        code, lines, asked = self.run_it([None], '--watch')
        self.assertEqual((code, len(asked), lines), (2, 1, ['CANNOT TELL: pull request 14: no answer from GitHub']))

    def test_time_that_runs_out_is_no_failure(self):
        code, lines, _ = self.run_it([answer(all=None)], '--watch', '--minutes', '0.005', '--every', '0.1')
        self.assertEqual(code, 0)
        self.assertRegex(lines[-1], r'^STILL RUNNING: .* \(stopped looking after 0\.005 minutes\)$')

    def test_stale_pr_right_after_push_is_still_running(self):
        code, line = self.now(answer(OLD), remote=(NEW,))
        self.assertEqual(code, 0, line)
        self.assertTrue(line.startswith('STILL RUNNING: '), line)
        self.assertIn(NEW[:10], line)
        self.assertIn(OLD[:10], line)
        code, lines, asked = self.run_it([answer(OLD), answer(NEW, all='absent'), answer(NEW)],
                                         '--watch', '--every', '0.01', remote=(NEW,))
        self.assertEqual((code, len(asked)), (0, 3), lines)
        self.assertTrue(lines[0].startswith('... ') and OLD[:10] in lines[0] and NEW[:10] in lines[0], lines)
        self.assertTrue(lines[-1].startswith('PASSED: ') and NEW[:10] in lines[-1], lines)

    def test_no_branch_answer_stays_cannot_tell(self):
        code, line = self.now(answer(NEW), remote=(None,))
        self.assertEqual(code, 2, line)
        self.assertTrue(line.startswith('CANNOT TELL: '), line)
        code, lines, asked = self.run_it([answer(NEW)], '--watch', remote=(None,))
        self.assertEqual((code, len(asked)), (2, 1), lines)
        self.assertTrue(lines[-1].startswith('CANNOT TELL: '), lines)
        code, lines, _ = self.run_it([answer(OLD), answer(NEW)], '--watch', '--minutes', '0.005', '--every', '0.01',
                                     remote=(NEW, None))
        self.assertEqual(code, 2, lines)
        self.assertTrue(lines[-1].startswith('CANNOT TELL: '), lines)

    def test_gone_branch_after_merge_or_on_open_pr(self):
        code, line = self.now(answer(state='MERGED'), remote=('',))
        self.assertEqual(code, 0, line)
        self.assertTrue(line.startswith('PASSED: ') and 'merged' in line, line)
        code, line = self.now(answer(OLD, state='MERGED'), remote=(NEW,))
        self.assertEqual(code, 0, line)
        self.assertTrue(line.startswith('PASSED: ') and OLD[:10] in line and 'merged' in line, line)
        code, line = self.now(answer(NEW), remote=('',))
        self.assertEqual(code, 0, line)
        self.assertTrue(line.startswith('PASSED: ') and NEW[:10] in line, line)

    def test_watch_ends_at_once_when_closed_or_merged(self):
        for state in ('CLOSED', 'MERGED'):
            with self.subTest(state):
                code, lines, asked = self.run_it([answer(state=state, app='absent', all='absent')],
                                                 '--watch', '--minutes', '0.02', '--every', '0.05', remote=('',))
                self.assertEqual((code, len(asked)), (2, 1), lines)
                self.assertTrue(lines[-1].startswith('CANNOT TELL: '), lines)
                self.assertIn(state.lower(), lines[-1])
                self.assertNotIn('waiting for', lines[-1])
                self.assertNotIn('stopped looking after', lines[-1])
        code, lines, asked = self.run_it([answer(state='CLOSED', app='FAILURE', all='absent')],
                                         '--watch', '--minutes', '0.02', '--every', '0.05', remote=('',))
        self.assertEqual((code, len(asked)), (1, 1), lines)
        self.assertTrue(lines[-1].startswith('FAILED: ') and 'closed' in lines[-1], lines)
        code, lines, asked = self.run_it([answer(state='OPEN', all=None), answer(state='CLOSED', all='absent')],
                                         '--watch', '--minutes', '0.02', '--every', '0.01', remote=(NEW, ''))
        self.assertEqual((code, len(asked)), (2, 2), lines)
        self.assertTrue(lines[-1].startswith('CANNOT TELL: ') and 'closed' in lines[-1], lines)
        self.assertNotIn('stopped looking after', lines[-1])

    def test_fork_pull_request_asks_the_forks_repo(self):
        fork = 'someone/Orochi-Player-Dev'
        code, line = self.now(answer(NEW, branch='main', cross=True, head_repo=fork), remote=(NEW,), branch='main', repo=fork)
        self.assertEqual(code, 0, line)
        self.assertTrue(line.startswith('PASSED: ') and NEW[:10] in line, line)
        code, line = self.now(answer(OLD, branch='main', cross=True, head_repo=fork), remote=(NEW,), branch='main', repo=fork)
        self.assertEqual(code, 0, line)
        self.assertTrue(line.startswith('STILL RUNNING: ') and NEW[:10] in line and OLD[:10] in line, line)
        code, line = self.now(answer(NEW, branch='fork-fix', cross=True, head_repo=None), remote=(NEW,), branch='fork-fix', repo=fork)
        self.assertEqual(code, 2, line)
        self.assertTrue(line.startswith('CANNOT TELL: '), line)

    def test_null_state_stays_cannot_tell(self):
        code, line = self.now(answer(state=None))
        self.assertEqual(code, 2, line)
        self.assertTrue(line.startswith('CANNOT TELL: '), line)


if __name__ == '__main__':
    unittest.main()
