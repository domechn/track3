import {
  biometricEnabled, biometricIdle, biometricKeychain, biometricTransition, parseBiometricError,
  type BiometricEvent, type BiometricFailure, type BiometricKeychain, type BiometricMode, type BiometricState,
} from "./biometric-key";
import { createSyncHeader, unlockSyncHeader, unlockSyncHeaderWithKey, type SyncHeader } from "./crypto";
import { createRecoveryFile, openRecoveryFile } from "./recovery-file";
import { createSqliteSyncEngine } from "./index";
import { isS3Conflict, readSyncHeader, writeSyncHeader, type NotModifiedObject, type S3Store, type StoredObject } from "./object-store";
import { SyncScheduler, type SyncStatus } from "./scheduler";
import {
  classifySyncError, createSyncStore, defaultSyncSettings, loadSyncSettings,
  saveSyncSettings, testSyncConnection, validateSyncSettings,
  type SyncConnectionResult, type SyncRetryState, type SyncSettings,
} from "./settings";
import type { SyncOptions, SyncProgress, SyncReport } from "./engine";
import { resetSyncState } from "./engine";
import { SqliteSyncRepository } from "./sqlite-repository";

type EngineHandle = {
  engine: {
    syncOnce(options?: SyncOptions): Promise<SyncReport>;
    primeKey?(header: SyncHeader, key: Uint8Array): void;
    configConflicts?(): Promise<Array<{ id: string }>>;
    resolveConfigConflict?(id: string, choice: "local" | "remote"): Promise<void>;
  };
  unregister(): void;
};

type Dependencies = {
  load(): Promise<SyncSettings>;
  save(settings: SyncSettings): Promise<void>;
  store(settings: SyncSettings): S3Store;
  engine(store: S3Store, passphrase: string, storeIdentity?: string, rootKey?: Uint8Array): EngineHandle;
  resetState?(): Promise<void>;
  clearCache?(): Promise<void>;
  deviceId?(): Promise<string | undefined>;
  biometric?: BiometricKeychain;
};

const production: Dependencies = {
  load: loadSyncSettings,
  save: saveSyncSettings,
  store: createSyncStore,
  engine: createSqliteSyncEngine,
  resetState: async () => {
    const repo = new SqliteSyncRepository();
    await repo.clearManifestCache();
    await repo.saveState(resetSyncState(await repo.loadState()));
  },
  clearCache: async () => new SqliteSyncRepository().clearManifestCache(),
  deviceId: async () => (await new SqliteSyncRepository().loadState()).deviceId,
  biometric: biometricKeychain,
};

export type RuntimeStatus = {
  mode: "loading" | "disabled" | "locked" | "ready" | "unreadable";
  sync: SyncStatus;
  skipped?: boolean;
};

export class SyncRuntime {
  private settings: SyncSettings = defaultSyncSettings;
  private passphrase?: string;
  private rootKey?: Uint8Array;
  private scheduler?: SyncScheduler;
  private handle?: EngineHandle;
  // Set when a save or unlock left the scheduler stopped; Sync now builds a new one on the same engine.
  private stalled = false;
  // One per engine: its store's finished requests count as activity for that engine's round only.
  private tracker: { activity: (progress?: SyncProgress) => void } = { activity: () => {} };
  // The last published device list; a round that throws publishes no report and must not blank it.
  private lastDevices: NonNullable<SyncReport["devices"]> = [];
  private lockedPromptClaimed = false;
  private skipped = false;
  private retry?: SyncRetryState;
  private settingsWrite: Promise<void> = Promise.resolve();
  private listeners = new Set<() => void>();
  private snapshot: RuntimeStatus = { mode: "loading", sync: { phase: "idle" } };
  private biometricState: BiometricState = biometricIdle;
  private biometricKeychainMode: BiometricMode = "strong";
  private biometricPromptClaimed = false;
  private generation = 0;

  constructor(private readonly deps: Dependencies = production) {}

  status = (): RuntimeStatus => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSettings(): SyncSettings { return this.settings; }

  claimLockedPrompt(): boolean {
    if (this.snapshot.mode !== "locked" || this.lockedPromptClaimed) return false;
    this.lockedPromptClaimed = true;
    return true;
  }

  biometricStatus = (): BiometricState => this.biometricState;
  // Fixed for the app session: it depends on how this build is signed.
  biometricMode = (): BiometricMode => this.biometricKeychainMode;

  // True once per session, while sync is locked and this device holds a key: the caller then shows the system prompt.
  claimBiometricPrompt(): boolean {
    if (this.snapshot.mode !== "locked" || this.biometricPromptClaimed || this.biometricState.phase !== "ready") return false;
    this.biometricPromptClaimed = true;
    return true;
  }

  private biometric(event: BiometricEvent): BiometricState {
    this.biometricState = biometricTransition(this.biometricState, event);
    for (const listener of this.listeners) listener();
    return this.biometricState;
  }

  skip(): void {
    if (this.snapshot.mode === "locked") {
      this.skipped = true;
      this.publish("locked");
    }
  }

  private publish(mode: RuntimeStatus["mode"], sync: SyncStatus = this.snapshot.sync): void {
    if (sync.report?.devices) this.lastDevices = sync.report.devices;
    this.snapshot = { mode, sync, skipped: mode === "locked" && this.skipped };
    for (const listener of this.listeners) listener();
  }

  private stall(error: Exclude<SyncConnectionResult, "ok">): void {
    // While sync is disabled the stopped scheduler is only draining; there is nothing to restart.
    if (this.snapshot.mode !== "ready") return;
    this.stalled = true;
    this.publish("ready", {
      ...this.snapshot.sync, phase: "error", startedAt: undefined, progress: undefined,
      partial: undefined, nextRetryAt: undefined, error, retryStopped: true,
    });
  }

  // One queue: a retry-state write reads the settings when it runs, so it cannot undo a newer settings write.
  private writeSettings(next?: SyncSettings | ((current: SyncSettings) => SyncSettings)): Promise<void> {
    const write = this.settingsWrite.then(async () => {
      const settings = typeof next === "function" ? next(this.settings) : next ?? this.settings;
      await this.deps.save(this.retry ? { ...settings, retry: this.retry } : settings);
      this.settings = settings;
    });
    this.settingsWrite = write.catch(() => {});
    return write;
  }

  async initialize(): Promise<void> {
    const generation = this.generation;
    try {
      const { retry, ...settings } = await this.deps.load();
      if (generation !== this.generation) return;
      const keychain = await this.deps.biometric?.status().catch(() => undefined);
      if (generation !== this.generation) return;
      this.settings = settings;
      this.retry = retry;
      this.biometricKeychainMode = keychain?.mode ?? "strong";
      this.biometricState = biometricTransition(this.biometricState,
        { type: "checked", available: keychain?.available ?? false, enabled: settings.enabled && !!settings.biometricUnlock });
      this.publish(this.settings.enabled ? "locked" : "disabled");
    } catch {
      if (generation === this.generation) this.publish("unreadable");
    }
  }

  async test(settings: SyncSettings, passphrase: string): Promise<SyncConnectionResult> {
    if (validateSyncSettings(settings)) return "configuration";
    return testSyncConnection(this.deps.store(settings), passphrase || this.passphrase || "",
      passphrase ? undefined : this.rootKey);
  }

  async hasHeader(settings: SyncSettings): Promise<boolean> {
    return !!await readSyncHeader(this.deps.store(settings));
  }

  async configure(settings: SyncSettings, passphrase: string): Promise<SyncConnectionResult> {
    if (validateSyncSettings(settings)) return "configuration";
    const secret = passphrase || this.passphrase;
    const recoveredKey = !secret ? this.rootKey?.slice() : undefined;
    if (!recoveredKey && (!secret || secret.length < 16)) return "passphrase";
    const generation = ++this.generation;
    const store = this.deps.store(settings);
    let key: Uint8Array | undefined;
    let stopped = false;
    let created = false;
    try {
      const result = await testSyncConnection(store, secret || "", recoveredKey);
      if (generation !== this.generation) return "configuration";
      if (result !== "ok") return result;
      let header = await readSyncHeader(store);
      if (generation !== this.generation) return "configuration";
      if (!header) {
        if (recoveredKey) return "header";
        if (!secret) return "passphrase";
        const fresh = await createSyncHeader(secret);
        header = fresh.header;
        key = fresh.key;
        created = true;
        try {
          await writeSyncHeader(store, header);
        } catch (error) {
          if (!isS3Conflict(error)) throw error;
          const current = await readSyncHeader(store);
          if (!current) return "header";
          try {
            const currentKey = await unlockSyncHeader(current, secret);
            key.fill(0);
            key = currentKey;
            header = current;
          }
          catch { return "passphrase"; }
        }
      } else key = recoveredKey ? await unlockSyncHeaderWithKey(header, recoveredKey) : await unlockSyncHeader(header, secret || "");
      const next = { ...settings, enabled: true };
      delete next.retry;
      delete next.biometricUnlock;
      if (this.scheduler && !await this.scheduler.stop()) {
        this.stall("timeout");
        return "timeout";
      }
      if (generation !== this.generation) return "configuration";
      stopped = !!this.scheduler;
      // New settings or passphrase start with a clean retry state.
      this.retry = undefined;
      const moved = (["endpoint", "region", "bucket", "prefix", "pathStyle"] as const).some((key) =>
        this.settings[key] !== next[key]);
      // The switch belongs to the runtime, not the form. A key stored for another bucket or header is dropped.
      const hadKey = !!this.settings.biometricUnlock;
      if (hadKey && !moved && !created) next.biometricUnlock = true;
      await this.writeSettings(next);
      if (generation !== this.generation) return "configuration";
      if (moved) await this.deps.resetState?.();
      if (generation !== this.generation) return "configuration";
      this.settings = next;
      if (hadKey && !next.biometricUnlock) await this.dropBiometric(true);
      if (generation !== this.generation) return "configuration";
      this.activate(store, secret || "", header, key, !!recoveredKey);
      return "ok";
    } catch (error) {
      const result = classifySyncError(error);
      // The old round is gone and nothing replaced it, so say so instead of leaving "syncing".
      if (stopped) this.stall(result);
      return result;
    } finally {
      key?.fill(0);
      recoveredKey?.fill(0);
    }
  }

  async unlock(passphrase: string): Promise<SyncConnectionResult> {
    if (!this.settings.enabled) return "configuration";
    const generation = ++this.generation;
    const current = () => this.settings.enabled && this.generation === generation;
    let key: Uint8Array | undefined;
    try {
      const store = this.deps.store(this.settings);
      const header = await readSyncHeader(store);
      if (!current()) return "configuration";
      if (!header) return "header";
      try {
        key = await unlockSyncHeader(header, passphrase);
        if (!current()) return "configuration";
      } catch {
        return current() ? "passphrase" : "configuration";
      }
      if (this.scheduler && !await this.scheduler.stop()) {
        if (!current()) return "configuration";
        this.stall("timeout");
        return "timeout";
      }
      if (!current()) return "configuration";
      this.activate(store, passphrase, header, key);
      return "ok";
    } catch (error) {
      return classifySyncError(error);
    } finally {
      key?.fill(0);
    }
  }

  async exportRecoveryFile(syncPassphrase: string, filePassphrase: string): Promise<string> {
    if (this.snapshot.mode !== "ready" || !this.settings.enabled) throw new Error("Sync is locked");
    const header = await readSyncHeader(this.deps.store(this.settings));
    if (!header) throw new Error("Sync header is missing");
    let key: Uint8Array;
    try {
      key = await unlockSyncHeader(header, syncPassphrase);
    } catch {
      throw new Error("Incorrect sync passphrase");
    }
    try {
      return await createRecoveryFile(header, key, syncPassphrase, filePassphrase);
    } finally {
      key.fill(0);
    }
  }

  async unlockRecoveryFile(file: string, passphrase: string): Promise<SyncConnectionResult> {
    if (!this.settings.enabled) return "configuration";
    const generation = ++this.generation;
    const current = () => this.settings.enabled && this.generation === generation;
    let key: Uint8Array | undefined;
    try {
      const store = this.deps.store(this.settings);
      const header = await readSyncHeader(store);
      if (!current()) return "configuration";
      if (!header) return "header";
      try {
        key = await openRecoveryFile(file, passphrase, header);
        if (!current()) return "configuration";
      } catch {
        return current() ? "passphrase" : "configuration";
      }
      if (this.scheduler && !await this.scheduler.stop()) {
        if (!current()) return "configuration";
        this.stall("timeout");
        return "timeout";
      }
      if (!current()) return "configuration";
      this.activate(store, "", header, key, true);
      return "ok";
    } catch (error) {
      return classifySyncError(error);
    } finally {
      key?.fill(0);
    }
  }

  // Turning the switch on needs sync unlocked: the key is derived again and checked against the bucket before it is stored.
  async enableBiometricUnlock(): Promise<BiometricState> {
    const keychain = this.deps.biometric;
    const before = this.biometricState;
    if (!keychain || !(before.phase === "off" || (before.phase === "failed" && !before.enabled))) return before;
    if (this.snapshot.mode !== "ready" || !this.settings.enabled) return this.biometric({ type: "failed", reason: "locked" });
    this.biometric({ type: "store" });
    let key: Uint8Array | undefined;
    try {
      try {
        const header = await readSyncHeader(this.deps.store(this.settings));
        if (!header) return this.biometric({ type: "failed", reason: "mismatch" });
        key = this.rootKey ? await unlockSyncHeaderWithKey(header, this.rootKey) : await unlockSyncHeader(header, this.passphrase ?? "");
      } catch (error) {
        const kind = classifySyncError(error);
        return this.biometric({ type: "failed", reason: kind === "passphrase" || kind === "header" ? "mismatch" : "connection" });
      }
      try {
        await keychain.store(key);
        await this.writeSettings((current) => ({ ...current, biometricUnlock: true }));
      } catch (error) {
        await keychain.delete().catch(() => {});
        await this.clearBiometricFlag();
        // Refresh the mode after a failed store, but leave the visible row in `failed` for a retry.
        const refreshed = await keychain.status().catch(() => undefined);
        if (refreshed?.available) this.biometricKeychainMode = refreshed.mode;
        const { reason, code, step } = parseBiometricError(error);
        return this.biometric({ type: "failed", reason, code, step });
      }
      // Sync was disabled while the key was being stored.
      if (this.snapshot.mode !== "ready" || !this.settings.enabled) {
        await this.dropBiometric();
        return this.biometricState;
      }
      return this.biometric({ type: "stored" });
    } finally {
      key?.fill(0);
    }
  }

  // Turning the switch off deletes the key first; if that fails the switch stays on and says so.
  async disableBiometricUnlock(): Promise<BiometricState> {
    const keychain = this.deps.biometric;
    const before = this.biometricState;
    if (!keychain || !(before.phase === "ready" || before.phase === "failed")) return before;
    try {
      await keychain.delete();
    } catch (error) {
      const { reason, code, step } = parseBiometricError(error);
      return this.biometric({ type: "failed", reason, code, step });
    }
    await this.clearBiometricFlag();
    return this.biometric({ type: "disabled" });
  }

  // Every failure leaves sync locked with the passphrase field in place. Only a missing key or a key that the
  // bucket header rejects turns the switch off.
  async tryBiometricUnlock(locale: string): Promise<BiometricState> {
    const keychain = this.deps.biometric;
    const before = this.biometricState;
    if (!keychain || this.snapshot.mode !== "locked" || !this.settings.enabled ||
        !(before.phase === "ready" || (before.phase === "failed" && before.enabled))) return before;
    const generation = this.generation;
    this.biometric({ type: "prompt" });
    const current = () => generation === this.generation && this.snapshot.mode === "locked" && this.settings.enabled;
    const abandon = () => {
      if (this.biometricState.phase === "prompting") this.biometric({ type: "reset" });
      return this.biometricState;
    };
    const fail = (failure: BiometricFailure) => current()
      ? this.biometric({ type: "failed", reason: failure }) : abandon();
    let stored: Uint8Array | undefined;
    let key: Uint8Array | undefined;
    try {
      try {
        stored = await keychain.load(locale);
        if (!current()) return abandon();
      } catch (error) {
        if (!current()) return abandon();
        const { reason, code, step } = parseBiometricError(error);
        if (reason === "missing") await this.clearBiometricFlag();
        if (!current()) return abandon();
        return this.biometric({ type: "failed", reason, code, step });
      }
      const store = this.deps.store(this.settings);
      let header: SyncHeader | null;
      try {
        header = await readSyncHeader(store);
        if (!current()) return abandon();
        // A missing or unreadable header does not prove the key wrong, so the key stays on the device.
        if (!header) return fail("connection");
        key = await unlockSyncHeaderWithKey(header, stored);
        if (!current()) return abandon();
      } catch (error) {
        if (!current()) return abandon();
        if (classifySyncError(error) !== "passphrase") return fail("connection");
        await keychain.delete().catch(() => {});
        if (!current()) return abandon();
        await this.clearBiometricFlag();
        if (!current()) return abandon();
        return fail("mismatch");
      }
      this.activate(store, "", header, key, true);
      return this.biometric({ type: "unlocked" });
    } finally {
      stored?.fill(0);
      key?.fill(0);
    }
  }

  private async clearBiometricFlag(): Promise<void> {
    const clear = ({ biometricUnlock: _, ...rest }: SyncSettings): SyncSettings => rest;
    if (!this.settings.biometricUnlock) return;
    // A failed write is repaired by the next settings write or the next lock, which finds no key.
    await this.writeSettings(clear).catch(() => {});
    this.settings = clear(this.settings);
  }

  // Best effort: an item that could not be deleted is replaced by the next enable. `hadKey` covers a device
  // that stored a key and now reports no biometrics: the item is still deleted.
  private async dropBiometric(hadKey = false): Promise<void> {
    const phase = this.biometricState.phase;
    if ((phase === "idle" || phase === "unavailable") && !hadKey) return;
    await this.deps.biometric?.delete().catch(() => {});
    await this.clearBiometricFlag();
    this.biometric({ type: "disabled" });
  }

  private activate(store: S3Store, passphrase: string, header?: SyncHeader, key?: Uint8Array, recovered = false): void {
    this.generation++;
    this.biometric({ type: "reset" });
    this.skipped = false;
    this.lastDevices = [];
    this.handle?.unregister();
    this.passphrase = passphrase || undefined;
    this.rootKey?.fill(0);
    this.rootKey = recovered ? key?.slice() : undefined;
    const tracker = this.tracker = { activity: () => {} };
    const completed = <T,>(request: Promise<T>): Promise<T> => request.finally(() => tracker.activity());
    function getObject(key: string, signal?: AbortSignal): Promise<StoredObject | null>;
    function getObject(key: string, signal: AbortSignal | undefined, ifNoneMatch: string): Promise<StoredObject | NotModifiedObject | null>;
    function getObject(key: string, signal?: AbortSignal, ifNoneMatch?: string): Promise<StoredObject | NotModifiedObject | null> {
      return completed(ifNoneMatch === undefined ? store.getObject(key, signal) : store.getObject(key, signal, ifNoneMatch));
    }
    const trackedStore: S3Store = {
      putObject: (key, body, conditions, signal) => completed(store.putObject(key, body, conditions, signal)),
      getObject,
      headObject: (key, signal) => completed(store.headObject(key, signal)),
      deleteObject: (key, signal) => completed(store.deleteObject(key, signal)),
      listObjectsV2: (options) => completed(store.listObjectsV2(options)),
      observeRetries: (listener) => store.observeRetries?.(listener) ?? (() => {}),
    };
    this.handle = this.deps.engine(trackedStore, passphrase,
      JSON.stringify([this.settings.endpoint, this.settings.bucket, this.settings.region, this.settings.prefix, this.settings.pathStyle]),
      recovered ? key : undefined);
    if (header && key && !recovered) this.handle.engine.primeKey?.(header, key);
    const scheduler = this.startScheduler();
    this.publish("ready", scheduler.status());
    scheduler.trigger("start");
  }

  private startScheduler(): SyncScheduler {
    this.stalled = false;
    const tracker = this.tracker;
    const scheduler = new SyncScheduler(async (signal, reportActivity, onDiagnostics) => {
      tracker.activity = reportActivity;
      const currentId = await this.deps.deviceId?.();
      const manual = this.manualDiscovery;
      this.lastRoundManual = manual;
      this.manualDiscovery = false;
      return this.handle!.engine.syncOnce({
        signal, onProgress: reportActivity, onDiagnostics, categories: this.settings.categories,
        deviceName: this.settings.deviceNames[currentId ?? ""], manual,
      });
    }, {
      retry: this.retry,
      onRetryState: (retry) => {
        this.retry = retry;
        // Losing this write only means a restart retries sooner.
        void this.writeSettings().catch(() => {});
      },
    });
    scheduler.subscribe(() => this.publish("ready", scheduler.status()));
    this.scheduler = scheduler;
    return scheduler;
  }

  trigger(kind: "refresh" | "focus"): void { this.scheduler?.trigger(kind); }

  private manualDiscovery = false;
  private lastRoundManual = false;

  async syncNow(): Promise<void> {
    if (this.stalled) this.startScheduler();
    if (!this.scheduler) return;
    this.manualDiscovery = true;
    await this.scheduler.syncNow();
    // Disable or stop may have removed the scheduler while the round ran.
    if (this.manualDiscovery) {
      this.manualDiscovery = false;
      if (!this.lastRoundManual) {
        this.manualDiscovery = true;
        await this.scheduler?.syncNow();
      }
    }
    if (!this.scheduler) this.manualDiscovery = false;
  }

  async configConflicts(): Promise<Array<{ id: string }>> {
    return this.handle?.engine.configConflicts?.() ?? [];
  }

  async resolveConfigConflict(id: string, choice: "local" | "remote"): Promise<void> {
    if (!this.handle?.engine.resolveConfigConflict) throw new Error("Sync is locked");
    await this.handle.engine.resolveConfigConflict(id, choice);
    const manualWasRunning = this.scheduler?.status().phase === "syncing" && this.lastRoundManual;
    await this.syncNow();
    if (manualWasRunning) await this.syncNow();
  }

  async disable(clearSettings = false): Promise<boolean> {
    this.generation++;
    const next = clearSettings
      ? { ...defaultSyncSettings, categories: { ...defaultSyncSettings.categories }, deviceNames: {} }
      : { ...this.settings, enabled: false };
    const hadKey = !!this.settings.biometricUnlock;
    delete next.biometricUnlock;
    this.retry = undefined;
    await this.writeSettings(next);
    this.settings = next;
    await this.dropBiometric(hadKey);
    const scheduler = this.scheduler;
    this.stalled = false;
    this.manualDiscovery = false;
    this.lastDevices = [];
    const settled = (await scheduler?.stop()) ?? true;
    const handle = this.handle;
    if (settled) {
      handle?.unregister();
      this.scheduler = undefined;
      this.handle = undefined;
    } else void scheduler?.waitForSettlement().then(async () => {
      if (this.scheduler !== scheduler) return;
      handle?.unregister();
      this.scheduler = undefined;
      this.handle = undefined;
      await this.deps.clearCache?.();
    }).catch(() => {});
    this.passphrase = undefined;
    this.rootKey?.fill(0);
    this.rootKey = undefined;
    this.skipped = false;
    this.publish("disabled", { phase: "idle" });
    if (settled) await this.deps.clearCache?.();
    return settled;
  }

  async forgetRemote(): Promise<void> {
    const store = this.deps.store(this.settings);
    if (!await this.disable()) throw new Error("Sync round has not stopped");
    const keys: string[] = [];
    let continuationToken: string | undefined;
    do {
      const page = await store.listObjectsV2({ prefix: "devices/", continuationToken });
      keys.push(...page.objects.map((item) => item.key));
      continuationToken = page.nextContinuationToken;
    } while (continuationToken);
    for (const key of keys) await store.deleteObject(key);
    if (await store.headObject("sync-header")) await store.deleteObject("sync-header");
    await this.deps.resetState?.();
  }

  async devices(): Promise<Array<{ id: string; name: string; lastUpload?: string; current: boolean }>> {
    const currentId = await this.deps.deviceId?.();
    return this.lastDevices.map(({ id, name, lastUpload }) => ({
      id, name: this.settings.deviceNames[id] ?? name ?? id.slice(0, 8),
      lastUpload, current: id === currentId,
    }));
  }

  async renameDevice(id: string, name: string): Promise<void> {
    const next = { ...this.settings, deviceNames: { ...this.settings.deviceNames, [id]: name.trim() || id.slice(0, 8) } };
    await this.writeSettings(next);
    this.settings = next;
    this.publish(this.snapshot.mode);
    if (id === await this.deps.deviceId?.()) this.scheduler?.trigger("refresh");
  }

  stop(): void {
    this.generation++;
    const scheduler = this.scheduler;
    const handle = this.handle;
    if (scheduler) void scheduler.stop().then(async () => {
      await scheduler.waitForSettlement();
      handle?.unregister();
    });
    else handle?.unregister();
    this.scheduler = undefined;
    this.handle = undefined;
    this.stalled = false;
    this.passphrase = undefined;
    this.rootKey?.fill(0);
    this.rootKey = undefined;
  }
}

export const syncRuntime = new SyncRuntime();
