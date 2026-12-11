# Outbox routing

Implementation through Outbox is complete; final CAP-12/CAP-14 acceptance remains open.

## Selected contract and policy

[NAP-OUTBOX PR32](https://github.com/napplet/naps/blob/8865f73d52a4864afee145f28d26520476273927/naps/NAP-OUTBOX.md) is pinned to `8865f73d52a4864afee145f28d26520476273927`; [NIP-65](https://github.com/nostr-protocol/nips/blob/0046368a747c5c25ae2bec28bae0e537744c8f10/65.md)/NIP-01 to `0046368a747c5c25ae2bec28bae0e537744c8f10`. This is a selected draft profile, not full stable-domain conformance.

Original SDK getEvent/query/resolveRelays/subscribe/close/publish use the trusted native host. The Outbox grant covers this API. The draft’s Relay dependency supplies the wire type for event results. Raw Relay operations require a separate Relay grant. Lookup relays discover verified signed kind10002 lists; data reads use author write relays and required recipient publication uses inbox read relays. Replacement winners follow NIP-01, including lowest lexical ID for equal timestamps. Signature/filter checks apply to stored and network data. Private/local/insecure destinations remain denied by the existing native DNS/TLS/public-WSS policy.

The identity-specific persistent list cache is fresh for 24 hours after a successful verified lookup. Reads may retain verified stale data for up to seven days while refreshing. Missing/failed discovery and authorless reads use bounded Network fallback and validated hints. An authorless query that reaches matching EOSE at every selected relay can complete within that selected scope. A fresh complete lookup or fresh negative cache with no NIP-65 list can use configured fallback without being marked incomplete solely for that absence. The plan retains `source: fallback` and `missingAuthors`; completion describes the selected fallback scope, not global event absence. Unresolved or incomplete metadata, stale or invalid lists, explicit signed lists without write routes, omitted author routes, failed peers and host truncation still report incomplete results. Write diagnostics and required publication routing are unchanged. One-shot queries default to 200 events and cap larger requests at 200. Subscription backfill still defaults to and caps at 32. A one-shot query that fills the event cap when the caller requested more reports a potentially incomplete result. Publication refreshes expired metadata before review and refuses stale required routing. Missing own usable metadata permits labelled Network fallback; missing required inbox metadata blocks before review/signing.

One-shot Outbox queries accept up to 32 NIP-01 filters within the existing native
8 KiB REQ and result limits. Live Outbox subscriptions accept up to five filters in
one REQ per selected relay. Raw Relay queries and subscriptions accept up to four filters. A wide Outbox query keeps each filter's own limit and uses
one REQ per selected data relay. Its batched author-list discovery uses at most
half the remaining time inside the same 15-second total deadline. Missing batch
results are not cached as absent. When the complete signed read relay union
would exceed 16 destinations, configured Network relays and validated hints
leave room for whole author relay sets that fit. Omitted author routes make the
result incomplete. Verified NIP-65 metadata retains up to 64 unique normalized
relays and their signed roles. If an author's applicable write set alone
exceeds 16, Outbox query and getEvent preserve hints, whole author sets and
existing fallback routes first. Remaining slots prefer signed matches in
configured Network order, then the signed relay order. The result is incomplete
and the plan records authors whose routes were omitted, including when no
events were found. Live subscriptions, relay resolution, Common and publication
still require their applicable route sets to fit the existing destination cap.
Packs with more than 32 per-member filters still exceed
this profile. A single-author one-shot read budgets up to half of its remaining
deadline for route discovery and leaves the original remainder for data. A slow
Lookup peer can leave the verified author metadata incomplete. The shell uses any verified route already
found or the existing Network fallback. A timeout does not cache an absent list.
One-shot reads share two native data-peer slots across callers. Two selected
peers can overlap, and the FIFO queue promotes the oldest waiter when a native
promise settles. A cancelled call keeps its slot until native settlement. Each
nonlast peer gets at most half the remaining total deadline, and the last peer
gets the remaining time, capped at ten seconds. Verified rows from finished
peers survive expiry with incomplete coverage. Relay hints follow the original
plan order even when peers finish out of order.

One-shot reads and subscription route planning share two admitted app work
slots. A FIFO queue holds at most eight waiting operations across that service;
this accommodates small accepted startup bursts without raising active work,
per-session broker limits or native connection limits. Queue overflow retains
the canonical `relay timeout` result. The original request deadline starts
before waiting, including the subscription's remaining planning budget. Exact
caller authority, cancellation and absolute expiry are checked at promotion
and immediately before work. Close/background cancels queued subscription
revisions; returning creates fresh planning work rather than reviving them.
A cancelled caller returns promptly, but its admitted app work retains its
slot until that work settles. Nested resolvers can settle cancellation before a
raw native carrier finishes unwinding; native owners still govern actual
connection reservations. The app work count is not a socket-count guarantee.
This admission stage neither retries nor replays a request.

Only an active native claim for an exact Outbox query or getEvent can use
the one-shot transport budget of 200 events and 256 text frames per relay.
Signed result events remain limited to 512 KiB, with a 2 MiB ceiling on
native response bytes per relay. Structured reads select each filter's newest
matching events, including deterministic timestamp/ID ties, before applying
aggregate event and byte budgets. Discarding rows outside the requested filter
limits does not itself make those selected results incomplete. Required output
that exceeds a host budget, failed or invalid peer batches, and deadlines still
remain incomplete or fail as appropriate. Ranked search retains the selected
peer's order.
Advisory relay hints use a separate 256 KiB
budget. Excess hints are omitted so they cannot crowd out signed events. It uses the existing shared native connection
slots and deadlines. Raw Relay, catalog reads, author-list discovery
and live subscriptions retain their existing budgets.

One-shot Outbox also accepts a [NIP-50 search filter](https://github.com/nostr-protocol/nips/blob/0046368a747c5c25ae2bec28bae0e537744c8f10/50.md)
with one nonblank search string of up to 1 KiB and one explicit policy-allowed
WSS relay hint. The shell sends the term only to that relay. It preserves that
relay's relevance order and keeps the leading results within the existing REQ,
event, byte and deadline limits. It verifies signatures, event hashes and all
structured filter conditions independently. Text relevance is supplied by the
relay, and callers should choose a relay with advertised NIP-50 support.
The existing 16-destination route union is checked before narrowing to the
nominated relay. With 16 configured Network relays, use one of them as the
search hint. A distinct seventeenth relay fails before dispatch.
Raw Relay and subscriptions use structured filters only.

## Review, publication and receipts

Before trusted review, freeze the exact unsigned primary template and the full unique union of own write, explicitly requested inbox read and explicit relay destinations. Bounds are 64 authors and 16 unique relay destinations; required fanout is never silently truncated. No automatic p-tag recipient inference is selected. toOutbox:false skips own discovery and own-list redistribution while explicit and required inbox destinations still apply.

Each new primary event needs exact approval. The native owner binds reviewed event/hash/identity/source/targets, freezes the signed primary bytes once, consumes each approved destination once and checks revocation at final emission. Fanout uses at most four concurrent connections and a shared 15-second deadline. The complete signed EVENT frame must fit 8192 bytes, including UTF-8, escaping and signature overhead.

A publish request sends only the reviewed signed event. The shell uses verified kind 10002 relay lists to resolve routes.

On a development build, use a disposable identity with a signed relay list and a controlled write relay. In Feed Lab, prepare a draft under **Publish your draft through Outbox**. Inspect the review for the primary event, the existing signed list and each destination. Decline to finish without dispatch. Repeat with `{"toOutbox":false,"relays":["wss://YOUR-CONTROLLED-RELAY"]}` to review an explicit destination without own-list redistribution. Approval Lab exercises the ordinary Relay publication review for a single unsigned template. The per-relay acknowledgements and separate list outcome belong to the Outbox review in the shell.

Primary success requires every required inbox relay to accept; without required inboxes, at least one primary ACK is needed. An unrelated ACK cannot compensate for a rejected, unknown or cancelled required inbox. The existing-list receipt group has independent outcomes and cannot reverse primary acceptance. Native trusted UI distinguishes accepted, rejected, unknown and cancelled-before-send. ACK means relay acceptance, not recipient consumption. Original SDK failures retain their selected canonical error shape. No automatic retry occurs; a retry requires a new review.

Read/stream connections stay live across loaded foreground switches. Background closes them and foreground refreshes routing before reconnecting. Close, update and identity changes revoke old authority. Publication uses the focused approval lifecycle; switching invalidates approved publication. Upload's separate permission to continue across switches does not extend to publication. Pending reviews are distinct: background pauses them until explicit native resume, retaining the unchanged reviewed event within the bounded pending lifetime.


## Acknowledgement and transport boundary

A receipt is one complete JSON relay array with exact event ID, Boolean and reason. Reject trailing/concatenated input, raw NUL, invalid JSON grammar and non-JSON platform-parser extensions before graph allocation. Preserve the first exact ACK even if a later reply contradicts it. Android checks grammar before its platform parser; decoded values still undergo event correlation, type/field-count, reason and depth limits. The envelope is at most 2 MiB/depth 12; ACK reasons are at most 4096 UTF-8 bytes. Invalid post-send replies leave the outcome unknown. The syntax basis is [RFC 8259](https://www.rfc-editor.org/rfc/rfc8259).

WSS upgrade permits repeated unconsumed metadata after syntax/size checks; critical upgrade fields remain singletons. DNS/TLS, nonce, framing, forbidden-header and native ownership checks remain mandatory. This follows [RFC 9110 field lines](https://httpwg.org/specs/rfc9110.html#field.lines), [Server-Timing](https://www.w3.org/TR/server-timing/) and [RFC 6455 section 11.3.3](https://www.rfc-editor.org/rfc/rfc6455#section-11.3.3). See [published transport](published-network.md).

## Published admission

Declaration sets containing Outbox use a revised support identity that also reflects other capabilities declared in that set. A fresh open or update requires renewed review before adding independent Outbox authority. An exact old grant that already included Relay can be reused if all effective access is unchanged. An exact saved pin can reopen under its earlier grant. It retains Outbox only when that grant also included Relay. Declining renewal preserves the prior grant and pin. Exact operation-specific native review remains mandatory. Injected URL authority parameters, stale source/generation and wrong publisher/app/version/account epoch fail closed. Existing signed-list redistribution remains the documented draft extension.

Local and selected external methods use the same exact approval binding; [external signing](external-signing.md) defines method choice, explicit Resume, cancellation and uncertain outcomes. Production protected iOS identity is unavailable on Simulator; never substitute a fixture signer and call that production proof.

## Durable delivery for reviewed Outbox events

A verified napplet on the private message port can pass a stable
`deliveryId` in the normal `outbox.publish(event, options)` call. Generate
and save the ID before submitting the draft. Use 16–96 ASCII letters, digits,
underscores or hyphens. The ID and exact event template and destination options
identify one submission for this account, publisher and app. A repeated ID
returns a conflict when the submission differs, or an already-recorded result
if the host has the original. The original request's routing and review still
apply.

The shell injects `window.hypergolicOutboxDelivery` with `version: 1`,
`status(deliveryId)` and `cancel(deliveryId)`. They use the correlated
`outbox.deliveryStatus` and `outbox.cancelDelivery` wires. Each request
has `id` and `deliveryId`; each result has the original `id`,
`result` or `error`. A recorded result contains
`profile: "hypergolic.outbox-delivery/1"`, `deliveryId`, `eventId`,
`state` and per-relay `relays`. Status returns null for an unknown ID.
Cancel can return a cancelled result without an event ID if it stopped
an approval before signing.

- `pending` indicates delivery is still unconfirmed and the shell may retry.
- `delivered` requires an affirmative acknowledgement and acceptance by
  every required inbox. Optional destinations may still have pending retries.
- `rejected` records a failed required inbox or final rejection.
- `unconfirmed` indicates the shell could not establish delivery within its budget.
- `cancelled` ends retries. The returned relay outcomes retain prior acknowledgements.

Before the first send, the shell durably records the exact signed event,
reviewed destinations, required inboxes and account and app grant. Recovery
resends the same signed event only to its eligible targets. Retrying never
returns to the signer. Definitive rejections are terminal per destination.
The journal allows up to six total attempts over 24 hours while the app is
active. It resumes when the app reopens with the same authority. The oldest
records become eligible for removal after seven days. Revoking or replacing
the app grant cancels its pending deliveries, and the selected account and
vault revision are checked before each attempt. The journal is scoped to
public WSS routes for ordinary Outbox events. Coordinated App Data and
Neighbor addresses have their own policies.

Hypergolic exposes this profile as an additive extension to
[NAP-OUTBOX](https://github.com/napplet/naps/blob/8865f73d52a4864afee145f28d26520476273927/naps/NAP-OUTBOX.md).

## Testing

Final Android/iOS acceptance remains open. See [testing](testing.md) for the unified requirement matrix, current quality gate, evidence limits and full standalone campaign.

Run `pnpm run test:outbox`, `pnpm run typecheck`, original-SDK runtime tests and the [native Outbox runners](../tests/native/outbox/README.md) / [publication proofs](../tests/native/outbox/publication/README.md). Require ordinary app-UID/Expo/guest/protected-signer composition, exact independent frames and signer counters, all-required fanout and one-event enforcement, lifecycle/cache/race/faults and published parity on both hosts. Standalone shell-UID/pre-signed TLS proofs establish only their named primitives.

## Private conversation approval

A published napplet with Outbox and Neighbor access can ask the local signer to
remember a conversation when it publishes only to one invitation-only named
Neighbor room. The native signer offers a one-time approval and a persistent
grant on the same review. The grant follows the local account, publisher,
napplet identifier, verified version, room address and name, event kind and
exact ordered tags. A topic, nickname, version or room change requires fresh
review. Device authentication settings still apply.

Eligible events contain 1–4096 UTF-8 bytes of nonblank text. Kind 1 accepts
bounded topic tags and one optional printable ASCII display name. Kind 9 also
requires one group identifier. Automatic nearby, peer-only destinations, public
relays and all other event shapes retain their existing review path. Revoke a
grant under Settings → Napplet access → Private conversations. Deleting the
account or its local key clears that account’s grants.

This is shell signing policy over ordinary [NAP-Neighbor](https://github.com/napplet/naps/blob/7b81774ae8d0ab5c8dc66778d5fe0aae3b4005c3/naps/NAP-NEIGHBOR.md)
and Outbox requests.
