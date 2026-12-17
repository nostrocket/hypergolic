import {revisionOrder, type CatalogEntry} from './catalog.ts';
import type {RevisionHistory} from './pager.ts';

export type BrowsableEntry = CatalogEntry & {checkedAt: number; saved: boolean};
const MAX_ROWS = 250;
const MAX_BYTES = 4 * 1024 * 1024;

/** Verified rows are useful as a reading aid for the lifetime of this document. */
export class SessionDirectory {
  private saved: BrowsableEntry[] = [];

  entries(current: readonly CatalogEntry[], checkedAt: number, history: RevisionHistory): BrowsableEntry[] {
    const fresh = current.map(entry => ({...entry, checkedAt, saved: false}));
    const active = new Set(fresh.map(({publication}) => publication.address));
    const rows = [...fresh];
    let bytes = rows.reduce((total, row) => total + row.publication.signed.bytes, 0);
    for (const entry of this.saved) {
      const {publication} = entry;
      if (active.has(publication.address) || history.status(publication) === 'superseded') continue;
      if (rows.length >= MAX_ROWS || bytes + publication.signed.bytes > MAX_BYTES) break;
      bytes += publication.signed.bytes;
      rows.push({...entry, saved: true, conflict: history.status(publication) === 'conflict'});
    }
    return rows.sort((a,b) => revisionOrder(a.publication.signed.event,b.publication.signed.event));
  }

  remember(rows: BrowsableEntry[]): void {
    this.saved = rows;
  }
  clear(): void {
    this.saved = [];
  }
}
