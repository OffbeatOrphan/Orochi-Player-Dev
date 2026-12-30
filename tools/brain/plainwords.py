"""What users read is in plain English: finds GLOSSARY terms in user-facing guides, release notes, UI pages, and the
messages of the Rust code, unless listed in tools/brain/plain-words.txt.
"""
import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
GUIDES = ('README.md', 'INSTALLATION.md', 'SETUP.md')
PAGES = ('ui/src/', 'src/')
CORE = ('src/', 'src-tauri/src/')
EVERYDAY = {'Version', 'Release', 'Indexer', 'Player', 'Stream', 'Step', 'Entry', 'List', 'Title', 'Provider', 'Install', 'Update', 'Setup', 'Level'}


def _read(repo, path):
    with open(os.path.join(repo, path), encoding='utf-8') as f:
        return f.read()


def terms(glossary, names):
    heads = [h.strip().rstrip(':') for h in re.findall(r'(?m)^\*\*([^*\n]+)\*\*', glossary)]
    fine = {n.strip().lower() for n in names.splitlines() if n.strip() and not n.startswith('#')}
    return sorted({h for h in heads if h.lower() not in fine}, key=len, reverse=True)


def _blank(m):
    return re.sub(r'[^\n]', ' ', m[0])


def said(code):
    code = re.sub(r'/\*.*?\*/', _blank, code, flags=re.S)
    code = re.sub(r'(?m)(?<![:\'"`\w])//.*$', _blank, code)
    out = re.sub(r'[^\n]', ' ', code)
    for m in re.finditer(r"'((?:[^'\\\n]|\\.)* (?:[^'\\\n]|\\.)*)'|\"([^\"\n]* [^\"\n]*)\"|`([^`]* [^`]*)`|>([^<>{}=;]*[A-Za-z][^<>{}=;]*)<", code):
        i = next(n for n in range(1, 5) if m[n] is not None)
        out = out[:m.start(i)] + re.sub(r'\$\{[^}]*\}', _blank, m[i]) + out[m.end(i):]
    return out


# What is no message comes first, so that a quote inside it opens none: comments, attributes, single letters, and the
# texts of a crash or a file error, which no viewer sees.
RUST = re.compile(r'''//[^\n]*|/\*.*?\*/|\#!?\[(?:"(?:[^"\\]|\\.)*"|[^\]"])*\]|'(?:[^'\\]|\\[^\n]*?)'
    |(?:\.expect\(|Error::new\(\s*[\w:]+,)\s*"(?:[^"\\]|\\.)*"
    |\br(?P<marks>\#*)"(?P<raw>.*?)"(?P=marks)
    |"(?P<text>(?:[^"\\]|\\.)*)"''', re.S | re.X)


def said_in_rust(code):
    """Only the texts in quotes, each on the line it starts on: a viewer can read any of them."""
    out, end = [], 0
    for m in RUST.finditer(code):
        text = re.sub(r'\\\n\s*', '', m['raw'] or m['text'] or '')
        text = re.sub(r'\{[^{}]*\}', _blank, text)
        lines = m[0].count('\n') - text.count('\n')
        out += ['\n' * code.count('\n', end, m.start()), text, ' ', '\n' * lines]
        end = m.end()
    return ''.join(out)


def look(text, words, allowed=()):
    if not words:
        return []
    for phrase in sorted(allowed, key=len, reverse=True):
        if ' ' in phrase:
            text = re.sub(re.escape(phrase), _blank, text, flags=re.I)
    found = []
    for m in re.finditer(r'(?<![\w-])(' + '|'.join(map(re.escape, words)) + r')(?:e?s)?(?![\w-])', text):
        if m[1] in EVERYDAY and not re.search(r'[a-z,)] \**$', text[max(0, m.start() - 6):m.start()]):
            continue
        if re.match(r'\W{0,3} in \d+\.\d+\.\d+', text[m.end():]):
            continue
        found.append((text.count('\n', 0, m.start()) + 1, m[0]))
    return found


def finds(repo, version, words_from=REPO):
    names_text = _read(words_from, 'tools/brain/plain-words.txt')
    allowed = [n.strip() for n in names_text.splitlines() if n.strip() and not n.startswith('#')]
    words = terms(_read(words_from, 'GLOSSARY.md'), names_text)
    files = subprocess.run(['git', '-C', repo, 'ls-files'], capture_output=True, text=True, check=True).stdout.splitlines()
    out = []
    for path in files:
        if path in GUIDES or path == f'release/notes/{version}.md':
            text = _read(repo, path)
        elif path.startswith(PAGES) and path.endswith(('.ts', '.tsx')):
            text = said(_read(repo, path))
        elif path.startswith(CORE) and path.endswith('.rs'):
            text = said_in_rust(_read(repo, path))
        else:
            continue
        out += [f'{path}:{line}: our own word "{word}": say it in plain English, or ask the owner whether it names a feature'
                for line, word in look(text, words, allowed)]
    return out


def main(argv):
    if argv:
        version = argv[0]
    elif os.path.isfile(os.path.join(REPO, 'package.json')):
        version = json.loads(_read(REPO, 'package.json'))['version']
    else:
        version = '0.1.0'
    got = finds(REPO, version)
    print('\n'.join(got + [f'{len(got)} found' if got else 'nothing found']))
    return 1 if got else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
