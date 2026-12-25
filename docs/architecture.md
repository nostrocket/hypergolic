# Architecture

Hypergolic combines an Expo/React Native shell, local Android and iOS modules, and
a bundled Kehto web runtime. Applesauce provides selected Nostr integration.
The shell owns identities, permissions, trusted review and native operations;
napplets run as untrusted web content.

## Execution and authority

`index.ts` registers `src/App.tsx`. The shell opens bundled development fixtures or
verified published napplets. Published entry resolves a Nostr address, verifies
the signed manifest and content, requests access consent and pins the accepted
version. Updates require a separate review. Verification establishes artifact
integrity and publisher identity; it does not grant native authority.

The reviewed Mapplets release `3a5eeb98b3251a48a3ff1e32cb92ce76b7488b721dd492ae1659e90eeffe76f5` accepts a single finger drag when its rectangle tool is armed. The host translates this gesture into the guest’s existing local rectangle events under the trusted input gate. A second finger, cancellation, or loss of input ends the unfinished drag. Ordinary map gestures still use MapLibre’s handlers. Opening the editor requires a separate activation of **Edit** and the usual Intent review.

The reviewed Emoji Browser release `24b16ab3eb550d50eff01a3c42c6e56c3a81da4cf6914b11dc766d8575767381` refreshes its image cache during retry, revoking Blob URLs while other images still use them. Its guest-only compatibility layer defers those revocations until the last image reference is removed or replaced. Unused URLs revoke immediately; unloading the document releases remaining URLs. The original artifact hashes and CSP remain unchanged, and other apps or versions receive no override.

Android WebView and iOS WKWebView host the packaged runtime. Native code stages
verified artifact bytes through a one-use registry. The runtime mediates guest
messages through the selected capability profile. There is no general-purpose
guest-to-native bridge or browser-signer fallback. Unsupported requested domains
are disclosed during review and confer no authority.

Native leases and shared brokers bind operations to their source, account,
generation, request and lifetime. Account changes, teardown and relevant lifecycle
events revoke authority. Async completion must recheck that binding before
delivering a result or performing a subsequent effect.

Both native hosts send `onAuthorityChanged` when a lease, stream or approval ends,
when the app moves between foreground and background, and when a full stream has
room again. The event has no token and grants nothing. Account and open-card
changes send the same signal inside JavaScript. Waiting work then checks its own
authority and stops if it is gone. One shared timer repeats the check every second
while work is waiting, in case an event is missed. Every check before an effect
stays in place.

A separately selected [legacy read-only profile](legacy-read-only.md) supplies
bounded public relay reads and reviewed local compatibility libraries to two
immutable legacy publications. It retains an opaque sandbox and their original
empty NAP grant set. Ordinary napplet execution is unchanged.

## Accounts and signing

An account is identified by its Nostr public key. Its selected signing method is
explicit: local native key, NIP-46 remote signer, or Android NIP-55 signer app.
A public-only profile can omit a signing method and cannot sign or publish.
There is no automatic fallback. Method changes preserve account-scoped napplet
data while revoking old signing authority and restarting sessions.

Native owners keep local keys and signer connection secrets out of guest and
React state. Signing binds trusted review to an immutable event, selected account
and vault revision. Returned events are checked against the approved fields,
canonical ID and signature before publication. Signing and relay acknowledgement
are separate outcomes; cancellation and uncertain completion must stay distinct.

Manual local-key reveal and deletion require OS authentication. A method removal
and whole-account deletion have different effects. Existing pre-release records
and migration behavior are described in the identity and signing contracts.
Hypergolic currently acts as an outgoing signer client; it does not expose an
incoming signer service to other applications.

## Persistence and network

SQLite stores ordinary application data, access grants, configuration and
workspace state with their documented scopes. It is not an encrypted user-data
vault. Workspace state includes opening order, selected napplet and an explicitly
empty workspace. Switching normally retains live state. When room is needed, the shell unloads an idle
background WebView and tells the user when that card reloads. The [workspace policy](workspace-storage.md#reclaiming-background-views) sets the order, and what always stays loaded.

Published loading, relay operations, resources and uploads use native transport
owners with selected HTTPS/WSS destination, size and lifetime policies. Lookup,
publication and external-signer relays have distinct roles. Explicit consent and
native ownership remain required where specified; a network response cannot
authorize a new action by itself.

## Source layout

| Location | Responsibility |
| --- | --- |
| `src/` | Shell UI, shared brokers, services and contracts |
| `modules/` | Native identity, signing, host and capability owners |
| `runtime/` | Bundled Kehto host and browser-runtime tests |
| `napplets/` | Development labs and their independent build/test inputs |
| `plugins/` | Durable Expo native-generation changes |
| `scripts/` | Runtime build, tester packaging and verification tooling |
| `tests/` | Shared contracts, native harnesses and controlled fixtures |

Expo generates the ignored `android/` and `ios/` trees. Change native generation
through tracked app configuration, plugins and modules. The Android Release
configuration produces unsigned output; local tester signing is a separate step.
Hosted Expo updates are disabled.

## Design rules in the code

[AGENTS.md](../AGENTS.md#design-rules) sets eight design rules. This table shows
where each one applies. Update the last column when a change removes an exception.

| Rule | Where it applies | Not met yet |
| --- | --- | --- |
| 1. Saved data follows the user | `src/storage/version-data.ts` moves saved strings between napplet versions; `src/napplets/settings-carry.ts` moves settings on an update | Opening another version without an update starts with that version's own settings |
| 2. Every store has an end of life | `src/storage/saved-data.ts`, `src/security/identity-erasure.ts`, the stores above, plus files and secure records owned by `modules/` | Offline audio is not deleted with its identity |
| 3. Never promise more than the code does | Update, permission, deletion and recovery screens | Some of this text has no test |
| 4. Define a capability once | [`config/capabilities.json`](capability-contract.md#shared-definition) for the rules, `src/runtime/capability-registry.ts` for the shell's handler, wording and icon | The native request limits in both `CapabilityLeaseRegistry` files are written by hand, and a test compares them with the file |
| 5. No napplet-specific fixes | `runtime/src/reviewed-*` and `runtime/src/legacy-*`, selected by exact release | The releases listed in [reviewed presentation](reviewed-presentation.md) and [legacy read-only](legacy-read-only.md) |
| 6. Pass services by name | `src/runtime/capability-services.ts` names the services for `runtime-owner.ts`, `capability-receiver.ts` and `capability-broker.ts` | None |
| 7. React to revocation events | `src/runtime/authority-events.ts`, `AuthorityEvents` in both native hosts | Signing, upload and routing reviews refresh every 250 ms while one is open |
| 8. The focused napplet comes first | `CapabilityLeaseRegistry` on both platforms and `src/shell/workspace-views.ts` | `RelaySubscriptionRegistry` shares its eight live streams without regard to focus |

## Selected contracts

| Area | Reference |
| --- | --- |
| Runtime and capability authority | [Native contract](native-contract.md), [capability contract](capability-contract.md), [admission](nap-support.md) |
| Identity and signing | [Identity storage](identity-storage.md), [account transitions](identity-switching.md), [signing core](signing-core.md), [external methods](external-signing.md), [approval](signing-approval.md) |
| Workspace | [Storage](workspace-storage.md), [optional close check](close-check.md) |
| Published artifacts | [Network boundary](published-network.md), [native registry](published-artifact-registry.md), [Discover](discovery.md), [opening from Discover](published-open.md) |
| Relay operations | [Relay settings](relays.md), [query](relay-query.md), [subscriptions](relay-subscriptions.md), [Outbox](outbox-routing.md) |
| Public application records | [Shared application data](shared-app-data.md) |
| Other capabilities | [Documents](documents.md), [resources](resource-access.md), [uploads](upload-access.md), [identity data](public-identity-data.md), [links](external-links.md), [intent/INC](intent-inc.md), [notifications/configuration](notifications-configuration.md), [encrypted CVM](cvm.md) |
| Build dependencies | [Patches](dependency-patches.md), [notices and provenance](native-dependency-notices.md) |

## Current limits

The MVP capability scope extends through Outbox. Value transfers and zaps are
post-MVP work. Selected source integrations and focused tests do not close full
ordinary-app Android/iOS acceptance, protected-device checks, interoperability,
dependency review or final quality gates. A successful compile, browser fixture
or static score proves only its own scope. See the [development guide](development.md)
and co-located harness READMEs for checks and prerequisites.
