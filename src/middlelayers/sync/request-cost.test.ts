// Adapted audit harness: counts S3 requests made by the real
// SyncRuntime -> SyncScheduler -> SyncEngine -> S3Client stack over simulated time.
// The fake fetch serves every HTTP request from the existing FakeS3, so S3Client's
// own retries (4 attempts on 429/5xx, none on conditional PUT 5xx) are counted too.
import { describe, expect, it, vi } from "vitest";
import { fetch } from "@tauri-apps/plugin-http";
import { createSyncHeader, decryptObject, encryptObject, objectName, unlockSyncHeader, type SyncHeader } from "./crypto";
import { FakeS3, S3Error, writeSyncHeader, type S3Store, type StoredObject, type NotModifiedObject } from "./object-store";
import { SyncEngine, type Snapshot, type SyncOptions, type SyncReport, type SyncRepository, type SyncSession, type SyncState } from "./engine";
import { SyncRuntime } from "./runtime";
import { createSyncStore, defaultSyncSettings, type SyncRetryState, type SyncSettings } from "./settings";

vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn() }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "audit" }));
vi.setConfig({ testTimeout: 1_800_000 });

const PASS = "audit passphrase long enough";
const HOUR = 60 * 60_000;

// ---- MemoryRepository: copied verbatim from engine.test.ts (not exported there) ----
class MemoryRepository implements SyncRepository {
  state: SyncState = {};
  manifestCache = new Map<string, { etag: string; manifest: unknown; lastModified?: string }>();
  async loadManifestCache(owner: string) { return this.manifestCache.get(owner) ?? null; }
  async saveManifestCache(owner: string, _salt: string, etag: string, manifest: unknown, lastModified?: string) {
    this.manifestCache.set(owner, { etag, manifest: structuredClone(manifest), lastModified });
  }
  async clearManifestCache(owner?: string) {
    if (owner) this.manifestCache.delete(owner);
    else this.manifestCache.clear();
  }
  snapshots = new Map<string, Snapshot>();
  config = new Map<string, string>();
  sessions = new Map<string, SyncSession>();
  unreadableSessions = new Set<string>();
  importFailure?: (value: Snapshot) => Error | undefined;

  async loadState() { return structuredClone(this.state); }
  async saveState(state: SyncState) { this.state = structuredClone(state); }
  async listSnapshotIds() { return [...this.snapshots.keys()]; }
  async readSnapshot(id: string) { return structuredClone(this.snapshots.get(id)!); }
  async importSnapshot(value: Snapshot) {
    const failure = this.importFailure?.(value); // audit hook: deterministic import failure
    if (failure) throw failure;
    if (this.snapshots.has(value.uuid)) return false;
    this.snapshots.set(value.uuid, structuredClone(value));
    return true;
  }
  async replaceSnapshot(value: Snapshot) { this.snapshots.set(value.uuid, structuredClone(value)); }
  async deleteSnapshot(id: string) { this.snapshots.delete(id); }
  async listConfig() { return Object.fromEntries(this.config); }
  async writeConfig(id: string, value: string | null) {
    if (value === null) this.config.delete(id);
    else this.config.set(id, value);
  }
  async listSessions() { return [...this.sessions.values()].map((v) => structuredClone(v)); }
  async listSessionIds() { return [...this.sessions.keys(), ...this.unreadableSessions]; }
  async writeSession(value: SyncSession) { this.sessions.set(value.id, structuredClone(value)); }
  async deleteSession(id: string) { this.sessions.delete(id); }
  takeReadErrors() { return { configIds: [] as string[], sessionIds: [] as string[] }; }
  dataChanged() {}
}

// Same fixture shape as engine.test.ts `snapshot()`.
const snapshot = (uuid: string, amount = 1, pad = 0): Snapshot => ({
  uuid,
  assets: [{ id: 1, uuid, createdAt: "2026-01-01T00:00:00Z", asset_type: "crypto", wallet: "", symbol: "BTC", amount, value: amount, price: 1, ...(pad ? { note: "x".repeat(pad) } : {}) }],
  prices: [{ id: 1, uuid, assetID: 1, symbol: "BTC", price: 1, assetCreatedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" }],
  transactions: [{ id: 1, uuid, assetID: 1, asset_type: "crypto", wallet: "", symbol: "BTC", amount, price: 1, txnType: "buy", txnCreatedAt: "2026-01-01T00:00:00Z", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" }],
});

// ---- async-quiescence tracking (needed because WebCrypto is not a fake timer) ----
let activity = 0;
let cryptoInflight = 0;
{
  const subtle = globalThis.crypto.subtle as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const name of ["digest", "encrypt", "decrypt", "sign", "verify", "importKey", "exportKey", "deriveKey", "deriveBits", "generateKey"]) {
    const original = subtle[name];
    if (typeof original !== "function") continue;
    Object.defineProperty(subtle, name, {
      configurable: true, writable: true,
      value: (...args: unknown[]) => {
        cryptoInflight++; activity++;
        return original.apply(subtle, args).finally(() => { cryptoInflight--; activity++; });
      },
    });
  }
}

type Verb = "GET" | "PUT" | "HEAD" | "DELETE" | "LIST";
const zero = (): Record<Verb, number> => ({ GET: 0, PUT: 0, HEAD: 0, DELETE: 0, LIST: 0 });
const total = (counts: Record<Verb, number>) => Object.values(counts).reduce((a, b) => a + b, 0);
class Meter {
  store = zero();          // logical S3Store calls made by runtime + engine
  http = zero();           // HTTP attempts reaching the fake S3 endpoint (includes S3Client retries)
  httpStatus: Record<string, number> = {};
  bytesIn = 0; bytesOut = 0;
  storeInflight = 0; retryWaiting = 0;
  keyHits = new Map<string, number>();
}
let meter = new Meter();

// ---- fake S3 HTTP endpoint backed by FakeS3 ----
let bucket = new FakeS3();
let fault: ((verb: Verb, key: string, headers: Record<string, string>) => number | undefined) | undefined;
const retryAttempts = new Map<string, number>();
const waitingRetry = new Set<string>();

async function serveReal(verb: Verb, key: string, url: URL, headers: Record<string, string>, body?: Uint8Array): Promise<Response> {
  try {
    if (verb === "LIST") {
      const page = await bucket.listObjectsV2({
        prefix: url.searchParams.get("prefix") ?? undefined,
        delimiter: url.searchParams.get("delimiter") ?? undefined,
        continuationToken: url.searchParams.get("continuation-token") ?? undefined,
      });
      const xml = `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>${page.nextContinuationToken ? "true" : "false"}</IsTruncated>` +
        (page.nextContinuationToken ? `<NextContinuationToken>${page.nextContinuationToken}</NextContinuationToken>` : "") +
        page.objects.map((o) => `<Contents><Key>${o.key}</Key><ETag>${o.etag}</ETag><Size>${o.size}</Size></Contents>`).join("") +
        (page.commonPrefixes ?? []).map((p) => `<CommonPrefixes><Prefix>${p}</Prefix></CommonPrefixes>`).join("") +
        "</ListBucketResult>";
      meter.bytesIn += xml.length;
      return new Response(xml, { status: 200, headers: { "content-length": String(xml.length) } });
    }
    if (verb === "GET") {
      const inm = headers["if-none-match"];
      const object: StoredObject | NotModifiedObject | null = inm === undefined ? await bucket.getObject(key) : await bucket.getObject(key, undefined, inm);
      if (!object) return new Response(null, { status: 404 });
      const meta: Record<string, string> = { etag: object.etag, ...(object.lastModified ? { "last-modified": object.lastModified } : {}) };
      if ("notModified" in object) return new Response(null, { status: 304, headers: meta });
      meter.bytesIn += object.body.length;
      return new Response(object.body, { status: 200, headers: { ...meta, "content-length": String(object.body.length) } });
    }
    if (verb === "HEAD") {
      const object = await bucket.headObject(key);
      return object ? new Response(null, { status: 200, headers: { etag: object.etag, "content-length": String(object.size) } }) : new Response(null, { status: 404 });
    }
    if (verb === "PUT") {
      const conditions = {
        ...(headers["if-match"] !== undefined ? { ifMatch: headers["if-match"] } : {}),
        ...(headers["if-none-match"] === "*" ? { ifNoneMatch: "*" as const } : {}),
      };
      const result = await bucket.putObject(key, body!, conditions);
      return new Response(null, { status: 200, headers: { etag: result.etag } });
    }
    await bucket.deleteObject(key);
    return new Response(null, { status: 204 });
  } catch (error) {
    if (error instanceof S3Error) return new Response(null, { status: error.status });
    throw error;
  }
}

vi.mocked(fetch).mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
  activity++;
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const headers = (init?.headers ?? {}) as Record<string, string>;
  const verb: Verb = method === "GET" && url.searchParams.get("list-type") === "2" ? "LIST" : method as Verb;
  const key = decodeURIComponent(url.pathname.replace(/^\/track3\/?/, ""));
  const id = `${verb} ${key} ${url.search}`;
  if (waitingRetry.delete(id)) meter.retryWaiting--;
  meter.http[verb]++;
  meter.keyHits.set(`${verb} ${key}`, (meter.keyHits.get(`${verb} ${key}`) ?? 0) + 1);
  const body = method === "PUT" ? new Uint8Array(init!.body as Uint8Array) : undefined;
  if (body) meter.bytesOut += body.length;
  const injected = fault?.(verb, key, headers);
  const response = injected ? new Response("injected", { status: injected }) : await serveReal(verb, key, url, headers, body);
  meter.httpStatus[`${verb} ${response.status}`] = (meter.httpStatus[`${verb} ${response.status}`] ?? 0) + 1;
  // Mirror S3Client.request's retry rule so the driver knows the call is parked on a (fake) retry timer.
  const conditional = method === "PUT" && (headers["if-match"] !== undefined || headers["if-none-match"] !== undefined);
  const retryable = (response.status === 429 || response.status >= 500) && !(response.status >= 500 && conditional);
  const attempt = retryAttempts.get(id) ?? 0;
  if (retryable && attempt < 3) {
    retryAttempts.set(id, attempt + 1);
    waitingRetry.add(id);
    meter.retryWaiting++;
  } else retryAttempts.delete(id);
  activity++;
  return response;
}) as typeof fetch);

function countingStore(inner: S3Store): S3Store {
  const track = <T,>(verb: Verb, work: () => Promise<T>): Promise<T> => {
    meter.store[verb]++; meter.storeInflight++; activity++;
    return work().finally(() => { meter.storeInflight--; activity++; });
  };
  function getObject(key: string, signal?: AbortSignal): Promise<StoredObject | null>;
  function getObject(key: string, signal: AbortSignal | undefined, ifNoneMatch: string): Promise<StoredObject | NotModifiedObject | null>;
  function getObject(key: string, signal?: AbortSignal, ifNoneMatch?: string): Promise<StoredObject | NotModifiedObject | null> {
    return track("GET", () => ifNoneMatch === undefined ? inner.getObject(key, signal) : inner.getObject(key, signal, ifNoneMatch));
  }
  return {
    putObject: (key, body, conditions, signal) => track("PUT", () => inner.putObject(key, body, conditions, signal)),
    getObject,
    headObject: (key, signal) => track("HEAD", () => inner.headObject(key, signal)),
    deleteObject: (key, signal) => track("DELETE", () => inner.deleteObject(key, signal)),
    listObjectsV2: (options) => track("LIST", () => inner.listObjectsV2(options)),
    observeRetries: (listener) => inner.observeRetries?.(listener) ?? (() => {}),
  };
}

// ---- world: devices seeded directly on FakeS3 (uncounted), then one measured runtime over HTTP ----
type World = {
  header: SyncHeader; key: Uint8Array; repos: MemoryRepository[]; engines: SyncEngine[];
  measured: MemoryRepository; own: string;
};

async function world(devices: number, snapshots: number): Promise<World> {
  bucket = new FakeS3();
  fault = undefined;
  const { header } = await createSyncHeader(PASS);
  await writeSyncHeader(bucket, header);
  const key = await unlockSyncHeader(header, PASS);
  const repos = Array.from({ length: devices }, () => new MemoryRepository());
  for (let i = 0; i < snapshots; i++) {
    const id = crypto.randomUUID();
    repos[i % devices].snapshots.set(id, snapshot(id, i + 1));
  }
  const engines = repos.map((repo) => {
    const engine = new SyncEngine(bucket, repo, PASS);
    engine.primeKey(header, key);
    return engine;
  });
  for (let pass = 0; pass < 2; pass++) for (const engine of engines) {
    const report = await engine.syncOnce({ manual: true });
    expect(report.errors).toEqual([]);
  }
  return { header, key, repos, engines, measured: repos[0], own: repos[0].state.deviceId! };
}

// Same technique as engine.test.ts `addRemoteEntries`: write an object and append it to an owner's manifest.
async function addRemoteSnapshot(w: World, owner: string, value: Snapshot): Promise<string> {
  const manifestPath = `devices/${owner}/manifest`;
  const stored = (await bucket.getObject(manifestPath))!;
  const manifest = JSON.parse(new TextDecoder().decode(await decryptObject(w.key, manifestPath, JSON.parse(new TextDecoder().decode(stored.body)))));
  const objectPath = await ownSnapshotPath(w, owner, value.uuid);
  const body = new TextEncoder().encode(JSON.stringify(await encryptObject(w.key, objectPath, new TextEncoder().encode(JSON.stringify(value)))));
  await bucket.putObject(objectPath, body);
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", body)), (b) => b.toString(16).padStart(2, "0")).join("");
  manifest.entries.push({ kind: "snapshot", id: value.uuid, version: "1", bytes: body.length, sha256 });
  await bucket.putObject(manifestPath, new TextEncoder().encode(JSON.stringify(await encryptObject(w.key, manifestPath, new TextEncoder().encode(JSON.stringify(manifest))))));
  return objectPath;
}

const ownSnapshotPath = async (w: World, owner: string, id: string) =>
  `devices/${owner}/snapshot/${(await objectName(w.key, `snapshot/${owner}/${id}/1`)).split("/")[1]}`;

// ---- measured runtime ----
type RoundRecord = { t: number; manual: boolean; http: number; store: number; bytesIn: number; pulled: number; pushed: number; skipped: number; errors: string[] };
type StatusRecord = { t: number; phase: string; failures?: number; nextRetryInS?: number; retryStopped?: boolean; partial?: boolean; error?: string };
let runtime!: SyncRuntime;
let rounds: RoundRecord[] = [];
let statuses: StatusRecord[] = [];
let savedRetry: SyncRetryState | undefined;
let t0 = 0;

const settings: SyncSettings = {
  ...defaultSyncSettings, enabled: true, endpoint: "https://s3.audit.test", region: "us-east-1", bucket: "track3",
  accessKeyId: "AKIDAUDITFAKE", secretAccessKey: "audit-fake-secret", pathStyle: true,
};

async function startRuntime(w: World, retry?: SyncRetryState): Promise<string> {
  rounds = []; statuses = [];
  let prevPhase = "idle";
  runtime = new SyncRuntime({
    load: async () => ({ ...structuredClone(settings), ...(retry ? { retry } : {}) }),
    save: async (next) => { savedRetry = next.retry; },
    store: (s) => countingStore(createSyncStore(s)),
    engine: (store, passphrase, storeIdentity, rootKey) => {
      const engine = new SyncEngine(store, w.measured, passphrase, { storeIdentity, rootKey });
      const sync = engine.syncOnce.bind(engine);
      engine.syncOnce = async (options: SyncOptions = {}) => {
        const before = { http: total(meter.http), store: total(meter.store), bytesIn: meter.bytesIn };
        const record: RoundRecord = { t: (Date.now() - t0) / 1000, manual: !!options.manual, http: 0, store: 0, bytesIn: 0, pulled: 0, pushed: 0, skipped: 0, errors: [] };
        rounds.push(record);
        const finish = (report?: SyncReport, error?: unknown) => {
          record.http = total(meter.http) - before.http;
          record.store = total(meter.store) - before.store;
          record.bytesIn = meter.bytesIn - before.bytesIn;
          if (report) Object.assign(record, { pulled: report.pulled, pushed: report.pushed, skipped: report.skipped ?? 0, errors: [...new Set(report.errors)] });
          if (error) record.errors = [`thrown: ${(error as Error).message}`];
        };
        try { const report = await sync(options); finish(report); return report; }
        catch (error) { finish(undefined, error); throw error; }
      };
      return { engine, unregister: () => engine.dispose() };
    },
    deviceId: async () => w.measured.state.deviceId,
  });
  runtime.subscribe(() => {
    const s = runtime.status().sync;
    if (prevPhase === "syncing" && s.phase !== "syncing") statuses.push({
      t: Math.round((Date.now() - t0) / 100) / 10, phase: s.phase,
      ...(s.failures !== undefined ? { failures: s.failures } : {}),
      ...(s.nextRetryAt ? { nextRetryInS: Math.round((s.nextRetryAt - Date.now()) / 100) / 10 } : {}),
      ...(s.retryStopped ? { retryStopped: true } : {}), ...(s.partial ? { partial: true } : {}), ...(s.error ? { error: s.error } : {}),
    });
    prevPhase = s.phase;
  });
  await runtime.initialize();
  return runtime.unlock(PASS);
}

// Waits until every in-flight chain is parked on a fake timer (or done).
async function settle(): Promise<void> {
  let quiet = 0;
  let last = -1;
  for (let spins = 0; ; spins++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const busy = cryptoInflight > 0 || meter.storeInflight - meter.retryWaiting > 0;
    if (!busy && activity === last) { if (++quiet >= 3) return; } else quiet = 0;
    last = activity;
    if (spins > 5_000_000) throw new Error("settle did not converge");
  }
}

type Trigger = { kind: "refresh" | "focus"; every: number; offset: number; before?: () => Promise<void> };
const STANDARD = (before?: () => Promise<void>, focusBefore = before): Trigger[] => [
  { kind: "refresh", every: 30_000, offset: 30_000, before },
  { kind: "focus", every: 60_000, offset: 15_000, before: focusBefore },
];

async function runFor(ms: number, triggers: Trigger[]): Promise<void> {
  const end = Date.now() + ms;
  const due: Trigger[] = [];
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  for (const trigger of triggers) {
    const schedule = (at: number) => {
      if (at >= end) return;
      timers.push(setTimeout(() => { due.push(trigger); schedule(at + trigger.every); }, at - Date.now()));
    };
    schedule(Date.now() + trigger.offset);
  }
  const sentinel = setTimeout(() => {}, ms);
  for (;;) {
    await settle();
    while (due.length) {
      const trigger = due.shift()!;
      await trigger.before?.();
      runtime.trigger(trigger.kind);
      await settle();
    }
    if (Date.now() >= end) break;
    await vi.advanceTimersToNextTimerAsync();
  }
  for (const timer of timers) clearTimeout(timer);
  clearTimeout(sentinel);
}

function compress(records: StatusRecord[]) {
  const out: Array<StatusRecord & { count: number; untilT: number }> = [];
  for (const record of records) {
    const { t, nextRetryInS, ...rest } = record;
    const previous = out[out.length - 1];
    if (previous && nextRetryInS === undefined && previous.nextRetryInS === undefined) {
      const { t: _t, count: _c, untilT: _u, nextRetryInS: _n, ...prevRest } = previous;
      if (JSON.stringify(prevRest) === JSON.stringify(rest)) { previous.count++; previous.untilT = t; continue; }
    }
    out.push({ ...record, count: 1, untilT: t });
  }
  return out;
}

const results: Record<string, unknown> = {};
function summarize(name: string, minutes: number, extra: Record<string, unknown> = {}) {
  const http = total(meter.http);
  const store = total(meter.store);
  const result = {
    simulatedMinutes: minutes,
    rounds: rounds.length,
    manualRounds: rounds.filter((r) => r.manual).length,
    store: { ...meter.store, total: store },
    http: { ...meter.http, total: http },
    httpPerMinute: Math.round(http / minutes * 100) / 100,
    httpPerHour: Math.round(http / minutes * 60),
    httpStatus: meter.httpStatus,
    bytesIn: meter.bytesIn, bytesOut: meter.bytesOut,
    firstRounds: rounds.slice(0, 4),
    typicalRound: rounds[Math.min(rounds.length - 1, 5)],
    statusSequence: compress(statuses).slice(0, 30),
    ...extra,
  };
  results[name] = result;
  return result;
}

async function scenario(name: string, body: () => Promise<void>) {
  meter = new Meter();
  retryAttempts.clear(); waitingRetry.clear();
  savedRetry = undefined;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(new Date("2026-12-05T00:00:00.000Z"));
  const random = vi.spyOn(Math, "random").mockReturnValue(0.5); // scheduler jitter factor = 1.0
  try { await body(); }
  finally {
    runtime?.stop();
    await settle().catch(() => {});
    random.mockRestore();
    vi.useRealTimers();
  }
}

// Unlock cost is reported separately, then the meter is reset for the measured window.
async function measured(w: World, retry?: SyncRetryState) {
  meter = new Meter();
  let done = false;
  const pending = startRuntime(w, retry).finally(() => { done = true; });
  // unlock may sit on S3Client retry timers (fake) when S3 is down
  while (!done) { await settle(); if (!done) await vi.advanceTimersToNextTimerAsync(); }
  const unlock = await pending;
  const unlockCost = { result: unlock, http: { ...meter.http }, store: { ...meter.store } };
  meter = new Meter();
  t0 = Date.now();
  return unlockCost;
}


const progressFrom = (w: World) => async () => { await addRemoteSnapshot(w, w.repos[1].state.deviceId!, snapshot(crypto.randomUUID())); };

// These are HTTP attempts, including S3Client retries, during one simulated hour.
describe("sync request cost", () => {
  it("bounds healthy idle traffic", () => scenario("A", async () => {
    const w = await world(1, 10);
    await measured(w);
    await runFor(HOUR, STANDARD());
    const result = summarize("A", 60);
    expect(result.http.total).toBeLessThanOrEqual(123);
    console.info(`REQUEST_COST A ${result.http.total} requests/hour`);
  }));
  it("bounds idle traffic with three devices", () => scenario("A-3", async () => {
    const w = await world(3, 10);
    await measured(w);
    await runFor(HOUR, STANDARD());
    const result = summarize("A-3", 60);
    expect(result.http.total).toBeLessThan(400);
    console.info(`REQUEST_COST A-3 ${result.http.total} requests/hour`);
  }));
  it("parks a failing object while other snapshots keep moving", () => scenario("B", async () => {
    const w = await world(2, 10);
    const bad = await addRemoteSnapshot(w, w.repos[1].state.deviceId!, snapshot(crypto.randomUUID()));
    fault = (verb, key) => verb === "GET" && key === bad ? 500 : undefined;
    await progressFrom(w)();
    await measured(w);
    await runFor(HOUR, STANDARD(progressFrom(w)));
    const result = summarize("B", 60);
    expect(result.http.total).toBeLessThanOrEqual(375);
    expect(meter.keyHits.get(`GET ${bad}`)).toBeLessThanOrEqual(12);
    console.info(`REQUEST_COST B ${result.http.total} requests/hour`);
  }));
  it("reads a missing object about once per day without manual retries", () => scenario("missing", async () => {
    const w = await world(2, 2);
    await measured(w);
    const missing = await addRemoteSnapshot(w, w.repos[1].state.deviceId!, snapshot(crypto.randomUUID()));
    await bucket.deleteObject(missing);
    await runFor(24 * HOUR, [{ kind: "refresh", every: HOUR, offset: HOUR }]);
    const gets = meter.keyHits.get(`GET ${missing}`) ?? 0;
    expect(gets).toBe(1);
    console.info(`REQUEST_COST missing ${gets} object GET/day`);
  }));
  it("does not repeatedly download the first multipart parts", () => scenario("C", async () => {
    const w = await world(2, 10);
    const owner = w.repos[1].state.deviceId!;
    const big = snapshot(crypto.randomUUID(), 1, 60 * 1024 * 1024);
    w.repos[1].snapshots.set(big.uuid, big);
    expect((await w.engines[1].syncOnce()).errors).toEqual([]);
    w.repos[1].snapshots.delete(big.uuid);
    const root = await ownSnapshotPath(w, owner, big.uuid);
    expect((await bucket.listObjectsV2({ prefix: `${root}/part/` })).objects).toHaveLength(8);
    fault = (verb, key) => verb === "GET" && key === `${root}/part/5` ? 500 : undefined;
    await progressFrom(w)();
    await measured(w);
    await runFor(HOUR, STANDARD(progressFrom(w)));
    const result = summarize("C", 60);
    expect(result.http.total).toBeLessThanOrEqual(393);
    expect(result.bytesIn).toBeLessThan(500_000_000);
    console.info(`REQUEST_COST C ${result.http.total} requests/hour ${result.bytesIn} bytes`);
  }));
  it("backs off an immutable object conflict with progress", () => scenario("F1", async () => {
    const w = await world(2, 10);
    const id = crypto.randomUUID();
    w.measured.snapshots.set(id, snapshot(id, 7));
    const path = await ownSnapshotPath(w, w.own, id);
    await bucket.putObject(path, new TextEncoder().encode(JSON.stringify(await encryptObject(w.key, path, new TextEncoder().encode(JSON.stringify(snapshot(id, 99)))))));
    await progressFrom(w)();
    await measured(w);
    await runFor(HOUR, STANDARD(progressFrom(w)));
    const result = summarize("F1", 60);
    expect(result.http.total).toBeLessThanOrEqual(164);
    console.info(`REQUEST_COST F1 ${result.http.total} requests/hour`);
  }));
  for (const status of [412, 500]) it(`bounds repeated manifest PUT ${status} and own-prefix LIST`, () => scenario(`F2-${status}`, async () => {
    const w = await world(2, 10);
    const id = crypto.randomUUID();
    w.measured.snapshots.set(id, snapshot(id, 7));
    fault = (verb, key) => verb === "PUT" && key === `devices/${w.own}/manifest` ? status : undefined;
    await progressFrom(w)();
    await measured(w);
    await runFor(HOUR, STANDARD(progressFrom(w)));
    const result = summarize(`F2-${status}`, 60);
    expect(result.http.total).toBeLessThanOrEqual(165);
    expect(result.http.LIST).toBeLessThan(10);
    console.info(`REQUEST_COST F2-${status} ${result.http.total} requests/hour ${result.http.LIST} LIST`);
  }));
});
