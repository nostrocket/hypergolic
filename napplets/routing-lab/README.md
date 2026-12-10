# Routing Lab

Private-development contract fixture built with the pinned Napplet SDK. It exercises Intent availability and dispatch, exact topics, channels and retained close records. The bundled caller and peer are unsigned.

To exercise a root handler on the ordinary development build, open **Settings → Open a napplet**. Paste a kind-15129 `naddr` for a signed root available on your configured Lookup relays, and approve its Intent access. Its verified manifest must advertise the desired role and convention, for example `z=note` and `i=napplet:note/open`. In Routing Lab, check availability for that role, copy the exact returned root `id` into **Handler preference** (including its leading space), and invoke the handler. The native review shows the publisher, kind and exact signed event. Enable the default checkbox and approve, then try a second invocation with **Handler preference** set to `default`. Each dispatch receives its own review.

The isolated signed Routing suite provides an offline root address, exact signed HTML and a named caller from a local test source. Follow the [native fixture instructions](../../tests/native/routing/README.md) to use that suite without publishing anything.

Run `pnpm install --frozen-lockfile`, `pnpm type-check` and `pnpm build` in this directory. The shell owns approval and identity attribution; labels inside this napplet carry no authority.

`pnpm verify` runs type-check, build and the pinned conformance CLI. Its five skipped envelope/lifecycle checks are covered separately by the native SDK journeys, not claimed by this CLI result. Bundled SDK package notices are in [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt).

## Exercising opaque topics

Open Routing Lab and Routing Lab Peer in the same workspace. Choose **Use napplet:ping** in both. In the receiver, choose **Subscribe to topic**, allow the shell’s review, and choose **Subscribe again with the same listener**. Emit a payload from the peer. Two copies should appear, each with the peer’s sender ID. Close the first subscription and emit again for one copy. Close the second and emit again to verify that delivery stops. To exercise denial, subscribe again and decline the shell’s review.

Both current fixtures share HTML SHA-256 `45e7580fb9469e9618a530be884dc2a585b09be3aa7b955082d565b36990d8a1` and aggregate `910af60f0b1a2ab065b262bf48a5cca9327286cfb44062fe1dd9fa17e8ef004e`. Saved v1 sessions reopen their original aggregate `ca599ba52c91fcf8e5adff7e51312e2bacbda205bca57df613041ca46c2abe7e`.
