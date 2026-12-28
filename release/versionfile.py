"""The Version file's format for Codename: Kaiju Player: a JSON asset of a Version's GitHub Release,
draft or published, naming the Version's number, its commit, the Release's packaged files by SHA-256 fingerprint,
and where to look for Versions (`place`). Standard library only.
"""
import hashlib
import json
import re

FILE = 'codename-kaiju-player-version.json'
PARTS = {'deb': 'codename-kaiju-player_amd64.deb'}
REPO = 'OffbeatOrphan/codename-kaiju-player'
IMAGE = 'ghcr.io/offbeatorphan/codename-kaiju-player'
NUMBER = re.compile(r'^(\d+\.\d+\.\d+)(-test\.\d+)?$')
DIGEST = r'sha256:[0-9a-f]{64}'


def tag(number):
    """The Git tag of Version `number`: v0.1.0, v0.1.0-test.1."""
    return 'v' + number


def number_of_tag(name):
    """The NUMBER match of the Version tag `name` (v0.1.0, v0.1.0-test.1), or None when it is not one."""
    return NUMBER.match(name[1:]) if name.startswith('v') else None


def fingerprint(data):
    """The fingerprint of a file's bytes, as PARTS' fields hold it."""
    return 'sha256:' + hashlib.sha256(data).hexdigest()


def text(number, commit, files, place):
    """The Version file of Version `number`, made at `commit`."""
    parts = {part: fingerprint(files[name]) for part, name in PARTS.items() if name in files}
    return json.dumps({'version': number, 'commit': commit, **parts, 'place': place}, indent=2) + '\n'


def fault(v, number):
    """Why the Version file `v` (its JSON, read) cannot be used for Version `number`, or None."""
    if not isinstance(v, dict):
        return 'it is not a JSON object'
    if v.get('version') != number:
        return f"it names Version {v.get('version')}"
    if not re.fullmatch(r'[0-9a-f]{40}', str(v.get('commit'))):
        return 'its commit is not a commit id'
    for part in PARTS:
        if part in v and not re.fullmatch(DIGEST, str(v[part])):
            return f'its {part} is not a fingerprint'
    return None
