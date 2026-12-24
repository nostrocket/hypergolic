# Identity storage

## Current native vault

Production account operations use the native signing vault. The trusted owner
activates `HypergolicSignerCore` before opening
[`NativeIdentityVault`](../src/security/native-identity-vault.ts). React Native
receives public snapshots and opaque handles; generation, secret entry,
persistence, backup and signing remain native. See [signing core](signing-core.md)
and [external methods](external-signing.md).

The native owner admits one identity bootstrap per OS process, preventing a
replacement React runtime from opening competing services. Vault/account/epoch
checks apply around asynchronous work and mutations. Only a completely absent
store may initialize. Missing established state, corrupt metadata, unavailable
keys and unknown writes require recovery without replacement identities.

### Public-only profiles

Settings can add a validated npub or hexadecimal public key as a read-only
profile after shell and native confirmation. The native vault persists its public
metadata with origin `public`, no local key, no connected signer and no selected
signing method. It rejects duplicate saved public keys; selecting an existing
identity does not silently replace its signing method.

Native signing rejects a profile without a selected method before review or
transport dispatch. Switching profiles revokes prior session authority and keeps
existing identity data intact. A carried workspace does not transfer legacy-mode
consent: that choice is bound to both the exact publication and account public
key. Adding a public profile does not manufacture its follows, posts or activity.

### Android

[`NativeVaultFile`](../modules/signer-core/android/src/main/java/org/nostrocket/hypergolic/signercore/NativeVaultFile.java)
stores one AES-GCM authenticated record using `AtomicFile` in app no-backup
storage with an Android Keystore wrapping key. Writes check descriptor sync before
`finishWrite`, containing-directory and parent-directory sync after replacement,
then decrypted readback. Parent sync covers first directory creation. `AtomicFile`
owns stream/finish/fail lifecycle; its void/log-only finalization is not an
observable success result. Post-rename sync failure remains uncertain even if
proposed bytes can be read; never convert it to success or automatically retry.

The wrapping key requires unlocked state on API 28+. Matching filesystem,
Keystore, older-Android and power-loss behavior need device validation. The
[durability harness](../tests/native/signer-core/vault-durability/README.md) uses
actual file orchestration with explicit Android/Keystore/AtomicFile doubles; it
does not establish hardware protection or power-loss durability.

### iOS

[`NativeSignerVaultStorage`](../modules/identity-store/ios/NativeSignerVaultStorage.swift)
uses one AES-GCM authenticated file in a separate native namespace. The wrapping
key and guard receipt use `WhenUnlockedThisDeviceOnly` Keychain storage. Enforce
complete file protection, backup exclusion, permissions, fixed regular-file paths,
atomic replacement and decrypted readback. Inconsistent established state fails
closed. After reinstall removes the entire directory, surviving Keychain metadata
can initialize the new installation. A pending receipt distinguishes interrupted
first writes from a missing file in an established directory. On Android a wrapping
key without a vault file means an established record went missing, so it needs
recovery too. A failed first write removes the key it made.

## First run

Opening a new installation creates no key and writes nothing. Native code returns a
vault ID that lives in memory only, with no identities, and
[`FirstRun`](../src/shell/FirstRun.tsx) offers three choices: create an identity, enter
an `nsec` or encrypted backup, or connect a signer. Each choice uses the ordinary
native panels and confirmation. Its commit is the first write, so the vault is never
stored empty. Backing out stores nothing, and the next launch asks again.

An installation that already has a vault never sees these choices. Neither does one
whose vault is missing, damaged or unreadable: those keep their recovery screens. If
the first write itself fails, the app asks for a restart and then opens whatever was
stored.

## Identity recovery

When the first open finds a record that is missing, incomplete or damaged,
[`IdentityRecovery`](../src/shell/IdentityRecovery.tsx) asks the person to reopen the app, and
then offers two actions. A temporary read failure, such as a locked device, only offers to try
again.

- **Restore from backup** opens the native key panel for one `nsec` or encrypted backup. Native
  code reads the stored record again before it starts and again before it saves. A record that
  can now be opened is left in place, and the app asks for a restart. Otherwise the whole record
  directory is renamed, unchanged, to `native-signer-damaged-<n>` on Android or
  `NativeSigner-v1-damaged-<vault id>-<random>` on iOS, and the identity is saved in a new vault.
  Backing out moves nothing. If the app stops after the rename, the next open still asks for
  recovery and never looks like a new installation.
- **Copy report** copies the app version, system version and an error code. It never reads the
  vault, so it holds no keys or account names.

One backup restores one identity. That identity keeps its workspace, its block list and its
device label. Other identities can be added again in Settings and keep their workspaces, but
their block lists and labels are removed with the old vault.

A kept record stays encrypted, is excluded from device backups and is never read by the app
again. The app has no way to tell which identities it holds, so deleting an identity does not
remove it. It goes when the app's data is cleared or the app is uninstalled.

## Backup reminder

Home shows "Not backed up" after a relay accepts the first event signed by a key that
was created on this device. It ends when an encrypted backup is saved, shared or copied,
or when the person says they wrote the private key down. The app takes that answer on
trust and cannot check where a backup went. Imported keys, signer apps and read-only
profiles never get the reminder.

[`createBackupReminders`](../src/identity/backup-reminders.ts) keeps one public state for
each saved identity, `published` or `backed-up`, in its own SQLite store. The record is
removed when its identity is deleted. The store holds no key material.

## Simulator limitation

Simulator lacks required protected-file behavior and is rejected; production has
no alternate backend or bypass flag. Availability is an environment preflight,
not proof that subsequent storage operations will satisfy their guards. Public
fixture identities test shared UI without claiming protected persistence,
authentication or signing. The entry restriction and physical tests are separate
from those fixtures; see [testing](testing.md).

## Namespace transition and recovery

The new vault intentionally starts in its own namespace. Pre-release SQLite
identity journals and Expo SecureStore account records are not automatically
migrated or erased. Workspace and ordinary nonsecret SQLite stores remain
separate from the account commit boundary. Removing a native local method or
account does not claim deletion of legacy key copies.

A native mutation must durably write and verify readback before public success.
Known pre-effect cancellation differs from uncertain acknowledgement after a
possible commit. Uncertainty revokes cached authority and requires recovery;
old workspace authority cannot continue under an assumed account selection.
Keep existing corrupt/incomplete records intact. Never clear them based on logs
or silently initialize a replacement. Generic SecureStore's tracked patch limits
data exports to the exact native configuration service/scope/protection profile;
it is not a secret-vault compatibility bridge.

## Native authentication and Settings integration

Authentication binds the exact live native owner/session, action, account, vault
revision and deadline. No Expo method accepts an authentication outcome,
inventory, secret path or replacement runtime identity. Backup, local-key removal
and account deletion use separate exact-action permits. Cancellation, lock,
background/protected-data loss and replacement ownership revoke work. Late
callbacks/cleanup affect only their own attempt.

Every supported system can protect these actions, and a device without a screen lock is told to
set one. Android 11 and later use one system prompt inside the action. Android 8 to 10
confirm the screen lock on a separate system page, which pauses the app and ends native work,
so that check runs first and leaves one native permit for the next action of the same kind. The
permit lasts two minutes and ends if the app leaves the foreground again. iOS uses fresh
`deviceOwnerAuthentication` with passcode fallback and no biometric reuse window;
missing passcode or Face ID usage description leaves the action unavailable.
Face ID can answer before the app is active again, so backup and deletion both wait
up to five seconds for it before they go on.

iOS carries one absolute 60-second monotonic deadline through authentication,
backup read and both deletion permits. Delayed timers cannot extend it.
Protected action denial keeps known unchanged state; a failed/uncertain durable
write requires recovery even if a later read returns expected bytes or absence.
See [account transitions](identity-switching.md) for inactive deletion and workspace
retention. Unsupported authentication leaves the action unavailable.

## Encrypted backup

An encrypted backup is the main choice. After authentication, a native panel asks for a new
password twice. It needs at least 12 characters, and nobody can recover it. Native code then
encrypts the key as [NIP-49](https://github.com/nostr-protocol/nips/blob/master/49.md)
`ncryptsec` text, with scrypt at 64 MiB (`log_n` 16) and XChaCha20-Poly1305. The key is read only
after the password is chosen. The password and key never reach shared code.

Native code also keeps the encrypted text. Shared code asks it to save a file, open the share
sheet or copy the text, and learns only whether that happened. The text survives the app
leaving the foreground, because the file picker and share sheet can do that, and is dropped
when the review closes, the identity changes or the app process ends. Android reads a saved file
back before reporting success. The copied text is marked sensitive on Android and stays off other
devices on iOS.

The import panel accepts `nsec` and `ncryptsec`. For `ncryptsec` it asks for the password and
decrypts natively. A wrong password and a damaged backup cannot be told apart. Backups that
need more than 256 MiB are refused, because the system could end the app.

## Showing the private key

The key itself is an advanced option. Review names the selected local account's public key
before explicit authentication. Native UI alone renders `nsec`; shared code receives completion
only, and the panel has no copy or share action. The key hides one minute after it appears.
"Keep showing" adds a minute each time, up to five minutes in all. Nsec
uses [NIP-19 01e707b](https://github.com/nostr-protocol/nips/blob/01e707bacdc87cf262db80545aecaa8f17ac2a4f/19.md):
ordinary Bech32, `nsec`, 32-byte nonzero secp256k1 scalar.

The Android key and signer link entry fields are ordinary password fields for
screen readers, which announce the field and masked characters. They stay excluded
from autofill and content capture.

Android uses a `FLAG_SECURE` native panel and excludes secret content from
accessibility, autofill and content capture. Owned mutable buffers clear on hide,
focus loss, background, cancellation or expiry. This does not guarantee erasure
of immutable Java/JSON strings or platform rendering buffers.

iOS starts concealed, warns that screenshots cannot reliably be prevented,
remains concealed during recording/mirroring and clears before app-switcher
snapshots. Dismissal requires fresh authentication. No secure-text-field layer
workaround is part of the design. Native readiness/activation waits preserve the
original owner, protected-data and absolute auth deadline. After successful iOS
backup authentication, at most five seconds may be spent waiting for active UIKit
before reading material; background/protected-data loss cancels that wait. This
does not extend the absolute 60-second attempt. Authentication success
alone does not establish safe presentation readiness.

Keep independent backups for any imported key. Bulk application-data export and
migration are separate unfinished features. Local-key removal keeps the account,
connections and napplet data; inactive-account deletion removes its methods
and its napplet data.
Neither operation guarantees deletion of independent backups or legacy namespaces.

## Verification

```sh
pnpm run test:signer
pnpm run test:security
pnpm run test:storage
```

Use [signer suites](../tests/native/signer-core/README.md),
[configuration bridge checks](../tests/native/securestore-config/README.md) and
[backup panel checks](../tests/native/identity-unit/ios-backup-panel/README.md)
for their explicit source/OS-double scopes. Earlier legacy-vault runtime results
do not establish acceptance of the new namespace. Physical at-rest protection,
authentication/capture, backup/deletion, recovery and full Phase 2/3 route
acceptance remain open; see [testing](testing.md).

## Workspace lock and signature confirmation

Open Settings and select Device privacy. Workspace
lock is shared by every account and defaults to off. Enabling it, disabling it,
or changing a signing confirmation preference requires device authentication.
Unlock uses the system biometric or device credential. The Android system prompt
requires API 30 or later and a configured screen lock.

When enabled, the workspace starts locked. Leaving the application hides its
recent-apps preview. Returning within one minute restores access. A cold start,
Lock now, Android screen-off, or an iOS protected-data loss requires another
unlock. iOS delivers protected-data loss according to the device's lock policy.
Older Android versions use a secure activity window while workspace lock is
enabled, which also restricts screenshots. Workspace lock protects the interface.
Existing identity storage and backup authentication remain independent.

Signature confirmation is stored separately for each public key and signing
method category. Local signing and additional confirmation before external
signer handoff both start off. Once enabled, approval of the exact event opens
a fresh device prompt before signing or signer handoff. This applies to sign-only
and publication requests. A reviewed publication sends the authorized signed
event to its reviewed destinations without another device prompt for each relay.
An app unlock has no authority over an event. A refusal or expired source
ends the request before dispatch. External signers keep their own prompts.
