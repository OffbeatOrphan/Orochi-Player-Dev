import json
import unittest

import versionfile


class VersionFileTest(unittest.TestCase):
    def test_round_trip_and_faults(self):
        commit = 'a' * 40
        raw = versionfile.text(
            '0.1.0',
            commit,
            {'codename-kaiju-player_amd64.deb': b'binary-bytes'},
            'https://api.github.com/repos/OffbeatOrphan/codename-kaiju-player/releases',
        )
        parsed = json.loads(raw)
        self.assertIsNone(versionfile.fault(parsed, '0.1.0'))
        self.assertEqual(versionfile.fault(parsed, '0.2.0'), 'it names Version 0.1.0')
        self.assertEqual(versionfile.tag('0.1.0'), 'v0.1.0')
        self.assertIsNotNone(versionfile.number_of_tag('v0.1.0-test.1'))
        self.assertIsNone(versionfile.number_of_tag('main'))


if __name__ == '__main__':
    unittest.main()
