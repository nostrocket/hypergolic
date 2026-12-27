# Signing approval

By default each event requires explicit review. A local-key user can remember
approval for messages in one private conversation. Each send binds the native
signer and publisher to the same immutable event, source, account and destination. Full
Phase 2/3 signing/publication acceptance remains open; see [testing](testing.md).

## Remembering a private conversation

For an eligible first send, the native signer shows the message and offers a
choice to remember future sends. The grant covers this account, publisher,
napplet version, named private neighborhood, event kind and exact tag values.
It survives an app restart. A different room, updated napplet or changed topic
requires a fresh decision. The device confirmation setting still applies to
every local signature when enabled. Open **Settings → Napplet access → Private conversations** and revoke the grant to restore review for subsequent sends.

Eligibility is limited to short kind 1 text messages and kind 9 group messages
with supported metadata and a single private destination. Public destinations,
the automatic nearby neighborhood, and external signers use their regular
review paths. The host checks the current room binding and the signer checks
the grant again when signing.

## Nearby sessions

For an eligible direct Nearby message, the iOS review keeps **Approve once**
and **Allow this session** visible together while the event scrolls. The summary
names the topic and explains the 120-message limit, including the first message.
Leaving the napplet or disconnecting ends session approval.

## Which review the user sees

A request signed by a key in this app has one review: the native panel that
authorizes the signature. It opens as soon as the request is ready. Requests for
an external signer keep the shell's own sheet, because the signer app or relay
signs outside Hypergolic.

The native panel leads with a plain summary: the action, the requesting napplet,
the account, what the event names, its content and its relays. Native code reads
the action, targets, account and relays from the event it will sign.
`tests/native/event-summary` checks that both platforms and the shell give
every kind the same name. The shell adds only what native code cannot know: the
napplet's title, the account's name, a list comparison and decoded text. Its
action is shown beside the native one, never instead of it. The shell cannot add
an approval, and context that cannot be read refuses the signature.

“Show details” reveals the exact event, its ID, the full source and the signing
method. When the shell asks for a separate confirmation, native approval stays
off until the user gives it. Approval also waits a moment after the panel
appears, because a request can open it. The queue refuses a list replacement that
needs confirmation unless the native review carried that confirmation.

“Decline” moves on to the next request. “Decline and pause” also holds the rest
until Resume. Leaving the app while the native panel is open declines that
request; the requests behind it wait for Resume.

## Exact event and native authority

The native transport captures original request/registration after source, frame,
generation and sequence checks. Private authority handles remain native; shared
code claims a random token once and compares account, publisher, app, version,
instance and generation. UI uses separate process-unique presentation IDs.

Unsigned templates accept exactly kind, content, tags and created_at. A malformed
Relay publish request with a bounded ID receives a failure before native approval.
Freeze a deep copy with selected public key, finalized timestamp and normalized
native destinations. Validate integers, kinds, Unicode, tag structure and canonical
bytes under the [capability contract](capability-contract.md). Review identifies
requesting app/publisher/account, action, content and destinations; exact details
remain inspectable. Approve once consumes only this event.

Native source correlation and vault ID/revision reach the selected local,
NIP-46 or Android NIP-55 method. The native signer independently authorizes the event through its review or
a matching remembered conversation grant. Check liveness/account around secret reads,
signing and awaits. Reparse/hash/verify returned signatures and every frozen field
without cached verification flags. No secret reaches a guest. See
[signing core](signing-core.md) and [external signing](external-signing.md).

## Whole-list replacement

A kind 3 or kind 10002 event replaces the user's whole follow or relay list. For
an ordinary or Outbox publication of either kind, the shell reads the current
list and shows the old and new counts with the removed, added and changed
entries. It reads the user's own write relays (for follows) and the configured
Network and Lookup relays. The requesting napplet cannot choose them.

Approval waits for that read. It then needs a separate confirmation when ten or
more entries, a quarter of the list or all of it would go, when no relay returned
a list, or when the list could not be read. A failed read is never shown as an
empty list. The queue enforces the confirmation as well as the sheet. A
confirmation covers only the comparison it was given for. Names come from
profiles and the user's own list; the exact keys stay available.

## Queue and lifetime

| Native approval bound | Value |
| --- | --- |
| Registered sessions | 64 |
| Pending requests | Four/session, sixteen/global |
| Request lifetime | At most 600 monotonic seconds |
| Approved operations | One globally |
| Signing-publication SDK/client deadline | 660 seconds |

Review is FIFO within focused eligibility; unfocused requests wait and appear
in overview. Reject and system Back decline the current request and advance to
the next. “Decline and pause” also pauses the queue globally until
explicit Resume; changing focus, an app switch or an empty queue cannot resume
it. The Resume control names how many requests the focused napplet has waiting.
It sits below the shell header and reserves space above guest content, with a
minimum 52-point target. It appears only for a paused focused queue outside
signing/upload/blocked presentation; it must not overlay guest controls.

Focus loss revokes approved work. Background/inactive hides and pauses review,
retains unapproved requests and revokes approved in-flight authority. Returning
active still requires Resume while any of those requests remains. With none
left, the pause ends and the next request opens normally. Bounded intentional
native handoffs and OS authentication have their own exact tickets/attempts;
transient authentication inactivity cannot create a new grant. Close,
account/method changes, accepted replacement, navigation/renderer loss, expiry
and process death revoke authority. Pending requests expire with the process.
Only an explicitly remembered conversation grant can authorize a fresh matching
request after restart.

Ordinary capability leases remain 25 seconds, with 27-second native-client and
30-second SDK deadlines. Only signing-publication uses the longer response
deadline. The whole-operation Kehto override avoids upstream stale-timestamp
resigning/rejection after review. Never refresh created_at or invent a caller
cancel wire operation. Old view callbacks/handles cannot deactivate a new session.

## Publication and outcomes

Guard the actual socket send, not merely observable subscription. Emit at most
one exact EVENT per selected destination; never silently retry, resign or emit
AUTH. Only a matching explicit relay OK means accepted/rejected. Connected,
queued or written bytes do not prove acceptance. Success requires at least one
explicit acceptance; preserve the richer per-relay native outcomes.

Failure before send is distinct from missing receipt after possible send. The
latter remains unknown; revocation cannot recall bytes. On Android the lease registry commits each one-use dispatch before the socket write. Its monitor is released during blocking I/O so lifecycle callbacks can revoke pending sends. Source/vault liveness is
rechecked before effects and final delivery. Lost authority after possible
external signing/result is uncertain, not proof nothing was signed. Cleanup
revokes before releasing effect resources and targets only captured operations.

NIP-42 AUTH requires separate exact relay/challenge/socket/account authorization;
ordinary kind 22242 publication is denied. Ordinary signing also denies upload
authorization kinds; the dedicated upload lane retains exact-body/destination
authority. [Outbox](outbox-routing.md) freezes its selected routing plan under
the same per-event approval rather than silently extending destinations.

The kind 4 review includes the original plaintext, its sole recipient and
routing destinations. The signing approval binds the exact encrypted event.
Both NIP-04 and NIP-44 use the active local signer. An unsupported method
refuses this operation before approval. [Encrypted Relay messages](relay-subscriptions.md#encrypted-relay-messages)

## Protocol and dependency evidence

The owning unsigned NAP-RELAY draft is
[`9f30b35`](https://github.com/napplet/naps/blob/9f30b3505335a52c574ff570576687d6467021ff/naps/NAP-RELAY.md).
NIP-01 is pinned to `01e707bacdc87cf262db80545aecaa8f17ac2a4f`; NIP-42 remains
separate. Integration pins Applesauce relay/core 6.2.1/6.2.0 and RxJS 7.8.2.
Relay source `faf30d2b5fd785acaf5b72c3095867348528583f` queues until connection
readiness; its higher-level retrying publication helper is not used. Keep the
lockfile's compatible nested dependencies rather than imposing an unreviewed
global override.

## Fixtures and checks

```sh
pnpm run typecheck
pnpm run test:security
pnpm run test:relay
python3 tests/native/android-approval-authority/runner.py --output /tmp/android-approval-proof
python3 tests/native/approval-unit/runner.py --build-root /tmp/ios-approval-proof
```

Use fresh outputs and installed platform tools. Approval Lab exercises genuine
SDK publication, note/profile and relay-list events; review each independently.
Its bundled bytes and hashes are verified, not a publisher-trust exception.
Controlled wire tests inspect actual frames, signatures and receipts without
relaxing production destination policy. Native authority/transport tests and
public-identity Simulator reviews have narrower scope than protected signing.
Test dismissal/resume, native inactivity, delayed sends, near expiry, queue races,
stale source/epoch, field mutation and post-send uncertainty on both platforms.
Current layout changes also need native input/geometry proof. [Testing](testing.md)
tracks acceptance separately from source/build/fixture evidence.

The shell shows each event’s local time and tag count before approval. Common event kinds have plain names; any other kind is shown as an unrecognised action with its number. These names never include text from the event. When every relay accepts, a short status replaces the results window. Partial, failed or unknown delivery keeps the full results. Signing permits historical timestamps and up to ten minutes of positive device-clock skew. Hypergolic checks this limit at capture and again before signing. When the configured relays return no existing follow list, creating one requires separate confirmation on that review.
