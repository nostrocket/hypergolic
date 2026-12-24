# Selected native capability contract

This reference defines Hypergolic's selected NAP/native profile. Implemented
operations remain bounded by their grants, owners and lifetime checks. Full
Phase 2/3 Android/iOS acceptance remains open; see [testing](testing.md).
MVP scope extends through Outbox. Value transfers and zaps are post-MVP work.

## Owning specifications and supported profile

Package types are implementation evidence, not protocol authority. Pin the owning
revision before changing wire behavior:

| Surface | Selected authority | Profile |
| --- | --- | --- |
| SYSTEM | [43a112d](https://github.com/napplet/naps/blob/43a112db9d1c22aaa644939a673d126d31fca8a6/naps/NAP-SYSTEM.md) | [Read-only scoped status](system-status.md) |
| SHELL | [005a70f](https://github.com/napplet/naps/blob/005a70fd3e3f80f8221219c298c3a74170735b82/naps/NAP-SHELL.md) | Immediate discovery for injected domains and one guest-scoped environment snapshot. Verified guests can call granted domains before `shell.ready`. |
| THEME | [005a70f](https://github.com/napplet/naps/blob/005a70fd3e3f80f8221219c298c3a74170735b82/naps/NAP-THEME.md) | Shell theme |
| IDENTITY | [005a70f](https://github.com/napplet/naps/blob/005a70fd3e3f80f8221219c298c3a74170735b82/naps/NAP-IDENTITY.md) | Read-only account data with separate permission for zap receipts and the shell’s block list. The bookmark projection returns public entries. [Identity data](public-identity-data.md) |
| STORAGE | [4f4cf0c](https://github.com/napplet/naps/blob/4f4cf0ca7ecbd24c284a5d63bcd85e3de6af37ca/naps/NAP-STORAGE.md) | get/set/remove/keys |
| RELAY | [9f30b35](https://github.com/napplet/naps/blob/9f30b3505335a52c574ff570576687d6467021ff/naps/NAP-RELAY.md) | Bounded reads, subscriptions and individually approved publication, including direct NIP-04 and NIP-44 messages. [Encrypted message profile](relay-subscriptions.md#encrypted-relay-messages) |
| CATALOG | [7573383](https://github.com/napplet/naps/blob/7573383ffe33b9ef7c57248ec84736cc93d8d184/naps/NAP-CATALOG.md) | Read the [verified local catalog](catalog.md) and implicit handler state |
| RESOURCE | [ae5b9c6](https://github.com/napplet/naps/blob/ae5b9c64ab8a4d8909f288829a01e99d6bd713bc/naps/NAP-RESOURCE.md) | Bounded info/bytes/bytesMany/cancel; [limits](resource-access.md) |
| UPLOAD | [f5cc981](https://github.com/napplet/naps/blob/f5cc981e527e2cc1572793a7a6e5082e5271ac49/naps/NAP-UPLOAD.md), [Blossom b5bd280](https://github.com/hzrd149/blossom/tree/b5bd2801d1763aa635fc8fea7a76597e0eb18990) | Per-file approval and metadata-only recovery; [profile](upload-access.md) |
| OUTBOX | [8865f73](https://github.com/napplet/naps/blob/8865f73d52a4864afee145f28d26520476273927/naps/NAP-OUTBOX.md) | Selected reads, subscriptions and approved publication; [routing](outbox-routing.md) |
| KEYS | [f3292a1](https://github.com/napplet/naps/blob/f3292a15479a5a99520e89176abba51d6d9a9cef/naps/NAP-KEYS.md) | Focused ordinary shortcuts with shell-wide collision handling |
| MEDIA | [7806f43](https://github.com/napplet/naps/blob/7806f438530251fce5129f8e6239d6b642278759/naps/NAP-MEDIA.md) | [Both playback owners](media-playback.md), with background finite MP3 or AAC/M4A, foreground video and bounded live MP3 |
| Relay authentication | [NIP-42 a2494f4](https://github.com/nostr-protocol/nips/blob/a2494f4f81d46684e5814a9bf35e2b1df978f955/42.md) | Separate exact approval or auth-required denial |

Other selected capabilities have their own references: [links](external-links.md),
[intent/INC](intent-inc.md) and [notifications/configuration](notifications-configuration.md).
NAP-IDENTITY is read-only; NAP-KEYS concerns keyboard bindings. There is no
`identity.signEvent` or `keys.sign`. Required domain tags are bare names, not ACL
strings. The supported published domains are listed in
[`config/capabilities.json`](../config/capabilities.json). The Outbox grant
covers selected Outbox operations. Raw Relay operations require a separate grant.
[Tolerant admission](nap-support.md) never grants an unavailable domain. Keys
allows up to 32 registered actions per verified frame. The trusted binding only
reacts to eligible keyboard events in the focused foreground frame. Its selected
surfaces are a directly focused native canvas, button, ordinary hyperlink, or the
document body when it is the ordinary focus fallback. A hyperlink must have an
`href`, no custom role, and be outside editable content. Enter and Space retain
their browser behavior on links. A focused button retains native Space activation. It leaves focused custom elements and other DOM surfaces to the
guest, including editors inside closed shadow roots. Text editing, composition,
repeated events and reserved controls remain excluded. On eligible surfaces an
unbound modifier chord is forwarded to the shell. The mobile shell currently has
no global shortcut actions and leaves browser-reserved shortcuts to the platform.
Each live frame receives its own complete binding snapshot. The native host
reserves an assigned shortcut across all live frames. A colliding action
registers without a binding. Unregistering or retiring the owning frame
releases the shortcut for a subsequent registration.

The selected SDK/core exports accept an unsigned `EventTemplate`. The NAP 0.31.1
`RelayPublishMessage` signed-event type disagrees with that owning draft/API;
never add a dummy signature to satisfy the type.

## Shared definition

[`config/capabilities.json`](../config/capabilities.json) defines each capability
once for TypeScript, Android and iOS:

| Section | Meaning |
| --- | --- |
| `domains` | Every capability a published napplet can be granted. `requiresDomains` names other grants it needs. `requiresProfile` names a profile that must accompany it. `publishedOnly` keeps it from bundled napplets. |
| `profiles` | Named variants of a grant that the person has reviewed. A profile needs every domain in `allOf`, at least one in `anyOf`, and one of the listed `fixtures`. |
| `fixtures` | The exact grants of each bundled napplet. |
| `limits` | Sizes, counts and lifetimes of requests. The `ForFocused` counts are the places kept for the napplet on screen. |

`node scripts/generate-capabilities.mjs` turns this file into one table for each host.
Run it after every change, and commit the results:

- `src/runtime/capability-definition.ts`
- `modules/napplet-host/android/src/main/java/org/nostrocket/hypergolic/host/CapabilityDefinition.java`
- `modules/napplet-host/ios/CapabilityDefinition.swift`

The tables only hold data, and an entry grants nothing. Android and iOS each keep
their own hand-written check of a registration, and refuse it before any request runs.
`tests/runtime/capability-definition.test.ts` fails when a table is out of date. It also
runs the shell's registration check against every dependency, and compares the native
request limits, which are still written by hand.

### Adding a capability

1. Add it to `config/capabilities.json` and run the generator.
2. Add its entry to `src/runtime/capability-registry.ts`: name, access wording, support
   wording, icon and handler. The typecheck fails until the entry exists.
3. Put an ordinary request handler in `src/runtime/capability-handlers.ts`. The registry
   chooses the handler by the name before the first dot, and the handler still checks its
   own grant. If the native host sends the requests on a separate lane, list the lane in
   the entry and handle it in `src/runtime/capability-receiver.ts`.
4. If it needs a new service, add it by name in `src/runtime/capability-services.ts`.

## Reviewed v0.6.0 profiles

The [Keyboard Lab](../napplets/keyboard-lab/README.md) exercises the additional focused-link surface using its existing Keys grant. The following profiles carry additional grant or format limits.

| Domain | Current operation | Deferred change and reason |
| --- | --- | --- |
| FS | Reviewed private document trees with revision-checked writes, atomic moves and removal, file and directory pickers, and advisory watches. [Documents](documents.md) | Saved v0.5 grants retain their flat directory. A fresh review enables the tree for the same account, publisher and napplet. Watches expire when the guest closes. |
| Lists | Add or remove up to 16 addresses in the user's public napplet curation set after review, or review private event bookmarks and public members of mute lists, follow sets and starter packs with Identity and a compatible signer. [Recommendations](discovery.md#details-and-public-recommendations) · [Private bookmarks](public-identity-data.md#private-bookmark-changes) | Private bookmark operations require the active local signer. Both mutation profiles preserve unrelated entries. |
| Config | Register a bounded runtime schema, edit values in the shell and subscribe within the owning scope. [Configuration](notifications-configuration.md#interoperability-gaps) | The current draft defines runtime registration and a verified manifest/artifact scope. The profile bounds schema and value payloads and accepts four object levels. |
| Media | Native Play authorizes shell playback. Finite MP3 and AAC/M4A can continue while locked. A napplet-owned player reports its state and accepts controls through its session. [Playback](media-playback.md) | Playlist and segmented sources require per-child URL admission, byte budgets, cancellation and native playback evidence. No playlist fetch is authorized by the current source review. |

## Shell readiness

The private port binds a verified modern guest to its grants before handling
requests from it. Its first `shell.ready` receives one `shell.init` with the
injected domains, including Shell, and the services available to that guest.
The binding retains the snapshot for `ready()` and `onReady()`. Domain discovery
works as soon as the namespace is installed. A delayed Shell snapshot leaves
other domain calls available.

The older path-format compatibility shim retains its window-message transport.
The first eligible message from the verified frame establishes its runtime
endpoint. A granted call can arrive before the optional `shell.ready` exchange.
The reviewed legacy read-only profile uses a separate document binding and
exposes no Shell domain.

## Message shapes

For a recognized two-way request, a refusal carries the original bounded request ID and the response type defined by that capability. A rate-limited subscription receives a closure for its subscription ID. One-way operations and unknown message types have no reply. A resource batch returns a result for each URL in input order, including failures, while malformed batch containers and oversized batches receive a single request error.

Requests flow guest → host; results return to the original live source. A nonempty
correlation ID of at most 128 UTF-8 bytes is not authority. Reject unregistered senders, forged results or
pushes, malformed envelopes and ungranted domains before dispatch. Identity,
storage and relay use canonical operation result/closed shapes; resource uses its
selected `.error` shape, not Kehto's nonstandard `operation.error` substitute.

Identity results retain the request type plus `.result` and original ID.
`getPublicKey` returns `pubkey:string` (empty when unavailable), never an error
field. `identity.changed` is `{type,pubkey}` without ID. Other reads return
`relays`, `profile|null`, `pubkeys[]`, `entries[]`, `zaps[]` or `badges[]` as
specified. Unsupported reads retain the canonical empty field plus explicit
error. Do not present bootstrap relays as discovered NIP-65 metadata. The
[public identity profile](public-identity-data.md) governs sensitive-list consent.

| Storage request | Additional fields | Success fields after type/ID |
| --- | --- | --- |
| `storage.get` | `key,scope?` | `value:string|null` |
| `storage.set` | `key,value:string,scope?` | None |
| `storage.remove` | `key,scope?` | None |
| `storage.keys` | `scope?` | `keys:string[]` |

Scope is absent/`shared` or `instance`. Native registration supplies ownership.
Errors use the same request type plus `.result`, `error:string` and no primary
result fields. Missing is `null`; failed read is an error. Writes succeed only
after commit. No clear, dirty-state, transaction or migration wire API exists.

| Relay request | Canonical behavior |
| --- | --- |
| `relay.publish` | Unsigned `event:{kind,content,tags,created_at}`; result `ok,event?,eventId?,error?` |
| `relay.query` | `filters[]`; success `events:RelayEventResult[]`, failure `error` without events |
| `relay.subscribe` | `subId,filters[],relay?`; source-bound event/EOSE/closed pushes |
| `relay.close` | Revoke this session's `subId` only |
| `relay.publishEncrypted` | Reviewed kind 4 publication to one recipient, using NIP-44 or NIP-04 and an active local signer |

`RelayEventResult` carries the signed public event on ordinary reads. A
recipient-approved kind 4 query or subscription returns plaintext in
`event.content`. The trusted runtime keeps the verified ciphertext event
inside the shell. Resource sidecars stay disabled. A named subscription relay
must be configured for Network reads. EOSE completes stored history.
Explicit close or revocation ends the subscription. [Encrypted Relay messages](relay-subscriptions.md#encrypted-relay-messages) · [Outbox routing](outbox-routing.md)

## Startup admission

Public Identity reads for the selected key, profile, relays, follows and badges,
Relay query, and local Storage can wait briefly for a native capability lease.
The original request and registration are captured once. Native permits at most
four active leases per generation and eight per process. The separate waiting
budget is eight requests per generation, sixteen per process and 2 MiB of
serialized snapshots across all waiting requests. Waiting uses the original
25-second native deadline. Close, generation revocation and background cancel
waiting requests. Returning to the foreground requires a new request.

The focused napplet comes first. Background napplets together can hold at most
six of the eight active places and twelve of the sixteen waiting places, even
while no napplet is focused. When a place opens, the focused napplet's waiting
requests start before older background requests. Its waiting bytes are counted
alone, so background work cannot use up its 2 MiB. Background napplets share one
2 MiB budget. Changing focus does not cancel requests that already hold a lease.

Storage retains arrival order among eligible calls from the same generation.
An expired call fails under its own correlation and is never resubmitted. Public
Identity and Relay reads can wait behind the two active broker reads using their
existing native leases. Public writes, review requests, protected Identity
lists, uploads and subscriptions keep their existing immediate admission paths.

## Runtime read admission

When all four ordinary request slots are occupied, each document has one
first-in, first-out queue for Resource work, `neighbor.info`, `neighbor.list`,
`neighbor.peers` and ongoing neighborhood change, Relay and Outbox polls.
It holds at most 16 requests and 256 KiB of captured payloads in total.
Queued work takes no native lease or sequence number. Neighborhood reads wait
up to four seconds within their original request deadline. The runtime checks
the deadline and session or subscription lifetime again when a slot opens,
including after a suspended WebView resumes.

A full queue or expired wait can produce a local busy diagnostic without
changing the guest protocol or the document’s grants. The runtime never
replays a posted request. Neighborhood mutations and subscription starts
still require immediate admission.

A document tracks at most seven private neighborhood handles (three Relay
subscriptions, three Outbox subscriptions and one change listener). Each
admitted handle reserves room for one cleanup request, independent of the
read queue. Closing a handle stops local delivery immediately. Its cleanup
uses the next free ordinary slot ahead of waiting reads, even after the
four-second read budget expires. The normal native receipt timeout starts
at dispatch. Reusing a guest subscription ID creates a fresh private handle,
so an old poll or close cannot target its replacement. Teardown discards
unsent controls and the native document owner releases its registrations.

## Native ownership and storage continuity

Bind each view to immutable session ID, fresh native generation, identity epoch,
selected public key, verified publisher, stable app/d-tag, aggregate version,
persisted instance ID and grants. Guest JSON cannot choose those values. Correlate
by generation, operation and ID; changed-payload reuse is denied. Replies cannot
target replaced content.

SQLite namespaces use user, publisher, stable app, version, scope, persisted
instance (or empty) and opaque key as composite columns. Keys are data, not path
delimiters. Prepared queries and serialized transactions enforce 1 KiB keys,
256 keys, 512 KiB values and a 1 MiB UTF-8 namespace quota including keys and values.
Private keys and signer secrets do not enter this database.

An explicitly accepted update revokes/freezes old generations and atomically
moves saved strings to the new same-owner version with a receipt and selected
version. If that version already holds different data, the person chooses which
copy to use and the shell keeps the other. Never copy across accounts, publishers
or apps. Failure preserves the old selection. Native authority never runs guest migration code; byte continuity does
not promise schema compatibility. Persisted instance IDs survive restart;
renderer generations do not. See [workspace storage](workspace-storage.md).

## Real Kehto admission and native operations

Keep genuine source-window registration, namespace injection, session/domain/ACL
and firewall checks. The host-only whole-operation override follows those checks
and precedes builtin persistence/signing. Preserve original window/message/reply
ownership. Native storage must not fall through to browser `localStorage`;
publication must not fall through to a browser signer. Kehto `auth.getSigner`
stays null. A relay service that receives an already-signed event cannot provide
the required approval boundary.

Before/after awaits and immediately before cryptographic/network effects, recheck
registration, owner/epoch, expiry, cancellation and focused review. Native
navigation revokes before replacement content inherits its WindowProxy; later
iframe-load detection is a backstop. Close, account change, accepted update,
renderer/navigation failure and process death invalidate old authority.

## Exact approval, lifetime and outcomes

Freeze a deep-cloned NIP-01 snapshot with selected public key, finalized timestamp
and normalized destinations before review. Validate exact unsigned fields, safe
integers, kind bounds, dense string tags and byte limits. No approved field or
destination may change. Reparse, hash and verify each signed result without
cached verification flags, then recheck authority before sending.

Native approval limits are four/session, sixteen/global and at most 600 seconds
from monotonic receipt. Only focused requests can be reviewed. Dismiss rejects
one and pauses review; Resume is explicit. Background/inactive pauses pending
review and revokes approved work, with bounded native handoff/authentication
exceptions defined by their owners. Process death never persists approvals.
Signing-publication client/SDK deadlines are 660 seconds; ordinary read deadlines
remain short. Do not refresh the reviewed timestamp or invent caller-cancel wire
messages. See [signing approval](signing-approval.md).

Success requires explicit relay acceptance. Connected sockets and queued bytes
are insufficient. Preserve per-relay accepted/rejected/unknown receipts. Missing
acknowledgement after send is unknown, not cancellation-before-send; revocation
cannot recall bytes. Never silently retry or resign. Keep richer native outcomes
without inventing extra wire fields. NIP-42 approval is separately bound to the
exact relay/challenge/socket generation/account; ordinary kind 22242 publication
is denied and cannot authorize AUTH.

## Required evidence

Use `pnpm run test:capabilities`, `pnpm run test:storage`, `pnpm run test:security`
and the focused native harnesses described in [testing](testing.md). Required
cases include real SDK errors, wrong owners/generations, quota/commit faults,
accepted-update rollback, mutation/replay, queue focus/expiry, cancellation,
independent signatures/receipts and navigation revocation. Browser or adapter
tests do not establish complete native security or final Phase 2/3 acceptance.
