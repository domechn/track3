# Per-device encryption key (desktop)

Audit finding F-02: on desktop, every install that never set a custom key encrypts its secrets with `LEGACY_ENCRYPTION_KEY`, a constant in public source. Anyone holding `track3.db` (a copied file, a backup tool, a synced folder) could decrypt exchange API keys, wallet addresses, the AI key, S3 credentials, the licence and chat sessions.

This note describes how new installs get a random key and how existing installs are moved to one without losing data. The journal it reuses is in [state-machines/key-rotation.md](state-machines/key-rotation.md). The startup step added here is in [state-machines/startup.md](state-machines/startup.md).

## What uses the local key

Every value encrypted with the local key goes through `Ent` in `src-tauri/src/ent.rs`, through the `encrypt` and `decrypt` commands. The frontend callers (grep for `invoke<string>("encrypt"` and `invoke("decrypt"`) are:

| data | where | written by |
|---|---|---|
| wallets, exchanges, stocks (config 10, 11, 12, and legacy 1) | `configuration` table | `src/middlelayers/configuration.ts` |
| other secrets: 20, 991 (S3 credentials and sync settings), 992 (insight cards), 994 (AI configuration), 997 (licence) | `configuration` table | `configuration.ts`, `sync/settings.ts`, `sync/sqlite-repository.ts` |
| assistant chat sessions | `<app data>/ai/sessions/<uuid>.json.ent` | `src/middlelayers/ai/sessions.ts` |

The rotation selects configuration rows by content (`data LIKE '!ent:%'`), not by ID, so a row added later is covered without a list to maintain. Nothing else is encrypted with the local key:

- Passphrase exports use `!ent:v3:` (PBKDF2 of the passphrase).
- Sync objects use the sync key (`src/middlelayers/sync/crypto.ts`). Secrets and chats are decrypted locally before upload.
- Auto backups contain no configuration.
- The biometric sync key is in the keychain, encrypted by the OS.

## Decisions

### Where the key lives: a `0600` key file, not the OS credential store

The device key is written to the existing `.ent-key` file in the app data directory: `0600` with `O_NOFOLLOW` on Unix, an owner-only protected DACL on Windows. This is the file and code path already used for custom keys. The reasons for not using the keychain:

1. **Downgrade.** Version 0.9.29 reads `.ent-key` and treats its content as a custom key. A user who moves back to 0.9.29 keeps every secret readable. With a keychain entry, 0.9.29 would use the public constant and report every secret as unreadable.
2. **macOS signing.** Release builds are ad-hoc signed (see `docs/sync-biometric-unlock.md`, "app-gated" mode). Login keychain item ACLs are bound to the code signature. An ad-hoc signature changes every release, so every update would prompt for keychain access, and a user who clicks "Deny" could not read their secrets. For a key that protects all secrets, that turns a routine update into a data-loss path.
3. **Linux.** Secret Service (gnome-keyring, KWallet) is often missing or locked on minimal desktops and headless sessions, so a file fallback would be required anyway. Two storage locations double the cases where the key is missing or the two copies differ.
4. **Crash safety.** The rotation journal commits the key with an atomic rename it can check and undo (`install_key_contents`, `restore_contents`). A keychain write is not atomic with the rest of the rotation and has no compare-and-swap. iOS has this logic only because no other option exists there.
5. **Verification.** Keychain behaviour on three desktop OSes cannot be tested in this repository's Linux test environment. The file path is covered by the existing rotation tests.

What this does **not** fix is F-11: an attacker who can read the whole app data directory (same-user malware, a full-directory backup) gets the key file next to the database. F-02 is fixed: the database file alone no longer decrypts. Moving the key to the OS store can follow, using this format and migration, once a signed macOS build exists.

### Key format and ciphertext format

A device key is `t3dk1:` followed by 64 lowercase hex characters (32 bytes from `ring::rand::SystemRandom`). The prefix lets the app tell a generated key from one the user typed, so Settings can say "Device key" without a second file. If a user types a key in that format, it is treated as a device key. That is harmless.

Values encrypted with a device key use the `!ent:v2:` format (SHA-256 of the key, then AES-256-GCM-SIV). This is the format iOS already uses with its random keychain key. Argon2id (`!ent:v4:`) only helps low-entropy keys typed by people, and it costs about 30 ms per value, which would make the startup migration slow for users with many chats. Custom keys still use `v4`. Version 0.9.29 decrypts `v2` with any key, so downgrade works.

### States

`startup_security::encryption_key_kind` and the `encryption_key_kind` command report one of:

| kind | key | how it got there |
|---|---|---|
| `default` | the public constant | migration not done yet, skipped, or failed |
| `device` | `t3dk1:…` from `.ent-key` | new install, migrated install, or "Use a device key" |
| `custom` | any other key from `.ent-key` | the user set it in Settings → Security |

The command also returns:

- `unreadable: true` when at least one encrypted configuration row or session file cannot be decrypted with the active key or the legacy fallback (see "Lost key file");
- `recoveryRequired: true` while a rotation journal is pending and writes are blocked (see "While a journal is pending").

Settings → Security calls it on every visit, so the check must stay cheap. It holds `ROTATION_MUTEX` only while it reads a snapshot of the encrypted values (one SQL query and the session files), so it never sees a half-rotated state. It decrypts after releasing the lock, in a blocking task. Results are cached per key and ciphertext (SHA-256 of both, at most 4096 entries), so a later visit decrypts only values that changed. A first visit with many `v4` (custom key) values still takes about 30 ms per value, but it no longer holds the lock that writes and rotations need.

## Startup migration

`migrate_to_device_key` in `src-tauri/src/key_rotation/device_key.rs` runs on desktop after the pending-rotation recovery and the schema migrations, before the window loads any data. It holds `ROTATION_MUTEX` throughout. iOS does not run it (see "iOS (F-12)").

1. **Only the public key.** If the active key is not `LEGACY_ENCRYPTION_KEY`, return `NotNeeded`. Custom and device keys are never touched.
2. **Size check.** The journal stores every old ciphertext, and a `v2` value re-encrypted as `v2` has the same length again. The step sums those lengths with one SQL query and the session file sizes. If even this lower bound is over the 64 MiB journal limit, it returns `Skipped` before the dry run, so an install that can never fit does not redo the dry run and the backup at every launch. The exact serialized size is also checked in `validate_journal`, before the backup.
3. **Dry run.** Build the full rotation plan (`preflight::prepare`) for a new random key, without writing anything. This decrypts every encrypted row and session file with the legacy key and re-encrypts it in memory. If anything fails (for example rows written with a key that is now lost, or a leftover `*.json.ent.tmp`), return `Skipped`: nothing was written and no backup was taken, so an earlier backup is not overwritten by a copy that cannot be read.
4. **Backup.** If the plan has at least one row or session (a fresh install has none), copy the database and session files into a new directory under `<app data>/device-key-backup/`. If a backup of exactly this state already exists, it is reused (see "Backup").
5. **Rotate.** Run the same journaled rotation as "Update Encryption Key" (`rotate_locked`) with the new key: sessions, then configuration rows in one SQLite transaction, then verification, then the key file, then activation.
6. **Result.**
   - `Migrated`: the device key is active.
   - `Failed`: preflight, backup or a clean rollback failed. The legacy key and the old data stay active and unchanged, and the next launch tries again.
   - `RecoveryRequired`: a crash point or a failed rollback left a journal. The app keeps running, reads keep working, and the next launch finishes the journal before anything else. Writes stay blocked for the session; see "While a journal is pending".

The function never returns an error to the setup closure. A migration problem must not stop the app from starting.

### While a journal is pending

The migration runs for every default-key user, so a journal can be left behind with nobody having asked for a key change. One example: on Windows, antivirus holds the journal open after the key commit. Recovery at the next start replays the journaled rows and session files, so they must not change in the meantime. Three layers keep them unchanged, and a fourth makes sure a change cannot stop the app:

1. **Backend encrypt.** `Ent::block_writes` makes `encrypt` fail, so no encrypted value can be written.
2. **Frontend gate at boot.** `initEncryptionWriteGate()` (`src/middlelayers/encryption-write-gate.ts`, called from `src/main.tsx` before the first render) asks the `encryption_writes_blocked` command. When the answer is true, it closes the same gate that a failed manual rotation closes. Writes queued meanwhile wait for the answer. Every configuration save and delete, including sync pulls (`sync/sqlite-repository.ts` `writeConfig`), and every session save and delete then fails with the recovery message. Settings → Security shows that message (`recoveryRequired`).
3. **Backend delete.** Configuration deletes go through the `delete_configuration` command (`key_rotation::delete_configuration_row`), which takes `ROTATION_MUTEX` and refuses while writes are blocked. A delete therefore cannot slip past the frontend gate or run during a rotation.
4. **Recovery tolerates deletes.** If a journaled row or session file is gone anyway, recovery still finishes, and the app opens:
   - Journal at `KeyCommitted`: only cleanup is left. Recovery does not compare rows or files again, so anything the user changed or deleted after the commit is kept as it is.
   - Journal at `DatabaseCommitted`: a missing row already held the new value, so it was removed on purpose and stays removed. The same applies to a missing session file from `FilesReplaced` on.
   - Earlier phases: the database commit is not recorded. The journaled value of a missing row is inserted again (re-encrypted when going forward), so nothing is lost; the user can delete it again. A missing session file is likewise restored.

   A row that still exists but holds neither the old nor the new value is a real conflict and still stops recovery, as before.

### Why this is atomic and resumable

All the crash safety is the existing journal: it is written before the first change, every step checks whether its target holds the old or new content, and recovery replays the steps from the top. The migration adds two things before the journal exists:

- the dry run, which writes nothing;
- the backup, which only adds new directories under `device-key-backup/` and never touches live data or an earlier backup.

A crash at any point before the journal is written leaves the legacy state untouched. A crash after it is finished by `recover_pending_rotation` at the next start. The tests inject a crash or an error at every step (see "Tests").

### Backup

- **Layout.** `<app data>/device-key-backup/<unix seconds>-<8 random hex>/` holds `track3.db`, `sessions/` and `backup.json`, a manifest with the creation time, the row and file counts, and a SHA-256 of the backed-up ciphertexts. The parent and each backup are `0700`.
- **Database.** `VACUUM INTO` a staged file, which gives a consistent copy even with a WAL file present. The file is created empty with mode `0600` first, so the copy is never readable by other users. The copy is checked with `PRAGMA quick_check` and by comparing its encrypted rows with the source.
- **Sessions.** Every `*.json.ent` file from `ai/sessions` is copied into `sessions/`, byte for byte.
- **Install.** Everything is built in `device-key-backup/.staging.<uuid>/`, synced, then renamed to a new, unused name. A backup is never replaced or moved. Because of that, a later migration cannot overwrite the only copy of older secrets. Example: a user loses `.ent-key`, enters their wallets again (written under the public key), and the next start migrates again. The first backup still holds the original exchange keys.
- **No duplicates.** If an existing backup has the same content hash, the migration reuses it, so a migration that fails after its backup and retries at every launch keeps one copy.
- **Leftovers.** Staging directories from an interrupted backup are removed at the next migration attempt and at the retention check. Removal is best effort: a directory that cannot be deleted (on Windows, while another process holds a handle) is skipped. It never blocks the migration, because its name is never reused.

The backup holds the secrets **under the public key**. That is the point (it is readable without any key file), but it means F-02 still applies to that directory. Each backup is deleted at a later startup once 30 days have passed since both its own creation and the successful migration (recorded in `migrated.json` in the backup directory; a migration finished by the startup recovery is recorded at the first cleanup, which then deletes nothing), so a backup reused by attempts that failed for weeks is still kept for the full period. Deletion also happens only when the active key is not the public key, writes are not blocked, and every encrypted configuration row and session reads with the active key (or the legacy fallback). If any value is unreadable (for example after a lost key file), every backup is kept. Until then it sits next to the key file, so an attacker who can read the directory gains nothing new from it.

### What is not done automatically

- **Healing restored rows.** If an older database is restored onto a migrated install, its legacy rows stay readable (the `decrypt` command falls back to the legacy key) and are re-encrypted the next time each one is saved, or at the next manual key change. The rotation preflight now also falls back to the legacy key for configuration rows (sessions already did), so a restored row no longer blocks a manual key change.
- **The journal size limit (64 MiB).** Users with very large chat histories may exceed it. The migration is then `Skipped` before the dry run (or, if the cheap lower bound fits but the real plan does not, after the dry run and before the backup), stays on the legacy key, and Settings keeps showing "Default key".

## Commands

- `rotate_encryption_key` now refuses the public constant as a new key.
- `reset_encryption_key` ("Use a device key" in Settings, which replaces "Remove custom key"):
  - with a custom key: rotates to a new device key;
  - with a device key: does nothing;
  - on the legacy key: runs the startup migration (with the backup).

  It never returns to the public constant.
- `encryption_key_kind` replaces `encryption_key_status` (boolean) and adds the kind, `unreadable` and `recoveryRequired`.
- `encryption_writes_blocked` returns whether a journal is pending; the frontend reads it once at boot.
- `delete_configuration` deletes one configuration row and refuses while writes are blocked. The frontend uses it for every configuration delete instead of SQL.
- The legacy key stays in the code **for decryption only**: the `decrypt` command fallback, the session and configuration preflight fallback, old exports, and journals left by 0.9.29 that reset to it (recovery still completes them and removes the key file).

## Scenarios

| scenario | result |
|---|---|
| New install | First launch: empty plan, no backup, device key written, kind `device`. |
| Upgrade from 0.9.29 on the default key | Backup, migration, kind `device`. Nothing visible except the Settings status. |
| Upgrade with a custom key | Untouched, kind `custom`. |
| Upgrade with a pending 0.9.29 journal | Recovered first, as before. If that journal reset to the public key, the migration then runs on the same launch. |
| Crash or power loss during migration | The next launch completes the journal (or it was never written and the migration runs again). Covered for every step by the tests. |
| Disk full or I/O error during migration | Clean rollback to the legacy key, retried on the next launch. If the rollback itself fails, writes stay blocked until restart, as for a manual rotation. |
| Downgrade to 0.9.29 | 0.9.29 reads `.ent-key` as a custom key and decrypts the `v2` values. It shows "Custom key". Its "Remove custom key" would go back to the public key, and upgrading again migrates again. |
| Export, then import on another device | Exports encrypt configuration with the export passphrase (`v3`), so the device key does not matter. Old exports with legacy-key values still import through the `decrypt` fallback. An old export made under a custom key still asks for that key. |
| Sync between devices with different keys or versions | Sync never moves local ciphertext. Each device decrypts locally and the sync layer re-encrypts with the sync key. Mixed device keys, custom keys and 0.9.29 peers work as before. |
| Restoring an older `track3.db` (legacy values) onto a migrated install | Readable through the fallback. Values are re-encrypted with the device key as they are saved. |
| Restoring a database from another device, or moving the app data folder without `.ent-key` | The active key cannot read the values. Settings → Security shows "Saved secrets can't be decrypted …" with what to do. Without the key file, the startup dry run fails, so no migration runs and nothing is overwritten. |
| Lost `.ent-key` after migration | Same as the previous row. Recovery paths: put the original `.ent-key` back (from a backup of the app data folder), restore the `device-key-backup` copy from the migration (readable without a key; secrets as of the upgrade), or re-enter the secrets. Portfolio history is not encrypted and is not affected. |
| Restoring a `device-key-backup` by hand | See "Restoring a backup by hand" below. |

## Restoring a backup by hand

A backup is the state at the moment of one migration, readable with the public key. Restoring it replaces everything since then: snapshots, settings and chats made after the backup are lost unless you keep the files you move aside.

1. Quit Track3.
2. In the app data folder, choose the backup: `device-key-backup/<time>-<id>/`. The number before the dash is the creation time in Unix seconds; `backup.json` has it too.
3. Move these out of the app data folder, into a folder of your own: `track3.db`, `track3.db-wal` and `track3.db-shm` if present, `.ent-key`, and the whole `ai/sessions` folder.
4. Copy `<backup>/track3.db` to `track3.db`.
5. Create `ai/sessions` again and copy every file from `<backup>/sessions/` into it. Copy **only** these files. A chat created after the migration is encrypted with the device key, which no longer exists after step 3. With such a file present, the migration's dry run fails and is `Skipped` at every launch, so the install stays on the public key.
6. Start Track3. It reads the legacy values, the chat list in the restored database matches the restored files, and the migration runs again with a new device key and a new backup.

If you still have the `.ent-key` you moved aside, putting the original files back undoes the restore.

## iOS (F-12)

Not changed. iOS already gives fresh installs a random keychain key. The mechanism would cover existing legacy-key iOS databases (the rotation writes the iOS keychain through `replace_key_file`), but it is not applied, for two reasons:

- **Device restore changes for the worse.** The iOS key is `ThisDeviceOnly`, so it is not in iCloud or iTunes backups, while the database is. A legacy-key user who restores a backup to a new iPhone today keeps their exchange keys, because the key is public. After a migration they would lose them and have to enter them again. That is data loss from the user's point of view, and it needs its own decision and UX.
- **No verification here.** The iOS keychain branches of the rotation compile only for the iOS target, and they cannot be run in this environment.

## Tests

- `src-tauri/src/key_rotation/device_key_tests.rs` (they run in `track3-pure-tests` and in the full crate):
  - A 0.9.29-format database (real `init/configuration_up.sql`, literal `!ent:v2:` legacy ciphertexts captured from 0.9.29 code, two session files, no key file) is migrated end to end. The test runs the desktop startup order from `app.rs`: load the key, recover the journal, migrate.
  - Fault injection at each step:
    - the dry run (undecryptable row, stray session artifact);
    - backup staging, verification and install;
    - every rotation phase, as a crash and as an operational error;
    - a rollback failure.

    Each case then restarts and checks that the plaintext survives and that the final key is consistent.
  - Plus: custom keys are untouched, reset never returns the public key, rotating to the public key is refused, a lost key file is detected and nothing is overwritten, backup retention, and downgrade (0.9.29 decrypt rules applied to the result).
  - While a journal is pending: `delete_configuration_row` refuses, and a row or chat deleted anyway does not stop the next start. It stays deleted after the key commit and is restored before it (`a_row_deleted_after_the_key_commit_does_not_stop_the_next_start`, `a_row_deleted_before_the_commit_is_recorded_is_restored_and_the_app_opens`).
  - Backups: an earlier backup is never replaced, the same state is not copied twice, a staging entry that cannot be removed does not block the migration, each backup expires from its own creation and never before 30 days after the successful migration, and an install too large for the journal is skipped before the backup.
  - The unreadable check decrypts only values that changed since the last call.
- `src/middlelayers/encryption-write-gate.test.ts`, `configuration-ai.test.ts` and `sync/sqlite-repository.test.ts`: the boot-time gate and the `delete_configuration` path.
- `src-tauri/src/ent.rs`: device key format and `v2` selection.
- `src/components/data-management-blacklist.test.tsx` and `security-design.test.tsx`: the Settings states.
