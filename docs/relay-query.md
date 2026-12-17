# Relay query

The selected historical-read profile now runs through genuine SDK → Kehto → native
capability lease → app-owned native WSS → validated reply. The normal application
uses the current trusted Network settings. Feed Lab is an unsigned, reviewed
embedded fixture; it requests `relay` and has optional theme access.

## Selected-account follow lists

Identity, Common and Outbox can request a larger stored event for one exact
kind 3 filter with only the selected account as author and an optional limit.
The shell chooses this profile and requests the latest version from each relay.
It verifies all returned rows and retains a single newest event across peers.
A same-time conflict blocks a Common replacement. Streams, Raw Relay and mixed
queries keep their standard budgets. See [Common bounds](common-social.md#operations-and-bounds).

## Scheduling public reads

Both native owners limit one-shot reads to four concurrent operations. The shell
keeps one place available for a publication open. Pending opens run before
ordinary reads. At most one low-priority read runs at a time. Optional directory
enrichment uses that priority. A future automatic update sweep should use the
background publication source and submit one pin at a time. Manual checks stay
interactive. Streaming, publishing and signing use their own owners.

Each operation retains its own grant, route, timer and cancellation. Waiting
counts against the original deadline. Backgrounding, a path transition or a
saved relay settings change invalidates queued reads. Starting a new request
requires a fresh route and ticket. No event or connection is shared by the queue.

Public napplet queries start the three default peers together when capacity is
available. The first complete response never cuts off another peer. The shell
still selects the newest matching events across completed responses. Opt-in
local diagnostics record elapsed time from query admission through the broker
result, including queue waits. They omit request IDs, filters, events and routes.

Run `pnpm run test:query` to exercise two feeds and a launch with zero, one, 16
and 64 simulated pin checks. For an isolated comparison of two sequential
public reads, run `node --experimental-strip-types tests/relay/published-read-reuse-benchmark.mjs`.
It starts a local TLS server and alternates fresh and reused sockets. The
reported elapsed time includes signed event verification. Stream bytes exclude
TLS record overhead. Peak resident memory covers the whole test process. Both
mobile transports still use fresh sockets. Measure a complete mobile open,
energy, memory, stale sessions and permission isolation before enabling reuse.

## Selected contracts and limits

The owning [NAP-RELAY draft](https://github.com/napplet/naps/blob/9f30b3505335a52c574ff570576687d6467021ff/naps/NAP-RELAY.md)
remains selected at PR 2 revision `9f30b3505335a52c574ff570576687d6467021ff`.
[NIP-01](https://github.com/nostr-protocol/nips/blob/0046368a747c5c25ae2bec28bae0e537744c8f10/01.md)
was checked at `0046368a747c5c25ae2bec28bae0e537744c8f10` on 30 September 2026.
Successful replies contain `{type:"relay.query.result",id,events:[{event}]}`;
failures contain the same type/id and `error`, with `events` absent. A complete,
valid EOSE response with no events is successful empty retrieval. Connection or
validation failure is never represented as an empty successful result.

A verified published app can query kind 4 with a reviewed Relay grant, a
private message port and separate recipient approval. Every filter in such a
request selects kind 4 and is constrained to the selected account as the sole
recipient. The results place plaintext in `events[].event.content`. The shell
verifies and retains the signed ciphertext internally. Ordinary queries
omit encrypted events and decline explicit seal or gift-wrap filters.
[Encrypted Relay messages](relay-subscriptions.md#encrypted-relay-messages)

| Boundary | Selected limit/behavior |
| --- | --- |
| Filters | 1–4; ids/authors/kinds/since/until/limit and single-letter tag filters |
| Filter values | 1–64 entries per list, up to 1 KiB per string. Exact lowercase hex64 for ids/authors/#e/#p |
| Request | 16 KiB. Filters without an explicit limit receive an equal share of the 32-event budget, rounded down. Explicit limits above 32 are capped at 32. |
| Events | 32 raw events/relay and 32 unique aggregate events; 64 KiB per serialized event, including escaped content and tags. 512 KiB aggregate event bytes |
| Transport | Up to 16 selected public WSS Network relays, up to three at a time for ordinary public queries through the shared queue, otherwise up to two. Bounded peer deadlines, 64 frames/relay |
| Lifetime | One 15-second total deadline; two concurrent queries per service and per broker |
| Selection | Filter conditions AND; filters OR; newest timestamp first, then ascending id; per-filter limits |
| Validation | Fresh NIP-01 fields, independent event hash and signature, filter match; no verification-cache trust |

Incoming tag rows are bounded by the remaining serialized-event byte budget:
each row needs at least two brackets and a separator, except the first separator.
The validator still limits each tag to 64 string fields and accounts for JSON
escaping and UTF-8 bytes. Signed contact lists with more than 256 tags can fit
this read profile. Signing, trusted event review and Mesh retain their separate
bounds and authority requirements.

Unknown extensions, empty lists, partial hex prefixes, invalid timestamps and
caller-selected relay/identity fields are denied. The selected bounded profile
can therefore reject requests that a broader implementation accepts. Result
limits fail explicitly instead of silently truncating the aggregate.

A query snapshots trusted destinations at admission. At least one complete valid
relay response is required. An individual relay failure is tolerated when another
completes; results are best effort, and neither EOSE nor success proves complete
history across unavailable relays. A total timeout fails the query even if an
earlier relay succeeded. There is no cache, sidecar augmentation or NIP-65 routing.

## Ownership and compatibility

The existing native request registry binds the caller to its immutable session,
generation, identity epoch, publisher, app, version, instance and granted domains.
The broker rechecks native lease and owner validity before dispatch and delivery.
Revocation aborts in-flight reads; native background/expiry is checked while work
is pending, before React Native lifecycle callbacks necessarily arrive. Final
native delivery independently checks the same generation. Reads never acquire a
signing approval or a scoped storage binding.

## Compatibility

The relay domain covers only selected operations. [Subscriptions](relay-subscriptions.md), individually reviewed publication and [Outbox routing](outbox-routing.md) have their own lifetime/permission policies. Query authority does not imply encrypted publication or automatic AUTH. Current tolerant admission reports unavailable groups without granting their operations; see [NAP support](nap-support.md). Optional AUTH announcements are discarded under the selected [read policy](relay-subscriptions.md#optional-auth-announcements); required authentication stays denied.

## Testing

Final Android/iOS acceptance remains open. See [testing](testing.md) for the unified requirement matrix, current quality gate, evidence limits and full standalone campaign.

Run `pnpm run test:query` and the [native Feed query guide](../tests/native/feed-query/README.md). Compare signed known events, empty EOSE, invalid signatures/filter mismatch, missing EOSE, frame/event floods, timeout and revoked owners. Diagnostic frame doubles, standalone transport/TLS proofs, actual SDK native reads and ordinary protected/published journeys are separate evidence.
