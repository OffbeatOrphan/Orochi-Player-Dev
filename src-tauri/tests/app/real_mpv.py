#!/usr/bin/env python3
"""Starts the real `mpv` with a home folder of its own, and writes down what the app tells it and what it answers."""
import os
import select
import socket
import sys

CLIENT = '--input-ipc-client=fd://'

here = os.path.dirname(sys.argv[0])
with open(os.path.join(here, 'mpv.pids'), 'a') as pids:
    print(os.getpid(), file=pids)
told = open(os.path.join(here, 'mpv.told'), 'wb', buffering=0)
heard = open(os.path.join(here, 'mpv.heard'), 'wb', buffering=0)
given = next(a for a in sys.argv if a.startswith(CLIENT))
app = socket.socket(fileno=int(given.removeprefix(CLIENT)))
between, player = socket.socketpair()

# A child passes everything on, so that this process becomes `mpv` itself: the one the app stops.
if os.fork() == 0:
    player.close()
    ways = {app: (between, told), between: (app, heard)}
    while True:
        for one in select.select(list(ways), [], [])[0]:
            other, record = ways[one]
            try:
                part = one.recv(65536)
                record.write(part)
                other.sendall(part)
            except OSError:
                part = b''
            if not part:
                os._exit(0)

# Only the child holds the app's end: when it is gone, the app hears it.
app.close()
os.set_inheritable(player.fileno(), True)
home = os.path.join(here, 'mpv-home')
os.execvpe(
    'mpv',
    ['mpv', *(f'{CLIENT}{player.fileno()}' if a == given else a for a in sys.argv[1:])],
    # Nothing else of this computer: no screen, no sound, no settings.
    {'PATH': os.environ['PATH'], 'HOME': home, 'MPV_HOME': home},
)
