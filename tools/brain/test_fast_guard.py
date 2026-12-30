"""fast_guard.py on small repos made here. The home addresses in here are built from parts: this repo is public.

    python3 -I -m unittest discover -s tools/brain -p 'test_fast_guard.py'
"""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
import fast_guard  # noqa: E402


def dotted(*parts):
    return '.'.join(map(str, parts))


HOMES = [dotted(10, 0, 0, 7), dotted(172, 16, 0, 1), dotted(172, 31, 255, 254), dotted(192, 168, 1, 20)]
FINE = ['192.0.2.7', '198.51.100.7', '203.0.113.7', '127.0.0.1', '8.8.8.8', '172.15.0.1', '172.32.0.1', '192.169.1.1', '110.0.0.7',
        '1.10.0.0.7', '10.0.22621.1', '10.0.0', 'version 10.4.2']


class HomeAddressTest(unittest.TestCase):
    def setUp(self):
        top = tempfile.TemporaryDirectory(prefix='kp-fast-')
        self.addCleanup(top.cleanup)
        self.origin, self.repo = os.path.join(top.name, 'origin.git'), os.path.join(top.name, 'repo')
        subprocess.run(['git', 'init', '-q', '--bare', '-b', 'main', self.origin], check=True)
        subprocess.run(['git', 'init', '-q', '-b', 'main', self.repo], check=True)
        self.named()
        self.git('remote', 'add', 'origin', self.origin)
        self.commit('first', {'a.txt': 'one\n'})
        self.git('push', '-q', 'origin', 'main')

    def named(self):
        self.git('config', 'user.name', 'T')
        self.git('config', 'user.email', 't@example.com')

    def git(self, *args):
        return subprocess.run(['git', '-C', self.repo, *args], check=True, capture_output=True, text=True).stdout.strip()

    def write(self, name, text):
        with open(os.path.join(self.repo, name), 'w', encoding='utf-8') as f:
            f.write(text)

    def commit(self, message, files=()):
        for name, text in dict(files).items():
            self.write(name, text)
        self.git('add', '-A')
        self.git('commit', '-q', '--allow-empty', '-m', message)
        return f"commit {self.git('rev-parse', 'HEAD')[:10]}"

    def finds(self):
        found = fast_guard.home_addresses(self.repo, fast_guard.changed_files(self.repo))
        self.assertFalse([f for f in found if any(home in f for home in HOMES)], 'an address was shown')
        return found

    def test_which_addresses(self):
        for home in HOMES:
            for text in (home, f'http://{home}:8080/x', f'"{home}"', f'{home}/24', f'At {home}.'):
                self.assertTrue(fast_guard.HOME_ADDRESS.search(text.encode()), 'a home address was not seen')
        for text in FINE:
            self.assertFalse(fast_guard.HOME_ADDRESS.search(text.encode()), text)

    def test_in_a_file_not_committed_yet(self):
        self.write('b.txt', f'x\ny {HOMES[0]}\n')
        self.assertEqual(self.finds(), ['b.txt:2'])

    def test_in_a_files_name(self):
        commit = self.commit('add', {f'{HOMES[0]}.txt': 'x\n'})
        self.assertEqual(self.finds(), ["a changed file's name", f"{commit}, a file's name"])

    def test_empty_file_named_with_address_and_removed_later(self):
        first = self.commit('add empty', {f'{HOMES[0]}.empty': ''})
        os.remove(os.path.join(self.repo, f'{HOMES[0]}.empty'))
        self.git('add', '-A')
        self.git('commit', '-q', '-m', 'remove empty')
        self.assertEqual(self.finds(), [f"{first}, a file's name"])

    def test_octopus_merge_adding_address(self):
        p1 = self.git('rev-parse', 'HEAD')
        self.git('switch', '-q', '-c', 'b1')
        self.commit('b1', {'f1.txt': '1\n'})
        p2 = self.git('rev-parse', 'HEAD')
        self.git('switch', '-q', 'main')
        self.git('switch', '-q', '-c', 'b2')
        self.commit('b2', {'f2.txt': '2\n'})
        p3 = self.git('rev-parse', 'HEAD')
        self.git('switch', '-q', 'main')
        self.write('octo.txt', f'{HOMES[0]}\n')
        self.git('add', '-A')
        tree = self.git('write-tree')
        octo = self.git('commit-tree', tree, '-p', p1, '-p', p2, '-p', p3, '-m', 'octo')
        self.git('reset', '-q', '--hard', octo)
        os.remove(os.path.join(self.repo, 'octo.txt'))
        self.git('add', '-A')
        self.git('commit', '-q', '-m', 'clean octo')
        self.assertEqual(self.finds(), [f'commit {octo[:10]}, octo.txt:1'])

    def test_taken_out_again_in_a_later_commit(self):
        first = self.commit('add', {'b.txt': f'x\n{HOMES[3]}\nz\n'})
        self.commit('take out', {'b.txt': 'x\nz\n'})
        self.assertEqual(self.finds(), [f'{first}, b.txt:2'])

    def test_in_a_message_and_in_a_file_git_takes_for_no_text(self):
        message = self.commit(f'tried it\n\non {HOMES[1]}')
        binary = self.commit('data', {'c.bin': f'\0\0{HOMES[2]}\0'})
        self.assertEqual(self.finds(), ['c.bin:1', f'{binary}, c.bin:1', f'{message}, its message, line 3'])

    def test_a_line_that_looks_like_a_diffs_header(self):
        commit = self.commit('add', {'b.txt': f'++ b/other.txt\n@@ -1 +1 @@\n{HOMES[0]}\n'})
        self.assertEqual(self.finds(), ['b.txt:3', f'{commit}, b.txt:3'])

    def test_what_a_merge_itself_adds(self):
        self.git('switch', '-q', '-c', 'side')
        self.commit('side', {'a.txt': 'side\n'})
        self.git('switch', '-q', 'main')
        self.commit('main', {'a.txt': 'main\n'})
        subprocess.run(['git', '-C', self.repo, 'merge', '-q', 'side'], capture_output=True)
        merge = self.commit('merged', {'a.txt': f'both\n{HOMES[0]}\n'})
        self.commit('take out', {'a.txt': 'both\n'})
        self.assertEqual(self.finds(), [f'{merge}, a.txt:2'])

    def test_what_github_has_is_not_searched_again(self):
        self.commit('already there', {'b.txt': f'{HOMES[0]}\n'})
        self.commit('taken out', {'b.txt': 'x\n'})
        self.git('push', '-q', 'origin', 'main')
        self.git('switch', '-q', '-c', 'mine')
        self.commit('mine', {'c.txt': '192.0.2.1\n'})
        self.assertEqual(self.finds(), [])

    def test_git_that_gives_no_answer_is_no_yes(self):
        with self.assertRaises(fast_guard.CannotLook):
            fast_guard.home_addresses(os.path.dirname(self.repo), [])

    def test_the_push_itself_is_refused(self):
        """Through the hook, as a push runs it: a copy of this checkout, with a commit that a later one undoes."""
        copy = os.path.join(self.repo, 'copy')
        subprocess.run(['git', 'clone', '-q', REPO, copy], check=True)
        shutil.copy(os.path.join(HERE, 'fast_guard.py'), os.path.join(copy, 'tools', 'brain', 'fast_guard.py'))
        self.repo = copy
        self.named()
        self.git('config', 'core.hooksPath', '.githooks')
        self.git('remote', 'set-url', '--push', 'origin', self.origin)
        self.git('switch', '-q', '-c', 'mine')
        self.git('update-ref', 'refs/remotes/origin/main', 'HEAD')  # only what is committed here counts as changed: no Rust to build
        first = self.commit('add', {'docs/x.md': f'see\n{HOMES[3]}\n'})
        self.commit('take out', {'docs/x.md': 'see\n'})
        push = self.push()
        self.assertNotEqual(push.returncode, 0)
        self.assertIn(f'a home address: {first}, docs/x.md:2\n', push.stderr)
        self.assertIn('192.0.2.1', push.stderr)
        self.assertNotIn(HOMES[3], push.stderr + push.stdout)
        self.git('reset', '-q', '--soft', 'HEAD~2')
        self.commit('anew')
        self.assertNotIn('a home address', self.push().stderr)

    def push(self):
        return subprocess.run(['git', '-C', self.repo, 'push', 'origin', 'mine'], capture_output=True, text=True)


class ToolsTest(unittest.TestCase):
    """Which programs run for which files; what they say is theirs."""

    def ran(self, files, modules):
        with tempfile.TemporaryDirectory(prefix='kp-fast-') as repo:
            for name in ('Cargo.toml', *files):
                os.makedirs(os.path.dirname(os.path.join(repo, name)), exist_ok=True)
                with open(os.path.join(repo, name), 'w', encoding='utf-8'):
                    pass
            if modules:
                os.mkdir(os.path.join(repo, 'node_modules'))
            done = subprocess.CompletedProcess([], 1, 'what it said', '')
            with (mock.patch.object(fast_guard.subprocess, 'run', return_value=done) as run,
                  mock.patch.object(fast_guard, 'home_addresses', return_value=[]),
                  mock.patch.object(fast_guard.cleancopy, 'in_app', return_value=False),  # its search has tests of its own
                  mock.patch.object(fast_guard.plainwords, 'finds', return_value=[]),
                  mock.patch.object(fast_guard.shutil, 'which', return_value='/x')):
                errors = fast_guard.run_checks(repo, files)
            commands = [' '.join(c.args[0]) for c in run.call_args_list]
            self.assertEqual(len([e for e in errors if e.endswith('failed:\nwhat it said')]), len(commands), errors)
            return commands

    def test_rust_is_checked_as_github_does(self):
        with open(os.path.join(REPO, '.github', 'workflows', 'ci.yml'), encoding='utf-8') as f:
            ci = f.read()
        commands = self.ran(['src/x.rs'], modules=True)
        self.assertEqual(len(commands), 2)
        for command in commands:
            self.assertIn(f'          {command}\n', ci)

    def test_the_screens_are_type_checked_when_the_modules_are_there(self):
        self.assertEqual(self.ran(['ui/src/x.tsx'], modules=True), ['npx --no-install tsc'])
        self.assertEqual(self.ran(['ui/src/x.tsx'], modules=False), [])
        self.assertEqual(self.ran(['docs/x.md'], modules=True), [])


if __name__ == '__main__':
    unittest.main()
