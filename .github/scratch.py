"""Scratch: import the public scalar-2 key, then run both approval journeys. No route to the internet."""
import hashlib, json, os, subprocess, sys, time
from pathlib import Path
sys.path.insert(0, 'tests/native')
from argparse import Namespace
from driver import Driver
import launch_journey as lj
T = Path(os.environ['RUNNER_TEMP']); OUT = T/'journey'; PKG = 'org.nostrocket.hypergolic.identityfixture'
key = json.loads(subprocess.check_output(['node', 'tests/native/public-test-identity.mjs'], text=True))
d = Driver(Namespace(output=str(OUT/'setup'), adb=None, serial='emulator-5554', package=PKG, timeout=60, scenario='setup', launch=False))
j = lj.Journey(d); lj.require_disposable_offline(d)
port = os.environ['EXPO_PUBLIC_APPROVAL_RELAY_PORT']; d.adb_run('reverse', 'tcp:'+port, 'tcp:'+port)
try:
    d.adb_run('shell', 'am', 'start', '-W', '-n', PKG+'/org.nostrocket.hypergolic.dev.MainActivity', timeout=90)
    j.wait('first-run-import'); j.press('first-run-import')
    time.sleep(3); print('\n'.join(lj.summary(d.capture('import'))), flush=True)
    d.tap(j.reveal(lambda n: next((x for x in n if x.get('class') == 'android.widget.EditText'), None), 'key field', 'ScrollView'))
    time.sleep(1); d.adb_run('shell', 'input', 'text', key['nsec']); d.adb_run('shell', 'input', 'keyevent', '4')
    time.sleep(1); print('\n'.join(lj.summary(d.capture('typed'))), flush=True)
    for _ in range(4):
        n = d.nodes()[1]
        if lj.selected_npub(n): break
        b = next((lj.dialog_button(n, t) for t in ('Prepare import', 'Switch identity', 'Use this identity', 'Use identity', 'Import', 'Import identity', 'Review', 'Continue', 'Use this key', 'Confirm', 'Save') if lj.dialog_button(n, t)), None) \
            or next((x for x in n if lj.identifier(x) in ('identity-import-review', 'identity-change-confirm') and x.get('enabled') == 'true'), None)
        print('tap', b and lj.label(b), flush=True)
        if b: d.tap(b)
        time.sleep(5); print('\n'.join(lj.summary(d.capture('after%d' % _))), flush=True)
    assert lj.selected_npub(d.wait(lambda n: lj.selected_npub(n) is not None, 'identity')[1]) == key['npub']
except Exception:
    (OUT/'setup'/'fail.png').write_bytes(d.adb_run('exec-out', 'screencap', '-p', binary=True)); raise
sha = d.adb_run('shell', 'pm', 'path', PKG).splitlines()[0].removeprefix('package:')
sha = hashlib.sha256(d.adb_run('exec-out', 'cat', sha, binary=True)).hexdigest()
common = ['--source', '.', '--serial', 'emulator-5554', '--expected-apk-sha256', sha]
relay = subprocess.Popen(['node', 'tests/relay/native-review-server.mjs', '--output', str(T/'relay'), '--mode', 'accept']); time.sleep(4)
bad = 0
for name, cmd in {
  'review': ['approval_review.py', *common, '--selected-npub', key['npub'], '--output', str(OUT/'review'), 'approval-review'],
  'publication': ['approval_publication.py', *common, '--relay-ready', str(T/'relay/ready.json'), '--output', str(OUT/'publication'), 'approval-publication'],
  'revocation': ['approval_publication.py', *common, '--relay-ready', str(T/'relay/ready.json'), '--revocation-only', '--output', str(OUT/'revocation'), 'approval-publication']}.items():
    r = subprocess.run([sys.executable, '-B', 'tests/native/'+cmd[0], *cmd[1:]]); bad |= r.returncode
    f = OUT/name/'result.json'
    if f.exists():
        v = json.loads(f.read_text()); print('SCRATCH', name, v['status'], v.get('error'), [c['name'] for c in v['checks']], flush=True)
        x = OUT/name/'failure.xml'
        if x.exists():
            from driver import parse_nodes
            print('\n'.join(lj.summary(parse_nodes(x.read_text()))), flush=True)
relay.terminate(); sys.exit(bad)
