# System Lab

In a development build, open **Settings → Open System Lab**. Tap each of the
seven snapshot buttons, then enter a scope name and tap **Inspect scope**.
Try `storage`, `media`, and an unrecognised name. The result box shows the public
binding's response or the reported error.

Use **Save sample**, then **Napplet storage** to see this Lab's usage increase.
**Remove sample** deletes only its sample. Reopen the Lab to inspect persistence.
The lab calls the public `window.napplet.system` and `window.napplet.storage`
bindings after `shell.ready()`. [System status profile](../../docs/system-status.md)

Run `pnpm --dir napplets/system-lab build` from the repository root. Its single
HTML source builds byte-for-byte with Node's standard library. After reviewing
the HTML, `node napplets/system-lab/build.mjs --stage-reviewed` prepares the
unsigned kind-35129 fixture and prints the artifact and aggregate hashes. Keep
the version and reviewed catalogue hashes together when intentionally changing it.
