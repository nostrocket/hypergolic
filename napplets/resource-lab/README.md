# Resource Lab

Unsigned bundled SDK 0.27.2 fixture for complete resource Blobs. It requests `resource` and `link` access. Load a URL, inspect byte-derived MIME/size/SHA-256, display a decoded image, or manually Play bounded audio/video. Bulk preserves order and individual errors. Cancel uses the SDK AbortSignal; Release preview pauses media and releases Object URLs.

Build with `pnpm --dir napplets/resource-lab build` using its frozen lockfile. The bundled HTML and manifest are separately byte-pinned in the host catalog. Rebuilding the standalone fixture does not automatically change the embedded pin. No signer, upload, OS save flow or fixture publication is involved.

The external-link controls use the genuine SDK to request individual native HTTPS review, then show the canonical opened/denied result. The device’s normal handler may open a browser or associated app. A four-request control exercises the single-review bound. See [the selected link profile and native evidence limits](../../docs/external-links.md).

[The selected profile](../../docs/resource-access.md) defines schemes, bounds, download settings, lifetime and deferred gaps. [Native journeys](../../tests/native/resource/README.md) use actual input/accessibility/screenshots on selected Android/iOS targets. Browser port doubles are labelled separately.

**Try a verified Hashtree image** reads the People Radar icon by immutable hash through the public Resource SDK. On 4 December 2026 the default blssm.us server supplied the 5,446-byte PNG at SHA-256 `d4d06df6ffaa5ffeb478e414a0eb240bd1f8b3490428cf531a3539f189e50b3a`. Paste an immutable directory reference with a file path to exercise chunk assembly and local decryption. **Cancel** interrupts the active read, and **Release preview** frees the displayed Blob.
