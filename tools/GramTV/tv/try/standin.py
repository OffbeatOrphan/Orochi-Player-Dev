#!/usr/bin/env python3
"""A stand-in for the schedule server and the Hub, to try the TV app with.

    python3 standin.py <folder of videos.sh> [--port 1350] [--host <address the TV sees>] [--break 180] [--welcome 0] <play>...

A play is a video of that folder and, after a colon, what goes wrong with it:
    harbor.mkv           nothing
    harbor.mkv:mend      the connection breaks once in the middle; asking for the rest works
    harbor.mkv:lost      the connection breaks in the middle; asking for the rest leads elsewhere, as at the Hub
    harbor.mkv:stall     no more bytes after the middle, but the connection stays open
    harbor.mkv:dead      nobody answers at that address
    harbor.mkv:gone      404
A second colon says what subtitle comes with it, if any: sdh.srt (or another file of the folder), slow, missing, broken.
    oldtown.avi::sdh.srt
After the last play it begins again with the first.

Open in a browser or with curl: /do/skip, /do/switch, /do/reload, /set/subtitles/off, /set/subtitles/on, /set/plain, /set/sdh,
/set/away (no answers from now on), /set/back, /set/preparing/<how often the next question is answered "preparing">.
"""
import argparse
import json
import os
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

args = argparse.ArgumentParser()
args.add_argument('folder')
args.add_argument('plays', nargs='+')
args.add_argument('--port', type=int, default=1350)
args.add_argument('--host', default='127.0.0.1')
args.add_argument('--break', dest='pause', type=int, default=180, help='seconds of the Up Next card')
args.add_argument('--welcome', type=int, default=0, help='seconds of the card when the TV is turned on')
args.add_argument('--greeting', default='Good morning, Josephine!')
args.add_argument('--signature', default='Love, the family')
args.add_argument('--show', help='the name of every show, in place of its file')
args.add_argument('--stall', type=int, default=20, help='seconds a picture may stand still')
args = args.parse_args()

settings = {'subtitles': {'on': True, 'language': 'en', 'preferHearingImpaired': True},
            'prepareMs': 240000, 'prewarmMs': 20000, 'upNextMs': args.pause * 1000, 'welcomeMs': args.welcome * 1000,
            'card': {'greeting': args.greeting, 'signature': args.signature}, 'stallMs': args.stall * 1000, 'retryMs': 15000, 'heartbeatMs': 5000}
state = {'turn': 0, 'open': None, 'commands': [], 'away': False, 'preparing': 0, 'broke': set(), 'began': time.monotonic()}


def note(*what):
    print(f"{time.monotonic() - state['began']:8.2f}", *what, flush=True)


def play(turn):
    file, fault, subtitle = (args.plays[turn % len(args.plays)] + '::').split(':')[:3]
    port = 9 if fault == 'dead' else args.port
    return {'playId': f'p{turn}', 'show': args.show or file.split('.')[0].title(), 'season': 1, 'episode': turn + 1, 'title': f'Part {turn + 1}',
            'url': f'http://{args.host}:{port}/v/{turn}/{fault or "fine"}/{file}',
            'subtitle': {'url': f'/s/{subtitle}', 'hearingImpaired': True} if subtitle else None}


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *_):
        pass

    def say(self, body, status=200):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if state['away']:
            return self.say({}, 503)
        what = self.path.rsplit('/', 1)[-1]
        if what == 'heartbeat':
            state['commands'] = [c for c in state['commands'] if c['id'] not in body.get('done', [])]
            note('beat ', body['state'], body['playId'], body['positionMs'], body['error'] or '')
            return self.say({'commands': state['commands'], 'settings': settings})
        note(what, json.dumps(body))
        if what == 'event':
            if body['event'] == 'started' or body['event'] == 'failed' and body['playId'] == state['open']:
                state['open'], state['turn'] = None, state['turn'] + 1
            return self.say({})
        if state['preparing'] > 0:
            state['preparing'] -= 1
            return self.say({'state': 'preparing', 'show': play(state['turn'])['show'], 'retryMs': 2000, 'settings': settings})
        given = play(state['turn'])
        state['open'] = given['playId']
        return self.say({'state': 'ready', 'play': given, 'settings': settings})

    def do_GET(self):
        parts = self.path.strip('/').split('/')
        if parts[0] == 'v':
            return self.video(*parts[1:])
        if parts[0] == 's':
            return self.subtitle(parts[1])
        note('page ', self.path)
        if parts[0] == 'do':
            state['commands'].append({'id': f"c{time.monotonic_ns()}", 'do': parts[1]})
            if state['open']:
                state['open'], state['turn'] = None, state['turn'] + 1
        elif parts[1] == 'subtitles':
            settings['subtitles']['on'] = parts[2] == 'on'
        elif parts[1] in ('plain', 'sdh'):
            settings['subtitles']['preferHearingImpaired'] = parts[1] == 'sdh'
        elif parts[1] in ('away', 'back'):
            state['away'] = parts[1] == 'away'
        elif parts[1] == 'preparing':
            state['preparing'] = int(parts[2])
        self.say({})

    def subtitle(self, kind):
        note('subtitle', kind)
        if kind == 'slow':
            time.sleep(12)
        if kind == 'missing':
            return self.say({}, 404)
        if kind == 'broken':
            data = os.urandom(5000)
        else:
            with open(os.path.join(args.folder, 'sdh.srt' if kind == 'slow' else os.path.basename(kind)), 'rb') as f:
                data = f.read()
        self.send_response(200)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def video(self, turn, fault, file):
        path = os.path.join(args.folder, os.path.basename(file))
        asked = self.headers.get('Range')
        size = os.path.getsize(path)
        first = int(asked.split('=')[1].split('-')[0]) if asked else 0
        note('video', turn, file, fault, asked or '')
        if first >= size:  # like the Hub: the whole file
            asked, first = None, 0
        if fault == 'gone':
            return self.say({}, 404)
        if fault == 'lost' and turn in state['broke']:
            self.send_response(302)
            self.send_header('Location', f'/v/{turn}/fine/{file}')
            self.send_header('Content-Length', '0')
            return self.end_headers()
        self.send_response(206 if asked else 200)
        if asked:
            self.send_header('Content-Range', f'bytes {first}-{size - 1}/{size}')
        self.send_header('Accept-Ranges', 'bytes')
        self.send_header('Content-Length', str(size - first))
        self.end_headers()
        # The first request only looks at the beginning, and the second at the index at the end. An MP4 needs one alone.
        breaks = fault in ('mend', 'lost', 'stall') and turn not in state['broke'] and (0 < first < size // 2 or file.endswith('.mp4'))
        left = (size // 2 if breaks else size) - first
        try:
            with open(path, 'rb') as f:
                f.seek(first)
                while left > 0 and (part := f.read(min(65536, left))):
                    self.wfile.write(part)
                    left -= len(part)
            if breaks:
                note('break', turn, fault)
                state['broke'].add(turn)
                if fault == 'stall':
                    time.sleep(120)
                self.close_connection = True
        except OSError:
            note('video', turn, 'the TV hung up')
            self.close_connection = True


note('ready')
ThreadingHTTPServer(('0.0.0.0', args.port), Handler).serve_forever()
