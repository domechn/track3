//! Runtime HTTP scope for user-configured endpoints. The URL rules are in `crate::http_scope`.

use std::sync::Mutex;

use tauri::{ipc::CapabilityBuilder, Manager, Runtime};

use crate::http_scope::user_endpoint_pattern;

/// Origin patterns already added, so a repeated call adds no capability.
static GRANTED: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Adds `url`'s origin to the `http:default` scope of the `main` window as a runtime capability.
pub fn allow_user_http_endpoint<R: Runtime, M: Manager<R>>(
    manager: &M,
    url: &str,
) -> Result<(), String> {
    let pattern = user_endpoint_pattern(url)?;
    let mut granted = GRANTED
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if granted.contains(&pattern) {
        return Ok(());
    }
    let capability = CapabilityBuilder::new(format!("user-http-endpoint-{}", granted.len() + 1))
        .window("main")
        .permission_scoped(
            "http:default",
            vec![serde_json::json!({ "url": pattern })],
            Vec::<serde_json::Value>::new(),
        );
    manager
        .add_capability(capability)
        .map_err(|error| error.to_string())?;
    granted.push(pattern);
    Ok(())
}
