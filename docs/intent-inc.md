# Intent and inter-napplet communication

Verified named, root and snapshot NIP-5D handlers use [NAP-INTENT at 005a70f](https://github.com/napplet/naps/blob/005a70fd3e3f80f8221219c298c3a74170735b82/naps/NAP-INTENT.md) over the [private connection](published-open.md#guest-transport) established at launch. Legacy handlers retain their [a040914 Intent](https://github.com/napplet/naps/blob/a040914b4bbd3a5cd8a14b0f316a723c968ebfb2/naps/NAP-INTENT.md) delivery over an INC topic. The modern browser API is checked against the [SDK at efd5aa1](https://github.com/napplet/web/blob/efd5aa103359f1b150dfbb8870fa23e90fbc5540/packages/nap/src/intent/shim.ts).

## Handler selection and review

The app retains signed manifests of verified napplets opened with ordinary domain consent. The catalog and defaults are scoped to the selected identity, and retained after views close or the app restarts. Each catalog read checks the stored signed bytes and row identity. The open connection reuses successful signature checks for identical rows from the same account. Unverifiable rows and their preferences are hidden until valid data is available. An unchanged registration performs one indexed lookup. Only a changed role is announced to active Intent recipients. Only previously verified artifacts can enter the catalog; guest content cannot register itself or set defaults.

The catalog copies existing named registrations and defaults into its v2
database in one transaction. Earlier releases retain their v1 named catalog.
Changes made in v2 are separate from v1, including after a downgrade.

A publisher’s kind 15129 root has an opaque routing ID based on the publisher. A kind 5129 snapshot has an opaque routing ID based on its exact signed event.
Keep this ID byte-for-byte in Intent and INC, including its leading space.
Snapshots advertise their own signed conventions and need their own approved
Intent grant for modern delivery. An INC grant alone supplies only the existing
INC operations. Public kind 31129 preferences affect local defaults only after
the explicit Settings import described below.

**Settings → Default Napplets** groups choices by task for the selected identity.
Choose a registered napplet, switch publishers or clear a default without
removing the registration. For an eligible publication included with Hypergolic,
**Open to register** verifies the packaged signed event and exact HTML locally.
The ordinary launch and access review applies. Return to Settings after launch
to choose it. Opening or updating a package never sets a preference. A
registered publisher and identifier take precedence over any packaged version
of the same application.

An explicit handler or chooser request takes precedence. Otherwise the shell
uses the user's saved default if it supports the exact intent. Next it looks
for an installed NIP-5D named napplet matching the supplied recommendation.
The review can select another compatible handler for a single request or remember it. When a saved default or recommendation is
unavailable or denied, the shell offers the other compatible installed choices
through ordinary review. Cancelling the entire invocation ends the request.
A recommendation alone leaves the user's saved default unchanged. A
recommendation never triggers network lookup or installation.

Modern handlers advertise matching signed `z` roles and `i` conventions. A convention matches its role and action exactly. Trailing `i` fields advertise parameter names. Incomplete or conflicting advertisements add no route. Catalog IDs distinguish publishers. Legacy roles and conventions can differ, and a specific legacy dTag shared by publishers is rejected. A channel target shared by multiple live views is also rejected.

For the two public open conventions, shell policy matches signed parameter
names on the destination. Modern profile viewers advertise `pubkey` for
`napplet:profile/open` and note readers advertise `target` for
`napplet:note/open`. This check also applies to a recommendation or an explicit
modern selection. A verified legacy caller can still explicitly address a
matching convention without modern parameter matching. Legacy INC topics retain
their own exact subscription checks.

[Manifest advertisements](https://github.com/napplet/naps/blob/005a70fd3e3f80f8221219c298c3a74170735b82/naps/NAP-INTENT.md#manifest-catalog-contract)
describe names only. Availability continues to show the actual signed
advertisements. The shell never inspects payload contents to choose a handler
or infers types and required fields from parameter names. Other conventions
retain exact matching and support explicit payloads with empty advertisements.
The receiver validates the actual data. See the [interoperability survey](intent-interoperability.md).

A focused invocation without a compatible handler offers **Open Discover**.
This separate navigation uses the ordinary catalog with no search, payload,
sender or recommendation passed to the guest. The original request returns
`no handler` even when Discover opens. Use Back and retry after verifying and
opening a suitable napplet. Checking availability alone opens no sheet.

Every dispatch reviews the actual native-bound requester, handler/publisher and complete bounded JSON payload. A default or explicit dTag never waives this approval. The user may explicitly save a default through the chooser or Settings. Settings also clears preferences and removes registration. Removal leaves napplet data and verified artifact storage intact. Opening the napplet again restores registration. Handlers that cannot be verified are hidden from routing and their saved preferences are inactive. Verifying that handler again restores its eligible preferences. If the historical v1 catalog is corrupt or incompatible, a fresh current catalog accepts new registrations and preserves the old database for recovery.

Routing and Discover Open share a native review slot with Upload and signing. A focused requester receives `review busy` when that slot is occupied. Discover Open returns `busy`. A pending Upload or signing request can appear when the current review ends, subject to its existing lease. An in-flight signing presentation and its publication receipt keep the slot while focused and foregrounded.

Before activation, the shell rechecks the reviewed publication, its existing
workspace cards and native generations. It checks the registration again after
waiting for readiness and before sending. Closing or replacing a reviewed
destination can invalidate the request. Success means the shell accepted the
delivery. It does not establish which content the napplet displayed.

A matching loaded handler is reused unless `newWindow: true` or `reuse: false` requests another view. Review states that another view will open. `focus: false` preserves the caller's focus. A closed handler follows the ordinary exact pinned manifest and admission path. A modern `focus: false` dispatch requires an already-ready instance of the exact pin. A cold target returns `handler requires focus` without opening a view.

Modern handlers receive `intent.deliver` under their approved Intent grant. The native-bound source supplies the publisher-scoped sender ID, and the runtime targets the exact approved, ready generation. Native acceptance reserves one of four routing slots on the target generation. With every slot held, dispatch returns `handler delivery unavailable`. A private frame-bound receipt releases each Intent slot only after the binding calls an `onDelivery` subscriber. The binding retains deliveries until registration and allows up to 32 subscriptions per frame. Accepted Intent payloads waiting for native forwarding stay parked across a foreground pause and resume only for the same authorized generation. Owner replacement or generation teardown ends delivery. Legacy handlers still require an approved INC grant and exact-topic subscription.

## Importing published app choices

Settings offers **Review published app choices** for the selected account. It
reads at most the newest 32 kind 31129 records from the configured Network
relays, verifies signatures and author, and selects each newest `d` category by
timestamp, then lowest event ID. Every selected relay must complete the lookup.
This is a configured-relay observation, not a claim of global latest state.
Invalid or incomplete results cannot change defaults. Review is read-only and
shares the native presentation slot with other approvals.

The first category-wide `a` or `e` reference is offered as one local default.
Named references match the registered publisher and identifier; snapshots match
the exact event ID. The target must already have a verified modern Intent role
for that category. An unavailable first choice is never replaced by a later one.
The review shows the selected account, signed preference event, current default,
proposed publisher and exact manifest, plus later references and action-specific
`i` entries labelled as not applied. Empty or action-only records leave the local
default unchanged. A `15129:<publisher>:` preference selects the locally installed and verified root advertising that role. Signed content
and relay hints are not authority and are not used to resolve new destinations.
This is an explicit first-choice import, not automatic following, ordered fallback
routing or action-specific defaults.

Acceptance changes one category in a transaction only if its current default
and exact target pin still match the review. Account, native foreground revision,
configured relay list, review ownership and cancellation are checked again.
Reviews expire after five minutes and remain dismissible. Closing Settings,
Cancel, Back or backgrounding cancels the review. A committed change remains
reported as saved even if its subsequent notification or list refresh fails.
Importing installs nothing, creates no capability grant and sends no public
write. Normal dispatch review and recipient permission checks still apply.

## Topics and channels

Every running view gets its own opaque peer ID. Read the sender ID from a topic event to open a channel back to that view. Restarting or replacing a view gives it a new ID. A catalog name or publisher address cannot open a channel. [NAP-INC endpoint identity](https://github.com/napplet/naps/blob/005a70fd3e3f80f8221219c298c3a74170735b82/naps/NAP-INC.md#L74-L87)

The runtime matches opaque topics such as `napplet:ping` byte-for-byte. A convention such as `napplet:note/open?text=hello` routes to `napplet:note/open` with a text payload. Reusing a callback creates a separate handle each time. Each live handle receives the event, and closing the last handle unsubscribes the view and withdraws any pending review for that topic. [NAP-INC topic conventions](https://github.com/napplet/naps/blob/005a70fd3e3f80f8221219c298c3a74170735b82/naps/NAP-INC.md#topic-conventions)

Each loaded view separately approves each exact topic. Emission targets only approved same-identity subscribers, with no sender echo. Foreground switching retains delivery. Background pauses topics and preserves the existing loaded session's approval, with no payload backlog. Close, update and identity transitions revoke the old generation and its topic authority.

Each new channel reviews its two actual native endpoints once. The target's inbound handle is enqueued before opener success. Messages and broadcasts thereafter need no new prompts. Channels close on background, endpoint destruction, identity change or bounded delivery overflow. New channels on return require fresh approval. Bounded terminal control records can survive background and arrive on return; payloads cannot. Endpoint destruction reports `peer destroyed`, as required by the pinned draft. An oversized channel payload closes the affected channel with `payload too large`. Broadcast checks each channel independently. A recipient queue that cannot accept the message closes its channel with `buffer overflow` while healthy channels still receive the same payload.

The pinned SDK retains an unclaimed channel handle/message/terminal record. Local `ChannelHandle.close()` immediately retains a record containing the channel id, without a reason; the other endpoint receives `closed`. The draft allows an absent reason. Native evidence checks these original SDK values rather than adding synthetic acknowledgements.

## Native authority and transport

The app owns cross-view routing; isolated per-view Kehto INC maps cannot provide it. Android and iOS hold the actual identity/epoch, generation, readiness, domain grants, foreground state and revision. Source registrations are compared in full against the captured native request. Guest fields cannot select sender, identity, generation, defaults or native recipient.

Native one-use leases expire after 25 seconds on the continuous native clock. Shared strict sequence counters reject replay. The native client has a 27-second transport deadline, and the pinned SDK's intent/channel promises have 30-second deadlines. Expired/revoked native authority cannot produce a late guest result or delivery. Focus is required for presenting a review; foreground delivery between loaded views does not require focus.

The locked Kehto runtime patch selects explicit whole-operation overrides after session/domain/ACL/firewall checks. It restores the built-in `relay:read` recipient requirement for canonical incoming INC events only when native INC overrides are selected. It does not add a generic postMessage bypass. Modern Intent pushes retain the existing `intent:read` recipient check. Native events are `inc.event`, `inc.channel.opened`, `inc.channel.event`, `inc.channel.closed`, `intent.changed` and `intent.deliver`. Catalog/default changes push availability only to live same-identity intent recipients; these bounded live pushes have no background backlog or delivery guarantee. Callers can query current availability after return.

## Engineering bounds and unsupported input

JSON capture rejects accessors, symbols, unexpected keys/prototypes, cycles, sparse arrays, nonfinite numbers, negative zero, unpaired UTF-16 surrogates and unsupported values. Payload limits are 32 KiB of UTF-8 JSON, depth 32 and 2,048 nodes. The INC binding rejects values outside its JSON model and rejects oversized topics before sending. For channel size failures and binding queue overflow it sends a private Hypergolic control. The broker verifies the INC grant and channel membership and supplies the terminal reason. The public `inc.channel.close` request takes only its channel ID. Identifiers, roles, topics and conventions have explicit UTF-8/length limits. Modern `invoke(uri, options)` and `open(uri, options)` transpose unique decoded
query pairs into text fields. Literal plus stays plus. A bare NIP-19 `naddr`
fragment supplies a kind 35129 recommendation for the exact publisher and
case-sensitive identifier. The binding uses a local NIP-19 decode request
before invocation. An explicit `handlerHint` can supply the coordinate
instead. Duplicate query keys, malformed escapes, invalid fragments,
query with explicit payload, and fragment with an explicit hint fail before
invocation. On the wire, each invocation must include its role, action and
matching queryless, fragment-free convention. A malformed invocation with a usable request ID gets an unsuccessful result before review or delivery.

Catalog bounds are 64 apps per identity, 256 total and 4MiB signed events. A napplet with no advertised handler role can still open when the catalog is full. Routing admits 64 endpoints, 16 topics and 8 channels per endpoint, with terminal records included in the channel quota. Review queues are bounded to eight globally/four per generation. Native pending requests are bounded to eight globally/four per generation, and incoming routing pushes to four per generation. Intent consumption receipts are private to the binding and carry no application delivery ID. Fire-and-forget operations have no invented wire id or delivery receipt. A handler needs its approved recipient domain and a live, ready endpoint. Legacy INC dispatch also needs the approved topic.


## Testing

Final Android/iOS acceptance remains open. See [testing](testing.md) for the unified requirement matrix, current quality gate, evidence limits and full standalone campaign.

Run `pnpm run test:routing` and `pnpm run test:routing:native`; the former uses a labelled native-port double and the latter compiles production Java/Swift endpoint cores. Use [native routing journeys](../tests/native/routing/README.md) for ordinary hosts. Cover exact-topic/handler consent, readiness/order, defaults and cold admission, publisher/account collision, expiry/replay, overflow, background, endpoint replacement and original SDK terminal records. Browser adapter tests do not establish native security.
