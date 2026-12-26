# Workspace persistence

The shell persists opening order, selected napplet and explicit empty state per
public account. A missing workspace uses approved initial fixtures; an existing
empty row remains empty. Corrupt/unavailable descriptors stop startup without
replacement. Stored state consists of descriptors and saved strings, not live
WebView memory, unsaved drafts or approval requests.

## Ownership and commits

The process owner opens dedicated `hypergolic-shell-v1.db` after the native vault
is ready. Workspace storage is separate from account/key commits. Each binding
captures public account, vault selection/revision and epoch, checking them around
asynchronous work. A competing React runtime cannot reopen owners in the same
process.

The controller publishes immutable cached snapshots. Only one save runs at once;
coalescing retains the latest subsequent snapshot. Revision checks prevent stale
writes from overwriting new state.

A failed save leaves the workspace usable. The newest state stays in memory and
a **Not saved** notice appears above the workspace, with **Retry**. It names a full
disk when SQLite reports one. The next change also tries to save. The notice clears
only after the newest state is saved. Until then, updates to napplets and identity
changes are refused, because both start from the saved workspace.

A lost commit acknowledgement is settled by reading the stored revision and
snapshot. Never retry it as a fresh write or turn it into an empty workspace.
Saving stops for the rest of the session when another writer changed the
workspace, the stored data is damaged or the connection had to be closed. The
notice then asks the person to copy their work and restart. Only a revoked binding
or an invalid workspace replaces the shell with the restart screen.

SQLite transactions use the dedicated connection, WAL, FULL synchronization,
verified foreign keys and required iOS full-fsync settings. These checks do not
prove physical power-loss durability. No key/signer secret enters this database;
ordinary napplet strings are stored as text.

## Prepared storage capabilities

Namespaces use the account, the verified manifest key, the verified artifact
version and the shared or instance scope. Named manifests use publisher, kind
and signed identifier. Roots use publisher and kind. Snapshots use the exact
signed event ID. Hypergolic's single-file aggregate version is derived from the
verified HTML hash. [NAP-STORAGE identity scope](https://github.com/napplet/naps/blob/4f4cf0ca7ecbd24c284a5d63bcd85e3de6af37ca/naps/NAP-STORAGE.md#identity-scope)

Instance scope additionally includes a persisted native
UUID that survives restart. Reopening a saved Home pin restores its instance
ID. A fresh opening gets a new ID. Closing retains shared data. Already-saved legacy numeric UX Lab descriptors remain
compatible.

The native [broker](native-capabilities.md) binds operations to current epoch,
immutable descriptor, generation and live membership. Get/set/remove/keys use
prepared SQL and transactional quotas: 256 keys, 1 KiB/key, 512 KiB/value and
1 MiB/namespace including keys/values. A value must fit the native JSON
reply after escaping. Schema 7 widens only the saved value constraint and
copies existing rows inside the upgrade transaction. Internal storage work is also bounded
to 16 requests/binding and 128 total; workspace encoding is at most 512 KiB.
Separate guest requests can reuse a completed namespace validation on the same SQLite connection.
The cache stores only namespace identifiers and SQLite change counters. Writes on the connection
or commits by another connection invalidate a hit. The host checks the counters on both sides
of an indexed read, captures a fresh transaction on a change and clears the cache on account
workspace binding or database close. Each request still has its own revocable authority.
Delimiter-like keys are data and cannot choose another namespace. Missing is
null; empty strings are preserved; write success follows commit.

### Saved data across versions

`src/storage/version-data.ts` decides what happens to saved strings when the
version changes. The database records the version in use for each identity,
publisher and app. Only a version with saved strings counts as holding data.
Reading from an empty version does not.

- **Update to an empty version.** The update revokes old generations, then
  copies every string with the selection and receipt in one transaction.
- **Update or rollback to a version that holds different data.** The update
  review asks **Which saved data?** and starts with the latest. Without an
  answer the commit stops with `TARGET_RETAINED`.
- **Open from a link, Discover or another napplet.** If the version in use holds
  different data, the launch review asks the same question. A napplet with saved
  access still gets this review. Discover itself always continues with its latest
  data. An empty version offers **Start empty**, which is not asked again.
- **Reopen a saved card.** It keeps the data it has. If it has none, it asks.

Choosing the latest data moves the older copy under the previous version.
Choosing the older data leaves the latest copy where it is, so neither is
overwritten. A new card receives shared data only. An update also moves the
replaced card's own data. On a rollback, one leftover card's data can return.
With several, the shell cannot tell which one the card replaces.

Installations from before this rule may have no version in use. Then only an
empty version gets an offer, from the version that holds the most data.

Nothing is copied between accounts, publishers or apps. Failures preserve the old
selection and both copies. Native authority runs no guest migration code. Copied
bytes do not guarantee schema compatibility.

An update also carries the napplet's settings, with saved secrets as a separate
choice. See [napplet settings](notifications-configuration.md#settings-and-updates).

### When saved data is deleted

- **An update** keeps the installed version and the one it replaced. Saved
  strings and receipts of older versions are deleted in the same transaction.
  Their settings are deleted after the commit. A deletion that fails is tried
  again after the next update.
- **Settings > Saved data** lists each napplet with the size of its saved
  strings, in every version, and its documents. Settings have no listed size.
  **Remove data** permanently deletes all three for the selected identity. It
  waits until the napplet's cards are closed. Permissions, offline audio and the
  Home shortcut stay.
- **Deleting an identity** also deletes its workspace, grants, saved strings,
  documents, settings, remembered permissions, default napplets, queued
  deliveries, downloaded copies of napplets, update history and cached public
  profile and relay lists. See [identity transitions](identity-switching.md#inactive-identity-deletion-transition).

Opening another version from a link does not delete anything. Those copies stay
until the next update or **Remove data**.

`app_versions` records every version opened with Storage or Configuration
access. It is how settings are found, because the secure store cannot list its
records. Settings from an earlier release for a napplet that was closed, unpinned
and never opened again cannot be found.

## Published descriptors and grants

A published descriptor retains coordinate owner, content version and exact signed
manifest event ID. Restore rejects absent/malformed pins and revalidates exact
cached bytes or fetches only that event. Accepted updates save content version
and event pin together. Older descriptors without valid pins fail closed.
Migrated update receipts with unknown event pins cannot be replayed as verified
success.

Revisioned grants are scoped to account, publisher and stable app. Trusted writes
use compare-and-swap, snapshot inputs before awaits and reject malformed domain
sets. Migrations preserve existing workspace/app data. Schema-v4 support metadata
records requested set, supported intersection and profile in the same transaction;
see [admission](nap-support.md). A persisted grant alone does not authorize a live
generation or approve an operation.

## Home update checks

While the shell is active, Home checks named and publisher-root pins due after
24 hours. A sweep sends up to four exact public coordinates per request to the
configured Lookup relays, using the background read queue. It verifies signed
metadata without fetching HTML or starting a guest. Fixed snapshots and
bundled fixtures are excluded. Turn off **Check daily** to use **Check now**
only. A reviewed Discover link can also use Network relays when its original
caller has that read permission.

The separate `hypergolic-pin-updates-v1.db` stores the preference, successful
check times, candidate IDs and retry state per account and installed revision.
A failed or stale check retains the last successful result with its age. Retries
start at five minutes and stop increasing at six hours. Cached IDs can display
a badge but confer no authority.

Opening a Home badge checks the signed release again. The installed and
proposed manifest lookups share one retry before review, with up to ten
seconds of active lookup time and thirty seconds elapsed. **Waiting for
connection…** keeps **Cancel** available. A change to the account, pin,
grant, Lookup relays or available update invalidates the pending request.
After a decision, an interrupted download or install never resumes
automatically. **Retry** starts a new check and requires a fresh review.

On failure, **Show details** reveals the stage and available timing and
connection counts for the pre-review lookup. These details stay on the
device until the review closes or restarts. They omit identities, relay
addresses, filters and event content.

Home, Settings and Discover share the same update review. Its actions stay
outside the scrolling text and clear of system bars. Publisher names are
profile hints beside a shortened public key. Expand **Technical details** for
the full key, publication identifier and exact signed event IDs. The summary
shows permission changes even when the full permission list is collapsed.

Version labels come from a single version tag or an explicit Version line
or sentence in the signed description. When absent or repeated across
releases, the review uses a short event reference. Only explicit publisher
release notes or a labelled changelog supply **What’s new**. These display
hints never determine which event is newer or authorize a replacement.

Update review binds the original card and pin, verifies the candidate HTML,
checks changed access and rechecks the signed release before committing. A
different release needs another review. A closed pin can supply the old
instance directly. Its replacement opens a card and keeps the original Home
position. Multiple open cards require closing the extras first. The workspace,
changed grant and storage migration commit together. A failed commit leaves
the old selection and grant in place.

## Lazy restoration and transitions

Restore initially mounts the focused napplet when its card is open. Other cards
load on selection. Switching to Home, Settings or All napplets normally keeps
visited views mounted. Closing a card, accepting a replacement or changing the
account epoch tears down the applicable generation.

Foreground Android views can remain resumed for live overview previews; focus
separately gates media and privileged work. Activity background pauses rendering
and playback. Account changes flush/revoke/remount; cancelled confirmation
preserves the existing routing/configuration registrations. See
[identity transitions](identity-switching.md) and [close checks](close-check.md).

## Android Home idle scheduling

After two quiet seconds on a focused, unobscured Home screen without mounted
napplets, the Android shell delays React Native frame requests by 180 ms.
This keeps timers moving while the screen is still. A timer or non-input
update can wait that extra interval plus the next display frame. Window
input promotes a pending request to the next frame before dispatch. Draws
restart the quiet period.

Saved cards alone allow this mode. A loaded view, even behind Home, keeps
normal timing. So do editing, reviews, playback, downloads and accessibility
services. Leaving Home or losing foreground focus restores normal scheduling.
The Expo package installs the provider before React Native initializes its
shared choreographer. Recheck this ordering on framework upgrades.

## Verification

```sh
pnpm run test:storage
pnpm run test:capabilities
```

The signed publication test exercises namespace identity through admission,
the native registration decoder, the broker and on-disk SQLite. The accepted
update test copies values into a separate version and checks that subsequent
writes stay within their own version and instance. Other tests cover quotas,
SQL parameters, corruption, cancellation, rollback, lost acknowledgements,
process restarts and explicit-empty restoration. [Workspace restart](../tests/native/workspace-restart.md) and
co-located native drivers describe installed-app scenarios. Native fixtures
establish only their own storage/UI scope, not physical key protection. Full
ordinary-app and Phase 2/3 acceptance remain open in [testing](testing.md).

## Home shortcuts

Home is separate from the overview of open sessions. The header logo returns to
Home without closing live views; All napplets opens the existing switcher. There
is no bottom navigation bar. The shell removes focus/input authority while Home
is visible and keeps already-loaded views mounted.

Workspace snapshot version 2 stores an ordered `pins` array and a `home` flag in
the existing per-account row. Version 1 snapshots remain readable and receive
Discover as their initial shortcut. An explicitly empty version 2 pins array is
preserved, so unpinning Discover survives restart. The SQLite schema is unchanged.

Pin from an open napplet's workspace menu. Each publication has one shortcut,
keyed by source, publisher and app identifier (snapshot identifiers remain exact).
Shortcuts retain the selected signed revision. Opening focuses an existing session
for that publication or reopens the saved descriptor through ordinary artifact
verification and access review. An accepted update refreshes an existing shortcut
in place. Unpinning changes neither open sessions, grants nor application data.
Home shows up to 64 shortcuts in pinning order directly on its wallpaper. Hold a
shortcut to edit the grid. Each minus removes its shortcut. Undo restores the
last removed shortcut to its position. Done closes editing, and All napplets
opens the switcher. Screen readers offer an Unpin action on each shortcut.
The minus remains visible with reduced motion enabled.

### Recently closed

Home lists the last five published napplets that were closed without a shortcut,
newest first. Tapping one reopens the saved card with its exact revision and
instance ID, through the same artifact verification and access review as a
shortcut. An entry grants no access and does not keep an **Always allow** choice
for private messages. Its artwork comes from memory only.

The list is an optional `closed` array in the same version 2 snapshot. Older
snapshots without it open with an empty list. Each app has at most one entry, and
only while it is neither open nor on Home. So opening a newer version from a link,
updating or rolling back drops the older entry, and closing the card records the
version last used.

An entry goes away when its napplet is opened or pinned, when five newer ones push
it out, or when the person taps **Clear**. Clear removes the list only, not saved
data or access. The list has no storage of its own and goes with the identity's
workspace row. If opening a newer version from a link fails, the older entry is
not put back.

### Signed shortcut artwork

Home can show a verified image from memory immediately. Otherwise the shortcut
stays usable with a title monogram while visible icons load. Discover uses
bundled brand artwork. After 150 ms at rest, Home checks the next row against
local storage only. At most two Home reads run at once, leaving a third slot
for launch review. Views requesting the same signed image from the same sources
share a read. Leaving a view cancels only its own interest.

The shell checks the signed SHA-256 digest, media type, dimensions and 768 KiB
limit on downloads and disk reads. It supplies a data URI to the native image
component and preserves the original verified bytes for Neighbor. Memory holds
up to 64 entries or 4 Mi characters of encoded data, whichever comes first.
Changing the active account or session clears memory and cancels pending reads.

Only installed pins can persist artwork. The separate SQLite cache
`hypergolic-launch-icons-v1.db` keys original bytes by account public key, media
type and hash. It omits mirror URLs. It discards entries after 30 idle days and
evicts older images above 16 MiB per account or 32 MiB across all accounts.
The shell also clears removed accounts’ entries when it reconciles active
identities. Unpinning or accepting a replacement drops images no other pin needs. A proposed
update leaves the installed image intact. Cache failures leave the workspace
usable. Images never replace artifact verification or permission checks.

### Game controls

The napplet menu offers a Game controls switch below Pin to Home. Each identity
remembers the enabled games by source, publisher and app identifier in its
workspace snapshot. Missing preferences default to off. Changing the switch
updates the running game immediately. The preference survives closing the game,
reopening it and accepting a new revision of the same publication.

The runtime suppresses text selection and touch callouts on HTML buttons, button
inputs and elements with a button role. It disables browser double-tap zoom on
these controls while respecting the game's explicit touch-action styles.
Custom unmarked controls need markup from the game author.

### Landscape navigation

A focused napplet uses the landscape viewport. Swipe inward from either side to reveal **All napplets** on that side. Tap it to open the overview. Select the card to resume the napplet. The button hides after four seconds, or the Android accessibility timeout if longer. With VoiceOver or TalkBack active, the button has its own space above the napplet. Android Back also opens the overview after dismissing any open keyboard or shell surface.

### Follow-up

- Manual reordering of Home shortcuts.

### Recovering a stopped renderer

A renderer can exit even while the shell remains open. Android can report a
crash or termination. iOS reports a terminated web content process. Each affected
card discards its dead view and retires the old binding. Only a native exit for
a previously ready generation qualifies for automatic recovery. The shell waits
for the foreground and an unobstructed, selected card, then opens the same
revision through normal admission. It never replays an interrupted approval,
signature or publication. In-memory changes that the napplet did not save can
be lost.

An exit before readiness or within a minute of replacement readiness leaves
**Try again** available. Other host failures keep their existing error handling.
On Android, a loaded view fully covered by Home or another card stops drawing.
The overview and card transitions can show the live views again. Opt-in local
diagnostics record renderer exits separately from relay failures.

### Shell diagnostics

Open **Settings → Shell diagnostics** for a local view of the shell. While
this screen is open in the foreground it samples every five seconds and keeps
up to five minutes of shell memory and CPU readings in memory. **Refresh**
also reads the counters on demand. Closing the screen clears its graph data.
Backgrounding pauses sampling. The first reading after a gap has no CPU rate.
One busy core equals 100%, so a multithreaded process can exceed 100%.
The charts make no relay probes and cannot measure a separate renderer.

- Android reports the shell’s proportional set size (PSS). iOS reports the
  shell’s physical footprint. Neither includes a separate web content process.
  A missing reading appears as unavailable. View counts include only ready
  napplets. Home or another card can cover a ready view.
- Relay activity describes current Relay and Outbox streams. It counts each
  responding connection per subscription, including separate links to the same
  relay. A valid event or end of stored events counts as a reply. The latency
  is the latest time from opening to that first reply. Paused subscriptions
  still count. Closing a subscription retires its counters. One-off reads,
  publishing and signer traffic are outside this view.
- The last 12 renderer events are held in memory for the current shell
  process. Each affected card records its own exit and recovery, so a shared
  process failure can produce more than one entry. No napplet names, account
  identifiers, relay addresses or message contents are stored here.

### Reclaiming background views

Hypergolic keeps up to eight native WebViews loaded. Opening a ninth releases one
background view. The card keeps its position, instance ID and exact signed
revision, and returning to it opens the verified version again. The rule is the
same for every napplet. The shell takes the first group that has a view it can
release, and the least recently focused view in that group.

| Order | Background view | What the user sees on return |
| --- | --- | --- |
| 1 | No guest is running, because it stopped or never opened | The napplet opens |
| 2 | The guest saved a checkpoint | **Restoring draft…**, then the draft |
| 3 | The guest says it has no unsaved work | A notice that the napplet was reloaded |
| 4 | The guest cannot say whether its work is saved | The same notice, with a warning that unsaved changes may have been lost |

These views always stay loaded:

- the selected card, including while Home or All napplets covers it
- a guest that says it has unsaved work
- a guest with checkpoint support whose latest checkpoint is not confirmed
- a card with a pending approval, upload, native reply or incoming delivery, or an
  uncertain publication or upload outcome
- the card that owns the audio player
- a card that has not answered yet

The shell asks with the [optional close check](close-check.md#background-checks) each
time the user moves between cards, so answers are ready before the room is needed.
While the selected card waits for room, the shell asks again every six seconds.
An answer counts only for the document that gave it. Focus, a new delivery, an
account change or leaving the app makes it out of date.

On a system memory warning, the shell releases every view in the first three
groups. If there are none, it releases one view from the fourth. When every view
must stay, opening a new published link offers **All napplets** immediately, and a
card opened any other way explains why it is waiting. It loads as soon as a view
can be released. An already loaded target remains available through the ordinary
launch review.

### Checkpoints

A fresh guest request, an incoming delivery or renewed focus invalidates the
native checkpoint. The first supported guest is Workspace Journal at signed event
`54ae23083f1dccfaecf88e0df7281d6c9f1502dc31f288c127379169a36f53e2`.
Its new-entry editor saves the unfinished title, body, links, active field and
selection to private instance storage. **Save entry** stays under the user's
control. An edit to an existing entry, an active input-method composition or a
failed checkpoint keeps the editor in memory. Other releases follow the general
rule above.

The shell tracks which checkpoint belongs to a suspended card for the current
account session. Process termination and account switching end that association.
Use **Save entry** for journal entries you want to keep across those transitions.

On iPhone, the checkpoint can also remember that the user was typing when they
left Journal. This flag stays in memory. While a native permission sheet is
open, the sheet owns keyboard input. When it closes, Journal can resume typing
at the saved selection, as in [any napplet](architecture.md). Choosing **Done** before leaving keeps the keyboard
dismissed on return.

To check this on a phone, leave the caret in the middle of an unfinished entry,
go to Home while the keyboard is open, and open enough cards to reclaim
Journal's view. Return to the original card, dismiss any pending permission
sheet, and type a character without tapping the editor. Check that it appears
at the original caret. Repeat after choosing **Done** before leaving and check
that the text and caret survive with the keyboard dismissed.
