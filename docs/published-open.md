# Opening published napplets from a catalog

Discover and other napplets with Link access use NAP-LINK to open a named kind-35129 publication. The caller passes its Nostr address. The shell resolves the address and reviews the signed revision it actually found. See the [link contract](external-links.md) for URL handling, result codes and limits.

## Supported publication kinds

| Publication | Open from Settings | Find in Discover | Open through NAP-LINK |
| --- | --- | --- | --- |
| Named (35129) | Yes, by address | Yes | Yes, by address |
| Snapshot (5129) | Yes, by event link | No | No |
| Root (15129) | Yes, by publisher root address | No | No |

The [pinned NIP-5D draft](https://github.com/dskvr/nips/blob/c56ab13d448b9995db58885813e9901569a96218/5D.md) defines all three kinds. A root belongs to a publisher and has no named identifier.

Settings accepts a kind-15129 `naddr` with an empty identifier. The shell queries for the publisher’s root, verifies its signature and signed HTML hash, and presents the exact event for review. The saved pin reopens that event. Checking for an update compares another signed revision at the same root address. Access and storage are scoped to the selected account and publisher’s root, separately from named releases and snapshots.

## Review and launch

1. The shell checks the caller’s Link access, focused workspace session and selected account. It admits one launch at a time. Before contacting relays, it checks whether the named target can use a live view and, for a new target, whether there is room for another card.
2. The loader queries the owner’s selected Lookup relays. For a caller with Relay access, it also queries the selected Network relays. It verifies the publisher, identifier and signature, and rejects conflicting revisions at the newest eligible timestamp. It then looks for the exact signed event and HTML hash in a held artifact or the selected account’s verified cache. A cache miss downloads from the signed mirrors. Concurrent opens of that same revision can share the body read while each keeps its own review and cancellation.
3. Native review shows the requesting napplet, the verified target and publisher, and the required and optional capabilities. Technical details include the event ID and hashes. Approval authorizes the reviewed artifact. Settings uses the same first-open review.
4. The shell rechecks capacity after approval and at commit. It focuses a matching mounted napplet or stages the approved artifact and opens it in the workspace. When capacity prevents an open, the shell explains how to free room and returns the ordinary policy denial to the caller. A different saved revision goes through the normal update flow. Closing the caller, losing focus before commit or changing identity can cancel the request.

An unpinned named lookup uses at most four relay operations within one ten-second deadline. The scheduler can release a slow slot while first attempts are still queued. Once every eligible relay has started, active reads can use the remaining time. If there is no authenticated match, an incomplete peer can retry once after first attempts have started. A matching reply still waits for other in-flight peers within the deadline so a newer publication or a signed conflict can surface. An incomplete empty lookup reports an unavailable search. An exact saved pin can finish as soon as its authorized event verifies.

The shell distinguishes an incomplete relay lookup from a completed search
with no matching publication. A published file that cannot be downloaded or
verified has its own message. The saved card names the stage that failed
when it can establish it, including interrupted review, staging and startup.
Retrying a saved card asks for its exact revision again. A replaceable card
can also check for a different release through the update review.

The controlled lookup tests vary peer count, response delay and coverage. Including an authorised relay with a unique publication can improve coverage at the same request count. Adding a slow replica can increase completion time without adding coverage. The localhost comparison in `tests/relay/published-read-reuse-benchmark.mjs` measures two fresh connections against sequential reads over one TLS WebSocket. It checks late subscription frames and server closure separately from timing. Use physical Android and iPhone runs to evaluate native connection reuse and energy.

Use the open napplet’s workspace menu to pin it to Home. Shortcuts belong to the selected account. See [workspace storage](workspace-storage.md).

## Guest transport

Bundled guests and modern published releases start with the [NIP-5D port handoff](https://github.com/dskvr/nips/blob/c56ab13d448b9995db58885813e9901569a96218/5D.md#transport). Its injected bootstrap creates the channel before publisher scripts run. The shell accepts the port from the registered frame, binds the verified publication and grants, and answers requests there. The guest can ask for its theme before requesting Shell environment details. A granted Mesh service uses the same connection and keeps its native source checks. The two reviewed read-only releases use their port for public reads and images. The reviewed Workspace Journal release uses its private connection to save and restore an unfinished entry. Its text and cursor stay in instance storage. Other older-format releases retain their previous transport. [Migration issue](https://github.com/nostrocket/hypergolic/issues/98).

When the private connection closes, the shell retires the guest. WebViews without a port-close event check the connection every ten seconds while visible. A missed reply on the next check ends the session. The shell starts a fresh check after visibility changes or a prolonged timer delay. A later window message from a modern published guest or from bundled Discover or Support ends its session. The shell accepts one compatibility reply when it has just asked that guest about unsaved work. The reply must match the pending question and arrive before the deadline. The two reviewed readers end their sessions on any later guest window message.

## Opening an older named release

A release that signs a file listing can still open through legacy compatibility. The shell verifies its signature and HTML hash, identifies the older format in the launch review, and asks before opening it from an address. A saved capability grant alone cannot approve that choice. Reopening an exact saved pin can reuse its existing grant. A manual update identifies the older format in the version review. Automatic catalog refresh keeps the current release when an update would require legacy compatibility.

## Opening a snapshot from Settings

Settings also accepts a lowercase NIP-19 `nevent` link for a kind-5129 snapshot. The shell queries the configured Lookup relays and verifies the exact signed event, including any publisher or kind supplied in the link. The snapshot’s signed hash and capabilities govern verification and access. Snapshots retain separate grants and data and reopen by exact event ID.

### Timing a named link

When the source napplet has diagnostic recording enabled, a named link adds
one local entry with elapsed times for admission, publication resolution,
review, preparation and startup as each stage is reached. Resolution includes
retrieval and verification. Review time is separate from startup. The entry
contains no address, publication identifier, relay, account or raw exception.
A website handoff and an exact Home reopen follow separate paths.

### Reopening a saved publication

Opening a named address still resolves it against the selected relays. Once its
exact signed body has been verified from the selected account’s disk cache, the
same verified body goes straight to consent and staging. The shell skips writing
the identical blob again. This only applies to a body verified in the current
account and epoch. Opening a saved pin uses its exact event directly from disk
when available, including offline. Disk reads still check the signed manifest,
body hash and HTML format. A miss or corrupt entry can use the signed mirrors.

With session diagnostics enabled, opening a saved pin records verification and
staging time, time in consent when required, and time to the native host readiness
callback. The callback records host startup. It does not measure the first
paint, completion of guest content loading or readiness of a guest action.
