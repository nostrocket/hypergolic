import './compat.ts';
import {nextAuthors, loadProfiles} from './directory-profiles.ts';
import {createOpenControls} from './open-controls.ts';
import {renderDirectoryStatus, restoreListFocus} from './directory-status.ts';
import {CommunityFeed} from './community-feed.ts';
import { matchesSearch, type CatalogEntry, type Category, type Profile } from './catalog.ts';
import { button, find, glyph } from './dom.ts';
import { relayGrant, clearPendingCatalog, canOpen, connectTheme, openPublication, query, queryCatalog, previewCatalog, ready } from './host.ts';
import { ViewMedia } from './media.ts';
import { CatalogPager, RevisionHistory } from './pager.ts';
import {publicationAge, publicationRow, updateRowPublishers} from './publication-row.ts';
import {SessionDirectory, type BrowsableEntry} from './session-directory.ts';
import {preserveFeedPosition,renderFeedRows} from './feed-rows.ts';
import {renderPublicationDetail, updatePublisher} from './publication-detail.ts';

const template = find<HTMLTemplateElement>('directory-template');
find('catalog').replaceChildren(template.content);
template.remove();

const listing = find('listing'), detail = find('detail'), searchHeader = find('search-header');
const search = find<HTMLInputElement>('query'), back = find<HTMLButtonElement>('search-back');
const clear = find<HTMLButtonElement>('clear');
const browseControls = find('browse-controls'), feedHeading = find('feed-heading');
const results = find<HTMLOListElement>('results'), more = find<HTMLButtonElement>('more');
const refresh = find<HTMLButtonElement>('refresh'), scope = find('scope');
const rowOpenStatus = find('row-open-status');
const rowOpenAnnouncement = find('row-open-announcement');
const openingStatus = find('opening-status');
const FEW_MATCHES = 5;
const SEARCH_DELAY_MS = 300;
const categories: ('All' | Category)[] = ['All', 'Games', 'Tools', 'Creative'];
const profiles = new Map<string, Profile>();
const attemptedProfiles = new Set<string>();
const directory = new SessionDirectory();
let revisionUpdatePending = false;
function createHistory(): RevisionHistory {
  const revisions = new RevisionHistory(() => {
    if (revisionUpdatePending) return;
    revisionUpdatePending = true;
    queueMicrotask(() => {
      revisionUpdatePending = false;
      if (history !== revisions) return;
      if (selected && history.status(selected.publication) !== 'current') renderDetail();
      if (visibleEntries.some(entry => !entry.conflict && history.status(entry.publication) !== 'current')) renderList();
    });
  });
  return revisions;
}
let history = createHistory();
let selectedCategory: (typeof categories)[number] = 'All';
let homeFilters: { category: 'All' | Category; scroll: number } | undefined;
let selected: CatalogEntry | undefined;
let detailBack: { scroll: number; focus: HTMLElement } | undefined;
let pager: CatalogPager | undefined;
let retryReset: CatalogPager | undefined;
let listMedia = new ViewMedia(), detailMedia = new ViewMedia();
let loading = true, relayAccess = false, readFailed = false, stale = false, profilePending = false;
let openPending: string | undefined;
let rowFeedbackContext = 0;
let rowFeedbackVersion: string | undefined;
let visibleEntries: BrowsableEntry[] = [];
let scopeRevision = 0;
let grant: ReturnType<typeof relayGrant>;
let refreshing = false;
let checkedAt: number | undefined;
let restoringFeed = false;
let wantedMatches = FEW_MATCHES;
let searchTimer: ReturnType<typeof setTimeout> | undefined;
const {openButton, updateOpenControls} = createOpenControls(() => ({openPending, blocked: stale || refreshing}), requestOpen);
const community = new CommunityFeed(find('community-recommendation'), query, (publication, control) => {
  const entry = directoryEntries().find(item => item.publication.address === publication.address);
  const revision = history.status(publication);
  if (revision === 'superseded' && entry) showDetail(entry, control);
  if (revision === 'current' || revision === 'conflict') showDetail({publication, conflict: revision === 'conflict'}, control);
}, () => !restoringFeed && !selected && !homeFilters && window.scrollY < 8 &&
  !results.contains(document.activeElement) && !find('community-recommendation').contains(document.activeElement), history);
window.addEventListener('pagehide', event => {if (!event.persisted) community.close();});

back.prepend(glyph('back'));
clear.append(glyph('close'));
find('search-icon').append(glyph('search'));
for (const category of categories) {
  const control = button(category, 'category', () => { selectedCategory = category; updateResults(); });
  control.dataset.category = category;
  find('categories').append(control);
}

function focus(element: HTMLElement): void {
  element.focus({ preventScroll: true });
}

function enterSearch(): void {
  if (homeFilters) return;
  homeFilters = { category: selectedCategory, scroll: window.scrollY };
  searchHeader.hidden = false;
}

function leaveSearch(): void {
  if (!homeFilters) return;
  clearRowFeedback();
  const previous = homeFilters;
  homeFilters = undefined;
  selectedCategory = previous.category;
  search.value = '';
  searchHeader.hidden = true;
  restoringFeed = true;
  renderList();
  window.scrollTo(0, previous.scroll);
  focus(search);
  restoringFeed = false;
  community.present();
}

function clearRowFeedback(): void {
  rowFeedbackContext += 1;
  rowFeedbackVersion = undefined;
  rowOpenStatus.replaceChildren();
  rowOpenStatus.hidden = true;
}

function placeRowFeedback(): void {
  const control = rowFeedbackVersion ? results.querySelector(`[data-open-version="${rowFeedbackVersion}"]`) : null;
  const row = control?.closest('.row');
  if (row) row.append(rowOpenAnnouncement);
  else results.before(rowOpenAnnouncement);
}

function updateResults(): void {
  clearRowFeedback();
  wantedMatches = FEW_MATCHES;
  clearTimeout(searchTimer);
  searchTimer = undefined;
  renderList(false);
  const headingTop = feedHeading.getBoundingClientRect().top;
  const controlsBottom = browseControls.getBoundingClientRect().bottom;
  if (headingTop < controlsBottom) window.scrollBy(0, headingTop - controlsBottom);
}

search.addEventListener('input', () => { if (search.value.trim()) enterSearch(); updateResults(); });
clear.addEventListener('click', () => { search.value = ''; updateResults(); focus(search); });
back.addEventListener('click', leaveSearch);
find('search-form').addEventListener('submit', event => {
  event.preventDefault();
  enterSearch();
  updateResults();
  focus(feedHeading);
});
more.addEventListener('click', () => {
  clearRowFeedback();
  if (!loading && isFiltered()) wantedMatches = visibleEntries.length + FEW_MATCHES;
  void load(false);
});
refresh.addEventListener('click', () => { clearRowFeedback(); void load(true); });

function renderList(preserve = true): void {
  if (preserve) preserveFeedPosition(results, browseControls.getBoundingClientRect().bottom, renderFeed);
  else renderFeed();
}

function directoryEntries(): BrowsableEntry[] {
  const now = Math.floor(Date.now() / 1000);
  return directory.entries(pager?.entries ?? [], pager?.checkedAt ?? now, history);
}

function isFiltered(): boolean {
  return Boolean(search.value.trim()) || selectedCategory !== 'All';
}

/** A search with few matches reads older pages until it has enough or the pager reaches its limit. */
function wantsOlderPages(): boolean {
  return isFiltered() && !selected && relayAccess && !readFailed && !stale && !refreshing &&
    Boolean(pager && !pager.done) && visibleEntries.length < wantedMatches;
}

function continueSearch(): void {
  if (loading || searchTimer !== undefined || !wantsOlderPages()) return;
  // Wait for a pause in typing so a half-entered word does not start a read.
  searchTimer = setTimeout(() => {
    searchTimer = undefined;
    if (!loading && wantsOlderPages()) void load(false);
  }, SEARCH_DELAY_MS);
}

function renderFeed(): void {
  const active = document.activeElement as HTMLElement | null;
  const prior = active?.dataset.row ?? active?.dataset.open;
  const wasOpen = Boolean(active?.dataset.open);
  const needle = search.value.trim();
  for (const tab of find('categories').querySelectorAll('button')) {
    tab.setAttribute('aria-pressed', String(tab.dataset.category === selectedCategory));
  }
  clear.hidden = !search.value;
  feedHeading.textContent = homeFilters ? needle ? `Results for “${needle}”` : 'Search results' : 'Recently published';
  scope.hidden = !homeFilters;
  scope.textContent = 'Search checks recent publications first, then older ones.';
  visibleEntries = directoryEntries().filter(({ publication }) =>
    (selectedCategory === 'All' || publication.categories.includes(selectedCategory)) &&
    matchesSearch(publication, needle, profiles.get(publication.publisher)));
  renderFeedRows(results, visibleEntries, entry => canOpen() && !entry.conflict && !stale &&
    history.status(entry.publication) === 'current',
    (entry, open) => publicationRow(entry, listMedia, profiles, showDetail,
      open ? openButton(entry, 'row', rowOpenStatus) : undefined), listMedia);
  updateOpenControls();
  placeRowFeedback();
  if (prior && !listing.hidden && document.activeElement !== active) restoreListFocus(results, prior, wasOpen);
  renderDirectoryStatus({
    count: visibleEntries.length, filtered: isFiltered(),
    searching: wantsOlderPages(), loading, checkedAt, pager, relayAccess, readFailed, stale, entries: directoryEntries(),
    clearFilters() {
      search.value = '';
      selectedCategory = 'All';
      updateResults();
      focus(search);
    },
  });
  community.setVisible(!homeFilters && selectedCategory === 'All');
  void enrich();
  continueSearch();
}

function resetDirectory(): void {
  scopeRevision++;
  loading = refreshing = readFailed = stale = profilePending = false;
  selected = detailBack = pager = retryReset = checkedAt = openPending = undefined;
  directory.clear();
  clearPendingCatalog();
  profiles.clear();
  attemptedProfiles.clear();
  clearRowFeedback();
  history = createHistory();
  community.reset(history);
  listMedia.close();
  detailMedia.close();
  listMedia = new ViewMedia();
  detailMedia = new ViewMedia();
  listing.hidden = false;
  detail.hidden = true;
  detail.replaceChildren();
  results.replaceChildren();
  openingStatus.textContent = '';
}

function syncAccess(): boolean {
  const current = relayGrant();
  if (current !== grant) {
    grant = current;
    relayAccess = Boolean(current);
    resetDirectory();
    renderList(false);
  }
  return Boolean(current) && relayAccess;
}

async function load(reset: boolean): Promise<void> {
  if (!syncAccess() || loading) return;
  const revision = scopeRevision;
  const current = () => syncAccess() && revision === scopeRevision;
  if (reset) directory.remember(directoryEntries());
  refreshing = reset && Boolean(checkedAt);
  const next = reset || !pager ? retryReset ?? new CatalogPager(queryCatalog, undefined, history, previewCatalog) : pager;
  loading = true;
  readFailed = false;
  renderList();
  try {
    await next.more(() => {
      if (!current()) return;
      if (next.entries.length && !pager?.entries.length) pager = next;
      if (pager === next && !selected) renderList();
    });
    if (!current()) return;
    if (next.partial && !next.entries.length && pager?.entries.length && pager !== next) {
      retryReset = next;
      readFailed = stale = true;
    } else {
      pager = next;
      retryReset = undefined;
      stale = false;
      checkedAt = pager.checkedAt;
      directory.remember(directoryEntries());
    }
  } catch {
    if (!current()) return;
    readFailed = true;
    if (reset || !pager) retryReset = retryReset === next ? undefined : next;
    if (reset && pager?.entries.length) stale = true;
  } finally {
    if (current()) {
      loading = refreshing = false;
      renderList();
      if (!readFailed && pager) void community.update(pager.entries.map(entry => entry.publication), reset);
    }
  }
}

async function enrich(): Promise<void> {
  if (!relayAccess || loading || profilePending || attemptedProfiles.size >= 48) return;
  const authors = nextAuthors(attemptedProfiles, selected, visibleEntries, homeFilters && search.value.trim() ? directoryEntries() : []);
  if (!authors.length) return;
  authors.forEach(author => attemptedProfiles.add(author));
  profilePending = true;
  const revision = scopeRevision;
  try {
    const changed = await loadProfiles(authors, profiles, () => syncAccess() && scopeRevision === revision);
    if (scopeRevision !== revision) return;
    if (changed) {
      if (selected) updatePublisher(selected.publication, profiles.get(selected.publication.publisher));
      updateRowPublishers(results, visibleEntries, profiles);
      if (homeFilters && search.value.trim()) renderList();
    }
  } catch {
    // Missing or unavailable profile data does not obscure the signing key.
  } finally {
    if (scopeRevision === revision) {
      profilePending = false;
      if (!loading) queueMicrotask(() => void enrich());
    }
  }
}

function showDetail(entry: CatalogEntry, returnFocus: HTMLElement): void {
  if (openPending) return;
  clearRowFeedback();
  detailBack = { scroll: window.scrollY, focus: returnFocus };
  selected = entry;
  listing.hidden = true;
  detail.hidden = false;
  renderDetail();
  window.scrollTo(0, 0);
  focus(find('detail-heading'));
  void enrich();
}

function closeDetail(): void {
  if (!detailBack || openPending) return;
  const previous = detailBack;
  selected = detailBack = undefined;
  detailMedia.close();
  detailMedia = new ViewMedia();
  detail.replaceChildren();
  detail.hidden = true;
  listing.hidden = false;
  const returnKey = previous.focus.dataset.row;
  const returnCommunity = previous.focus.dataset.communityApp;
  restoringFeed = true;
  renderList();
  window.scrollTo(0, previous.scroll);
  const restored = [...results.querySelectorAll<HTMLElement>('[data-row]')].find(control => control.dataset.row === returnKey);
  focus((returnCommunity ? community.returnTarget(returnCommunity) : restored) ?? search);
  restoringFeed = false;
}

function renderDetail(): void {
  if (!selected) return;
  const entry = selected;
  renderPublicationDetail(detail, entry, {backToSearch: Boolean(homeFilters), close: closeDetail, media: detailMedia,
    open: feedback => openButton(entry, 'detail', feedback), revision: history.status(entry.publication),
    stale, mayRecommend: () => canAct(entry), profile: profiles.get(entry.publication.publisher),
    ...savedDetail(entry),
  });
}

function savedDetail(entry: CatalogEntry): {savedLabel?: string} {
  const row = directoryEntries().find(candidate => candidate.publication.signed.event.id === entry.publication.signed.event.id);
  return row?.saved ? {savedLabel: 'Saved in this session · checked ' + publicationAge(row.checkedAt)} : {};
}

function canAct(entry: CatalogEntry): boolean {
  return syncAccess() && !entry.conflict && history.status(entry.publication) === 'current' && !stale && !refreshing;
}

async function requestOpen(entry: CatalogEntry, control: HTMLButtonElement, feedback: HTMLElement): Promise<void> {
  if (openPending || !canAct(entry) || !canOpen() || !control.isConnected) return;
  const revision = scopeRevision;
  openPending = entry.publication.signed.event.id;
  const context = feedback === rowOpenStatus ? rowFeedbackContext : undefined;
  if (context !== undefined) {
    rowFeedbackVersion = openPending;
    placeRowFeedback();
  }
  feedback.hidden = true;
  feedback.replaceChildren();
  focus(control);
  updateOpenControls();
  openingStatus.textContent = `Opening ${entry.publication.title}…`;
  try {
    const message = await openPublication(entry.publication);
    if (syncAccess() && scopeRevision === revision && (context === undefined || context === rowFeedbackContext)) {
      feedback.textContent = message;
      feedback.hidden = false;
    }
  } finally {
    if (scopeRevision === revision) {
      openPending = undefined;
      openingStatus.textContent = '';
      updateOpenControls();
    }
  }
}

window.addEventListener('pagehide', event => {
  if (!event.persisted) {
    listMedia.close();
    detailMedia.close();
  }
});

function observeAccess(): void {
  const previous = scopeRevision;
  if (syncAccess() && scopeRevision !== previous) void load(true);
}
window.addEventListener('focus', observeAccess);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) observeAccess();
});

void connectTheme();
void ready().then(available => {
  grant = relayGrant();
  relayAccess = available && Boolean(grant);
  loading = false;
  if (relayAccess) void load(true);
  else renderList();
});
