#!/usr/bin/env python3
"""First run, key backup, restore and recovery in the standalone app on a disposable, rooted emulator.

It creates and deletes throwaway identities, sets a screen lock and damages the stored vault, so it refuses to
run on anything but an emulator that cannot reach the internet.
"""
from __future__ import annotations

import argparse
import base64
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
from xml.etree.ElementTree import ParseError

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from driver import CheckFailed, Driver, label, parse_nodes, run  # noqa: E402
from launch_journey import Journey, find, identifier, kind, require_disposable_offline, summary, visible  # noqa: E402

PIN = '1234'
PASSWORD = 'throwaway-journey-pass'
SECRET = re.compile(r'nsec1[02-9ac-hj-np-z]{20}|(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])', re.IGNORECASE)
PROMPT = 'Back up identity'


def exact(text):
    return lambda nodes: next((node for node in nodes if visible(node)
                               and label(node).strip().casefold() == text.casefold()), None)


def starting(*texts):
    return lambda nodes: next((node for node in nodes if visible(node) and label(node).startswith(texts)), None)


def fields(nodes):
    return [node for node in nodes if kind(node) == 'EditText' and visible(node)]


class KeyJourney(Journey):
    def __init__(self, driver, node):
        super().__init__(driver)
        self.node = node
        self.vault = f'/data/user/0/{self.package}/no_backup'

    # The system's own screens (PIN, file picker, share sheet) belong to other packages.
    def screen(self):
        # A dump that fails leaves the last file behind, so remove it first.
        self.adb('shell', 'rm', '-f', '/sdcard/key-journey.xml')
        self.adb('shell', 'uiautomator', 'dump', '/sdcard/key-journey.xml', timeout=20)
        return parse_nodes(self.adb('exec-out', 'cat', '/sdcard/key-journey.xml', binary=True))

    def see(self, select, description, timeout=40):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                node = select(self.screen())
                if node is not None and node.get('enabled') == 'true':
                    return node
            except (CheckFailed, ParseError, subprocess.TimeoutExpired):
                pass  # The screen was still changing.
            time.sleep(0.3)
        raise CheckFailed('Not seen: ' + description)

    def touch(self, select, description):
        self.driver.tap(self.see(select, description))
        time.sleep(0.6)

    def gone(self, select, description, timeout=30):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                if select(self.screen()) is None:
                    return
            except (CheckFailed, ParseError, subprocess.TimeoutExpired):
                pass
            time.sleep(0.3)
        raise CheckFailed('Still shown: ' + description)

    def note(self, name, details):
        """Like step(), for screens that belong to the system."""
        self.driver.check(name, details)
        number = len(self.driver.result['captures']) + 1
        png = self.adb('exec-out', 'screencap', '-p', binary=True)
        (self.driver.out / f'{number:02}-{name}.png').write_bytes(png)
        self.driver.result['captures'].append({'name': name})
        print('PASS ' + name, flush=True)

    def write(self, index, text):
        """Type into one native field, replacing what it holds. A busy emulator can drop keys, so check the length."""
        field = lambda nodes: fields(nodes)[index] if len(fields(nodes)) > index else None
        held = -1
        for _ in range(4):
            self.driver.tap(self.see(field, f'field {index + 1}'))
            time.sleep(0.5)
            if self.api >= 31:
                self.adb('shell', 'input', 'keycombination', '113', '29')
                self.adb('shell', 'input', 'keyevent', '67')
            else:
                self.adb('shell', 'input', 'keyevent', '123')
                for _ in range(6):
                    self.adb('shell', 'input', 'keyevent', *(['67'] * 40))
            for start in range(0, len(text), 30):
                self.adb('shell', 'input', 'text', text[start:start + 30], timeout=60)
            self.hide_keyboard()
            held = len(self.see(field, f'field {index + 1}').get('text', ''))
            if held == len(text):
                return
        raise CheckFailed(f'Field {index + 1} holds {held} characters instead of {len(text)}')

    def hide_keyboard(self):
        if re.search(r'mInputShown=true\b', self.adb('shell', 'dumpsys', 'input_method')):
            self.adb('shell', 'input', 'keyevent', '4')
            time.sleep(0.5)

    def start(self):
        self.adb('shell', 'am', 'force-stop', self.package)
        self.resume()

    def resume(self):
        output = self.adb('shell', 'am', 'start', '-W', '-n',
                          self.package + '/org.nostrocket.hypergolic.dev.MainActivity', timeout=90)
        if 'Error' in output:
            raise CheckFailed('Android did not start the app: ' + output)

    def unlock(self):
        self.adb('shell', 'input', 'keyevent', 'KEYCODE_SLEEP')
        time.sleep(1)
        self.adb('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP')
        time.sleep(1)
        self.adb('shell', 'wm', 'dismiss-keyguard')
        time.sleep(2)
        self.adb('shell', 'input', 'text', PIN)
        self.adb('shell', 'input', 'keyevent', '66')
        time.sleep(3)
        if re.search(r'(mDreamingLockscreen|isKeyguardShowing|mShowingLockscreen)=true', self.adb('shell', 'dumpsys', 'window')):
            raise CheckFailed('The emulator is still locked')

    def focus(self):
        found = re.search(r'mCurrentFocus=Window\{([0-9a-f]+)', self.adb('shell', 'dumpsys', 'window'))
        return found.group(1) if found else None

    def confirm_lock(self):
        """Android 11 and later show a prompt over the app. Android 8 to 10 open a separate page."""
        self.see(lambda nodes: next((node for node in nodes if node.get('password') == 'true'
                                     and node.get('package') in ('com.android.systemui', 'com.android.settings')), None),
                 'the system PIN page')
        time.sleep(1)  # The page is visible before it takes the keyboard.
        page = self.focus()
        for _ in range(3):
            self.adb('shell', 'input', 'text', PIN)
            self.adb('shell', 'input', 'keyevent', '66')
            deadline = time.monotonic() + 8
            while time.monotonic() < deadline:
                if self.focus() not in (page, None):
                    return
                time.sleep(0.3)
        raise CheckFailed('The system PIN page did not accept the PIN')

    def files(self):
        listing = self.adb('shell', f'cd {self.vault} && find . -type f -path "*native-signer*" | sort')
        return {name: self.adb('exec-out', 'cat', f'{self.vault}/{name}', binary=True) for name in listing.splitlines()}

    def store(self, data):
        text = base64.b64encode(data).decode()
        self.adb('shell', f'echo {text} | base64 -d > {self.vault}/native-signer/vault.bin')
        if self.files()['./native-signer/vault.bin'] != data:
            raise CheckFailed('The test could not change the stored vault')

    def identity_room(self):
        if find(self.driver.nodes()[1], 'settings-room-back') is None:
            self.press('shell-settings')
            self.press('settings-section-identity')
        self.reveal(lambda nodes: find(nodes, 'identity-local-name'), 'the identity room', 'ScrollView')

    def app_npub(self):
        self.start()
        return self.opened()

    def opened(self):
        from launch_journey import selected_npub
        nodes = self.driver.wait(lambda rows: selected_npub(rows) is not None, 'an open identity', timeout=120)[1]
        return selected_npub(nodes)

    def first_run(self):
        self.start()
        nodes = self.driver.wait(lambda rows: find(rows, 'first-run-create') is not None, 'the first-run choices', timeout=120)[1]
        for name in ('first-run-import', 'first-run-signer'):
            if find(nodes, name) is None:
                raise CheckFailed('First run does not offer ' + name)
        if self.files():
            raise CheckFailed('First run stored something before a choice was made')

    def choices(self):
        self.first_run()
        self.step('first-run-choices-store-nothing', {'choices': 3})
        self.start()
        self.wait('first-run-create')
        self.press('first-run-signer')
        self.wait('first-run-android-signer')
        self.wait('first-run-remote-signer')
        self.step('first-run-signer-choices', {})
        self.adb('shell', 'input', 'keyevent', '4')
        self.press('first-run-import')
        self.see(exact('Import private key'), 'the key panel')
        self.note('first-run-key-panel', {'secureScreenshot': True})
        self.write(0, 'nsec1notakey')
        self.touch(exact('Prepare import'), 'Prepare import')
        self.see(starting('Enter a valid nsec'), 'the invalid key message')
        self.hide_keyboard()
        self.touch(exact('Cancel'), 'Cancel')
        self.wait('first-run-create')
        if self.files():
            raise CheckFailed('Cancelling the key panel stored something')
        self.step('cancelled-key-entry-returns-to-the-choices', {})
        self.press('first-run-create')
        npub = self.opened()
        if self.app_npub() != npub:
            raise CheckFailed('The restart opened a different identity')
        self.step('created-identity-survives-a-restart', {})
        return npub

    def open_review(self):
        self.identity_room()
        self.press('identity-backup-start')

    def encrypted_backup(self, npub):
        self.identity_room()
        self.reveal(lambda nodes: find(nodes, 'identity-backup-unavailable'), 'the screen lock advice', 'ScrollView')
        self.step('backup-asks-for-a-screen-lock-first', {})
        self.adb('shell', 'locksettings', 'set-pin', PIN)
        self.unlock()
        if self.app_npub() != npub:
            raise CheckFailed('Adding a screen lock changed the identity')
        self.identity_room()
        self.write_name()
        self.open_review()
        self.wait('identity-backup-encrypt')
        self.step('backup-review', {})

        self.press('identity-backup-encrypt')
        self.see(lambda nodes: next((node for node in nodes if node.get('password') == 'true'), None), 'the system PIN page')
        self.note('screen-lock-confirmation', {})
        self.adb('shell', 'input', 'keyevent', '4')
        time.sleep(1)
        self.adb('shell', 'input', 'keyevent', '4') if find_password(self.screen()) else None
        self.wait('identity-backup-error')
        self.step('declined-screen-lock-makes-no-backup', {})

        self.press('identity-backup-encrypt')
        self.confirm_lock()
        self.see(exact('Choose a backup password'), 'the password panel')
        self.adb('shell', 'input', 'keyevent', 'KEYCODE_HOME')
        time.sleep(2)
        self.resume()
        self.gone(exact('Choose a backup password'), 'the password panel after leaving the app')
        self.step('leaving-the-app-closes-the-password-panel', {})
        if find(self.driver.nodes()[1], 'identity-backup-encrypt') is None:
            self.open_review()
        self.press('identity-backup-encrypt')
        self.confirm_lock()
        self.see(exact('Choose a backup password'), 'the password panel')
        self.write(0, 'short')
        self.touch(exact('Encrypt backup'), 'Encrypt backup')
        self.see(starting('Use at least 12 characters.'), 'the length message')
        self.write(0, PASSWORD)
        self.write(1, PASSWORD + 'x')
        self.touch(exact('Encrypt backup'), 'Encrypt backup')
        self.see(exact('The passwords do not match.'), 'the mismatch message')
        self.write(1, PASSWORD)
        started = time.monotonic()
        self.touch(exact('Encrypt backup'), 'Encrypt backup')
        self.wait('identity-backup-save')
        self.step('encrypted-backup-ready', {'seconds': round(time.monotonic() - started, 1)})

    def write_name(self):
        self.reveal(lambda nodes: find(nodes, 'identity-local-name'), 'the key name field', 'ScrollView')
        self.driver.tap(find(self.driver.nodes()[1], 'identity-local-name'))
        time.sleep(0.5)
        self.adb('shell', 'input', 'text', 'Journey')
        self.hide_keyboard()
        self.press('identity-local-name-save')
        self.see(exact('Key name saved.'), 'the saved key name')

    def deliver(self, npub):
        self.press('identity-backup-save')
        self.see(lambda nodes: next((node for node in fields(nodes) if 'hypergolic-backup-' in node.get('text', '')), None),
                 'the file picker')
        self.note('file-picker', {})
        self.hide_keyboard()
        self.adb('shell', 'input', 'keyevent', '4')
        time.sleep(1)
        if find(self.driver.wait(lambda rows: find(rows, 'identity-backup-save') is not None, 'the backup review')[1],
                'identity-backup-delivered'):
            raise CheckFailed('A cancelled save was reported as saved')
        self.press('identity-backup-save')
        self.see(lambda nodes: next(iter(fields(nodes)), None), 'the file picker')
        self.hide_keyboard()
        self.touch(exact('Save'), 'Save')
        self.expect_delivered('Backup file saved.')
        saved = self.adb('shell', 'ls /sdcard/Download/hypergolic-backup-*.txt').splitlines()
        if len(saved) != 1:
            raise CheckFailed(f'Expected one saved backup, found {len(saved)}')
        local = self.driver.out / 'throwaway-backup.txt'
        local.write_bytes(self.adb('exec-out', 'cat', saved[0], binary=True))
        opened = json.loads(run([self.node, HERE / 'backup-text.mjs', 'open', PASSWORD, local], timeout=60))
        if opened['npub'] != npub:
            raise CheckFailed('nostr-tools opened a different identity from the saved backup')
        self.step('saved-file-opens-in-nostr-tools', {'npub': npub})

        self.press('identity-backup-share')
        time.sleep(4)
        shown = self.screen()
        if any(SECRET.search(label(node)) for node in shown):
            raise CheckFailed('The share sheet shows a private key')
        self.note('share-sheet', {'shown': [label(node) for node in shown if label(node)][:30]})
        self.adb('shell', 'input', 'keyevent', '4')
        nodes = self.driver.wait(lambda rows: find(rows, 'identity-backup-share') is not None, 'the backup review')[1]
        time.sleep(1)
        notice = find(self.driver.nodes()[1], 'identity-backup-delivered')
        if notice and label(notice) == 'Backup shared.':
            raise CheckFailed('A cancelled share was reported as shared')
        self.step('cancelled-share-is-not-reported', {'controls': len(nodes)})
        self.press('identity-backup-copy')
        self.expect_delivered('Backup copied.')
        self.step('copied-backup', {})
        self.press('identity-backup-done')
        return local.read_text()

    def expect_delivered(self, text):
        self.see(lambda nodes: (lambda node: node if node and label(node).startswith(text) else None)(
            find(nodes, 'identity-backup-delivered')), text)

    def written_key(self):
        self.open_review()
        self.press('identity-backup-confirm')
        self.confirm_lock()
        # Its countdown keeps the screen changing, so uiautomator cannot read this panel. Use its window and keys.
        time.sleep(3)
        window = self.focus()
        details = self.adb('shell', 'dumpsys', 'window', 'windows')
        found = re.search(r'Window #\d+ Window\{' + str(window) + r' .*?(?=\n  Window #|\Z)', details, re.DOTALL)
        if not found or self.package not in found.group(0) or not re.search(r'\bfl=[^\n]*\bSECURE\b', found.group(0)):
            raise CheckFailed('The private key panel is not open in a protected window: ' + (found.group(0)[:600] if found else str(window)))
        self.note('private-key-panel', {'secureWindow': True})
        self.adb('shell', 'input', 'keyevent', '61', '61', '66')  # Tab past "Keep showing", then "Hide private key".
        deadline = time.monotonic() + 10
        while self.focus() in (window, None):
            if time.monotonic() > deadline:
                raise CheckFailed('Hide private key did not close the panel')
            time.sleep(0.3)
        self.wait('identity-backup-written')
        self.step('asks-whether-the-key-was-written-down', {})
        self.press('identity-backup-written')
        self.identity_room()

    def recovery(self, npub, backup):
        healthy = self.files()['./native-signer/vault.bin']
        damaged = healthy[:-1] + bytes([healthy[-1] ^ 1])
        self.store(damaged)
        self.start()
        self.wait('identity-recovery-restore')
        self.step('damaged-vault-offers-a-restore', {})
        self.press('identity-recovery-report')
        self.see(exact('Report copied'), 'the copied report')
        self.press('identity-recovery-restore')
        self.see(exact('Import private key'), 'the key panel')
        self.touch(exact('Cancel'), 'Cancel')
        self.wait('identity-recovery-restore')
        if self.files() != {'./native-signer/vault.bin': damaged}:
            raise CheckFailed('Backing out of a restore changed the stored vault')
        self.step('cancelled-restore-changes-nothing', {})

        # The record becomes readable again before the restore finishes. It must win.
        self.store(healthy)
        self.press('identity-recovery-restore')
        self.restore(backup)
        self.see(exact('Restart Hypergolic'), 'the request to restart')
        if self.files() != {'./native-signer/vault.bin': healthy}:
            raise CheckFailed('A restore replaced a vault that could be opened')
        self.step('readable-vault-is-never-replaced', {})
        if self.app_npub() != npub:
            raise CheckFailed('The readable vault did not open')

        self.store(damaged)
        self.start()
        self.press('identity-recovery-restore')
        self.restore(backup)
        if self.opened() != npub:
            raise CheckFailed('The restore opened a different identity')
        after = self.files()
        if after.get('./native-signer-damaged-1/vault.bin') != damaged or len(after) != 2:
            raise CheckFailed('The damaged vault was not kept unchanged: ' + ', '.join(after))
        self.step('restored-from-the-encrypted-backup', {'npub': npub})
        if self.app_npub() != npub:
            raise CheckFailed('The restored identity did not survive a restart')
        self.identity_room()
        field = self.reveal(lambda nodes: find(nodes, 'identity-local-name'), 'the key name', 'ScrollView')
        if field.get('text') != 'Journey':
            raise CheckFailed('The restore lost the key name')
        self.step('restored-identity-keeps-its-name', {})

        self.adb('shell', f'rm {self.vault}/native-signer/vault.bin')
        self.start()
        self.wait('identity-recovery-restore')
        self.step('missing-vault-is-not-a-first-run', {})
        self.press('identity-recovery-restore')
        self.restore(backup)
        if self.opened() != npub:
            raise CheckFailed('The second restore opened a different identity')
        self.step('restored-again-after-the-vault-went-missing', {'files': sorted(self.files())})

    def restore(self, backup):
        self.see(exact('Import private key'), 'the key panel')
        self.write(0, backup)
        self.see(lambda nodes: fields(nodes)[1] if len(fields(nodes)) == 2 else None, 'the password field')
        self.write(1, PASSWORD)
        self.touch(exact('Prepare import'), 'Prepare import')
        self.approve('Use this identity?')

    def approve(self, title):
        """The native confirmation names the exact public key before anything is stored."""
        self.see(exact(title), title)
        self.touch(lambda nodes: next((node for node in nodes if visible(node) and identifier(node) == 'button1'), None), 'the approving button')

    def second_identity(self, npub):
        made = json.loads(run([self.node, HERE / 'public-test-identity.mjs'], timeout=60))
        self.identity_room()
        self.press('settings-import-identity')
        self.press('identity-import-review')
        self.see(exact('Import private key'), 'the key panel')
        self.write(0, made['nsec'])
        self.touch(exact('Prepare import'), 'Prepare import')
        self.press('identity-change-confirm')
        self.approve('Import this identity?')
        if self.opened_after_change(made['npub']) != made['npub']:
            raise CheckFailed('Importing did not switch identity')
        self.identity_room()
        old = self.reveal(lambda nodes: next((node for node in nodes if visible(node) and npub in label(node)), None),
                          'the first identity', 'ScrollView')
        if 'Journey' not in label(old):
            raise CheckFailed('Saved identities does not name the first identity: ' + label(old))
        self.step('saved-identities-show-names', {'row': label(old)})
        self.driver.tap(self.reveal(lambda nodes: next((node for node in nodes if visible(node)
            and identifier(node).startswith('identity-delete-') and len(identifier(node)) == 80), None), 'Delete identity', 'ScrollView'))
        self.press('identity-delete-confirm')
        self.confirm_lock()
        self.gone(lambda nodes: find(nodes, 'identity-delete-confirm'), 'the deletion review')
        if self.app_npub() != made['npub']:
            raise CheckFailed('Deleting the other identity changed the active one')
        self.identity_room()
        if any(npub in label(node) for node in self.driver.nodes()[1]):
            raise CheckFailed('The deleted identity is still listed')
        self.step('deleted-identity-stays-deleted', {})

    def opened_after_change(self, npub):
        from launch_journey import selected_npub
        self.see(lambda nodes: exact('Saved identities')(nodes) or find(nodes, 'settings-done')
                 or (find(nodes, 'shell-settings') if selected_npub(nodes) == npub else None), 'the changed identity', 90)
        if selected_npub(self.driver.nodes()[1]) is None:
            self.press('settings-done')
        nodes = self.driver.wait(lambda rows: selected_npub(rows) == npub, 'the imported identity', timeout=60)[1]
        return selected_npub(nodes)

    def independent_backup(self):
        self.adb('shell', 'pm', 'clear', self.package)
        made = json.loads(run([self.node, HERE / 'backup-text.mjs', 'make', PASSWORD], timeout=60))
        self.first_run()
        self.press('first-run-import')
        self.see(exact('Import private key'), 'the key panel')
        self.write(0, made['backup'])
        self.write(1, 'the-wrong-password')
        self.touch(exact('Prepare import'), 'Prepare import')
        message = self.see(lambda nodes: next((node for node in nodes if visible(node) and 'password' in label(node).lower()
            and kind(node) == 'TextView' and not label(node).startswith('Enter your')), None), 'the wrong password message')
        self.note('wrong-password-is-explained', {'message': label(message)})
        if self.files():
            raise CheckFailed('A wrong password stored something')
        self.write(1, PASSWORD)
        self.touch(exact('Prepare import'), 'Prepare import')
        self.approve('Use this identity?')
        if self.opened() != made['npub'] or self.app_npub() != made['npub']:
            raise CheckFailed('The nostr-tools backup opened a different identity')
        self.step('first-run-opens-a-backup-from-nostr-tools', {'npub': made['npub']})

    def run(self):
        self.api = int(self.adb('shell', 'getprop', 'ro.build.version.sdk'))
        npub = self.choices()
        self.encrypted_backup(npub)
        backup = self.deliver(npub).strip()
        self.written_key()
        self.recovery(npub, backup)
        self.second_identity(npub)
        self.independent_backup()


def find_password(nodes):
    return next((node for node in nodes if node.get('password') == 'true'), None)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--serial', default='emulator-5554')
    parser.add_argument('--package', default='org.nostrocket.hypergolic.dev')
    parser.add_argument('--adb')
    parser.add_argument('--node', default=shutil.which('node'))
    parser.add_argument('--timeout', type=float, default=60)
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    args.launch, args.scenario = False, 'key-journey'
    driver = Driver(args)
    driver.result['scope'] = 'Standalone development app on an offline emulator'
    driver.result['limitations'] = ['No secure hardware, biometrics, screen reader or iOS proof.']
    status = 1
    try:
        require_disposable_offline(driver)
        if driver.adb_run('shell', 'id', '-u') != '0':
            raise CheckFailed('Run "adb root" first: the journey damages the stored vault')
        driver.metadata()
        KeyJourney(driver, args.node).run()
        driver.result['status'], status = 'passed', 0
    except Exception as error:  # The receipt must record every failure.
        driver.result.update(status='failed', error=str(error))
        print('FAILED ' + str(error), file=sys.stderr)
        try:
            (driver.out / 'failure.png').write_bytes(driver.adb_run('exec-out', 'screencap', '-p', binary=True))
            print('On screen:\n' + '\n'.join(summary(KeyJourney(driver, args.node).screen())), file=sys.stderr)
        except Exception as capture_error:
            driver.result['captureError'] = str(capture_error)
    finally:
        (driver.out / 'result.json').write_text(json.dumps(driver.result, indent=2) + '\n')
    return status


if __name__ == '__main__':
    raise SystemExit(main())
