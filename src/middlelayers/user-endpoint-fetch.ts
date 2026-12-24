import { invoke } from "@tauri-apps/api/core"
import { fetch } from "@tauri-apps/plugin-http"

// The HTTP capability lists only the hosts Track3 calls itself. Endpoints the user types in
// (the AI endpoint and the S3 sync endpoint) are added to the scope at runtime, one origin at a
// time, by the `allow_user_http_endpoint` command (`src-tauri/src/http_scope.rs` has the rules:
// https on any host, plain http only on localhost and 127.0.0.1).
const granted = new Map<string, Promise<boolean>>()

function grant(origin: string): Promise<boolean> {
  let pending = granted.get(origin)
  if (!pending) {
    pending = invoke("allow_user_http_endpoint", { url: origin }).then(() => true, (error) => {
      granted.delete(origin)
      console.warn("User endpoint was not added to the HTTP scope:", String(error))
      return false
    })
    granted.set(origin, pending)
  }
  return pending
}

export async function userEndpointFetch(url: string, init?: Parameters<typeof fetch>[1]): Promise<Response> {
  let origin: string | undefined
  try {
    origin = new URL(url).origin
  } catch {
    origin = undefined
  }
  // A refused grant still sends the request: the HTTP plugin then reports the scope error.
  // Outside the Tauri webview (unit tests) there is no scope to extend.
  // Same check as `isTauri()` in @tauri-apps/api/core, read directly so partial module mocks keep working.
  if (origin && origin !== "null" && (globalThis as { isTauri?: boolean }).isTauri === true) await grant(origin)
  return fetch(url, init)
}

export function resetUserEndpointGrantsForTests() {
  granted.clear()
}
