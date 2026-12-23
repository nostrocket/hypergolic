# Live relay subscriptions

The selected [NAP-RELAY draft](https://github.com/napplet/naps/blob/9f30b3505335a52c574ff570576687d6467021ff/naps/NAP-RELAY.md) profile uses PR #2 revision
`9f30b3505335a52c574ff570576687d6467021ff`. The injected
`window.napplet.relay` signals the granted domain. Each request still requires
its own operation policy and any applicable review. NIP-01 comparison uses
`0046368a747c5c25ae2bec28bae0e537744c8f10`. This is a selected draft contract,
not an interoperability claim across every SDK release or future draft.

The genuine SDK sends `relay.subscribe` with original `id`, caller `subId`,
filters and optional relay. Replies are canonical `relay.event` with
`result: {event}`, `relay.eose`, and terminal `relay.closed`; `relay.close`
preserves its original caller ID. There is no public subscribe/close result ACK.
EOSE completes stored history while later matching events continue.

The injected Kehto binding exposes `handle.onClosed(handler)` as a local extension
to the subscription handle. Register immediately after subscribing. The last
handler receives the optional reason once, after the matching `relay.closed`
detaches the listener. Calling `close()` locally cancels that handler. No callback
or extra field crosses the wire, and private replies stay on their original port.
Feed Lab uses this callback to restore Start after a terminal error.

Idle Android streams send a WebSocket ping after 45 seconds and allow 15 seconds for its pong. iOS enables TCP keepalive after 45 idle seconds and allows three probes five seconds apart. A detected disconnect enters the existing bounded retry policy. A zero-limit
filter starts matching live events only after its relay connection sends EOSE.
The coordinator supplies that phase privately to the runtime because other relays
may still be sending stored history. The runtime omits the phase from the guest
reply. Fresh seven-field hash/signature/filter checks run at both boundaries.
A repeat of an event already delivered on the same subscription is dropped after
its fields, filter and hash are checked, without verifying its signature again.
The hash covers every field except the signature. An altered copy fails that
check, and the repeat itself never reaches the napplet.
The public feed refuses explicit requests for encrypted kinds 4, 13 and 1059. On a broader subscription, it verifies and skips encrypted events and continues delivering public posts.

## Authority and bounds

Stream admission captures the native generation, public identity/epoch,
publisher, app, version, instance, grants, shared native sequence and actual
native recipient. Its one-use opaque lookup token stays app-only. Accepted stream
lifetime is independent of the ordinary 25-second pending native lease. Native
foreground/generation checks remain authoritative at the final renderer push;
JavaScript ownership checks add the runtime identity and workspace binding.
A close or revocation invalidates intent and delivery revisions before cancelling.

The process allows eight subscriptions and 64 session coordinators. A session can
hold three raw Relay streams, or two total streams when any stream uses Outbox.
Raw Relay uses the first two saved Network relays when the guest leaves the relay unspecified. Change their priority under Settings → Connections → Relays → Network. The native socket budget stays at 16 for the process. Filters retain the bounded core query
profile. A valid request for more stored events uses the existing limit of 32
per filter. Connections use fresh native UUIDs and host-created relay subscription
IDs; caller IDs cannot reopen closed intent. Trusted Network destinations are
snapshotted at admission; a scoped guest relay must already be trusted.

When the three raw slots are occupied, the runtime can hold up to three more
explicitly scoped raw starts for four seconds. Waiting starts hold no native
token and open no connection. A trusted terminal reply releases a slot, and
the runtime acknowledges it before dispatching the next waiting start. The
broker reports a policy denial only through its exact accepted native token.
Guest close, renderer teardown, or the original deadline removes the waiting
start. Unscoped and mixed Outbox streams keep their immediate quota behavior.

Serialized event size includes escaped content and tags and is bounded to 64 KiB.
The shared raw WSS frame ceiling is 66,560 bytes. Native frame delivery stays at one
unacknowledged frame per connection and renderer delivery to four messages/256
KiB per token. Native rolling wire bounds are 64 frames and 2 MiB per second.
The coordinator retains 1,024 recent verified event IDs. Transport failures allow
five retries. Each delay is randomized between half and all of its 1, 2, 4, 8 or
16 second ceiling. The retry budget resets after 30 seconds of live service
following EOSE. An immediate drop after EOSE still counts against the budget.
Changing the network preserves pending backoff and retries already spent.
Replanning Outbox retains those counters for peers still in the plan.
A replacement connection that never sends EOSE times out independently
even when other peers continue to deliver.
Renderer acknowledgements use
the shared native sequence and exact monotonic per-stream delivery number.
Feed Lab retains 32 displayed rows and an editable draft. It renders text safely.

Malformed, invalidly signed, mismatching or excessive input quarantines that
connection. A quarantined peer stays ineligible on resume. Other peers continue
delivering verified events. If every peer is quarantined, the logical stream
closes. Both mobile stream classifiers pass a bounded, matching
[NIP-01 CLOSED](https://github.com/nostr-protocol/nips/blob/0046368a747c5c25ae2bec28bae0e537744c8f10/01.md#from-relay-to-client-sending-events-and-notices)
to the coordinator. It excludes that peer for this subscription, even after a
path change. When a refusal ends the subscription, the shell reports an
authentication requirement, rate limit, invalid request or general refusal
without forwarding the remote explanation.
One-shot queries retain their own handling. Lower-level failures that never
reach the coordinator as a valid refusal can still consume transport retries.

All streams have a 15-second initial deadline (Outbox may select a shorter one).
At that deadline, pending peers stop. Aggregate EOSE requires an actual EOSE from
at least one peer; it indicates completion of available stored history, not full
relay coverage. Without any peer EOSE the stream closes with a timeout, even if
some verified events arrived. Offline waits suspend the active history
deadline. A network change preserves its unused time. A foreground return
after backgrounding allows a fresh initial deadline for a raw stream.
Terminal CLOSED is distinct from EOSE. An SDK or guest must handle termination
separately to clear its own loading state.

After a live feed exhausts its retries, the shell stops all socket work and
offers **Restart** for up to 30 seconds. Dismissal or expiry ends the stream
with the normal terminal message. The shell checks expiry again after a
background interval. Restart checks the current owner and destinations,
refreshes Outbox routes and keeps refused peers excluded. It cannot reopen a
closed subscription. Without a shell notice surface, exhaustion closes the
stream immediately.

## Confirmed lifecycle

Loaded feeds stay live across napplet focus changes. Native background/inactivity
revokes socket delivery and cancels connections before React Native callbacks;
loaded verified read views and logical intent remain while the process survives.
Native lifecycle revisions also handle a whole missed background and return
interval. Background alone does not send terminal `relay.closed`.

Android default-network callbacks and iOS path updates signal availability and
path changes. Each observer ignores stale revisions and checks the initial path
before resuming. While offline, the coordinator cancels sockets, pending retries
and Outbox route planning. A new foreground path staggers raw reconnects and
Outbox replanning by 50–299 ms. Multiple raw subscriptions also stagger on
foreground return. An existing longer retry delay takes precedence. A path signal alone cannot establish relay health. Only a verified
event or an actual EOSE marks a scoped relay connected.

Each reconnect gets a fresh connection ID. Raw reads intersect approved routes
with current settings. Outbox refreshes routing metadata before restoring its
plan on a path change or foreground return. The coordinator replays the original
bounded filters and deduplicates overlap by verified event ID. It never advances
a timestamp cursor past tied or delayed events. Each peer tracks a bounded
history count per filter. A post-EOSE outage starts a new bounded Outbox
history allowance shared across the plan. Pending history keeps its existing
allowance through interruptions.

The shell checks for the newest previously observed verified ID in each
filter's replay, breaking timestamp ties by lowest ID. A missing overlap,
a full window without an earlier ID, truncated history, a lost peer or an
interrupted live-only filter can leave gaps. The focused napplet then shows
a dismissible warning while eligible peers continue. The warning contains
no routes, event content or filter details. It adds no guest protocol fields.
Overlap is evidence of continuity only for the observed window. Relays can
omit history, and the shell never widens a filter to search for missing posts.

Explicit close, identity change, view removal/replacement, navigation, renderer
loss and termination revoke the old generation/intent. Revoked or closed reads do
not reconnect. Approval and pending transfer/background protections remain
independent. Android cancellation closes raw TCP synchronously; TLS close-notify
and cleanup remain on the worker, avoiding network writes on the UI thread.

## Optional AUTH announcements

The pinned [NIP-42 revision a2494f4](https://github.com/nostr-protocol/nips/blob/a2494f4f81d46684e5814a9bf35e2b1df978f955/42.md) permits AUTH announcements alongside public reads. Native/shared discovery, query and stream classifiers accept only an exact two-field string announcement under existing frame/byte/count/rate bounds, discard it and continue waiting for verified events/EOSE. No authentication state, guest challenge, signing permission or client AUTH response is created. An announcement is not successful history; malformed/flooded announcements and CLOSED fail closed. Required authentication stays denied under separate approval policy.

## Testing

Final Android/iOS acceptance remains open. See [testing](testing.md) for the unified requirement matrix, current quality gate, evidence limits and full standalone campaign.

Run `pnpm run test:subscriptions`, `pnpm run test:outbox` and the [native subscription guide](../tests/native/feed-subscription/README.md). Cover actual WSS history/live delivery, duplicate/flood/invalid events, explicit close, foreground switch, background/return, missed lifecycle intervals, owner/view replacement and cold restart. Preserve independent signed-event observation; diagnostic frame faults and standalone registries cannot prove whole-app protected identity or published parity.


The coordinator tests use signed events and simulated time for tied and
late arrivals, loss of overlap, silent retries, denial, restart and 50
foreground or network transitions with two feeds. They check socket ownership
and teardown. Actual radio wakeups, memory, battery, idle traffic and native
background behavior require separate device measurements.

## Encrypted Relay messages

A verified published napplet with the RELAY grant and a private message port
can use `relay.publishEncrypted(template, recipient, encryption)`. The template
uses kind 4 and an optional `p` tag matching one recipient other than the sending account. Hypergolic adds
that tag if absent. The content limit is 4,096 UTF-8 bytes. The selected local
signer supports NIP-44 by default and NIP-04 when the app explicitly selects it.
Other signers return an error if they cannot encrypt. The shell uses the
recipient's signed NIP-65 read relays and requires complete routing metadata.
The review shows the message, recipient, encryption scheme and exact relays.
Approval authorizes one signed ciphertext event. The successful publication
result contains the signed ciphertext event after a relay acknowledges it.

A RELAY subscription or query whose filters all select kind 4 requests
encrypted message access. The verified published napplet needs the reviewed
Relay grant and a private message port. The shell also asks for permission
for the current account, publisher, app and verified version. Each filter is constrained to
the selected account as sole recipient. An explicitly different recipient
causes the request to fail. Hypergolic verifies the original signed event
before opening it with the active local signer. Only events with exactly
one matching recipient tag are eligible. The user can allow one card until it
closes, or remember the exact version and revoke it in **Settings → Napplet
access**. See [permission and lifetime](public-identity-data.md#permission-and-lifetime). Close, revocation and account
changes retire pending delivery.

The existing SDK reads plaintext at `result.event.content` for subscriptions
and `events[].event.content` for queries. The original signed ciphertext event
stays inside the trusted runtime for verification. The result marks its
projection as `hypergolic.relay-direct/1` and names the encryption scheme
as `nip04` or `nip44`. The ID and signature fields identify the original
relay event. Its signature covers the ciphertext bytes, and the projection
carries no claim that the plaintext is independently signed.

Ordinary RELAY queries and streams, OUTBOX and legacy window-message routes
keep their public-only event results. Kind 4 reads use configured Network
relays. Kind 13 and kind 1059 gift wraps have separate envelope formats.

Run `python3 tests/native/outbox/publication/direct_owning_tls_run.py --output /tmp/hypergolic-direct-relay-proof`
for the controlled macOS relay write, exact acknowledgement and recipient
readback. The browser runtime tests cover plaintext-only query and subscription
delivery, denial, and close behavior.

[NAP-RELAY](https://github.com/napplet/naps/blob/9f30b3505335a52c574ff570576687d6467021ff/naps/NAP-RELAY.md) · [NIP-04](https://github.com/nostr-protocol/nips/blob/0046368a747c5c25ae2bec28bae0e537744c8f10/04.md) · [NIP-44](https://github.com/nostr-protocol/nips/blob/0046368a747c5c25ae2bec28bae0e537744c8f10/44.md)
