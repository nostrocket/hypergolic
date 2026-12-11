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
EOSE completes stored history while later matching events continue. Idle Android streams send a WebSocket ping after 45 seconds and allow 15 seconds for its pong. iOS enables TCP keepalive after 45 idle seconds and allows three probes five seconds apart. A detected disconnect enters the existing bounded retry policy. A zero-limit
filter starts matching live events only after its relay connection sends EOSE.
The coordinator supplies that phase privately to the runtime because other relays
may still be sending stored history. The runtime omits the phase from the guest
reply. Fresh seven-field hash/signature/filter checks run at both boundaries.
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
The coordinator retains 1,024 recent event IDs and at most five consecutive failed
reconnect attempts with delays 1/2/4/8/16 seconds. Renderer acknowledgements use
the shared native sequence and exact monotonic per-stream delivery number.
Feed Lab retains 32 displayed rows and an editable draft. It renders text safely.

Malformed, invalidly signed, mismatching or excessive input quarantines that
connection for the current foreground interval. Other peers continue delivering
verified events. If every peer is exhausted or quarantined, the logical stream
closes. Transport failures retain the bounded retry policy; quarantine does not
retry until a fresh foreground connection interval.

All streams have a 15-second initial deadline (Outbox may select a shorter one).
At that deadline, pending peers stop. Aggregate EOSE requires an actual EOSE from
at least one peer; it indicates completion of available stored history, not full
relay coverage. Without any peer EOSE the stream closes with a timeout, even if
some verified events arrived. Background cancels the deadline and foreground
starts a fresh one. Terminal CLOSED is distinct from EOSE; an SDK or guest must
handle termination separately to clear its own loading state.

## Confirmed lifecycle

Loaded feeds stay live across napplet focus changes. Native background/inactivity
revokes socket delivery and cancels connections before React Native callbacks;
loaded verified read views and logical intent remain while the process survives.
Foreground creates fresh connection IDs, refreshes the original bounded recent
filter and deduplicates recent IDs. It does not promise gap-free history while
suspended. Native lifecycle revisions also handle a whole missed background/return
interval. Background alone does not send terminal `relay.closed`.

Explicit close, identity change, view removal/replacement, navigation, renderer
loss and termination revoke the old generation/intent. Revoked or closed reads do
not reconnect. Approval and pending transfer/background protections remain
independent. Android cancellation closes raw TCP synchronously; TLS close-notify
and cleanup remain on the worker, avoiding network writes on the UI thread.

## Optional AUTH announcements

The pinned [NIP-42 revision a2494f4](https://github.com/nostr-protocol/nips/blob/a2494f4f81d46684e5814a9bf35e2b1df978f955/42.md) permits AUTH announcements alongside public reads. Native/shared discovery, query and stream classifiers accept only an exact two-field string announcement under existing frame/byte/count/rate bounds, discard it and continue waiting for verified events/EOSE. No authentication state, guest challenge, signing permission or client AUTH response is created. An announcement is not successful history; malformed/flooded announcements and CLOSED fail closed. Required authentication stays denied under separate approval policy.

## Testing

Final Android/iOS acceptance remains open. See [testing](testing.md) for the unified requirement matrix, current quality gate, evidence limits and full standalone campaign.

Run `pnpm run test:subscriptions` and the [native subscription guide](../tests/native/feed-subscription/README.md). Cover actual WSS history/live delivery, duplicate/flood/invalid events, explicit close, foreground switch, background/return, missed lifecycle intervals, owner/view replacement and cold restart. Preserve independent signed-event observation; diagnostic frame faults and standalone registries cannot prove whole-app protected identity or published parity.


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

A RELAY subscription whose filters all select kind 4 requests encrypted
message access. The shell separately asks for permission for the current
account, publisher and app. All filters are constrained to the selected
account as sole recipient. An explicitly different recipient causes the
request to fail. Hypergolic verifies the original signed event before opening
it with the active local signer. Only events with exactly one matching
recipient tag are eligible. Invalid or unsupported encrypted content is
skipped. The app receives no signer key or raw decryption method. The user can
revoke remembered access in **Settings → Napplet access**. Close, revocation and
account changes retire the stream and its queued plaintext.

The existing SDK reads plaintext at `result.event.content`. Its other fields
are copied from the relay event so the app can correlate replies. The result's
`projection` is `hypergolic.relay-direct/1`, its `encryption` is `nip04` or
`nip44`, and `signedEvent` contains the exact original ciphertext event.
The original NIP-01 ID and signature cover the ciphertext in
`signedEvent.content`. Verify `signedEvent` when signature checking is
needed. The plaintext projection carries no verification marker and has no
signature over its plaintext bytes.

Ordinary RELAY streams, RELAY queries, OUTBOX and legacy window-message routes
keep their existing public-only event results. This profile covers kind 4
and uses the configured Network relays for subscriptions. Kind 13 and
kind 1059 gift wraps require a different envelope model.

Run `python3 tests/native/outbox/publication/direct_owning_tls_run.py --output /tmp/hypergolic-direct-relay-proof`
for the controlled macOS relay write, exact acknowledgement and recipient
readback. The browser runtime tests cover the published SDK projection and
close behavior separately.

[NAP-RELAY](https://github.com/napplet/naps/blob/9f30b3505335a52c574ff570576687d6467021ff/naps/NAP-RELAY.md) · [NIP-04](https://github.com/nostr-protocol/nips/blob/0046368a747c5c25ae2bec28bae0e537744c8f10/04.md) · [NIP-44](https://github.com/nostr-protocol/nips/blob/0046368a747c5c25ae2bec28bae0e537744c8f10/44.md)
