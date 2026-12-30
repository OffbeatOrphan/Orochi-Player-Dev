import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import plainwords  # noqa: E402


class CoreMessagesTest(unittest.TestCase):
    def finds(self, code, path='src/titan-tree/src/problem.rs'):
        """What the check says of a repo with this one file in it."""
        with tempfile.TemporaryDirectory(prefix='op-test-words-') as repo:
            os.makedirs(os.path.dirname(os.path.join(repo, path)))
            with open(os.path.join(repo, path), 'w', encoding='utf-8') as f:
                f.write(code)
            subprocess.run(['git', '-C', repo, 'init', '-q'], check=True)
            subprocess.run(['git', '-C', repo, 'add', '.'], check=True)
            return [found.partition(': say it')[0] for found in plainwords.finds(repo, '0.1.0')]

    def test_our_own_word_in_a_message_is_found_on_its_line(self):
        for code, line in (
            ('match self {\n    Self::Broken => "Titan Tree did not answer.",\n}', 2),
            ('mpv.say("Asking Titan Tree…").await;', 1),
            ('facts.push(format!("{minutes} min in Titan Tree"));', 1),
            ('let one_word_alone = "Titan Tree";', 1),
            ('let quote = \'"\';\nlet said = "Titan Tree \\"stopped\\".";', 2),
            ('let address = "http://localhost";\nlet said = r#"The "Titan Tree" stopped."#;', 2),
            ('let said = "It is Titan \\\n    Tree that stopped.";', 1),
            ('#[doc = "[x]"]\nlet said = "Titan Tree";', 2),
        ):
            with self.subTest(code):
                self.assertEqual(self.finds(code), [f'src/titan-tree/src/problem.rs:{line}: our own word "Titan Tree"'])

    def test_the_window_is_read_too(self):
        self.assertEqual(self.finds('Err("Titan Tree stopped.".into())', 'src-tauri/src/lib.rs'),
                         ['src-tauri/src/lib.rs:1: our own word "Titan Tree"'])

    def test_the_codes_own_words_are_not_read(self):
        for code in (
            '//! Titan Tree, and "Titan Tree" too.',
            '/* "Titan Tree" */ fn open<\'a>(name: &\'a str) {}',
            '#[serde(rename = "Titan Tree")]\nstruct Answer;',
            'client.build()\n    .expect("Titan Tree starts");',
            'io::Error::new(\n    ErrorKind::NotFound,\n    "Titan Tree has no folder",\n)',
            'let fine = "Pulse Hunt found nothing in Codename: Kaiju.";',
        ):
            with self.subTest(code):
                self.assertEqual(self.finds(code), [])


if __name__ == '__main__':
    unittest.main()
