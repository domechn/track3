# Biometric unlock for sync (macOS, iOS and iPadOS)

Status: implemented behind a switch that is off by default. The TypeScript side, the Rust error mapping and the mocked UI flows are tested. **The native keychain code has not been compiled for or run on a real Mac, iPhone or iPad.** Do the manual checks at the end of this document before a release that mentions the feature.

## What it does

Sync is unlocked each app session with the sync passphrase. With **Settings → Sync → Unlock sync with Touch ID / Face ID** on, this device keeps the 32-byte sync root key in the system keychain, and the next session can unlock sync with the device's biometrics instead of the passphrase.

- Platforms: macOS and iOS/iPadOS. On Windows and Linux the native commands answer "not available" and the switch is not rendered.
- macOS has two modes, chosen by how the build is signed (decision 4). **Strong**: the system keychain enforces the Touch ID check, as on iOS; it needs a build signed with a keychain entitlement. **App-gated**: the current ad-hoc signed release keeps the key in the login keychain and Track3 itself asks for Touch ID before it reads the key. App-gated is weaker, and the settings row says so whenever it is active.
- Off by default. Turning it on needs sync to be unlocked in this session. Turning it off deletes the keychain item first.
- Where it is: on desktop the switch is a row in the full-width Devices card, so the Connection and Passphrase cards keep their heights; on iPhone and iPad it is in the Passphrase card. The unlock button and the reason line sit next to the passphrase field on the Sync page and in the locked sync popover or sheet.
- When sync is locked and the switch is on, the system prompt is shown once per app session without a click, and an **Unlock with Touch ID / Face ID** button asks again. Every failure leaves the normal passphrase field in place with a one-sentence reason. Nothing here blocks the app, deletes local data or writes to the bucket.
- The sync object format, the sync header, the wire format, the `.t3key` recovery file and the database schema are unchanged. The only persistent additions are one keychain item and one optional boolean (`biometricUnlock`) in the existing local, never-synced, encrypted sync settings (configuration row `991`). The boolean is written only while the switch is on.

## What is stored where

| Data | Where | Notes |
|---|---|---|
| Sync root key (32 bytes), iOS and macOS strong mode | System keychain, generic password. iOS: service `dev.track3.ios.sync-biometric`. macOS: service `dev.track3.sync.biometric` in the data protection keychain. Account `sync-root-key` on both. | `kSecAttrAccessibleWhenUnlockedThisDeviceOnly`, `kSecAttrSynchronizable = false`, access control `kSecAccessControlUserPresence`. Only while the switch is on. |
| Sync root key (32 bytes), macOS app-gated mode | Login keychain, generic password, service `dev.track3.sync.biometric.login`, account `sync-root-key` | No `kSecAttrSynchronizable`, `kSecUseDataProtectionKeychain`, access control or accessibility attribute: file-based keychain queries can reject or miss items when explicitly given `kSecAttrSynchronizable = false`. The login keychain item is local by default. Default access list (the build that stored it). Only while the switch is on. |
| The switch (`biometricUnlock: true`) | Local configuration row `991`, encrypted with the app's local key | Never synced. Absent when off. |
| Sync passphrase | Not stored (unchanged) | Memory of the session that typed it |
| S3 credentials | Local configuration row `991` (unchanged) | Not in the keychain item |

The keychain item holds the root key and nothing else: no passphrase text, no endpoint, bucket or credentials.

## Decisions and their trade-offs

1. **`userPresence`, not `biometryCurrentSet`.** The item can be read after Touch ID or Face ID, or after the device password or passcode, which the system offers as its own fallback. It stays readable when fingerprints or a face are added or removed. `biometryCurrentSet` would invalidate the item on any enrolment change and would refuse the device password, which is safer against someone who knows the password and friendlier to nobody else. The owner chose the friendlier option. Consequence: **on this device the secrecy of synced data now rests on the device password as well as on the sync passphrase.** The help text under the switch says so.
2. **Turning it on needs enrolled biometrics.** The access control would also work with a passcode alone, but the feature is offered as biometric unlock, so a device with biometric hardware and nothing enrolled gets "not set up" and the switch stays off. A device without biometric hardware does not show the switch.
3. **Per device only.** `ThisDeviceOnly` accessibility and `kSecAttrSynchronizable = false` keep strong-mode items out of iCloud Keychain. A `ThisDeviceOnly` item is not usable after a restore to another device. In the macOS strong mode the item is in the data protection keychain, never in the login keychain file. The app-gated item is in the login keychain file: it omits the synchronizable attribute (the file-based item is local by default), but that file is part of the user's account, so it is in Time Machine backups and moves with Migration Assistant, protected by the login password.
4. **macOS has two modes, and the build's signature picks one.**
   - *Strong.* The data protection keychain is the only macOS keychain that supports this access control. It is open only to code signed with an application identifier (or keychain access group) entitlement, which needs a provisioning profile and therefore an Apple Developer account. A build that has it stores the item exactly as iOS does, and the system enforces the check for every process.
   - *App-gated.* `tauri.conf.json` signs ad hoc (`signingIdentity: "-"`, no entitlements), so in the current release every data protection keychain call returns `errSecMissingEntitlement` (-34018). Such a build stores the key as a generic password in the **login keychain** and asks for the user itself: `LAContext evaluatePolicy:` with `LAPolicyDeviceOwnerAuthentication` (Touch ID, or the login password as the system's fallback, which is what `userPresence` accepts) and the same reason text, **before** it asks the keychain for the item. A cancelled, failed or locked-out prompt ends the unlock without a keychain call.

   The app-gated mode is the weaker variant. The owner accepted it on 2026-12-04 for the release without an Apple Developer account. In it the keychain does not enforce the Touch ID check; Track3 does. It stops someone who uses the unlocked Mac and opens Track3. It does not stop other software running as the same user, which can ask the login keychain for the item without ever meeting Track3's prompt (see the attacker table). The settings row says this in plain words whenever the mode is active, with a link to this document, and `sync_biometric_available` reports the mode (`strong` or `app-gated`) so the UI does not guess.

   The strong mode is preferred. `mode()` in `macos_biometric.rs` probes **write** capability with `SecItemDelete` on the fixed `entitlement-probe` account in the data protection keychain; it never names or reads the real key item. A read on an unentitled ad-hoc build can say `errSecItemNotFound` (-25300) instead of `errSecMissingEntitlement` (-34018), falsely selecting strong. The delete probe expects -34018 for an ad-hoc build, selecting app-gated; 0 or -25300 selects strong. Any other code, including -25308 (a locked keychain cannot prove write access), -50 and -25291, hides the switch rather than guessing. The status check logs only the probe or login-check step and numeric code when it hides the switch. These native results must be confirmed on a real Mac. If a later strong delete, add or read returns -34018 despite the probe, that call retries **once** in app-gated mode: store deletes and adds in the login keychain, load uses Track3's prompt before the read, and switch-off ignores the failed strong delete. A second -34018 is reported, with no loop. A build that uses strong mode only deletes the login item unless this fallback proves it cannot use strong mode. Each mode has its own service name, so the item itself records which mode wrote it, and load uses the item of the build's own mode. Store requires deleting its active mode's item, then attempts to delete the other mode's item. A failure of that other-mode cleanup is logged with its step and numeric code but cannot stop the store. Switch-off similarly ignores an inactive-mode delete failure, including -34018, -50 or -25291, and reports only an active-mode failure. A key stored by an ad-hoc build is therefore not carried into a later signed build: the first unlock there reports "no longer on this device", deletes the leftover login keychain item, turns the switch off and asks for the passphrase. If the login keychain does not answer either, the switch stays hidden.
5. **The key is checked against the bucket before it is stored and before it is used.** Turning the switch on reads the bucket header and derives (or re-verifies) the key, so it needs a connection. Unlocking verifies the stored key against the live header with the same check as the recovery file (`unlockSyncHeaderWithKey`) and then starts the session on the recovery-key path (`rootKey`, no passphrase).
6. **Only a proven mismatch deletes the key.** If the header rejects the stored key, the item is deleted and the switch goes off. A missing header, an unreadable header or a network error is not proof, so the key stays and the reason says to try again. A bucket writer who replaces the header can therefore make this device drop its stored key; the user then needs the passphrase or a recovery file. Local data is not affected, and that attacker could already delete the bucket contents.
7. **The key is dropped when its bucket goes away.** Disable sync, Turn off sync on this device, Forget remote data, saving a different endpoint, region, bucket, prefix or addressing style, and creating a new header all delete the item and clear the switch. These deletes are best effort: if the keychain refuses, the settings are still cleared and the leftover item is replaced the next time the switch is turned on.
8. **Turning the switch off deletes first.** If the delete fails, the switch stays on and says so, because the key may still be in the keychain.
9. **The prompt text comes from Rust, not from the webview.** The webview sends only a locale; `prompt_reason` picks a fixed English or Chinese sentence. A script in the webview cannot put its own words into a system authentication dialog.
10. **No file fallback.** The key is never written to a file of the app, on the simulator or anywhere else. The one fallback is the macOS login keychain of decision 4, which is named in the UI. Where neither keychain can be used, the feature is unavailable.
11. **No new dependency and no new capability.** macOS uses hand-written declarations of the Security, CoreFoundation and Objective-C runtime functions it calls, in `src-tauri/src/macos_biometric.rs`; iOS uses the existing Swift bridge pattern in `Track3Native.swift`. `Cargo.toml`, `Cargo.lock` and `src-tauri/capabilities/` are unchanged. `kSecUseDataProtectionKeychain` (macOS 10.15) is looked up with `dlsym` and LocalAuthentication is opened with `dlopen`, so the app still starts on older systems. The reply block that `evaluatePolicy:localizedReason:reply:` needs is also built by hand (a stack block with a type signature and one captured pointer); the calling thread waits for the reply. The pointer is a boxed channel sender that the reply itself owns and frees, so the LocalAuthentication thread never uses memory of the waiting thread's stack.
12. **An update can make the app-gated item unreadable, and nothing is deleted for that.** A login keychain item's access list names the application that created it by its code signature. An ad-hoc signature is only a hash of the binary, so to the keychain every update is a different application. After an update, reading the item may show the system's own dialog ("Track3 wants to use your confidential information stored in "dev.track3.sync.biometric.login" in your keychain"; **Always Allow** with the login password adds the new build to the access list), or the read may fail (`errSecAuthFailed`, `errSecInteractionNotAllowed`, a denied dialog). Any failure of the read after Track3's prompt passed, other than a missing item, is reported as `unreadable`: the item and the switch are kept, the passphrase field stays, and the reason line says "macOS blocked access to the stored key after an update. Type the passphrase; turn the option off and on again to store it again." Turning the switch off deletes the item and turning it on adds a new one for the current build. Store always deletes and adds; it never updates an item in place. Which of the dialog and the error a real Mac shows is not verified. The delete is not verified either: the old item's access list names the earlier build, so macOS may show its dialog for the delete too, or refuse it (`errSecAuthFailed`, `errSecInteractionNotAllowed`). Store stops at a failed delete, so in that case off and on does not store the key again and the passphrase remains the way in (check 23).
13. **The app-gated item is not opened to every application.** The Security framework can create a login keychain item that any application reads without a dialog: an access object whose decrypt ACL has a NULL application list (`SecAccessCreate`, then `SecACLSetContents`; the `security` tool's `-A` flag does this). An *empty* trusted list passed to `SecAccessCreate` means the opposite: no application is trusted and the dialog always appears. Opening the item would end the dialog after updates. It was evaluated and rejected: it removes the only check macOS itself makes on this item, so any process of the user could read the sync key silently; that cannot be described to a user as safe; and it relies on the legacy `SecAccess`/`SecACL` calls. The item keeps the default access list, the build that stored it, and the failure after an update is handled as in decision 12.

## Commands and errors

Four application commands are registered in all four handler lists of `src-tauri/src/app.rs` (debug and release, iOS and desktop). On Linux and Windows a stub backend answers.

| Command | Result |
|---|---|
| `sync_biometric_available` | `{ available, mode }`. `available` is `true` when the device has biometric hardware and this build may use a keychain. `mode` is `strong` or `app-gated`; only macOS can answer `app-gated`, and iOS, Windows and Linux always answer `strong`. |
| `sync_biometric_store(rootKey)` | Checks enrolment, replaces any older item, stores the key. `rootKey` is canonical base64 of exactly 32 bytes; anything else is refused before the keychain is touched. |
| `sync_biometric_load(locale)` | Shows the system prompt and returns the key as base64. In app-gated mode the prompt is Track3's own and comes before the keychain read. |
| `sync_biometric_delete` | Deletes the item; a missing item is success. On macOS it deletes the items of both modes. |

Errors cross IPC as a fixed reason, step (`status`, `store`, `load`, `prompt` or `delete`) and raw numeric OSStatus or LAError, built in `sync_biometric.rs` and parsed against allow-lists in `biometric-key.ts`. The old fixed reasons and `failed:<code>` still parse. Known codes retain their reasons; an unknown code is `failed`, with its step and code. No native message text and no key byte can be part of an error.

| Native result | IPC error | UI reason | Key and switch |
|---|---|---|---|
| `errSecUserCanceled` (-128) | `user_cancelled:<step>:-128` | cancelled, step and code | kept, on |
| `errSecAuthFailed` (-25293) | `lockout:<step>:-25293` | could not confirm it is you, step and code | kept, on |
| `errSecItemNotFound` (-25300) | `item_missing:<step>:-25300` | key no longer on this device, step and code | switch off |
| `errSecMissingEntitlement` (-34018), `errSecNotAvailable` (-25291), `errSecUnimplemented` (-4), no biometric hardware | `not_available:<step>:<code>` | not available on this device, step and code | kept, on (the switch is hidden at the next start) |
| No passcode, or no enrolled biometrics, when turning on | `not_enrolled:status:<code>` | not set up, step and code | switch stays off |
| Any other status | `failed:<status>:<step>` | keychain error, step and code | kept, on |
| App-gated prompt: `LAErrorUserCancel` (-2), `LAErrorSystemCancel` (-4), `LAErrorAppCancel` (-9) | `user_cancelled:prompt:<code>` | cancelled, step and code | kept, on; the keychain is not asked |
| App-gated prompt: `LAErrorAuthenticationFailed` (-1), `LAErrorBiometryLockout` (-8) | `lockout:prompt:<code>` | could not confirm it is you, step and code | kept, on; the keychain is not asked |
| App-gated prompt: unknown LAError | `failed:<code>:prompt` | failed, with prompt step and raw LAError code | kept, on; the keychain is not asked |
| App-gated read returns a known access denial after the prompt passed | `unreadable:load:<code>` | macOS blocked access to the stored key after an update, with step and code | kept, on; nothing is deleted |
| App-gated read returns an unknown code | `failed:<code>:load` | generic failure with step and raw code | kept, on; nothing is deleted |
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
| Has the locked device, no password | The item is `WhenUnlocked`, so it is not readable while the device is locked. Hardware attacks on the device are out of scope. App-gated mode: the login keychain normally stays unlocked while the screen is locked, so this protection is only the screen lock itself. |
| Reads the app's files or a device backup | The key is not in the app's files. `ThisDeviceOnly` items do not restore to another device. The settings row holds only the boolean. App-gated mode: the login keychain file is in the user's backups; reading the item from a copy needs the login password. |
| **App-gated mode (macOS, ad-hoc build):** uses the unlocked Mac and opens Track3 | Stopped as in the strong mode. Track3 asks for Touch ID or the login password before it reads the item, and a cancelled, failed or locked-out prompt reads nothing. |
| **App-gated mode:** other software running as the same user | **Not stopped by the Touch ID check.** It can ask the login keychain for the item directly. For an application that is not on the item's access list macOS shows its keychain dialog, and whoever answers it with the login password gets the key. Code that runs inside the Track3 process, or that drives the same Track3 binary, is on the access list and gets the key with no prompt at all. The settings row states this risk. |
| **App-gated mode:** the ad-hoc signature changes with every update | The access list has no stable identity to trust: each build is a new application to the keychain. For the user this is the dialog or the `unreadable` reason of decision 12. For security it means the access list cannot tell a genuine update from another program, so it must not be counted as protection. |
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
| macOS app-gated: Track3 updated to a new ad-hoc build | After the Touch ID match the system's keychain dialog appears, or the read fails with the `unreadable` reason. The item and the switch are kept; off and on stores the key again (decision 12) | Mapping and UI by unit and browser tests with a fake keychain; the real behaviour: No |
| macOS: update from an ad-hoc build to a build with the keychain entitlement | The strong mode is used and the login keychain item is not read. The first unlock says "no longer on this device", deletes the leftover login keychain item and turns the switch off | No |
| macOS app-gated: the user account is migrated or restored to another Mac | The login keychain moves with the account, so the item may be there; reading it follows the access list as after an update | No |

## Simulator and unsigned builds

The iOS simulator has no Secure Enclave, and an unsigned simulator build has no keychain entitlement. The status check returns `errSecMissingEntitlement` there and the switch is hidden. A signed simulator build with Face ID enrolled in the simulator menu may show the switch; that path is not tested and proves nothing about a device. A macOS build without the entitlement (`tauri dev`, the current ad-hoc release) uses the app-gated mode on a Mac with Touch ID. The iOS code path has no such fallback.

## Tests

- `src/middlelayers/sync/biometric-key.test.ts`: the state machine and the IPC bridge (error allow-list, key size).
- `src/middlelayers/sync/runtime-biometric.test.ts`: turning on needs `ready`; turning off deletes; each failure falls back to the passphrase; a rejected key is deleted and the bucket is untouched; disable, forget and a bucket change delete the key; the key sentinel never leaks.
- `src/components/settings/sync-biometric.test.tsx`: the switch, the button, the one automatic prompt, the status line and markers.
- `src-tauri/src/sync_biometric.rs` unit tests (run by `cargo test -p track3-pure-tests --lib`): step and code mapping, delete-probe mode decision, one-time strong-operation fallback, inactive-mode delete decision, strict base64, wiping, prompt text, the status with its mode, and app-gated mappings.
- `tests/e2e/sync-biometric.spec.ts` and `tests/e2e/ios-sync-biometric.spec.ts`: on, relaunch, off, cancelled, lockout, missing key, rejected key and not enrolled, against the mocked bridge. The desktop spec also covers the app-gated note, the `unreadable` reason and storing again by turning the switch off and on.
- `src/test/tauri-acl.test.ts`: the four commands are registered in every handler list.

`src-tauri/src/macos_biometric.rs` and the Swift functions cannot run on this Linux host. The pure Rust mapping tests and fake-keychain UI tests do not verify the Apple Security and LocalAuthentication calls, so the hand-built reply block and the login keychain behaviour remain unverified.

## Manual checks on real hardware (none done yet)

Run on a Mac with Touch ID, an iPhone with Face ID and, if possible, a device with Touch ID. On the Mac, checks 1 to 16 apply to both modes; a build signed with the keychain entitlement is needed to see the strong mode, and the current ad-hoc release shows the app-gated mode, which also needs checks 17 to 28.

1. First enable: unlock sync with the passphrase, turn the switch on. No prompt is expected when storing. The status line says the unlock is on.
2. Relaunch: the system prompt appears once without a click, and sync becomes ready after a successful match.
3. Prompt text: macOS shows "Track3 is trying to unlock sync on this device."; iOS with Touch ID shows "Unlock sync on this device"; Face ID shows the `NSFaceIDUsageDescription` text, which now names both the app lock and sync unlock. Check the Chinese text with the app set to Chinese.
4. Cancel: the passphrase field stays, the reason says cancelled, and no second prompt appears by itself. The button asks again.
5. Wrong finger or face: the system retries, then offers the password or passcode.
6. Password or passcode fallback: entering it unlocks sync.
7. Too many failures: the reason line appears and the passphrase still works. Note the status code if the reason is the generic keychain error.
8. No biometrics enrolled: turning the switch on is refused with "not set up". Remove all fingerprints with the switch on, relaunch, and check what the button does.
9. Change fingerprints or re-enrol the face with the switch on: the next relaunch still unlocks.
10. Disable: turn the switch off, relaunch, no prompt. Confirm the item is gone (in the macOS strong mode `security` cannot list data protection items; check that turning it on again and relaunching still works. For the app-gated mode see check 24).
11. Disable sync, Turn off sync on this device and Forget remote data: each clears the switch; after setting sync up again the switch is off.
12. Offline: with the switch on, relaunch without a network. After the biometric match the reason says the key could not be checked; the key is kept; unlocking works once the network is back.
13. iOS app lock on: note whether two Face ID prompts in a row at start are acceptable.
14. Wake from sleep or app switch during the prompt, and the prompt on an external display or with the lid closed (macOS).
15. A Mac without Touch ID: the switch is not shown, in either mode.
16. An iPad in Split View: the switch row and the status line fit the passphrase card.

App-gated mode, with the current ad-hoc signed macOS release:

Before check 17, use a Mac with Touch ID and an unlocked login keychain. Record the exact step and numeric code shown if enabling fails. A failed store must leave the switch off in `data-state="failed"` and allow another attempt; it must not make the row permanently unavailable. Confirm the **delete** probe of `entitlement-probe` returns -34018 for this ad-hoc build, and record any other code such as -50 or -25291 from the app console if the switch is hidden. If the probe ever selects strong and an operation returns -34018, confirm its single app-gated retry; if that also fails, record the store, load or delete step and code shown to the user. On a successful enable, quit and relaunch the app, then cancel the Touch ID prompt: the sync passphrase field must remain available and the stored key must remain. These checks have **not** been run on a real Mac.

17. First enable with the ad-hoc build: on a Mac with Touch ID the switch is shown, and the row shows the login keychain note. **Learn more** opens this document in the browser. Turning the switch on shows no Touch ID prompt and no keychain dialog. `security find-generic-password -s dev.track3.sync.biometric.login` finds one item with account `sync-root-key`.
18. Relaunch prompt: the Touch ID dialog ("Track3 is trying to unlock sync on this device.") appears once without a click, on Apple silicon and on Intel, and the app does not crash (the reply block is hand-built). After a match sync is ready and no second dialog appears.
19. Cancel: the reason says cancelled, the passphrase field stays, no keychain dialog follows (the keychain was not asked), and the button asks again.
20. Wrong finger: the system retries and then offers the login password; entering it unlocks sync. After repeated failures the reason line appears; note which reason it is.
21. Update to a new build: with the switch on, install a second ad-hoc build over the first and launch it. After the Touch ID match, record what macOS does: its keychain dialog, or an error with no dialog.
22. Keychain-access dialog: answer **Deny**: the reason is "macOS blocked access to the stored key after an update…", the switch is still on, and `security find-generic-password -s dev.track3.sync.biometric.login` still finds the item. Relaunch and answer **Always Allow**: sync unlocks, and later launches of the same build show no dialog.
23. Store again after an update: type the passphrase, turn the switch off and on. Expected: no dialog, the next relaunch unlocks with Touch ID alone, and `security find-generic-password` finds exactly one item. This is a guess: the item being deleted was created by the earlier build, so record whether turning the switch off shows the keychain dialog or fails, and whether turning it on then reports an error (decision 12).
24. Disable removes the item: turn the switch off, then `security find-generic-password -s dev.track3.sync.biometric.login` answers that the item could not be found. Repeat for Disable sync, Turn off sync on this device and Forget remote data.
25. Locked login keychain (`security lock-keychain`, then relaunch): no "unlock keychain" dialog appears at launch, with the switch on or off (the availability check asks the keychain without UI). With the switch on, after the Touch ID match note whether macOS asks for the keychain password or the `unreadable` reason appears; the passphrase must still work.
26. `tauri dev`: the mode is app-gated as well; the prompt names the development binary.
27. Another program: `security find-generic-password -s dev.track3.sync.biometric.login -w` in Terminal shows the macOS keychain dialog and no Touch ID prompt. This is the documented limit of the mode, not a defect.
28. Update from the ad-hoc build to an entitled build: with the switch on, install a build that has the keychain entitlement and launch it. The switch goes off with "no longer on this device" and the login item is removed. Record whether removing it shows a keychain dialog in the signed build (the item's access list names the ad-hoc build), and whether `security find-generic-password -s dev.track3.sync.biometric.login` still finds it afterwards.
