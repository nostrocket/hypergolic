import {button, find, node} from './dom.ts';
import type {CatalogPager} from './pager.ts';
import type {BrowsableEntry} from './session-directory.ts';
import {publicationAge} from './publication-row.ts';

interface DisplayState {
  entries: readonly BrowsableEntry[];
  count: number;
  filtered: boolean;
  searching: boolean;
  loading: boolean;
  checkedAt: number | undefined;
  pager: CatalogPager | undefined;
  relayAccess: boolean;
  readFailed: boolean;
  stale: boolean;
  clearFilters(): void;
}

export function restoreListFocus(results: HTMLElement, prior: string, wasOpen: boolean) {
  const controls = results.querySelectorAll<HTMLButtonElement>(wasOpen ? '[data-open]' : '[data-row]');
  const replacement = [...controls].find(control => (wasOpen ? control.dataset.open : control.dataset.row) === prior);
  (replacement ?? find('feed-heading')).focus({preventScroll: true});
}

function noMatches(pager: CatalogPager | undefined, stale: boolean): string {
  if (!pager || stale) return 'No matches in the saved results.';
  if (!pager.done) return 'Not found yet.';
  return pager.bounded ? 'No matches. Discover reached its search limit, so older publications were not checked.'
    : 'No matches in the publications your relays returned.';
}

export function renderDirectoryStatus(state: DisplayState): void {
  const {count, filtered, searching, clearFilters, loading, checkedAt, pager, relayAccess, readFailed, stale} = state;
  const notice = find('notice'), empty = find('empty');
  const more = find<HTMLButtonElement>('more'), refresh = find<HTMLButtonElement>('refresh');
  const resultStatus = find('result-status');
  const resultMessage = `${count} matching publication${count === 1 ? '' : 's'} in loaded results.`;
  if (!loading && !searching && resultStatus.textContent !== resultMessage) resultStatus.textContent = resultMessage;
  const message = searching ? 'Searching…' : loading ? checkedAt
    ? 'Checking the relays… Showing results checked ' + publicationAge(checkedAt) + '.'
    : pager?.entries.length ? 'Checking the relays…' : 'Reading signed publications…'
    : !relayAccess ? 'Directory access is unavailable. This Napplet needs relay access from the shell.'
    : readFailed ? stale ? 'Showing saved results from this session. Last checked ' + publicationAge(checkedAt ?? pager!.checkedAt!) + '. Check your relay settings and retry.'
      : pager ? 'Could not load older publications. Your loaded results are still available.'
        : 'The relays did not return a usable response. Check your connection or relay settings, then retry.'
    : pager?.partial ? pager.done
      ? 'Some relay results were unavailable. Refresh to check again.'
      : 'Some relay results were unavailable. Load more to continue.'
    : pager?.gap ? 'Some publications share a timestamp. Relay limits left a gap in the results.'
      : pager?.withheld ? 'Some relays returned older versions of releases seen in this session.'
        : pager?.skipped || pager?.reduced ? 'Relay limits or validation may have left out some publications.' : '';
  // Unchanged text stays in place so each page of a search is not announced again.
  if (notice.textContent !== message) notice.textContent = message;
  notice.hidden = !notice.textContent;
  empty.hidden = !relayAccess || loading || searching || (readFailed && !pager) || Boolean(count);
  empty.replaceChildren();
  const canSearchMore = filtered && Boolean(pager && !pager.done) && !stale;
  if (!empty.hidden) {
    if (filtered) {
      empty.append(node('p', '', noMatches(pager, stale)),
        button('Clear filters', canSearchMore ? 'quiet' : 'secondary', clearFilters));
    } else {
      empty.append(node('p', '', pager?.done ? 'Reachable relays returned no eligible named Napplets. Refresh to check again.' : 'No eligible Napplets have arrived for this page.'));
    }
  }
  more.hidden = !pager || pager.done || stale;
  more.setAttribute('aria-disabled', String(loading));
  more.className = canSearchMore && !empty.hidden ? 'primary' : 'secondary';
  more.textContent = filtered ? 'Search more' : readFailed && !stale ? 'Retry older publications' : 'Load more';
  refresh.hidden = !relayAccess || !pager && !readFailed;
  refresh.setAttribute('aria-disabled', String(loading));
  refresh.textContent = readFailed && (!pager || stale) ? 'Retry' : 'Refresh';
  updateCoverage(state);
}

function updateCoverage({pager, checkedAt, entries}: DisplayState): void {
  const coverage = find('coverage');
  coverage.hidden = !pager;
  if (!pager) { coverage.textContent = ''; return; }
  const saved = entries.filter(entry => entry.saved).length;
  const label = entries.length === 1 ? 'publication' : 'publications';
  const age = checkedAt ? ' · Checked ' + publicationAge(checkedAt) : '';
  coverage.textContent = entries.length + ' verified ' + label + ' · Reachable relays' +
    (saved ? ' · ' + saved + ' saved in this session' : '') + age + (pager.bounded ? ' · Directory limit reached' : '');
}
