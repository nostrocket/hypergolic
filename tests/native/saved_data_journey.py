#!/usr/bin/env python3
"""Scratch only: saved data after updates, Remove data and identity deletion, on a disposable offline emulator."""
import argparse, base64, hashlib, json, re, sqlite3, sys, tempfile, time
from pathlib import Path
from xml.etree.ElementTree import ParseError
sys.path.insert(0, str(Path(__file__).resolve().parent))
from driver import CheckFailed, Driver, label, parse_nodes
from launch_journey import Journey, find, identifier, only, visible, in_napplet, kind, require_disposable_offline, selected_npub, summary

PIN = '123456'
OTHER = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'  # Public key of the well-known scalar 1.
PROOF = {'publisher': 'ab' * 32, 'app': 'update-proof'}
V = [f'a{n}' * 32 for n in (1, 2, 3, 4)]


def scope_key(user, version):
    return 'scope.' + hashlib.sha256(json.dumps([user, PROOF['publisher'], PROOF['app'], version], separators=(',', ':')).encode()).hexdigest()


class SavedData(Journey):
    def stores(self):
        """Every row that belongs to a user, in every app database, and the names of the settings records."""
        self.adb('shell', 'sync')
        base = f'/data/data/{self.package}'
        rows, names = {}, self.adb('shell', f'cd {base}/files/SQLite && ls').split()
        with tempfile.TemporaryDirectory() as folder:
            for name in names:
                self.adb('pull', f'{base}/files/SQLite/{name}', f'{folder}/{name}')
            for name in names:
                if not name.endswith('.db'):
                    continue
                db = sqlite3.connect(f'{folder}/{name}')
                for (table,) in db.execute("SELECT name FROM sqlite_schema WHERE type='table'").fetchall():
                    columns = [column[1] for column in db.execute(f'PRAGMA table_info("{table}")')]
                    if 'user' in columns:
                        at = columns.index('user')
                        for row in db.execute(f'SELECT * FROM "{table}"'):
                            rows.setdefault(row[at], {}).setdefault(f'{name}:{table}', []).append(
                                dict(zip(columns, [value.hex() if isinstance(value, bytes) else value for value in row])))
                db.close()
        xml = self.adb('shell', f'cat {base}/shared_prefs/*.xml')
        return rows, set(re.findall(r'scope\.[0-9a-f]{64}', xml))

    def show(self, name, rows):
        for user, tables in rows.items():
            for table, found in tables.items():
                if table.endswith(':workspaces'):
                    text = str(found[0].get('payload'))
                    if re.fullmatch('[0-9a-f]+', text): text = bytes.fromhex(text).decode(errors='replace')
                    print(f'  cards {user[:8]}: ' + ', '.join(re.findall(r'"id":"([^"]+)"', text)), flush=True)
            print(f'  {name} {user[:8]}: ' + ', '.join(f"{table.split(':')[1]}={len(found)}" for table, found in sorted(tables.items())), flush=True)

    def versions(self, rows, user):
        found = set()
        for table, items in rows.get(user, {}).items():
            for item in items:
                if PROOF['app'] in item.values():
                    found |= {str(value)[:2] for key, value in item.items() if value in V and key == 'version' and 'saved_strings' in table}
        return found

    def expect(self, truth, message):
        if not truth:
            raise CheckFailed(message)

    def room(self, name):
        self.press('shell-settings')
        self.press('settings-section-' + name)

    def leave_settings(self):
        for _ in range(4):
            nodes = self.driver.nodes()[1]
            if find(nodes, 'shell-settings') is not None and find(nodes, 'settings-room-back') is None and find(nodes, 'settings-done') is None:
                return
            node = find(nodes, 'settings-room-back') or find(nodes, 'settings-done')
            self.driver.tap(node) if node is not None else self.adb('shell', 'input', 'keyevent', '4')
            time.sleep(1.5)

    def text_of(self, name):
        return label(find(self.driver.wait(lambda rows: find(rows, name) is not None, name)[1], name))

    def lab_write(self, value):
        self.open_lab('state-lab')
        self.type_text(value, other='sample')
        self.press_in_napplet('Write')
        self.expect_text(lambda text: text == 'Write confirmed.', 'saved napplet data')

    def lab_read(self, value):
        self.open_lab('state-lab')
        self.press_in_napplet('Read')
        self.expect_text(lambda text: text == value, 'saved text ' + value)

    def proof(self):
        self.room('saved-data')
        self.press('update-proof')
        nodes = self.driver.wait(lambda rows: find(rows, 'update-proof-result') is not None, 'the update proof')[1]
        text = label(find(nodes, 'update-proof-result'))
        # Third update: only the installed version and the one it replaced keep data. Settings follow the installed one.
        self.expect(text == 'a1=null/null/0 a2=null/null/0 a3=three/null/0 a4=three/three/1', 'Unexpected data after three updates: ' + text)
        return text

    def select(self, pubkey, npub_changes_from):
        self.room('identity')
        self.press('identity-select-' + pubkey)
        self.press('identity-change-confirm')
        nodes = self.driver.wait(lambda rows: selected_npub(rows) not in (None, npub_changes_from), 'the other identity')[1]
        return selected_npub(nodes)

    def authenticate(self, done):
        deadline, entered = time.monotonic() + 90, 0
        while time.monotonic() < deadline:
            self.adb('shell', 'uiautomator', 'dump', '/sdcard/auth.xml', check=False)
            try:
                rows = parse_nodes(self.adb('exec-out', 'cat', '/sdcard/auth.xml', binary=True))
            except ParseError:
                continue
            system = [row for row in rows if row.get('package') in ('com.android.systemui', 'com.android.settings') and row.get('class') == 'android.widget.EditText']
            if system and entered < 3:
                self.adb('shell', 'input', 'text', PIN)
                self.adb('shell', 'input', 'keyevent', '66')
                entered += 1
                time.sleep(3)
            elif not system and entered and done(rows):
                return entered
            time.sleep(1)
        print('\n'.join(summary(rows)), file=sys.stderr)
        raise CheckFailed(f'Authentication did not finish after {entered} PIN entries')

    def run(self):
        self.adb('root'); time.sleep(4); self.adb('wait-for-device')
        self.adb('shell', 'locksettings', 'set-pin', PIN)
        first, _ = self.launch(first=True)
        self.lab_write('FirstOwner')
        print('update proof: ' + self.proof(), flush=True)
        rows, settings = self.stores()
        self.expect(len(rows) == 1, 'Expected one user, found ' + str(len(rows)))
        mine = next(iter(rows))
        self.show('after updates', rows)
        self.expect(self.versions(rows, mine) == {'a3', 'a4'}, 'Stored versions: ' + str(self.versions(rows, mine)))
        self.expect({v[:2] for v in V if scope_key(mine, v) in settings} == {'a4'}, 'Settings records are not only for the installed version')
        self.step('three-updates-keep-one-previous-copy', {'versions': ['a3', 'a4'], 'settings': ['a4']})

        self.leave_settings()
        self.room('identity')
        self.press('settings-public-identity')
        self.driver.tap(self.wait('identity-public-key')); time.sleep(1)
        for start in range(0, len(OTHER), 4):  # The field drops keys that arrive too fast.
            self.adb('shell', 'input', 'text', OTHER[start:start + 4]); time.sleep(0.4)
            typed = find(self.driver.nodes()[1], 'identity-public-key').get('text')
            self.expect(typed == OTHER[:start + 4], 'The key field shows ' + str(typed))
        if re.search(r'mInputShown=true\b', self.adb('shell', 'dumpsys', 'input_method')):
            self.adb('shell', 'input', 'keyevent', '4')
        self.press('identity-public-review')
        self.press('identity-change-confirm')
        self.choose('Use public identity')
        self.driver.wait(lambda found: selected_npub(found) not in (None, first), 'the second identity')
        second = selected_npub(self.driver.nodes()[1])
        self.lab_write('SecondOwner')
        self.proof()
        before, before_settings = self.stores()
        self.show('two identities', before)
        self.expect(set(before) == {mine, OTHER}, 'Expected two users')
        self.expect({scope_key(user, V[3]) for user in (mine, OTHER)} <= before_settings, 'Both identities should have settings')
        self.step('second-identity-has-its-own-data', {})

        row = PROOF['publisher'] + '-' + PROOF['app']
        self.leave_settings(); self.room('saved-data')
        nodes = self.driver.wait(lambda found: any(identifier(node).startswith('saved-data-remove-') for node in found), 'saved napplets')[1]
        lab = self.reveal(lambda found: next((node for node in found if visible(node) and node.get('_webview-depth') == 0 and re.search(r'open cards? to remove its data', label(node))), None), 'open card notice', 'ScrollView')
        self.expect(lab is not None, 'The open State Lab card should block removal')
        self.press('saved-data-remove-' + row)
        self.driver.wait(lambda found: find(found, 'saved-data-delete-' + row) is not None, 'the confirmation')
        self.driver.capture('remove-data-confirmation')
        self.press('saved-data-keep-' + row)
        self.expect(self.stores()[0] == before, 'Keep changed something')
        self.press('saved-data-remove-' + row)
        self.press('saved-data-delete-' + row)
        self.reveal(lambda found: next((node for node in found if visible(node) and label(node).startswith('Data removed for')), None), 'removal result', 'ScrollView')
        removed, removed_settings = self.stores()
        self.show('after Remove data', removed)
        self.expect(self.versions(removed, OTHER) == set(), 'Remove data left saved data')
        self.expect(not any(scope_key(OTHER, v) in removed_settings for v in V), 'Remove data left settings')
        self.expect(removed[mine] == before[mine], 'Remove data changed the other identity')
        strip = lambda tables: {name: [item for item in items if PROOF['app'] not in item.values()] for name, items in tables.items()}
        full = lambda tables: {name: items for name, items in strip(tables).items() if items}
        self.expect(full(removed[OTHER]) == full(before[OTHER]), 'Remove data changed another napplet')
        self.expect(before_settings - removed_settings == {scope_key(OTHER, V[3])}, 'Remove data deleted other settings')
        self.step('remove-data-deletes-only-that-napplet-for-that-identity', {})

        self.leave_settings(); self.room('identity')
        self.press('identity-delete-' + mine)
        self.reveal(lambda found: next((node for node in found if visible(node) and 'napplet data from this device' in label(node)), None), 'the deletion text', 'ScrollView')
        self.driver.capture('delete-identity-confirmation')
        self.press('identity-delete-confirm')
        prompts = self.authenticate(lambda found: not any(identifier(node) in ('identity-delete-' + mine, 'identity-delete-confirm', 'identity-delete-cancel-auth') for node in found)
                                    and any(identifier(node) == 'identity-select-' + OTHER for node in found))
        time.sleep(5)
        after, after_settings = self.stores()
        self.show('after deletion', after)
        self.expect(mine not in after, 'Rows left for the deleted identity: ' + str({name: len(items) for name, items in after.get(mine, {}).items()}))
        self.expect(not any(scope_key(mine, v) in after_settings for v in V), 'Settings left for the deleted identity')
        self.expect(after[OTHER] == removed[OTHER], 'Deleting one identity changed the other')
        self.expect(removed_settings - after_settings == {scope_key(mine, V[3])}, 'Deletion removed other settings')
        self.step('deleting-an-identity-erases-only-its-data', {'pinEntries': prompts})

        self.leave_settings()
        restored, _ = self.launch()
        self.expect(restored == second, 'The restart opened a different identity')
        self.lab_read('SecondOwner')
        final, final_settings = self.stores()
        self.expect(mine not in final and not (final_settings - after_settings), 'Data came back after the restart')
        self.step('other-identity-still-reads-its-data-after-restart', {})


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--serial', default='emulator-5554')
    parser.add_argument('--package', default='org.nostrocket.hypergolic.dev')
    parser.add_argument('--adb'); parser.add_argument('--timeout', type=float, default=60)
    parser.add_argument('--output', required=True)
    args = parser.parse_args(); args.launch, args.scenario = False, 'saved-data'
    driver, status = Driver(args), 1
    try:
        require_disposable_offline(driver); driver.metadata(); SavedData(driver).run(); status = 0
        print('ALL PASSED')
    except Exception as error:
        print('FAILED ' + repr(error), file=sys.stderr)
        try:
            (driver.out / 'failure.png').write_bytes(driver.adb_run('exec-out', 'screencap', '-p', binary=True))
            print('On screen:\n' + '\n'.join(summary(driver.capture('failure-hierarchy'))), file=sys.stderr)
        except Exception as capture:
            print(repr(capture), file=sys.stderr)
    return status

if __name__ == '__main__':
    raise SystemExit(main())
