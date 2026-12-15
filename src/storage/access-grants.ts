import {revision, text} from './codec.ts';
import type {Access, Params, StorageConnection} from './connection.ts';
import {fail, type AccessGrant, type RequestOptions} from './ports.ts';
import {APP_OWNER_PREDICATE as OWNER} from './schema.ts';

function canonicalDomains(value: unknown): readonly string[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || Reflect.ownKeys(value).length !== value.length + 1 || value.length > 64) return fail('INVALID_INPUT');
  const result: string[] = [];
  for (let index = 0; index < value.length; index++) {
    const field = Object.getOwnPropertyDescriptor(value, String(index));
    if (!field || !Object.hasOwn(field, 'value')) return fail('INVALID_INPUT');
    const domain = text(field.value, 64);
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(domain)) return fail('INVALID_INPUT');
    result.push(domain);
  }
  result.sort();
  if (new Set(result).size !== result.length) return fail('INVALID_INPUT');
  return Object.freeze(result);
}
function decodeAccessGrant(row: { revision: number; domains: string; support_review: string }): AccessGrant {
  try {
    const rowRevision = revision(row.revision), parsed: unknown = JSON.parse(row.domains), domains = canonicalDomains(parsed);
    if (JSON.stringify(domains) !== row.domains) fail('CORRUPT_STORAGE');
    const supportReview = text(row.support_review, 16384, true);
    return Object.freeze({ revision: rowRevision, domains, ...(supportReview ? {supportReview} : {}) });
  } catch { return fail('CORRUPT_STORAGE'); }
}
async function readAccessGrant(io: Access, owner: Params): Promise<AccessGrant | null> {
  const rows = await io.all<{ revision: number; domains: string; support_review: string }>(`SELECT revision, domains, support_review FROM access_grants WHERE ${OWNER}`, ...owner);
  if (rows.length === 0) return null;
  if (rows.length !== 1) return fail('CORRUPT_STORAGE');
  return decodeAccessGrant(rows[0]!);
}
async function replaceAccessGrant(io: Access, owner: Params, domains: readonly string[], expected: number | null, supportReview: string): Promise<AccessGrant> {
  const current = await readAccessGrant(io, owner);
  if ((current?.revision ?? null) !== expected) return fail('CONFLICT');
  const nextRevision = revision(expected === null ? 0 : expected + 1), payload = JSON.stringify(domains);
  const changed = expected === null
    ? await io.run('INSERT INTO access_grants (user, publisher, app, revision, domains, support_review) VALUES (?, ?, ?, ?, ?, ?)', ...owner, nextRevision, payload, supportReview)
    : await io.run(`UPDATE access_grants SET revision = ?, domains = ?, support_review = ? WHERE ${OWNER} AND revision = ?`, nextRevision, payload, supportReview, ...owner, expected);
  if (changed !== 1) fail('STORAGE_FAILURE');
  return Object.freeze({ revision: nextRevision, domains, ...(supportReview ? {supportReview} : {}) });
}
async function revokeAccessGrant(io: Access, owner: Params, expected: number): Promise<void> {
  const current = await readAccessGrant(io, owner);
  if (current === null || current.revision !== expected) return fail('CONFLICT');
  if (await io.run(`DELETE FROM access_grants WHERE ${OWNER} AND revision = ?`, ...owner, expected) !== 1) fail('STORAGE_FAILURE');
}

/** Captured during trusted review. Apply only in the exact workspace replacement transaction. */
export interface UpdateAccess {
  readonly expected: number | null;
  readonly replacement?: {readonly domains: readonly string[]; readonly supportReview: string};
}

export async function applyUpdateAccess(io: Access, owner: Params, grant: UpdateAccess) {
  if (grant.replacement) {
    const {domains, supportReview} = grant.replacement;
    await replaceAccessGrant(io, owner, canonicalDomains(domains), grant.expected, text(supportReview, 16384, true));
  } else if ((await readAccessGrant(io, owner))?.revision !== grant.expected) fail('CONFLICT');
}

export function bindAccessGrants(connection: StorageConnection, binding: ReturnType<StorageConnection['lease']>, owner: Params,
  change: <T>(operation: () => Promise<T>) => Promise<T>) {
  const {access, transaction} = connection;
  function grantRead(options?: RequestOptions) { return binding.submit(options, check => readAccessGrant(access(check), owner)); }
  function grantReplace(domains: readonly string[], expected: number | null, options?: RequestOptions, supportReview = '') {
    // Snapshot the trusted UI's reviewed capability set before queuing any SQLite work.
    const canonical = canonicalDomains(domains), selectedExpected = expected === null ? null : revision(expected), reviewed = text(supportReview, 16384, true);
    return change(() => binding.submit(options, check => transaction(check, io => replaceAccessGrant(io, owner, canonical, selectedExpected, reviewed))));
  }
  function grantRevoke(expected: number, options?: RequestOptions) {
    const selected = revision(expected);
    return change(() => binding.submit(options, check => transaction(check, io => revokeAccessGrant(io, owner, selected))));
  }
  return {readAccessGrant: grantRead, replaceAccessGrant: grantReplace, revokeAccessGrant: grantRevoke};
}
