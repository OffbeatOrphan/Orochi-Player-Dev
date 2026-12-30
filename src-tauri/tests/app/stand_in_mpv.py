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
    start = None

    def say(**event):
        viewer.sendall((json.dumps(event) + '\n').encode())

    def see(name, data):
        say(event='property-change', name=name, data=data)

    def end(reason):
        why = {'file_error': plan['file_error']} if 'file_error' in plan else {}
        say(event='end-file', reason=reason, **why)
        see('time-pos', None)
        see('duration', None)
        see('paused-for-cache', None)

    def jump(to, length, silence=0):
        """The real one tells the new spot before it has a picture from there, and when none ever comes."""
        say(event='seek')
        # Never past the end. A broken copy can say it is 0 seconds long.
        see('time-pos', min(to, length or to))
        # When nothing comes for a while, the real one does not call that `paused-for-cache`.
        time.sleep(silence)

    def play(plan):
        say(event='start-file')
        see('idle-active', False)
        if start is None:
            see('time-pos', 0.0)
        else:
            jump(start, plan['length'])
        see('duration', plan['length'])
        see('paused-for-cache', False)
        say(event='playback-restart')
        paused = arrived = False
        for at in plan['at']:
            if at == 'pause':
                paused = True
                see('pause', True)
            elif isinstance(at, dict) and 'freeze' in at:
                see('paused-for-cache', True)
                time.sleep(at['freeze'])
                see('paused-for-cache', False)
            elif isinstance(at, dict):
                if 'picture' in at:
                    # The one picture shown while paused, or the last one there is of a copy that stops before the spot.
                    # The real one often tells both spots only now.
                    say(event='seek')
                    say(event='playback-restart')
                    see('time-pos', at['jump'])
                    see('time-pos', at['picture'])
                else:
                    jump(at['jump'], plan['length'], at.get('silence', 0))
                    say(event='playback-restart')
                arrived = False
            else:
                if paused:
                    paused = False
                    see('pause', False)
                if not arrived:
                    # Where it got, before it plays on.
                    arrived = True
                    see('time-pos', max(at - 0.2, 0.0))
                see('time-pos', at)
            time.sleep(plan.get('seconds_between', 0))
        if plan['then'] == 'close':
            end('quit')
            os._exit(0)
        if plan['then'] == 'pause':
            see('pause', True)
        elif plan['then'] == 'reload':
            # As a script does that loads the video anew: `mpv` is never idle.
            end('stop')
            play(plan['reload'])
        elif plan['then'] != 'stay':
            end(plan['then'])
            see('idle-active', True)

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
            see(command[2], {'idle-active': True, 'pause': False, 'mpv-version': 'mpv v0.42.0'}.get(command[2]))
        if command[:2] == ['set_property', 'start']:
            start = None if command[2] == 'none' else float(command[2])
        if command[0] == 'loadfile':
            play(plan)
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
