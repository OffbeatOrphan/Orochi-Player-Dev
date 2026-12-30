#!/usr/bin/env python3
"""Stands in for `mpv`: writes down what it is told and answers as `mpv.json` beside it says."""
import json
import os
import socket
import sys
import threading

here = os.path.dirname(sys.argv[0])
with open(os.path.join(here, 'mpv.json')) as f:
    plan = json.load(f)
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
        if command[0] == 'quit' or plan.get('closed_while_waiting'):
            os._exit(0)
        if command[0] == 'observe_property':
            see(command[2], None)
        if command[0] == 'loadfile':
            see('duration', plan['length'])
            for at in plan['at']:
                see('time-pos', at)
            if plan['then'] == 'close':
                os._exit(0)
            if plan['then'] == 'pause':
                see('pause', True)
            else:
                say(event='end-file', reason=plan['then'])


server = socket.socket(socket.AF_UNIX)
server.bind(next(a.split('=', 1)[1] for a in sys.argv if a.startswith('--input-ipc-server=')))
server.listen()
while True:
    threading.Thread(target=obey, args=server.accept()[:1], daemon=True).start()
