# Shell protocol conformance

Run `pnpm run conformance` from the repository root to compare Hypergolic with its pinned NIP-5D draft and NAP requirements. Each row links to its specification and any accepted issue. Chromium and WebKit exercise the built host with the bundled UX Lab guest. Component cases call the production handlers with local fixtures. The runtime browser report supplies separate Chromium and WebKit results for Media ownership, retirement, long-form seek and Neighbor operations. Physical playback and Bluetooth have separate acceptance checks.

The published-bootstrap regression compares the first script of a verified napplet with a plain browser frame in Chromium and WebKit. It checks the guest’s global properties, the domains offered under `window.napplet`, and the pinned Notify, Upload and Outbox methods with and without grants. Separate cases observe Theme delivery on the port and verify that closing one listener leaves another active. The only extra names allowed alongside `napplet` are the six locked, undefined WebRTC aliases. [Pinned NIP-5D namespace rule](https://github.com/dskvr/nips/blob/c56ab13d448b9995db58885813e9901569a96218/5D.md#security-considerations) · [Published bootstrap cases](../runtime/tests/published-bootstrap.spec.ts)

## Run locally

Use the Node and pnpm versions in the [development guide](development.md). Install the root and runtime dependencies and the two browser engines once.

```sh
pnpm install --frozen-lockfile
pnpm run runtime:install
pnpm --dir runtime exec playwright install chromium webkit
pnpm run conformance
```

Use `pnpm run conformance --strict` to return a failure while any measured or reviewed gap is present. Use `--json report.json` or `--markdown report.md` to write a report. The required `runtime-host` check on main waits for the browser conformance report, shared behavior suite, Android release build and iOS release build. Each job must pass, including its native regressions. Open the workflow summary for the table or download the **shell-conformance** artifact. The README issue count includes all open conformance work, including requirements with no automated case yet. [CI runs](https://github.com/nostrocket/hypergolic/actions/workflows/check.yml) · [Open conformance issues](https://github.com/nostrocket/hypergolic/issues?q=is%3Aissue%20is%3Aopen%20label%3Aconformance)

## Read a result

| Result | Effect on the default gate |
|---|---|
| Pass | The stated observation held for this build. |
| Known gap | This individual check failed as recorded in its linked issue. |
| Regression or check error | CI fails. Inspect the observation, browser setup, missing case or changed review evidence. |
| Retire baseline | A previously failing check passed. Remove its issue exception from that rule and keep the check. Other parts of the issue may still be open. |

The rule catalog covers selected operations in the ordinary shell domains. For example, Config has separate cases for a default the user never touched and a value the user explicitly saved. Two browser results for the same defect count as one issue. Passing an individual rule gives evidence about that observation. Physical devices, operating-system signers and any untested operations retain their own acceptance requirements. [Rule catalog](../tools/conformance/rules.mjs) · [Component cases](../tools/conformance/component-cases.mjs) · [Device acceptance](testing.md)

The signing check exercises rejection of ciphertext sent through generic Relay and Outbox publication. Separate NIP-04 and NIP-44 cases use the reviewed direct-message path. Chromium and WebKit exercise plaintext-only recipient queries and subscriptions through the Relay SDK. The trusted runtime verifies the original signed ciphertext, and the sender receives a signed publication receipt. Physical signer and relay acceptance tests are tracked separately. [Signing issue](https://github.com/nostrocket/hypergolic/issues/106)

## Follow upstream changes

`pnpm run conformance:drift` compares the pinned file bytes with the corresponding live branches on GitHub. The scheduled workflow runs daily at 03:23 UTC and maintains one review issue when documents change. An upstream read failure fails the job and leaves the issue alone. The checker on a pull request continues to use its reviewed pins.

Review the linked text, adjust affected cases, and update the pin in the same PR. For new rules, choose a stable ID, identify the exact requirement, and register an observation in the runner. A setup error must throw. A known-gap exception belongs to the individual behavior it covers. Prefer an existing named component test when it directly observes the requirement. [Watched documents](../tools/conformance/specs.json) · [Drift workflow](../.github/workflows/protocol-drift.yml)

The independent Lean reference shell supplies pinned inputs and expected results. CI runs selected steps from 26 of its 44 traces, including settings, storage, messaging and relay operations. The coverage table identifies the exact draft matches, step boundaries and reasons for each deferred trace. [Reference shell coverage](reference-shell-traces.md)

## Gamepad

The upstream Lean reference revision has no Gamepad oracle. Hypergolic checks its own [Lean model](../tools/conformance/gamepad/Gamepad.lean) against the [pinned draft](https://github.com/napplet/naps/blob/0b28f77e3dfa0f07dd7c0f9d61a7090ee99f3a5e/naps/NAP-GAMEPAD.md). Its theorems cover neutral input on focus loss or hiding and silence after unsubscribe or session end. The conformance runner replays the generated trace through the published-document host on Chromium and WebKit with simulated browser and native controller sources. It compares wire snapshots and the guest binding, and exercises focus transfer between two retained subscribers. The [model workflow](../.github/workflows/gamepad-model.yml) verifies the proofs and regenerates the trace when the model or fixture changes. With Lean 4.36.0 installed, verify the fixture and proofs from the repository root.

```sh
lean --run tools/conformance/gamepad/Gamepad.lean | diff - tools/conformance/gamepad/trace.json
```

To run the published Controller Tester against that reader, provide the original HTML at SHA-256 `0ec2343952dda790f7051eea8acb6b6f4963200d32446516a91a0b227c97139e`. The replay checks the app's own input, focus, and disconnect indicators. A physical Xbox controller and standalone Android and iOS builds have separate acceptance results.

```sh
node --input-type=module -e 'import {observeControllerTester} from "./tools/conformance/gamepad.mjs"; for (const engine of ["chromium", "webkit"]) console.log(engine, await observeControllerTester(engine, process.argv[1]));' controller-tester.html
```

## Neighbor

The reference is the [pinned NAP-Neighbor draft](https://github.com/napplet/naps/blob/e17ceb62a74f6bbbc29b80cce014ddaee9fb9b6b/naps/NAP-NEIGHBOR.md).
Run the [Neighbor proof and native replays](../tools/conformance/neighbor/README.md) alongside
the runtime and guest tests. Physical acceptance covers comparison on both phones, delivery in both
directions with Wi-Fi and cellular off, loss of reachability and reconnect. Record the receiving
guest's visible bell or message text for each direction.

The Outbox and Upload regressions hold a controlled peer acknowledgement across withdrawal and regrant. A live route can complete once. A revoked route returns the owning domain’s failure with `revoked`. When bytes may have reached the peer, the trusted receipt keeps the remote outcome unknown. The Android and iOS jobs exercise their native publication owners and Upload result handling. The shared tests also exercise the two-peer Upload transfer and delayed chunk progress. [CI steps](../.github/workflows/check.yml) · [Upload transfer cases](../tests/network/upload-neighbor-receipt.test.ts) · [Pinned revocation rule](https://github.com/napplet/naps/blob/e17ceb62a74f6bbbc29b80cce014ddaee9fb9b6b/naps/NAP-NEIGHBOR.md#shell-behavior)

## Count

The local Lean oracle checks how relay accuracy and the caller’s options determine whether Count returns a certified exact value, a disclosed estimate or an unavailable result. Its generated cases include both zero and positive counts. The published-guest replay checks those cases on Chromium and WebKit with only the Count grant. The replay also checks Printable Detail’s single-filter call and verifies the canonical list on the wire. Separate native transport tests verify that a correlated COUNT response terminates the operation and that ordinary REQ exchanges retain their original envelope rules.

```sh
lean --run tools/conformance/count/Count.lean | diff - tools/conformance/count/trace.json
```
