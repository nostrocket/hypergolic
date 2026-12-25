#!/usr/bin/env python3
"""Launch the standalone development app on a disposable emulator and run one short journey.

Cold launch, the first-run choice, a new identity, typing in UX Lab, saved data, the signing
review (details, declining, leaving the app, pausing and one approval), a restart that must keep
the identity and the data, then more napplets than can stay loaded.
The approved test note is real, so the journey refuses to start while the emulator can
reach the internet. Airplane mode is not enough: it leaves an emulator connected.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import subprocess
import sys
import time
from xml.etree.ElementTree import ParseError

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from driver import CheckFailed, Driver, label, node_bounds  # noqa: E402

NPUB = re.compile(r'npub1[023456789acdefghjklmnpqrstuvwxyz]{58}')
NOTE = 'Approval Lab test note'
OUTSIDE = ('1.1.1.1', '8.8.8.8', 'github.com')
# Both follow a completed signature. A declined or failed signature reads differently.
SIGNED_WITHOUT_RELAY = ('No relay accepted the event.', 'Publication could not be confirmed.')


def identifier(node):
    return node.get('resource-id', '').rsplit('/', 1)[-1]


def visible(node):
    try:
        node_bounds(node)
    except CheckFailed:
        return False
    return True


def kind(node):
    return node.get('class', '').rsplit('.', 1)[-1]


def only(found, name):
    if len(found) > 1:
        raise CheckFailed(f'{name}: more than one visible control')
    return found[0] if found else None


def find(nodes, name):
    """Return the one visible app control with this ID, or None. A napplet's controls never count."""
    return only([node for node in nodes if identifier(node) == name and visible(node)
                 and node.get('_webview-depth', 0) == 0], name)


# Android's WebView does not expose HTML IDs, so napplet controls are found as a screen reader finds them.
def in_napplet(nodes):
    return [node for node in nodes if node.get('_webview-depth', 0) > 0 and visible(node)]


def napplet_button(name):
    return lambda nodes: only([node for node in in_napplet(nodes) if kind(node) == 'Button'
                               and label(node) == name], name)


def napplet_field(other=None):
    """The one text field, leaving out a field that still holds the text in `other`."""
    return lambda nodes: only([node for node in in_napplet(nodes) if kind(node) == 'EditText'
                               and (other is None or node.get('text') != other)], 'text field')


def napplet_text(accepts):
    return lambda nodes: next((node for node in in_napplet(nodes) if kind(node) != 'EditText'
                               and accepts(label(node))), None)


def dialog_button(nodes, text):
    """An enabled button of a native dialog, which has a label and no ID. A napplet's button never counts."""
    return next((node for node in nodes if node.get('class') == 'android.widget.Button'
                 and node.get('text', '').casefold() == text.casefold() and visible(node)
                 and node.get('enabled') == 'true' and node.get('_webview-depth', 0) == 0), None)


def app_text(accepts):
    return lambda nodes: next((node for node in nodes if node.get('_webview-depth', 0) == 0 and visible(node)
                               and accepts(node.get('text', ''))), None)


def selected_npub(nodes):
    node = find(nodes, 'shell-settings')
    match = NPUB.search(label(node)) if node else None
    return match[0] if match else None


def signed_outcome(nodes):
    node = find(nodes, 'approval-outcome')
    text = label(node) if node else ''
    if not text:
        return None
    if not text.startswith(SIGNED_WITHOUT_RELAY):
        raise CheckFailed('Approved request did not reach publication: ' + text)
    return text


def summary(nodes):
    """One line for each visible node that has text or an ID, so the job log alone explains a failure."""
    return [f"{'web' if node.get('_webview-depth', 0) else 'app'} {kind(node)} "
            f"#{identifier(node)} {label(node)[:120]!r}"
            for node in nodes if visible(node) and (identifier(node) or label(node)
                                                    or kind(node) in ('WebView', 'EditText'))]


class Journey:
    def __init__(self, driver):
        self.driver = driver
        self.package = driver.args.package
        self.marker = 'Journey' + str(int(time.time()))

    def adb(self, *arguments, **options):
        return self.driver.adb_run(*arguments, **options)

    def step(self, name, details):
        self.driver.check(name, details)
        self.driver.capture(f"{len(self.driver.result['captures']) + 1:02}-{name}")
        print('PASS ' + name, flush=True)

    def wait(self, name):
        def ready(nodes):
            node = find(nodes, name)
            return node is not None and node.get('enabled') == 'true'
        return find(self.driver.wait(ready, name)[1], name)

    def reveal(self, select, description, page):
        """Scroll the page down, then back up, until the wanted node is on screen and enabled."""
        deadline = time.monotonic() + self.driver.args.timeout
        before, down = None, True
        while time.monotonic() < deadline:
            try:
                nodes = self.driver.nodes()[1]
            except (CheckFailed, ParseError, subprocess.TimeoutExpired):  # The screen was still changing.
                continue
            node = select(nodes)
            if node is not None and node.get('enabled') == 'true':
                return node
            now = [(label(node), node.get('bounds')) for node in nodes]
            if now == before:
                down = not down
            before = now
            pages = [node for node in nodes if visible(node) and kind(node) == page]
            if pages:
                x1, y1, x2, y2 = node_bounds(pages[0])
                x, low, high = (x1 + x2) // 2, y1 + (y2 - y1) * 3 // 4, y1 + (y2 - y1) * 2 // 5
                start, end = (low, high) if down else (high, low)
                self.adb('shell', 'input', 'swipe', str(x), str(start), str(x), str(end), '400')
            time.sleep(0.5)
        raise CheckFailed('Not reached: ' + description)

    def press(self, name):
        self.driver.tap(self.reveal(lambda nodes: find(nodes, name), name, 'ScrollView'))

    def press_in_napplet(self, name):
        self.driver.tap(self.reveal(napplet_button(name), name, 'WebView'))

    def expect_text(self, accepts, description):
        return label(self.reveal(napplet_text(accepts), description, 'WebView'))

    def type_text(self, value, other=None):
        self.driver.tap(self.reveal(napplet_field(other), 'text field', 'WebView'))
        time.sleep(1)
        self.adb('shell', 'input', 'text', value)
        if re.search(r'mInputShown=true\b', self.adb('shell', 'dumpsys', 'input_method')):
            self.adb('shell', 'input', 'keyevent', '4')

    def launch(self, first=False):
        self.adb('shell', 'am', 'force-stop', self.package)
        started = time.monotonic()
        output = self.adb('shell', 'am', 'start', '-W', '-n',
                          self.package + '/org.nostrocket.hypergolic.dev.MainActivity', timeout=90)
        if 'Status: ok' not in output:
            raise CheckFailed('Android did not report a successful launch')
        if first:
            self.wait('first-run-import')
            self.step('first-run-offers-choices', {'identityCreated': False})
            self.press('first-run-create')
        nodes = self.driver.wait(lambda rows: selected_npub(rows) is not None, 'an open identity')[1]
        return selected_npub(nodes), round(time.monotonic() - started, 1)

    def open_lab(self, name):
        self.press('shell-settings')
        self.press('settings-section-developer')
        self.press('settings-open-' + name)

    def review(self):
        """Wait for the one signing review, which must name the action and show the note before it can be approved."""
        nodes = self.driver.wait(lambda rows: dialog_button(rows, 'Approve once') is not None,
                                 'a signing review that can be approved')[1]
        for text in ('Publish a note', NOTE):
            if app_text(lambda shown, wanted=text: shown == wanted)(nodes) is None:
                raise CheckFailed('The signing review does not show: ' + text)

    def choose(self, button):
        nodes = self.driver.wait(lambda rows: dialog_button(rows, button) is not None, button)[1]
        self.driver.tap(dialog_button(nodes, button))

    def expect_refused(self, number):
        self.expect_text(lambda text: text.startswith(f'Request {number} failed'), f'request {number} refused')

    def leave_and_return(self):
        self.adb('shell', 'input', 'keyevent', 'KEYCODE_HOME')
        time.sleep(3)
        if self.package in self.adb('shell', 'dumpsys activity activities | grep -m1 -i ResumedActivity'):
            raise CheckFailed('The app is still in front after pressing Home')
        self.adb('shell', 'am', 'start', '-W', '-n', self.package + '/org.nostrocket.hypergolic.dev.MainActivity')

    def signing(self):
        self.press_in_napplet('Send note')
        self.review()
        self.step('signing-review', {'content': NOTE})
        self.driver.tap(self.reveal(lambda nodes: dialog_button(nodes, 'Show details'), 'Show details', 'ScrollView'))
        exact = self.reveal(app_text(lambda text: '"' + NOTE + '"' in text), 'the exact event', 'ScrollView')
        self.step('signing-review-details', {'exactEvent': exact.get('text')})
        self.choose('Decline')
        self.expect_refused(1)
        self.step('declined-request-is-refused', {'request': 1})

        self.press_in_napplet('Send 3 notes')
        self.review()
        self.leave_and_return()
        self.wait('approval-resume')
        self.expect_refused(2)
        self.step('leaving-the-app-declines-the-open-review', {'request': 2})
        self.press('approval-resume')
        self.review()
        self.choose('Decline and pause')
        self.wait('approval-resume')
        self.expect_refused(3)
        self.step('decline-and-pause-holds-the-next-review', {'request': 3})
        self.press('approval-resume')
        self.review()
        self.choose('Approve once')
        nodes = self.driver.wait(lambda rows: signed_outcome(rows) is not None, 'the signed outcome')[1]
        self.step('approved-request-is-signed', {'request': 4, 'outcome': signed_outcome(nodes)})

    def open_card(self, title):
        self.press('shell-napplet-menu')
        self.press('shell-menu-overview')
        time.sleep(1)  # The cards move into place.
        self.driver.tap(self.reveal(lambda nodes: only([node for node in nodes if label(node) == 'Open ' + title
                                                        and visible(node)], title), title, 'ScrollView'))
        self.driver.wait(lambda rows: find(rows, 'focused-napplet-name') is not None
                         and label(find(rows, 'focused-napplet-name')) == title, title)

    def type_after_review(self):
        """Let a signing review interrupt typing, decline it, then type again without tapping the field."""
        send = self.reveal(napplet_button('Send after 5 seconds'), 'the delayed request', 'WebView')
        field = napplet_field()(self.driver.nodes()[1])
        if field is None:
            raise CheckFailed('The note field and the delayed request are not on screen together')
        self.driver.tap(send)
        self.driver.tap(field)
        self.adb('shell', 'input', 'text', 'One')
        self.choose('Decline')
        self.driver.wait(lambda rows: napplet_field()(rows) is not None, 'the note field')
        time.sleep(1)
        self.adb('shell', 'input', 'text', 'Two')
        self.driver.wait(lambda rows: any('OneTwo' in node.get('text', '') for node in in_napplet(rows)
                                          if kind(node) == 'EditText'), 'text typed after the review closed')
        self.step('typing-continues-after-a-review', {'typed': 'OneTwo'})

    def title(self):
        return label(self.wait('focused-napplet-name'))

    def memory(self):
        """Open more napplets than can stay loaded. State Lab is open and idle when this starts."""
        idle = self.title()
        self.open_lab('close-lab')
        self.type_text(self.marker)
        self.expect_text(lambda text: text == 'Unsaved', 'an unsaved draft')
        unsaved = self.title()
        for _ in range(8):
            self.open_lab('ux-lab')
            self.expect_text(lambda text: text.startswith('Ready'), 'UX Lab readiness')
        self.open_card(idle)
        notice = idle + ' was reloaded to free up memory. Unsaved changes may have been lost.'
        self.driver.wait(lambda rows: app_text(lambda text: text == notice)(rows) is not None, 'the reload notice')
        self.step('an-idle-napplet-was-unloaded-and-says-so', {'notice': notice})
        self.open_card(unsaved)
        self.expect_text(lambda text: text == 'Unsaved', 'the draft kept in memory')
        nodes = self.driver.nodes()[1]
        if find(nodes, 'reload-notice') is not None or not any(node.get('text') == self.marker for node in in_napplet(nodes)):
            raise CheckFailed('The napplet with unsaved work was reloaded')
        self.step('unsaved-work-stays-loaded', {'draft': self.marker})

    def run(self):
        npub, seconds = self.launch(first=True)
        self.step('cold-launch-with-new-identity', {'seconds': seconds})
        self.expect_text(lambda text: text.startswith('Ready'), 'UX Lab readiness')
        self.type_text(self.marker)
        self.expect_text(lambda text: text == self.marker, 'typed text in UX Lab')
        self.step('ux-lab-accepts-typing', {'text': self.marker})

        self.open_lab('state-lab')
        self.type_text(self.marker, other='sample')
        self.press_in_napplet('Write')
        self.expect_text(lambda text: text == 'Write confirmed.', 'saved napplet data')
        self.step('napplet-data-saved', {'text': self.marker})

        self.open_lab('approval-lab')
        self.signing()
        self.type_after_review()

        restored, seconds = self.launch()
        if restored != npub:
            raise CheckFailed('The restart opened a different identity')
        self.open_lab('state-lab')
        self.press_in_napplet('Read')
        self.expect_text(lambda text: text == self.marker, 'data saved before the restart')
        self.step('restart-keeps-identity-and-data', {'seconds': seconds, 'text': self.marker})
        self.memory()


def require_disposable_offline(driver):
    if driver.adb_run('shell', 'getprop', 'ro.kernel.qemu') != '1':
        raise CheckFailed('This journey creates an identity. Use a disposable emulator.')
    for host in OUTSIDE:
        # Only an ordinary connection failure counts. A missing tool or a hung command also stops the journey.
        outcome = driver.adb_run('shell', f'nc -w 5 {host} 443 </dev/null >/dev/null 2>&1; echo $?')
        if outcome != '1':
            raise CheckFailed(f'The emulator can reach {host}, or that could not be checked ({outcome}). '
                              'The approved test note would be published.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--serial', default='emulator-5554')
    parser.add_argument('--package', default='org.nostrocket.hypergolic.dev')
    parser.add_argument('--adb')
    parser.add_argument('--timeout', type=float, default=60)
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    args.launch, args.scenario = False, 'launch-journey'
    driver = Driver(args)
    driver.result['scope'] = 'Standalone development app on an offline emulator'
    driver.result['limitations'] = ['No protected key storage, biometrics, Bluetooth, relay delivery or iOS proof.']
    status = 1
    try:
        require_disposable_offline(driver)
        driver.metadata()
        Journey(driver).run()
        driver.result['status'], status = 'passed', 0
    except Exception as error:  # The receipt must record every failure.
        driver.result.update(status='failed', error=str(error))
        print('FAILED ' + str(error), file=sys.stderr)
        # The hierarchy can be the thing that failed, so save the screen separately.
        try:
            (driver.out / 'failure.png').write_bytes(driver.adb_run('exec-out', 'screencap', '-p', binary=True))
            print('On screen:\n' + '\n'.join(summary(driver.capture('failure-hierarchy'))), file=sys.stderr)
        except Exception as capture_error:
            driver.result['captureError'] = str(capture_error)
    finally:
        (driver.out / 'result.json').write_text(json.dumps(driver.result, indent=2) + '\n')
    return status


if __name__ == '__main__':
    raise SystemExit(main())
