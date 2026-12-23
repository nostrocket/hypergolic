#!/usr/bin/env python3
"""Scratch proof on a disposable offline emulator. Never merge.

Two napplets on screen earlier start 12 long reads each while a third is in front, and the third makes one read.
Then held reads must stop when the app leaves the screen and when their napplet closes.
"""
import json
import re
import sys
import time

import launch_journey as base
from driver import CheckFailed

RESERVED = '--without-reservation' not in sys.argv
if not RESERVED:
    sys.argv.remove('--without-reservation')


class Authority(base.Journey):
    def result(self, prefix):
        return self.expect_text(lambda text: text.startswith(prefix), prefix)[len(prefix):]

    def log(self):
        self.press_in_napplet('Show log')
        value = json.loads(self.result('Probe log '))
        print('LOG ' + json.dumps(value), flush=True)
        return value

    def settle(self):
        deadline = time.monotonic() + 90
        while time.monotonic() < deadline:
            value = self.log()
            if value['held'] == 0:
                return value
            time.sleep(8)
        raise CheckFailed('Held reads never ended')

    def stopped(self, name, value):
        print(name, json.dumps(value), flush=True)
        if sum(value['aborted'].values()) != 4 or value['held'] or value['released'] or 'timer' in value['aborted']:
            raise CheckFailed(f'{name}: {value}')
        if value['slowestMs'] > 900:
            raise CheckFailed(f'{name} was slow: {value}')
        self.step(name, value)

    def run(self):
        self.launch(first=True)
        for _ in range(2):
            self.open_lab('state-lab')
            self.press_in_napplet('Wait for start')
            self.expect_text(lambda text: text == 'Probe waiting', 'a waiting napplet')
        self.open_lab('state-lab')
        self.press_in_napplet('Race')
        text = self.result('Probe race ')
        print('RACE reserved=' + str(RESERVED) + ' ' + text, flush=True)
        match = re.match(r'(\d+) ms (.*)', text)
        fast = int(match[1]) < 2000 and match[2].startswith('{')
        if RESERVED:
            held = json.loads(match[2])
            if not fast or held['held'] != 6 or sorted(held['sessions'].values()) != [2, 4]:
                raise CheckFailed('The focused napplet did not keep its place: ' + text)
        elif fast:
            raise CheckFailed('The control answered quickly, so this test proves nothing: ' + text)
        self.step('focused-napplet-race', {'reserved': RESERVED, 'result': text})
        self.settle()

        self.press_in_napplet('Hold now')
        time.sleep(3)
        self.leave_and_return()
        self.stopped('leaving-the-app-stops-held-reads', self.log())

        self.press_in_napplet('Hold now')
        time.sleep(3)
        self.press('shell-napplet-menu')
        self.press('shell-close')
        nodes = self.driver.wait(lambda rows: base.find(rows, 'close-confirm') is not None or
                                 base.find(rows, 'shell-settings') is not None, 'the close prompt or a closed napplet')[1]
        if base.find(nodes, 'close-confirm') is not None:
            self.press('close-confirm')
        time.sleep(2)
        self.open_lab('state-lab')
        self.stopped('closing-the-napplet-stops-held-reads', self.log())


base.Journey = Authority
raise SystemExit(base.main())
