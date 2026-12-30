import json
import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)

import agy_guard  # noqa: E402
import apppush  # noqa: E402
import cleancopy  # noqa: E402
import cleansearch  # noqa: E402
import guard  # noqa: E402
import plainwords  # noqa: E402


class ThreeRepoBoundaryTest(unittest.TestCase):
    def test_door2_blocks_pushes_to_public_release_repos(self):
        for cmd in (
            'git push https://github.com/OffbeatOrphan/Orochi-Player.git main',
            'git -C ~/code/Orochi-Player push origin main',
            'git push https://github.com/OffbeatOrphan/Codename-Kaiju.git main',
            'ck-owner python3 -I ~/code/Orochi-Player-Dev/tools/brain/release.py open 0.1.0',
            'python3 -I tools/brain/release.py open 0.1.0',
            'git push --force origin feature-x',
            'git push origin v0.1.0',
            'gh release create v0.1.0',
        ):
            out = agy_guard.decide({
                'toolCall': {'name': 'run_command', 'args': {'CommandLine': cmd}},
                'cwd': REPO,
                'conversationId': 'test-session',
            })
            self.assertEqual(out.get('decision'), 'deny', f'Expected guard to refuse: {cmd}')

    def test_door2_allows_practice_and_normal_branch_work(self):
        for cmd in (
            'python3 -I tools/brain/release.py open 0.1.0 --practice',
            'git status -s',
            f'git -C {REPO} push origin feat/mvp',
        ):
            out = agy_guard.decide({
                'toolCall': {'name': 'run_command', 'args': {'CommandLine': cmd}},
                'cwd': REPO,
                'conversationId': 'test-session',
            })
            self.assertEqual(out, {}, f'Expected guard to allow: {cmd} (got {out})')

    def test_door2_blocks_question_boxes(self):
        out = agy_guard.decide({
            'toolCall': {'name': 'ask_question', 'args': {'questions': []}},
            'cwd': REPO,
            'conversationId': 'test-session',
        })
        self.assertEqual(out.get('decision'), 'deny')

    def test_clean_words_block_internal_repo_names(self):
        with open(os.path.join(HERE, 'clean-words.txt'), encoding='utf-8') as f:
            raw = f.read()
        rows = [line.split('|', 2) for line in raw.splitlines() if line.strip() and not line.startswith('#')]
        self.assertIn("the working repo's name", [row[1].strip() for row in rows])
        rules = [rx for _, what, rx in cleansearch._word_list() if "repo's" in what]
        for text, blocked in (
            ('See Orochi-Player-Dev for details', True),
            ('OffbeatOrphan/Orochi-Player-Dev/pull/1', True),
            ('Saved in Orochi-Player-Private-Notes', True),
            ('See Kaiju-Player for details', True),
            ('See Kaiju-Player_Linux for details', True),
            ('Orochi Player plays via Pulse Hunt.', False),
            ('https://github.com/OffbeatOrphan/Orochi-Player/releases', False),
            ('orochi-player_amd64.deb', False),
        ):
            self.assertEqual(any(rx.search(text.lower().encode()) for rx in rules), blocked, text)
            # If local private-words exist on this workstation, run full cleansearch.Text check too
            if os.path.isfile(os.path.expanduser(cleansearch.PRIVATE_WORDS)):
                self.assertEqual(bool(cleansearch.search(cleansearch.Text('readme', text))), blocked, text)

    def test_cleancopy_strips_lair_only_files_and_edits_ci(self):
        files = cleancopy.app_files('HEAD', REPO)
        for forbidden in ('CLAUDE.md', 'GLOSSARY.md', '.agents/hooks.json', '.claude/settings.json',
                          '.githooks/pre-push', '.github/workflows/clean-copy-proof.yml', 'tools/brain/guard.py'):
            self.assertNotIn(forbidden, files)
        for expected in ('README.md', 'LICENSE', 'SECURITY.md', 'DEVELOPING.md',
                         'release/versionfile.py', '.github/workflows/ci.yml'):
            self.assertIn(expected, files)
        ci_text = files['.github/workflows/ci.yml'][1].decode('utf-8')
        self.assertNotIn('tools/brain/check.sh', ci_text)
        self.assertIn('needs: [app, release]', ci_text)
        readme_text = files['README.md'][1].decode('utf-8')
        self.assertNotIn('docs/adr', readme_text)
        with tempfile.TemporaryDirectory(prefix='kp-test-copy-') as top:
            dest = os.path.join(top, 'copy')
            sha = cleancopy.make('0.1.0', 'HEAD', dest, REPO)
            self.assertEqual(len(sha), 40)
            self.assertTrue(os.path.isfile(os.path.join(dest, '.git', 'hooks', 'pre-push')))
            self.assertEqual(cleancopy.broken_links(dest), [])
            self.assertEqual(plainwords.finds(dest, '0.1.0', words_from=REPO), [])

    def test_workflow_names_with_a_colon_are_quoted(self):
        # An unquoted `name: Codename: ...` is not valid YAML: GitHub then runs none of the workflow's jobs.
        folder = os.path.join(REPO, '.github', 'workflows')
        for file in sorted(os.listdir(folder)):
            with open(os.path.join(folder, file), encoding='utf-8') as f:
                for n, line in enumerate(f, 1):
                    key, _, value = line.strip().removeprefix('- ').partition(': ')
                    if key == 'name' and value[:1] not in ('"', "'"):
                        self.assertNotIn(': ', value, f'{file}:{n} needs quotes')

    def test_clean_copy_proof_matches_ci_app_checks_without_cache(self):
        with open(os.path.join(REPO, '.github', 'workflows', 'ci.yml'), encoding='utf-8') as f:
            ci = f.read()
        with open(os.path.join(REPO, '.github', 'workflows', 'clean-copy-proof.yml'), encoding='utf-8') as f:
            proof = f.read()
        # Both workflows run the exact same app check commands and Linux package list.
        for block in (
            'TAURI_APT_PACKAGES: libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev mpv',
            '      - name: The screens\n        run: |\n          npm ci --ignore-scripts --no-audit --no-fund\n          npm test\n          npm run build\n',
            '      - name: Titan Tree and the window\n        run: |\n          cargo fmt --all --check\n          cargo clippy --workspace --tests --locked -- -D warnings\n          cargo test --workspace --locked\n',
        ):
            self.assertIn(block, ci)
            self.assertIn(block, proof)
        # CI pins actions/cache by 40-char commit SHA; proof never reuses a branch's build cache.
        self.assertRegex(ci, r'uses: actions/cache@[0-9a-f]{40}\b')
        self.assertNotIn('actions/cache', proof)
        self.assertIn('permissions:\n  contents: read\n', ci)
        self.assertIn('permissions:\n  contents: read\n', proof)


if __name__ == '__main__':
    unittest.main()
