//! Moves a desktop install off the public legacy key onto a random per-device
//! key. Design and failure handling: docs/device-key.md.

use std::{
    collections::HashMap,
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use sha2::{Digest as _, Sha256};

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
    journal::{RotationJournal, MAX_JOURNAL_BYTES},
    preflight, recover_locked, rotate_locked, validate_journal, RotationFailpoint, RotationFailure,
    ROTATION_MUTEX,
};

/// Holds one directory per backup, named `<unix seconds>-<random>`, so a
/// later backup never replaces an earlier one. See docs/device-key.md.
pub const BACKUP_DIR_NAME: &str = "device-key-backup";
const BACKUP_DATABASE_NAME: &str = "track3.db";
const BACKUP_SESSIONS_DIR: &str = "sessions";
const BACKUP_MANIFEST_NAME: &str = "backup.json";
/// In the backup root: when the migration last succeeded. Retention counts
/// from the later of this and a backup's own creation, because a backup can
/// be reused by attempts that keep failing for weeks.
const MIGRATED_MARKER_NAME: &str = "migrated.json";
const STAGING_PREFIX: &str = ".staging.";
/// The backup holds secrets under the public key, so it is not kept forever.
pub const BACKUP_RETENTION: Duration = Duration::from_secs(30 * 24 * 60 * 60);
/// Results of the unreadable-data check, keyed by SHA-256 of key and value.
const READABILITY_CACHE_LIMIT: usize = 4096;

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
    CrashAfterBackupInstalled,
    Rotation(RotationFailpoint),
}

#[derive(Deserialize, Serialize)]
struct MigratedMarker {
    migrated_at_unix: u64,
}

#[derive(Serialize, Deserialize)]
struct BackupManifest {
    created_at_unix: u64,
    configuration_rows: usize,
    session_files: usize,
    /// SHA-256 of the backed-up ciphertexts; an identical state is not copied twice.
    content_sha256: String,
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
    // Best effort: a staging directory that cannot be removed (for example
    // one held open on Windows) has a unique name and never blocks a backup.
    remove_stale_backup_staging(app_data_dir);
    // Every old ciphertext goes into the journal, so this lower bound skips an
    // install that can never fit before the dry run and the backup.
    match estimated_journal_bytes(database_path, app_data_dir).await {
        Ok(bytes) if bytes > MAX_JOURNAL_BYTES as u64 => {
            return DeviceKeyMigration::Skipped(format!(
                "rotation journal is too large: at least {bytes} bytes"
            ))
        }
        Ok(_) => {}
        Err(error) => return DeviceKeyMigration::Failed(error),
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
        Ok(()) => {
            // Best effort: without a record the next cleanup writes one and
            // deletes nothing, so the retention only starts later.
            let _ = record_migration(app_data_dir, SystemTime::now());
            DeviceKeyMigration::Migrated
        }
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
    let digest = content_digest(plan);
    if list_backups(app_data_dir)?
        .iter()
        .any(|(_, manifest)| manifest.content_sha256 == digest)
    {
        // An earlier attempt already saved exactly this state.
        return Ok(());
    }
    let root = app_data_dir.join(BACKUP_DIR_NAME);
    reject_link_or_reparse_point(&root)?;
    if !path_exists(&root)? {
        create_private_dir(&root)?;
    } else {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&root, fs::Permissions::from_mode(0o700))
                .map_err(|error| format!("failed to restrict {}: {error}", root.display()))?;
        }
    }
    let staging = root.join(format!("{STAGING_PREFIX}{}", Uuid::new_v4()));
    create_private_dir(&staging)?;

    let created_at_unix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or_default();
    let result = fill_backup(
        database_path,
        &staging,
        plan,
        BackupManifest {
            created_at_unix,
            configuration_rows: plan.configurations.len(),
            session_files: plan.sessions.len(),
            content_sha256: digest,
        },
        failpoint,
    )
    .await;
    match result {
        Ok(()) => {}
        Err(BackupError::Crash(error)) => return Err(BackupError::Crash(error)),
        Err(BackupError::Failed(error)) => {
            let _ = remove_dir_if_real(&staging);
            return Err(BackupError::Failed(error));
        }
    }
    // A fresh name: the rename never replaces an existing backup.
    let simple = Uuid::new_v4().simple().to_string();
    let live = root.join(format!("{created_at_unix}-{}", &simple[..8]));
    if path_exists(&live)? {
        let _ = remove_dir_if_real(&staging);
        return Err(BackupError::Failed("backup name already in use".into()));
    }
    if let Err(error) = fs::rename(&staging, &live) {
        let _ = remove_dir_if_real(&staging);
        return Err(BackupError::Failed(format!(
            "failed to install the backup: {error}"
        )));
    }
    sync_parent(&live)?;
    Ok(())
}

fn content_digest(plan: &RotationJournal) -> String {
    let mut hasher = Sha256::new();
    let mut field = |value: &[u8]| {
        hasher.update((value.len() as u64).to_le_bytes());
        hasher.update(value);
    };
    for row in &plan.configurations {
        field(&row.id.to_le_bytes());
        field(row.old_ciphertext.as_bytes());
    }
    field(b"sessions");
    for session in &plan.sessions {
        field(session.file_name.as_bytes());
        field(session.old_ciphertext.as_bytes());
    }
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Installed backups (directories with a valid manifest), oldest first.
fn list_backups(app_data_dir: &Path) -> Result<Vec<(PathBuf, BackupManifest)>, String> {
    let root = app_data_dir.join(BACKUP_DIR_NAME);
    reject_link_or_reparse_point(&root)?;
    let entries = match fs::read_dir(&root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("failed to inspect backups: {error}")),
    };
    let mut backups = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|error| format!("failed to inspect backups: {error}"))?;
        if entry
            .file_name()
            .to_string_lossy()
            .starts_with(STAGING_PREFIX)
        {
            continue;
        }
        let path = entry.path();
        // Never follow a link; a stray one must not stop the migration.
        if reject_link_or_reparse_point(&path).is_err() {
            continue;
        }
        if !fs::symlink_metadata(&path)
            .map_err(|error| format!("failed to inspect {}: {error}", path.display()))?
            .is_dir()
        {
            continue;
        }
        let Some(manifest) = read_optional_string(&path.join(BACKUP_MANIFEST_NAME))? else {
            continue;
        };
        let Ok(manifest) = serde_json::from_str::<BackupManifest>(&manifest) else {
            continue;
        };
        backups.push((path, manifest));
    }
    backups.sort_by(|left, right| {
        (left.1.created_at_unix, &left.0).cmp(&(right.1.created_at_unix, &right.0))
    });
    Ok(backups)
}

/// Lower bound of the journal size: it stores each old ciphertext, and a
/// `v2` value re-encrypted as `v2` has the same length again.
async fn estimated_journal_bytes(database_path: &Path, app_data_dir: &Path) -> Result<u64, String> {
    let mut connection = connect(database_path, true).await?;
    let rows: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(LENGTH(CAST(data AS BLOB)) * \
         CASE WHEN data LIKE '!ent:v2:%' THEN 2 ELSE 1 END), 0) \
         FROM configuration WHERE data LIKE '!ent:%'",
    )
    .fetch_one(&mut connection)
    .await
    .map_err(|error| format!("failed to size configuration: {error}"))?;
    connection
        .close()
        .await
        .map_err(|error| format!("failed to close configuration: {error}"))?;
    let mut total = rows.max(0) as u64;
    if let Some(sessions) = canonical_sessions_dir(app_data_dir)? {
        for entry in fs::read_dir(&sessions)
            .map_err(|error| format!("failed to inspect sessions: {error}"))?
        {
            let entry = entry.map_err(|error| format!("failed to inspect sessions: {error}"))?;
            if entry.file_name().to_string_lossy().ends_with(".json.ent") {
                let metadata = fs::symlink_metadata(entry.path())
                    .map_err(|error| format!("failed to inspect sessions: {error}"))?;
                if metadata.is_file() {
                    total = total.saturating_add(metadata.len().saturating_mul(2));
                }
            }
        }
    }
    Ok(total)
}

async fn fill_backup(
    database_path: &Path,
    staging: &Path,
    plan: &RotationJournal,
    manifest: BackupManifest,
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

    let manifest = serde_json::to_vec(&manifest)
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

/// Removes staging directories left by an interrupted backup. Failures are
/// ignored: the names are never reused, and the next start tries again.
fn remove_stale_backup_staging(app_data_dir: &Path) {
    let root = app_data_dir.join(BACKUP_DIR_NAME);
    if reject_link_or_reparse_point(&root).is_err() {
        return;
    }
    let Ok(entries) = fs::read_dir(&root) else {
        return;
    };
    for entry in entries.flatten() {
        if entry
            .file_name()
            .to_string_lossy()
            .starts_with(STAGING_PREFIX)
        {
            let _ = remove_dir_if_real(&entry.path());
        }
    }
}

fn unix_seconds(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or_default()
}

/// Writes the migration time into an existing backup root (atomic replace).
fn record_migration(app_data_dir: &Path, now: SystemTime) -> Result<u64, String> {
    let root = app_data_dir.join(BACKUP_DIR_NAME);
    reject_link_or_reparse_point(&root)?;
    let migrated_at_unix = unix_seconds(now);
    if !path_exists(&root)? {
        return Ok(migrated_at_unix);
    }
    let contents = serde_json::to_vec(&MigratedMarker { migrated_at_unix })
        .map_err(|error| format!("migration marker failed: {error}"))?;
    let marker = root.join(MIGRATED_MARKER_NAME);
    let staged = root.join(format!("{MIGRATED_MARKER_NAME}.{}.tmp", Uuid::new_v4()));
    fs::write(&staged, contents).map_err(|error| format!("migration marker failed: {error}"))?;
    if let Err(error) = fs::rename(&staged, &marker) {
        let _ = fs::remove_file(&staged);
        return Err(format!("migration marker failed: {error}"));
    }
    sync_parent(&marker)?;
    Ok(migrated_at_unix)
}

fn read_migration(app_data_dir: &Path) -> Result<Option<u64>, String> {
    let marker = app_data_dir
        .join(BACKUP_DIR_NAME)
        .join(MIGRATED_MARKER_NAME);
    Ok(read_optional_string(&marker)?
        .and_then(|contents| serde_json::from_str::<MigratedMarker>(&contents).ok())
        .map(|marker| marker.migrated_at_unix))
}

/// Deletes each migration backup once `BACKUP_RETENTION` has passed since
/// both its own creation and the successful migration, and only while the active key (with the
/// legacy fallback) reads every encrypted value, so a backup is never the
/// only readable copy. Returns how many were removed.
pub async fn remove_expired_device_key_backup(
    database_path: &Path,
    app_data_dir: &Path,
    ent: &Ent,
    now: SystemTime,
) -> Result<usize, String> {
    let _rotation_guard = ROTATION_MUTEX.lock().await;
    remove_stale_backup_staging(app_data_dir);
    let backups = list_backups(app_data_dir)?;
    if backups.is_empty() {
        return Ok(0);
    }
    if ent.current_key()? == LEGACY_ENCRYPTION_KEY || ent.writes_blocked() {
        return Ok(0);
    }
    let migrated_at = match read_migration(app_data_dir)? {
        Some(migrated_at) => migrated_at,
        // Finished by the startup recovery (or the record failed): the
        // retention starts now.
        None => {
            record_migration(app_data_dir, now)?;
            return Ok(0);
        }
    };
    let expired = backups
        .into_iter()
        .filter(|(_, manifest)| {
            let start = UNIX_EPOCH + Duration::from_secs(manifest.created_at_unix.max(migrated_at));
            now.duration_since(start).unwrap_or_default() >= BACKUP_RETENTION
        })
        .map(|(path, _)| path)
        .collect::<Vec<_>>();
    if expired.is_empty() {
        return Ok(0);
    }
    if unreadable_locked(database_path, app_data_dir, ent).await? {
        return Ok(0);
    }
    for path in &expired {
        remove_dir_if_real(path)?;
    }
    let root = app_data_dir.join(BACKUP_DIR_NAME);
    if list_backups(app_data_dir)?.is_empty() {
        let _ = fs::remove_file(root.join(MIGRATED_MARKER_NAME));
    }
    if fs::read_dir(&root).is_ok_and(|mut entries| entries.next().is_none()) {
        let _ = fs::remove_dir(&root);
    }
    Ok(expired.len())
}

/// True when an encrypted configuration row or session file cannot be read
/// with the active key or the legacy fallback, which is what the `decrypt`
/// command tries. Settings shows the lost-key notice for this.
pub async fn unreadable_encrypted_data(
    database_path: &Path,
    app_data_dir: &Path,
    ent: &Ent,
) -> Result<bool, String> {
    Ok(unreadable_with_stats(database_path, app_data_dir, ent)
        .await?
        .0)
}

/// Returns the result and how many values had to be decrypted (the rest came
/// from the cache).
pub(super) async fn unreadable_with_stats(
    database_path: &Path,
    app_data_dir: &Path,
    ent: &Ent,
) -> Result<(bool, usize), String> {
    // The lock is held only to read a consistent snapshot (a running rotation
    // finishes first); decryption, which can take seconds for many `v4`
    // values, runs after it is released.
    let (key, values) = {
        let _rotation_guard = ROTATION_MUTEX.lock().await;
        encrypted_snapshot(database_path, app_data_dir, ent).await?
    };
    check_readable(key, values).await
}

async fn unreadable_locked(
    database_path: &Path,
    app_data_dir: &Path,
    ent: &Ent,
) -> Result<bool, String> {
    let (key, values) = encrypted_snapshot(database_path, app_data_dir, ent).await?;
    Ok(check_readable(key, values).await?.0)
}

async fn encrypted_snapshot(
    database_path: &Path,
    app_data_dir: &Path,
    ent: &Ent,
) -> Result<(String, Vec<String>), String> {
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
    Ok((key, values))
}

static READABILITY_CACHE: Mutex<Option<HashMap<[u8; 32], bool>>> = Mutex::new(None);

fn readability_cache_key(key: &str, value: &str) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update((key.len() as u64).to_le_bytes());
    hasher.update(key.as_bytes());
    hasher.update(value.as_bytes());
    hasher.finalize().into()
}

/// Each value costs one or two decryptions (about 30 ms each for `v4`), so
/// results are cached per key and ciphertext: a later visit only decrypts
/// values that changed.
async fn check_readable(key: String, values: Vec<String>) -> Result<(bool, usize), String> {
    tokio::task::spawn_blocking(move || {
        let ent = Ent::new();
        let mut decrypted = 0;
        for value in values {
            let cache_key = readability_cache_key(&key, &value);
            let cached = READABILITY_CACHE
                .lock()
                .ok()
                .and_then(|cache| cache.as_ref()?.get(&cache_key).copied());
            let readable = match cached {
                Some(readable) => readable,
                None => {
                    decrypted += 1;
                    let readable = ent.decrypt_with_key(value.clone(), &key).is_ok()
                        || ent.decrypt_with_key(value, LEGACY_ENCRYPTION_KEY).is_ok();
                    if let Ok(mut cache) = READABILITY_CACHE.lock() {
                        let cache = cache.get_or_insert_with(HashMap::new);
                        if cache.len() >= READABILITY_CACHE_LIMIT {
                            cache.clear();
                        }
                        cache.insert(cache_key, readable);
                    }
                    readable
                }
            };
            if !readable {
                return (true, decrypted);
            }
        }
        (false, decrypted)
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
