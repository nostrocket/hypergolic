# NAP support and tolerant admission

A signed, hash-verified published napplet may open after warning review even when
it requests unavailable domains. A napplet may degrade, but the shell does not
promise it can function without a declared dependency. The owning discovery
reference is [NAP-SHELL a040914](https://github.com/napplet/naps/blob/a040914b4bbd3a5cd8a14b0f316a723c968ebfb2/naps/NAP-SHELL.md)
and its [registry](https://github.com/napplet/naps/blob/a040914b4bbd3a5cd8a14b0f316a723c968ebfb2/README.md).
This policy changes neither manifest tags nor the pinned verification contract.

## Authority boundary

Signature, coordinate/publisher, aggregate/HTML hashes, trusted consent, version
pinning, update review, one-use native claim, identity epoch and session revocation
remain mandatory. Review lists every requested domain and unavailable feature.
Only the requested/supported intersection is granted and sent to native
configuration. Native parsers still reject unsupported domains. Outbox admission
uses [its selected profile](outbox-routing.md). Raw Relay access requires a separate grant.

SQLite schema v7 retains bounded trusted `support_review` metadata beside the
grant: requested set, allowed intersection and support-profile revision. The v3
migration preserves owners, revisions and domain sets. Grant and metadata use
the same transaction/revision compare-and-swap. Legacy grants without metadata
require one fresh review. An unchanged requested set/profile can reopen without
review; either changing requires review even if the allowed intersection is
unchanged. Denial retains the old grant and cannot stage a replacement session.
This account/publisher/app-scoped metadata is not writable through guest storage.

Settings exposes requested/unavailable capabilities for loaded published sessions.
Warnings also apply to updates and restoration. Their acknowledgement does not
approve signing, upload, external links or sensitive identity reads.

## Developer diagnostics

In **All napplets**, touch and hold a published napplet, choose **Diagnostics**, then **Start local recording**. This also works before reopening the napplet. While it is open, its title menu offers the same panel.
Use the napplet, then reopen the panel for a snapshot. The host keeps the latest
64 entries in memory for this card and account. **Stop recording and clear**,
closing the card, changing accounts or restarting the shell clears its trace.

A verified load reports the required, optional and granted domains and the
unavailable requests. Relay, resource and shared broker entries identify selected
failures. A host failure or an unsuccessful attempt to reopen a pinned document
can also appear. The native and guest admission layers can reject operations
before the shared broker receives them. Such refusals may have no timeline entry.

**Copy redacted summary** includes the signed event ID and aggregate version hash.
Relay hostnames are visible in the panel only. Unknown domain names, arbitrary
operation names, request payloads, credentials and account keys are omitted from
the export.

## Support napplet

The [bundled support napplet](../napplets/nap-support/README.md) reports reviewed
metadata using Available/Unavailable/Unknown. A tick describes the shell's
configured published-napplet profile, not full conformance or the current guest's
grant. Expanded details state concrete limits. Focused Keys and [foreground finite video and bounded MP3
Media](media-playback.md) have bounded profiles. FS provides scoped documents and a shared device file picker. Gamepad provides focus-scoped controller input under the [pinned draft](https://github.com/napplet/naps/blob/0b28f77e3dfa0f07dd7c0f9d61a7090ee99f3a5e/naps/NAP-GAMEPAD.md). Selected
Outbox operations use the reviewed Outbox grant. Raw Relay uses its own grant.

The bundled diagnostic packages the reviewed profile as JSON in its verified HTML.
It reads per-napplet permissions through standard discovery. Without that report, standard
discovery means Available/Not offered **for this napplet**. Incomplete or failed
discovery remains Unknown; late readiness refreshes the display. A timeout or
withheld permission is not proof that the shell lacks an implementation.

The catalogue is a reviewed snapshot of registry entries and open proposals, not
an exhaustive protocol registry or approval to implement a draft. Availability
metadata is not a live operation test. Change the support-profile revision when
availability, supported operations or limits change; display-only corrections
that preserve authority do not require a new fingerprint.

## v0.7.1 review

The Lists review fingerprint advances to `public-private-list-mutations-v2`.
Napplets requesting Lists require review again before using the added public
membership operations. Existing bookmark entries and independent grants remain
in storage. The diagnostic reports the larger Common follow replacement frame
and the per-value and per-namespace storage limits.

## v0.4.0 capability scope

FS imports one selected device file into private napplet Documents. Gamepad input follows the focused napplet. Neighbor supports foreground phone pairing, invitations and approved sharing. FIPS is a Bluetooth transport for Neighbor. NAP-COUNT queries the first configured network relay. Exact requests require a response that establishes an exact count. A relay that omits accuracy information can supply an estimate only when the Napplet permits it. Payments and additional FIPS transports remain outside this release.

## Game controllers

A requested and approved Gamepad domain exposes `window.napplet.gamepad`.
Previously saved grants keep their reviewed domains until the user approves the
new access. Published games that use `navigator.getGamepads()` receive the same
focus-scoped input through the browser compatibility binding.

Android reads logical button and motion events through the activity window.
iOS reads Game Controller profiles. Each platform shares one controller inventory
across open napplets. Connected controllers keep their slots, including when
another napplet takes focus. Inactive subscribers receive connection updates with
zeroed sticks, buttons and timestamps. Ending a session removes its subscription.
The [conformance checks](conformance.md#gamepad) cover the protocol and both web
engines.

## Neighbor

A published napplet with the Neighbor grant can see the neighborhoods its active
account carries and which of its own peers are reachable. Each napplet gets its
own opaque neighborhood and peer addresses. The shell owns Bluetooth permissions,
code comparison, saved phones and incoming invitations under **Settings → Nearby**.
A new pairing and a new invitation to a named neighborhood each have their own
confirmation. Invitations connect over Bluetooth on their own; **How phones connect**
holds the manual connections. The foreground Bluetooth transport works without a shared Wi-Fi
network. Android's discovery flow requires Android 12 or later.

In FIPS-enabled builds, **How phones connect → FIPS over Bluetooth** starts a foreground
Bluetooth discovery session. Two Hypergolic users can compare the code on their
phones and confirm the connection before napplets exchange data. The FIPS node
uses a fresh identity for each discovery session. Closing the connection or
backgrounding Hypergolic stops discovery. The [FIPS build and transport notes](../native/fips/README.md)
describe the native integration.

In **Settings → Nearby**, **Invite someone** shows a QR invite for a named
neighborhood and **Join with a code** scans one. An NFC-capable Android phone can also present
the same invite as a tag for a supported reader. Both paths work locally and
require the same Bluetooth peer check and a Join or Decline review. If the sender uses an
older build, or already has a pending invitation for that neighborhood, open
**Invitations** in Nearby to review and join the pending invitation. Closing that
review leaves the invitation waiting. Only **Decline** refuses it. The inviting
phone then follows the other phone's decision. Closing the
invite invalidates it. A newly issued code can be redeemed once and expires after three minutes, the Bluetooth pairing window. Earlier codes keep their original expiry.
Camera and NFC access belong to the shell. Napplets keep their existing Neighbor API.

A napplet uses Relay and Outbox for events, Resource for hash-verified files, and
Upload for reviewed transfers. Each requires its own grant. An address can name
a whole neighborhood or a single peer. Group traffic can be forwarded to other
carriers of the same neighborhood. Direct traffic ends at the selected peer.
Disabling Nearby or leaving a named neighborhood retires its addresses.

Each neighborhood also has independent **Send napplet updates** and **Receive napplet
updates** switches. Both start off. Sharing publishes a newly installed version's
original signed manifest and serves the files it names. Receiving stages a newer
verified version of an installed napplet for the usual update and capability
review. Root publications are matched by publisher and kind. Named publications
also match the signed identifier. The newest timestamp wins within each slot,
with the lowest event ID breaking a tie. Snapshots keep their exact event IDs.
Opening the review from a neighborhood works offline.
[Napplet-updates extension](https://github.com/napplet/naps/blob/e17ceb62a74f6bbbc29b80cce014ddaee9fb9b6b/naps/NAP-NEIGHBOR.md#napplet-updates-extension)

## Verification

Run `pnpm run test:capabilities` and the support napplet's documented checks.
Exercise first review, denial preservation, legacy grants, unchanged reopen and
changed-profile review. Browser discovery does not prove native execution or
complete conformance. Full Phase 2/3 acceptance remains open; see [testing](testing.md).

### Event counts

A napplet granted Count can call `window.napplet.count.query(filters, options?)` independently of Relay access. Hypergolic sends one NIP-45 COUNT request to the first configured network relay. Several filters form one OR query. The mobile profile accepts up to four filters with explicit public kinds and a tag, event ID or author constraint. It declines filter limits and broad or private queries.

An exact result requires the relay to explicitly report `approximate: false`. NIP-45 allows an estimate to omit its accuracy marker. An exact request receives `exact-count-unavailable` in that case. A relay-certified zero is a successful count. Estimates carry an uncertainty marker. A caller can request a 256-byte HLL sketch when the relay supplies one. The runtime uses the query's accuracy options for transport failures as well as relay replies. The result omits relay addresses and event payloads, including information supplied alongside a count by a relay. Network relay preferences stay private. [NAP-Count draft](https://github.com/napplet/naps/blob/9353a0c6c02c595f7e65ebd6df3802a7a45fc6bf/naps/NAP-COUNT.md) · [NIP-45](https://github.com/nostr-protocol/nips/blob/master/45.md)
