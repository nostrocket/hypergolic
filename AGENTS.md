# Hypergolic engineering

## Orient and preserve work

Before editing, inspect Git status, the current branch, remotes, recent commits
and relevant diffs. Preserve concurrent work and intentional removals. Stage only
the agreed changes. Do not rewrite existing history or push without authorization.

Read [architecture](docs/architecture.md), [development](docs/development.md) and
the [test plan](docs/testing.md). Keep current contracts beside the code. Store
working plans, raw evidence and chronological investigation notes outside the
public source tree; publish concise reviewed results with their limitations.

## Publication privacy

Before publishing, inspect source, Git metadata and artifacts for credentials,
personal identifiers, private repository references and machine-specific paths.
Use portable paths and neutral test target aliases. Preserve intentional public
attribution, the configured public Git identity and required third-party notices.
Do not change that identity without a request.

## Stack and scope

Use Expo/React Native for the Android and iOS shell, Kehto for the web runtime and
Applesauce for selected Nostr integration. Follow existing strict TypeScript and
native module conventions. Keep the code simple and changes focused.

The MVP extends through Outbox. Phase 3 includes native local signing, outgoing
NIP-46 and Android NIP-55 clients. Value/zaps and incoming signer services are
outside this scope. Signing-method selection is explicit and has no automatic
fallback. A verified napplet remains untrusted web content.

## External dependencies

Minimize external dependencies to reduce supply-chain exposure. Prefer the
standard library, platform APIs and dependencies already approved for this
use. Obtain the maintainer's explicit permission before adding an external
dependency, including build, test and CI tools, Git fetches, vendored code
and new transitive packages. Before adoption, identify the source and pinned
version, explain why existing options fall short, and disclose new transitive
dependencies, licence terms and any code executed during installation or
build. Record the approval in the change review. Apply this rule to experiments
in this repository as well as release builds.

## Checks and evidence

Use pnpm and the pinned lockfiles. Do not fall back to npm, regenerate lockfiles
casually, weaken resolution policy or suppress findings. Use the actual scripts
in package.json and the commands in the development guide.

Add meaningful regressions for changed behavior. Run focused shared/native checks
and regenerate/compile each platform affected by native or config-plugin changes.
Documentation-only changes need link, command, whitespace and privacy checks.
Start with `pnpm run verify`. It runs the typecheck, every shared suite and the
native proofs that run on Linux, then lists what passed, failed and did not run.
CI runs the same command. Name checks to run fewer, as in
`pnpm run verify typecheck test:shell`. Copy its "Not run" list into your report.
In a Linux cloud container, run `scripts/setup-cloud.sh` first.

| Area changed | Run | What this cannot prove |
| --- | --- | --- |
| `src/`, `tests/` | `pnpm run verify` | Screen layout, native code, real relays |
| `runtime/`, `napplets/` | Also `pnpm run runtime:test`, or the lab's own `pnpm test` | Android WebView and iOS WKWebView behavior |
| `modules/*/android` | Also a Gradle release build and the emulator journeys | Hardware-backed keys, OS authentication, Bluetooth, NFC |
| `modules/*/ios` | Also the CI iOS job, or Xcode on a Mac | Data Protection, OS authentication, Bluetooth, NFC |
| `app.json`, `app.config.js`, config plugins | Also prebuild and compile both platforms | Upgrade of an installed app |
| `package.json`, lockfiles | Also `pnpm run audit` and the [notice check](docs/native-dependency-notices.md#when-dependency-inputs-change) | Safety of an unreviewed dependency |
| Release scripts | `pnpm run verify test:release test:tester` | Signing with the real key, installation |
| Docs only | Links, commands, whitespace and privacy | Whether the app behaves as described |

Final React Doctor and aislop reports must both reach 100/100 with findings fixed.
The aislop score excludes Python files. Dependency advisories are reported
separately by `pnpm run audit`, and still need fixing.
Report blocked, skipped and unrun checks explicitly.

Builds, browser fixtures, simulators and physical tests establish different scopes.
Use emulator/Simulator testing where faithful; identify the missing capability
before a targeted physical test. Each release needs a
[release record](docs/releases/README.md): a result for ten journeys on the exact
signed APK. Never fill in a journey that nobody tried. The full acceptance matrix
is a long-term goal and does not block a release. Never relabel an old failed
receipt or uncertain outcome as a new pass.

Agents drive the iOS Simulator and Android emulator as described in the
[development guide](docs/development.md#simulator-and-emulator-testing). Always
target `emulator-5554` explicitly in `adb`; a physical phone may be attached.

## Device test cleanup

Keep exactly one Hypergolic app on each physical development phone.
Upgrade `org.nostrocket.hypergolic.dev` in place with compatible signing.
Never install a parallel shell for QA. Test unpublished napplets with
[development snapshots](docs/development.md#test-a-pre-release-napplet-in-the-installed-development-shell).
Preserve the retained app's identity and data. Use explicit disposable targets,
accounts and fixture packages. After each physical batch, reconcile jobs and
uncertain side effects, remove the exact temporary apps/runners and scratch, and
verify before/after inventories. Removing a retained app requires explicit owner
approval because it erases app data. Do not leave test launchers for the owner to
remove.

## Design rules

These rules come from an architecture review. They apply to every change. The
[architecture page](docs/architecture.md#design-rules-in-the-code) shows where
each one applies today and which existing code does not meet it yet. Do not add
to those exceptions.

1. **Saved data follows the user.** Data stored under a napplet version must
   define what happens on update, on rollback, and when a newer version is opened
   from a link. Test all three.
2. **Every store has an end of life.** A new table, file or secure record must say
   what removes it: a later update, a user action that removes data, or identity
   deletion. Test that removal.
3. **Never promise more than the code does.** Text that says data or access is
   kept, removed or unchanged needs a test that proves it.
4. **Define a capability once.** Capability names, dependencies, profiles and
   limits belong in `config/capabilities.json`. After changing it, run
   `node scripts/generate-capabilities.mjs` to rewrite the TypeScript, Java and
   Swift tables. Never edit those tables by hand. Each native host must still
   enforce the rules itself. Register the shell's handler, wording and icon for
   it together in `src/runtime/capability-registry.ts`.
5. **No new napplet-specific fixes in the shell.** Fix the general cause, or send
   the problem to the napplet's author. `config/napplet-fixes.json` lists every
   existing exception with its owner and the condition for removing it. A quality
   test fails when that list grows.
6. **Pass services by name.** Do not add another positional parameter to the
   runtime owner, capability receiver or capability broker. Add a new service to
   the named objects in `src/runtime/capability-services.ts`.
7. **React to revocation events; do not poll for them.** Check authority again
   before each effect. A timer may only be a slow fallback for a missed event.
8. **The focused napplet comes first.** A shared limit must reserve room for the
   focused napplet. Background napplets must be releasable by a general rule that
   does not name a particular napplet.

## Protocol and security changes

**Prefer existing NAPs. Do not extend a NAP without prior discussion and
explicit approval from the project owner.** Before implementing an extension,
explain what the existing NAPs support, where they fall short, and how the
proposed change would affect napplets running on other shells. Obtain approval
for the specific extension. Approval of a feature alone does not cover a
protocol extension.

This applies to new methods, fields, messages and custom meanings for existing
fields, including optional, experimental and development-only extensions.

Check the owning NAP/NIP specification and immutable revision before changing its
surface. Compare fields, direction, errors, lifecycle and caller trust; library
exports and tests are implementation evidence, not protocol authority. Resolve
product and draft-contract decisions before widening capabilities.

Keep the shell independent of particular peer apps and napplets. For a new interop feature,
cite the pinned NAP section that defines the shared behavior. When a NAP leaves
transport or peering to the implementation, choose a peer-independent mechanism.
A peer app's invite format, private service, identity, or API is outside that
contract. Keep experiments with those conventions in a separate lab repository,
including experiments intended only for development builds. Bring them into
the shell when a NAP specifies the behavior, and test against that contract.
Use real napplets as external acceptance cases. A demo must open through the
same loader, permissions and signing paths available to any napplet.

Reusable transport libraries may come from another app's repository. Review
the API actually used, preserve attribution, and exercise it with independent
peers. Apply the same boundary to Settings, native bridges, feature flags,
build scripts and the runtime. Review the whole change before merging.

Carry accepted fields through every shell/host adapter and permission check.
Test denial, cancellation, stale replies, sender binding, payload integrity,
restart and revocation at the native boundary. Preserve unknown outcomes after
possible dispatch. Document unsupported operations and remaining conformance
gaps; never infer native security from upstream browser behavior.

Adapted from [Kehto's engineering guidance](https://github.com/kehto/web/blob/8ccc4f44b0a2bff3f16d1a4165d35b9c801b8634/AGENTS.md).
