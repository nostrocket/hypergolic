# Suite intent interoperability

v0.7.0 Phase 4 companion audit, 15 December 2026. The audit covers the product guests in the [first-party repository](https://github.com/macro88/napplets), including the separate Activity and People branches. Grants below are requested domains from the build manifests. A signed manifest describes a publication. The shell still verifies the exact artifact and reviews the requested access.

## Contracts

- **Profile viewer.** People and Notes invoke `napplet:profile/open` with `{pubkey: "<64 lowercase hex characters>"}`. The receiver declares `["z","profile"]` and `["i","napplet:profile/open","pubkey"]`. Both callers let the shell select the viewer. The payload contains the public author key alone.
- **Short-note reader.** Activity invokes `napplet:note/open` with `{target: {type: "event", id: "<64 lowercase hex characters>"}}` for a kind-1 reply. The receiver declares `["z","note"]` and `["i","napplet:note/open","target"]`. Notes validates the payload and opens the exact event as the selected note, with navigation to its parent and thread root. It can receive during startup or in an open instance. The same Notes thread view handles locally opened notes.
- The parameter names come from the signed tags. The nested event reference is a suite payload convention. The pinned draft leaves payload validation to the recipient and defines no event-kind negotiation. A successful call means the runtime accepted responsibility for delivery. Use the recipient screen to establish that the event was found and displayed. [Pinned NAP-INTENT](https://github.com/napplet/naps/blob/005a70fd3e3f80f8221219c298c3a74170735b82/naps/NAP-INTENT.md) · [Hypergolic intent routing](intent-inc.md)

## First-party manifest and call audit

| Napplet and source | Declared inbound intent | Outbound calls and fallback | Required and optional domains |
| --- | --- | --- | --- |
| **Profile** at `2378d0c` | Signed `profile/open(pubkey)`. Reads the requested public profile through Outbox, including when signed out. Exact-topic INC receipt remains for older shells. | No outbound Intent. Shares its own public key as an npub and QR code. Reads verified public zap receipts in its Zaps tab. | Required Identity and Outbox. Optional Common, INC, Intent, Link, Resource, Theme and Upload. |
| **Notes** at `09b8163` | The unsigned build declares `note/open(target)`. It looks up the exact event by ID and shows an unavailable state if the kind-1 note cannot be read. Signed alpha releases predate the declaration. | The author byline requests `profile/open(pubkey)`. When the review or viewer is unavailable or refused, the reader can view the author's notes locally and return using Back. Profile opening does not transmit drafts, bookmarks or follows. | Required Identity, Outbox and Storage. Optional Common, Intent, Lists, Relay, Resource and Theme. |
| **People** at `42b59f8` | No advertised receiver. | **Full profile** requests `profile/open(pubkey)`. Its local person view remains usable if the request is refused or Intent is unavailable. Public websites use Link. Private groups and contact details remain local. | Required Identity, Outbox and Storage. Optional Common, FS, Intent, Link, Lists, Relay, Resource and Theme. |
| **Activity** at `15fe2d3` | No advertised receiver. | Checks for a note reader offering the exact `target` parameter, then requests `note/open(target)` for the selected kind-1 reply. If unavailable or refused, the selected exchange and draft stay usable inline. The no-compatible-handler path stays in Activity without entering the shell's Discover review. NIP-22 article and video comments remain inline. Zap rows are receipt displays. | Required Identity, Outbox and Storage. Optional Common, Intent, Relay, Resource and Theme. |
| **Podcast** at `fdb915d` | No advertised receiver in source or signed 0.2.0. | No Intent calls. The guest plays episodes through Media. Shared moments carry a public episode link and start time as text, and the in-app importer looks up the exact episode before offering playback. No callable episode, queue or timestamp contract was verified. | Required Media and Storage. Optional Keys, Outbox, Resource and Theme. |
| **Discover** at `34a7c44` | No advertised receiver in source or signed alpha.1. | Opens a verified napplet publication address through Link and the shell's launch review. Details retain the address when Link is unavailable. No guest Intent call or default selection. | Required Relay. Optional Link, Lists, Outbox, Resource and Theme. |
| **Shortwave** at `95b00f4` | No advertised receiver in source or signed alpha.2. | Uses Neighbor to list and invite peers into rooms, with the guest's own message queue. Opening a public target does not confer private room access or authorize sending. No Intent calls. | Required Identity, Neighbor, Outbox and Storage. Optional Theme. |
| **NAP Support** bundled with Hypergolic | No advertised receiver. | Opens specification links through Link and displays the address if opening fails. The shell's compatibility labs are test fixtures and do not establish suite app contracts. | Link for opening source pages. |

The Profile alpha.1 publication has verified event ID `260c0022cd659e56261edfed046d1e8755bff8bcb22c7d6189a042fe2e5c3d6e` and exact HTML SHA-256 `f907be8ab31c91480c3d931cf3187abb5b53232634416d745958e58ec61d5987`. The signed Notes alpha.1 and alpha.2 artifacts both verify, and both lack the note role, the action tag and the Intent domain. The Phase 4 candidate is unsigned. Activity and People were evaluated using their unsigned local builds.

## Independent publications

A read-only kind 5129, 15129 and 35129 role query reached end-of-stored-events on nos.lol and relay.primal.net. The other two queried relays did not return results. Returned events were signature-verified. This is a scoped observation of those relays on 15 December.

| Publication | Observed contract and decision |
| --- | --- |
| **Writer card** | Independent profile viewer by Sandwich Farm. Its signed event `4209a2aca1dfb0d7ea645fc3efcde05f4b1b5b3c2cfb740b32b0d41f91fde420` advertises `profile/open(pubkey)`. It requires Relay and requests optional Intent. The exact HTML from its signed Primal mirror matched SHA-256 `f9ab9d499cdb2c022a79a2925a14d83133b3d2aaffd98533af43543831f75a32`. Its installed delivery callback validates and opens the supplied public key. [Source project](https://github.com/sandwichfarm/bignot.es) |
| **Note Reader** | Independent note viewer by Hyprgate. Its signed event `68e60eb4d5489131d7faf13bbdef2ebc31efd75e91c07809854cae3e34f604ef` advertises `note/open` with an empty parameter list. The earlier shell trial passed a NIP-19 note reference. This manifest is an incompatible default for Activity's `target` request. Other observed note viewers also advertised an empty parameter list. [Source project](https://github.com/hyprgate/web/tree/master/napplets/note) |
| **Reader** and **Listen** | Sandwich Farm advertises `article/open(naddr)` and `article/listen(naddr)` for addressable articles. The current Activity action opens an exact reply event. The article handlers do not advertise an exact reply or comment parameter, so article comments continue to use Activity's inline exchange. [Source project](https://github.com/sandwichfarm/bignot.es) |
| **Direct Messenger** | Hyprgate's signed declaration advertises `dm/open` with an empty parameter list. No first-party caller or shared private-group payload was verified. Message has no suite guest in this release. [Source project](https://github.com/hyprgate/web/tree/master/napplets/direct-messenger) |

The same query found no signed matching `note/open(target)` alternative, and no video, podcast or zap role. No first-party dispatch currently opens an article, video, episode, DM or payment. A zap receipt is public activity data. Initiating a zap requires a separate user action and verified payment convention.

## v0.7.1 reader checks

Routing tests exercised two signed fixture publishers advertising
`note/open(target)`. Each was selected as the default in turn, and each
received the exact event reference once after its cold instance registered.
The Activity browser suite separately passed the caller's actual payload to
the built Notes reader and an offline alternative fixture in Chromium and
WebKit. Both displayed the selected answer with a parent and a newer sibling
present. Denial and a busy reader returned focus to the existing draft.

This checks the contract in controlled hosts. A separately published
replacement reader and native device verification remain outstanding.
The note role still cannot advertise kinds for article and video comments,
which stay in Activity's inline exchange.

## Evidence and remaining acceptance

The Chromium and WebKit suites passed on the built artifacts, with 112 Notes, 52 Activity and 52 People tests. They cover exact profile-call arguments, Notes cold and warm receipt with parent and root context, a matching Activity reader alongside a differently declared candidate, and the inline fallback. People passed without an intent code change. All three passed their guidance and type checks and builds. Each guest conformance run passed eight checks and skipped six, covering five signed-manifest checks and one lifecycle teardown check.

The Phase 4 Notes HTML under test has SHA-256 `f6dc9acc399689ea8488cbf516ae6eab455e17ac28709252e0a5891b0e168748`. Companion results cover guest behavior in browser fixtures. Release acceptance still needs the signed new Notes artifact, matching independent-reader agreement, the exact content on Android and iPhone, and the same guest on another conforming shell. The independent Writer card manifest and bytes are available for the native replacement journey.
