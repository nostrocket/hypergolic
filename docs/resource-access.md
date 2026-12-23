# Bounded resource access

Phase 2.3 implements a selected profile of [NAP-RESOURCE at ae5b9c6](https://github.com/napplet/naps/blob/ae5b9c64ab8a4d8909f288829a01e99d6bd713bc/naps/NAP-RESOURCE.md). Domain admission does not promise every resource scheme, codec or delivery model.

## Public contract and authority

Guest SDKs call the Kehto injected resource facade. It accepts the SDK 0.27.2 URL-list form and the SDK 0.33.0 single-resource and per-item hint forms. [SDK 0.33.0 Resource wrapper](https://github.com/napplet/web/blob/efd5aa103359f1b150dfbb8870fa23e90fbc5540/packages/sdk/src/config.ts) The pinned Kehto shell/runtime patches route only `resource.info`, `resource.bytes`, `resource.bytesMany` and `resource.cancel` through ACL/firewall admission to the original native recipient.

Requests contain `type` and a bounded opaque `id`. Single-resource requests add `url` and optional `servers`. Batch requests add either an ordered `urls` list of strings or an ordered `requests` list of objects with the single-resource fields. Successful wire replies carry canonical padded base64 and a sniffed `mime`. The SDK validates the encoding and returns complete `Blob` objects. Success is the request type plus `.result` and matching ID; failure is the request type plus `.error`, matching ID and canonical error string. Cancel uses the original ID, has no ACK, is idempotent, and the SDK suppresses late results. Individual bulk failures preserve input order and successful siblings. A cancelled root cancels the whole bulk request.

Caller scope, fetch options, cookies, authorization headers, response headers/status, byte ranges, streams and progress are absent. Correlation IDs confer no authority. The native registry captures identity epoch, publisher, app/version, instance, renderer generation and granted domains. The production broker checks that immutable registration, owner lifetime and claimed native lease before work and delivery. Close, identity transition, replacement and renderer loss revoke the old broker, memory cache and pending/private byte handles. Background revokes native in-flight leases before the React Native lifecycle mirror.

Native Resource GETs identify the client with the fixed Hypergolic Resource User-Agent and its public project URL. The header contains no device, account, or napplet identifiers. [Wikimedia Foundation User-Agent policy](https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_User-Agent_Policy)

A resource grant permits any validated public HTTPS hostname. Each connection resolves and checks all addresses, rejects private/mixed results, pins a permitted address, and verifies TLS against the hostname. HTTPS URLs reject credentials, IP literals, local/private aliases, fragments and malformed controls. A Resource grant authorizes these native routes. The [browser boundary](native-contract.md#artifact-and-browser-boundary) has separately documented networking limits. Its inner CSP admits Blob image/media previews only when resource is granted; the trusted CSP remains the leading head policy before all preludes.

The [default Resource policy](https://github.com/napplet/naps/blob/ae5b9c64ab8a4d8909f288829a01e99d6bd713bc/naps/NAP-RESOURCE.md#default-resource-policy) requires SVG conversion to PNG or WebP. Hypergolic returns PNG pixels for supported static SVG illustrations. Conversion runs in a fresh, network-free WebView with no native bridge. The converter accepts up to 256 KiB of UTF-8 input, 4,096 descendants and 1,024 pixels per dimension. It supports basic shapes, paths, groups and gradients. Unsupported features such as scripts, external images, stylesheets and animation fail that item. The converted PNG counts toward the ordinary cache and delivery limits. The conversion deadline is four seconds. Other supported items retain their order in a mixed batch.

Some podcast hosts split the `Connection` options `close` and `Transfer-Encoding` across two lines in a chunked response. The bounded Resource reader accepts this specific pair in either order. Duplicate framing headers, competing lengths and other repeated connection options still fail. This exception does not change the media or signed artifact readers.

## Selected schemes

| Scheme | Behavior |
| --- | --- |
| `https:` | Native bounded HTTPS GET, at most two public HTTPS redirects under the original deadline. [NIP-05 name records](people.md#public-discovery) at `/.well-known/nostr.json` allow no redirect and bypass the Resource cache. Every hop repeats URL, DNS/address and TLS checks. Loop, private destination, mixed DNS, downgrade, credentials and hop overflow fail closed. |
| `blossom:sha256:<hash>`, `blossom:<hash>[.<extension>]` | Fetch by lowercase SHA-256 from configured HTTPS origins and verify the complete bytes. Advisory `servers` and URI `xs` hints move exact matching configured origins earlier in the search. Unmatched hints confer no destination authority. The extension has no effect on the verified MIME type. |
| `nostr:note…`, `nostr:nevent…`, `nostr:naddr…` | One query through the configured shell relays; strictly verify the signed event/filter and return UTF-8 JSON. Do not follow content URLs, relay hints, decrypt or recursively resolve. Kinds 4 and 1059 are denied. This is a selected public-event representation, not generic encrypted-resource support. |
| `data:` | Decode through the trusted broker, then apply the same byte/MIME limits. MIME labels are untrusted. |
| `hashtree:nhash…`, `nhash…`, `htree://nhash…[/path]` | Read an immutable raw or chunked file, or traverse a directory path to a file. Each stored object is fetched by SHA-256 from the configured Blossom origins. |
| `htree://<publisher>/<tree>[/path][#k=<secret>]` | Resolve a signed mutable root using configured Network relays, then read its verified objects from those Blossom origins. Supports an npub or 64-hex publisher and optionally a link-visible key. |

### Hashtree reads

A newly reviewed Resource grant enables this profile. A saved older grant keeps
its previous schemes. An empty path requests a raw file. A path supplies directory
context for traversal. Each link supplies the type of its child. File manifests
are assembled in order, and the final plaintext must match the declared size.
The reader accepts plaintext, CHK and randomized AES-GCM objects. It verifies
the stored digest before decryption and the plaintext hash for CHK. Keys stay inside the shell. Directories and directory fanout remain unavailable. [Hashtree references](https://github.com/mmalmi/hashtree-spec/blob/778161107038240ae2fe2c79013b750ce417b966/specs/references.md) · [Object encryption](https://github.com/mmalmi/hashtree-spec/blob/778161107038240ae2fe2c79013b750ce417b966/specs/chk-encryption.md)

Mutable reads select the newest verified kind 30064 or labelled legacy
kind 30078 event for the exact publisher and tree name. Equal timestamps
use the lowest event ID. An encoded slash stays part of its tree name when
segments are decoded. The shell queries the root afresh for every mutable
read. It supports public CHK keys and link-visible XOR-masked keys.
The share fragment and recovered key stay local. Storage sees only
verified content hashes, and relays receive the author, root kinds and tree
name. Owner-only `#private` roots require a separate decryption permission
and return `blocked-by-policy` in this profile. Read requests reject
query strings and creation-only `#link-visible`. The report advertises
both `htree` and `hashtree`. [HTS-01](https://github.com/mmalmi/hashtree/blob/06cf2af1929b58caea2b39012043fb21e6b75444/docs/HTS-01.md#7-mutable-roots-via-nostr) · [URL encoding](https://github.com/mmalmi/hashtree/blob/06cf2af1929b58caea2b39012043fb21e6b75444/docs/URL-ENCODING.md)

The existing file size, MIME, lifetime and cancellation limits apply. Each item
allows up to 64 storage GET attempts. Each native GET retains at most 10 MiB.
The shell copies at most 20 MiB of response bodies per item, counting hash mismatches.
It checks the remaining allowance before reading native chunks. Failed network
attempts may transfer additional bytes within the per-GET limit and deadline.
Manifests are bounded to 128 KiB, 256 links and 8,192 MessagePack values.
The reader supports 12 path segments and eight levels of file manifests. A failed read returns no partial file.

New download settings seed `https://blossom.primal.net`, `https://cdn.satellite.earth` and `https://blssm.us`, in that order. The same list is selected by the explicit **Restore download defaults** action in trusted Settings. Every saved schema1 list is preserved, including the original two defaults, custom orders and an empty disabled list; there is no automatic migration. Up to four distinct public HTTPS origins are saved in the dedicated native SQLite settings database. These public device settings apply across identities and persist after restart. They do not select an upload provider. Unavailable settings disable Blossom without blocking identity startup or other resource schemes.

The hash-and-extension form follows the bare [BUD-10 URI at b5bd280](https://github.com/hzrd149/blossom/blob/b5bd2801d1763aa635fc8fea7a76597e0eb18990/buds/10.md). The deployed bare-hash form also works. Each request target accepts up to 16 explicit server hints and up to 16 URI `xs` hints within the 8 KiB URL limit. Each hint is limited to 512 UTF-8 bytes. URI hints accept a bare hostname or an HTTPS origin after query decoding. Origin syntax excludes credentials, encoded hosts, paths beyond the root, queries and fragments. Unusable URI hints are ignored, and `as` and `sz` do not affect resolution. The search still attempts at most four configured HTTPS origins. The first two defaults follow the [BUD-01 examples pinned at b5bd280](https://github.com/hzrd149/blossom/blob/b5bd2801d1763aa635fc8fea7a76597e0eb18990/buds/01.md); the additional mirror is an explicit host default, not automatic adoption of publisher hints. Unhinted requests use the configured order; matching hints may still prefer an already configured origin. Actual third-position availability and deadlines require fresh native receipts. The bounded redirect profile was selected after a canonical Primal hash URL returned HTTP 302 to public object storage. The original zero-redirect candidate could not complete that real download. Published HTML retrieval uses a separate 20 MiB profile and verifies the signed artifact hash.

Resource response headers never reach guests. Repeated informational headers, such as the two `x-goog-hash` values observed on the audio sample, are ignored; repeated framing, encoding, redirect or connection fields remain denied. Header/body framing bounds remain independent. Compression is not supported. This follows the need to avoid ambiguous message framing while allowing irrelevant repeated metadata; see [HTTP field semantics](https://www.rfc-editor.org/rfc/rfc9110.html#section-5.2).

## Engineering bounds

| Bound | Selected value |
| --- | --- |
| Complete file / successful bulk aggregate | 10 MiB |
| URLs per bulk call / explicit hints per resource / URI `xs` hints per resource | 8 / 16 / 16 |
| URL / data-URL bytes | 8 KiB / 64 KiB |
| Concurrent retrievals per realm / process | 2 / 4 |
| Waiting retrieval targets per realm / process | 6 / 16 |
| URL attempts per realm per minute, including cache hits | 60 |
| Memory cache per realm / process | 30 MiB / 50 MiB |
| Cached entries per realm | 64, exact URL or verified Blossom hash, LRU eviction |
| Reuse of an ordinary `https:` response | 60 seconds after it was stored |
| Cumulative delivered bytes per loaded realm | 50 MiB, monotonic until revocation |
| Root / requested URL deadline, including all Blossom mirrors | 20 seconds / 15 seconds |
| Private carrier chunk / transfer lifetime | 256 KiB / 15 seconds |
| Private staged handles per realm | 8 |
| PNG, GIF, JPEG, WebP header dimensions | nonzero, at most 4096 per axis |

These are bounded implementation candidates tested for this profile, not a user-approved universal prohibition on larger resources. Streaming and large-file delivery remain unresolved separate work. Uncached targets wait in a bounded queue when active retrieval slots are occupied. The runtime still accepts at most four pending Resource calls per realm; each bulk call has two workers. Six waiting targets therefore accommodate that accepted fan-out behind the two active slots. The process queue holds at most sixteen targets. Overflow returns `quota-exceeded`; no native work is started for overflow or cancelled waiting targets. Each realm keeps FIFO order, and eligible realms rotate after each admission. The original 20-second root deadline includes waiting; the 15-second URL deadline starts at admission. Exact request authority, cancellation and the original deadline are checked again before retrieval. A changed Blossom settings snapshot rejects queued Blossom work before fetching. Cancelled resolvers that ignore abort retain their active concurrency reservation until they actually settle; waiting cancellation cannot free an active resolver's slot.

Native retrieval uses small metadata and app-only chunks. A separate host transfer pool binds opaque one-use cursors to the captured realm. The adapter reconstructs and checks the complete bytes and MIME before encoding the public reply. The guest binding constructs the Blob from the decoded bytes. No public resource message can access the private `resource.__chunk` transport. The ordinary 2 MiB JSON message ceiling remains intact.

Resource requests and private chunks share the [runtime read queue](capability-contract.md#runtime-read-admission) with neighborhood reads. Waiting consumes the original bridge deadline. The four ordinary and twelve deferred receipt limits and deferred flags are unchanged. The adapter rechecks recipient lifetime and cancellation immediately before posting. Cancelling a Resource operation removes its queued chunks and leaves neighborhood reads with the same ID intact. Cancelling an initial request before posting performs no native read. Disposal rejects queued work and clears its timers.

MIME comes from bytes. The profile admits bounded PNG/GIF/JPEG/WebP headers, WAV/MPEG audio, selected MP4/M4A brands, PDF, fatal UTF-8 text, valid JSON, [GLB v2](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#binary-gltf-layout) and [gzip](https://www.rfc-editor.org/rfc/rfc1952.html). GLB uses at most 16 chunks and a valid UTF-8 JSON asset declaration of at most 2 MiB. Gzip headers are bounded to 64 KiB. The runtime delivers both formats as opaque bytes. Guest code owns model decoding and decompression. Active HTML/XML/raw SVG and unknown/malformed bytes fail. Header parsing is not full codec validation. JPEG dimensions follow [T.81 frame headers](https://www.w3.org/Graphics/JPEG/itu-t81.pdf); WebP canvas dimensions follow [RFC 9649](https://www.rfc-editor.org/rfc/rfc9649.html). Codec support and malformed-media behavior require target-platform evidence. Resource SVG conversion runs before delivery. Raw SVG is never returned.

Each public HTTPS RSS or Atom read checks the current network response so a refresh can see changed episodes. The shell returns the original feed bytes, preserving any publisher-supplied `xml:base`. A batch result identifies the requested URL. Neither form returns redirect destinations. The Resource cache still applies to other supported formats.

## Map PBF resources

The shared app/runtime byte classifier recognizes two specific core schemas,
without trusting filenames or upstream MIME headers:

- Fontnik Protocol 1 glyphs return `application/x-protobuf`, based on the immutable
  [glyph schema blob](https://api.github.com/repos/mapbox/fontnik/git/blobs/6930b47a2b49aac58ddf98a02d4bd57185a6ee33).
  Stacks need UTF-8 name/range and complete glyph metrics. A range covers 256
  codepoints, aligned to 256, within Unicode. IDs are unique within each stack.
  Nonempty SDF bitmap lengths match the metric size plus the schema's 3 px border;
  dimensions are at most 4096. At most 16 stacks / 256 glyphs per stack are accepted.
- [MVT 2.1 core schema](https://github.com/mapbox/vector-tile-spec/blob/21ff2cbd83c241d0ecdce0c782ecc08a565e713b/2.1/vector_tile.proto)
  returns `application/vnd.mapbox-vector-tile`. Each layer has explicit version 2,
  a unique UTF-8 name and positive extent. Known typed values, feature type,
  required geometry presence, integer framing and attribute dictionary references
  are checked. Both packed/unpacked repeated integers are accepted.

Names are bounded to 1024 UTF-8 bytes, other strings to 64 KiB. There are at most 256
layers, 65,536 parsed fields and 1,000,000 varints per classification (including the
bounded second pass that validates dictionaries). Nested views share the CPU
budget and original bytes; no geometry/bitmap buffer is expanded. Unknown fields,
groups, extensions and unsupported versions fail specific format recognition.
This is a selected core profile, not a general Protobuf MIME fallback.

MVT commands, polygon topology, projection and rendering remain guest decoder
responsibilities. These checks do not establish a valid rendered map or recover
missing public assets. Existing active-document handling, fetch/hash checks,
size/quota/rate/concurrency, cancellation and caller/cache binding are unchanged.
The existing gzip classifier still returns opaque gzip bytes; this change does
not add automatic decompression or trust Content-Encoding.

For ordinary public HTTPS byte requests the host and runtime can also recognize UTF-8 RSS and Atom envelopes up to 2 MiB. A recognized feed is returned as inert bytes labeled `application/rss+xml` or `application/atom+xml`. The classifier rejects DTDs, entity declarations, embedded script, SVG and HTML elements and processing instructions other than an initial XML declaration. It checks the outer structure only. The guest must parse the document safely, validate items and independently request any enclosures. The response does not report a redirected base URL. Image-only, content-addressed and update delivery do not use this feed classifier.

Validated map PBF framing is recognized before the text-prefix probe: protobuf field and length bytes can decode as whitespace followed by `<`. Unrecognized HTML/XML/SVG still fails the active-document check; a text prefix alone cannot override a complete known binary structure.

## Cache and playback lifetime

Queued targets recheck their session cache after admission and authority/settings
validation. A successful fetch is validated and cached before its concurrency
slot is released, allowing waiting duplicate URLs to reuse complete bytes.
Each read retains its own cancellation and native authority, receives a separate
byte copy, and consumes the existing rate and delivered-byte budgets. In-flight
requests do not share authority or cancellation; failed or aborted fetches cannot
populate this cache.

Ordinary `https:` responses are reused for up to 60 seconds. The next read after that fetches the address again, and a failed refresh returns the error instead of the old bytes. A device clock moved backwards also ends reuse. `nostr:naddr…` reads always query the relays, because their author can replace the event. RSS, Atom, NIP-05 and mutable Hashtree reads are never reused either. Content that cannot change under its address stays cached for the realm: Blossom files, immutable Hashtree files, `nostr:note…`, `nostr:nevent…` and `data:`.

Cache and Object URLs live only while that napplet realm is loaded. Equivalent Blossom references share verified bytes by hash. Disabling Blossom blocks cached Blossom delivery too. Switching preserves its cache and place; cold launch refetches. Revocation clears the cache and private transfers. SDK URL helpers revoke on release, including revocation before asynchronous readiness; late completion cannot allocate a fresh URL.

The [NIP-5D conservative baseline](https://github.com/dskvr/nips/blob/c56ab13d448b9995db58885813e9901569a96218/5D.md#L294-L298) disables media. Hypergolic keeps that default unless the guest has Resource or Media. Either grant allows `media-src blob:` for local playback, including napplet-owned players. This permits guest-created blobs as well as broker results. It does not allow HTTP(S) media sources or relax `connect-src 'none'`. A baseline comparison will flag this deliberate difference even for a Resource guest that only requests images.

Audio/video uses complete grant-scoped Blob bytes. Trusted native focus/background handling pauses playback; the guest prelude rejects inactive/autoplay attempts and requires a fresh trusted gesture to Play. Returning retains position while loaded and waits for manual Play. iOS enables inline playback and disables AirPlay/Picture in Picture. A Web Audio context connected to a guest game also suspends when the card loses focus. The next focused user gesture can resume a context that was running. Android WebViews with per-view muting support also mute the renderer while the card is inactive. Closing/replacement destroys the player. No background player, direct network media, stream or OS attachment-save workflow is claimed.


## Testing

Final Android/iOS acceptance remains open. See [testing](testing.md) for the unified requirement matrix, current quality gate, evidence limits and full standalone campaign.

Run `pnpm run test:resources`, `pnpm run typecheck`, `pnpm run test:capabilities`, `pnpm run runtime:test` and the [native resource guide](../tests/native/resource/README.md). Preserve exact reference bytes/digests, complete Blob MIME/length, source/runtime/fixture/artifact seals and actual rendering/playback/input. Cover Blossom/Nostr/settings/cache, cancellation/private handles, DNS/TLS/redirect/size/MIME/flood/quota, account/replacement and live-player close/death on both published and embedded routes. Header recognition is not full codec safety or decode proof.
