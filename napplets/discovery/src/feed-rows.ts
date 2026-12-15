import {publicationAge} from './publication-row.ts';
import type {BrowsableEntry} from './session-directory.ts';
import type {ViewMedia} from './media.ts';

function rows(element: HTMLElement): HTMLLIElement[] {
  return Array.from(element.children) as HTMLLIElement[];
}

export function preserveFeedPosition(element: HTMLElement, from: number, render: () => void): void {
  const before = window.scrollY;
  const anchors: {address: string | undefined; top: number}[] = [];
  if (before && element.getClientRects().length) {
    for (const row of rows(element)) {
      const bounds = row.getBoundingClientRect();
      if (bounds.bottom > from && bounds.top < innerHeight) anchors.push({address: row.dataset.address, top: bounds.top});
    }
  }
  render();
  if (!anchors.length) return;
  const positioned = new Map(rows(element).map(row => [row.dataset.address, row]));
  const anchor = anchors.find(item => positioned.has(item.address));
  if (anchor) {
    const delta = positioned.get(anchor.address)!.getBoundingClientRect().top - anchor.top;
    if (Math.abs(delta) >= 1) window.scrollTo(0, window.scrollY + delta);
  } else {
    window.scrollTo(0, before);
  }
}

export function renderFeedRows(element: HTMLElement, entries: readonly BrowsableEntry[], canOpen: (entry: BrowsableEntry) => boolean,
  render: (entry: BrowsableEntry, open: boolean) => HTMLLIElement, media: ViewMedia): void {
  const previous = new Map(rows(element).map(row => [row.dataset.key, row]));
  let cursor = element.firstElementChild;
  for (const entry of entries) {
    const open = canOpen(entry);
    const key = entry.publication.signed.event.id + '/' + Number(open) + '/' + Number(entry.conflict);
    let row = previous.get(key);
    if (!row) {
      row = render(entry, open);
      row.dataset.address = entry.publication.address;
      row.dataset.key = key;
    }
    previous.delete(key);
    if (row !== cursor) element.insertBefore(row, cursor);
    cursor = row.nextElementSibling;
    const saved = row.querySelector<HTMLTimeElement>('.row-saved')!;
    saved.hidden = !entry.saved;
    if (entry.saved) {
      saved.dateTime = new Date(entry.checkedAt * 1000).toISOString();
      saved.setAttribute('aria-label', 'Saved results checked ' + publicationAge(entry.checkedAt));
    }
  }
  for (const row of previous.values()) {
    const target = row.querySelector('.app-icon');
    if (target) media.forgetTarget(target);
    row.remove();
  }
}
