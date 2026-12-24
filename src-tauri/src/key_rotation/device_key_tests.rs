//! Startup migration from the public legacy key to a per-device key
//! (docs/device-key.md). The fixture is a database in the 0.9.29 format: the
//! real `init/` schema, ciphertexts captured from 0.9.29 code under the legacy
//! key (including one pre-0.5 CBC row), a chat session and no `.ent-key`.

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

use sqlx::{sqlite::SqliteConnectOptions, Connection, Executor, SqliteConnection};
use uuid::Uuid;

use crate::ent::Ent;
use crate::startup_security::{is_device_key, load_encryption_key, LEGACY_ENCRYPTION_KEY};

use super::{
    delete_configuration_row,
    device_key::{
        migrate_to_device_key, migrate_with_failpoint, remove_expired_device_key_backup,
        unreadable_encrypted_data, unreadable_with_stats, DeviceKeyMigration, MigrationFailpoint,
        BACKUP_DIR_NAME,
    },
    recover_pending_rotation, reset_encryption_key_for_command, rotate_encryption_key,
    rotate_encryption_key_for_command, rotate_with_failpoint, RotationCommandError,
    RotationFailpoint, RotationPhase, PUBLIC_KEY_REFUSED, RECOVERY_REQUIRED_MESSAGE,
};

use super::tests::tauri;

const SESSION_FILE: &str = "6f1c2a4e-8b7d-4c3a-9e2f-1a2b3c4d5e6f.json.ent";
const SESSION_CIPHERTEXT: &str = "!ent:v2:PEg79nRNiNHKOafWlEiyGNMsypBnOhRsFIs8NEBdiaTRUuNdgSqKHEMQGAzmU4pFp3106j3pv0Y5k1bcDJrdvOPv4CpDVB0R/kroa8Q8hu3q+4npj4joXnnm97wtXG0jmIyCy5pGJAXa9iHmx3Ek6tHwIb0NjuhcoP4ZxLeOfQ==";
const SESSION_PLAINTEXT: &str = r#"{"version":1,"messages":[{"role":"user","content":"fixture chat","at":"2026-01-01T00:00:00.000Z"}]}"#;

/// (configuration id, ciphertext written by 0.9.29 under the legacy key, plaintext)
const ENCRYPTED_ROWS: [(i64, &str, &str); 6] = [
    (
        1,
        "!ent:abcdef01234567892dubzbsCqc+WNCX8w16zavL+/RDUouSYgO0lh5I4tv77E+upR/ATmm85Mm5QVApsLK+Ix3A5HIlrEYw7zxpS8g==",
        "configs:\n  groupUSD: true\n",
    ),
    (
        10,
        "!ent:v2:anP3v5k9hd7AMOj3zkR3ePWUDkFn7n4gHg/5jtJWV7RpDLSlYpBrY0zipXYCchxbKo3tbPda9Qa1inogh5/v51VR49MJ2FxsdypovZsMdeuhVjzIvPSyPL56zOBo",
        "wallets:\n  - type: btc\n    addresses:\n      - bc1qfixtureaddress\n",
    ),
    (
        11,
        "!ent:v2:TSlGp8eFbGhjQQaN9b68okX94kmMIBFZKzKose2YsVNi39TUeFB2evDFbgFc6V/kMkVT0m/6Zx+YUny3TBJkX2wzLsAS9xYvJWuvL2CCrdKTXTIa2Q5ICotEC2prshiu2kHXMesLw5gt+97mdzEsKpNocKsAiSvAZXt5IBe3xCOevx6HE36d2g==",
        "exchanges:\n  - type: binance\n    initParams:\n      apiKey: fixture-api-key\n      secret: fixture-api-secret\n",
    ),
    (
        991,
        "!ent:v2:Dg61LVoz3otlve2KDBRLMC3ubVwdnjituasMaUmvXx02jZGJQmaGB/H6Gc9tUJ+vsl7bZFsr5UNR2IkKgbyCbw==",
        r#"{"enabled":false,"bucket":"fixture"}"#,
    ),
    (
        994,
        "!ent:v2:C/04D/AOgx0BdIxpwGcIjSFVki1goBpvslfIsAWgq2QAz6qXU8l+K8UWKIvp/jSjgkDHy/AB1KoS1kRCWDQShSZZLlyi7dQGweGHVSRxOV2PLWnBpzOeGj2saUthZfU=",
        r#"{"endpoint":"https://api.example.invalid/v1","apiKey":"sk-fixture"}"#,
    ),
    (
        997,
        "!ent:v2:YpTpKC9KXEeEHfclVuD9HmoXEGABzZKUlimEO4b0BH1YLREwwCZ5yDT9rXd5tN4=",
        "fixture-licence-key",
    ),
];
const PLAIN_ROWS: [(i64, &str); 3] = [
    (3, "/Users/fixture/backups"),
    (998, "fixture-client-id"),
    (999, "0.9.29"),
];

const INIT_SCRIPTS: [&str; 15] = [
    include_str!("../../migrations/init/configuration_up.sql"),
    include_str!("../../migrations/init/assets_v2_up.sql"),
    include_str!("../../migrations/init/currency_rates_up.sql"),
    include_str!("../../migrations/init/asset_prices_up.sql"),
    include_str!("../../migrations/init/transactions_up.sql"),
    include_str!("../../migrations/init/chat_sessions_up.sql"),
    include_str!("../../migrations/init/cloud_sync_up.sql"),
    include_str!("../../migrations/init/rebalance_profiles_up.sql"),
    include_str!("../../migrations/init/alerts_up.sql"),
    include_str!("../../migrations/init/history_snapshots_up.sql"),
    include_str!("../../migrations/init/sync_state_up.sql"),
    include_str!("../../migrations/init/sync_manifest_cache_up.sql"),
    include_str!("../../migrations/init/sync_snapshot_state_up.sql"),
    include_str!("../../migrations/init/snapshot_edit_log_up.sql"),
    include_str!("../../migrations/init/snapshot_partial_up.sql"),
];

struct Install {
    root: PathBuf,
    app_data_dir: PathBuf,
    database_path: PathBuf,
}

impl Drop for Install {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

impl Install {
    fn key_path(&self) -> PathBuf {
        self.app_data_dir.join(".ent-key")
    }

    fn session_path(&self) -> PathBuf {
        self.app_data_dir.join("ai/sessions").join(SESSION_FILE)
    }

    fn backup(&self) -> PathBuf {
        self.app_data_dir.join(BACKUP_DIR_NAME)
    }

    /// Installed backup directories (not staging), by name.
    fn backups(&self) -> Vec<PathBuf> {
        let Ok(entries) = fs::read_dir(self.backup()) else {
            return Vec::new();
        };
        let mut backups = entries
            .map(|entry| entry.unwrap())
            .filter(|entry| !entry.file_name().to_string_lossy().starts_with('.'))
            .map(|entry| entry.path())
            .filter(|path| path.is_dir())
            .collect::<Vec<_>>();
        backups.sort();
        backups
    }

    fn only_backup(&self) -> PathBuf {
        let backups = self.backups();
        assert_eq!(backups.len(), 1, "{backups:?}");
        backups[0].clone()
    }
}

async fn connect(path: &Path) -> SqliteConnection {
    SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(path))
        .await
        .unwrap()
}

/// A 0.9.29 install on the shared default key.
async fn old_install() -> Install {
    let install = empty_install().await;
    let mut db = connect(&install.database_path).await;
    for (id, ciphertext, _) in ENCRYPTED_ROWS {
        sqlx::query("INSERT INTO configuration (id, data) VALUES (?, ?)")
            .bind(id)
            .bind(ciphertext)
            .execute(&mut db)
            .await
            .unwrap();
    }
    for (id, data) in PLAIN_ROWS {
        sqlx::query("INSERT INTO configuration (id, data) VALUES (?, ?)")
            .bind(id)
            .bind(data)
            .execute(&mut db)
            .await
            .unwrap();
    }
    sqlx::query(
        "INSERT INTO assets_v2 (uuid, wallet, symbol, amount, value, price) \
         VALUES ('snapshot-1', 'wallet-md5', 'BTC', 0.5, 30000, 60000)",
    )
    .execute(&mut db)
    .await
    .unwrap();
    db.close().await.unwrap();
    fs::create_dir_all(install.app_data_dir.join("ai/sessions")).unwrap();
    fs::write(install.session_path(), SESSION_CIPHERTEXT).unwrap();
    install
}

/// A fresh install: the schema exists, nothing is encrypted yet.
async fn empty_install() -> Install {
    let root = std::env::temp_dir().join(format!("track3-device-key-{}", Uuid::new_v4()));
    let app_data_dir = root.join("app-data");
    fs::create_dir_all(&app_data_dir).unwrap();
    let database_path = app_data_dir.join("track3.db");
    let mut db = SqliteConnection::connect_with(
        &SqliteConnectOptions::new()
            .filename(&database_path)
            .create_if_missing(true),
    )
    .await
    .unwrap();
    for script in INIT_SCRIPTS {
        db.execute(script).await.unwrap();
    }
    db.close().await.unwrap();
    Install {
        root,
        app_data_dir,
        database_path,
    }
}

/// The desktop startup order in `app.rs`: load key, set it, recover a pending
/// journal, (schema migrations), migrate to a device key.
async fn start(install: &Install) -> (Ent, DeviceKeyMigration) {
    let ent = Ent::new();
    ent.set_key(load_encryption_key(&install.key_path()).unwrap())
        .unwrap();
    recover_pending_rotation(&install.database_path, &install.app_data_dir, &ent)
        .await
        .unwrap();
    let outcome = migrate_to_device_key(&install.database_path, &install.app_data_dir, &ent).await;
    (ent, outcome)
}

async fn configuration(install: &Install) -> BTreeMap<i64, String> {
    configuration_at(&install.database_path).await
}

async fn configuration_at(path: &Path) -> BTreeMap<i64, String> {
    let mut db = connect(path).await;
    let rows = sqlx::query_as::<_, (i64, String)>("SELECT id, data FROM configuration")
        .fetch_all(&mut db)
        .await
        .unwrap();
    db.close().await.unwrap();
    rows.into_iter().collect()
}

async fn assets(install: &Install) -> Vec<(String, String, String, f64)> {
    let mut db = connect(&install.database_path).await;
    let rows = sqlx::query_as("SELECT uuid, wallet, symbol, amount FROM assets_v2")
        .fetch_all(&mut db)
        .await
        .unwrap();
    db.close().await.unwrap();
    rows
}

/// Every secret and the chat decrypt with `key` alone to the original
/// plaintext; nothing unencrypted changed.
async fn assert_data_uses_key(install: &Install, key: &str) {
    let ent = Ent::new();
    let rows = configuration(install).await;
    for (id, _, plaintext) in ENCRYPTED_ROWS {
        let ciphertext = rows.get(&id).unwrap().clone();
        assert_eq!(
            ent.decrypt_with_key(ciphertext.clone(), key).unwrap(),
            plaintext,
            "row {id}"
        );
        if key != LEGACY_ENCRYPTION_KEY {
            assert!(
                ent.decrypt_with_key(ciphertext.clone(), LEGACY_ENCRYPTION_KEY)
                    .is_err(),
                "row {id} is still readable with the public key"
            );
            let format = if is_device_key(key) {
                "!ent:v2:"
            } else {
                "!ent:v4:"
            };
            assert!(ciphertext.starts_with(format), "row {id}");
        }
    }
    for (id, data) in PLAIN_ROWS {
        assert_eq!(rows.get(&id).unwrap(), data);
    }
    let session = fs::read_to_string(install.session_path()).unwrap();
    assert_eq!(
        ent.decrypt_with_key(session.clone(), key).unwrap(),
        SESSION_PLAINTEXT
    );
    if key != LEGACY_ENCRYPTION_KEY {
        assert!(ent
            .decrypt_with_key(session, LEGACY_ENCRYPTION_KEY)
            .is_err());
    }
    assert_eq!(
        assets(install).await,
        vec![(
            "snapshot-1".to_string(),
            "wallet-md5".to_string(),
            "BTC".to_string(),
            0.5
        )]
    );
}

/// The backup is the untouched 0.9.29 state, readable with the public key.
async fn assert_backup_is_the_old_state(install: &Install) {
    assert_holds_the_old_state(&install.only_backup()).await;
}

async fn assert_holds_the_old_state(backup: &Path) {
    let backup = backup.to_path_buf();
    let rows = configuration_at(&backup.join("track3.db")).await;
    for (id, ciphertext, _) in ENCRYPTED_ROWS {
        assert_eq!(rows.get(&id).unwrap(), ciphertext, "backup row {id}");
    }
    assert_eq!(
        fs::read_to_string(backup.join("sessions").join(SESSION_FILE)).unwrap(),
        SESSION_CIPHERTEXT
    );
    assert!(backup.join("backup.json").is_file());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        for path in [
            backup.parent().unwrap().to_path_buf(),
            backup.clone(),
            backup.join("track3.db"),
            backup.join("sessions").join(SESSION_FILE),
        ] {
            let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o077;
            assert_eq!(mode, 0, "{} is readable by others", path.display());
        }
    }
}

fn assert_no_artifacts(install: &Install) {
    for directory in [
        install.app_data_dir.clone(),
        install.app_data_dir.join("ai/sessions"),
        install.backup(),
    ] {
        let Ok(entries) = fs::read_dir(directory) else {
            continue;
        };
        for entry in entries {
            let name = entry.unwrap().file_name().to_string_lossy().into_owned();
            assert_ne!(name, ".ent-key-rotation.json");
            assert!(!name.contains(".rotation."), "rotation artifact: {name}");
            assert!(!name.contains(".staging."), "backup staging left: {name}");
            assert!(!name.ends_with(".old"), "moved-aside backup left: {name}");
        }
    }
}

fn device_key_on_disk(install: &Install) -> String {
    let key = load_encryption_key(&install.key_path()).unwrap();
    assert!(is_device_key(&key), "not a device key");
    key
}

#[test]
fn old_database_is_backed_up_and_migrated_end_to_end() {
    tauri::async_runtime::block_on(async {
        let install = old_install().await;
        assert_data_uses_key(&install, LEGACY_ENCRYPTION_KEY).await;

        let (ent, outcome) = start(&install).await;
        assert_eq!(outcome, DeviceKeyMigration::Migrated);
        let key = device_key_on_disk(&install);
        assert_eq!(ent.current_key().unwrap(), key);
        assert!(!ent.writes_blocked());
        assert_data_uses_key(&install, &key).await;
        assert_backup_is_the_old_state(&install).await;
        assert_no_artifacts(&install);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(install.key_path())
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        // New writes use the device key.
        let written = ent.encrypt("new secret".into()).unwrap();
        assert!(written.starts_with("!ent:v2:"));
        assert_eq!(
            Ent::new().decrypt_with_key(written, &key).unwrap(),
            "new secret"
        );
        // Old exports and old backups still decrypt through the legacy fallback.
        assert_eq!(
            ent.decrypt_with_fallback(ENCRYPTED_ROWS[2].1.to_string(), LEGACY_ENCRYPTION_KEY)
                .unwrap(),
            ENCRYPTED_ROWS[2].2
        );

        // Restart: nothing more to do, same key.
        let (restarted, outcome) = start(&install).await;
        assert_eq!(outcome, DeviceKeyMigration::NotNeeded);
        assert_eq!(restarted.current_key().unwrap(), key);
        assert_data_uses_key(&install, &key).await;

        // Downgrade to 0.9.29: it loads .ent-key as a custom key and reads by prefix.
        let downgraded = Ent::new();
        downgraded
            .set_key(load_encryption_key(&install.key_path()).unwrap())
            .unwrap();
        for ciphertext in configuration(&install)
            .await
            .into_values()
            .filter(|value| value.starts_with("!ent:"))
        {
            downgraded.decrypt(ciphertext).unwrap();
        }
        downgraded
            .decrypt(fs::read_to_string(install.session_path()).unwrap())
            .unwrap();
    });
}

#[test]
fn fresh_install_gets_a_device_key_without_a_backup() {
    tauri::async_runtime::block_on(async {
        let install = empty_install().await;
        let (ent, outcome) = start(&install).await;
        assert_eq!(outcome, DeviceKeyMigration::Migrated);
        assert_eq!(ent.current_key().unwrap(), device_key_on_disk(&install));
        assert!(!install.backup().exists());
        assert_no_artifacts(&install);
    });
}

#[test]
fn custom_key_install_is_untouched() {
    tauri::async_runtime::block_on(async {
        let install = old_install().await;
        let custom = "my own custom key";
        let ent = Ent::new();
        let mut db = connect(&install.database_path).await;
        for (id, _, plaintext) in ENCRYPTED_ROWS {
            sqlx::query("UPDATE configuration SET data = ? WHERE id = ?")
                .bind(ent.encrypt_with_key(plaintext.to_string(), custom).unwrap())
                .bind(id)
                .execute(&mut db)
                .await
                .unwrap();
        }
        db.close().await.unwrap();
        fs::write(
            install.session_path(),
            ent.encrypt_with_key(SESSION_PLAINTEXT.to_string(), custom)
                .unwrap(),
        )
        .unwrap();
        fs::write(install.key_path(), custom).unwrap();
        let before = configuration(&install).await;
        let session_before = fs::read_to_string(install.session_path()).unwrap();

        let (ent, outcome) = start(&install).await;
        assert_eq!(outcome, DeviceKeyMigration::NotNeeded);
        assert_eq!(ent.current_key().unwrap(), custom);
        assert_eq!(fs::read_to_string(install.key_path()).unwrap(), custom);
        assert_eq!(configuration(&install).await, before);
        assert_eq!(
            fs::read_to_string(install.session_path()).unwrap(),
            session_before
        );
        assert!(!install.backup().exists());
    });
}

/// The rotation steps where a simulated crash or error can stop the
/// migration. `Rotation(..)` reuses the journal's own failpoints.
fn every_failpoint() -> Vec<MigrationFailpoint> {
    let mut failpoints = vec![
        MigrationFailpoint::CrashDuringBackupStaging,
        MigrationFailpoint::FailBackupVerification,
        MigrationFailpoint::CrashAfterBackupInstalled,
    ];
    failpoints.extend(
        [
            RotationFailpoint::CrashAfter(RotationPhase::Prepared),
            RotationFailpoint::CrashDuringBackupStaging,
            RotationFailpoint::CrashAfterBackupInstalled,
            RotationFailpoint::DuringFileReplacement,
            RotationFailpoint::CrashAfterFilesReplaced,
            RotationFailpoint::CrashDuringJournalReplacement,
            RotationFailpoint::CrashAfter(RotationPhase::FilesReplaced),
            RotationFailpoint::DuringDatabaseCommit,
            RotationFailpoint::CrashAfterDatabaseCommitted,
            RotationFailpoint::CrashAfter(RotationPhase::DatabaseCommitted),
            RotationFailpoint::DuringKeyReplacement,
            RotationFailpoint::DuringRollback,
            RotationFailpoint::CrashAfterKeyActivated,
            RotationFailpoint::DuringKeyCommittedJournalParentSync,
            RotationFailpoint::CrashAfter(RotationPhase::KeyCommitted),
            RotationFailpoint::DuringJournalUnlink,
            RotationFailpoint::AfterJournalUnlinkBeforeParentSync,
        ]
        .into_iter()
        .map(MigrationFailpoint::Rotation),
    );
    failpoints
}

#[test]
fn a_fault_at_every_step_keeps_data_usable_and_the_next_start_completes() {
    tauri::async_runtime::block_on(async {
        for failpoint in every_failpoint() {
            let install = old_install().await;
            let ent = Ent::new();
            ent.set_key(LEGACY_ENCRYPTION_KEY.to_string()).unwrap();

            let outcome = migrate_with_failpoint(
                &install.database_path,
                &install.app_data_dir,
                &ent,
                failpoint,
            )
            .await;
            match &outcome {
                DeviceKeyMigration::Failed(_) => {
                    // Clean failure: the legacy key and every value are usable.
                    assert_eq!(
                        ent.current_key().unwrap(),
                        LEGACY_ENCRYPTION_KEY,
                        "{failpoint:?}"
                    );
                    assert!(!install.key_path().exists(), "{failpoint:?}");
                    assert!(!ent.writes_blocked(), "{failpoint:?}");
                    assert_data_uses_key(&install, LEGACY_ENCRYPTION_KEY).await;
                    ent.encrypt("still writable".into()).unwrap();
                }
                DeviceKeyMigration::RecoveryRequired(_) => {
                    // A journal is pending: no encrypted writes until restart.
                    assert!(ent.writes_blocked(), "{failpoint:?}");
                    assert!(ent.encrypt("blocked".into()).is_err(), "{failpoint:?}");
                }
                DeviceKeyMigration::Migrated => {
                    // Only a crash after the journal was unlinked ends here.
                    assert_eq!(
                        failpoint,
                        MigrationFailpoint::Rotation(
                            RotationFailpoint::AfterJournalUnlinkBeforeParentSync
                        )
                    );
                }
                other => panic!("{failpoint:?}: unexpected {other:?}"),
            }
            // Every value stays readable the way the `decrypt` command reads.
            for (id, _, plaintext) in ENCRYPTED_ROWS {
                let value = configuration(&install).await.remove(&id).unwrap();
                let current = ent.current_key().unwrap();
                let readable = Ent::new()
                    .decrypt_with_key(value.clone(), &current)
                    .or_else(|_| Ent::new().decrypt_with_key(value, LEGACY_ENCRYPTION_KEY));
                if matches!(outcome, DeviceKeyMigration::RecoveryRequired(_)) {
                    // Mid-journal rows may use the new key, which recovery activates.
                    continue;
                }
                assert_eq!(readable.unwrap(), plaintext, "{failpoint:?} row {id}");
            }
            drop(ent);

            // The process restarts.
            let (restarted, outcome) = start(&install).await;
            assert!(
                matches!(
                    outcome,
                    DeviceKeyMigration::Migrated | DeviceKeyMigration::NotNeeded
                ),
                "{failpoint:?}: {outcome:?}"
            );
            let key = device_key_on_disk(&install);
            assert_eq!(restarted.current_key().unwrap(), key, "{failpoint:?}");
            assert!(!restarted.writes_blocked(), "{failpoint:?}");
            assert_data_uses_key(&install, &key).await;
            assert_backup_is_the_old_state(&install).await;
            assert_no_artifacts(&install);
        }
    });
}

async fn insert_legacy_row(install: &Install, id: i64, plaintext: &str) {
    let ciphertext = Ent::new()
        .encrypt_with_key(plaintext.to_string(), LEGACY_ENCRYPTION_KEY)
        .unwrap();
    let mut db = connect(&install.database_path).await;
    sqlx::query("INSERT OR REPLACE INTO configuration (id, data) VALUES (?, ?)")
        .bind(id)
        .bind(ciphertext)
        .execute(&mut db)
        .await
        .unwrap();
    db.close().await.unwrap();
}

#[test]
fn an_interrupted_backup_never_replaces_an_earlier_backup() {
    tauri::async_runtime::block_on(async {
        let install = old_install().await;
        let legacy = || {
            let ent = Ent::new();
            ent.set_key(LEGACY_ENCRYPTION_KEY.to_string()).unwrap();
            ent
        };
        let first = migrate_with_failpoint(
            &install.database_path,
            &install.app_data_dir,
            &legacy(),
            MigrationFailpoint::CrashAfterBackupInstalled,
        )
        .await;
        assert!(matches!(first, DeviceKeyMigration::Failed(_)));
        let earlier = install.only_backup();
        let manifest = fs::read(earlier.join("backup.json")).unwrap();

        // The same state again: the existing backup is reused, not copied.
        let again = migrate_with_failpoint(
            &install.database_path,
            &install.app_data_dir,
            &legacy(),
            MigrationFailpoint::CrashAfterBackupInstalled,
        )
        .await;
        assert!(matches!(again, DeviceKeyMigration::Failed(_)));
        assert_eq!(install.backups(), vec![earlier.clone()]);

        // A different state crashes while its backup is staged.
        insert_legacy_row(&install, 20, "stocks: []").await;
        let second = migrate_with_failpoint(
            &install.database_path,
            &install.app_data_dir,
            &legacy(),
            MigrationFailpoint::CrashDuringBackupStaging,
        )
        .await;
        assert!(matches!(second, DeviceKeyMigration::Failed(_)));
        assert_eq!(install.backups(), vec![earlier.clone()]);

        // The next start removes the staging copy and adds a second backup.
        let (_, outcome) = start(&install).await;
        assert_eq!(outcome, DeviceKeyMigration::Migrated);
        assert_eq!(fs::read(earlier.join("backup.json")).unwrap(), manifest);
        assert_holds_the_old_state(&earlier).await;
        let backups = install.backups();
        assert_eq!(backups.len(), 2, "{backups:?}");
        let later = backups.into_iter().find(|path| *path != earlier).unwrap();
        assert_holds_the_old_state(&later).await;
        assert!(configuration_at(&later.join("track3.db"))
            .await
            .contains_key(&20));
        assert_no_artifacts(&install);
    });
}

/// Review P2: a staging directory that cannot be removed (Windows keeps it
/// while a handle is open; here a file stands in for it) must not keep the
/// install on the public key.
#[test]
fn a_stale_staging_entry_that_cannot_be_removed_does_not_block_the_migration() {
    tauri::async_runtime::block_on(async {
        let install = old_install().await;
        fs::create_dir_all(install.backup()).unwrap();
        let stuck = install.backup().join(".staging.stuck");
        fs::write(&stuck, "held open").unwrap();

        let (ent, outcome) = start(&install).await;
        assert_eq!(outcome, DeviceKeyMigration::Migrated);
        assert_data_uses_key(&install, &ent.current_key().unwrap()).await;
        assert_backup_is_the_old_state(&install).await;
        assert!(stuck.exists());
    });
}

/// Review P2: after a lost key file the user re-enters wallets, so the rows
/// are written again under the public key and the next start migrates again.
/// The first backup is the only copy of the original secrets and must stay.
#[test]
fn a_second_migration_keeps_the_backup_with_the_original_secrets() {
    tauri::async_runtime::block_on(async {
        let install = old_install().await;
        let (_, outcome) = start(&install).await;
        assert_eq!(outcome, DeviceKeyMigration::Migrated);
        let original = install.only_backup();

        fs::remove_file(install.key_path()).unwrap();
        fs::remove_file(install.session_path()).unwrap();
        for (id, _, _) in ENCRYPTED_ROWS {
            insert_legacy_row(&install, id, "exchanges: []").await;
        }
        let (_, outcome) = start(&install).await;
        assert_eq!(outcome, DeviceKeyMigration::Migrated);

        assert_holds_the_old_state(&original).await;
        let backups = install.backups();
        assert_eq!(backups.len(), 2, "{backups:?}");
        assert_no_artifacts(&install);
    });
}

/// Review P2: an install whose journal can never fit is skipped before the
/// dry run and the backup, so it does not redo that work at every start.
#[test]
fn an_install_too_large_for_the_journal_is_skipped_before_the_backup() {
    tauri::async_runtime::block_on(async {
        let install = old_install().await;
        let chat = "x".repeat(9 * 1024 * 1024);
        for index in 0..3 {
            let name = format!("6f1c2a4e-8b7d-4c3a-9e2f-1a2b3c4d5e7{index}.json.ent");
            fs::write(
                install.app_data_dir.join("ai/sessions").join(name),
                Ent::new()
                    .encrypt_with_key(chat.clone(), LEGACY_ENCRYPTION_KEY)
                    .unwrap(),
            )
            .unwrap();
        }
        let before = configuration(&install).await;

        let (ent, outcome) = start(&install).await;
        match &outcome {
            DeviceKeyMigration::Skipped(reason) => {
                assert!(reason.contains("too large"), "{reason}")
            }
            other => panic!("unexpected {other:?}"),
        }
        assert_eq!(ent.current_key().unwrap(), LEGACY_ENCRYPTION_KEY);
        assert!(!install.backup().exists());
        assert!(!install.key_path().exists());
        assert_eq!(configuration(&install).await, before);
    });
}

#[test]
fn lost_key_file_is_reported_and_nothing_is_overwritten() {
    tauri::async_runtime::block_on(async {
        let install = old_install().await;
        let (_, outcome) = start(&install).await;
        assert_eq!(outcome, DeviceKeyMigration::Migrated);
        let key = device_key_on_disk(&install);
        let migrated = configuration(&install).await;
        let backup_db = fs::read(install.only_backup().join("track3.db")).unwrap();
        let saved_key = fs::read(install.key_path()).unwrap();
        fs::remove_file(install.key_path()).unwrap();

        let (ent, outcome) = start(&install).await;
        assert!(
            matches!(outcome, DeviceKeyMigration::Skipped(_)),
            "{outcome:?}"
        );
        assert!(
            !install.key_path().exists(),
            "a new key would orphan the data"
        );
        assert_eq!(ent.current_key().unwrap(), LEGACY_ENCRYPTION_KEY);
        assert_eq!(configuration(&install).await, migrated);
        assert_eq!(
            fs::read(install.only_backup().join("track3.db")).unwrap(),
            backup_db
        );
        assert!(
            unreadable_encrypted_data(&install.database_path, &install.app_data_dir, &ent)
                .await
                .unwrap()
        );
        // The backup still holds the secrets under the public key.
        assert_backup_is_the_old_state(&install).await;

        // Putting the key file back makes everything readable again.
        fs::write(install.key_path(), saved_key).unwrap();
        let (ent, outcome) = start(&install).await;
        assert_eq!(outcome, DeviceKeyMigration::NotNeeded);
        assert!(
            !unreadable_encrypted_data(&install.database_path, &install.app_data_dir, &ent)
                .await
                .unwrap()
        );
        assert_data_uses_key(&install, &key).await;
    });
}

#[test]
fn a_stray_session_artifact_skips_the_migration_without_writing() {
    tauri::async_runtime::block_on(async {
        let install = old_install().await;
        let stray = install.session_path().with_extension("ent.tmp");
        fs::write(&stray, SESSION_CIPHERTEXT).unwrap();
        let before = configuration(&install).await;

        let (ent, outcome) = start(&install).await;
        assert!(
            matches!(outcome, DeviceKeyMigration::Skipped(_)),
            "{outcome:?}"
        );
        assert_eq!(ent.current_key().unwrap(), LEGACY_ENCRYPTION_KEY);
        assert!(!install.key_path().exists());
        assert!(!install.backup().exists());
        assert_eq!(configuration(&install).await, before);

        fs::remove_file(stray).unwrap();
        let (_, outcome) = start(&install).await;
        assert_eq!(outcome, DeviceKeyMigration::Migrated);
        assert_data_uses_key(&install, &device_key_on_disk(&install)).await;
    });
}

#[test]
fn reset_and_rotation_never_return_to_the_public_key() {
    tauri::async_runtime::block_on(async {
        let install = old_install().await;
        let (ent, _) = start(&install).await;
        let device = device_key_on_disk(&install);

        assert_eq!(
            rotate_encryption_key_for_command(
                &install.database_path,
                &install.app_data_dir,
                &ent,
                LEGACY_ENCRYPTION_KEY.to_string(),
            )
            .await,
            Err(RotationCommandError::Failed {
                message: PUBLIC_KEY_REFUSED.to_string()
            })
        );
        assert_eq!(
            rotate_encryption_key(
                &install.database_path,
                &install.app_data_dir,
                &ent,
                LEGACY_ENCRYPTION_KEY.to_string(),
            )
            .await,
            Err(PUBLIC_KEY_REFUSED.to_string())
        );
        assert_data_uses_key(&install, &device).await;

        // Reset on a device key changes nothing.
        reset_encryption_key_for_command(&install.database_path, &install.app_data_dir, &ent)
            .await
            .unwrap();
        assert_eq!(device_key_on_disk(&install), device);

        // A custom key is replaced by a new device key, not the public key.
        rotate_encryption_key(
            &install.database_path,
            &install.app_data_dir,
            &ent,
            "my own custom key".to_string(),
        )
        .await
        .unwrap();
        assert_data_uses_key(&install, "my own custom key").await;
        reset_encryption_key_for_command(&install.database_path, &install.app_data_dir, &ent)
            .await
            .unwrap();
        let replaced = device_key_on_disk(&install);
        assert_ne!(replaced, device);
        assert_eq!(ent.current_key().unwrap(), replaced);
        assert_data_uses_key(&install, &replaced).await;
        assert_no_artifacts(&install);
    });
}

#[test]
fn reset_on_the_public_key_runs_the_migration_with_a_backup() {
    tauri::async_runtime::block_on(async {
        let install = old_install().await;
        let ent = Ent::new();
        ent.set_key(LEGACY_ENCRYPTION_KEY.to_string()).unwrap();
        reset_encryption_key_for_command(&install.database_path, &install.app_data_dir, &ent)
            .await
            .unwrap();
        let key = device_key_on_disk(&install);
        assert_eq!(ent.current_key().unwrap(), key);
        assert_data_uses_key(&install, &key).await;
        assert_backup_is_the_old_state(&install).await;
    });
}

#[test]
fn a_pending_0_9_29_reset_journal_recovers_and_then_migrates() {
    tauri::async_runtime::block_on(async {
        let install = old_install().await;
        let (ent, _) = start(&install).await;
        rotate_encryption_key(
            &install.database_path,
            &install.app_data_dir,
            &ent,
            "custom key before downgrade".to_string(),
        )
        .await
        .unwrap();
        // 0.9.29's "Remove custom key" crashed after committing the database.
        rotate_with_failpoint(
            &install.database_path,
            &install.app_data_dir,
            &ent,
            LEGACY_ENCRYPTION_KEY.to_string(),
            RotationFailpoint::CrashAfter(RotationPhase::DatabaseCommitted),
        )
        .await
        .unwrap_err();
        drop(ent);

        let (restarted, outcome) = start(&install).await;
        assert_eq!(outcome, DeviceKeyMigration::Migrated);
        let key = device_key_on_disk(&install);
        assert_eq!(restarted.current_key().unwrap(), key);
        assert_data_uses_key(&install, &key).await;
        assert_no_artifacts(&install);
    });
}

#[test]
fn a_restored_legacy_row_stays_readable_and_does_not_block_a_manual_rotation() {
    tauri::async_runtime::block_on(async {
        let install = old_install().await;
        let (ent, _) = start(&install).await;
        let mut db = connect(&install.database_path).await;
        sqlx::query("UPDATE configuration SET data = ? WHERE id = 11")
            .bind(ENCRYPTED_ROWS[2].1)
            .execute(&mut db)
            .await
            .unwrap();
        db.close().await.unwrap();
        assert!(
            !unreadable_encrypted_data(&install.database_path, &install.app_data_dir, &ent)
                .await
                .unwrap()
        );

        rotate_encryption_key(
            &install.database_path,
            &install.app_data_dir,
            &ent,
            "my own custom key".to_string(),
        )
        .await
        .unwrap();
        assert_data_uses_key(&install, "my own custom key").await;
    });
}

#[test]
fn the_backup_is_removed_after_retention_only_when_everything_is_readable() {
    tauri::async_runtime::block_on(async {
        let install = old_install().await;
        let (ent, _) = start(&install).await;
        let now = SystemTime::now();
        let later = now + Duration::from_secs(31 * 24 * 60 * 60);
        let remove = |when| {
            remove_expired_device_key_backup(
                &install.database_path,
                &install.app_data_dir,
                &ent,
                when,
            )
        };
        assert_eq!(remove(now).await.unwrap(), 0);
        assert_eq!(install.backups().len(), 1);

        let mut db = connect(&install.database_path).await;
        sqlx::query("INSERT INTO configuration (id, data) VALUES (20, '!ent:v2:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')")
            .execute(&mut db)
            .await
            .unwrap();
        db.close().await.unwrap();
        assert_eq!(remove(later).await.unwrap(), 0, "only readable copy kept");
        assert_eq!(install.backups().len(), 1);

        delete_row(&install, 20).await;
        assert_eq!(remove(later).await.unwrap(), 1);
        assert!(!install.backup().exists());
        assert_data_uses_key(&install, &device_key_on_disk(&install)).await;
    });
}

#[test]
fn each_backup_expires_from_its_own_creation() {
    tauri::async_runtime::block_on(async {
        let install = old_install().await;
        let (ent, _) = start(&install).await;
        let older = install.only_backup();
        // A second backup created 20 days later.
        let newer = install.backup().join("9999999999-newer000");
        fs::create_dir(&newer).unwrap();
        let mut manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(older.join("backup.json")).unwrap()).unwrap();
        let created = manifest["created_at_unix"].as_u64().unwrap();
        manifest["created_at_unix"] = (created + 20 * 24 * 60 * 60).into();
        manifest["content_sha256"] = "other".into();
        fs::write(newer.join("backup.json"), manifest.to_string()).unwrap();

        let at =
            |days: u64| SystemTime::UNIX_EPOCH + Duration::from_secs(created + days * 24 * 60 * 60);
        let removed = remove_expired_device_key_backup(
            &install.database_path,
            &install.app_data_dir,
            &ent,
            at(31),
        )
        .await
        .unwrap();
        assert_eq!(removed, 1);
        assert_eq!(install.backups(), vec![newer.clone()]);
        let removed = remove_expired_device_key_backup(
            &install.database_path,
            &install.app_data_dir,
            &ent,
            at(51),
        )
        .await
        .unwrap();
        assert_eq!(removed, 1);
        assert!(!install.backup().exists());
    });
}

/// Review P2: a backup reused from an attempt that failed for weeks must
/// still be kept for the full retention after the migration succeeds.
#[test]
fn retention_counts_from_the_successful_migration_not_the_backup() {
    tauri::async_runtime::block_on(async {
        let install = old_install().await;
        let legacy = Ent::new();
        legacy.set_key(LEGACY_ENCRYPTION_KEY.to_string()).unwrap();
        let failed = migrate_with_failpoint(
            &install.database_path,
            &install.app_data_dir,
            &legacy,
            MigrationFailpoint::CrashAfterBackupInstalled,
        )
        .await;
        assert!(matches!(failed, DeviceKeyMigration::Failed(_)));
        // The backup was taken 40 days before the migration finally succeeds.
        let backup = install.only_backup();
        let manifest_path = backup.join("backup.json");
        let mut manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(&manifest_path).unwrap()).unwrap();
        let created = manifest["created_at_unix"].as_u64().unwrap();
        manifest["created_at_unix"] = (created - 40 * 24 * 60 * 60).into();
        fs::write(&manifest_path, manifest.to_string()).unwrap();

        let (ent, outcome) = start(&install).await;
        assert_eq!(outcome, DeviceKeyMigration::Migrated);
        assert_eq!(install.backups(), vec![backup.clone()], "backup reused");
        let now = SystemTime::now();
        let days = |n: u64| now + Duration::from_secs(n * 24 * 60 * 60);
        let remove = |when| {
            remove_expired_device_key_backup(
                &install.database_path,
                &install.app_data_dir,
                &ent,
                when,
            )
        };
        assert_eq!(remove(days(1)).await.unwrap(), 0);
        assert_eq!(remove(days(29)).await.unwrap(), 0);
        assert_eq!(install.backups(), vec![backup.clone()]);

        // A migration finished by the startup recovery leaves no record; the
        // first cleanup records it and keeps the backup for the full period.
        fs::remove_file(install.backup().join("migrated.json")).unwrap();
        assert_eq!(remove(days(29)).await.unwrap(), 0);
        assert_eq!(remove(days(58)).await.unwrap(), 0);
        assert_eq!(install.backups(), vec![backup.clone()]);
        assert_eq!(remove(days(59)).await.unwrap(), 1);
        assert!(!install.backup().exists());
    });
}

/// Review P2: Settings runs this check on every visit; a second visit
/// decrypts nothing that did not change.
#[test]
fn the_unreadable_check_only_decrypts_changed_values() {
    tauri::async_runtime::block_on(async {
        let install = old_install().await;
        let (ent, _) = start(&install).await;
        let (unreadable, decrypted) =
            unreadable_with_stats(&install.database_path, &install.app_data_dir, &ent)
                .await
                .unwrap();
        assert!(!unreadable);
        assert_eq!(decrypted, ENCRYPTED_ROWS.len() + 1);
        let (unreadable, decrypted) =
            unreadable_with_stats(&install.database_path, &install.app_data_dir, &ent)
                .await
                .unwrap();
        assert!(!unreadable);
        assert_eq!(decrypted, 0);

        insert_legacy_row(&install, 20, "brokers: []").await;
        let (unreadable, decrypted) =
            unreadable_with_stats(&install.database_path, &install.app_data_dir, &ent)
                .await
                .unwrap();
        assert!(!unreadable);
        assert_eq!(decrypted, 1);
    });
}

async fn delete_row(install: &Install, id: i64) {
    let mut db = connect(&install.database_path).await;
    sqlx::query("DELETE FROM configuration WHERE id = ?")
        .bind(id)
        .execute(&mut db)
        .await
        .unwrap();
    db.close().await.unwrap();
}

/// Review P1: the key is committed, but the journal could not be removed (for
/// example antivirus holds it on Windows). The app keeps running with writes
/// blocked; a delete that bypassed the gates must not stop every later start.
#[test]
fn a_row_deleted_after_the_key_commit_does_not_stop_the_next_start() {
    tauri::async_runtime::block_on(async {
        let install = old_install().await;
        let ent = Ent::new();
        ent.set_key(LEGACY_ENCRYPTION_KEY.to_string()).unwrap();
        let outcome = migrate_with_failpoint(
            &install.database_path,
            &install.app_data_dir,
            &ent,
            MigrationFailpoint::Rotation(RotationFailpoint::DuringJournalUnlink),
        )
        .await;
        assert!(
            matches!(outcome, DeviceKeyMigration::RecoveryRequired(_)),
            "{outcome:?}"
        );
        assert!(ent.writes_blocked());
        assert!(install.app_data_dir.join(".ent-key-rotation.json").exists());

        // The backend refuses the delete while the journal is pending.
        assert_eq!(
            delete_configuration_row(&install.database_path, &ent, 994).await,
            Err(RECOVERY_REQUIRED_MESSAGE.to_string())
        );
        assert!(configuration(&install).await.contains_key(&994));

        // A delete that bypassed both gates: removing the AI provider, a sync pull deleting 994, and a chat delete.
        delete_row(&install, 994).await;
        fs::remove_file(install.session_path()).unwrap();
        drop(ent);

        let (restarted, outcome) = start(&install).await;
        assert_eq!(outcome, DeviceKeyMigration::NotNeeded);
        let key = device_key_on_disk(&install);
        assert_eq!(restarted.current_key().unwrap(), key);
        assert!(!restarted.writes_blocked());
        let rows = configuration(&install).await;
        assert!(!rows.contains_key(&994), "the deleted row came back");
        assert!(
            !install.session_path().exists(),
            "the deleted chat came back"
        );
        for (id, _, plaintext) in ENCRYPTED_ROWS.iter().filter(|row| row.0 != 994) {
            assert_eq!(
                Ent::new().decrypt_with_key(rows[id].clone(), &key).unwrap(),
                *plaintext,
                "row {id}"
            );
        }
        assert_no_artifacts(&install);

        // With the journal finished, deletes work again.
        delete_configuration_row(&install.database_path, &restarted, 997)
            .await
            .unwrap();
        assert!(!configuration(&install).await.contains_key(&997));
    });
}

/// The database transaction committed but the journal still says
/// `FilesReplaced` and the rollback failed. A row deleted in that session is
/// restored from the journal (nothing is lost) and the app opens.
#[test]
fn a_row_deleted_before_the_commit_is_recorded_is_restored_and_the_app_opens() {
    tauri::async_runtime::block_on(async {
        let install = old_install().await;
        let ent = Ent::new();
        ent.set_key(LEGACY_ENCRYPTION_KEY.to_string()).unwrap();
        let outcome = migrate_with_failpoint(
            &install.database_path,
            &install.app_data_dir,
            &ent,
            MigrationFailpoint::Rotation(RotationFailpoint::DuringRollback),
        )
        .await;
        assert!(
            matches!(outcome, DeviceKeyMigration::RecoveryRequired(_)),
            "{outcome:?}"
        );
        delete_row(&install, 994).await;
        drop(ent);

        let (restarted, outcome) = start(&install).await;
        assert_eq!(outcome, DeviceKeyMigration::NotNeeded);
        let key = device_key_on_disk(&install);
        assert_eq!(restarted.current_key().unwrap(), key);
        assert_data_uses_key(&install, &key).await;
        assert_no_artifacts(&install);
    });
}
