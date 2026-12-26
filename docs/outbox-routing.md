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

Before trusted review, freeze the exact unsigned primary template and the full unique union of own write, explicitly requested inbox read and explicit relay destinations. Bounds are 64 authors and 16 unique relay destinations; required fanout is never silently truncated. No automatic p-tag recipient inference is selected. `toOutbox: false` skips own write relay discovery. Explicit relays and required inbox destinations still apply.

Each new primary event needs exact approval. The native owner binds reviewed event/hash/identity/source/targets, freezes the signed primary bytes once, consumes each approved destination once and checks revocation at final emission. Fanout uses at most four concurrent connections and a shared 15-second deadline. The complete signed EVENT frame must fit 8192 bytes, including UTF-8, escaping and signature overhead.

A publish request sends only the reviewed signed event. The shell uses verified kind 10002 relay lists to resolve routes.

On a development build, use a disposable identity with a signed relay list and a controlled write relay. In Feed Lab, prepare a draft under **Publish your draft through Outbox**. Inspect the reviewed event and each destination. Decline to finish without dispatch. Repeat with `{"toOutbox":false,"relays":["wss://YOUR-CONTROLLED-RELAY"]}` to review an explicit destination. The separate Approval Lab exercises the ordinary Relay publication review.

Primary success requires every required inbox relay to accept. Without required inboxes, at least one ACK is needed. An unrelated ACK cannot compensate for a rejected, unknown or cancelled required inbox. Trusted review distinguishes accepted, rejected, unknown and cancelled-before-send. An ACK confirms relay acceptance. An unconfirmed result can include the optional standard `eventId` once the shell has verified the signed event.

Read/stream connections stay live across loaded foreground switches. Background closes them and foreground refreshes routing before reconnecting. Close, update and identity changes revoke old authority. Publication uses the focused approval lifecycle; switching invalidates approved publication. Upload's separate permission to continue across switches does not extend to publication. Pending reviews are distinct: background pauses them until explicit native resume, retaining the unchanged reviewed event within the bounded pending lifetime.


## Acknowledgement and transport boundary

A receipt is one complete JSON relay array with exact event ID, Boolean and reason. Reject trailing/concatenated input, raw NUL, invalid JSON grammar and non-JSON platform-parser extensions before graph allocation. Preserve the first exact ACK even if a later reply contradicts it. Android checks grammar before its platform parser; decoded values still undergo event correlation, type/field-count, reason and depth limits. The envelope is at most 2 MiB/depth 12; ACK reasons are at most 4096 UTF-8 bytes. Invalid post-send replies leave the outcome unknown. The syntax basis is [RFC 8259](https://www.rfc-editor.org/rfc/rfc8259).

WSS upgrade permits repeated unconsumed metadata after syntax/size checks; critical upgrade fields remain singletons. DNS/TLS, nonce, framing, forbidden-header and native ownership checks remain mandatory. This follows [RFC 9110 field lines](https://httpwg.org/specs/rfc9110.html#field.lines), [Server-Timing](https://www.w3.org/TR/server-timing/) and [RFC 6455 section 11.3.3](https://www.rfc-editor.org/rfc/rfc6455#section-11.3.3). See [published transport](published-network.md).

## Published admission

Declaration sets containing Outbox use a revised support identity that also reflects other capabilities declared in that set. A fresh open or update requires renewed review before adding independent Outbox authority. An exact old grant that already included Relay can be reused if all effective access is unchanged. An exact saved pin can reopen under its earlier grant. It retains Outbox only when that grant also included Relay. Declining renewal preserves the prior grant and pin. Exact operation-specific native review remains mandatory. Injected URL authority parameters, stale source or generation, and wrong publisher, app, version or account epoch fail closed.

Local and selected external methods use the same exact approval binding; [external signing](external-signing.md) defines method choice, explicit Resume, cancellation and uncertain outcomes. Production protected iOS identity is unavailable on Simulator; never substitute a fixture signer and call that production proof.

## Internal delivery journal

A verified published napplet uses the standard `outbox.publish(event, options)`
request. With a current reviewed Outbox grant and journal support, the shell
reviews retry alongside the event and its destinations. This applies to public
relay destinations. Earlier grants keep their original delivery behavior.

The shell commits the exact signed event, reviewed destinations and required
inboxes before sending. If the commit fails, the initial send is blocked.
When an acknowledgement is missing, the shell can resend the same event to an
eligible destination that has yet to confirm. A definite rejection ends retry
for that destination. The worker never asks the signer to sign again.

Recovery resumes while Hypergolic is in the foreground with the same account,
verified app version and grant. The journal allows up to six total attempts
over 24 hours. A grant change cancels the app’s pending entries across versions.
Completed entries become eligible for routine removal after seven days. A full
journal can reclaim a completed entry to admit a new event.

Guests receive the standard publish result with optional signed event, event ID
and per-relay booleans. An acknowledged public copy alone cannot confirm a
required inbox. A lost initial acknowledgement can leave the guest’s delivery
status uncertain while the shell continues its internal retry.

For a public reply, Activity remembers the recipient's write plan obtained
through `outbox.resolveRelays` before publication. On reopen or reconnect it
checks that plan again and calls standard `outbox.getEvent` with the original
signed ID, the account's public key as author and the same inbox relay hints.

Hypergolic still queries the approved routes and verifies the signed event.
For a self-authored kind 1 or 1111 read with those options, it includes the
requested relay hints only when each relay actually returned that event, the
read completed and the initiating guest's journal confirms every required
inbox. A unique entry must match the current user, publisher, app identifier,
version, vault, grant and exact inbox set. Neither a public echo from another
relay nor a write acknowledgement alone can supply missing read evidence.

Activity checks the reply ID, author, kind, timestamp, content, tags and every
inbox before retiring the matching draft. Missing or changed plans, absent
sources and incomplete reads leave it locked. Relay hints are advisory across
shells. The pinned protocol provides no portable final delivery callback and
this approach assumes a shell that reports actual verified sources. No API
or additional guest global is introduced.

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
requires one group identifier. This persistent approval excludes the open Nearby channel, direct peers,
public relays and all other event shapes. Revoke a
grant under Settings → Napplet access → Private conversations. Deleting the
account or its local key clears that account’s grants.

This is shell signing policy over ordinary [NAP-Neighbor](https://github.com/napplet/naps/blob/e17ceb62a74f6bbbc29b80cce014ddaee9fb9b6b/naps/NAP-NEIGHBOR.md)
and Outbox requests.

## Temporary approval for one direct connection

A focused published napplet with Neighbor access can start Bluetooth discovery
from the trusted Nearby button. If Nearby is off the user must enable it.
A live connection needs matching codes and a verified route. Pairing alone
does not approve any messages. A simultaneous subscription replay and history
query may share an identical in-flight peer read within one document. Each
consumer still checks its own deadline, permissions and current route.

On the first eligible Outbox send the native local signer offers **Allow this
session**, **Approve once** or **Decline**. Session approval includes that
first send. It covers up to 120 kind 1 messages of 1–4096 UTF-8 bytes on
one exact topic (a single two-element `t` tag with 1–64 ASCII letters,
digits, dots, underscores or hyphens). Any text on that topic can be signed.
The peer can save or share it. Per-signature authentication and external
signers retain their own review flows.

The destination must be a single explicit, verified direct peer with the
sender's own outbox disabled and no inbox or additional relay. A group
containing one peer is still a group. The native permit binds the account,
signing method and revision, publisher, napplet, version, document, grants,
route and live link. It exists only in memory. Session-approved successes
return the event ID and per-route acknowledgement. The signed event stays
out of that guest receipt. An interrupted send can have an unknown outcome.

**Stop signing** leaves the link open. **End link** also disconnects.
Leaving the napplet, backgrounding, losing the route or changing the account,
document or permissions ends the approval. A fresh connection needs fresh
consent. No new Neighbor or Outbox fields are required.
