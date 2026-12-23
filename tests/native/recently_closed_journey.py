#!/usr/bin/env python3
"""Scratch only: Recently closed and the Not saved notice, on a disposable offline emulator."""
import argparse, json, re, sqlite3, subprocess, sys, tempfile, time
from pathlib import Path
from xml.etree.ElementTree import ParseError
sys.path.insert(0, str(Path(__file__).resolve().parent))
from driver import CheckFailed, Driver, label, node_bounds, parse_nodes
from launch_journey import Journey, find, identifier, visible, require_disposable_offline, selected_npub, summary

PIN = '123456'
OTHER = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'  # Public key of the well-known scalar 1.
EVENT = '260c0022cd659e56261edfed046d1e8755bff8bcb22c7d6189a042fe2e5c3d6e'
UI = '/mnt/journey-ui/ui.xml'  # In memory, so it still works when /data is full.


class Offline(Driver):
    def nodes(self):
        self.adb_run('shell', 'uiautomator', 'dump', UI, timeout=20)
        xml = self.adb_run('exec-out', 'cat', UI, binary=True)
        nodes = parse_nodes(xml)
        if not any(node.get('package') == self.args.package for node in nodes):
            raise CheckFailed('Target package is not visible in Android hierarchy')
        return xml, nodes


class RecentlyClosed(Journey):
    def expect(self, truth, message):
        if not truth:
            raise CheckFailed(message)

    def stores(self):
        """Every row that belongs to a user, in every app database."""
        base = f'/data/data/{self.package}/files/SQLite'
        rows, names = {}, self.adb('shell', f'cd {base} && ls').split()
        with tempfile.TemporaryDirectory() as folder:
            for name in names:
                self.adb('pull', f'{base}/{name}', f'{folder}/{name}')
            for name in names:
                if not name.endswith('.db'):
                    continue
                db = sqlite3.connect(f'{folder}/{name}')
                for (table,) in db.execute("SELECT name FROM sqlite_schema WHERE type='table'").fetchall():
                    columns = [column[1] for column in db.execute(f'PRAGMA table_info("{table}")')]
                    if 'user' in columns:
                        for row in db.execute(f'SELECT * FROM "{table}"'):
                            item = dict(zip(columns, [value.hex() if isinstance(value, bytes) else value for value in row]))
                            rows.setdefault(item['user'], {}).setdefault(f'{name}:{table}', []).append(item)
                db.close()
        return rows

    def gone(self, user, rows):
        """Main already leaves the downloaded napplet code behind. Report that, and accept nothing else."""
        left = {name.split(':')[1]: len(items) for name, items in rows.get(user, {}).items()}
        print(f'  rows left for the deleted identity: {left}', flush=True)
        self.expect(set(left) <= {'verified_published_artifacts'}, 'Rows left for the deleted identity: ' + str(left))

    def workspace(self, user, rows=None):
        tables = (rows or self.stores()).get(user, {})
        found = [item for name, items in tables.items() if name.endswith(':workspaces') for item in items]
        return json.loads(found[0]['payload']) if found else None

    def saved(self, user, accepts, message):
        deadline = time.monotonic() + 15
        while True:
            state = self.workspace(user)
            if state is not None and accepts(state):
                return state
            if time.monotonic() > deadline:
                raise CheckFailed(f'{message}: {json.dumps(state)[:900]}')
            time.sleep(1)

    def leave_settings(self):
        for _ in range(5):
            nodes = self.driver.nodes()[1]
            node = find(nodes, 'settings-room-back') or find(nodes, 'settings-done')
            if node is None and find(nodes, 'shell-settings') is not None:
                return
            self.driver.tap(node) if node is not None else self.adb('shell', 'input', 'keyevent', '4')
            time.sleep(1.5)

    def open_profile(self):
        self.press('shell-settings')
        self.press('settings-section-defaults')
        ready = lambda nodes: next((node for node in nodes if visible(node) and (identifier(node) == 'routing-packaged-profile-profile' or identifier(node).startswith('routing-remove-'))), None)
        node = self.reveal(ready, 'the Profile choice', 'ScrollView')
        if identifier(node).startswith('routing-remove-'):  # A registered napplet has no Open button.
            self.driver.tap(node)
        self.press('routing-packaged-profile-profile')
        self.opened()

    def opened(self):
        """The Profile card is in front. Reports whether a review was shown first."""
        reviewed = [False]
        def ready(nodes):
            for node in nodes:
                name = identifier(node)
                if (name == 'routing-package-approve' or name.startswith('published-approve')) and visible(node) and node.get('enabled') == 'true':
                    self.driver.tap(node); reviewed[0] = True
                    time.sleep(1.5)
                    return False
            title = find(nodes, 'focused-napplet-name')
            return title is not None and label(title) == 'Profile'
        self.driver.wait(ready, 'the Profile napplet')
        return reviewed[0]

    def menu(self, action):
        self.press('shell-napplet-menu')
        self.press(action)
        time.sleep(1)

    def home(self):
        """Go to Home from wherever closing left the app."""
        for _ in range(5):
            nodes = self.driver.nodes()[1]
            if find(nodes, 'shell-home') is not None:
                return
            node = next((node for name in ('shell-home-button', 'shell-overview') for node in [find(nodes, name)] if node is not None), None)
            self.driver.tap(node) if node is not None else self.adb('shell', 'input', 'keyevent', '4')
            time.sleep(1.5)
        self.wait('shell-home')

    def close_profile(self):
        self.menu('shell-close')
        nodes = self.driver.nodes()[1]
        if find(nodes, 'close-confirm') is not None:
            self.press('close-confirm')
        time.sleep(1)
        self.home()

    def row(self):
        found = self.reveal(lambda nodes: next((node for node in nodes if identifier(node).startswith('home-closed-') and visible(node)), None), 'a Recently closed row', 'ScrollView')
        self.expect(label(found) == 'Open Profile', 'The row reads ' + label(found))
        return found

    def no_list(self):
        self.driver.wait(lambda nodes: find(nodes, 'shell-home') is not None and find(nodes, 'home-recently-closed') is None
                         and not any(identifier(node).startswith('home-closed-') for node in nodes), 'Home without Recently closed')

    def authenticate(self, done):
        deadline, entered, rows = time.monotonic() + 90, 0, []
        while time.monotonic() < deadline:
            self.adb('shell', 'uiautomator', 'dump', UI, check=False)
            try:
                rows = parse_nodes(self.adb('exec-out', 'cat', UI, binary=True))
            except ParseError:
                continue
            system = [row for row in rows if row.get('package') in ('com.android.systemui', 'com.android.settings') and row.get('class') == 'android.widget.EditText']
            if system and entered < 3:
                self.adb('shell', 'input', 'text', PIN); self.adb('shell', 'input', 'keyevent', '66')
                entered += 1
                time.sleep(3)
            elif not system and entered and done(rows):
                return entered
            time.sleep(1)
        print('\n'.join(summary(rows)), file=sys.stderr)
        raise CheckFailed(f'Authentication did not finish after {entered} PIN entries')

    def use_other_identity(self, first):
        self.press('shell-settings'); self.press('settings-section-identity'); self.press('settings-public-identity')
        self.driver.tap(self.wait('identity-public-key')); time.sleep(1)
        for start in range(0, len(OTHER), 4):  # The field drops keys that arrive too fast.
            self.adb('shell', 'input', 'text', OTHER[start:start + 4]); time.sleep(0.4)
            typed = find(self.driver.nodes()[1], 'identity-public-key').get('text')
            self.expect(typed == OTHER[:start + 4], 'The key field shows ' + str(typed))
        if re.search(r'mInputShown=true\b', self.adb('shell', 'dumpsys', 'input_method')):
            self.adb('shell', 'input', 'keyevent', '4')
        self.press('identity-public-review'); self.press('identity-change-confirm')
        self.choose('Use public identity')
        nodes = self.driver.wait(lambda found: selected_npub(found) not in (None, first), 'the second identity')[1]
        return selected_npub(nodes)

    def notice(self, text):
        nodes = self.driver.wait(lambda rows: find(rows, 'workspace-not-saved') is not None, 'the Not saved notice')[1]
        self.expect(any(label(node).startswith(text) for node in nodes), 'The notice does not read: ' + text)
        self.wait('workspace-save-retry')
        return nodes

    def places(self, name):
        """Print and picture where the notice sits against the controls and the napplet around it."""
        nodes = self.driver.capture(name)
        boxes = {identifier(node) or kind: node_bounds(node) for node in nodes if visible(node) and node.get('_webview-depth') == 0
                 for kind in [node.get('class', '').rsplit('.', 1)[-1]]
                 if identifier(node) in ('shell-header', 'workspace-not-saved', 'workspace-save-retry', 'fullscreen-overview', 'shell-settings', 'shell-napplet-menu', 'shell-home') or kind == 'WebView'}
        print(f'  BOXES {name}: {boxes}', flush=True)
        notice = boxes.get('workspace-not-saved')
        self.expect(notice is not None, name + ': no notice')
        for other in ('shell-header', 'WebView', 'fullscreen-overview'):
            box = boxes.get(other)
            if box and min(box[2], notice[2]) > max(box[0], notice[0]) and min(box[3], notice[3]) > max(box[1], notice[1]):
                print(f'  OVERLAP {name}: the notice and {other}', flush=True)
        return boxes

    def rotate(self, landscape):
        self.adb('shell', 'settings', 'put', 'system', 'user_rotation', '1' if landscape else '0')
        time.sleep(4)

    def look_at_notice(self, prefix):
        """With the notice showing over the open Profile card, look at every surface it can sit on."""
        self.places(prefix + '-napplet')
        self.rotate(True)
        boxes = self.places(prefix + '-full-screen')
        self.expect('shell-header' not in boxes, 'The header is still shown in landscape')
        self.adb('shell', 'input', 'swipe', '200', '700', '700', '700', '250')
        self.places(prefix + '-full-screen-exit-button')
        self.rotate(False)
        self.menu('shell-menu-overview')
        time.sleep(1)
        self.places(prefix + '-all-napplets')
        self.home()
        self.places(prefix + '-home')

    def retry(self):
        self.press('workspace-save-retry')
        self.driver.wait(lambda rows: find(rows, 'shell-home') is not None and find(rows, 'workspace-not-saved') is None, 'the notice to go')

    def recently_closed(self):
        first, _ = self.launch(first=True)
        self.leave_settings()
        self.open_profile()
        rows = self.stores()
        self.expect(len(rows) == 1, f'Expected one user, found {len(rows)}')
        mine = next(iter(rows))
        card = next(item for item in self.saved(mine, lambda state: any(item.get('eventId') == EVENT for item in state['sessions']), 'Profile is not saved as open')['sessions'] if item.get('eventId') == EVENT)
        self.step('profile-open', {})

        self.close_profile()
        row = self.row()
        self.expect(identifier(row) == 'home-closed-' + card['id'], 'The row is for ' + identifier(row))
        state = self.saved(mine, lambda state: state.get('closed'), 'The closed napplet is not saved')
        self.expect(state['closed'] == [card] and all(item.get('eventId') != EVENT for item in state['sessions']), 'Saved list: ' + json.dumps(state))
        self.step('closed-napplet-is-listed', {})

        self.driver.tap(self.row())
        reviewed = self.opened()
        state = self.saved(mine, lambda state: any(item['id'] == card['id'] for item in state['sessions']), 'Reopened card is not saved')
        self.expect(next(item for item in state['sessions'] if item['id'] == card['id']) == card and 'closed' not in state, 'After reopening: ' + json.dumps(state))
        self.step('reopened-from-the-list', {'reviewShown': reviewed})
        print(f'  review shown when reopening: {reviewed}', flush=True)
        self.home(); self.no_list()

        self.press('home-overview')
        self.press('overview-card-' + card['id'])
        self.opened()
        self.close_profile(); self.row()
        npub, _ = self.launch()
        self.expect(npub == first, 'The restart opened a different identity')
        self.home()
        self.expect(identifier(self.row()) == 'home-closed-' + card['id'], 'The list changed after the restart')
        self.step('list-survives-a-restart', {})
        self.driver.tap(self.row())
        print(f'  review shown when reopening after a restart: {self.opened()}', flush=True)
        self.step('reopened-after-a-restart', {})
        self.close_profile(); self.row()

        before = self.stores()[mine]
        self.driver.tap(self.reveal(lambda nodes: next((node for node in nodes if visible(node) and label(node) == 'Clear recently closed'), None), 'Clear', 'ScrollView'))
        self.no_list()
        self.saved(mine, lambda state: 'closed' not in state, 'Clear was not saved')
        after = self.stores()[mine]
        other = lambda tables: {name: items for name, items in tables.items() if not name.endswith(':workspaces')}
        self.expect(other(before) == other(after), 'Clear changed more than the list')
        print('  kept after Clear: ' + ', '.join(f"{name.split(':')[1]}={len(items)}" for name, items in sorted(other(after).items())), flush=True)
        self.step('clear-empties-only-the-list', {})
        self.launch(); self.home(); self.no_list()
        self.step('cleared-list-stays-empty-after-a-restart', {})

        self.open_profile(); self.close_profile(); self.row()
        self.saved(mine, lambda state: state.get('closed'), 'The closed napplet is not saved')
        second = self.use_other_identity(first)
        self.leave_settings(); self.home(); self.no_list()
        self.step('second-identity-does-not-see-the-list', {})
        self.open_profile(); self.close_profile(); self.row()
        self.saved(OTHER, lambda state: state.get('closed'), 'The second list is not saved')
        before = self.stores()
        self.expect(set(before) == {mine, OTHER} and self.workspace(mine, before).get('closed'), 'Expected two identities, each with a list')

        self.press('shell-settings'); self.press('settings-section-identity')
        self.press('identity-delete-' + mine); self.press('identity-delete-confirm')
        self.authenticate(lambda found: not any(identifier(node) in ('identity-delete-' + mine, 'identity-delete-confirm', 'identity-delete-cancel-auth') for node in found)
                          and any(identifier(node) == 'identity-select-' + OTHER for node in found))
        time.sleep(5)
        after = self.stores()
        self.gone(mine, after)
        self.expect(self.workspace(OTHER, after) == self.workspace(OTHER, before), 'Deleting one identity changed the other list')
        self.leave_settings(); self.home(); self.row()
        self.step('deleting-an-identity-erases-its-list-only', {})
        npub, _ = self.launch()
        self.expect(npub == second, 'The restart opened a different identity')
        self.home(); self.row()
        self.gone(mine, self.stores())
        self.step('other-identity-keeps-its-list-after-a-restart', {})

    def not_saved(self):
        self.adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0')
        self.adb('shell', 'settings', 'put', 'secure', 'immersive_mode_confirmations', 'confirmed')  # Android's own first-time tip.
        database = f'/data/data/{self.package}/files/SQLite/hypergolic-shell-v1.db'
        self.driver.tap(self.row()); self.opened(); time.sleep(2)
        holder = subprocess.Popen([self.driver.adb, '-s', self.driver.args.serial, 'shell', 'sqlite3', database], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
        try:
            holder.stdin.write("BEGIN IMMEDIATE;\nSELECT 'held';\n"); holder.stdin.flush()
            answer = holder.stdout.readline().strip()
            self.expect(answer == 'held', 'The database lock was not taken: ' + answer)
            self.menu('shell-pin')
            self.notice('Not saved. Your latest changes')
            self.look_at_notice('failed')
            self.press('workspace-save-retry'); time.sleep(4)
            self.notice('Not saved. Your latest changes')
            self.expect(not (self.workspace(OTHER).get('pins') or []) or all(item.get('eventId') != EVENT for item in self.workspace(OTHER)['pins']), 'The pin was saved while the database was locked')
        finally:
            holder.kill()
            self.adb('shell', 'pkill', 'sqlite3', check=False)
        self.retry()
        self.saved(OTHER, lambda state: any(item.get('eventId') == EVENT for item in state['pins']), 'Retry did not save the pin')
        self.step('failed-save-notice-then-retry-saves', {})

    def disk_full(self):
        self.press('home-overview'); time.sleep(1)
        self.driver.tap(self.reveal(lambda nodes: next((node for node in nodes if identifier(node).startswith('overview-card-') and visible(node) and label(node) == 'Open Profile'), None), 'the Profile card', 'ScrollView'))
        self.opened(); time.sleep(2)
        fill = '/data/local/tmp/fill'
        try:
            self.adb('shell', f'free=$(df -k /data | tail -1 | tr -s " " | cut -d" " -f4); fallocate -l $((free * 1024)) {fill}; dd if=/dev/zero of={fill}2 bs=4096 2>/dev/null; dd if=/dev/zero of={fill}3 bs=512 2>/dev/null; df -k /data | tail -1', timeout=300, check=False)
            print('  ' + self.adb('shell', 'df -k /data | tail -1'), flush=True)
            self.menu('shell-pin')
            self.notice('Not saved. This device is out of storage.')
            self.look_at_notice('disk-full')
        finally:
            self.adb('shell', f'rm -f {fill} {fill}2 {fill}3', check=False)
        self.retry()
        self.saved(OTHER, lambda state: all(item.get('eventId') != EVENT for item in state['pins']), 'Retry did not save')
        self.step('disk-full-notice-then-retry-saves', {})
        self.launch(); self.home()
        self.step('app-opens-normally-afterwards', {})

    def run(self):
        self.adb('shell', 'locksettings', 'set-pin', PIN)
        self.adb('shell', 'mkdir -p /mnt/journey-ui && mount -t tmpfs tmpfs /mnt/journey-ui')
        self.recently_closed()
        self.not_saved()
        self.disk_full()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--serial', default='emulator-5554')
    parser.add_argument('--package', default='org.nostrocket.hypergolic.dev')
    parser.add_argument('--adb'); parser.add_argument('--timeout', type=float, default=60)
    parser.add_argument('--output', required=True)
    args = parser.parse_args(); args.launch, args.scenario = False, 'recently-closed'
    driver, status = Offline(args), 1
    try:
        require_disposable_offline(driver); driver.metadata(); RecentlyClosed(driver).run(); status = 0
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
