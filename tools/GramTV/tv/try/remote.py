#!/usr/bin/env python3
"""A remote control for the emulator, or for a TV with ADB: a real input device to Android, so keys can be held and pressed together.

    python3 remote.py <serial, as `adb devices` shows it> <step>...

A step is
    back                press it shortly; the same for up, down, left, right, ok, home, menu, volup, voldown, mute, play, search
    back:5.3            hold it for 5.3 seconds
    back+down:6         hold several at once
    2                   wait 2 seconds
    =a.png              save a picture of the screen
    'sh:<command>'      run a command on this computer
"""
import json
import re
import subprocess
import sys
import time

# The usages of a remote's buttons in the USB tables, page "consumer".
BUTTONS = {'back': 0x224, 'up': 0x42, 'down': 0x43, 'left': 0x44, 'right': 0x45, 'ok': 0x41, 'home': 0x223, 'menu': 0x40, 'volup': 0xE9,
           'voldown': 0xEA, 'mute': 0xE2, 'play': 0xCD, 'search': 0x221}
# One report: up to four buttons that are down, each as two bytes.
DESCRIPTOR = [0x05, 0x0C, 0x09, 0x01, 0xA1, 0x01, 0x85, 0x01, 0x15, 0x00, 0x26, 0xFF, 0x03, 0x19, 0x00, 0x2A, 0xFF, 0x03, 0x75, 0x10, 0x95, 0x04,
              0x81, 0x00, 0xC0]

serial, *steps = sys.argv[1:]
remote = subprocess.Popen(['adb', '-s', serial, 'shell', 'hid', '-'], stdin=subprocess.PIPE, text=True)


def say(**what):
    remote.stdin.write(json.dumps({'id': 1, **what}) + '\n')
    remote.stdin.flush()


def press(names, seconds):
    down = [BUTTONS[name] for name in names] + [0, 0, 0, 0]
    say(command='report', report=[1] + [byte for usage in down[:4] for byte in (usage & 0xFF, usage >> 8)])
    time.sleep(seconds)
    say(command='report', report=[1] + [0] * 8)


say(command='register', name='Try remote', vid=0x18D1, pid=0x1, bus='bluetooth', descriptor=DESCRIPTOR)
time.sleep(1.5)
for step in steps:
    if re.fullmatch(r'[\d.]+', step):
        time.sleep(float(step))
    elif step.startswith('='):
        with open(step[1:], 'wb') as picture:
            subprocess.run(['adb', '-s', serial, 'exec-out', 'screencap', '-p'], stdout=picture, check=True)
    elif step.startswith('sh:'):
        subprocess.run(step[3:], shell=True)
    else:
        names, _, seconds = step.partition(':')
        press(names.split('+'), float(seconds or 0.1))
        time.sleep(0.3)
remote.stdin.close()
remote.wait(timeout=10)
