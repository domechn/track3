import { invoke } from "@tauri-apps/api/core";

let pendingSensitiveWrite: Promise<void> = Promise.resolve();
let recoveryRequired = false;

export type RotationCommandError = {
  code: "failed" | "recovery_required";
  message: string;
};

const RECOVERY_REQUIRED_MESSAGE =
  "Encryption key recovery is required. Restart Track3 before making further changes.";

export function isRotationCommandError(
  error: unknown,
): error is RotationCommandError {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const candidate = error as Record<string, unknown>;
  return (
    (candidate.code === "failed" || candidate.code === "recovery_required") &&
    typeof candidate.message === "string"
  );
}

export function isRecoveryRequiredRotationError(
  error: unknown,
): error is RotationCommandError & { code: "recovery_required" } {
  return isRotationCommandError(error) && error.code === "recovery_required";
}

/**
 * Called once at boot, before any write. A key rotation journal left by the
 * startup device key migration blocks writes in the backend; this closes the
 * frontend gate too, so deletes (which do not encrypt) also stop until the
 * next start. Writes queued meanwhile wait for the answer. If the check
 * fails the gate stays open: the backend still refuses encrypt and
 * configuration deletes. See docs/device-key.md.
 */
export function initEncryptionWriteGate(): Promise<void> {
  const check = pendingSensitiveWrite.then(async () => {
    try {
      if ((await invoke<boolean>("encryption_writes_blocked")) === true) {
        recoveryRequired = true;
      }
    } catch {
      // Older backend or no Tauri: nothing to learn.
    }
  });
  pendingSensitiveWrite = check;
  return check;
}

export function isEncryptionRecoveryRequired(): boolean {
  return recoveryRequired;
}

export function runWithEncryptionWriteGate<T>(
  operation: () => Promise<T>,
): Promise<T> {
  const result = pendingSensitiveWrite.then(() => {
    if (recoveryRequired) {
      throw new Error(RECOVERY_REQUIRED_MESSAGE);
    }
    return operation();
  });
  pendingSensitiveWrite = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export function runEncryptionKeyRotation<T>(
  operation: () => Promise<T>,
): Promise<T> {
  return runWithEncryptionWriteGate(async () => {
    try {
      return await operation();
    } catch (error) {
      if (isRecoveryRequiredRotationError(error)) {
        recoveryRequired = true;
      }
      throw error;
    }
  });
}

export function resetEncryptionWriteGateForTests(): void {
  pendingSensitiveWrite = Promise.resolve();
  recoveryRequired = false;
}
