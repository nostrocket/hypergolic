# Optional close check

Hypergolic asks a guest whether it has unsaved work before closing it from
the focused menu or a card’s close button. A guest that cannot answer leaves
the normal warning in place. Both versions are optional Hypergolic services.
Neither grants a NAP domain, signing permission or network access.

## Guest contract

After `await window.napplet.shell.ready()`, read `window.napplet.shell.services`
as an array. [NAP-SHELL](https://github.com/napplet/naps/blob/005a70fd3e3f80f8221219c298c3a74170735b82/naps/NAP-SHELL.md)
defines that service list. Hypergolic defines the following close checks.

### Private channel · hypergolic.close-check.v2

NIP-5D publications, the checkpoint-enabled Workspace Journal and the
bundled Discover and NAP Support guests use the private port. Register a local
event listener to respond once per request. The injected binding keeps the
port and request ID private.

```js
window.addEventListener('hypergolic.closeCheck', event => {
  event.detail.respond(hasUnsavedWork() ? 'dirty' : 'clean');
});
```

Use `unknown` when save state is uncertain. A guest supporting only v1 receives
no window prompt here. Its draft remains open behind the normal warning.
Sending any window reply after the handshake retires the frame under the
[NIP-5D identity rules](https://github.com/dskvr/nips/blob/c56ab13d448b9995db58885813e9901569a96218/5D.md#identity).

### Window compatibility · hypergolic.close-check.v1

Older path-format guests without private checkpoints and development labs
such as Close Lab keep the v1 window exchange. The separately selected
[read-only compatibility guests](legacy-read-only.md) have neither version.
The host reports unknown for them without sending a guest prompt.

The host sends the captured live guest this request.

```js
{type: 'hypergolic.closeCheck', id: 'fresh-host-correlation'}
```

The guest replies to its parent with exactly these fields.

```js
{type: 'hypergolic.closeCheck.result', id: 'fresh-host-correlation', state: 'clean'}
```

`state` is `clean`, `dirty` or `unknown`. IDs contain 1–80 ASCII letters, digits,
underscores or hyphens. The shell allows **500 ms** from each request
for both versions. Forwarding/native scheduling consumes part of that
budget. Missing, unsupported, malformed, oversized, late, replayed and wrong-source
replies never establish clean state. They retain the ordinary warning.

```js
addEventListener('message', event => {
  const value = event.data;
  if (!event.isTrusted || event.source !== parent || !value ||
      Object.keys(value).length !== 2 || value.type !== 'hypergolic.closeCheck' ||
      typeof value.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value.id)) return;
  parent.postMessage({type: 'hypergolic.closeCheck.result', id: value.id,
    state: hasUnsavedWork() ? 'dirty' : 'clean'}, '*');
});
```

The guest iframe has an opaque origin. `'*'` targets its captured parent or guest
WindowProxy; it does not replace exact source checks. See
[MDN postMessage security guidance](https://developer.mozilla.org/en-US/docs/Web/API/Window/postMessage).
Use `unknown` when the guest cannot determine whether its own work is saved.

## Host behavior and safeguards

Flicking an overview card upward dismisses the card and closes that session directly.
A short or cancelled drag returns the card to its place. Closing discards unsaved
work and uses the same teardown as **Close anyway**.

The card’s × button, its accessibility close action and **Close napplet** in the
focused menu start one ephemeral check. The shell binds
it to its actual descriptor, identity and native generation. The runtime accepts
only its fixed native control message and a response from the captured live guest;
the native host accepts only its existing main-frame diagnostic lane and generation.
The guest supplies no authoritative identity, publisher, session or generation.

Clean closes through the existing teardown path once, provided host work is safe.
Dirty or unknown opens the existing trusted warning with **Keep open** as the
default. Keep open preserves the loaded guest and draft. Close anyway uses the
existing approval cancellation, capability revocation and workspace removal path.
Background/inactive, identity changes, destruction and content replacement invalidate
pending checks. No answer is reused after restoration, or to close a card.

Pending approvals/preparation, active uploads and outstanding native replies block
immediate clean close. Each native host tracks up to 64 pending replies and uses
its existing maximum publication lifetime (660 seconds) as a conservative bound;
overflow also retains the warning for that bound. Uncertain publication outcomes
remain an in-memory per-session advisory risk until explicit close or identity revision, even
when the status UI is dismissed. Uncertain upload outcomes also survive dismissal.
Saved native upload recovery metadata is checked for the same publisher/application;
unavailable or invalid evidence retains the warning. These reads grant no retry or
network check authority. Closing a session does not erase the native upload journal.

A guest may lie about its own unsaved state. This advisory extension cannot promise
honest guest retention; keys, side effects and other sessions retain their independent
native authority. It does not publish or otherwise commit a guest's work.

## Background checks

The shell also sends this check to loaded background cards when the user moves
between cards. The answer decides whether a card can be unloaded when
[room is needed](workspace-storage.md#reclaiming-background-views). The guest sees
the same message and answers in the same way. It has 1.5 seconds instead of 500 ms,
because a background page can be slow.

- `dirty` keeps the card loaded.
- `clean` lets the shell unload the card. The user is told that it was reloaded.
- `unknown`, or no answer from the guest, also lets the shell unload it, after the
  cards that answered `clean`. The user is warned that changes may have been lost.

A napplet with unsaved work should therefore answer this check. If the app still
owes the card a reply or a delivery, the native host reports `dirty` whatever the
guest says. A background answer never closes a card: closing always asks again.

## Development verification and remaining acceptance

Close Lab is a theme-only bundled fixture with pinned HTML/aggregate hashes. Its
text draft and Auto/Unknown/No reply modes exercise close behavior without a
signer or upload/publication authority. Open it from Developer Settings. The
normal app entry remains unchanged.

```sh
pnpm run test:shell
pnpm run test:capabilities
pnpm run runtime:test
```

Shared/native checks cover single use, source/correlation/generation, deadline,
lifecycle cancellation, pending work, dismissed uncertainty and saved upload
recovery. Runtime checks include legacy silent guests, bundled/verified published
artifacts and forged sibling/control/replay messages. Browser artifact sinks and
Simulator fixtures do not prove ordinary native published admission or complete
security. Full standalone bundled/published close, surviving data, cold restore
and Phase 2/3 acceptance remain open; see [testing](testing.md).
