# Biometric unlock for sync (macOS, iOS and iPadOS)

Status: implemented behind a switch that is off by default. The TypeScript side, the Rust error mapping and the mocked UI flows are tested. **The native keychain code has not been compiled for or run on a real Mac, iPhone or iPad.** Do the manual checks at the end of this document before a release that mentions the feature.

## What it does

Sync is unlocked each app session with the sync passphrase. With **Settings → Sync → Unlock sync with Touch ID / Face ID** on, this device keeps the 32-byte sync root key in the system keychain, and the next session can unlock sync with the device's biometrics instead of the passphrase.

- Platforms: macOS and iOS/iPadOS. On Windows and Linux the native commands answer "not available" and the switch is not rendered.
- Off by default. Turning it on needs sync to be unlocked in this session. Turning it off deletes the keychain item first.
- Where it is: on desktop the switch is a row in the full-width Devices card, so the Connection and Passphrase cards keep their heights; on iPhone and iPad it is in the Passphrase card. The unlock button and the reason line sit next to the passphrase field on the Sync page and in the locked sync popover or sheet.
- When sync is locked and the switch is on, the system prompt is shown once per app session without a click, and an **Unlock with Touch ID / Face ID** button asks again. Every failure leaves the normal passphrase field in place with a one-sentence reason. Nothing here blocks the app, deletes local data or writes to the bucket.
- The sync object format, the sync header, the wire format, the `.t3key` recovery file and the database schema are unchanged. The only persistent additions are one keychain item and one optional boolean (`biometricUnlock`) in the existing local, never-synced, encrypted sync settings (configuration row `991`). The boolean is written only while the switch is on.

## What is stored where

| Data | Where | Notes |
|---|---|---|
| Sync root key (32 bytes) | System keychain, generic password. iOS: service `dev.track3.ios.sync-biometric`. macOS: service `dev.track3.sync.biometric` in the data protection keychain. Account `sync-root-key` on both. | `kSecAttrAccessibleWhenUnlockedThisDeviceOnly`, `kSecAttrSynchronizable = false`, access control `kSecAccessControlUserPresence`. Only while the switch is on. |
| The switch (`biometricUnlock: true`) | Local configuration row `991`, encrypted with the app's local key | Never synced. Absent when off. |
| Sync passphrase | Not stored (unchanged) | Memory of the session that typed it |
| S3 credentials | Local configuration row `991` (unchanged) | Not in the keychain item |

The keychain item holds the root key and nothing else: no passphrase text, no endpoint, bucket or credentials.

## Decisions and their trade-offs

1. **`userPresence`, not `biometryCurrentSet`.** The item can be read after Touch ID or Face ID, or after the device password or passcode, which the system offers as its own fallback. It stays readable when fingerprints or a face are added or removed. `biometryCurrentSet` would invalidate the item on any enrolment change and would refuse the device password, which is safer against someone who knows the password and friendlier to nobody else. The owner chose the friendlier option. Consequence: **on this device the secrecy of synced data now rests on the device password as well as on the sync passphrase.** The help text under the switch says so.
2. **Turning it on needs enrolled biometrics.** The access control would also work with a passcode alone, but the feature is offered as biometric unlock, so a device with biometric hardware and nothing enrolled gets "not set up" and the switch stays off. A device without biometric hardware does not show the switch.
3. **Per device only.** `ThisDeviceOnly` accessibility and `kSecAttrSynchronizable = false` keep the item out of iCloud Keychain. A `ThisDeviceOnly` item is not usable after a restore to another device. On macOS the item is in the data protection keychain, never in the login keychain file.
4. **macOS needs an entitlement that the current release does not have.** The data protection keychain is the only macOS keychain that supports this access control, and it is open only to code signed with an application identifier (or keychain access group) entitlement, which needs a provisioning profile. `tauri.conf.json` signs ad hoc (`signingIdentity: "-"`, no entitlements). In such a build every keychain call returns `errSecMissingEntitlement`; the availability check sees that and the switch is not shown. **macOS users get the feature only after the release is signed with a Developer ID certificate, an embedded provisioning profile and a `keychain-access-groups` entitlement.** That signing change is not part of this work. The alternative that works with ad-hoc signing (login keychain plus an app-level `LAContext` check) was rejected: the keychain would not enforce the biometric check, and an ad-hoc signature changes with every update, so the keychain would ask for the login password after each one.
5. **The key is checked against the bucket before it is stored and before it is used.** Turning the switch on reads the bucket header and derives (or re-verifies) the key, so it needs a connection. Unlocking verifies the stored key against the live header with the same check as the recovery file (`unlockSyncHeaderWithKey`) and then starts the session on the recovery-key path (`rootKey`, no passphrase).
6. **Only a proven mismatch deletes the key.** If the header rejects the stored key, the item is deleted and the switch goes off. A missing header, an unreadable header or a network error is not proof, so the key stays and the reason says to try again. A bucket writer who replaces the header can therefore make this device drop its stored key; the user then needs the passphrase or a recovery file. Local data is not affected, and that attacker could already delete the bucket contents.
7. **The key is dropped when its bucket goes away.** Disable sync, Turn off sync on this device, Forget remote data, saving a different endpoint, region, bucket, prefix or addressing style, and creating a new header all delete the item and clear the switch. These deletes are best effort: if the keychain refuses, the settings are still cleared and the leftover item is replaced the next time the switch is turned on.
8. **Turning the switch off deletes first.** If the delete fails, the switch stays on and says so, because the key may still be in the keychain.
9. **The prompt text comes from Rust, not from the webview.** The webview sends only a locale; `prompt_reason` picks a fixed English or Chinese sentence. A script in the webview cannot put its own words into a system authentication dialog.
10. **No fallback storage.** There is no file fallback on the simulator or anywhere else. Where the keychain cannot protect the item, the feature is unavailable.
11. **No new dependency and no new capability.** macOS uses hand-written declarations of the Security, CoreFoundation and Objective-C runtime functions it calls, in `src-tauri/src/macos_biometric.rs`; iOS uses the existing Swift bridge pattern in `Track3Native.swift`. `Cargo.toml`, `Cargo.lock` and `src-tauri/capabilities/` are unchanged. `kSecUseDataProtectionKeychain` (macOS 10.15) is looked up with `dlsym` and LocalAuthentication is opened with `dlopen`, so the app still starts on older systems, where the feature reports "not available".

## Commands and errors

Four application commands are registered in all four handler lists of `src-tauri/src/app.rs` (debug and release, iOS and desktop). On Linux and Windows a stub backend answers.

| Command | Result |
|---|---|
| `sync_biometric_available` | `true` when the device has biometric hardware and this build may use the keychain |
| `sync_biometric_store(rootKey)` | Checks enrolment, replaces any older item, stores the key. `rootKey` is canonical base64 of exactly 32 bytes; anything else is refused before the keychain is touched. |
| `sync_biometric_load(locale)` | Shows the system prompt and returns the key as base64 |
| `sync_biometric_delete` | Deletes the item; a missing item is success |

Errors cross IPC as one of six fixed strings, built in `sync_biometric.rs` and parsed against an allow-list in `biometric-key.ts`. No native message text and no key byte can be part of an error.

| Native result | IPC error | UI reason | Key and switch |
|---|---|---|---|
| `errSecUserCanceled` (-128) | `user_cancelled` | cancelled | kept, on |
| `errSecAuthFailed` (-25293) | `lockout` | could not confirm it is you | kept, on |
| `errSecItemNotFound` (-25300) | `item_missing` | key no longer on this device | switch off |
| `errSecMissingEntitlement` (-34018), `errSecNotAvailable` (-25291), `errSecUnimplemented` (-4), no biometric hardware | `not_available` | not available on this device | kept, on (the switch is hidden at the next start) |
| No passcode, or no enrolled biometrics, when turning on | `not_enrolled` | not set up | switch stays off |
| Any other status | `failed:<status>` | keychain error, with the code | kept, on |
| Header rejects the key (TypeScript) | n/a | mismatch | item deleted, switch off |
| Header missing or unreadable, network error (TypeScript) | n/a | connection | kept, on |

`errSecAuthFailed` is what the keychain returns when the system gives up on authentication. It is shown as a lockout; whether every lockout on every OS version arrives with this status is not verified.

## Key handling in memory

- Rust keeps the decoded key in a heap buffer (`RootKey`) that is overwritten with volatile writes when dropped, and overwrites the incoming base64 `String` as soon as it is decoded. `RootKey` has no `Debug`, `Clone` or `Serialize`.
- TypeScript holds the key as a `Uint8Array` and fills it with zeros in `finally` blocks, like the recovery-file code.
- Limits: the key crosses IPC as a base64 JavaScript string, and JavaScript strings cannot be wiped before garbage collection. Tauri's IPC layer and the Security framework make their own copies, which this code cannot reach. The base64 string that Rust returns from `sync_biometric_load` is handed to Tauri and is not wiped.
- The key is never logged, never part of sync diagnostics, never in an error, and never written to the settings row. `runtime-biometric.test.ts` asserts this with the stored key as a sentinel over console output, status, diagnostics, errors and saved settings.

## Attackers and controls

| Attacker capability | Consequence and control |
|---|---|
| Has the unlocked device and can pass its biometrics | Can unlock sync on this device. This is the feature. The help text states it. |
| Knows the device password or passcode | Same as above: `userPresence` accepts it. Choose `biometryCurrentSet` in a later change if this is not acceptable; see decision 1. |
| Has the locked device, no password | The item is `WhenUnlocked`, so it is not readable while the device is locked. Hardware attacks on the device are out of scope. |
| Reads the app's files or a device backup | The key is not in the app's files. `ThisDeviceOnly` items do not restore to another device. The settings row holds only the boolean. |
| Has the user's iCloud account | The item is not synchronizable and is not in iCloud Keychain. |
| Reads the S3 bucket | Unchanged: can attack the header's passphrase offline. The keychain item adds no remote target. |
| Writes to the S3 bucket | Can replace the header so that this device deletes its stored key (decision 6). Cannot obtain the key. |
| Enrols a new fingerprint or face on the unlocked device | Needs the device password to do so, and the password alone already unlocks the item. |
| Runs a script inside the app's webview | Can call the four commands. `load` still shows the system prompt and the fixed reason; `store` and `delete` can only cost convenience (a wrong stored key is deleted at the next use). This is the same position as a script that reads the passphrase field. Application commands are not restricted by the capability files in this project; that is unchanged. |
| Reads logs or diagnostics | Finds no key material; see above. |
| Malware running as the user, a compromised OS, memory extraction | Out of scope, as in `docs/sync-recovery-threat-model.md`. |

## What happens when the device changes

| Change | Expected behaviour | Verified |
|---|---|---|
| Fingerprint or face added or removed | Item stays readable (`userPresence`) | No |
| Biometrics turned off, passcode still set | The switch is hidden or reports "not set up" for turning on; an existing item still unlocks with the passcode from the button | No |
| Passcode or login password removed | The system makes the item unreadable or deletes it; the unlock fails and the passphrase field remains | No |
| Restore to a new device, or app reinstalled | No item; the first unlock reports "no longer on this device", clears the switch and asks for the passphrase | No |
| App data copied to a computer without the feature, or biometric hardware no longer reported | The switch is not shown and no prompt appears; the boolean stays in the settings until sync is disabled, which also deletes any stored item | By unit test |
| Sync passphrase changed elsewhere (new header) | The stored key fails the header check and is deleted | By unit and browser tests with a fake keychain |

## Simulator and unsigned builds

The iOS simulator has no Secure Enclave, and an unsigned simulator build has no keychain entitlement. The status check returns `errSecMissingEntitlement` there and the switch is hidden. A signed simulator build with Face ID enrolled in the simulator menu may show the switch; that path is not tested and proves nothing about a device. A macOS build without the entitlement (`tauri dev`, the current ad-hoc release) hides the switch.

## Tests

- `src/middlelayers/sync/biometric-key.test.ts`: the state machine and the IPC bridge (error allow-list, key size).
- `src/middlelayers/sync/runtime-biometric.test.ts`: turning on needs `ready`; turning off deletes; each failure falls back to the passphrase; a rejected key is deleted and the bucket is untouched; disable, forget and a bucket change delete the key; the key sentinel never leaks.
- `src/components/settings/sync-biometric.test.tsx`: the switch, the button, the one automatic prompt, the status line and markers.
- `src-tauri/src/sync_biometric.rs` unit tests (run by `cargo test -p track3-pure-tests --lib`): error codes, status mapping, strict base64, wiping, prompt text.
- `tests/e2e/sync-biometric.spec.ts` and `tests/e2e/ios-sync-biometric.spec.ts`: on, relaunch, off, cancelled, lockout, missing key, rejected key and not enrolled, against the mocked bridge.
- `src/test/tauri-acl.test.ts`: the four commands are registered in every handler list.

`src-tauri/src/macos_biometric.rs` and the Swift functions are only type-checked by eye and, for the Rust file, by a scratch `cargo check` on Linux with the framework link attributes removed. No Apple toolchain was available.

## Manual checks on real hardware (none done yet)

Run on a Mac with Touch ID (a build signed as in decision 4), an iPhone with Face ID and, if possible, a device with Touch ID.

1. First enable: unlock sync with the passphrase, turn the switch on. No prompt is expected when storing. The status line says the unlock is on.
2. Relaunch: the system prompt appears once without a click, and sync becomes ready after a successful match.
3. Prompt text: macOS shows "Track3 is trying to unlock sync on this device."; iOS with Touch ID shows "Unlock sync on this device"; Face ID shows the `NSFaceIDUsageDescription` text, which now names both the app lock and sync unlock. Check the Chinese text with the app set to Chinese.
4. Cancel: the passphrase field stays, the reason says cancelled, and no second prompt appears by itself. The button asks again.
5. Wrong finger or face: the system retries, then offers the password or passcode.
6. Password or passcode fallback: entering it unlocks sync.
7. Too many failures: the reason line appears and the passphrase still works. Note the status code if the reason is the generic keychain error.
8. No biometrics enrolled: turning the switch on is refused with "not set up". Remove all fingerprints with the switch on, relaunch, and check what the button does.
9. Change fingerprints or re-enrol the face with the switch on: the next relaunch still unlocks.
10. Disable: turn the switch off, relaunch, no prompt. Confirm the item is gone (on macOS, `security` cannot list data protection items; check that turning it on again and relaunching still works).
11. Disable sync, Turn off sync on this device and Forget remote data: each clears the switch; after setting sync up again the switch is off.
12. Offline: with the switch on, relaunch without a network. After the biometric match the reason says the key could not be checked; the key is kept; unlocking works once the network is back.
13. iOS app lock on: note whether two Face ID prompts in a row at start are acceptable.
14. Wake from sleep or app switch during the prompt, and the prompt on an external display or with the lid closed (macOS).
15. A Mac without Touch ID, and the ad-hoc signed build: the switch is not shown.
16. An iPad in Split View: the switch row and the status line fit the passphrase card.
