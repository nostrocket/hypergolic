# Media playback

Hypergolic supports shell-owned and napplet-owned sessions under the [pinned NAP-MEDIA draft](https://github.com/napplet/naps/blob/7806f438530251fce5129f8e6239d6b642278759/naps/NAP-MEDIA.md). A shell-owned player can stream finite MP3 or AAC/M4A and keep playing while locked. Foreground MP4 video and bounded live MP3 each have a separate playback policy. A napplet-owned player renders its own output and handles commands from Hypergolic. The host never fetches the napplet-owned source.

The published napplet requests the Media grant. The first native Play authorizes a shell-owned source. Duration, seeking and available controls reflect the selected source and decoder. See [finite audio](#shell-owned-progressive-audio) and [system controls](#locked-playback-and-system-controls) for the background profile.

## Foreground MP4 video

The first-open or renewed access review shows the signed release and explains Media. Saved grants that already requested Media require a new review when this profile becomes available. Media changes the reviewed support identity only for declarations that request it. Revoke or close the owning session to remove its player. The host validates the immutable published grant, source frame, registration, and renderer generation before admitting a session.

The camera icon in the header marks a pending video request. The same native popover used for audio shows the hostname and transfer limit, with explicit Cancel and Play actions. Granting Media or sending guest autoplay does not start the transfer. Play authorizes one download for the selected video. The card shows progress and offers Cancel during the transfer. The source may redirect to another validated public HTTPS host. Playback begins after the complete file passes validation. Guest controls apply only to the current session and its advertised capabilities. Explicit native pause, focus loss, or audio interruption requires another trusted Play. Backgrounding or moving focus cancels the transfer. Creating a replacement retires the previous session, and the old transfer keeps its reservation until its writer settles.

The native downloader validates every hop with the existing public DNS, IP and TLS policy. It accepts an HTTP 200 response with a single bounded Content-Length, identity encoding and an exact body followed by connection close. It allows two validated redirects. Both native readers write directly to the owned file in fixed-size chunks. Android opens the staged descriptor for playback. iOS uses a local asset with external references forbidden. The guest receives session state and capabilities. Queue and artwork URLs and playback hints have no network effects. The iframe CSP and Resource API keep their existing policies.

| Bound | Limit |
| --- | --- |
| Response payload and staging | One file up to 256 MiB, with 128 MiB free-space headroom at admission |
| Transfer and validation | 300 seconds total, 10 seconds without transport progress |
| Decoder preparation | 10 seconds |
| Video dimensions | 3840 × 2160 or 2160 × 3840 maximum |
| Playback duration | 60 minutes maximum |
| Native process Media ownership | One foreground session and one transfer reservation |
| Per renderer generation | 64 successful sessions, with retained terminal records in the guest binding |
| Source URL / ignored queue | 8 KiB / 96 entries |
| Storage | Private temporary file. The owner removes it on close, replacement or revocation. The next transfer clears the one owned orphan path. |

The file validator reads small windows and seeks over the media payload. It skips one top-level C2PA manifest with the known UUID, version, purpose and matching JUMBF length, bounded to 1 MiB. It neither interprets provenance claims nor follows manifest links. Unknown, nested and duplicate UUID boxes in the inspected structure remain forbidden. It checks finite self-contained ISO BMFF structure, declared movie duration, and declared dimensions in H.264 sample descriptions. It allows optional MPEG-4 audio sample descriptions and rejects external data references, reference movies, encrypted sample entry types, recognized encryption boxes in traversed containers, and fragmented containers. The owner checks platform-reported duration and dimensions before enabling output and stops on detected oversize. In-band codec changes can allocate decoder resources before the platform reports them. HLS, playlists, streaming, audio-only content, napplet-owned sessions, alternate source schemes, background playback, OS controls, AirPlay, and picture-in-picture are outside this profile. Known unsupported creation returns a correlated result error. The native cards display title, artist and album when supplied. Updates merge the supplied fields. The native cards omit remote artwork.

## Finite wire and checks

The SDK accepts `createSession`, `updateSession`, `destroySession`, and `command` for this shell-owned profile. The existing `sendCommand` helper is also available. It exposes the latest state, capabilities and controls to late subscribers and retains `onEnded` for the endpoint lifetime. Unknown and missing transition reasons carry no completion or resume meaning. The canonical identifier belongs to the generation that created it. Retirement removes native output and command dispatch before one terminal notification. Stale or foreign replies do not select a destination.

The browser checks exercise two independently identified published guests using the real runtime and a controlled native transport. They cover wrong-generation messages, ownership direction, focus withdrawal, a later user pause, and retirement. The Java and Swift routing checks verify that an approved background player can retain its endpoint during app suspension and loses it on account replacement or endpoint revocation. Native sink tests stream synthetic 161 MiB files, exercise malformed framing, and verify partial-file cleanup after cancellation. Android also runs with a 24 MiB Java heap. Native acceptance still needs rendered frames and advancing position on both platforms, along with trusted Play, pre-play egress, redirect and idle failure, revocation, and killed-process cleanup checks.


The Android picture uses decoder-reported dimensions to preserve aspect ratio
within the host width and 55% of its height. Portrait pictures are centered in
the native panel. Later valid size callbacks and host resizing recompute that
fit. iOS uses `AVPlayerLayer.resizeAspect` within its existing bounded picture.
These layout rules leave native Play, pause and close controls in the panel.


## Napplet-owned foreground playback

The `owners-foreground-v1` and `owners-progressive-audio-v1` profiles include napplet-owned playback. A saved v0.5.0 pin keeps its original finite-video and live-radio approval. The guest creates `owner: "napplet"`, plays locally and reports its actual state and current actions. The shell treats source references as advisory. The Media grant permits locally generated media blobs, and remote artwork remains subject to the separate RESOURCE policy.

The native card shows the latest title, artist, album and reported playback status. It sends Play and Pause commands when the guest reports support, and Close retires the session. The shell supports one registered player per renderer and one output reservation across owners. Leaving the foreground, losing platform audio focus, or losing an audio route withdraws output and sends `pause` with `focus-lost`. Android uses native audio focus and the system route-loss notification. iOS observes audio interruptions and route changes and suspends the renderer. These sessions require a visible card, and their controls live in the shell. A player without Pause support is retired when it needs to relinquish focus. Playback stays paused when focus returns until the user explicitly presses Play. Closing the card, revoking access or switching accounts stops output and retires the session.

## Shell-owned progressive audio

The `owners-progressive-audio-v1` and `owners-background-audio-v1` profiles add shell-owned finite MP3 and AAC audio, including M4A. The source popover identifies the host before the first native Play. When audio metadata accompanies a URL without a recognized suffix or MIME hint, the native reader detects a supported format from the approved bytes. Conflicting explicit types remain unsupported. Guest `autoplay` and `play` cannot initiate that first transfer. The native player reads byte ranges through the same pinned public HTTPS policy as other Media sources, including two validated redirects. The decoder receives bytes through a private native data source and never receives the publisher URL.

The progressive profile supports representations up to 256 MiB and 12 hours. Ordinary reads use 256 KiB windows. A declared M4A source gets a 1 MiB initial probe so a leading movie index and the first samples often arrive together. Range reads for MP3, raw AAC and format detection start with 256 KiB. For large files whose first 64 bytes announce a leading movie index larger than 512 KiB inside the initial window, Android may request the final 1 MiB concurrently using the same validator. Both ranges count toward the transfer limit and must validate before playback. A session can retain one additional M4A tail window of at most 2 MiB. A playback attempt can transfer no more than twice the maximum representation size. Every window requires an exact HTTP `206` response with the requested offsets, a known and unchanged total length, and a stable strong validator. After a transient connection failure, the reader can retry the same offset within the transfer budget. Guest and system seek are enabled once the range-backed player reports support. State positions and durations use seconds.

Some M4A files put their playback index after the audio samples. Android uses the same bounded tail read for padding boxes after the samples when the index is at the front. All trailing boxes still pass through the parser. When a top-level `mdat` header in the initial window identifies a small trailing region, a read there can fetch the region in one request. The window includes up to 64 KiB before the boundary for decoder probes. This is a scheduling hint. The parser and decoder still receive only validated bytes. Repeated reads reuse the same session's index. A transient connection failure can retry the requested offset with an ordinary window. Both attempts count against the transfer budget. A validation failure stops playback. The shell keeps no index across sessions or accounts.

The reader prefers a strong quoted ETag. If the ETag is absent or is a bare token of 1–126 ASCII letters, digits, dots, underscores or hyphens, the reader can instead use a [strong modification date](https://www.rfc-editor.org/rfc/rfc9110.html#section-8.8.2.2). A bare token is invalid as an HTTP entity tag and is never sent as a validator. A valid weak ETag rules out this date path. Both `Date` and `Last-Modified` must be canonical IMF-fixdate values from 1970 onward. The shell requires at least 60 seconds between them to allow for clock skew.

Both validator paths reuse the first validated final URL for subsequent windows of the same session. They repeat destination checks and reject a new redirect or changed representation. This avoids traversing the original redirect chain for each audio read.

For date-based playback the reader sends [If-Range](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.5) with the original `Last-Modified` value on each later request. It rechecks the final HTTPS URL through the pinned address policy and refuses further redirects. Each response must still qualify for date validation and match the original modification time and ETag field, including its absence. A changed validator, a whole-file response or invalid framing stops playback before any bytes from that window reach the decoder.

A remote audio index can span multiple windows. After the initial probe, decoder preparation for progressive audio has a 45-second wall-clock limit. iOS range requests have a 10-second deadline and a 5-second idle limit. Android allows 10 seconds for the initial range and 15 seconds for subsequent validated ranges, with a 10-second idle limit. Local files retain the 10-second preparation limit.

On either platform a leading M4A movie index that begins in the first window can also use the session’s 2 MiB index allowance. Repeated sample table reads leave buffered audio intact.

On Android, decoder reads during active playback can queue up to five consecutive 256 KiB windows (1.25 MiB total) on one serial media worker. This covers a 1 MiB decoder burst with one window to spare. The decoder also retains the five previous validated windows within the session. Reading a recent sample again leaves the forward queue intact. A socket timeout or reset can retry once while earlier audio is still buffered. Otherwise the decoder can retry on demand. Validation failures are terminal. Pause, seek and teardown discard unclaimed reads. A read the decoder already needs still observes cancellation and the transfer budget. A retiring session holds its playback reservation until the worker drains.

On iOS, AVFoundation can replace an open-ended read with a request for the audio index. After partially satisfying an open-ended read, the loader gives the player 20 milliseconds to cancel it before requesting the next window. Fixed-length reads continue immediately. The loader retains up to five recent validated audio windows and can serve a cache hit while an older transfer finishes. It skips a connection retry if AVFoundation no longer needs that offset. The forward buffer preference starts at three seconds. After requesting immediate playback of prepared samples, the player requests 60 seconds of forward buffering and keeps automatic stall recovery enabled. Actual buffering depends on AVFoundation and the network. The first native Play and focus checks still apply.

If a range probe returns a well-framed HTTP `200` with a known length, or a complete bounded HTTP `206` without a usable strong validator, the shell makes a fresh request for the whole file. Android reuses the validated destination for a change of read mode, with fresh DNS and TLS checks and no further redirects. The staged file lives in an app-private temporary directory with the same 256 MiB ceiling, 300-second deadline and 10-second idle limit as finite video. Temporary sequential audio can seek once the complete file passes validation and the platform decoder supports seeking. Partial files never advertise seek. An interrupted sequential transfer discards the partial file. A later trusted Play can start a fresh attempt. Unknown-length finite responses are rejected.

Android can start a declared MP3 from a single length-delimited response while it is still arriving. Queued sources use the URL path suffix to choose an initial request size or MP3 probe. The bytes still determine the detected format, including when the path is misleading. A Play with enough room for the starting buffer requests the whole representation first. When headers indicate a strong validator and possible range support, Android discards that response and uses the checked range path for seeking. This costs a header request on those hosts. For a sequential MP3 the decoder can start after a checked prefix and 64 KiB, plus 40 bytes per millisecond of requested resume time. This estimates the data needed at 320 kbit/s. Android overlaps preparation with up to one second of estimated remaining work, capped at 16 MiB with a minimum prefix of 32 KiB. The decoder determines the actual seek point. Reads wait for written bytes and the final byte waits for verified completion. Truncation or invalid framing stops playback. Pause before completion cancels the transfer and discards the partial file. Explicit Play from the shell opens a new attempt at the saved position. Offline saves and other sequential formats still require complete validation before playback.

M4A can include cover art stored as metadata. The audio player does not render it or request any related URL. Audio-only file validation can omit up to two local chapter tracks with a single timed text (`tx3g`) or bounded JPEG description each. These tracks still require self-contained data references and a local sample entry. The decoder sees a `free` box of the same length in place of each omitted track. Android applies this to decoder reads and iOS applies it to supported leading indexes. Offline copies are prepared in a private staging file. The player still requires audio and rejects moving video.

For a reviewed sequence, the first track can have a saved position just like later entries. Android waits for the initial seek callback before starting. If the clock on an active Android background player is unchanged for five seconds, the shell reports Buffering. Time spent buffering counts toward the stall limit. After thirty seconds without movement it pauses at the last reading. A listener can resume explicitly. A real pause or advancing position resets the observation.

On Android a finite player failure reports the last valid sampled position in the stopped `media.state` before `media.session.ended`. This preserves progress when a suspended guest receives only the latest state. A failed decoder is never queried for its position.

For foreground-only audio, native Pause or loss of foreground focus cancels outstanding reads. The next trusted Play opens a new range source and seeks to the saved position if the player supports it. Closing or revoking access releases decoder output and cancels reads. The finite MP4 and live MP3 profiles retain their existing limits.

## Offline audio and listening controls

For finite background audio, selecting **Save offline** before Play stages and validates the full file first. Stop cancels a pending transfer. An interrupted copy needs a fresh attempt. The player looks up a completed copy by account, publisher, application identifier and exact source URL. A changed URL needs a new download. Files use private storage excluded from backup with a 1 GiB aggregate limit. A later native Play can open the same copy locally. **Remove offline audio** deletes the copy and stops playback. Revoking access stops the session. Removal of existing downloads is separate.

The speaker opens speed choices of 1×, 1.25×, 1.5× or 2× and a sleep timer for 15, 30 or 60 minutes or the end of the episode. Availability depends on decoder support. The timer belongs to the current session. Expiry pauses playback or suppresses natural completion at the episode boundary. Seekable audio supports system backward and forward jumps of 15 seconds.

### Development preview

The development build exposes `napplet.media.experimentalListening` for finite audio with the background profile. Production omits this interface. A guest can call `watch(sessionId, listener)` and close the subscription when done. Each snapshot reports readiness, fast playback support, selected rate, sleep mode, saved status and download percentage (−1 when idle). After readiness, `setRate(sessionId, rate)` accepts the rates above. `setSleep(sessionId, mode)` accepts `off`, `15`, `30`, `60` or `end`. Observe the returned state. A timer set from the shell takes priority.

When `planVersion` is 1, a guest can attach an `experimentalPlan` to a shell-owned session request. The revision is 32 lowercase hexadecimal characters. Supply one to four unique HTTPS items with URL, title, artist, resume position in seconds and rate. The first URL must match the session source. Entries have the same per-file limit of 256 MiB. The shell displays the source hosts and requires a native action before starting. Ordinary NAP queue metadata remains advisory.

- In `play` mode the native player can continue through the approved list, including while the guest is suspended. Completion advances only inside that list. The end-of-episode timer suppresses advancement. Call `cancelNext(sessionId)` on edits. A changed list needs another review.
- The `save` and `wifi` modes save files serially without playing them. The Wi-Fi mode waits for a Wi-Fi route and restricts audio transfers to that interface. Keep the card open for these requests unless the plan explicitly requests an independent save. A suspended guest can infer completed earlier items from the current index because transfers advance only after a successful save. The `remove` mode accepts one item and requires a separate confirmation.
- When `independentSaveVersion` is 1, a `save` or `wifi` plan can set `independent: true`. The native offer lists the reviewed sources and explains that the job can continue after the napplet closes. Only the native Save action can start it. There is one independent job at a time for up to 30 minutes, including time waiting for Wi-Fi. Each of its up to four items retains the 256 MiB ceiling and the aggregate saved-file limit is still 1 GiB. Android runs a data sync foreground service. iOS uses the [finite background time allowed by UIKit](https://developer.apple.com/documentation/uikit/extending-your-app-s-background-execution-time) and interrupts the job before suspension when that time expires. The audio connection remains on the reviewed native HTTPS path.
- Cancel an independent save from Home or from its owning napplet. On Android the system notification also offers cancellation. Account changes, updates and changes to the app's access revoke the job. Process termination or interruption requires fresh approval to retry. Verified files remain available for a retry to skip. The shell keeps one private, backup-excluded receipt for up to 24 hours. Its scope covers account, publisher, app version and review revision. The receipt can reconcile previously saved items without reopening an audio connection.
- Snapshots for these requests include the revision, zero-based item index and Wi-Fi waiting flag. Use the revision and current queue to reconcile progress after suspension. The guest receives no file path or network authority.

The preview also supports scoped lookups.

- Android and iOS store one private, backup-excluded listening checkpoint for up to 24 hours. It contains a hash of scope and random plan revision, time, index and position. It replaces the prior checkpoint during playback and on pause, including after a rewind. Natural completion and policy retirement clear a matching entry. A guest can call `recover(revision)` after reopening to restore position for that account, publisher, app and version. Playback still needs approval.
- A guest can call `saveStatus(revision)` to read the current or recovered independent save receipt. It reports `working`, `interrupted`, `completed` or `cancelled`, the completed item count and the zero-based current or final index. `cancelSave(revision)` retires a matching pending offer or active independent save in the same scope. These calls never start a transfer or return a path or source URL.
- With Resource access, `feedBase(url)` can return the public HTTPS directory of a feed just read by the same guest. The single-use lookup expires in ten seconds and excludes query strings, fragments and credential-like paths. The shell leaves resource bytes and subscription identity unchanged. The placement of this helper in the development preview is provisional.

This local experiment leaves the pinned MEDIA contract unchanged. Test updates and account migration separately before release.

## Locked playback and system controls

`owners-background-audio-v1` requires renewed Media access. Only a shell-owned finite audio session can keep playing outside the active card or while the screen is locked. Its first native Play starts an Android media-playback foreground service and media session, or an iOS playback audio session and Now Playing controls. Native controls support pause, play, stop, and seek when the player reports it can seek. System Stop retires the current session.

On Android the approved background player uses [MediaPlayer wake mode](https://developer.android.com/media/platform/mediaplayer/background) with a partial CPU wake lock. The player releases it on pause, completion, failure or teardown. It does not keep the screen on. Foreground-only audio and video do not acquire this lock.

The native approval popover shows the hostname, locked playback and size limit over the napplet without resizing its viewport. The speaker in the owning card's header marks the pending request. Only Play in the popover approves that source. Cancel retires it. After approval the popover disappears and the header speaker opens audio controls. Home shows the same controls above All napplets. Tap the title or initials to return to the owning napplet. The initials use local metadata without fetching artwork.

These shell controls reflect native playback state even while the owning guest is suspended. Play, pause and stop target the current approved media ID and renderer generation. They cannot approve another source. The foreground-only audio, video, live radio and napplet-owned profiles retain their existing controls.

Calls and disconnected audio routes pause output. Restoring focus does not automatically restart playback. Output stays tied to the originating card and account. Card closure, renderer destruction, account change, or revoked access stops playback and cancels reads. Native state is retained while the guest is suspended. The host delivers its latest state and capabilities, and any retirement, when the guest resumes. Natural completion leaves the session usable and reports `stopped` with reason `ended`. A new item still needs its own source approval.

## Selected live MP3 profile

`finite-live-mp3-v1` adds foreground, shell-owned MP3 radio. It does not turn an existing finite-video grant into live access. A fresh access review records a different support identity even when the requested domains are identical. Declining preserves the old grant; an exact saved pin can still reopen with finite access and its previous Common and CVM grants. Declarations without Media keep their previous review bytes. Already mounted cards retain their immutable configuration; close the card and open its publication from Discover to request renewal.

The native-only `mediaProfile` field reflects the effective reviewed profile when Media is granted. Each named Media profile allows bounded live MP3. Absence means finite-video only. Bundled configurations and configurations without Media cannot carry a Media profile. The native live permit additionally checks that exact enum, current user/epoch, published generation, foreground focus and review revision. Guest `live:true` selects a request shape, never authority. An old finite grant receives an immediate correlated creation error and no transfer.

The native source card shows the immutable HTTPS URL and **15-minute / 32 MiB** limits. Only native Play starts or resumes the connection and output. Publisher autoplay and Play-on-capabilities do not substitute for it. Initial and paused capabilities omit Play; a publisher can pause or stop its own current session. Native resume reconnects at the live edge under the original clock and cumulative byte allowance. No seek, queue, artwork, napplet-owned playback, background service or automatic resume is added.

| Live bound | Selected limit |
| --- | --- |
| Original session | 15 minutes from first native Play, including pauses and background time |
| Cumulative input | 32 MiB of decrypted HTTP response bytes, including headers, chunk framing and redirects, across resumes |
| Startup / input idle | 15 seconds per attempt / 10 seconds without HTTP response progress |
| Redirects | Three public HTTPS hops; URL, all DNS answers, numeric endpoint, TLS name and trust are checked on every hop |
| HTTP parsing | HTTP/1.0 or 1.1; 32 KiB head, 128 fields, ASCII field profile; 128-byte chunk line; 8 KiB / 32-field trailers |
| Read handoff | At most 8 KiB; one extra byte may be read to detect overflow, never admitted to the decoder |
| Android input | 512 KiB compressed ring plus 64 KiB retained prefix; older backward reads fail, without fetching |
| Apple output | Four fixed 16 KiB queue buffers and 512 packet descriptions per buffer |
| MP3 admission | Complete Layer III frames up to 2048 bytes, 8–48 kHz, mono/stereo; constant version/rate/channel count, variable bitrate allowed |
| Metadata | Initial ID3v2.2–4 prefix, 64 KiB aggregate maximum; stripped before the platform parser |
| Source ownership | One native Media reservation across finite video and live radio, held through actual transport and decoder unwind |

The session clock uses Android elapsed realtime and Swift ContinuousClock, which include device sleep. Timers are wake-up mechanisms; authority and byte reads recheck the original budget. A pause or reconnect cannot renew it.

The streaming reader is independent of the finite-file reader. It accepts audio/mpeg with identity encoding and either exact Content-Length, chunked framing, or connection EOF. It rejects ambiguous length/transfer fields, duplicate fields, compression, nonzero ICY metadata intervals, chunk extensions, critical trailers, trailing framed bytes, playlists and other codecs. It requests no ICY interleaving. Initial frame alignment is required; free-format MP3, midstream metadata, format changes and incomplete final frames are unsupported. These are selected format limits, not a complete HTTP or MP3 conformance claim.

The existing public URL/DNS/TLS policy is reused. No cookies, Authorization, caller headers or decoder networking fallback are supplied. Android MediaPlayer receives only an app-owned MediaDataSource with unknown size. Apple AudioFileStream and AudioQueue receive supplied complete MP3 frames. No stream URL enters a platform decoder, no whole response is buffered, and no stream file or durable cache is created. These app-owned bounds do not establish a hard total process/codec memory limit.

Foreground/focus loss, interruption, close, identity replacement and generation revocation cancel the connection and revoke decoder input/output. Paused sessions retain only their original allowance. Retirement delivers one terminal event after known resources drain. An uncertain native disposal remains reserved and reachable; a repeated close cannot manufacture success. Another source then requires app restart. iOS keeps the existing AudioSession category policy; Silent-switch and actual route behavior remain platform acceptance limits.

Finite-to-finite replacement retains its existing creation/preemption behavior. A transfer that was already stopping still settles before the next Play. Cross-mode switching uses a busy result: close the other video or radio player and retry. No queued handoff or hidden parallel transfer is introduced. A paused finite decoder remains reserved until its player is closed. Resource, Artifact, Upload and Relay limits are unchanged.

The network-free and owned-loopback checks cover framing, HTTP response budgets, MP3 prefix/frame bounds, native profile renewal, cancellation and stale/drain ownership. Android presentation-clock and Apple queue-consumption observations establish progress, not acoustic output. Earlier isolated iOS launch attempts were inconclusive; host macOS AudioQueue results and iPhoneOS compilation do not substitute for ordinary iOS playback. Public station GET framing and sustained codec/PSS behavior still need source-reviewed native Play and final Android/iOS acceptance. HEAD metadata alone does not establish them.


A trusted CVM review occludes input without changing the committed focused source.
Already authorized native playback may continue while that review is shown; the
same guest receives no pointer, editor, hardware-key or Keys input. The shell
keeps navigation and other review presentation blocked. This matches the existing
separation between a trusted approval sheet and the focused card, and grants no
provider operation without its own review. Closing the owning card or revoking its access retires playback. Foreground-only
players also pause or retire when they lose focus. The approved finite-audio
owner follows the background and system control policy above. Closing the review does not issue another Play.
