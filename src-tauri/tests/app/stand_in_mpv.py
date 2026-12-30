#!/usr/bin/env python3
"""Stands in for `mpv`: writes down what it is told and answers as `mpv.json` beside it says."""
import json
import os
import socket
import sys
import threading
import time


def go_with_the_tests(tests):
    """Whatever the plan says: when the program that runs the tests is gone, so is this."""
    while os.getppid() == tests:
        time.sleep(0.5)
    os._exit(0)


threading.Thread(target=go_with_the_tests, args=(os.getppid(),), daemon=True).start()
here = os.path.dirname(sys.argv[0])
with open(os.path.join(here, 'mpv.json')) as f:
    plan = json.load(f)
if plan.get('pid_file'):
    with open(plan['pid_file'], 'w') as f:
        f.write(str(os.getpid()))
told = open(os.path.join(here, 'mpv.told'), 'a', buffering=1)
print(json.dumps({'started': sys.argv[1:]}), file=told)
if plan.get('opening_sleep'):
    time.sleep(plan['opening_sleep'])


def obey(viewer):
    def say(**event):
        viewer.sendall((json.dumps(event) + '\n').encode())

    def see(name, data):
        say(event='property-change', name=name, data=data)

    for line in viewer.makefile():
        command = json.loads(line)['command']
        print(json.dumps(command), file=told)
        if command[0] == 'quit':
            if plan.get('ignore_quit'):
                continue
            time.sleep(plan.get('seconds_to_quit', 0))
            os._exit(0)
        if plan.get('closed_while_waiting'):
            os._exit(0)
        if command[0] == 'observe_property':
            see(command[2], True if command[2] == 'idle-active' else None)
        if command[0] == 'loadfile':
            say(event='start-file')
            see('idle-active', False)
            see('duration', plan['length'])
            for at in plan['at']:
                if at == 'pause':
                    see('pause', True)
                elif isinstance(at, dict):
                    # `mpv` tells all of this for a broken copy too. Only a picture tells another spot after it.
                    say(event='seek')
                    see('time-pos', at['jump'])
                    say(event='playback-restart')
                else:
                    see('time-pos', at)
                time.sleep(plan.get('seconds_between', 0))
            if plan['then'] == 'close':
                os._exit(0)
            if plan['then'] == 'pause':
                see('pause', True)
            elif plan['then'] == 'stop':
                say(event='end-file', reason='stop')
                see('idle-active', True)
            elif plan['then'] == 'reload':
                # As a script does that loads the video anew: `mpv` is never idle.
                say(event='end-file', reason='stop')
                say(event='start-file')
                see('time-pos', plan['at'][-1] + 100)
                say(event='end-file', reason='eof')
                see('idle-active', True)
            elif plan['then'] not in ('stay', 'hold'):
                say(event='end-file', reason=plan['then'])
                see('idle-active', True)
    if plan.get('ignore_quit'):
        while True:
            time.sleep(60)
    os._exit(0)


client = next(a.split('=', 1)[1] for a in sys.argv if a.startswith('--input-ipc-client='))
assert client.startswith('fd://'), f'expected fd:// IPC client, got {client}'
fd = int(client.removeprefix('fd://'))
sock = socket.fromfd(fd, socket.AF_UNIX, socket.SOCK_STREAM)
os.close(fd)
obey(sock)
