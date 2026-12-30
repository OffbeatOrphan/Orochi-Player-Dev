#!/usr/bin/env python3
"""Stands in for `mpv`: writes down what it is told and answers as `mpv.json` beside it says."""
import json
import os
import socket
import sys
import threading
import time

here = os.path.dirname(sys.argv[0])
with open(os.path.join(here, 'mpv.json')) as f:
    plan = json.load(f)
# `plays` holds a plan for each video in turn; the last one stays.
plays = plan.get('plays', [plan])
told = open(os.path.join(here, 'mpv.told'), 'a', buffering=1)
print(json.dumps({'started': sys.argv[1:]}), file=told)


def obey(viewer):
    def say(**event):
        viewer.sendall((json.dumps(event) + '\n').encode())

    def see(name, data):
        say(event='property-change', name=name, data=data)

    for line in viewer.makefile():
        command = json.loads(line)['command']
        print(json.dumps(command), file=told)
        if command[0] == 'quit':
            time.sleep(plan.get('seconds_to_quit', 0))
        if command[0] == 'quit' or plan.get('closed_while_waiting'):
            os._exit(0)
        if command[0] == 'observe_property':
            see(command[2], None)
        if command[0] == 'loadfile':
            now = plays.pop(0) if len(plays) > 1 else plays[0]
            see('duration', now['length'])
            for at in now['at']:
                see('time-pos', at)
                time.sleep(now.get('seconds_between', 0))
            if now['then'] == 'close':
                os._exit(0)
            if now['then'] == 'pause':
                see('pause', True)
            elif now['then'] != 'stay':
                say(event='end-file', reason=now['then'])


server = socket.socket(socket.AF_UNIX)
server.bind(next(a.split('=', 1)[1] for a in sys.argv if a.startswith('--input-ipc-server=')))
server.listen()
while True:
    threading.Thread(target=obey, args=server.accept()[:1], daemon=True).start()
