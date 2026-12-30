// Copied into an app-v0.9.32 worktree by scripts/compat/run-fiat-0932.mjs and compiled with
// that release's pure-tests crate, so every call below is the released 0.9.32 Rust code.
use super::{
    refresh_persistence::persist_refresh,
    sync_persistence::{import_sync_snapshot, replace_import_snapshot},
    types::{RefreshAssetInput, RefreshTransactionInput},
};
use serde_json::Value;
use sqlx::{Connection, SqliteConnection};
use std::path::{Path, PathBuf};

const INIT: [&str; 15] = [
    "configuration_up.sql",
    "assets_v2_up.sql",
    "currency_rates_up.sql",
    "asset_prices_up.sql",
    "transactions_up.sql",
    "chat_sessions_up.sql",
    "cloud_sync_up.sql",
    "rebalance_profiles_up.sql",
    "alerts_up.sql",
    "history_snapshots_up.sql",
    "sync_state_up.sql",
    "sync_manifest_cache_up.sql",
    "sync_snapshot_state_up.sql",
    "snapshot_edit_log_up.sql",
    "snapshot_partial_up.sql",
];

fn forward() -> PathBuf {
    PathBuf::from(std::env::var("TRACK3_COMPAT_FORWARD").unwrap()).join("fiat-0932")
}

fn read(name: &str) -> Value {
    serde_json::from_str(&std::fs::read_to_string(forward().join(name)).unwrap()).unwrap()
}

async fn database(name: &str) -> PathBuf {
    let path = std::env::temp_dir().join(format!("track3-fiat-0932-{name}-{}.db", uuid::Uuid::new_v4()));
    let resource_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
    let mut db = SqliteConnection::connect(&format!("sqlite://{}?mode=rwc", path.display()))
        .await
        .unwrap();
    for script in INIT {
        let sql = std::fs::read_to_string(resource_dir.join("migrations/init").join(script)).unwrap();
        sqlx::raw_sql(&sql).execute(&mut db).await.unwrap();
    }
    db.close().await.unwrap();
    path
}

async fn persist(path: &Path, payload: &Value) -> Result<(), String> {
    let assets: Vec<RefreshAssetInput> = serde_json::from_value(payload["assets"].clone()).unwrap();
    let txns: Vec<RefreshTransactionInput> = serde_json::from_value(payload["txns"].clone()).unwrap();
    persist_refresh(
        path,
        payload["operationUuid"].as_str().unwrap(),
        payload["createdAt"].as_str().unwrap(),
        &assets,
        &txns,
        payload.get("partial").cloned(),
    )
    .await
}

async fn rows(path: &Path, sql: &str) -> Vec<String> {
    let mut db = SqliteConnection::connect(&format!("sqlite://{}", path.display()))
        .await
        .unwrap();
    let rows: Vec<String> = sqlx::query_scalar(sql).fetch_all(&mut db).await.unwrap();
    db.close().await.unwrap();
    rows
}

async fn asset_types(path: &Path) -> Vec<String> {
    rows(
        path,
        "SELECT DISTINCT asset_type FROM (SELECT asset_type FROM assets_v2 UNION ALL SELECT asset_type FROM transactions) ORDER BY 1",
    )
    .await
}

#[test]
fn released_0932_persists_fiat_rows_written_by_the_new_build() {
    tokio::runtime::Runtime::new().unwrap().block_on(async {
        let new_device = read("new-device.json");

        // The 0.9.32 refresh validator accepts the new build's refresh payload as it is.
        let path = database("new-payload").await;
        persist(&path, &new_device["refresh"]).await.unwrap();
        assert_eq!(asset_types(&path).await, ["crypto", "stock"]);

        // The 0.9.32 import accepts a new export, through the snapshot its TS import built,
        // both as a new snapshot and as a replacement of a different local one.
        let path = database("import").await;
        assert!(import_sync_snapshot(&path, read("old-import.json")).await.unwrap());
        replace_import_snapshot(&path, read("old-import.json")).await.unwrap();
        assert_eq!(
            rows(&path, "SELECT asset_type || ':' || symbol FROM assets_v2 ORDER BY 1").await,
            ["crypto:BTC", "stock:CAD..FIAT"]
        );

        for scenario in ["no-quote", "quote"] {
            // A 0.9.32 device pulls the new snapshot through sync ...
            let path = database(scenario).await;
            assert!(import_sync_snapshot(&path, new_device["sync"].clone()).await.unwrap());
            // ... and its own refresh on top of it is persisted, not rejected.
            let old = read(&format!("old-refresh-{scenario}.json"));
            persist(&path, &old["refresh"]).await.unwrap();
            assert_eq!(asset_types(&path).await, ["crypto", "stock"]);
            let snapshots = rows(&path, "SELECT DISTINCT uuid FROM assets_v2").await;
            assert_eq!(snapshots.len(), 2, "{scenario}: both snapshots are stored");
        }
    });
}
