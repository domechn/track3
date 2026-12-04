import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import {
  biometricEnabled, biometricIdle, biometricKeychain, biometricTransition, BiometricKeyError, parseBiometricError,
  type BiometricEvent, type BiometricState,
} from "./biometric-key";

const run = (events: BiometricEvent[], from: BiometricState = biometricIdle) =>
  events.reduce(biometricTransition, from);
const on: BiometricEvent = { type: "checked", available: true, enabled: true };
const off: BiometricEvent = { type: "checked", available: true, enabled: false };

describe("biometric key state machine", () => {
  it("starts idle and settles on the platform check", () => {
    expect(biometricIdle).toEqual({ phase: "idle" });
    expect(run([{ type: "checked", available: false, enabled: true }])).toEqual({ phase: "unavailable" });
    expect(run([off])).toEqual({ phase: "off" });
    expect(run([on])).toEqual({ phase: "ready" });
  });

  it("ignores every event before the check and on a platform without the feature", () => {
    const events: BiometricEvent[] = [
      { type: "store" }, { type: "stored" }, { type: "prompt" }, { type: "unlocked" },
      { type: "failed", reason: "failed" }, { type: "reset" }, { type: "disabled" },
    ];
    for (const event of events) {
      expect(biometricTransition(biometricIdle, event)).toEqual({ phase: "idle" });
      expect(biometricTransition({ phase: "unavailable" }, event)).toEqual({ phase: "unavailable" });
    }
  });

  it("stores from off and ends ready, or failed with the switch off", () => {
    expect(run([off, { type: "store" }])).toEqual({ phase: "storing" });
    expect(run([off, { type: "store" }, { type: "stored" }])).toEqual({ phase: "ready" });
    expect(run([off, { type: "store" }, { type: "failed", reason: "not-enrolled" }]))
      .toEqual({ phase: "failed", reason: "not-enrolled", enabled: false });
    expect(run([off, { type: "store" }, { type: "failed", reason: "failed" }, { type: "store" }])).toEqual({ phase: "storing" });
    expect(run([on, { type: "store" }])).toEqual({ phase: "ready" });
    expect(run([off, { type: "stored" }])).toEqual({ phase: "off" });
  });

  it("prompts from ready and keeps the switch on unless the key is gone or rejected", () => {
    expect(run([on, { type: "prompt" }])).toEqual({ phase: "prompting" });
    expect(run([on, { type: "prompt" }, { type: "unlocked" }])).toEqual({ phase: "ready" });
    // `unreadable` (macOS did not hand the key over) keeps the switch on: nothing is deleted for it.
    for (const reason of ["cancelled", "lockout", "not-enrolled", "unavailable", "unreadable", "connection", "failed"] as const) {
      const failed = run([on, { type: "prompt" }, { type: "failed", reason }]);
      expect(failed).toEqual({ phase: "failed", reason, enabled: true });
      expect(biometricTransition(failed, { type: "prompt" })).toEqual({ phase: "prompting" });
    }
    for (const reason of ["missing", "mismatch"] as const) {
      const failed = run([on, { type: "prompt" }, { type: "failed", reason }]);
      expect(failed).toEqual({ phase: "failed", reason, enabled: false });
      expect(biometricTransition(failed, { type: "prompt" })).toEqual(failed);
    }
    expect(run([off, { type: "prompt" }])).toEqual({ phase: "off" });
    expect(run([off, { type: "unlocked" }])).toEqual({ phase: "off" });
  });

  it("keeps the switch on when deleting the key failed, clears a failure on reset and turns off on disabled", () => {
    expect(run([on, { type: "failed", reason: "failed" }])).toEqual({ phase: "failed", reason: "failed", enabled: true });
    expect(run([on, { type: "failed", reason: "failed", code: -25299 }])).toStrictEqual({ phase: "failed", reason: "failed", enabled: true, code: -25299 });
    expect(run([on, { type: "failed", reason: "cancelled" }])).toStrictEqual({ phase: "failed", reason: "cancelled", enabled: true });
    expect(run([on, { type: "failed", reason: "cancelled" }, { type: "reset" }])).toEqual({ phase: "ready" });
    expect(run([off, { type: "store" }, { type: "failed", reason: "failed" }, { type: "reset" }])).toEqual({ phase: "off" });
    expect(run([on, { type: "reset" }])).toEqual({ phase: "ready" });
    for (const state of [run([on]), run([on, { type: "prompt" }]), run([off, { type: "store" }]),
      run([on, { type: "failed", reason: "cancelled" }])]) {
      expect(biometricTransition(state, { type: "disabled" })).toEqual({ phase: "off" });
    }
  });

  it("reports the switch as on only while a key should exist", () => {
    expect([biometricIdle, { phase: "unavailable" }, { phase: "off" }, { phase: "storing" },
      { phase: "failed", reason: "missing", enabled: false }].map((state) => biometricEnabled(state as BiometricState)))
      .toEqual([false, false, false, false, false]);
    expect([{ phase: "ready" }, { phase: "prompting" }, { phase: "failed", reason: "cancelled", enabled: true }]
      .map((state) => biometricEnabled(state as BiometricState))).toEqual([true, true, true]);
  });
});

describe("biometric keychain bridge", () => {
  beforeEach(() => invoke.mockReset());

  it("maps native error codes to reasons and never repeats native text", () => {
    expect(parseBiometricError("not_available").reason).toBe("unavailable");
    expect(parseBiometricError("not_enrolled").reason).toBe("not-enrolled");
    expect(parseBiometricError("user_cancelled").reason).toBe("cancelled");
    expect(parseBiometricError("lockout").reason).toBe("lockout");
    expect(parseBiometricError("item_missing").reason).toBe("missing");
    expect(parseBiometricError("unreadable").reason).toBe("unreadable");
    const coded = parseBiometricError("failed:-25293");
    expect([coded.reason, coded.code, coded.message]).toEqual(["failed", -25293, "Biometric key error: failed (-25293)"]);
    for (const odd of ["failed:c2VjcmV0", "c2VjcmV0LWtleQ==", "constructor", { message: "c2VjcmV0" }, undefined, new Error("c2VjcmV0")]) {
      const error = parseBiometricError(odd);
      expect([error.reason, error.code, error.message]).toEqual(["failed", undefined, "Biometric key error: failed"]);
    }
  });

  it("parses the step and raw code for known and unknown native failures", () => {
    expect(parseBiometricError("not_available:store:-25291")).toMatchObject({
      reason: "unavailable", step: "store", code: -25291,
    });
    expect(parseBiometricError("failed:-50:status")).toMatchObject({
      reason: "failed", step: "status", code: -50,
    });
    expect(parseBiometricError("failed:12345:prompt")).toMatchObject({
      reason: "failed", step: "prompt", code: 12345,
    });
    expect(parseBiometricError("not_available:secret:-25291")).toMatchObject({
      reason: "failed", step: undefined, code: undefined,
    });
  });

  it("keeps a failed store visible and lets the switch retry", () => {
    const failed = run([off, { type: "store" }, { type: "failed", reason: "unavailable", step: "store", code: -25291 }]);
    expect(failed).toEqual({ phase: "failed", reason: "unavailable", enabled: false, step: "store", code: -25291 });
    expect(biometricTransition(failed, { type: "store" })).toEqual({ phase: "storing" });
  });

  it("reports unavailable when the command is missing, fails or returns anything but the typed status", async () => {
    invoke.mockRejectedValueOnce(new Error("no bridge"));
    expect(await biometricKeychain.status()).toEqual({ available: false, mode: "strong" });
    for (const odd of ["yes", true, null, { available: "true", mode: "strong" }, { mode: "app-gated" }]) {
      invoke.mockResolvedValueOnce(odd);
      expect((await biometricKeychain.status()).available).toBe(false);
    }
    expect(invoke).toHaveBeenLastCalledWith("sync_biometric_available");
  });

  it("reads the keychain mode from the status and takes any unknown mode as strong", async () => {
    invoke.mockResolvedValueOnce({ available: true, mode: "strong" });
    expect(await biometricKeychain.status()).toEqual({ available: true, mode: "strong" });
    invoke.mockResolvedValueOnce({ available: true, mode: "app-gated" });
    expect(await biometricKeychain.status()).toEqual({ available: true, mode: "app-gated" });
    // iOS, Windows and Linux always answer strong; a status without a mode reads the same way.
    for (const mode of [undefined, "", "weak", 1]) {
      invoke.mockResolvedValueOnce({ available: true, mode });
      expect(await biometricKeychain.status()).toEqual({ available: true, mode: "strong" });
    }
  });

  it("sends and reads the 32-byte key as base64 and rejects any other size", async () => {
    const key = Uint8Array.from({ length: 32 }, (_, index) => index);
    const encoded = btoa(String.fromCharCode(...key));
    invoke.mockResolvedValueOnce(null);
    await biometricKeychain.store(key);
    expect(invoke).toHaveBeenLastCalledWith("sync_biometric_store", { rootKey: encoded });
    await expect(biometricKeychain.store(new Uint8Array(31))).rejects.toBeInstanceOf(BiometricKeyError);
    expect(invoke).toHaveBeenCalledTimes(1);

    invoke.mockResolvedValueOnce(encoded);
    expect(await biometricKeychain.load("zh")).toEqual(key);
    expect(invoke).toHaveBeenLastCalledWith("sync_biometric_load", { locale: "zh" });
    for (const bad of [btoa("short"), "not base64!", null]) {
      invoke.mockResolvedValueOnce(bad);
      const error = await biometricKeychain.load("zh").catch((caught) => caught);
      expect(error).toBeInstanceOf(BiometricKeyError);
      expect(error.message).toBe("Biometric key error: failed");
    }
    invoke.mockRejectedValueOnce("user_cancelled");
    await expect(biometricKeychain.load("zh")).rejects.toMatchObject({ reason: "cancelled" });
    invoke.mockRejectedValueOnce("failed:-50");
    await expect(biometricKeychain.delete()).rejects.toMatchObject({ reason: "failed", code: -50 });
  });
});
