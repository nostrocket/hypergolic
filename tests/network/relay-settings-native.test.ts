import {discoveryRelayScope} from '../../src/network/discovery-scope.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SQLiteConnection, SQLiteModule } from '../../src/storage/sqlite.ts';
import { openNativeRelaySettings, RELAY_SETTINGS_DATABASE } from '../../src/network/relay-settings-native.ts';

class NodeSQLiteConnection implements SQLiteConnection {
  private readonly database: DatabaseSync;
  constructor(database: DatabaseSync) { this.database = database; }
  async execAsync(sql: string): Promise<void> { this.database.exec(sql); }
  async runAsync(sql: string, ...params: (string | number | null)[]): Promise<{ changes: number }> {
    const result = this.database.prepare(sql).run(...params);
    return { changes: Number(result.changes) };
  }
  async getAllAsync<T>(sql: string, ...params: (string | number | null)[]): Promise<T[]> {
    return this.database.prepare(sql).all(...params) as T[];
  }
  async isInTransactionAsync(): Promise<boolean> { return this.database.isTransaction; }
  async closeAsync(): Promise<void> { this.database.close(); }
}

test('native relay settings survive database close and reopen without reseeding', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'hypergolic-relays-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const sqlite: SQLiteModule = { openDatabaseAsync: async name => {
    assert.equal(name, RELAY_SETTINGS_DATABASE);
    return new NodeSQLiteConnection(new DatabaseSync(join(directory, name)));
  } };
  const first = await openNativeRelaySettings(sqlite, 'android');
  const defaults = first.getSettings();
  const revision = discoveryRelayScope.getSnapshot();
  const seen:number[] = [];
  const unsubscribe = discoveryRelayScope.subscribe(() => seen.push(discoveryRelayScope.getSnapshot()));
  t.after(unsubscribe);
  await first.restoreDefaults('lookup');
  await first.removeRelay('network','wss://missing.example.org');
  await first.moveNetworkRelay(defaults.networkRelays[0]!, 'up');
  assert.deepEqual(seen, []);
  await first.addRelay('lookup', 'wss://manifest.example.org');
  await first.removeRelay('network', defaults.networkRelays[0]!);
  await first.moveNetworkRelay(defaults.networkRelays[2]!, 'up');
  assert.deepEqual(seen,[revision+1,revision+2,revision+3]);
  const lastSaved = first.getSettings();
  const blocker = new DatabaseSync(join(directory, RELAY_SETTINGS_DATABASE));
  blocker.exec("CREATE TRIGGER fail_save BEFORE UPDATE ON relay_settings BEGIN SELECT RAISE(ABORT, 'controlled write failure'); END;");
  try {
    await assert.rejects(first.addRelay('network','wss://failed.example.org'));
    assert.equal(discoveryRelayScope.getSnapshot(),revision+3);
    assert.deepEqual(first.getSettings(),lastSaved);
  } finally {
    blocker.exec('DROP TRIGGER fail_save;');
    blocker.close();
  }
  await first.close();

  const reopened = await openNativeRelaySettings(sqlite, 'android');
  assert.deepEqual(reopened.getSettings(), {
    networkRelays: [defaults.networkRelays[2], defaults.networkRelays[1]],
    lookupRelays: [...defaults.lookupRelays, 'wss://manifest.example.org'],
  });
  assert.equal(discoveryRelayScope.getSnapshot(),revision+3);
  await reopened.close();
});
