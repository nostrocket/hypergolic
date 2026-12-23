import {identifier, text, utf8Bytes, version} from './codec.ts';
import type {Access, Params} from './connection.ts';
import {fail, LIMITS, type Scope} from './ports.ts';
import {APP_OWNER_PREDICATE as OWNER} from './schema.ts';

/** Napplet data is stored per version. This module decides what happens to it when the version changes. */
export const VERSION = `${OWNER} AND version = ?`;
export const NAMESPACE = `${VERSION} AND scope = ? AND instance = ?`;
const STRINGS = `SELECT key, value FROM saved_strings WHERE ${NAMESPACE} ORDER BY key COLLATE BINARY`;
const BYTES = 'COALESCE(sum(length(CAST(key AS BLOB)) + length(CAST(value AS BLOB))), 0)';
export const STATS = `SELECT count(*) AS count, ${BYTES} AS bytes FROM saved_strings WHERE ${NAMESPACE}`;
export type AppOwner = [string, string, string];
type SavedString = {key: string; value: string};

/** Two versions hold different data. `from` is the version used until now. */
export type SavedDataOffer = Readonly<{from: string; bytes: number; ownBytes: number}>;
/** 'latest' continues with the data used until now. 'own' uses what the version being opened already holds. */
export type SavedDataChoice = 'latest' | 'own';

export const safeCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
export function scopeValue(value: unknown): Scope {
  if (value === undefined || value === 'shared') return 'shared';
  return value === 'instance' ? value : fail('INVALID_INPUT');
}

export async function namespace(io: Access, params: Params): Promise<SavedString[]> {
  const stats = await io.all<{ count: number; bytes: number }>(STATS, ...params);
  if (stats.length !== 1 || !safeCount(stats[0]!.count) || stats[0]!.count > LIMITS.keys || !safeCount(stats[0]!.bytes) || stats[0]!.bytes > LIMITS.namespaceBytes) return fail('CORRUPT_STORAGE');
  const rows = await io.all<SavedString>(STRINGS, ...params);
  try {
    let bytes = 0;
    const seen = new Set<string>();
    for (const row of rows) {
      text(row.key, LIMITS.keyBytes, true); text(row.value, LIMITS.valueBytes, true);
      if (seen.has(row.key)) fail('CORRUPT_STORAGE');
      seen.add(row.key); bytes += utf8Bytes(row.key) + utf8Bytes(row.value);
    }
    if (rows.length !== stats[0]!.count || bytes !== stats[0]!.bytes) fail('CORRUPT_STORAGE');
  } catch { return fail('CORRUPT_STORAGE'); }
  return rows;
}

export async function retained(io: Access, owner: Params, aggregate: string): Promise<void> {
  await io.run('INSERT INTO app_versions (user, publisher, app, version) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', ...owner, aggregate);
  const rows = await io.all(`SELECT version FROM app_versions WHERE ${VERSION}`, ...owner, aggregate);
  if (rows.length !== 1) fail('STORAGE_FAILURE');
}

export async function selection(io: Access, owner: Params): Promise<string | null> {
  const rows = await io.all<{ version: string }>(`SELECT version FROM selected_versions WHERE ${OWNER}`, ...owner);
  if (rows.length === 0) return null;
  if (rows.length !== 1) return fail('CORRUPT_STORAGE');
  try { return version(rows[0]!.version); } catch { return fail('CORRUPT_STORAGE'); }
}

const shared = (owner: Params, aggregate: string): Params => [...owner, aggregate, 'shared', ''];
const instance = (owner: Params, aggregate: string, id: string): Params => [...owner, aggregate, 'instance', id];
const ROWS = `SELECT key, value FROM saved_strings WHERE ${NAMESPACE}`;
const COMPARE = `WITH latest AS (${ROWS}), own AS (${ROWS})
  SELECT (SELECT ${BYTES} FROM latest) AS bytes, (SELECT ${BYTES} FROM own) AS ownBytes, (SELECT count(*) FROM own) AS ownCount,
    EXISTS (SELECT * FROM latest EXCEPT SELECT * FROM own) OR EXISTS (SELECT * FROM own EXCEPT SELECT * FROM latest) AS differs`;
async function compare(io: Access, latest: Params, own: Params) {
  const [row] = await io.all<{bytes: number; ownBytes: number; ownCount: number; differs: number}>(COMPARE, ...latest, ...own);
  return row && [row.bytes, row.ownBytes, row.ownCount].every(safeCount) ? row : fail('CORRUPT_STORAGE');
}

/** Copy every namespace into a version that holds nothing, then prove the copy is exact. */
export async function copyVersion(io: Access, owner: Params, from: string, target: string): Promise<{ rowCount: number; byteCount: number }> {
  const namespaces = await io.all<{ scope: string; instance: string; count: number; bytes: number }>(`SELECT scope, instance, count(*) AS count, ${BYTES} AS bytes FROM saved_strings WHERE ${VERSION} GROUP BY scope, instance`, ...owner, from);
  let rowCount = 0, byteCount = 0;
  for (const item of namespaces) {
    try {
      const scope = scopeValue(item.scope);
      if (scope === 'shared' ? item.instance !== '' : identifier(item.instance) !== item.instance) fail('CORRUPT_STORAGE');
      if (!safeCount(item.count) || item.count > LIMITS.keys || !safeCount(item.bytes) || item.bytes > LIMITS.namespaceBytes) fail('CORRUPT_STORAGE');
      rowCount += item.count; byteCount += item.bytes;
      if (!safeCount(rowCount) || !safeCount(byteCount)) fail('CORRUPT_STORAGE');
    } catch { return fail('CORRUPT_STORAGE'); }
  }
  const changed = await io.run(`INSERT INTO saved_strings (user, publisher, app, version, scope, instance, key, value) SELECT user, publisher, app, ?, scope, instance, key, value FROM saved_strings WHERE ${VERSION}`, target, ...owner, from);
  if (changed !== rowCount) fail('STORAGE_FAILURE');
  // Check both directions in one SQLite statement; no parallel work on the transaction connection.
  const difference = await io.all(`WITH original AS (SELECT scope, instance, key, value FROM saved_strings WHERE ${VERSION}), copied AS (SELECT scope, instance, key, value FROM saved_strings WHERE ${VERSION}) SELECT * FROM (SELECT * FROM original EXCEPT SELECT * FROM copied) UNION ALL SELECT * FROM (SELECT * FROM copied EXCEPT SELECT * FROM original) LIMIT 1`, ...owner, from, ...owner, target);
  if (difference.length !== 0) fail('STORAGE_FAILURE');
  return { rowCount, byteCount };
}

const COPY = `INSERT INTO saved_strings (user, publisher, app, version, scope, instance, key, value)
  SELECT user, publisher, app, ?, scope, ?, key, value FROM saved_strings WHERE ${NAMESPACE}`;
const MOVE = `UPDATE saved_strings SET version = ?, scope = ?, instance = ? WHERE ${NAMESPACE}`;
/** Card IDs are UUIDs or numbers, so this name can only hold rows during one exchange. */
const PARKED = 'saved-data-exchange';

/** Give `target` the latest shared data. Whatever it held moves to `from`, so both copies survive. */
async function bringForward(io: Access, owner: Params, from: string, target: string) {
  const latest = shared(owner, from), own = shared(owner, target);
  const {differs, ownCount} = await compare(io, latest, own);
  if (!differs) return;
  const parked = await io.run(MOVE, from, 'instance', PARKED, ...own);
  await io.run(COPY, target, '', ...latest);
  if ((await compare(io, latest, own)).differs) fail('STORAGE_FAILURE');
  if (!ownCount) return;
  await io.run(`DELETE FROM saved_strings WHERE ${NAMESPACE}`, ...latest);
  if (parked !== ownCount || await io.run(MOVE, from, 'shared', '', ...instance(owner, from, PARKED)) !== ownCount) fail('STORAGE_FAILURE');
}

export async function occupied(io: Access, owner: Params, aggregate: string): Promise<boolean> {
  return (await io.all(`SELECT key FROM saved_strings WHERE ${VERSION} LIMIT 1`, ...owner, aggregate)).length > 0;
}

/** One leftover card can be matched to its replacement. With several, nothing says which one it was. */
async function leftoverCard(io: Access, owner: Params, target: string) {
  const cards = await io.all<{instance: string}>(
    `SELECT DISTINCT instance FROM saved_strings WHERE ${VERSION} AND scope = 'instance' LIMIT 2`, ...owner, target);
  return cards.length === 1 ? cards[0]!.instance : null;
}

export type VersionChange = Readonly<{from: string; target: string; previousCard: string}>;
/** What an update would meet in the version it installs, or null when there is nothing to choose. */
export async function updateOffer(io: Access, owner: Params, {from, target, previousCard}: VersionChange): Promise<SavedDataOffer | null> {
  if (from === target) return null;
  const data = await compare(io, shared(owner, from), shared(owner, target));
  const sharedChoice = data.differs && data.ownCount;
  const card = await leftoverCard(io, owner, target);
  if (!card && !sharedChoice) return null;
  // An absent card matches no rows, because every stored card has an ID.
  const cards = await compare(io, instance(owner, from, previousCard), instance(owner, target, card ?? ''));
  if (!data.differs && !cards.differs) return null;
  return Object.freeze({from, bytes: data.bytes + cards.bytes, ownBytes: data.ownBytes + cards.ownBytes});
}

/** Move an updated card's data to its new version. Data already there is never replaced without a choice. */
export async function moveSavedData(io: Access, owner: Params, change: VersionChange & Readonly<{nextCard: string; choice?: SavedDataChoice | undefined}>) {
  const {from, target, previousCard, nextCard, choice} = change;
  if (!await occupied(io, owner, target)) {
    const counts = await copyVersion(io, owner, from, target);
    // Native sessions get a fresh ID. Move the copied instance rows to the ID the replacement will actually use.
    await io.run(MOVE, target, 'instance', nextCard, ...instance(owner, target, previousCard));
    return counts;
  }
  const offer = await updateOffer(io, owner, change);
  if (offer && !choice) return fail('TARGET_RETAINED');
  if (offer && choice === 'own') {
    const card = await leftoverCard(io, owner, target);
    if (card) await io.run(MOVE, target, 'instance', nextCard, ...instance(owner, target, card));
    return {rowCount: 0, byteCount: 0};
  }
  await bringForward(io, owner, from, target);
  await io.run(COPY, target, nextCard, ...instance(owner, from, previousCard));
  const [counts] = await io.all<{rowCount: number; byteCount: number}>(
    `SELECT count(*) AS rowCount, ${BYTES} AS byteCount FROM saved_strings WHERE ${VERSION} AND instance IN ('', ?)`, ...owner, target, nextCard);
  return counts ?? fail('STORAGE_FAILURE');
}

/**
 * Before a version opens outside an update, find newer data under the version used until now.
 * A reopened card that already holds data keeps it without a question.
 */
export async function openingOffer(io: Access, owner: Params, target: string, reopening: boolean): Promise<SavedDataOffer | null> {
  const selected = await selection(io, owner);
  if (selected === target) return null;
  const rows = await io.all<{version: string; scope: string}>(`SELECT version, scope, ${BYTES} AS bytes FROM saved_strings WHERE ${OWNER} GROUP BY version, scope ORDER BY bytes DESC, version`, ...owner);
  const holdsData = rows.some(item => item.version === target);
  const held = rows.filter(item => item.scope === 'shared' && item.version !== target);
  // Earlier app versions recorded no selection when a link opened a napplet. The fullest copy is the best guess then.
  const from = selected ? held.find(item => item.version === selected)?.version : holdsData ? undefined : held[0]?.version;
  if (!from || holdsData && reopening) return null;
  const {bytes, ownBytes, differs} = await compare(io, shared(owner, version(from)), shared(owner, target));
  return differs ? Object.freeze({from, bytes, ownBytes}) : null;
}

/** Record the version being opened as the one in use, after bringing accepted data forward. */
export async function selectOpened(io: Access, owner: Params, target: string, from: string | null) {
  await retained(io, owner, target);
  if (from) await bringForward(io, owner, from, target);
  await io.run('INSERT INTO selected_versions (user, publisher, app, version) VALUES (?, ?, ?, ?) ON CONFLICT (user, publisher, app) DO UPDATE SET version = excluded.version', ...owner, target);
}
