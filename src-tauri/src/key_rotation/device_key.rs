//! Moves a desktop install off the public legacy key onto a random per-device
//! key. Design and failure handling: docs/device-key.md.

use std::{
    fs,
    io::ErrorKind,
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use sqlx::{sqlite::SqliteConnectOptions, Connection, SqliteConnection};
use uuid::Uuid;

use crate::ent::Ent;
use crate::startup_security::{generate_device_key, LEGACY_ENCRYPTION_KEY};

use super::{
    files::{
        canonical_sessions_dir, read_optional_string, reject_link_or_reparse_point, sync_parent,
        write_restricted_new,
    },
    journal::RotationJournal,
    preflight, recover_locked, rotate_locked, validate_journal, RotationFailpoint, RotationFailure,
    ROTATION_MUTEX,
};

pub const BACKUP_DIR_NAME: &str = "device-key-backup";
const BACKUP_DATABASE_NAME: &str = "track3.db";
const BACKUP_SESSIONS_DIR: &str = "sessions";
const BACKUP_MANIFEST_NAME: &str = "backup.json";
const STAGING_MARKER: &str = ".staging.";
const ASIDE_SUFFIX: &str = ".old";
/// The backup holds secrets under the public key, so it is not kept forever.
pub const BACKUP_RETENTION: Duration = Duration::from_secs(30 * 24 * 60 * 60);

#[derive(Debug, PartialEq)]
pub enum DeviceKeyMigration {
    /// The active key is a device or custom key.
    NotNeeded,
    /// The device key is stored and active.
    Migrated,
    /// The legacy key cannot read every value (a lost key file, or data from
    /// another device). Nothing was written and no backup was taken.
    Skipped(String),
    /// Nothing changed, or a clean rollback restored the legacy state.
    Failed(String),
    /// A journal is pending; the next startup finishes it.
    RecoveryRequired(String),
}

#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(test), allow(dead_code))]
pub(super) enum MigrationFailpoint {
    None,
    CrashDuringBackupStaging,
    FailBackupVerification,
    CrashAfterOldBackupMovedAside,
    CrashAfterBackupInstalled,
    Rotation(RotationFailpoint),
}

#[derive(Deserialize, Serialize)]
struct BackupManifest {
    created_at_unix: u64,
    configuration_rows: usize,
    session_files: usize,
}

/// Runs once at desktop startup, after the pending-rotation recovery and the
/// schema migrations. Never fails startup: every problem is an outcome.
pub async fn migrate_to_device_key(
    database_path: &Path,
    app_data_dir: &Path,
    ent: &Ent,
) -> DeviceKeyMigration {
    let _rotation_guard = ROTATION_MUTEX.lock().await;
    let outcome = migrate_locked(database_path, app_data_dir, ent, MigrationFailpoint::None).await;
    if matches!(outcome, DeviceKeyMigration::RecoveryRequired(_)) {
        ent.block_writes();
    }
    outcome
}

#[cfg(test)]
pub(super) async fn migrate_with_failpoint(
    database_path: &Path,
    app_data_dir: &Path,
    ent: &Ent,
    failpoint: MigrationFailpoint,
) -> DeviceKeyMigration {
    let _rotation_guard = ROTATION_MUTEX.lock().await;
    let outcome = migrate_locked(database_path, app_data_dir, ent, failpoint).await;
    if matches!(outcome, DeviceKeyMigration::RecoveryRequired(_)) {
        ent.block_writes();
    }
    outcome
}

/// Caller holds `ROTATION_MUTEX`.
pub(super) async fn migrate_locked(
    database_path: &Path,
    app_data_dir: &Path,
    ent: &Ent,
    failpoint: MigrationFailpoint,
) -> DeviceKeyMigration {
    match ent.current_key() {
        Ok(key) if key == LEGACY_ENCRYPTION_KEY => {}
        Ok(_) => return DeviceKeyMigration::NotNeeded,
        Err(error) => return DeviceKeyMigration::Failed(error),
    }
    if let Err(error) = recover_locked(database_path, app_data_dir, ent).await {
        return DeviceKeyMigration::RecoveryRequired(error);
    }
    match ent.current_key() {
        Ok(key) if key == LEGACY_ENCRYPTION_KEY => {}
        Ok(_) => return DeviceKeyMigration::NotNeeded,
        Err(error) => return DeviceKeyMigration::Failed(error),
    }
    // Put back a backup an interrupted install moved aside, even if this
    // attempt stops at the dry run.
    if let Err(error) = remove_stale_backup_artifacts(app_data_dir) {
        return DeviceKeyMigration::Failed(error);
    }

    let new_key = match generate_device_key() {
        Ok(key) => key,
        Err(error) => return DeviceKeyMigration::Failed(error),
    };
    // Dry run: decrypt and re-encrypt everything in memory, write nothing.
    let plan = match preflight::prepare(database_path, app_data_dir, ent, new_key.clone()).await {
        Ok(plan) => plan,
        Err(error) => return DeviceKeyMigration::Skipped(error),
    };
    if let Err(error) = validate_journal(&plan) {
        return DeviceKeyMigration::Skipped(error);
    }

    if !plan.configurations.is_empty() || !plan.sessions.is_empty() {
        match create_backup(database_path, app_data_dir, &plan, failpoint).await {
            Ok(()) => {}
            Err(BackupError::Crash(error)) => return DeviceKeyMigration::Failed(error),
            Err(BackupError::Failed(error)) => {
                return DeviceKeyMigration::Failed(format!(
                    "database backup failed; keeping the current key: {error}"
                ))
            }
        }
    }
    if failpoint == MigrationFailpoint::CrashAfterBackupInstalled {
        return DeviceKeyMigration::Failed("simulated crash after backup installed".into());
    }

    let rotation_failpoint = match failpoint {
        MigrationFailpoint::Rotation(failpoint) => failpoint,
        _ => RotationFailpoint::None,
    };
    match rotate_locked(
        database_path,
        app_data_dir,
        ent,
        new_key,
        rotation_failpoint,
    )
    .await
    {
        Ok(()) => DeviceKeyMigration::Migrated,
        Err(RotationFailure::Failed(error)) => DeviceKeyMigration::Failed(error),
        Err(RotationFailure::RecoveryRequired(error)) => {
            DeviceKeyMigration::RecoveryRequired(error)
        }
    }
}

enum BackupError {
    /// Test-only simulated crash: leave whatever is on disk.
    Crash(String),
    Failed(String),
}

impl From<String> for BackupError {
    fn from(error: String) -> Self {
        Self::Failed(error)
    }
}

async fn create_backup(
    database_path: &Path,
    app_data_dir: &Path,
    plan: &RotationJournal,
    failpoint: MigrationFailpoint,
) -> Result<(), BackupError> {
    remove_stale_backup_artifacts(app_data_dir)?;
    let staging = app_data_dir.join(format!(
        "{BACKUP_DIR_NAME}{STAGING_MARKER}{}",
        Uuid::new_v4()
    ));
    create_private_dir(&staging)?;

    let result = fill_backup(database_path, &staging, plan, failpoint).await;
    match result {
        Ok(()) => {}
        Err(BackupError::Crash(error)) => return Err(BackupError::Crash(error)),
        Err(BackupError::Failed(error)) => {
            let _ = remove_dir_if_real(&staging);
            return Err(BackupError::Failed(error));
        }
    }
    install_backup(app_data_dir, &staging, failpoint)
}

async fn fill_backup(
    database_path: &Path,
    staging: &Path,
    plan: &RotationJournal,
    failpoint: MigrationFailpoint,
) -> Result<(), BackupError> {
    let database_copy = staging.join(BACKUP_DATABASE_NAME);
    // VACUUM INTO accepts an existing empty file; creating it first keeps the
    // copy owner-only from its first byte.
    write_restricted_new(&database_copy, b"")
        .map_err(|error| format!("failed to create database backup file: {error}"))?;
    let mut source = connect(database_path, true).await?;
    sqlx::query("VACUUM INTO ?")
        .bind(database_copy.to_string_lossy().into_owned())
        .execute(&mut source)
        .await
        .map_err(|error| format!("database backup copy failed: {error}"))?;
    source
        .close()
        .await
        .map_err(|error| format!("database backup close failed: {error}"))?;
    sync_file(&database_copy)?;
    if failpoint == MigrationFailpoint::CrashDuringBackupStaging {
        return Err(BackupError::Crash(
            "simulated crash during backup staging".into(),
        ));
    }

    verify_database_copy(&database_copy, plan).await?;
    if failpoint == MigrationFailpoint::FailBackupVerification {
        return Err(BackupError::Failed(
            "simulated backup verification failure".into(),
        ));
    }

    let sessions = staging.join(BACKUP_SESSIONS_DIR);
    create_private_dir(&sessions)?;
    for session in &plan.sessions {
        let path = sessions.join(&session.file_name);
        write_restricted_new(&path, session.old_ciphertext.as_bytes())
            .map_err(|error| format!("session backup failed for {}: {error}", session.file_name))?;
        if read_optional_string(&path)?.as_deref() != Some(session.old_ciphertext.as_str()) {
            return Err(BackupError::Failed(format!(
                "session backup verification failed for {}",
                session.file_name
            )));
        }
    }
    sync_parent(&sessions.join("x"))?;

    let manifest = serde_json::to_vec(&BackupManifest {
        created_at_unix: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|elapsed| elapsed.as_secs())
            .unwrap_or_default(),
        configuration_rows: plan.configurations.len(),
        session_files: plan.sessions.len(),
    })
    .map_err(|error| format!("backup manifest failed: {error}"))?;
    write_restricted_new(&staging.join(BACKUP_MANIFEST_NAME), &manifest)
        .map_err(|error| format!("backup manifest failed: {error}"))?;
    sync_parent(&staging.join("x"))?;
    Ok(())
}

async fn verify_database_copy(copy: &Path, plan: &RotationJournal) -> Result<(), String> {
    let mut connection = connect(copy, true).await?;
    let check: String = sqlx::query_scalar("PRAGMA quick_check")
        .fetch_one(&mut connection)
        .await
        .map_err(|error| format!("database backup check failed: {error}"))?;
    if check != "ok" {
        return Err(format!("database backup check failed: {check}"));
    }
    let rows = sqlx::query_as::<_, (i64, String)>(
        "SELECT id, data FROM configuration WHERE data LIKE '!ent:%' ORDER BY id",
    )
    .fetch_all(&mut connection)
    .await
    .map_err(|error| format!("database backup read failed: {error}"))?;
    connection
        .close()
        .await
        .map_err(|error| format!("database backup close failed: {error}"))?;
    let expected = plan
        .configurations
        .iter()
        .map(|row| (row.id, row.old_ciphertext.clone()))
        .collect::<Vec<_>>();
    if rows != expected {
        return Err("database backup does not match the encrypted configuration".into());
    }
    Ok(())
}

fn install_backup(
    app_data_dir: &Path,
    staging: &Path,
    failpoint: MigrationFailpoint,
) -> Result<(), BackupError> {
    let live = app_data_dir.join(BACKUP_DIR_NAME);
    let aside = app_data_dir.join(format!("{BACKUP_DIR_NAME}{ASIDE_SUFFIX}"));
    reject_link_or_reparse_point(&live)?;
    let had_previous = path_exists(&live)?;
    if had_previous {
        fs::rename(&live, &aside)
            .map_err(|error| format!("failed to move the previous backup aside: {error}"))?;
        sync_parent(&live)?;
    }
    if failpoint == MigrationFailpoint::CrashAfterOldBackupMovedAside {
        return Err(BackupError::Crash(
            "simulated crash after the previous backup was moved aside".into(),
        ));
    }
    if let Err(error) = fs::rename(staging, &live) {
        if had_previous {
            let _ = fs::rename(&aside, &live);
        }
        let _ = remove_dir_if_real(staging);
        return Err(BackupError::Failed(format!(
            "failed to install the backup: {error}"
        )));
    }
    sync_parent(&live)?;
    if had_previous {
        remove_dir_if_real(&aside)?;
    }
    Ok(())
}

/// Removes staging directories left by a crash, and puts back a previous
/// backup that an interrupted install had moved aside.
fn remove_stale_backup_artifacts(app_data_dir: &Path) -> Result<(), String> {
    let staging_prefix = format!("{BACKUP_DIR_NAME}{STAGING_MARKER}");
    let aside = format!("{BACKUP_DIR_NAME}{ASIDE_SUFFIX}");
    let entries = match fs::read_dir(app_data_dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("failed to inspect backup artifacts: {error}")),
    };
    let live = app_data_dir.join(BACKUP_DIR_NAME);
    for entry in entries {
        let entry =
            entry.map_err(|error| format!("failed to inspect backup artifacts: {error}"))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(&staging_prefix) {
            remove_dir_if_real(&entry.path())?;
        } else if name == aside {
            // An interrupted install: restore the previous backup if the new
            // one never made it into place, otherwise drop it.
            if path_exists(&live)? {
                remove_dir_if_real(&entry.path())?;
            } else {
                fs::rename(entry.path(), &live)
                    .map_err(|error| format!("failed to restore the previous backup: {error}"))?;
                sync_parent(&live)?;
            }
        }
    }
    Ok(())
}

/// Deletes the migration backup once it is older than `BACKUP_RETENTION` and
/// the active key (with the legacy fallback) reads every encrypted value, so
/// the backup is never the only readable copy. Returns whether it was removed.
pub async fn remove_expired_device_key_backup(
    database_path: &Path,
    app_data_dir: &Path,
    ent: &Ent,
    now: SystemTime,
) -> Result<bool, String> {
    let _rotation_guard = ROTATION_MUTEX.lock().await;
    let live = app_data_dir.join(BACKUP_DIR_NAME);
    reject_link_or_reparse_point(&live)?;
    if !path_exists(&live)? {
        return Ok(false);
    }
    if ent.current_key()? == LEGACY_ENCRYPTION_KEY || ent.writes_blocked() {
        return Ok(false);
    }
    let manifest = read_optional_string(&live.join(BACKUP_MANIFEST_NAME))?
        .ok_or_else(|| "device key backup has no manifest".to_string())?;
    let manifest: BackupManifest = serde_json::from_str(&manifest)
        .map_err(|error| format!("device key backup manifest is invalid: {error}"))?;
    let created = UNIX_EPOCH + Duration::from_secs(manifest.created_at_unix);
    if now.duration_since(created).unwrap_or_default() < BACKUP_RETENTION {
        return Ok(false);
    }
    if unreadable_locked(database_path, app_data_dir, ent).await? {
        return Ok(false);
    }
    remove_dir_if_real(&live)?;
    Ok(true)
}

/// True when an encrypted configuration row or session file cannot be read
/// with the active key or the legacy fallback, which is what the `decrypt`
/// command tries. Settings shows the lost-key notice for this.
pub async fn unreadable_encrypted_data(
    database_path: &Path,
    app_data_dir: &Path,
    ent: &Ent,
) -> Result<bool, String> {
    // Waits for a running rotation, so a half-rotated state is never reported.
    let _rotation_guard = ROTATION_MUTEX.lock().await;
    unreadable_locked(database_path, app_data_dir, ent).await
}

async fn unreadable_locked(
    database_path: &Path,
    app_data_dir: &Path,
    ent: &Ent,
) -> Result<bool, String> {
    let key = ent.current_key()?;
    let mut connection = connect(database_path, true).await?;
    let mut values: Vec<String> =
        sqlx::query_scalar("SELECT data FROM configuration WHERE data LIKE '!ent:%'")
            .fetch_all(&mut connection)
            .await
            .map_err(|error| format!("failed to inspect configuration: {error}"))?;
    connection
        .close()
        .await
        .map_err(|error| format!("failed to close configuration: {error}"))?;
    if let Some(sessions) = canonical_sessions_dir(app_data_dir)? {
        for entry in fs::read_dir(&sessions)
            .map_err(|error| format!("failed to inspect sessions: {error}"))?
        {
            let entry = entry.map_err(|error| format!("failed to inspect sessions: {error}"))?;
            if entry.file_name().to_string_lossy().ends_with(".json.ent") {
                if let Some(value) = read_optional_string(&entry.path())? {
                    values.push(value);
                }
            }
        }
    }
    tokio::task::spawn_blocking(move || {
        let ent = Ent::new();
        values.into_iter().any(|value| {
            ent.decrypt_with_key(value.clone(), &key).is_err()
                && ent.decrypt_with_key(value, LEGACY_ENCRYPTION_KEY).is_err()
        })
    })
    .await
    .map_err(|error| format!("key check task failed: {error}"))
}

async fn connect(database_path: &Path, read_only: bool) -> Result<SqliteConnection, String> {
    SqliteConnection::connect_with(
        &SqliteConnectOptions::new()
            .filename(database_path)
            .create_if_missing(false)
            .read_only(read_only),
    )
    .await
    .map_err(|error| format!("failed to open {}: {error}", database_path.display()))
}

fn create_private_dir(path: &Path) -> Result<(), String> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder
        .create(path)
        .map_err(|error| format!("failed to create {}: {error}", path.display()))?;
    sync_parent(path)
}

fn sync_file(path: &Path) -> Result<(), String> {
    fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .and_then(|file| file.sync_all())
        .map_err(|error| format!("failed to sync {}: {error}", path.display()))
}

fn remove_dir_if_real(path: &Path) -> Result<(), String> {
    reject_link_or_reparse_point(path)?;
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_dir() => fs::remove_dir_all(path)
            .map_err(|error| format!("failed to remove {}: {error}", path.display()))?,
        Ok(_) => return Err(format!("{} is not a directory", path.display())),
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("failed to inspect {}: {error}", path.display())),
    }
    sync_parent(path)
}

fn path_exists(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("failed to inspect {}: {error}", path.display())),
    }
}
