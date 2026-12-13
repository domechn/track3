import { afterEach, describe, expect, it, vi } from "vitest";
import { BiometricKeyError, type BiometricKeychain, type BiometricMode } from "./biometric-key";
import { createSyncHeader, encode64, unlockSyncHeader } from "./crypto";
import { serializeSyncDiagnostics } from "./diagnostics";
import { FakeS3, readSyncHeader, S3Error, writeSyncHeader } from "./object-store";
import { SyncRuntime } from "./runtime";
import { defaultSyncSettings, type SyncSettings } from "./settings";

const passphrase = "correct horse battery staple";
const configured: SyncSettings = {
  ...defaultSyncSettings, endpoint: "https://s3.example.test", region: "us-east-1",
  bucket: "track3", accessKeyId: "key", secretAccessKey: "secret",
};
const report = { pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [] };

class Keychain implements BiometricKeychain {
  item?: Uint8Array;
  isAvailable = true;
  mode: BiometricMode = "strong";
  storeError?: BiometricKeyError;
  loadError?: BiometricKeyError;
  deleteError?: BiometricKeyError;
  calls: string[] = [];
  statusCalls = 0;
  onLoad?: () => Promise<void>;
  async status() { this.statusCalls++; return { available: this.isAvailable, mode: this.mode }; }
  async store(key: Uint8Array) {
    this.calls.push("store");
    if (this.storeError) throw this.storeError;
    this.item = key.slice();
  }
  async load(locale: string) {
    this.calls.push(`load:${locale}`);
    await this.onLoad?.();
    if (this.loadError) throw this.loadError;
    if (!this.item) throw new BiometricKeyError("item_missing");
    return this.item.slice();
  }
  async delete() {
    this.calls.push("delete");
    if (this.deleteError) throw this.deleteError;
    this.item = undefined;
  }
}

function setup(options: { saved?: SyncSettings; store?: FakeS3; keychain?: Keychain } = {}) {
  const store = options.store ?? new FakeS3();
  const keychain = options.keychain ?? new Keychain();
  const saves: SyncSettings[] = [];
  const engineKeys: Array<Uint8Array | undefined> = [];
  const runtime = new SyncRuntime({
    load: async () => options.saved ?? configured,
    save: async (settings) => { saves.push(JSON.parse(JSON.stringify(settings))); },
    store: () => store,
    engine: (_store, _passphrase, _identity, rootKey) => {
      engineKeys.push(rootKey?.slice());
      return { engine: { syncOnce: async () => report }, unregister: () => {} };
    },
    biometric: keychain,
  });
  return { runtime, store, keychain, saves, engineKeys };
}

// A second session on the same device: the saved settings and keychain of the first, sync locked again.
async function relaunch(first: ReturnType<typeof setup>) {
  first.runtime.stop();
  const next = setup({ saved: first.saves.at(-1), store: first.store, keychain: first.keychain });
  await next.runtime.initialize();
  return next;
}

async function enabled() {
  const first = setup();
  await first.runtime.initialize();
  expect(await first.runtime.configure(configured, passphrase)).toBe("ok");
  expect(await first.runtime.enableBiometricUnlock()).toEqual({ phase: "ready" });
  return first;
}

afterEach(() => vi.restoreAllMocks());

describe("SyncRuntime biometric unlock", () => {
  it("is unavailable without a keychain or on a platform that reports none, and then touches nothing", async () => {
    const plain = new SyncRuntime({
      load: async () => configured, save: async () => {}, store: () => new FakeS3(),
      engine: () => ({ engine: { syncOnce: async () => report }, unregister: () => {} }),
    });
    expect(plain.biometricStatus()).toEqual({ phase: "idle" });
    await plain.initialize();
    expect(plain.biometricStatus()).toEqual({ phase: "unavailable" });
    expect(plain.biometricMode()).toBe("strong");

    const keychain = new Keychain();
    keychain.isAvailable = false;
    const { runtime, saves } = setup({ keychain });
    await runtime.initialize();
    await runtime.configure(configured, passphrase);
    expect(await runtime.enableBiometricUnlock()).toEqual({ phase: "unavailable" });
    expect(await runtime.disableBiometricUnlock()).toEqual({ phase: "unavailable" });
    expect(await runtime.tryBiometricUnlock("en")).toEqual({ phase: "unavailable" });
    await runtime.disable();
    expect(keychain.calls).toEqual([]);
    expect(saves.every((settings) => !("biometricUnlock" in settings))).toBe(true);
    runtime.stop();
  });

  it("is off by default and refuses to turn on while sync is disabled or locked", async () => {
    const { runtime, keychain, saves } = setup();
    await runtime.initialize();
    expect(runtime.biometricStatus()).toEqual({ phase: "off" });
    expect(await runtime.enableBiometricUnlock()).toEqual({ phase: "failed", reason: "locked", enabled: false });

    const locked = setup({ saved: { ...configured, enabled: true } });
    await locked.runtime.initialize();
    expect(locked.runtime.status().mode).toBe("locked");
    expect(await locked.runtime.enableBiometricUnlock()).toEqual({ phase: "failed", reason: "locked", enabled: false });
    expect(await locked.runtime.tryBiometricUnlock("en")).toMatchObject({ phase: "failed", enabled: false });
    expect([...keychain.calls, ...locked.keychain.calls]).toEqual([]);
    expect(saves).toEqual([]);
  });

  it("stores the root key that opens the bucket, records the switch and notifies subscribers", async () => {
    const { runtime, keychain, saves, store } = setup();
    await runtime.initialize();
    await runtime.configure(configured, passphrase);
    const phases: string[] = [];
    runtime.subscribe(() => {
      const phase = runtime.biometricStatus().phase;
      if (phases.at(-1) !== phase) phases.push(phase);
    });
    expect(await runtime.enableBiometricUnlock()).toEqual({ phase: "ready" });
    expect(phases).toEqual(["storing", "ready"]);
    const key = await unlockSyncHeader((await readSyncHeader(store))!, passphrase);
    expect(keychain.item).toEqual(key);
    expect(saves.at(-1)).toMatchObject({ enabled: true, biometricUnlock: true });
    expect(runtime.getSettings().biometricUnlock).toBe(true);
    // A second call is a no-op.
    expect(await runtime.enableBiometricUnlock()).toEqual({ phase: "ready" });
    expect(keychain.calls).toEqual(["store"]);
    runtime.stop();
  });

  it("keeps the switch off when the key cannot be stored or the bucket cannot confirm it", async () => {
    const keychain = new Keychain();
    keychain.storeError = new BiometricKeyError("not_enrolled");
    const { runtime, saves, store } = setup({ keychain });
    await runtime.initialize();
    await runtime.configure(configured, passphrase);
    expect(await runtime.enableBiometricUnlock()).toEqual({ phase: "failed", reason: "not-enrolled", enabled: false });
    expect(keychain.item).toBeUndefined();
    expect(saves.some((settings) => settings.biometricUnlock)).toBe(false);

    keychain.storeError = undefined;
    const original = store.getObject.bind(store);
    store.getObject = (async () => { throw new S3Error("offline", 0); }) as typeof store.getObject;
    expect(await runtime.enableBiometricUnlock()).toEqual({ phase: "failed", reason: "connection", enabled: false });
    store.getObject = original as typeof store.getObject;
    await store.deleteObject("sync-header");
    await writeSyncHeader(store, (await createSyncHeader("another passphrase entirely")).header);
    expect(await runtime.enableBiometricUnlock()).toEqual({ phase: "failed", reason: "mismatch", enabled: false });
    expect(keychain.calls.filter((call) => call === "store")).toHaveLength(1);
    expect(keychain.item).toBeUndefined();
    runtime.stop();
  });

  it("keeps the store step and code in failed state without reclassifying the device as unavailable", async () => {
    const keychain = new Keychain();
    keychain.storeError = new BiometricKeyError("not_available", -25291, "store");
    const { runtime } = setup({ keychain });
    await runtime.initialize();
    await runtime.configure(configured, passphrase);
    keychain.isAvailable = false;
    expect(await runtime.enableBiometricUnlock()).toEqual({
      phase: "failed", reason: "unavailable", enabled: false, step: "store", code: -25291,
    });
    expect(keychain.statusCalls).toBe(2);
    expect(runtime.biometricStatus().phase).toBe("failed");
    expect(runtime.getSettings().biometricUnlock).toBeUndefined();
    keychain.storeError = undefined;
    keychain.isAvailable = true;
    expect(await runtime.enableBiometricUnlock()).toEqual({ phase: "ready" });
    runtime.stop();
  });

  it("deletes the key when the switch is turned off, and keeps the switch on if the delete fails", async () => {
    const { runtime, keychain, saves } = await enabled();
    keychain.deleteError = new BiometricKeyError("failed", -25299);
    expect(await runtime.disableBiometricUnlock()).toEqual({ phase: "failed", reason: "failed", enabled: true, code: -25299 });
    expect(saves.at(-1)?.biometricUnlock).toBe(true);
    keychain.deleteError = undefined;
    expect(await runtime.disableBiometricUnlock()).toEqual({ phase: "off" });
    expect(keychain.item).toBeUndefined();
    expect("biometricUnlock" in saves.at(-1)!).toBe(false);
    expect(runtime.status().mode).toBe("ready");
    runtime.stop();
  });

  it("claims one automatic prompt per locked session and unlocks with the stored key", async () => {
    const first = await enabled();
    expect(first.runtime.claimBiometricPrompt()).toBe(false);
    const { runtime, keychain, engineKeys, saves } = await relaunch(first);
    expect(runtime.status().mode).toBe("locked");
    expect(runtime.biometricStatus()).toEqual({ phase: "ready" });
    expect(runtime.claimBiometricPrompt()).toBe(true);
    expect(runtime.claimBiometricPrompt()).toBe(false);
    const phases: string[] = [];
    runtime.subscribe(() => phases.push(runtime.biometricStatus().phase));
    expect(await runtime.tryBiometricUnlock("zh")).toEqual({ phase: "ready" });
    expect(phases[0]).toBe("prompting");
    expect(keychain.calls.at(-1)).toBe("load:zh");
    expect(runtime.status().mode).toBe("ready");
    // Same path as the recovery file: the engine gets the root key and no passphrase.
    expect(engineKeys.at(-1)).toEqual(keychain.item);
    expect(await runtime.test({ ...configured, enabled: true }, "")).toBe("ok");
    expect(saves.at(-1)?.biometricUnlock ?? first.saves.at(-1)?.biometricUnlock).toBe(true);
    // Saving the form from this session keeps the switch, although the form copy does not carry it.
    expect(await runtime.configure({ ...configured, enabled: true }, "")).toBe("ok");
    expect(saves.at(-1)?.biometricUnlock).toBe(true);
    expect(keychain.item).toBeDefined();
    runtime.stop();
  });

  it("reports the app-gated keychain mode and stores the key again when the switch is turned off and on", async () => {
    const keychain = new Keychain();
    keychain.mode = "app-gated";
    const first = setup({ keychain });
    expect(first.runtime.biometricMode()).toBe("strong");
    await first.runtime.initialize();
    expect(first.runtime.biometricMode()).toBe("app-gated");
    expect(await first.runtime.configure(configured, passphrase)).toBe("ok");
    expect(await first.runtime.enableBiometricUnlock()).toEqual({ phase: "ready" });

    // After an update macOS does not hand the key over: nothing is deleted and the passphrase unlocks.
    const { runtime } = await relaunch(first);
    expect(runtime.biometricMode()).toBe("app-gated");
    keychain.loadError = new BiometricKeyError("unreadable");
    keychain.calls = [];
    expect(await runtime.tryBiometricUnlock("en")).toEqual({ phase: "failed", reason: "unreadable", enabled: true });
    expect(keychain.calls).toEqual(["load:en"]);
    expect(keychain.item).toBeDefined();
    expect(runtime.getSettings().biometricUnlock).toBe(true);
    expect(await runtime.unlock(passphrase)).toBe("ok");
    expect(runtime.biometricStatus()).toEqual({ phase: "ready" });

    // Off and on again: the item is deleted and a new one is stored.
    expect(await runtime.disableBiometricUnlock()).toEqual({ phase: "off" });
    expect(keychain.item).toBeUndefined();
    expect(await runtime.enableBiometricUnlock()).toEqual({ phase: "ready" });
    expect(keychain.calls).toEqual(["load:en", "delete", "store"]);
    expect(keychain.item).toBeDefined();
    runtime.stop();
  });

  it.each([
    ["user_cancelled", "cancelled"], ["lockout", "lockout"], ["not_enrolled", "not-enrolled"],
    ["not_available", "unavailable"], ["unreadable", "unreadable"], ["failed", "failed"],
  ] as const)("falls back to the passphrase on %s and keeps the key", async (kind, reason) => {
    const { runtime, keychain } = await relaunch(await enabled());
    keychain.loadError = new BiometricKeyError(kind, kind === "failed" ? -25308 : undefined);
    expect(await runtime.tryBiometricUnlock("en")).toEqual({
      phase: "failed", reason, enabled: true, ...(kind === "failed" ? { code: -25308 } : {}),
    });
    expect(runtime.status().mode).toBe("locked");
    expect(keychain.item).toBeDefined();
    expect(runtime.getSettings().biometricUnlock).toBe(true);
    expect(await runtime.unlock(passphrase)).toBe("ok");
    expect(runtime.status().mode).toBe("ready");
    expect(runtime.biometricStatus()).toEqual({ phase: "ready" });
    runtime.stop();
  });

  it("turns the switch off when the key is no longer on the device", async () => {
    const { runtime, keychain, saves } = await relaunch(await enabled());
    keychain.item = undefined;
    expect(await runtime.tryBiometricUnlock("en")).toEqual({ phase: "failed", reason: "missing", enabled: false });
    expect(runtime.status().mode).toBe("locked");
    expect("biometricUnlock" in saves.at(-1)!).toBe(false);
    expect(await runtime.tryBiometricUnlock("en")).toEqual({ phase: "failed", reason: "missing", enabled: false });
    expect(keychain.calls.filter((call) => call.startsWith("load"))).toHaveLength(1);
    expect(await runtime.unlock(passphrase)).toBe("ok");
    expect(runtime.biometricStatus()).toEqual({ phase: "off" });
    runtime.stop();
  });

  it("deletes the key when the bucket header rejects it, and never touches the bucket", async () => {
    const first = await enabled();
    await first.store.deleteObject("sync-header");
    await writeSyncHeader(first.store, (await createSyncHeader("another passphrase entirely")).header);
    const objects = async () => (await first.store.listObjectsV2({ prefix: "" })).objects.map((item) => `${item.key}:${item.etag}`);
    const before = await objects();
    const { runtime, keychain, saves } = await relaunch(first);
    expect(await runtime.tryBiometricUnlock("en")).toEqual({ phase: "failed", reason: "mismatch", enabled: false });
    expect(keychain.item).toBeUndefined();
    expect("biometricUnlock" in saves.at(-1)!).toBe(false);
    expect(runtime.status().mode).toBe("locked");
    expect(await objects()).toEqual(before);
    expect(await runtime.unlock("another passphrase entirely")).toBe("ok");
    runtime.stop();
  });

  it("keeps the key when the header cannot be read or is missing", async () => {
    const first = await enabled();
    const { runtime, keychain, store } = await relaunch(first);
    const original = store.getObject.bind(store);
    store.getObject = (async () => { throw new S3Error("offline", 0); }) as typeof store.getObject;
    expect(await runtime.tryBiometricUnlock("en")).toEqual({ phase: "failed", reason: "connection", enabled: true });
    store.getObject = original as typeof store.getObject;
    await store.deleteObject("sync-header");
    expect(await runtime.tryBiometricUnlock("en")).toEqual({ phase: "failed", reason: "connection", enabled: true });
    expect(keychain.item).toBeDefined();
    expect(runtime.getSettings().biometricUnlock).toBe(true);
    expect(runtime.status().mode).toBe("locked");
    runtime.stop();
  });

  it("does not start a second session when the passphrase unlocks while the prompt is open", async () => {
    const { runtime, keychain, engineKeys } = await relaunch(await enabled());
    keychain.onLoad = async () => { expect(await runtime.unlock(passphrase)).toBe("ok"); };
    expect(await runtime.tryBiometricUnlock("en")).toEqual({ phase: "ready" });
    expect(engineKeys).toEqual([undefined]);
    runtime.stop();
  });
  it("keeps the keychain key and ready state when passphrase unlock supersedes a stale biometric mismatch", async () => {
    const { runtime, keychain, engineKeys } = await relaunch(await enabled());
    keychain.item = new Uint8Array(32);
    keychain.onLoad = async () => { expect(await runtime.unlock(passphrase)).toBe("ok"); };
    expect(await runtime.tryBiometricUnlock("en")).toEqual({ phase: "ready" });
    expect(runtime.status().mode).toBe("ready");
    expect(keychain.item).toBeDefined();
    expect(keychain.calls).not.toContain("delete");
    expect(engineKeys).toEqual([undefined]);
    runtime.stop();
  });

  it("deletes the key on disable, on forget remote data and when the bucket changes", async () => {
    const disabled = await enabled();
    await disabled.runtime.disable();
    expect(disabled.keychain.item).toBeUndefined();
    expect(disabled.runtime.biometricStatus()).toEqual({ phase: "off" });
    expect("biometricUnlock" in disabled.saves.at(-1)!).toBe(false);

    const forgotten = await enabled();
    await forgotten.runtime.forgetRemote();
    expect(forgotten.keychain.item).toBeUndefined();
    expect(forgotten.runtime.biometricStatus()).toEqual({ phase: "off" });
    expect("biometricUnlock" in forgotten.saves.at(-1)!).toBe(false);

    const moved = await enabled();
    expect(await moved.runtime.configure({ ...configured, bucket: "track3-other" }, passphrase)).toBe("ok");
    expect(moved.keychain.item).toBeUndefined();
    expect(moved.runtime.biometricStatus()).toEqual({ phase: "off" });
    expect("biometricUnlock" in moved.saves.at(-1)!).toBe(false);
    moved.runtime.stop();

    // The form copy is older than the switch; saving it must not turn the switch off or orphan the key.
    const kept = await enabled();
    expect(await kept.runtime.configure({ ...configured, categories: { ...configured.categories, chat: false } }, "")).toBe("ok");
    expect(kept.saves.at(-1)?.biometricUnlock).toBe(true);
    expect(kept.keychain.item).toBeDefined();
    expect(kept.runtime.biometricStatus()).toEqual({ phase: "ready" });
    kept.runtime.stop();
  });

  it("still deletes a stored key on disable when the device no longer reports biometrics", async () => {
    const first = await enabled();
    first.keychain.isAvailable = false;
    const { runtime, keychain, saves } = await relaunch(first);
    expect(runtime.biometricStatus()).toEqual({ phase: "unavailable" });
    expect(runtime.claimBiometricPrompt()).toBe(false);
    expect(await runtime.tryBiometricUnlock("en")).toEqual({ phase: "unavailable" });
    expect(keychain.item).toBeDefined();
    await runtime.disable();
    expect(keychain.item).toBeUndefined();
    expect("biometricUnlock" in saves.at(-1)!).toBe(false);
    expect(runtime.biometricStatus()).toEqual({ phase: "unavailable" });
  });

  it("never puts the stored key in logs, errors, status, diagnostics or saved settings", async () => {
    const consoles = (["log", "info", "warn", "error", "debug"] as const).map((name) => vi.spyOn(console, name).mockImplementation(() => {}));
    const first = await enabled();
    const key = first.keychain.item!.slice();
    const sentinels = [encode64(key), Array.from(key, (byte) => byte.toString(16).padStart(2, "0")).join(""), key.join(",")];
    const seen: unknown[] = [];
    const record = (runtime: SyncRuntime) => {
      seen.push(runtime.status(), runtime.biometricStatus(), runtime.getSettings());
      const diagnostics = runtime.status().sync.diagnostics;
      if (diagnostics) seen.push(serializeSyncDiagnostics(diagnostics));
    };
    record(first.runtime);

    const second = await relaunch(first);
    for (const kind of ["user_cancelled", "lockout", "failed"] as const) {
      second.keychain.loadError = new BiometricKeyError(kind, -25293);
      seen.push(await second.runtime.tryBiometricUnlock("en"), second.keychain.loadError.message);
    }
    second.keychain.loadError = undefined;
    await second.runtime.tryBiometricUnlock("en");
    await vi.waitFor(() => expect(second.runtime.status().sync.phase).toBe("idle"));
    record(second.runtime);

    // A header from another passphrase: the mismatch path handles the key and then deletes it.
    await second.runtime.disableBiometricUnlock();
    await second.runtime.enableBiometricUnlock();
    await second.store.deleteObject("sync-header");
    await writeSyncHeader(second.store, (await createSyncHeader("another passphrase entirely")).header);
    const third = await relaunch(second);
    seen.push(await third.runtime.tryBiometricUnlock("en"));
    record(third.runtime);
    third.runtime.stop();

    const text = JSON.stringify([seen, first.saves, second.saves, third.saves, consoles.flatMap((spy) => spy.mock.calls)]);
    for (const sentinel of sentinels) expect(text).not.toContain(sentinel);
    expect(text).toContain("biometricUnlock");
  });
});
