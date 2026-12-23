# Approval proof fixture

This template preserves the test-only app entry used by the iPhone approval
proof. Materialize it under `.tools/`; never use it for a normal application build.

## iOS public rejection fixture

This fixture composes the production shell, runtime, approval service, native
port, SQLite workspace, and `createApprovalOwner`. Its identity is the labelled
public scalar-2 public key. Its signing and publication effects always fail. It
does not open the protected iOS identity store. Without a saved key, the app shows
the sheet that comes before an external signer, which is what this journey reads.
`SigningReviewTests.swift` covers the native review that a saved key gets.

From the repository root:

```sh
mkdir -p .tools/approval-fixture
cp tests/native/approval-fixtures/ios-public-entry.tsx.template .tools/approval-fixture/index.tsx
cmp tests/native/approval-fixtures/ios-public-entry.tsx.template .tools/approval-fixture/index.tsx

# Select full Xcode as described in docs/development.md.
export ENTRY_FILE="$PWD/.tools/approval-fixture/index.tsx"
export DERIVED_DATA=/private/tmp/hypergolic-ios-approval-fixture-derived
xcodebuild -workspace ios/Hypergolic.xcworkspace \
  -scheme Hypergolic \
  -configuration Release \
  -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$DERIVED_DATA" \
  PRODUCT_BUNDLE_IDENTIFIER=org.nostrocket.hypergolic.approvalfixture \
  CODE_SIGNING_ALLOWED=NO \
  build
```

Choose an already-booted disposable Simulator explicitly. Reset and install
only the isolated fixture bundle, then run the existing public UI journey into
a new output directory:

```sh
export UDID=<chosen-simulator-udid>
export APP="$DERIVED_DATA/Build/Products/Release-iphonesimulator/Hypergolic.app"
xcrun simctl uninstall "$UDID" org.nostrocket.hypergolic.approvalfixture 2>/dev/null || true
xcrun simctl install "$UDID" "$APP"

python3 tests/native/ios-driver.py \
  --udid "$UDID" \
  --bundle-id org.nostrocket.hypergolic.approvalfixture \
  --repo "$PWD" \
  --expected-title 'Approval Lab 4' \
  approval-review \
  --output /private/tmp/hypergolic-ios-approval-review
```

The journey never taps **Continue to signer**. It proves public review, rejection,
queue pause/resume, and background pause on the Simulator. It does not prove
protected storage, device authentication, signing, publication, screen-capture
behavior, or physical-device behavior.
