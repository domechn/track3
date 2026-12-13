import { afterEach, describe, expect, it, vi } from "vitest";
import { createSyncHeader } from "./crypto";
import { createRecoveryFile, openRecoveryFile } from "./recovery-file";
import { FakeS3, readSyncHeader, writeSyncHeader } from "./object-store";
import { SyncRuntime } from "./runtime";
import { SYNC_STOP_GRACE_MS } from "./scheduler";
import { defaultSyncSettings, type SyncSettings } from "./settings";

const configured: SyncSettings = {
  ...defaultSyncSettings, endpoint: "https://s3.example.test", region: "us-east-1",
  bucket: "track3", accessKeyId: "key", secretAccessKey: "secret",
};

afterEach(() => vi.useRealTimers());

describe("SyncRuntime", () => {
  it("keeps a successful configure active when startup initialization finishes late", async () => {
    let finishLoad!: (settings: SyncSettings) => void;
    const loading = new Promise<SyncSettings>((resolve) => { finishLoad = resolve; });
    const store = new FakeS3();
    const runtime = new SyncRuntime({
      load: () => loading, save: async () => {}, store: () => store,
      engine: () => ({ engine: { syncOnce: async () => ({
        pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [],
      }) }, unregister: () => {} }),
    });
    const initialize = runtime.initialize();
    expect(await runtime.configure(configured, "correct horse battery staple")).toBe("ok");
    finishLoad(configured);
    await initialize;
    expect(runtime.status().mode).toBe("ready");
    expect(runtime.getSettings().enabled).toBe(true);
    runtime.stop();
  });
  it.each(["passphrase", "recovery"] as const)("does not activate a %s unlock after sync is disabled", async (kind) => {
    const store = new FakeS3();
    const passphrase = "sync passphrase long enough";
    const { header, key } = await createSyncHeader(passphrase);
    await writeSyncHeader(store, header);
    const file = kind === "recovery"
      ? await createRecoveryFile(header, key, passphrase, "file passphrase long enough") : "";
    key.fill(0);
    const get = store.getObject.bind(store);
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => { entered = resolve; });
    let release!: () => void;
    const resume = new Promise<void>((resolve) => { release = resolve; });
    store.getObject = (async (name: string, signal?: AbortSignal, etag?: string) => {
      if (name === "sync-header") { entered(); await resume; }
      return etag === undefined ? get(name, signal) : get(name, signal, etag);
    }) as FakeS3["getObject"];
    const runtime = new SyncRuntime({
      load: async () => ({ ...configured, enabled: true }), save: async () => {}, store: () => store,
      engine: () => ({ engine: { syncOnce: async () => ({
        pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [],
      }) }, unregister: () => {} }),
    });
    await runtime.initialize();
    const unlock = kind === "passphrase" ? runtime.unlock(passphrase)
      : runtime.unlockRecoveryFile(file, "file passphrase long enough");
    await waiting;
    await runtime.disable();
    release();
    expect(await unlock).toBe("configuration");
    expect(runtime.status().mode).toBe("disabled");
    runtime.stop();
  });
  it("exports only while unlocked after checking the sync passphrase, then unlocks from the file", async () => {
    const store = new FakeS3();
    const first = new SyncRuntime({
      load: async () => configured, save: async () => {}, store: () => store,
      engine: () => ({ engine: { syncOnce: async () => ({
        pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [],
      }) }, unregister: () => {} }),
    });
    await first.initialize();
    await expect(first.exportRecoveryFile("sync passphrase long enough", "file passphrase long enough")).rejects.toThrow();
    expect(await first.configure(configured, "sync passphrase long enough")).toBe("ok");
    await expect(first.exportRecoveryFile("wrong sync passphrase", "file passphrase long enough")).rejects.toThrow();
    const file = await first.exportRecoveryFile("sync passphrase long enough", "file passphrase long enough");
    const header = (await readSyncHeader(store))!;
    expect((await openRecoveryFile(file, "file passphrase long enough", header)).length).toBe(32);
    first.stop();
    const next = new SyncRuntime({
      load: async () => ({ ...configured, enabled: true }), save: async () => {}, store: () => store,
      engine: () => ({ engine: { syncOnce: async () => ({
        pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [],
      }) }, unregister: () => {} }),
    });
    await next.initialize();
    expect(await next.unlockRecoveryFile(file, "wrong file passphrase")).toBe("passphrase");
    expect(next.status().mode).toBe("locked");
    expect(next.status().sync.diagnostics).toBeUndefined();
    expect(JSON.stringify(next.status())).not.toContain("file passphrase long enough");
    expect(await next.unlockRecoveryFile(file, "file passphrase long enough")).toBe("ok");
    expect(next.status().mode).toBe("ready");
    expect(await next.test({ ...configured, enabled: true }, "")).toBe("ok");
    expect(await next.configure({ ...configured, enabled: true, categories: {
      ...configured.categories, history: false,
    } }, "")).toBe("ok");
    next.stop();
    expect(await next.test({ ...configured, enabled: true }, "")).toBe("passphrase");
  });
  it("hands the unlocked key to the engine and clears its session on disable", async () => {
    let primed = false;
    let unregistered = false;
    const runtime = new SyncRuntime({
      load: async () => configured, save: async () => {}, store: () => new FakeS3(),
      engine: () => ({ engine: {
        primeKey: () => { primed = true; },
        syncOnce: async () => ({ pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [] }),
      }, unregister: () => { unregistered = true; } }),
    });
    await runtime.initialize();
    expect(await runtime.configure(configured, "correct horse battery staple")).toBe("ok");
    expect(primed).toBe(true);
    await runtime.disable();
    expect(unregistered).toBe(true);
    expect(runtime.status().mode).toBe("disabled");
  });
  it("passes manual discovery to the next round when Sync now is pressed during an active round", async () => {
    const manual: Array<boolean | undefined> = [];
    let finish!: () => void;
    const runtime = new SyncRuntime({
      load: async () => configured, save: async () => {}, store: () => new FakeS3(),
      engine: () => ({ engine: { syncOnce: async (options) => {
        manual.push(options?.manual);
        if (manual.length === 1) await new Promise<void>((resolve) => { finish = resolve; });
        return { pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [] };
      } }, unregister: () => {} }),
    });
    await runtime.initialize();
    await runtime.configure(configured, "correct horse battery staple");
    await vi.waitFor(() => expect(manual).toHaveLength(1));
    const requested = runtime.syncNow();
    finish();
    await requested;
    expect(manual).toEqual([false, true]);
    runtime.stop();
  });
  it("does not start a second round when Sync now is clicked during a manual round", async () => {
    const manual: boolean[] = [];
    let finish!: () => void;
    const runtime = new SyncRuntime({
      load: async () => configured, save: async () => {}, store: () => new FakeS3(),
      engine: () => ({ engine: { syncOnce: async (options) => {
        manual.push(!!options?.manual);
        if (options?.manual) await new Promise<void>((resolve) => { finish = resolve; });
        return { pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [] };
      } }, unregister: () => {} }),
    });
    await runtime.initialize();
    await runtime.configure(configured, "correct horse battery staple");
    await vi.waitFor(() => expect(manual).toEqual([false]));
    const first = runtime.syncNow();
    await vi.waitFor(() => expect(manual).toEqual([false, true]));
    const second = runtime.syncNow();
    finish();
    await Promise.all([first, second]);
    expect(manual).toEqual([false, true]);
    runtime.stop();
  });
  it("publishes the last round diagnostics through runtime status", async () => {
    const runtime = new SyncRuntime({
      load: async () => configured, save: async () => {}, store: () => new FakeS3(),
      engine: () => ({ engine: { syncOnce: async (options) => {
        const diagnostics = { wallMs: 42, retries: 2 } as NonNullable<Awaited<ReturnType<SyncRuntime["status"]>>["sync"]["diagnostics"]>;
        options?.onDiagnostics?.(diagnostics);
        return { pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [], diagnostics };
      } }, unregister: () => {} }),
    });
    await runtime.initialize();
    await runtime.configure(configured, "correct horse battery staple");
    await runtime.syncNow();
    expect(runtime.status().sync.diagnostics?.retries).toBe(2);
    runtime.stop();
  });
  it("carries engine progress through the scheduler to the runtime status", async () => {
    let finish!: () => void;
    const runtime = new SyncRuntime({
      load: async () => configured, save: async () => {}, store: () => new FakeS3(),
      engine: () => ({ engine: { syncOnce: async (options) => {
        options?.onProgress?.({ phase: "push", completed: 2, total: 5 });
        await new Promise<void>((resolve) => { finish = resolve; });
        return { pulled: 0, pushed: 5, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [] };
      } }, unregister: () => {} }),
    });
    await runtime.initialize();
    await runtime.configure(configured, "correct horse battery staple");
    const round = runtime.syncNow();
    await vi.waitFor(() => expect(runtime.status().sync.progress).toEqual({ phase: "push", completed: 2, total: 5 }));
    finish();
    await round;
    expect(runtime.status().sync.progress).toBeUndefined();
    runtime.stop();
  });
  it("keeps an active round alive when object requests complete before item progress", async () => {
    vi.useFakeTimers();
    let trackedStore!: FakeS3;
    let finish!: () => void;
    const runtime = new SyncRuntime({
      load: async () => configured, save: async () => {}, store: () => new FakeS3(),
      engine: (store) => {
        trackedStore = store as FakeS3;
        return { engine: { syncOnce: async () => {
          await new Promise<void>((resolve) => { finish = resolve; });
          return { pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [] };
        } }, unregister: () => {} };
      },
    });
    await runtime.initialize();
    await runtime.configure(configured, "correct horse battery staple");
    const round = runtime.syncNow();
    await vi.advanceTimersByTimeAsync(120_000);
    await trackedStore.getObject("sync-header");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(runtime.status().sync.phase).toBe("syncing");
    finish();
    await round;
    runtime.stop();
  });
  it("shows a recovery state when saved sync settings cannot be read", async () => {
    const runtime = new SyncRuntime({
      load: async () => { throw new Error("decrypt failed"); },
      save: async () => {},
      store: () => new FakeS3(),
      engine: () => ({ engine: { syncOnce: vi.fn() }, unregister: () => {} }),
    });
    await runtime.initialize();
    expect(runtime.status().mode).toBe("unreadable");
  });
  it("starts a new round when a config choice is made during sync", async () => {
    let finishFirst!: () => void;
    let rounds = 0;
    const report = { pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [] };
    const runtime = new SyncRuntime({
      load: async () => configured, save: async () => {}, store: () => new FakeS3(),
      engine: () => ({ engine: {
        syncOnce: async () => {
          rounds++;
          if (rounds === 1) await new Promise<void>((resolve) => { finishFirst = resolve; });
          return report;
        },
        resolveConfigConflict: async () => {},
      }, unregister: () => {} }),
    });
    await runtime.initialize();
    await runtime.configure(configured, "correct horse battery staple");
    const first = runtime.syncNow();
    await vi.waitFor(() => expect(rounds).toBe(1));
    const choice = runtime.resolveConfigConflict("7", "local");
    finishFirst();
    await Promise.all([first, choice]);
    await vi.waitFor(() => expect(rounds).toBe(2));
    runtime.stop();
  });
  it("uses a shared device name when no local alias exists", async () => {
    const runtime = new SyncRuntime({
      load: async () => configured, save: async () => {}, store: () => new FakeS3(),
      engine: () => ({ engine: { syncOnce: async () => ({
        pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [],
        devices: [{ id: "other", name: "Shared laptop" }],
      }) }, unregister: () => {} }),
    });
    await runtime.initialize();
    await runtime.configure(configured, "correct horse battery staple");
    await runtime.syncNow();
    expect(await runtime.devices()).toEqual([{ id: "other", name: "Shared laptop", current: false, lastUpload: undefined }]);
    runtime.stop();
  });
  it("creates a header on first enable, then requires a passphrase after restart", async () => {
    const s3 = new FakeS3();
    let saved = { ...configured };
    const deps = {
      load: async () => saved,
      save: async (next: SyncSettings) => { saved = next; },
      store: () => s3,
      engine: () => ({
        engine: { syncOnce: async () => ({ pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [] }) },
        unregister: () => {},
      }),
    };
    const first = new SyncRuntime(deps);
    await first.initialize();
    expect(await first.configure(configured, "correct horse battery staple")).toBe("ok");
    expect((await readSyncHeader(s3))?.version).toBe(1);
    expect(saved.enabled).toBe(true);
    expect(await first.test(saved, "")).toBe("ok");
    first.stop();
    const second = new SyncRuntime(deps);
    await second.initialize();
    expect(second.status().mode).toBe("locked");
    expect(await second.unlock("wrong")).toBe("passphrase");
    expect(await second.unlock("correct horse battery staple")).toBe("ok");
    second.stop();
  });

  it("joins a header created by another device during setup", async () => {
    const s3 = new FakeS3();
    const put = s3.putObject.bind(s3);
    let raced = false;
    s3.putObject = async (key, body, conditions, signal) => {
      if (key === "sync-header" && !raced) {
        raced = true;
        await put(key, new TextEncoder().encode(JSON.stringify((await createSyncHeader("correct horse battery staple")).header)), { ifNoneMatch: "*" });
      }
      return put(key, body, conditions, signal);
    };
    const runtime = new SyncRuntime({
      load: async () => configured, save: async () => {}, store: () => s3,
      engine: () => ({ engine: { syncOnce: vi.fn() }, unregister: () => {} }),
    });
    expect(await runtime.configure(configured, "correct horse battery staple")).toBe("ok");
    runtime.stop();
  });

  it("disables without deleting local or remote data and forgets only remote data", async () => {
    const s3 = new FakeS3(1);
    await writeSyncHeader(s3, (await createSyncHeader("correct horse battery staple")).header);
    await s3.putObject("devices/a/manifest", new Uint8Array([1]));
    await s3.putObject("unrelated-file", new Uint8Array([2]));
    let saved = { ...configured, enabled: true };
    const runtime = new SyncRuntime({
      load: async () => saved,
      save: async (next) => { saved = next; },
      store: () => s3,
      engine: () => ({ engine: { syncOnce: vi.fn() }, unregister: () => {} }),
    });
    await runtime.initialize();
    await runtime.disable();
    expect(saved.enabled).toBe(false);
    expect(saved.endpoint).toBe(configured.endpoint);
    expect(saved.bucket).toBe(configured.bucket);
    expect(saved.accessKeyId).toBe(configured.accessKeyId);
    expect(saved.secretAccessKey).toBe(configured.secretAccessKey);
    expect(await readSyncHeader(s3)).not.toBeNull();
    await runtime.forgetRemote();
    expect((await s3.listObjectsV2()).objects.map((item) => item.key)).toEqual(["unrelated-file"]);
    runtime.stop();
  });

  it("clears decrypted manifest cache when sync is disabled", async () => {
    const cached = new Map([["old bucket", '{"entries":[]}']]);
    const runtime = new SyncRuntime({
      load: async () => ({ ...configured, enabled: true }),
      save: async () => {},
      store: () => new FakeS3(),
      engine: () => ({ engine: { syncOnce: vi.fn() }, unregister: () => {} }),
      clearCache: async () => { cached.clear(); },
    });
    await runtime.initialize();
    await runtime.disable();
    expect(cached.size).toBe(0);
  });

  it("clears local sync settings only when explicitly requested", async () => {
    let saved = { ...configured, enabled: true };
    const runtime = new SyncRuntime({
      load: async () => saved,
      save: async (next) => { saved = next; },
      store: () => new FakeS3(),
      engine: () => ({ engine: { syncOnce: vi.fn() }, unregister: () => {} }),
    });
    await runtime.initialize();
    await runtime.disable(true);
    expect(saved.enabled).toBe(false);
    expect(saved.endpoint).toBe("");
    expect(saved.bucket).toBe("");
    expect(saved.accessKeyId).toBe("");
    expect(saved.secretAccessKey).toBe("");
  });

  it("skips a locked session until unlock and claims the automatic prompt once", async () => {
    const runtime = new SyncRuntime({
      load: async () => ({ ...configured, enabled: true }),
      save: async () => {},
      store: () => new FakeS3(),
      engine: () => ({ engine: { syncOnce: vi.fn() }, unregister: () => {} }),
    });
    await runtime.initialize();
    expect(runtime.claimLockedPrompt()).toBe(true);
    expect(runtime.claimLockedPrompt()).toBe(false);
    runtime.skip();
    expect(runtime.status()).toMatchObject({ mode: "locked", skipped: true });
    expect(runtime.claimLockedPrompt()).toBe(false);
    await runtime.initialize();
    expect(runtime.status()).toMatchObject({ mode: "locked", skipped: true });
    runtime.stop();
  });

  it("stops this device from uploading before forgetting remote objects", async () => {
    const s3 = new FakeS3();
    await writeSyncHeader(s3, (await createSyncHeader("correct horse battery staple")).header);
    await s3.putObject("devices/a/manifest", new Uint8Array([1]));
    let saved = { ...configured, enabled: true };
    const enabledDuringDelete: boolean[] = [];
    const deleteObject = s3.deleteObject.bind(s3);
    s3.deleteObject = async (key, signal) => {
      enabledDuringDelete.push(saved.enabled);
      await deleteObject(key, signal);
    };
    const runtime = new SyncRuntime({
      load: async () => saved,
      save: async (next) => { saved = next; },
      store: () => s3,
      engine: () => ({ engine: { syncOnce: vi.fn() }, unregister: () => {} }),
    });
    await runtime.initialize();
    await runtime.unlock("correct horse battery staple");
    await runtime.forgetRemote();
    expect(enabledDuringDelete).toEqual([false, false]);
  });

  it("waits for an aborted round to finish before deleting remote data", async () => {
    const s3 = new FakeS3();
    await writeSyncHeader(s3, (await createSyncHeader("correct horse battery staple")).header);
    await s3.putObject("devices/a/manifest", new Uint8Array([1]));
    let finished = false;
    const deleteObject = s3.deleteObject.bind(s3);
    s3.deleteObject = async (key, signal) => {
      expect(finished).toBe(true);
      await deleteObject(key, signal);
    };
    const runtime = new SyncRuntime({
      load: async () => ({ ...configured, enabled: true }), save: async () => {},
      store: () => s3,
      engine: () => ({ engine: { syncOnce: async ({ signal } = {}) => new Promise((resolve) => {
        signal?.addEventListener("abort", () => setTimeout(() => {
          finished = true;
          resolve({ pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [] });
        }, 10));
      }) }, unregister: () => {} }),
    });
    await runtime.initialize();
    await runtime.unlock("correct horse battery staple");
    const running = runtime.syncNow();
    await runtime.forgetRemote();
    await running;
  });

  it("keeps remote objects when an aborted round has not settled", async () => {
    const s3 = new FakeS3();
    await writeSyncHeader(s3, (await createSyncHeader("correct horse battery staple")).header);
    await s3.putObject("devices/a/manifest", new Uint8Array([1]));
    let saved = { ...configured, enabled: true };
    let unregistered = 0;
    let finish!: (report: { pulled: number; pushed: number; tombstonesApplied: number; configChanges: number; conflicts: string[]; errors: string[] }) => void;
    const runtime = new SyncRuntime({
      load: async () => saved,
      save: async (next) => { saved = next; },
      store: () => s3,
      engine: () => ({ engine: { syncOnce: async () => new Promise((resolve) => { finish = resolve; }) }, unregister: () => { unregistered++; } }),
    });
    await runtime.initialize();
    await runtime.unlock("correct horse battery staple");
    vi.useFakeTimers();
    const running = runtime.syncNow();
    const forgetting = expect(runtime.forgetRemote()).rejects.toThrow("Sync round has not stopped");
    await vi.advanceTimersByTimeAsync(5_000);
    await forgetting;
    expect((await s3.listObjectsV2({ prefix: "devices/" })).objects).toHaveLength(1);
    expect(saved.enabled).toBe(false);
    const retry = expect(runtime.forgetRemote()).rejects.toThrow("Sync round has not stopped");
    await vi.advanceTimersByTimeAsync(5_000);
    await retry;
    expect((await s3.listObjectsV2({ prefix: "devices/" })).objects).toHaveLength(1);
    expect(unregistered).toBe(0);
    finish({ pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [] });
    await running;
    await runtime.forgetRemote();
    expect(unregistered).toBe(1);
    expect((await s3.listObjectsV2({ prefix: "devices/" })).objects).toHaveLength(0);
  });

  it("does not enable a second engine while the old round ignores abort", async () => {
    const s3 = new FakeS3();
    await writeSyncHeader(s3, (await createSyncHeader("correct horse battery staple")).header);
    let saved = { ...configured, enabled: true };
    let finish!: (report: { pulled: number; pushed: number; tombstonesApplied: number; configChanges: number; conflicts: string[]; errors: string[] }) => void;
    let engines = 0;
    const runtime = new SyncRuntime({
      load: async () => saved,
      save: async (next) => { saved = next; },
      store: () => s3,
      engine: () => {
        engines++;
        return { engine: { syncOnce: async () => new Promise((resolve) => { finish = resolve; }) }, unregister: () => {} };
      },
    });
    await runtime.initialize();
    await runtime.unlock("correct horse battery staple");
    const running = runtime.syncNow();
    const other = { ...configured, bucket: "other" };
    expect(await runtime.configure(other, "correct horse battery staple")).toBe("timeout");
    expect(engines).toBe(1);
    expect(saved.bucket).toBe(configured.bucket);
    expect(runtime.status().sync).toMatchObject({ phase: "error", error: "timeout" });
    finish({ pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [] });
    await running;
    expect(await runtime.configure(other, "correct horse battery staple")).toBe("ok");
    expect(engines).toBe(2);
    runtime.stop();
  }, 15_000);

  it("resets publication state when the bucket changes and after remote data is forgotten", async () => {
    const first = new FakeS3();
    const second = new FakeS3();
    let saved = { ...configured };
    const resetState = vi.fn(async () => {});
    const runtime = new SyncRuntime({
      load: async () => saved,
      save: async (next) => { saved = next; },
      store: (settings) => settings.bucket === "other" ? second : first,
      engine: () => ({ engine: { syncOnce: async () =>
        ({ pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [] }) },
        unregister: () => {} }),
      resetState,
    });
    await runtime.initialize();
    await runtime.configure(configured, "correct horse battery staple");
    resetState.mockClear();
    expect(await runtime.configure({ ...configured, bucket: "other" }, "")).toBe("ok");
    expect(resetState).toHaveBeenCalledTimes(1);
    await runtime.forgetRemote();
    expect(resetState).toHaveBeenCalledTimes(2);
  });

  it("reports invalid saved settings as a configuration error on unlock", async () => {
    const runtime = new SyncRuntime({
      load: async () => ({ ...configured, enabled: true, endpoint: "http://remote.example.test" }),
      save: async () => {},
      store: (settings) => {
        if (settings.endpoint.startsWith("http://")) throw new Error("Invalid S3 configuration");
        return new FakeS3();
      },
      engine: () => ({ engine: { syncOnce: vi.fn() }, unregister: () => {} }),
    });
    await runtime.initialize();
    expect(await runtime.unlock("correct horse battery staple")).toBe("configuration");
  });

  it("uses the last engine report for the device list without listing the bucket again", async () => {
    const id = crypto.randomUUID();
    const s3 = new FakeS3();
    await writeSyncHeader(s3, (await createSyncHeader("correct horse battery staple")).header);
    const list = vi.spyOn(s3, "listObjectsV2");
    const runtime = new SyncRuntime({
      load: async () => ({ ...configured, enabled: true }), save: async () => {}, store: () => s3,
      engine: () => ({ engine: { syncOnce: async () => ({
        pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [],
        devices: [{ id, lastUpload: "2026-10-17T00:00:00.000Z" }],
      }) }, unregister: () => {} }),
      deviceId: async () => id,
    });
    await runtime.initialize();
    await runtime.unlock("correct horse battery staple");
    await runtime.syncNow();
    const devices = await runtime.devices();
    expect(devices).toEqual([{ id, name: id.slice(0, 8), current: true, lastUpload: "2026-10-17T00:00:00.000Z" }]);
    expect(list).not.toHaveBeenCalled();
    runtime.stop();
  });

  it("keeps the device list after a round fails by throwing and clears it on disable", async () => {
    const s3 = new FakeS3();
    await writeSyncHeader(s3, (await createSyncHeader("correct horse battery staple")).header);
    let offline = false;
    const runtime = new SyncRuntime({
      load: async () => ({ ...configured, enabled: true }), save: async () => {}, store: () => s3,
      engine: () => ({ engine: { syncOnce: async () => {
        if (offline) throw new Error("offline");
        return { ...emptyReport, devices: [{ id: "other", name: "Shared laptop" }] };
      } }, unregister: () => {} }),
    });
    await runtime.initialize();
    await runtime.unlock("correct horse battery staple");
    await runtime.syncNow();
    const devices = [{ id: "other", name: "Shared laptop", current: false, lastUpload: undefined }];
    expect(await runtime.devices()).toEqual(devices);
    offline = true;
    await runtime.syncNow();
    expect(runtime.status().sync).toMatchObject({ phase: "error", error: "network" });
    expect(runtime.status().sync.report).toBeUndefined();
    expect(await runtime.devices()).toEqual(devices);
    await runtime.disable();
    expect(await runtime.devices()).toEqual([]);
  });

  it("finishes the old bucket's round before clearing publication state", async () => {
    const first = new FakeS3();
    const second = new FakeS3();
    let saved: SyncSettings = { ...defaultSyncSettings };
    let finished = false;
    let resetCount = 0;
    const runtime = new SyncRuntime({
      load: async () => saved,
      save: async (next) => { saved = next; },
      store: (settings) => settings.bucket === "other" ? second : first,
      engine: () => ({ engine: { syncOnce: async ({ signal } = {}) =>
        new Promise((resolve) => signal?.addEventListener("abort", () => setTimeout(() => {
          finished = true;
          resolve({ pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [] });
        }, 10))) }, unregister: () => {} }),
      resetState: async () => {
        if (resetCount++ > 0) expect(finished).toBe(true);
      },
    });
    await runtime.initialize();
    await runtime.configure(configured, "correct horse battery staple");
    const running = runtime.syncNow();
    expect(await runtime.configure({ ...configured, bucket: "other" }, "")).toBe("ok");
    await running;
    runtime.stop();
  });

  it("persists the retry backoff so a restart waits instead of starting a new burst", async () => {
    vi.useFakeTimers();
    const s3 = new FakeS3();
    await writeSyncHeader(s3, (await createSyncHeader("correct horse battery staple")).header);
    let saved: SyncSettings = { ...configured, enabled: true };
    let rounds = 0;
    let offline = true;
    const deps = {
      load: async () => saved,
      save: async (next: SyncSettings) => { saved = next; },
      store: () => s3,
      engine: () => ({ engine: { syncOnce: async () => {
        rounds++;
        if (offline) throw new Error("offline");
        return { pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [] };
      } }, unregister: () => {} }),
    };
    const first = new SyncRuntime(deps);
    await first.initialize();
    await first.unlock("correct horse battery staple");
    await vi.advanceTimersByTimeAsync(400);
    expect(rounds).toBe(1);
    expect(saved.retry).toMatchObject({ failures: 1, error: "network" });
    expect(saved.secretAccessKey).toBe(configured.secretAccessKey);
    const nextRetryAt = saved.retry!.nextRetryAt!;
    expect(nextRetryAt - Date.now()).toBeGreaterThanOrEqual(4_000);
    expect(nextRetryAt - Date.now()).toBeLessThanOrEqual(6_000);
    first.stop();

    const second = new SyncRuntime(deps);
    await second.initialize();
    await second.unlock("correct horse battery staple");
    expect(second.status().sync).toMatchObject({ phase: "error", error: "network", failures: 1, nextRetryAt });
    second.trigger("refresh");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(rounds).toBe(1);
    offline = false;
    await vi.advanceTimersByTimeAsync(3_500);
    expect(rounds).toBe(2);
    expect(second.status().sync.phase).toBe("idle");
    expect(saved.retry).toBeUndefined();
    second.stop();
  });

  it("clears a saved retry state when sync settings are saved again", async () => {
    vi.useFakeTimers();
    const s3 = new FakeS3();
    let saved: SyncSettings = {
      ...configured, enabled: true,
      retry: { failures: 5, lastFailureAt: Date.now(), stopped: true, error: "network" },
    };
    const syncOnce = vi.fn(async () => ({ pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [] }));
    const runtime = new SyncRuntime({
      load: async () => saved, save: async (next) => { saved = next; }, store: () => s3,
      engine: () => ({ engine: { syncOnce }, unregister: () => {} }),
    });
    await runtime.initialize();
    expect(await runtime.configure({ ...saved }, "correct horse battery staple")).toBe("ok");
    expect(saved.retry).toBeUndefined();
    await vi.advanceTimersByTimeAsync(400);
    expect(syncOnce).toHaveBeenCalledTimes(1);
    runtime.stop();
  });

  it("publishes disabled and idle when sync is disabled during a running round", async () => {
    const s3 = new FakeS3();
    await writeSyncHeader(s3, (await createSyncHeader("correct horse battery staple")).header);
    const runtime = new SyncRuntime({
      load: async () => ({ ...configured, enabled: true }), save: async () => {}, store: () => s3,
      engine: () => ({ engine: { syncOnce: abortable().syncOnce }, unregister: () => {} }),
    });
    await runtime.initialize();
    await runtime.unlock("correct horse battery staple");
    const running = runtime.syncNow();
    expect(runtime.status().sync.phase).toBe("syncing");
    expect(await runtime.disable()).toBe(true);
    await running;
    expect(runtime.status()).toEqual({ mode: "disabled", sync: { phase: "idle" }, skipped: false });
  });

  it("Sync now restarts sync with the previous settings after a save timed out", async () => {
    vi.useFakeTimers();
    const s3 = new FakeS3();
    await writeSyncHeader(s3, (await createSyncHeader("correct horse battery staple")).header);
    let saved = { ...configured, enabled: true };
    let engines = 0;
    const round = hanging();
    const runtime = new SyncRuntime({
      load: async () => saved, save: async (next) => { saved = next; }, store: () => s3,
      engine: () => {
        engines++;
        return { engine: { syncOnce: round.syncOnce }, unregister: () => {} };
      },
    });
    await runtime.initialize();
    await runtime.unlock("correct horse battery staple");
    const running = runtime.syncNow();
    expect(await afterStopGrace(runtime.configure({ ...configured, bucket: "other" }, "correct horse battery staple"))).toBe("timeout");
    expect(runtime.status()).toMatchObject({ mode: "ready", sync: { phase: "error", error: "timeout", retryStopped: true } });
    expect(runtime.status().sync.nextRetryAt).toBeUndefined();
    round.finish();
    await running;
    await runtime.syncNow();
    expect(round.rounds()).toBe(2);
    expect(engines).toBe(1);
    expect(saved.bucket).toBe(configured.bucket);
    expect(runtime.status()).toMatchObject({ mode: "ready", sync: { phase: "idle" } });
    runtime.stop();
  });

  it("a failed settings write after stopping the round ends in an error state, not syncing", async () => {
    let saves = 0;
    const round = abortable();
    const runtime = new SyncRuntime({
      load: async () => configured,
      save: async () => { if (++saves > 1) throw new Error("disk full"); },
      store: () => new FakeS3(),
      engine: () => ({ engine: { syncOnce: round.syncOnce }, unregister: () => {} }),
    });
    await runtime.initialize();
    expect(await runtime.configure(configured, "correct horse battery staple")).toBe("ok");
    const running = runtime.syncNow();
    expect(runtime.status().sync.phase).toBe("syncing");
    expect(await runtime.configure({ ...configured, categories: { ...configured.categories, history: false } }, "")).toBe("network");
    await running;
    expect(runtime.status()).toMatchObject({ mode: "ready", sync: { phase: "error", error: "network", retryStopped: true } });
    await runtime.syncNow();
    expect(round.rounds()).toBe(2);
    expect(runtime.status().sync.phase).toBe("idle");
    runtime.stop();
  });

  it("a timed-out save while sync is disabled stays disabled", async () => {
    vi.useFakeTimers();
    const s3 = new FakeS3();
    await writeSyncHeader(s3, (await createSyncHeader("correct horse battery staple")).header);
    let saved = { ...configured, enabled: true };
    const round = hanging();
    const runtime = new SyncRuntime({
      load: async () => saved, save: async (next) => { saved = next; }, store: () => s3,
      engine: () => ({ engine: { syncOnce: round.syncOnce }, unregister: () => {} }),
    });
    await runtime.initialize();
    await runtime.unlock("correct horse battery staple");
    const running = runtime.syncNow();
    expect(await afterStopGrace(runtime.disable())).toBe(false);
    expect(runtime.status().mode).toBe("disabled");
    expect(await afterStopGrace(runtime.configure(configured, "correct horse battery staple"))).toBe("timeout");
    expect(runtime.status()).toEqual({ mode: "disabled", sync: { phase: "idle" }, skipped: false });
    expect(saved.enabled).toBe(false);
    round.finish();
    await running;
  });

  it("Sync now does not throw when sync is disabled during the round", async () => {
    vi.useFakeTimers();
    const s3 = new FakeS3();
    await writeSyncHeader(s3, (await createSyncHeader("correct horse battery staple")).header);
    const manual: Array<boolean | undefined> = [];
    const round = abortable();
    const runtime = new SyncRuntime({
      load: async () => ({ ...configured, enabled: true }), save: async () => {}, store: () => s3,
      engine: () => ({ engine: { syncOnce: (options) => {
        manual.push(options?.manual);
        return round.syncOnce(options);
      } }, unregister: () => {} }),
    });
    await runtime.initialize();
    await runtime.unlock("correct horse battery staple");
    await vi.advanceTimersByTimeAsync(400);
    expect(manual).toEqual([false]);
    const joined = expect(runtime.syncNow()).resolves.toBeUndefined();
    await runtime.disable();
    await joined;
    // The press that never ran must not mark the next automatic round as manual.
    expect(await runtime.configure(configured, "correct horse battery staple")).toBe("ok");
    await vi.advanceTimersByTimeAsync(400);
    expect(manual).toEqual([false, false]);
    runtime.stop();
  });

  it("Sync now does not throw when the runtime stops during the round", async () => {
    vi.useFakeTimers();
    const s3 = new FakeS3();
    await writeSyncHeader(s3, (await createSyncHeader("correct horse battery staple")).header);
    const round = abortable();
    const runtime = new SyncRuntime({
      load: async () => ({ ...configured, enabled: true }), save: async () => {}, store: () => s3,
      engine: () => ({ engine: { syncOnce: round.syncOnce }, unregister: () => {} }),
    });
    await runtime.initialize();
    await runtime.unlock("correct horse battery staple");
    await vi.advanceTimersByTimeAsync(400);
    expect(round.rounds()).toBe(1);
    const joined = expect(runtime.syncNow()).resolves.toBeUndefined();
    runtime.stop();
    await joined;
  });
});

const emptyReport = { pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [] };
type Round = { signal?: AbortSignal };

// First round ends when its signal aborts; later rounds finish at once.
function abortable() {
  let rounds = 0;
  return {
    rounds: () => rounds,
    syncOnce: async ({ signal }: Round = {}) => {
      if (++rounds === 1) await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve()));
      return emptyReport;
    },
  };
}

// First round ignores abort until finish(); later rounds finish at once.
function hanging() {
  let rounds = 0;
  let finish!: () => void;
  const held = new Promise<void>((resolve) => { finish = resolve; });
  return {
    rounds: () => rounds,
    finish,
    syncOnce: async (_options: Round = {}) => {
      if (++rounds === 1) await held;
      return emptyReport;
    },
  };
}

// The 5 s stop grace starts only after async key work, so advance until the call returns.
async function afterStopGrace<T>(call: Promise<T>): Promise<T> {
  let done = false;
  void call.then(() => { done = true; }, () => { done = true; });
  while (!done) await vi.advanceTimersByTimeAsync(SYNC_STOP_GRACE_MS);
  return call;
}
