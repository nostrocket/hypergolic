#!/usr/bin/env python3
"""Launch the standalone development app on a disposable emulator and run one short journey.

Cold launch, a new identity, typing in UX Lab, saved data, one declined and one
approved signature, then a restart that must keep the identity and the data.
The emulator must be offline, so the approved test note cannot reach a relay.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import sys
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from driver import CheckFailed, Driver, label, node_bounds  # noqa: E402

NPUB = re.compile(r'npub1[023456789acdefghjklmnpqrstuvwxyz]{58}')
NOTE = 'Approval Lab test note'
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


def find(nodes, name, web=False):
    """Return the one visible control with this ID, or None. App and napplet IDs stay separate."""
    found = [node for node in nodes if identifier(node) == name and visible(node)
             and (node.get('_webview-depth', 0) > 0) == web]
    if len(found) > 1:
        raise CheckFailed(f'{name}: more than one visible control')
    return found[0] if found else None


def dialog_button(nodes, text):
    return next((node for node in nodes if node.get('class') == 'android.widget.Button'
                 and node.get('text', '').casefold() == text.casefold() and visible(node)), None)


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
    return [f"{'web' if node.get('_webview-depth', 0) else 'app'} {node.get('class', '').rsplit('.', 1)[-1]} "
            f"#{identifier(node)} {label(node)[:120]!r}"
            for node in nodes if visible(node) and (identifier(node) or label(node)
                                                    or node.get('class') == 'android.webkit.WebView')]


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

    def wait(self, name, web=False, enabled=True):
        def ready(nodes):
            node = find(nodes, name, web)
            return node is not None and (not enabled or node.get('enabled') == 'true')
        return find(self.driver.wait(ready, name)[1], name, web)

    def reveal(self, name, web=False):
        """Scroll the page that holds this control until the control is on screen."""
        deadline = time.monotonic() + self.driver.args.timeout
        while time.monotonic() < deadline:
            nodes = self.driver.nodes()[1]
            node = find(nodes, name, web)
            if node is not None and node.get('enabled') == 'true':
                return node
            pages = [page for page in nodes if visible(page) and page.get('class') ==
                     ('android.webkit.WebView' if web else 'android.widget.ScrollView')]
            if pages:
                x1, y1, x2, y2 = node_bounds(pages[0])
                x, height = (x1 + x2) // 2, y2 - y1
                self.adb('shell', 'input', 'swipe', str(x), str(y1 + height * 3 // 4),
                         str(x), str(y1 + height * 2 // 5), '400')
            time.sleep(0.5)
        raise CheckFailed('Control not reached: ' + name)

    def press(self, name, web=False):
        self.driver.tap(self.reveal(name, web))

    def expect_text(self, name, accepts, description):
        def ready(nodes):
            node = find(nodes, name, True)
            return node is not None and accepts(label(node))
        return label(find(self.driver.wait(ready, description)[1], name, True))

    def type_text(self, name, value):
        self.press(name, web=True)
        time.sleep(1)
        self.adb('shell', 'input', 'text', value)
        if re.search(r'mInputShown=true\b', self.adb('shell', 'dumpsys', 'input_method')):
            self.adb('shell', 'input', 'keyevent', '4')

    def launch(self):
        self.adb('shell', 'am', 'force-stop', self.package)
        started = time.monotonic()
        output = self.adb('shell', 'am', 'start', '-W', '-n',
                          self.package + '/org.nostrocket.hypergolic.dev.MainActivity', timeout=90)
        if 'Status: ok' not in output:
            raise CheckFailed('Android did not report a successful launch')
        nodes = self.driver.wait(lambda rows: selected_npub(rows) is not None, 'an open identity')[1]
        return selected_npub(nodes), round(time.monotonic() - started, 1)

    def open_lab(self, name):
        self.press('shell-settings')
        self.press('settings-section-developer')
        self.press('settings-open-' + name)

    def request_note(self, number):
        self.press('send', web=True)
        sheet = self.wait('approval-sheet-content')
        if label(sheet) != NOTE:
            raise CheckFailed('The signing sheet shows different content from the request')
        return f'Request {number} '

    def run(self):
        npub, seconds = self.launch()
        self.step('cold-launch-with-new-identity', {'seconds': seconds})
        self.expect_text('ready', lambda text: text.startswith('Ready'), 'UX Lab readiness')
        self.type_text('draft', self.marker)
        self.expect_text('draft-mirror', lambda text: text == self.marker, 'typed text in UX Lab')
        self.step('ux-lab-accepts-typing', {'text': self.marker})

        self.open_lab('state-lab')
        self.type_text('value', self.marker)
        self.press('write', web=True)
        self.expect_text('status', lambda text: text == 'Write confirmed.', 'saved napplet data')
        self.step('napplet-data-saved', {'text': self.marker})

        self.open_lab('approval-lab')
        request = self.request_note(1)
        self.step('signing-sheet-shows-the-request', {'content': NOTE})
        self.press('approval-sheet-reject')
        self.expect_text('status', lambda text: text.startswith(request + 'failed'), 'the declined request')
        self.step('declined-request-is-refused', {'request': 1})

        self.request_note(2)
        self.driver.tap(self.wait('approval-sheet-approve'))
        nodes = self.driver.wait(lambda rows: dialog_button(rows, 'Approve once') is not None,
                                 'the native signing review')[1]
        self.step('native-signing-review', {'button': 'Approve once'})
        self.driver.tap(dialog_button(nodes, 'Approve once'))
        nodes = self.driver.wait(lambda rows: signed_outcome(rows) is not None, 'the signed outcome')[1]
        self.step('approved-request-is-signed', {'outcome': signed_outcome(nodes)})

        restored, seconds = self.launch()
        if restored != npub:
            raise CheckFailed('The restart opened a different identity')
        self.open_lab('state-lab')
        self.press('read', web=True)
        self.expect_text('result', lambda text: text == self.marker, 'data saved before the restart')
        self.step('restart-keeps-identity-and-data', {'seconds': seconds, 'text': self.marker})


def require_disposable_offline(driver):
    if driver.adb_run('shell', 'getprop', 'ro.kernel.qemu') != '1':
        raise CheckFailed('This journey creates an identity. Use a disposable emulator.')
    if driver.adb_run('shell', 'settings', 'get', 'global', 'airplane_mode_on') != '1':
        raise CheckFailed('Turn on airplane mode, so that the approved test note cannot be published')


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
