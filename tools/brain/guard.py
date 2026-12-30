"""The project's PreToolUse hook: keeps keys out of a session, and stops a force push, a Version published by an agent, a stop of
another session's program, a full test run on the Dell and question boxes.

Claude Code runs it (`.claude/settings.json`, on Bash, Read, Grep, Edit, Write, MultiEdit, NotebookEdit and AskUserQuestion) with
the tool call as JSON on stdin; Antigravity runs it through `agy_guard.py`. It exits 2 with the reason on stderr to refuse the
call, 0 to allow it. Every refusal ends by saying not to reword the call to get it through (`DO_NOT_REWORD`).

The settings' command runs the guard of the main folder, `~/code/Orochi-Player-Dev`, whatever the session's own folder is, so a
change to the guard is live once that folder is pulled, and a branch's own copy does not judge its session. Where that folder has
no guard (another computer, GitHub), the session's own copy runs. A guard that crashes as it starts, or a missing `python3`,
refuses the call: the command turns every exit but 0 into 2, the only one Claude Code refuses on. So a change to the guard is
tried through its tests (below), never through one's own hook.
Known limits of that: a branch that edits its own `.claude/settings.json` chooses its guard; with no HOME set, the session's own
copy runs; and in the moment git writes the main folder's `guard.py` anew the call may pass unjudged.

Refused, by part:
- Keys: a shell command, Read or Grep that reaches into the Hub's test folder on this computer (KEYS_FOLDER, and TEST_DIR when
  set) outside `store/` and `backups/`; a search from a folder holding it (`grep -r x ~`, `find / -name ...`); and a
  `docker`/`podman` `exec` or `cp` that names `/config` or a key file. A relative path is judged from the call's `cwd` and the
  `cd`s before it on the line. Naming a key file (`grep limits.json docs`) passes, and so do `ls`, `cd`, `du`, `df`, `stat` and
  `mkdir` on the folder itself.
- The Hub's Allow folder on this computer (OWNER_ALLOW_PLACE) and its window (`askallow.py window`), read as the shell reads
  quotes, backslashes, braces, globs and links, and any Edit or Write into it.
- A force push (`--force`, `-f`, `--force-with-lease`, a `+branch` refspec).
- GitHub's tests read by commit (`gh api .../actions/runs?head_sha=...`, `gh run list --commit`), and `gh pr checks`, which ends
  in an error while a check runs: `prwatch.py` reads a pull request's checks. `gh run view <id> --log` and `gh run list` pass.
- What only the owner does with a Version: a push of a Version tag (`v0.1.0`, `refs/tags/v*`, `tag v*`, deleting one too) or of
  every tag (`--tags`, `--follow-tags`, `--mirror`, `push.followTags`), any push after `git tag v*` on the same line,
  `gh release create` without `--draft`, `gh release edit --draft=false` or `--prerelease=false`, `gh workflow run` of the
  publishing workflow, and a `docker`/`podman` push (or build that pushes) of the Hub's or this app's image under the owner's
  account names. A bare name counts as a Version tag only as `v<digit>...`; a branch named so is pushed as `HEAD:refs/heads/v3`.
  Limits: a release or tag made through `gh api`, `gh run rerun`, a workflow named by its number, a push of a tag made in an
  earlier call.
- Direct pushes and merges onto main once the repo is private (`mainguard.py`).
- Every way around the check before a push (`.githooks/pre-push`) for any repo: `git push --no-verify` (also shortened as Git
  allows), `KP_SKIP_FAST_GUARD` set for a push (before it, `env`, `export`), another hooks folder (`-c core.hooksPath=...`,
  `--config-env`, `GIT_CONFIG_*` naming it, and `git config` setting anything but `.githooks` or unsetting it), and `git send-pack`;
  plus every way around the check before a push to the app's public repo, and old or private words that `gh` sends there (`appguard.py`).
- A stop that could reach another session's program; and what needs the owner's yes: stopping a container, closing a terminal
  session, a command whose name is only known when it runs (`stopguard.py`).
- A full test run while the repo is public, which is GitHub's (`testguard.py`).
- AskUserQuestion, whatever it asks.

How a line is read: `shellread.py` reads it once, as bash does, and gives the simple commands in it, those in `$( )`, backticks and
`<( )` too. Each is judged alone, so text in quotes that only mentions a refused form (`git commit -m "x; git push --force"`)
passes. A heredoc's body is judged as commands when it may run (a shell on its line, or a command not known to only store it); the
body that `cat`, `tee`, `git`, `gh` or a `>` redirect takes is text, and a script for `python3 -` or `node -` is not judged as
commands but may not name the test folder. In a command that bash finds broken, each line from there on is judged alone as well.
Env assignments, redirects and plain wrappers (`env`, `command`, `time`, `nohup`, `sudo`, `ck-owner`) before a command are skipped,
and the text of `bash -c` is a command line of its own. A call the guard itself fails on (too deeply nested, over SECONDS, a bug)
is refused, and told why.
Known limits (a guardrail against slips, not a sandbox): paths and words built at run time, `pushd`, a `cd` in a subshell taken as
lasting, another program's own working folder (`git -C`), a push run by another wrapper (`timeout 9 git push`), a push inside a
script file or another program's code, indirect config changes (sections, includes, global config or editing `.git/config`),
shell features like here-strings or shell-based git aliases, and a file written and then run.

    python3 -I -m unittest discover -s tools/brain -p 'test_guard.py'
"""
import collections
import fnmatch
import glob
import itertools
import json
import os
import re
import shlex
import signal
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # python3 -I leaves it off sys.path
import appguard  # noqa: E402
import shellread  # noqa: E402
import stopguard  # noqa: E402

KEYS_FOLDER = '~/kaijuflow-test'  # the Hub's test folder on this computer: real keys, which cleansearch.py looks for in what goes out
HOME_SPELLINGS = r'(?:~|\$HOME|\$\{HOME\}|/home/[^/\s]+)'
KEY_FILE = r'(?<![\w.-])(?:indexers|limits|provider|metadata-keys|admin-login|[\w-]*-secrets)\.json\b|(?<![\w.-])db\.sqlite\b'
CONTAINER_SECRET = re.compile(KEY_FILE + r'|(?<![\w.-])/config\b')
BRAIN_TOOL = re.compile(r'^(?:python3?\s+(?:-I\s+)?)?(?:\./)?tools/brain/[\w.-]+\.(?:py|sh)(?:\s|$)')
REDIRECT = re.compile(r'^\d*[<>]+&?')
OPEN_FOLDER = {'ls', 'cd', 'du', 'df', 'stat', 'mkdir'}  # commands that name a folder without reading a file in it
SEARCH = {'find', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'tree', 'tar', 'zip', 'rsync', 'cp'}  # a bare `/` counts for these only
SAFE_SUBFOLDERS = ('store', 'backups')
REFUSE_SECRET = (f"That would show keys (secrets): the Hub's test folder, {KEYS_FOLDER}, and a container's `/config` hold real ones. Nothing in "
                 "this repo needs them read. A search from a folder that holds them counts too: search the project's own folder instead.")


DO_NOT_REWORD = 'Do not reword this to get it through: do what it says here, or ask the owner (a helper asks its lead).'  # ends every refusal


def test_dirs():
    """The test folder (KEYS_FOLDER, and TEST_DIR when set), as given and with links resolved."""
    given = [KEYS_FOLDER] + ([os.environ['TEST_DIR']] if os.environ.get('TEST_DIR') else [])
    return {f(os.path.expanduser(d)) for d in given for f in (os.path.normpath, os.path.realpath)}


def _resolve(value, cwd):
    return os.path.normpath(os.path.join(cwd, os.path.expandvars(os.path.expanduser(value))))


def _place(path):
    """'secret' (inside the test folder, outside store/ and backups/), 'folder' (the test folder or one holding it) or None.
    The path as given and with links resolved must both pass."""
    places = set()
    for p in {path, os.path.realpath(path)}:
        for d in test_dirs():
            if p.startswith(d + os.sep):
                if p[len(d) + 1:].split(os.sep)[0] not in SAFE_SUBFOLDERS:
                    places.add('secret')
                break
            if p == d or d.startswith(p.rstrip(os.sep) + os.sep):
                places.add('folder')
                break
    return 'secret' if 'secret' in places else ('folder' if places else None)


def _names_test_folder(segment, command):
    """The test folder spelled out in the text (also inside quotes and code), e.g. `~/kaijuflow-test/uu` or `$TEST_DIR`."""
    home = os.path.normpath(os.path.expanduser('~'))
    spellings = [r'\$\{?TEST_DIR\}?']
    for d in test_dirs():
        spellings.append(re.escape(d))
        if d.startswith(home + os.sep):
            spellings.append(HOME_SPELLINGS + re.escape(d[len(home):]))
    for m in re.finditer('(?:' + '|'.join(spellings) + r')(?![\w.-])', segment):
        tail = segment[m.end():]
        if tail.startswith('/'):
            if re.match(r'/([^/\s"\']*)', tail).group(1) not in SAFE_SUBFOLDERS:
                return True
        elif command not in OPEN_FOLDER:  # the folder itself, e.g. `grep -r x ~/kaijuflow-test`
            return True
    return False


def _words(segment):
    try:
        return shlex.split(segment)
    except ValueError:
        return segment.split()


ASSIGNMENT = re.compile(r'[A-Za-z_]\w*=')
# The plain wrappers that run the command after them, each with its options that take a value.
WRAPPERS = {'env': {'-u', '--unset', '-C', '--chdir', '-S', '--split-string'}, 'command': set(), 'nohup': set(),
            'time': {'-f', '--format', '-o', '--output'}, 'sudo': {'-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-U', '-T'},
            'ck-owner': set()}  # the owner's key for the app's repo (appguard.py refuses it too): what it runs is judged
SHELL_C = appguard.SHELLS  # `<shell> -c '<cmd>'` runs <cmd>


def _split_command(words):
    """(the command words from the program name on, {var: value} from leading and `env` assignments)."""
    i, env = 0, {}
    while i < len(words):
        redirect = REDIRECT.match(words[i])
        if redirect:
            i += 1 if redirect.end() < len(words[i]) else 2
        elif ASSIGNMENT.match(words[i]):
            name, _, value = words[i].partition('=')
            env[name] = value
            i += 1
        elif words[i] in WRAPPERS:
            options, i = WRAPPERS[words[i]], i + 1
            while i < len(words) and words[i].startswith('-'):
                i += 2 if words[i] in options else 1
        else:
            break
    return words[i:], env


def _command(words):
    """`words` from the command they run: without the env assignments, redirects and plain wrappers before it (`GIT_TRACE=1
    git push`, `2>/dev/null git push`, `env X=1 git push`, `command`, `time`, `nohup`, `sudo -u brain`)."""
    return _split_command(words)[0]


def _shell_command(words):
    """The command string `bash -c '<cmd>'` runs (`sh`, `zsh`, ... too, and `-c` among other flags: `bash -lc`), or None."""
    if not words or os.path.basename(words[0]) not in SHELL_C:
        return None
    for i, word in enumerate(words[1:-1], 1):
        if re.fullmatch(r'-[a-zA-Z]*c[a-zA-Z]*', word):
            return words[i + 1]
    return None


def _reaches_test_folder(words, cwd):
    """A word that, as a path from `cwd`, lies in the test folder, or is a folder holding it and is searched."""
    command = words[0] if words else ''
    for word in words:
        word = REDIRECT.sub('', word)
        if word.startswith('-'):
            word = word.partition('=')[2]  # --file=<path>
        elif re.fullmatch(r'/+', word) and command not in SEARCH:
            continue  # `cut -d /`, `a / b` or a `//` comment line in a heredoc that goes to a shell (judged as commands)
        if not word:
            continue
        place = _place(_resolve(word, cwd))
        if place == 'secret' or (place == 'folder' and command not in OPEN_FOLDER):
            return True
    return False


def _reads_in_container(words, segment):
    return (bool({'docker', 'podman'} & set(words)) and bool({'exec', 'cp'} & set(words))
            and bool(CONTAINER_SECRET.search(segment)))


REFUSE_CI_BY_COMMIT = ("A pull request's tests are read with `python3 -I tools/brain/prwatch.py <number> --now`, from its own checks: the Actions runs "
                       "of a commit can show none while its checks have passed. A run's log: `gh run view <id> --log`.")


def _ci_by_commit(words):
    """`gh api .../actions/runs` filtered by `head_sha`, or `gh run list --commit|-c`: CI read by commit, not by the PR."""
    if words[:1] != ['gh']:
        return False
    if words[1:3] == ['run', 'list']:
        return any(w in ('--commit', '-c') or w.startswith(('--commit=', '-c=')) for w in words[3:])
    return (words[1:2] == ['api'] and any(re.search(r'/actions/runs/?(?:\?|$)', w) for w in words[2:])
            and any(re.search(r'(?:^|[?&])head_sha=', w) for w in words[2:]))


REFUSE_PR_CHECKS = ("`gh pr checks` ends in an error while a check still runs, which reads as a failure. One look at a pull request's tests: "
                    '`python3 -I tools/brain/prwatch.py <number> --now`; to wait for them, the same with `--watch` in place of `--now`, in the background.')


def _pr_checks(words):
    """`gh pr checks`, with `-R o/r` or `--repo o/r` anywhere before `checks`; its help page is allowed."""
    if words[:1] != ['gh'] or {'--help', '-h'} & set(words):
        return False
    rest, command = words[1:], []
    while rest and len(command) < 2:
        if rest[0] in ('-R', '--repo'):
            rest = rest[2:]
            continue
        if not rest[0].startswith('-'):
            command.append(rest[0])
        rest = rest[1:]
    return command == ['pr', 'checks']


REFUSE_FORCE_PUSH = ('A force push rewrites a branch the lead may already have fetched: bring the branch up to date '
                     'with `git merge` and push normally, keeping your commits as they are.')


Git = collections.namedtuple('Git', 'settings command args')


def _git(words):
    """The `-c` settings, the subcommand and its arguments of `git [-C dir] [-c k=v] <subcommand> ...` (a Git), or None."""
    if words[:1] != ['git']:
        return None
    rest, settings = words[1:], []
    while rest[:1] and rest[0].startswith('-'):
        if rest[0] == '-c':
            settings.append(rest[1] if len(rest) > 1 else '')
        rest = rest[2:] if rest[0] in ('-C', '-c') else rest[1:]
    return Git(settings, rest[0], rest[1:]) if rest else None


def _force_push(words):
    """`git [-C dir] push` with a force flag or a `+refspec`."""
    git = _git(words)
    if not git or git.command != 'push':
        return False
    for word in git.args:
        if word == '--force' or word.startswith('--force-with-lease'):
            return True
        if re.fullmatch(r'-[a-zA-Z0-9]*f[a-zA-Z0-9]*', word) or (word.startswith('+') and len(word) > 1):
            return True
    return False


REFUSE_PUBLISH = ('Only the owner publishes a Version (tools/brain/docs/rules.md, "Only the owner publishes a Version"): pushing a Version '
                  "tag, publishing a GitHub release, starting the publishing workflow and pushing an app image are the owner's alone. Ask "
                  'the owner in the chat to do it (a helper asks its lead).')
PUSH_ALL_TAGS = {'--tags', '--follow-tags', '--mirror'}
PUSH_VALUE_OPTIONS = {'-o', '--push-option', '--repo', '--receive-pack', '--exec'}


def _version_name(name, known_tag):
    """Whether `name` is a Version tag's. A name known to be a tag's (`refs/tags/<name>`, `tag <name>` in a push, `git tag
    <name>`) is one when it starts with `v` (`vnext` too). A bare name in a push may be a branch's, so it is one only as
    `v<digit>...` (`v0.1.0`; `voice-test-next` is a branch)."""
    return name.startswith('v') if known_tag else bool(re.match(r'v\d', name))


def _options_and_positionals(args, takes_value):
    """(the options, the positionals) in `args`; the value of an option that takes one (`takes_value(option)`, as `-m msg`)
    is in neither."""
    options, positionals, skip = [], [], False
    for word in args:
        if skip:
            skip = False
        elif word.startswith('-'):
            options.append(word)
            skip = takes_value(word)
        else:
            positionals.append(word)
    return options, positionals


def _version_ref(ref):
    """Whether a refspec's destination is a Version tag: `refs/tags/<Version name>` or a `refs/tags/*` glob, or a bare
    `v<digit>...`."""
    dst = ref.lstrip('+').rpartition(':')[2]
    if dst.startswith('refs/tags/'):
        tag = dst[len('refs/tags/'):]
        return tag.startswith('*') or _version_name(tag, known_tag=True)
    return _version_name(dst, known_tag=False)


def _pushes_version_tag(words):
    """`git push` of a Version tag (`v0.1.0`, `refs/tags/v0.1.0`, `tag v0.1.0`, also deleting one) or of every tag
    (`--tags`, `--follow-tags`, `--mirror`, `-c push.followTags=true`)."""
    git = _git(words)
    if not git or git.command != 'push':
        return False
    if any(re.fullmatch(r'(?i)push\.followtags(?:=(?:true|yes|on|1))?', setting) for setting in git.settings):
        return True
    options, refs = _options_and_positionals(git.args, PUSH_VALUE_OPTIONS.__contains__)
    if PUSH_ALL_TAGS & set(options):
        return True
    return any(_version_ref(ref) or (ref == 'tag' and _version_name(after, known_tag=True))  # `tag <name>`
               for ref, after in zip(refs, refs[1:] + ['']))


TAG_OTHER_MODES = {'-l', '--list', '-d', '--delete', '-v', '--verify', '--contains', '--no-contains', '--points-at',
                   '--merged', '--no-merged'}  # `git tag` listing, deleting or verifying, not making a tag
TAG_VALUE_OPTIONS = {'-m', '-F', '-u', '--message', '--file', '--local-user'}


def _makes_version_tag(words):
    """`git tag [-a|-s|-f|-m msg] v...`: a Version tag made here (a push after it on the line is refused)."""
    git = _git(words)
    if not git or git.command != 'tag':
        return False
    options, names = _options_and_positionals(
        git.args, lambda option: option in TAG_VALUE_OPTIONS or bool(re.fullmatch(r'-[a-zA-Z]*[mFu]', option)))
    if any(o in TAG_OTHER_MODES or re.fullmatch(r'-n\d*', o) or o.startswith(tuple(m + '=' for m in TAG_OTHER_MODES))
           for o in options):
        return False
    return bool(names) and _version_name(names[0], known_tag=True)


GH_FALSE = {'0', 'f', 'F', 'false', 'FALSE', 'False'}  # what gh's `--flag=<value>` reads as false (Go's strconv.ParseBool)


def _gh_bool(words, *names):
    """A gh bool flag's value from `--draft`, `-d`, `--draft=<value>` (the last one wins), or None when not given."""
    value = None
    for word in words:
        name, eq, given = word.partition('=')
        if name in names:
            value = given not in GH_FALSE if eq else True
    return value


def _publishes_github_release(words):
    """`gh release create` not as a draft (a GitHub release or pre-release, a Test Version, both published), or `gh release
    edit --draft=false|--prerelease=false` (a draft or a pre-release made a published GitHub release)."""
    if words[:3] == ['gh', 'release', 'create']:
        return not _gh_bool(words[3:], '--draft', '-d')
    if words[:3] == ['gh', 'release', 'edit']:
        return _gh_bool(words[3:], '--draft') is False or _gh_bool(words[3:], '--prerelease') is False
    return False


# The publishing workflow: `gh workflow run` takes its name or its file.
PUBLISHING_WORKFLOW_NAME = 'Publish a Version'
PUBLISHING_WORKFLOW_FILES = {'publish-version.yml', 'publish-version.yaml'}  # .github/workflows/publish-version.yml
WORKFLOW_RUN_VALUE_OPTIONS = {'-f', '--raw-field', '-F', '--field', '-r', '--ref', '-R', '--repo'}


def _runs_publishing_workflow(words):
    """`gh workflow run <workflow>` of the publishing workflow, named by its name (any case) or its file."""
    if words[:3] != ['gh', 'workflow', 'run']:
        return False
    workflow = _options_and_positionals(words[3:], WORKFLOW_RUN_VALUE_OPTIONS.__contains__)[1][:1]  # the first argument
    return bool(workflow) and (workflow[0].strip().casefold() == PUBLISHING_WORKFLOW_NAME.casefold()
                               or os.path.basename(workflow[0]) in PUBLISHING_WORKFLOW_FILES)


# The Hub's and this app's images under the owner's account names, by any registry spelling and in any letter case: only the owner
# publishes images.
APP_IMAGE = re.compile(r'(?<![\w.-])(?:(?:ghcr\.io|(?:index\.)?docker\.io)/)?'
                       + '(?:offbeatorphan|reyespascal)/(?:orochi-player|codename-kaiju(?:-player)?|kaijuflow)' + r'(?![\w.-]|/)', re.I)
DOCKER_VALUE_OPTIONS = {'-c', '--context', '-H', '--host', '--config', '-l', '--log-level', '--tlscacert', '--tlscert',
                        '--tlskey'}
DOCKER_BUILDS = (['build'], ['image', 'build'], ['builder', 'build'], ['buildx', 'build'], ['buildx', 'b'])
DOCKER_PUSHES = (['push'], ['image', 'push'], ['manifest', 'push'], ['buildx', 'imagetools', 'create'])


def _names_app_image(words):
    """A word naming the Hub's or this app's image: alone, as an option's value (`--tag=<image>`, `-t<image>`) or in an `--output`."""
    return any(APP_IMAGE.search(w[2:] if re.match(r'-t[^-]', w) else w) for w in words)


def _pushes_app_image(words):
    """`docker push|image push|manifest push|buildx imagetools create` of the Hub's or this app's image, or a build of it that pushes
    (`--push`, an `--output` of `type=registry` or `push=true`)."""
    if not words or os.path.basename(words[0]) not in ('docker', 'podman'):
        return False
    rest = words[1:]
    while rest[:1] and rest[0].startswith('-'):  # docker's own options: `docker --context remote push ...`
        rest = rest[2:] if rest[0] in DOCKER_VALUE_OPTIONS else rest[1:]
    for command in DOCKER_PUSHES:
        if rest[:len(command)] == command:
            return _names_app_image(rest[len(command):])
    for command in DOCKER_BUILDS:
        if rest[:len(command)] == command:
            args = rest[len(command):]
            pushes = '--push' in args or any(re.search(r'(?:^|,|--)(?:type=registry|push=true)(?:,|$)', w) for w in args)
            return pushes and _names_app_image(args)
    return False


OWNER_ALLOW_PLACE = '~/.local/share/kf-run/owner-allowed'  # where the Hub keeps the owner's Allow answers on this computer
REFUSE_OWNER_ALLOW = ("That is where the Hub keeps the owner's Allow answers on this computer, or the window that writes them: "
                      'no agent may touch it or run it. To ask the owner for permission, ask in the chat (a helper asks its lead).')


def _in_owner_allow(path, cwd):
    """Whether the file `path` (from `cwd`) is in the Hub's Allow folder, as given or with its links followed."""
    if not path:
        return False
    full = os.path.join(cwd, os.path.expanduser(path))
    places = {f(os.path.expanduser(OWNER_ALLOW_PLACE)) for f in (os.path.normpath, os.path.realpath)}
    return any(p == d or p.startswith(d + os.sep) for p in {os.path.normpath(full), os.path.realpath(full)} for d in places)


def _could_be(word, name):
    """Whether the shell could read `word` (quotes taken out, braces as `*`) as `name`: itself, or a glob for it that writes
    out at least half of it (`*` alone could be anything, and is not counted)."""
    if word == name:
        return True
    return bool(re.search(r'[*?\[]', word)) and fnmatch.fnmatchcase(name, word) and \
        len(re.sub(r'\[[^]]*\]|[*?]', '', word)) * 2 >= len(name)


def _reaches_owner_allow(word, cwd, home):
    """Whether the path `word` (`~` and braces read as the shell would) reaches into the Hub's Allow folder: it, or the folders
    its globs match on the disk now, at any of its steps (`~/.local/share/kf-run/*/allowed/x`)."""
    path = re.sub(r'^~(?=/|$)', home, re.sub(r'\{[^{}]*\}', '*', word))
    if '/' not in path or '$' in path:
        return False
    steps = path.split('/')
    for end in range(1, len(steps) + 1):
        step = '/'.join(steps[:end]) or '/'
        found = list(itertools.islice(glob.iglob(os.path.join(cwd, step)), 200)) if re.search(r'[*?\[]', step) else [os.path.join(cwd, step)]
        if any(_in_owner_allow(f, cwd) for f in found):
            return True
    return False


def _names_owner_allow(command, cwd):
    """Whether the Bash call `command` run from `cwd` names the Hub's Allow folder or runs its window itself, read as the shell
    reads its quotes, backslashes, braces and globs: `owner-allowe''d`, `owner-allow?d`, `owner-allow{e,}d`, `kf-run/*/allowed`,
    `askallow.p''y 'win'dow`."""
    if _in_owner_allow(cwd, cwd):
        return True
    home = os.path.expanduser('~')
    plain = re.sub(r'\$\{?HOME\b\}?', home, re.sub(r'[\'"\\]', '', command))  # the shell's quotes and backslashes taken out
    words = [w for w in re.split(r'[\s;&|<>()=`]+', plain) if w]
    names = [n for w in words for n in re.split(r'[/$]+', re.sub(r'\{[^{}]*\}', '*', w)) if n]
    place_name = os.path.basename(os.path.expanduser(OWNER_ALLOW_PLACE))
    if any(_could_be(n, place_name) for n in names):
        return True
    if any(_could_be(n, w) and _could_be(after, 'window') for n, after in zip(names, names[1:]) for w in ('askallow', 'askallow.py')):
        return True
    return any(_reaches_owner_allow(w, cwd, home) for w in words)


SHELLS = {*appguard.SHELLS, 'ssh', 'eval', 'xargs', 'source', 'exec'}  # a heredoc they read runs
DATA = {'cat', 'tee', 'git', 'gh'}  # a heredoc they read is stored, printed or sent as text (a commit message, a PR body)
SCRIPTS = {'python', 'python3', 'node'}  # with `-`, a heredoc they read is a script


def _heredoc_kind(command, heredoc):
    """How the text of a `heredoc` of `command` is judged: 'judge' (it goes to a shell, or to a command not known to only
    store or print it: a command line of its own), 'data' (stored or printed: skipped) or 'script' (a program on stdin: not
    judged as commands, but a test-folder path it names is refused, as with `python3 -c`)."""
    if any(os.path.basename(w) in SHELLS for c in heredoc.neighbours() for w in _words(c.text)):
        return 'judge'
    all_words = _words(command.text)
    words = _command(all_words)
    name = os.path.basename(words[0]) if words else ''
    if name in SCRIPTS and '-' in words:
        return 'script'
    if name in DATA or any(re.match(r'1?>>?(?!&)', w) for w in all_words):
        return 'data'
    return 'judge'


class _Judge:
    """Judges one Bash call. `tagged`: a Version tag was made earlier in it, so a push after it publishes the tag."""

    def __init__(self, own=None):
        self.tagged, self.passed, self.app = False, set(), appguard.App()
        self.stop = stopguard.Stop(self.app, own or stopguard.Own())

    def _with_env(self, env, fn):
        saved = dict(self.app.set)
        self.app.set.update(env)
        try:
            return fn()
        finally:
            self.app.set = saved

    def line(self, text, cwd, whole=True):
        """The sentence that refuses the command line `text` run from `cwd`, or None. `whole`: lines that are commands only if
        the reader misread `text` are judged too, each alone."""
        key = (text, cwd, whole, self.tagged, tuple(sorted(self.app.set.items())))
        if key in self.passed:  # text inside text inside text is judged once, not once per way to it
            return None
        self.passed.add(key)
        commands, loose = shellread.commands(text)
        refused = self.commands(commands, cwd)
        for rest in loose if whole else ():
            refused = refused or self.line(rest, cwd, whole=False)
        return refused

    def commands(self, commands, cwd):
        for command in commands:
            refused = (self.heredocs(command, cwd) or self.command(command.text, cwd) or self.app.refusal(command, cwd)
                       or self.stop.refusal(command, cwd))
            if refused:
                return refused
            words = _command(_words(command.text))
            if words[:1] == ['cd'] and words[1:2] != ['-']:
                cwd = _resolve(words[1] if len(words) > 1 else '~', cwd)
        return None

    def heredocs(self, command, cwd):
        _, outer_env = _split_command(_words(command.text))
        for heredoc in command.heredocs:
            kind = _heredoc_kind(command, heredoc)
            if kind == 'script' and _names_test_folder(heredoc.body, ''):
                return REFUSE_SECRET
            refused = ((heredoc.bare and self.commands(shellread.body_commands(heredoc.body), cwd))
                       or (kind == 'judge' and self._with_env(outer_env, lambda: self.line(shellread.shell_text(heredoc), cwd))))
            if refused:
                return refused
        return None

    def command(self, segment, cwd):
        """Judges one simple command, without its heredocs and the substitutions in it."""
        words, outer_env = _split_command(_words(segment))
        inner = _shell_command(words)
        refused = self._with_env(outer_env, lambda: self.line(inner, cwd)) if inner is not None else None
        if refused:
            return refused
        git = _git(words)
        if (_pushes_version_tag(words) or (self.tagged and git and git.command == 'push') or _publishes_github_release(words)
                or _runs_publishing_workflow(words) or _pushes_app_image(words)):
            return REFUSE_PUBLISH  # before a force push's: a Version tag moved by force is the owner's to move
        if _force_push(words):
            return REFUSE_FORCE_PUSH
        self.tagged = self.tagged or _makes_version_tag(words)
        if _ci_by_commit(words):
            return REFUSE_CI_BY_COMMIT
        if _pr_checks(words):
            return REFUSE_PR_CHECKS
        if BRAIN_TOOL.match(segment):
            return None
        if (_names_test_folder(segment, words[0] if words else '') or _reaches_test_folder(words, cwd)
                or _reads_in_container(words, segment)):
            return REFUSE_SECRET
        return None


def check_command(command, cwd, own=None):
    """The sentence that refuses the Bash call `command` run from `cwd`, or None. `own`: what is the session's own
    (stopguard.Own; none: no process is). What needs the owner's yes is told last, only for a call nothing else refuses."""
    if _names_owner_allow(command, cwd):
        return REFUSE_OWNER_ALLOW
    judge = _Judge(own)
    return judge.line(command, cwd) or judge.stop.permission()


REFUSE_QUESTION_BOX = ('Questions to the owner are put in the chat, never in a question box (tools/brain/docs/rules.md, "Plain English, chat '
                       'questions, and 12-hour US Central time"): write them in your message, at most four, each explained for someone who '
                       'is not a developer.')


def _protected_path(value, cwd):
    if not value:
        return False
    head = re.split(r'[*?\[{]', value, maxsplit=1)[0]
    return _place(_resolve(head, cwd)) is not None


def refusal(tool, tool_input, cwd=None, own=None):
    """The sentence that refuses this tool call, or None when it may go ahead. `cwd`: the call's folder (the payload's);
    `own`: what is the session's own (stopguard.Own)."""
    cwd = cwd or os.getcwd()
    if tool == 'Bash':
        return check_command(tool_input.get('command') or '', cwd, own)
    if tool == 'AskUserQuestion':
        return REFUSE_QUESTION_BOX
    if tool in ('Edit', 'Write', 'MultiEdit', 'NotebookEdit'):
        return REFUSE_OWNER_ALLOW if _in_owner_allow(tool_input.get('file_path') or tool_input.get('notebook_path'), cwd) else None
    if tool not in ('Read', 'Grep'):
        return None
    glob_pat = tool_input.get('glob') or ''
    paths = ([tool_input.get('file_path')] if tool == 'Read'
             else [tool_input.get('path') or cwd] + ([glob_pat] if glob_pat.startswith(('/', '~', '$')) else []))  # else relative to path
    return REFUSE_SECRET if any(_protected_path(p, cwd) for p in paths) else None


SECONDS = 20  # a hook that runs out of Claude Code's own time (600 s) does not block the call
REFUSE_FAILED = ('The guard failed on this call ({}), so it refuses it. If it holds a long or deeply nested text, write that to a '
                 'file with the Write tool and give the command the file.')


def _out_of_time(*_):
    raise TimeoutError


def main():
    try:
        call = json.load(sys.stdin)
        tool, tool_input, cwd = call.get('tool_name'), call.get('tool_input') or {}, call.get('cwd')
    except (ValueError, AttributeError):
        return 0
    signal.signal(signal.SIGALRM, _out_of_time)
    signal.alarm(SECONDS)
    try:
        message = refusal(tool, tool_input, cwd, stopguard.Own.of_hook(call.get('session_id')))
    except Exception as e:  # too deep, too slow or a bug: say so, not a traceback
        message = REFUSE_FAILED.format(type(e).__name__)
    finally:
        signal.alarm(0)
    if message:
        print(message, DO_NOT_REWORD, file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
