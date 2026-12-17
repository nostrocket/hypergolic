# Published napplet network boundary

For a named publication, the trusted loader verifies the signed kind-35129 manifest and exact publisher/`d` coordinate. For a snapshot it verifies the kind-5129 manifest and exact event ID. In both cases it checks the original HTML bytes. Replies remain untrusted. App-only native WSS and HTTPS serve Settings `naddr` entry, pinned reopening and the published workspace.

## Destination policy

Classify every resolved address before connecting. Empty or mixed public/private answer sets fail. Reject private, loopback, link-local, documentation, multicast, reserved/transition blocks and IPv4-mapped IPv6, including some globally reachable special-purpose addresses conservatively. On IPv6-only networks, the native transport rejects DNS64 answers in the well-known `64:ff9b::/96` translation prefix. IPv4-only services reached through that prefix are unavailable. The policy's recorded range basis is the IANA [IPv4](https://www.iana.org/assignments/iana-ipv4-special-registry), [IPv6](https://www.iana.org/assignments/iana-ipv6-special-registry) and [IPv6 address-space](https://www.iana.org/assignments/ipv6-address-space) registries; recheck mutable registries before release.

Published artifact HTTPS starts at the signed SHA-256 path and admits up to 20 MiB of original HTML. It can follow up to three HTTPS redirects under the original deadline. Each hop requires a credential-free public DNS hostname, a freshly vetted numeric address and TLS verification for that hop’s hostname. Loops and compressed response bodies fail closed. iOS uses bounded content-length or chunked framing and receives 8 KiB at a time. Cancellation or deadline expiry closes the connection. Android uses the platform TLS socket. iOS uses [Network.framework](https://developer.apple.com/documentation/network/nwconnection) and an [original-hostname policy](https://developer.apple.com/documentation/security/secpolicycreatessl%28_%3A_%3A%29). No host-selected trust override exists in ordinary builds.

Android DNS has one bounded worker and a four-slot queue; a platform resolver ignoring interruption may outlive cancellation but cannot create an unbounded queue. iOS HTTPS/WSS can try another address from the same fully vetted answer set only before ready. No post-ready request/session failover; attempts share the original deadline.

## Relay integration contract

Settings opens and saved revisions resolve through trusted Lookup relays. Reviewed catalog opens with Relay access also use the owner’s Network relays. Relay hints in an `naddr` cannot choose destinations. WSS uses the same all-address classification, numeric pinning and original-host TLS verification. Check the WebSocket accept value, mask outbound client frames and reject redirects, extensions and compression under [RFC 6455](https://www.rfc-editor.org/info/rfc6455/). Repeated unconsumed upgrade metadata is allowed after syntax/size checks; critical fields remain singletons. Native framing precedes JSON decoding or JavaScript delivery.

The bounded `REQ` captures exact publisher, kind35129 and `d`, with exact event ID on pinned reopening. Fanout is at most four native queries. Match the active subscription ID, collect initial EVENTs through EOSE, and end a connection on CLOSED, malformed/overflow data, timeout, cancellation or revocation. NOTICE grants no authority. The lookup authenticates each event against its requested coordinate before charging it to the shared candidate budget. The trusted loader verifies the selected manifest and artifact bytes. Relay framing follows [NIP-01](https://github.com/nostr-protocol/nips/blob/400d157c53264b8e58c7b3cdbd21ef546fb7a157/01.md). Lookup transport does not publish/sign. Exact bounded NIP-42 announcements are discarded without AUTH response; see [subscriptions](relay-subscriptions.md#optional-auth-announcements).

### Interrupted interactive reads

Home update review, saved pins that need the network, Settings and named links can
keep an unapproved lookup pending when the active path disappears. A new attempt
waits for 350 ms of stable foreground availability. One fresh attempt is allowed
after a path interruption or explicit native transport failure. This replaces
the ordinary peer retry for these requests. The installed and proposed manifests
share ten seconds of active work, including queue time, and thirty seconds
overall. A shorter caller lifetime wins. Cancellation, revoked access and changed
destinations invalidate the request. A refused or unverifiable result cannot
trigger automatic recovery. Download, review and installation have separate
lifetimes. An explicit Retry always starts a new review.

Recent anonymous lookup observations order the existing destinations within
one source. An authenticated match gets priority even if it was slow. A transport
failure lowers priority temporarily. Observations expire after a minute and
are discarded on invalidation. All selected peers must still be attempted for a
replaceable result. Neither the eligible set nor the winning revision is chosen
by response speed. No new sockets persist between reads. The [native reuse
trial](../tests/native/relay-reuse/README.md) is isolated from app traffic.

The local failure details contain stage and timing counters only. Connection,
first event and end-of-history times come from completed native reads, measured
from the start of the lookup. Each field is the earliest observed across peers.
Queue time sums individual waits and may exceed wall time when peers overlap.
A timed-out or rejected read may have no usable frame measurements.

## Published admission and updates

Hypergolic admits two signed shapes for named kind-35129 publications.

| Format | Signed HTML hash | Capability declarations |
| --- | --- | --- |
| Legacy single path | One `path /index.html <sha256>` tag and an optional matching `x <aggregate> aggregate` | `requires` |
| NIP-5D named | One two-field `x <sha256>` tag and a nonempty plain-text description in event `content` | `R` required and `O` optional |

Both formats require one exact `d` tag and the same signed-event, HTTPS and HTML validation. Hypergolic rejects mixed shapes and duplicate capability declarations, including a domain declared as both required and optional. Settings also opens a signed kind-5129 snapshot by exact event link. Root publications remain unsupported. See [supported publication kinds](published-open.md#supported-publication-kinds) for the entry points. Source and artwork metadata are independent of artifact admission. Modern `z` and `i` advertisements describe [Intent routes](intent-inc.md). Every dispatch still requires review and the recipient's approved Intent grant. [Audited NIP-5D draft](https://github.com/dskvr/nips/blob/c56ab13d448b9995db58885813e9901569a96218/5D.md)

The cache stores the original signed event and HTML. Native storage keeps its single-path aggregate so saved pins can reopen. For a modern release the runtime hashes the HTML, checks the result against the signed `x`, and registers that digest with Kehto. An older-format release uses the aggregate for registration. See [artifact identity](published-artifact-registry.md) and [guest transport](published-open.md#guest-transport) for the handoff to the running napplet.

Normal Lookup selects the newest eligible event across both formats and refuses distinct eligible revisions at the newest timestamp. A catalog link identifies a coordinate. The shell verifies the resolved revision before presenting it for review. For an unpinned named address opened through Lookup, if all initial attempts settle without candidates and some reads failed, the shell retries just those failed Lookup relays once. For catalog links with Relay access, the shell attempts every configured relay before retrying. While it has no candidates, a failed relay gets one retry in a free lookup slot after a matched empty reply or after all initial replies have settled. If the shared lookup deadline expires after every configured relay has been attempted, the shell can use candidate rows from replies that already reached matching EOSE. Outstanding work is cancelled. An incomplete empty lookup remains unavailable. An initial attempt gets up to two seconds. A retry can take up to five seconds for up to four configured relays. Larger relay sets share that time across batches, and the entire lookup still ends within ten seconds. A peer that times out releases a slot for the next selected peer. The newest eligible event across completed replies wins, with equal-time conflicts rejected. For an installed pin or immutable snapshot, one authenticated, exact event from a completed reply suffices and cancels outstanding native searches. A named lookup cannot use this shortcut.

### Published HTML

Publish UTF-8 with an HTML doctype. Hypergolic accepts explicit `html`, `head` and `body` wrappers or a document that omits all three. For example, this complete file places the title in the head and the paragraph in the body.

```html
<!doctype html><title>Field guide</title><p>Welcome.</p>
```

Close non-void HTML content elements explicitly. When using explicit document wrappers, include their end tags and quote any root and head attribute values. Mixed explicit and implied wrappers are outside the current profile.

Hypergolic hashes the original file bytes. For display, it installs the content security policy and napplet namespace in the explicit or implied head before the first publisher script runs. Well-formed leading comments remain ahead of that insertion point. [HTML optional tag rules](https://html.spec.whatwg.org/multipage/syntax.html#optional-tags)

Lookup retains an identical parsed-event JSON payload once across completed relay replies, within the existing 32-candidate and 2 MiB aggregate limits. Each relay still pays its original event, frame and byte limits before duplicate suppression. Equality of event IDs alone never suppresses a candidate: different content, signatures or other fields remain available to the loader's verification and revision checks. This is an in-flight result union, not a discovery cache or a freshness-policy change.

The trusted shell supplies the HTML SHA-256 from the verified manifest to the native HTTPS owner. Android and iOS check the original bytes and the complete UTF-8 HTML envelope before returning a short-lived body token. Each in-flight artifact download reserves 20 MiB. A 40 MiB total reservation allows the preferred origin and one signed mirror to run concurrently. Completed responses count at their actual length. Icons and avatars use the existing byte readers.

Native body tokens share a 96 MiB private file budget. The account cache copies verified bytes directly between SQLite files, including entries saved by older app versions. It retains up to 32 cold entries and 16 MiB of cold data per identity. Open cards, Home pins and staged artifacts take priority, up to 64 MiB per identity. A write that would exceed the protected budget preserves the existing pins. On admission, native code rechecks the account, registered session, HTML hash and aggregate before staging the one-use handle. The last owner releases the private body file. Identity revocation and backgrounding invalidate all temporary body tokens.

The native artifact path allows up to 15 seconds for HTTPS and a separate
15 seconds to claim the completed body. The app caps the combined fetch and
handoff at 30 seconds across all signed mirrors. The generic Blossom reader uses
15 seconds across mirrors. After 750 ms without progress, a second signed origin
may start. Streamed reads reset that timer on bytes received; the native download
port signals complete bodies. Only two reads run at once, using at most the first
eight signed hints, each bounded by the artifact size limit. An idle secondary
read gives the next origin a turn while the preferred origin remains eligible.
The first hash-verified body cancels competing reads. Cancelling the last caller
stops the shared transfer.

SQLite schema v4 stores revisioned first-open grants by user/publisher/stable app ID. A verifier-branded artifact and exact capability set require explicit review for new or changed grants. Stale decisions fail. Settings shows the publisher, signed event, required and optional domains, and any unavailable capabilities. The user’s approval grants only the supported domains from the two sets. Missing required domains produce a warning. Missing optional domains leave those features unavailable. Moving a domain between the two sets requires fresh review. The modern admission profile `hypergolic-native-2026-11-06-v1` requires a one-time review of grants remembered under older profiles. Declarations containing Intent use `hypergolic-native-2026-11-06-intent-v1` and need renewed review. Declaration sets containing Outbox, Keys or Media use revisions that compose when the same set contains more than one. A fresh open or update can reuse an exact old grant when its effective access matches the new profile. New authority requires renewed review. An exact saved pin can reopen with its previous effective access, including Outbox only when its old grant also includes Relay. Other declarations retain their existing profile. Declining that review preserves the prior grant and pin. Staging rechecks the admission throughout transfer. Both native hosts bind the exact grant before claiming a one-use artifact.

Existing pins retain their reviewed capability levels. Reopening or updating an app with LISTS, IDENTITY, RELAY or OUTBOX prompts when its review predates the expanded operations. The reviewed domains can expose batch recommendations, private bookmark changes, separately approved identity reads, encrypted Relay messages or durable Outbox delivery. Optional grants keep their previous level until the new review. The selected signer, separate consent and exact publication reviews still govern each operation.

A separate BLOB cache is scoped by user/publisher/app/exact event. After named resolution, a held verified artifact can satisfy the same account, epoch, publisher, coordinate, event ID and signed hashes. Disk hits recheck the original signed event and HTML. Every caller keeps its own relay selection and review; saved workspace rows are untrusted until pin and grant verification. Explicit update checks reverify the old pin and accept only a newer verified event for the same publisher/app. Review shows old/new event IDs; changed access requires separate consent. Decline preserves running pin/data. Acceptance cancels old signing, revokes its native session and stages fresh bytes under a new one-use session. A relay publication also needs live verified workspace/native-generation binding and exact operation review. Revoking a grant must revoke its live admission before restaging: identity/session epochs are checked, not a new database lookup per chunk. [Outbox](outbox-routing.md#published-admission) and raw Relay use separate grants.

## Owning checks

```sh
python3 tests/native/public-ip-classifier/run.py
python3 tests/native/android-published-https/runner.py
python3 tests/native/android-published-https-bridge/runner.py
python3 tests/native/published-body/run.py
python3 tests/native/published-https/run.py
python3 tests/native/published-https/tls_runner.py
python3 tests/native/websocket-frames/run.py
python3 tests/native/ios-published-wss/tls_runner.py
python3 tests/native/android-published-transport-device/runner.py --serial "${HYPERGOLIC_TEST_ANDROID_SERIAL:?Select a disposable emulator}" --output "${HYPERGOLIC_TEST_OUTPUT:?Select a new output directory}"
python3 tests/native/ios-published-transport-simulator/runner.py --simulator "${HYPERGOLIC_TEST_IOS_UDID:?Select a booted Simulator}" --output "${HYPERGOLIC_TEST_OUTPUT:?Select a new output directory}"
```

TLS proofs need local sockets/OpenSSL and controlled disposable trust inputs. `HYPERGOLIC_NETWORK_PROOF` gates iOS resolve/address/anchor seams; ordinary builds exclude them. `HYPERGOLIC_TLS_SIMULATOR_UDID` selects the same standalone TLS suites in a booted arm64 Simulator. Android shell-UID and standalone Swift binaries do not exercise Expo/app-UID/system-trust/lifecycle composition. Handshake/client-frame proofs also live under `tests/native/websocket-handshake`, `tests/native/websocket-client-frames`, `tests/native/android-published-wss` and `tests/native/ios-published-wss`.

## Testing

Final Android/iOS acceptance remains open. See [testing](testing.md) for the unified requirement matrix, current quality gate, evidence limits and full standalone campaign.

Require ordinary native first-open/cancel, two publishers, tampered/oversized artifacts, DNS/TLS/upgrade/redirect faults, background/revocation, exact-pin restart, real live update and full published fixture parity. The [live-update guide](../tests/native/live-update-publication/README.md) describes the v1/v2 harness; preparation is not a published update pass.
