//! HTTP scope for endpoints the user types in: the OpenAI-compatible AI endpoint and the S3 sync
//! endpoint. The static capabilities list only the hosts Track3 itself calls; a user endpoint is
//! added at runtime (`allow_user_http_endpoint` in `app.rs`) as one origin pattern built here.

/// Builds the `tauri-plugin-http` URL pattern (`scheme://host[:port]/*`) for one user endpoint.
///
/// Accepts `https` on any host and port, and plain `http` only on `localhost` and `127.0.0.1`
/// (local model servers and local S3). The host is limited to DNS names, IPv4 and bracketed IPv6
/// so it cannot carry URL-pattern syntax such as `*`, `(` or `:name`.
pub fn user_endpoint_pattern(url: &str) -> Result<String, String> {
    let url = url.trim();
    let (scheme, rest) = url
        .split_once("://")
        .ok_or_else(|| "endpoint must be an absolute http or https URL".to_string())?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "https" && scheme != "http" {
        return Err("endpoint must use http or https".into());
    }
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    if authority.is_empty() {
        return Err("endpoint has no host".into());
    }
    if authority.contains('@') || authority.contains('\\') {
        return Err("endpoint must not contain credentials".into());
    }

    let (host, port) = split_host_port(authority)?;
    let host = host.to_ascii_lowercase();
    if !valid_host(&host) {
        return Err("endpoint host is not a valid host name or IP address".into());
    }
    let port = match port {
        None => None,
        Some(port) => {
            if port.is_empty() || port.len() > 5 || !port.bytes().all(|b| b.is_ascii_digit()) {
                return Err("endpoint port is invalid".into());
            }
            let value: u32 = port.parse().map_err(|_| "endpoint port is invalid")?;
            if value == 0 || value > 65535 {
                return Err("endpoint port is invalid".into());
            }
            let default = if scheme == "https" { 443 } else { 80 };
            (value != default).then_some(value)
        }
    };
    if scheme == "http" && host != "localhost" && host != "127.0.0.1" {
        return Err("plain http is only allowed for localhost and 127.0.0.1".into());
    }
    Ok(match port {
        Some(port) => format!("{scheme}://{host}:{port}/*"),
        None => format!("{scheme}://{host}/*"),
    })
}

fn split_host_port(authority: &str) -> Result<(&str, Option<&str>), String> {
    if let Some(inner) = authority.strip_prefix('[') {
        let close = inner
            .find(']')
            .ok_or_else(|| "endpoint IPv6 host is not closed".to_string())?;
        let host = &authority[..close + 2];
        let after = &inner[close + 1..];
        return match after {
            "" => Ok((host, None)),
            _ => after
                .strip_prefix(':')
                .map(|port| (host, Some(port)))
                .ok_or_else(|| "endpoint host is invalid".to_string()),
        };
    }
    Ok(match authority.rsplit_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (authority, None),
    })
}

fn valid_host(host: &str) -> bool {
    if let Some(inner) = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) {
        return inner.contains(':')
            && inner
                .bytes()
                .all(|b| b.is_ascii_hexdigit() || b == b':' || b == b'.');
    }
    !host.is_empty()
        && host.len() <= 253
        && host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}
