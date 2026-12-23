// Scratch only: never merge. Runs the shipping update code against the device's own SQLite and secure store.
import type {ConfigStore} from '../presentation/config-store.ts';
import type {ShellDatabase} from '../storage/database.ts';
import type {NappletDescriptor} from '../shell/workspace.ts';
import {installWithSettings} from './settings-carry.ts';

const hex = (value: string) => value.repeat(32);
export async function runUpdateProof(database: ShellDatabase, settings: ConfigStore, user: string): Promise<string> {
  const app = {user, publisher: hex('ab'), appId: 'update-proof', assertActive() {}};
  const at = (version: string) => ({...app, version, instanceId: 'proof'});
  const versions = ['a1', 'a2', 'a3', 'a4'].map(hex) as [string, string, string, string];
  const control = database.bindApp(app).port;
  const save = async (version: string, value: string) => {
    const {port, revoke} = database.bindStorage(at(version));
    await port.set('note', value);
    revoke();
    await settings.change(at(version), () => ({format: 1, ordinary: {theme: value}, secrets: {'["token"]': 'public-test-token'}}));
  };
  const update = (from: string, target: string) => installWithSettings({store: settings, database, carry: {secrets: ['["token"]']},
    from, user, next: {version: target, publisher: app.publisher, appId: app.appId} as NappletDescriptor, assertActive() {}},
  async () => { await control.acceptUpdate({fromVersion: from, targetVersion: target, targetEventId: target, receiptId: 'proof-' + target.slice(0, 2), assertFrozen() {}}); });
  await control.selectInitialVersion(versions[0]);
  await save(versions[0], 'one');
  await update(versions[0], versions[1]);
  await save(versions[1], 'two');
  await update(versions[1], versions[2]);
  await save(versions[2], 'three');
  await update(versions[2], versions[3]);
  const shown: string[] = [];
  for (const version of versions) {
    const note = await database.bindStorage(at(version)).port.get('note');
    const record = await settings.read(at(version));
    shown.push(`${version.slice(0, 2)}=${note}/${String(record.ordinary.theme ?? null)}/${Object.keys(record.secrets).length}`);
  }
  return shown.join(' ');
}
