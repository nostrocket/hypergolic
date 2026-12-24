#!/usr/bin/env python3
"""Scratch only: Discover, Shortwave (a Nearby napplet) and Upload Lab on a disposable offline emulator."""
import argparse, json, sys, time
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from driver import CheckFailed, Driver, label
from launch_journey import (Journey, app_text, dialog_button, find, identifier, in_napplet, kind, napplet_button, napplet_field,
                            require_disposable_offline, summary, visible)

ROOM, MESSAGE = 'Testroom', 'Hello' + str(int(time.time()))


class Capabilities(Journey):
    def show(self, title):
        print('\n'.join('  ' + line for line in summary(self.driver.nodes()[1])[:60]), flush=True)
        self.step(title, {})

    def home(self):
        for _ in range(8):
            nodes = self.driver.nodes()[1]
            if find(nodes, 'home-overview') is not None:
                return
            node = next((node for name in ('settings-room-back', 'settings-done', 'shell-home-button')
                         for node in [find(nodes, name)] if node is not None), None)
            self.driver.tap(node) if node is not None else self.adb('shell', 'input', 'keyevent', '4')
            time.sleep(1.5)
        self.wait('home-overview')

    def focused(self, title):
        self.driver.wait(lambda nodes: (node := find(nodes, 'focused-napplet-name')) is not None and label(node) == title, title)

    def discover(self):
        self.home()
        self.press('home-pin-napplet-discovery-1')
        self.focused('Discover')
        # With no relay to answer, Discover must still load, get its relay grant and say what went wrong.
        self.expect_text(lambda text: 'Recently published' in text, 'the Discover directory')
        for wrong in ('Directory access is unavailable',):
            if any(wrong in label(node) for node in in_napplet(self.driver.nodes()[1])):
                raise CheckFailed('Discover has no relay access')
        self.expect_text(lambda text: 'usable response' in text or 'Refresh to check' in text or 'could not' in text.lower(), 'the offline notice')
        self.show('discover-opens')

    def upload(self):
        self.open_lab('upload-lab')
        self.press_in_napplet('Request PNG upload')
        self.wait('upload-approve')
        self.show('upload-review')
        self.press('upload-reject')
        self.expect_text(lambda text: text.startswith('Upload cancelled'), 'a rejected upload')
        self.step('rejected-upload-is-refused', {})
        if find(self.driver.nodes()[1], 'upload-outcome') is not None:
            self.press('upload-outcome')
        self.press_in_napplet('Request PNG upload')
        self.press('upload-approve')
        def outcome(nodes):
            return find(nodes, 'upload-outcome') is not None or dialog_button(nodes, 'Approve once') is not None
        nodes = self.driver.wait(outcome, 'an upload result')[1]
        if dialog_button(nodes, 'Approve once') is not None:
            self.show('upload-signing-review')
            self.choose('Approve once')
            nodes = self.driver.wait(lambda rows: find(rows, 'upload-outcome') is not None, 'an upload result')[1]
        text = label(find(nodes, 'upload-outcome'))
        print('  UPLOAD ' + text, flush=True)
        self.step('approved-upload-is-attempted', {'outcome': text})

    def fill(self, value):
        """The keyboard moves the page while it opens, so tap, wait, and check what the field holds."""
        for attempt in range(4):
            time.sleep(2)
            field = self.reveal(napplet_field(), 'text field', 'WebView')
            if field.get('text') == value:
                break
            print(f"  TYPING try {attempt + 1}: field {field.get('text')!r} focused {field.get('focused')}", flush=True)
            if field.get('focused') != 'true' or attempt:
                self.driver.tap(field)
                time.sleep(2)
            self.adb('shell', 'input', 'text', value)
        else:
            raise CheckFailed('The field never held the typed text')
        if 'mInputShown=true' in self.adb('shell', 'dumpsys', 'input_method'):
            self.adb('shell', 'input', 'keyevent', '4')
            time.sleep(1)

    def shortwave(self):
        self.press('shell-settings')
        self.press('settings-section-defaults')
        self.press('routing-packaged-chat-nearby-group-chat')
        self.wait('routing-package-approve')
        self.show('shortwave-launch-review')
        self.press('routing-package-approve')
        self.focused('Shortwave')
        self.reveal(napplet_button('New room'), 'Shortwave with its Nearby grant', 'WebView')
        self.show('shortwave-opens')
        for approve in (True,):  # Alone, so a leftover message cannot be mistaken for a new one.
            if napplet_button('Create room')(self.driver.nodes()[1]) is None:
                self.press_in_napplet('New room')
                self.fill(ROOM)
            self.press_in_napplet('Create room')
            self.wait('neighbor-review-approve')
            if approve:
                self.show('nearby-review')
            self.press('neighbor-review-approve' if approve else 'neighbor-review-cancel')
            if not approve:
                self.expect_text(lambda text: text.startswith('The room was not created'), 'a cancelled room')
                self.step('cancelled-room-is-refused', {})
        for second in range(12):
            time.sleep(1)
            rows = in_napplet(self.driver.nodes()[1])
            print(f"  AFTER {second}: " + ' | '.join(label(node) for node in rows if label(node))[:300], flush=True)
        if napplet_button('Close')(self.driver.nodes()[1]) is not None:
            self.show('dialog-still-open')
            self.press_in_napplet('Close')
            time.sleep(1)
            self.driver.tap(self.reveal(lambda nodes: next((node for node in in_napplet(nodes) if kind(node) == 'Button' and ROOM in label(node)), None), 'the new room in the list', 'WebView'))
        self.reveal(napplet_button('Room details'), 'the new room', 'WebView')
        self.show('room-created')
        self.fill(MESSAGE)
        self.press_in_napplet('Send message')
        nodes = self.driver.wait(lambda rows: dialog_button(rows, 'Approve once') is not None or
                                 any('connection' in label(node) or label(node) in ('Sent', 'Not sent', 'Send unconfirmed') for node in in_napplet(rows)), 'the message result')[1]
        if dialog_button(nodes, 'Approve once') is not None:
            if app_text(lambda text: text == MESSAGE)(nodes) is None:
                raise CheckFailed('The review does not show the message')
            self.show('message-signing-review')
            self.choose('Approve once')
            time.sleep(6)
        self.show('message-after-sending')

        self.launch()
        self.focused('Shortwave')
        if napplet_button('Back to chats')(self.driver.nodes()[1]) is not None:
            self.press_in_napplet('Back to chats')
        self.reveal(lambda nodes: next((node for node in in_napplet(nodes) if kind(node) == 'Button' and ROOM in label(node)), None), 'the room after a restart', 'WebView')
        self.show('restart-keeps-the-room')

    def support(self):
        self.open_lab('nap-support')
        self.expect_text(lambda text: 'packaged profile for published napplets' in text, 'the support report')
        self.show('support-report')

    def run(self):
        self.launch(first=True)
        self.expect_text(lambda text: text.startswith('Ready'), 'UX Lab readiness')
        failed = []
        for part in (self.shortwave, self.upload):
            try:
                part()
            except Exception as error:
                failed.append(f'{part.__name__}: {error}')
                print('FAILED ' + failed[-1], flush=True)
                try:
                    nodes = self.driver.capture('failure-' + part.__name__)
                    print('\n'.join(summary(nodes)), flush=True)
                except Exception as problem:
                    print(problem, flush=True)
                self.launch()
        if failed:
            raise CheckFailed('; '.join(failed))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--serial', default='emulator-5554'); parser.add_argument('--package', default='org.nostrocket.hypergolic.dev')
    parser.add_argument('--adb'); parser.add_argument('--timeout', type=float, default=60); parser.add_argument('--output', required=True)
    args = parser.parse_args(); args.launch, args.scenario = False, 'capability-journey'
    driver = Driver(args); status = 1
    try:
        require_disposable_offline(driver); Capabilities(driver).run(); status = 0; print('ALL PASSED', flush=True)
    except Exception as error:
        print('FAILED ' + str(error), flush=True)
    (driver.out / 'result.json').write_text(json.dumps(driver.result, indent=2))
    return status


raise SystemExit(main())
