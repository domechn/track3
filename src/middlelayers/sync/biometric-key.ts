import { invoke } from "@tauri-apps/api/core";
import { decode64, encode64 } from "./crypto";

// Why an unlock or a switch change did not happen. Each one has a plain sentence in the catalogs.
export type BiometricFailure =
  | "cancelled" | "lockout" | "not-enrolled" | "unavailable" | "unreadable" | "missing" | "mismatch"
  | "connection" | "locked" | "failed";

// Who enforces the user check before the key is read: the system keychain ("strong"), or Track3 itself with
// the key in the macOS login keychain ("app-gated", a build without the keychain entitlement). The second
// is weaker and the settings row says so. See docs/sync-biometric-unlock.md.
export type BiometricMode = "strong" | "app-gated";
export type BiometricStatus = { available: boolean; mode: BiometricMode };
export type BiometricStep = "status" | "store" | "load" | "prompt" | "delete";

export type BiometricState =
  | { phase: "idle" }
  | { phase: "unavailable" }
  | { phase: "off" }
  | { phase: "storing" }
  | { phase: "ready" }
  | { phase: "prompting" }
  // `enabled` says whether the switch is still on, that is whether a keychain item should still exist.
  // The native step and code can be shared in diagnostics without exposing the key.
  | { phase: "failed"; reason: BiometricFailure; enabled: boolean; code?: number; step?: BiometricStep };

export type BiometricEvent =
  | { type: "checked"; available: boolean; enabled: boolean }
  | { type: "store" }
  | { type: "stored" }
  | { type: "prompt" }
  | { type: "unlocked" }
  | { type: "failed"; reason: BiometricFailure; code?: number; step?: BiometricStep }
  | { type: "reset" }
  | { type: "disabled" };

export const biometricIdle: BiometricState = { phase: "idle" };

// These reasons mean the stored key is gone or useless, so the switch goes off with them.
const dropsKey = (reason: BiometricFailure) => reason === "missing" || reason === "mismatch";

export function biometricEnabled(state: BiometricState): boolean {
  return state.phase === "ready" || state.phase === "prompting" || (state.phase === "failed" && state.enabled);
}

export function biometricTransition(state: BiometricState, event: BiometricEvent): BiometricState {
  if (event.type === "checked") {
    return !event.available ? { phase: "unavailable" } : { phase: event.enabled ? "ready" : "off" };
  }
  // Nothing else happens before the platform check, or on a platform without the feature.
  if (state.phase === "idle" || state.phase === "unavailable") return state;
  switch (event.type) {
    case "store":
      return state.phase === "off" || (state.phase === "failed" && !state.enabled) ? { phase: "storing" } : state;
    case "stored":
      return state.phase === "storing" ? { phase: "ready" } : state;
    case "prompt":
      return state.phase === "ready" || (state.phase === "failed" && state.enabled) ? { phase: "prompting" } : state;
    case "unlocked":
      return state.phase === "prompting" ? { phase: "ready" } : state;
    case "failed":
      return {
        phase: "failed", reason: event.reason, enabled: biometricEnabled(state) && !dropsKey(event.reason),
        ...(event.code === undefined ? {} : { code: event.code }),
        ...(event.step === undefined ? {} : { step: event.step }),
      };
    case "reset":
      return state.phase === "prompting" ? { phase: "ready" } :
        state.phase === "failed" ? { phase: state.enabled ? "ready" : "off" } : state;
    case "disabled":
      return { phase: "off" };
  }
}

type NativeKind = "not_available" | "not_enrolled" | "user_cancelled" | "lockout" | "item_missing" | "unreadable" | "failed";
const nativeFailures: Record<NativeKind, BiometricFailure> = {
  not_available: "unavailable", not_enrolled: "not-enrolled", user_cancelled: "cancelled",
  lockout: "lockout", item_missing: "missing", unreadable: "unreadable", failed: "failed",
};

// The message is built from a fixed list and an integer, so native error text can never reach a log through it.
export class BiometricKeyError extends Error {
  readonly reason: BiometricFailure;
  constructor(readonly kind: NativeKind, readonly code?: number, readonly step?: BiometricStep) {
    super(`Biometric key error: ${kind}${step === undefined ? "" : ` at ${step}`}${code === undefined ? "" : ` (${code})`}`);
    this.reason = nativeFailures[kind];
  }
}

export function parseBiometricError(error: unknown): BiometricKeyError {
  if (error instanceof BiometricKeyError) return error;
  const text = typeof error === "string" ? error : "";
  const steps = "status|store|load|prompt|delete";
  const contextual = text.match(new RegExp(`^(not_available|not_enrolled|user_cancelled|lockout|item_missing|unreadable):(${steps}):(-?\\d{1,10})$`));
  if (contextual) return new BiometricKeyError(contextual[1] as NativeKind, Number(contextual[3]), contextual[2] as BiometricStep);
  const failedAt = text.match(new RegExp(`^failed:(-?\\d{1,10}):(${steps})$`));
  if (failedAt) return new BiometricKeyError("failed", Number(failedAt[1]), failedAt[2] as BiometricStep);
  const code = text.match(/^failed:(-?\d{1,10})$/)?.[1];
  if (code !== undefined) return new BiometricKeyError("failed", Number(code));
  return new BiometricKeyError(Object.hasOwn(nativeFailures, text) && text !== "failed" ? text as NativeKind : "failed");
}

// Commands are invoked by literal name so the handler-list guard in src/test/tauri-acl.test.ts sees them.
const rethrow = (error: unknown): never => { throw parseBiometricError(error); };

export type BiometricKeychain = {
  status(): Promise<BiometricStatus>;
  store(key: Uint8Array): Promise<void>;
  // The native side picks the prompt text for this locale; the webview never supplies prompt text.
  load(locale: string): Promise<Uint8Array>;
  delete(): Promise<void>;
};

// The root key crosses IPC as a base64 string. JavaScript strings cannot be wiped; see docs/sync-biometric-unlock.md.
export const biometricKeychain: BiometricKeychain = {
  status: async () => {
    try {
      const status = await invoke<Partial<BiometricStatus> | null>("sync_biometric_available");
      return { available: status?.available === true, mode: status?.mode === "app-gated" ? "app-gated" : "strong" };
    } catch {
      return { available: false, mode: "strong" };
    }
  },
  store: async (key) => {
    if (key.length !== 32) throw new BiometricKeyError("failed");
    await invoke("sync_biometric_store", { rootKey: encode64(key) }).catch(rethrow);
  },
  load: async (locale) => {
    const encoded = await invoke<string>("sync_biometric_load", { locale }).catch(rethrow);
    let key: Uint8Array;
    try {
      key = decode64(encoded);
    } catch {
      throw new BiometricKeyError("failed");
    }
    if (key.length !== 32) {
      key.fill(0);
      throw new BiometricKeyError("failed");
    }
    return key;
  },
  delete: async () => { await invoke("sync_biometric_delete").catch(rethrow); },
};
