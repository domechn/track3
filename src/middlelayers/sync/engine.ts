import { decryptObject, encryptObject, objectName, unlockSyncHeader, unlockSyncHeaderWithKey, validateSyncHeader, verifySyncHeaderKey, type SyncHeader } from "./crypto";
import { isS3Conflict, readSyncHeader, S3Error, SyncTimeoutError, type S3Store } from "./object-store";
import { compareClock, MAX_REMOTE_SKEW_MS, nextClock, validRemoteClock, type Hlc } from "./clock";
import { syncCategory, type SyncCategory } from "./config-keys";
import { countSyncConflicts, createSyncDiagnostics, createSyncRequestHistory, sanitizeImportError, splitSnapshotReason, summarizeFailedPulls, type SyncDiagnostics } from "./diagnostics";
import { getVersion } from "@tauri-apps/api/app";
import type { PartialSnapshot } from "../snapshot-partial";

class InvalidRemoteEntry extends Error {
  constructor(readonly reason = "invalid-remote-entry:json") { super(); }
}
class FutureRemoteEntry extends Error {}

export type Snapshot = {
  uuid: string;
  assets: Array<Record<string, unknown>>;
  prices: Array<Record<string, unknown>>;
  transactions: Array<Record<string, unknown>>;
  partial?: PartialSnapshot;
};
export type SyncMessage = { id: string; at: string; role: string; [key: string]: unknown };
export type SyncSession = {
  id: string; title: string; createdAt: string; updatedAt: string;
  // 2 = archived (see ai/sessions.ts); 0.9.34 reads it as 0.
  pinned: 0 | 1 | 2; messageCount: number; preview: string;
  messages: SyncMessage[]; summary?: unknown;
};
type Kind = "snapshot" | "config" | "session" | "tombstone" | "session-delete" | "edit";
type Entry = { kind: Kind; id: string; version: string; bytes: number; sha256: string };
type Manifest = { version: 1; deviceId: string; name?: string; entries: Entry[] };
type ObjectParts = { multipart: 1; total: number; parts: Array<{ bytes: number; sha256: string }> };
type ConfigVersion = { value: string | null; clock: Hlc };
type ConfigMarker = { clock: Hlc; hash: string };
type Tombstone = { deleted: boolean; clock: Hlc };
type FieldEvent<T> = { value: T; clock: Hlc };
type TransactionEvents = Record<string, { price?: FieldEvent<number>; txnType?: FieldEvent<string> }>;
type SnapshotEdit = {
  clock: Hlc; snapshot: Snapshot;
  rowEvents?: Record<string, Tombstone>;
  txnEvents?: TransactionEvents;
};

export type SyncState = {
  deviceId?: string;
  clock?: Hlc;
  headerSalt?: string;
  headerId?: string;
  known?: string[];
  published?: string[];
  config?: Record<string, ConfigMarker>;
  pendingConfig?: Record<string, ConfigMarker>;
  configConflicts?: Record<string, string>;
  configResolutions?: Record<string, { token: string; choice: "local" | "remote" }>;
  applyingConfig?: Record<string, { owner: string; entry: Entry }>;
  tombstones?: Record<string, Tombstone>;
  pendingTombstones?: Record<string, Tombstone>;
  sessionHashes?: Record<string, string>;
  trackedSessions?: string[];
  sessionDeletions?: Record<string, Hlc>;
  pendingSessionDeletions?: Record<string, Hlc>;
  snapshotHashes?: Record<string, string>;
  snapshotRevision?: number;
  snapshotEdits?: Record<string, Hlc>;
  pendingSnapshotEdits?: Record<string, Hlc>;
  assetRows?: Record<string, string[]>;
  rowEvents?: Record<string, Record<string, Tombstone>>;
  transactionRows?: Record<string, Record<string, { price: number; txnType: string }>>;
  transactionEvents?: Record<string, TransactionEvents>;
  lastSync?: number;
  deviceIds?: string[];
  deviceListAt?: number;
  probe?: { identity: string; checkedAt: number };
  failedPulls?: Record<string, number>;
  failedPullInfo?: Record<string, { reason: string; fails: number; path?: string; date?: string; lastManualRetryAt?: number; transientRead?: boolean }>;
  unfinishedPush?: boolean;
};

export function resetSyncState(state: SyncState): SyncState {
  return {
    deviceId: state.deviceId, clock: state.clock,
    pendingTombstones: state.pendingTombstones,
    tombstones: { ...state.pendingTombstones },
    trackedSessions: state.trackedSessions,
    pendingSessionDeletions: state.pendingSessionDeletions,
    sessionDeletions: { ...state.sessionDeletions, ...state.pendingSessionDeletions },
  };
}

export interface SyncRepository {
  loadState(): Promise<SyncState>;
  saveState(state: SyncState): Promise<void | number>;
  loadSnapshotDetails?(state: SyncState, ids: Iterable<string>): Promise<void>;
  loadDeletedSnapshotRows?(state: SyncState, ids: Iterable<string>): Promise<void>;
  loadManifestCache?(owner: string, salt: string): Promise<{ etag: string; manifest: unknown; lastModified?: string } | null>;
  saveManifestCache?(owner: string, salt: string, etag: string, manifest: unknown, lastModified?: string): Promise<void>;
  clearManifestCache?(owner?: string): Promise<void>;
  listSnapshotIds(): Promise<string[]>;
  listChangedSnapshotIds?(since?: number): Promise<{ ids: string[]; revision: number }>;
  readSnapshot(uuid: string): Promise<Snapshot>;
  importSnapshot(snapshot: Snapshot): Promise<boolean>;
  replaceSnapshot(snapshot: Snapshot): Promise<void>;
  deleteSnapshot(uuid: string): Promise<void>;
  listConfig(): Promise<Record<string, string>>;
  writeConfig(id: string, value: string | null): Promise<void>;
  listSessions(): Promise<SyncSession[]>;
  listSessionIds(): Promise<string[]>;
  takeReadErrors?(): { configIds: string[]; sessionIds: string[] };
  writeSession(session: SyncSession): Promise<void>;
  deleteSession(id: string): Promise<void>;
  dataChanged(): void;
}

export type SyncReport = {
  pulled: number; pushed: number; tombstonesApplied: number; configChanges: number;
  conflicts: string[]; errors: string[]; skipped?: number; pulledFrom?: string[];
  configDecisionDeferred?: boolean;
  devices?: Array<{ id: string; name?: string; lastUpload?: string }>;
  diagnostics?: SyncDiagnostics;
};
export type SyncProgress = { phase: "pull" | "push"; completed: number; total: number };
export type SyncOptions = {
  signal?: AbortSignal;
  onProgress?: (progress: SyncProgress) => void;
  categories?: Partial<Record<SyncCategory | "chat" | "history", boolean>>;
  dryRun?: boolean;
  deviceName?: string;
  manual?: boolean;
  onDiagnostics?: (diagnostics: SyncDiagnostics) => void;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const MAX_OBJECT_BYTES = 32 * 1024 * 1024;
const MAX_PAYLOAD_BYTES = 256 * 1024 * 1024;
const PART_BYTES = 8 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
const PUSH_CONCURRENCY = 4;
const PUSH_CHECKPOINT_SIZE = 1000;
const DETERMINISTIC_IMPORT_FAILURE = /^import-failed: \w+: (Invalid sync (snapshot|transaction asset)|Duplicate sync asset id|Failed to insert sync (asset|price|transaction)|(UNIQUE|NOT NULL|CHECK|FOREIGN KEY) constraint failed)/;
// Day of the first dated row; manifest entries carry no timestamp.
function snapshotDay(value: Snapshot): string | undefined {
  for (const row of [...value.assets, ...value.prices]) {
    const day = /^\d{4}-\d{2}-\d{2}/.exec(String(row?.createdAt ?? row?.assetCreatedAt ?? ""))?.[0];
    if (day) return day;
  }
}
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function validEntry(value: Entry): boolean {
  return value && ["snapshot", "config", "session", "tombstone", "session-delete", "edit"].includes(value.kind) &&
    typeof value.id === "string" && /^[A-Za-z0-9:_-]{1,128}$/.test(value.id) &&
    typeof value.version === "string" && /^[a-f0-9-]{1,64}$/.test(value.version) &&
    Number.isSafeInteger(value.bytes) && value.bytes > 0 && value.bytes <= MAX_OBJECT_BYTES &&
    typeof value.sha256 === "string" && /^[a-f0-9]{64}$/.test(value.sha256);
}

function validObjectParts(value: ObjectParts): boolean {
  return value && value.multipart === 1 && Number.isSafeInteger(value.total) &&
    value.total > 0 && value.total <= MAX_PAYLOAD_BYTES &&
    Array.isArray(value.parts) && value.parts.length > 0 &&
    value.parts.length <= Math.ceil(MAX_PAYLOAD_BYTES / PART_BYTES) &&
    value.parts.every((part) => Number.isSafeInteger(part.bytes) && part.bytes > 0 &&
      part.bytes <= MAX_OBJECT_BYTES && /^[a-f0-9]{64}$/.test(part.sha256));
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const fields = value as Record<string, unknown>;
    return `{${Object.keys(fields).filter((key) => fields[key] !== undefined).sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(fields[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

async function digest(bytes: Uint8Array): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
}

function entryToken(owner: string, entry: Entry): string {
  return `${owner}:${entry.kind}:${entry.id}:${entry.version}`;
}

function orderedMessages(messages: SyncMessage[]): SyncMessage[] {
  return messages.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

export function mergeSessions(local: SyncSession | undefined, remote: SyncSession): SyncSession {
  const valid = (session: SyncSession) => typeof session.id === "string" && session.id.length > 0 &&
    Array.isArray(session.messages) && session.messages.every((message) =>
      typeof message.id === "string" && message.id.length > 0 && message.id.length <= 128 &&
      typeof message.at === "string" && Number.isFinite(Date.parse(message.at)) &&
      (message.role === "user" && typeof message.content === "string" ||
        message.role === "assistant" && Array.isArray(message.blocks)));
  if (!valid(remote) || local && !valid(local)) throw new Error("Invalid sync session messages");
  if (!local) return remote;
  const metadata = (session: SyncSession) => {
    const { messages: _messages, messageCount: _count, ...meta } = session;
    return canonical(meta);
  };
  const latest = remote.updatedAt > local.updatedAt ||
    remote.updatedAt === local.updatedAt && metadata(remote) > metadata(local) ? remote : local;
  const messages = new Map(local.messages.map((message) => [message.id, message]));
  const actionRank = (status: unknown) => status === "pending" ? 0 : status === "executing" ? 2 :
    ["expired", "rejected"].includes(String(status)) ? 1 :
      ["approved", "failed"].includes(String(status)) ? 3 : -1;
  for (const message of remote.messages) {
    const previous = messages.get(message.id);
    if (!previous) { messages.set(message.id, message); continue; }
    const preferred = latest === remote ? message : previous;
    const other = latest === remote ? previous : message;
    if (preferred.role !== "assistant" || other.role !== "assistant") {
      messages.set(message.id, preferred);
      continue;
    }
    const blocks = (preferred.blocks as Array<Record<string, unknown>>).map((block) => {
      if (block.kind !== "pending_action") return block;
      const alternative = (other.blocks as Array<Record<string, unknown>>).find((candidate) =>
        candidate.kind === "pending_action" && candidate.id === block.id);
      return alternative && actionRank(alternative.status) > actionRank(block.status) ? alternative : block;
    });
    messages.set(message.id, { ...preferred, blocks });
  }
  return { ...latest, messages: orderedMessages([...messages.values()]), messageCount: messages.size };
}

export function snapshotContent(snapshot: Snapshot): string {
  const identities = new Map(snapshot.assets.map((row) =>
    [row.id, `${row.asset_type}:${row.wallet ?? ""}:${row.symbol}`]));
  const withoutLocalIds = (row: Record<string, unknown>) => {
    const { id: _id, assetID: _assetId, ...content } = row;
    return { ...content, ...(row.assetID === undefined ? {} : { assetIdentity: identities.get(row.assetID) }) };
  };
  const ordered = (rows: Array<Record<string, unknown>>) => rows.map(withoutLocalIds).map(canonical).sort();
  return canonical({
    uuid: snapshot.uuid,
    assets: ordered(snapshot.assets),
    prices: ordered(snapshot.prices),
    transactions: ordered(snapshot.transactions),
  });
}

async function snapshotHash(snapshot: Snapshot): Promise<string> {
  return digest(encoder.encode(snapshotContent(snapshot)));
}

async function assetKey(row: Record<string, unknown>): Promise<string> {
  return digest(encoder.encode(canonical([row.asset_type, row.wallet ?? "", row.symbol, row.createdAt])));
}

async function assetKeys(snapshot: Snapshot): Promise<string[]> {
  return Promise.all(snapshot.assets.map(assetKey));
}

async function transactionKey(row: Record<string, unknown>): Promise<string> {
  return digest(encoder.encode(canonical([
    row.asset_type, row.wallet, row.symbol, row.amount, row.txnCreatedAt, row.createdAt,
  ])));
}

async function transactionRows(snapshot: Snapshot): Promise<Record<string, { price: number; txnType: string }>> {
  const rows: Record<string, { price: number; txnType: string }> = {};
  for (const row of snapshot.transactions) {
    rows[await transactionKey(row)] = { price: row.price as number, txnType: row.txnType as string };
  }
  return rows;
}

async function applyEditEvents(
  snapshot: Snapshot, rowEvents: Record<string, Tombstone>, txnEvents: TransactionEvents,
): Promise<Snapshot> {
  const keep = new Set<number>();
  const assets: Snapshot["assets"] = [];
  for (const asset of snapshot.assets) {
    if (rowEvents[await assetKey(asset)]?.deleted) continue;
    assets.push(asset);
    keep.add(asset.id as number);
  }
  const transactions: Snapshot["transactions"] = [];
  for (const row of snapshot.transactions) {
    if (!keep.has(row.assetID as number)) continue;
    const events = txnEvents[await transactionKey(row)];
    transactions.push({
      ...row,
      ...(events?.price ? { price: events.price.value } : {}),
      ...(events?.txnType ? { txnType: events.txnType.value } : {}),
    });
  }
  return {
    ...snapshot, assets,
    prices: snapshot.prices.filter((row) => keep.has(row.assetID as number)),
    transactions,
  };
}

export class SyncEngine {
  private workQueue: Promise<void> = Promise.resolve();
  private stateWrites: Promise<void> = Promise.resolve();
  private tombstoneQueue: Promise<void> = Promise.resolve();
  private activeState?: SyncState;
  private roundDiagnostics?: ReturnType<typeof createSyncDiagnostics>;
  private cachedKey?: { header: string; key: Uint8Array };
  private requestHistory = createSyncRequestHistory();
  private unfinishedListedKeys?: { deviceId: string; keys: Set<string> };
  private rootKey?: Uint8Array;
  private discovered = false;
  private delimiterUnsupported = false;

  constructor(
    private store: S3Store,
    private readonly repo: SyncRepository,
    private readonly passphrase: string,
    private readonly environment: { now?: () => number; storeIdentity?: string; rootKey?: Uint8Array } = {},
  ) {
    this.rootKey = environment.rootKey?.slice();
  }

  dispose(): void {
    this.cachedKey?.key.fill(0);
    this.cachedKey = undefined;
    this.requestHistory = createSyncRequestHistory();
    this.unfinishedListedKeys = undefined;
    this.rootKey?.fill(0);
    this.rootKey = undefined;
  }

  primeKey(header: SyncHeader, key: Uint8Array): void {
    this.dispose();
    this.cachedKey = { header: JSON.stringify(header), key: key.slice() };
  }

  private now() { return this.environment.now?.() ?? Date.now(); }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = this.workQueue.then(work);
    this.workQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  private saveState(state: SyncState): Promise<void> {
    const result = this.stateWrites.then(async () => {
      const metrics = this.roundDiagnostics;
      if (!metrics) { await this.repo.saveState(state); return; }
      const bytes = await metrics.measureSave(() => this.repo.saveState(state));
      metrics.diagnostics.syncStateBytes = bytes ?? encoder.encode(JSON.stringify(state)).length;
    });
    this.stateWrites = result.then(() => undefined, () => undefined);
    return result;
  }

  private async device(state: SyncState, save = true): Promise<string> {
    state.deviceId ??= crypto.randomUUID();
    if (save) await this.saveState(state);
    return state.deviceId;
  }

  private tick(state: SyncState, seen?: Hlc): Hlc {
    state.clock = nextClock(state.clock, state.deviceId!, this.now(), seen);
    return state.clock;
  }

  async status(): Promise<{ deviceId: string | undefined; lastClock: Hlc | undefined; lastSync: number | undefined }> {
    const state = await this.repo.loadState();
    return { deviceId: state.deviceId, lastClock: state.clock, lastSync: state.lastSync };
  }

  async recordDeletion(uuid: string): Promise<void> { await this.recordTombstone(uuid, true); }
  async recordUndo(uuid: string): Promise<void> { await this.recordTombstone(uuid, false); }

  private async recordTombstone(uuid: string, deleted: boolean): Promise<void> {
    const result = this.tombstoneQueue.then(() => this.writeTombstone(uuid, deleted));
    this.tombstoneQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  private async writeTombstone(uuid: string, deleted: boolean): Promise<void> {
    const state = this.activeState ?? await this.repo.loadState();
    await this.device(state);
    const event = { deleted, clock: this.tick(state, state.tombstones?.[uuid]?.clock) };
    (state.tombstones ??= {})[uuid] = event;
    (state.pendingTombstones ??= {})[uuid] = event;
    await this.saveState(state);
  }

  async dryRun(options: Omit<SyncOptions, "dryRun"> = {}): Promise<SyncReport> {
    return this.syncOnce({ ...options, dryRun: true });
  }

  configConflicts(): Promise<Array<{ id: string }>> {
    return this.repo.loadState().then((state) => Object.keys(state.configConflicts ?? {}).map((id) => ({ id })));
  }

  resolveConfigConflict(id: string, choice: "local" | "remote"): Promise<void> {
    return this.exclusive(async () => {
      const state = await this.repo.loadState();
      const token = state.configConflicts?.[id];
      if (!token) throw new Error("Config conflict is no longer available");
      (state.configResolutions ??= {})[id] = { token, choice };
      state.known = state.known?.filter((known) => known !== token);
      await this.repo.saveState(state);
    });
  }

  syncOnce(options: SyncOptions = {}): Promise<SyncReport> {
    return this.exclusive(async () => {
      const original = this.store;
      const metrics = createSyncDiagnostics(original);
      this.roundDiagnostics = metrics;
      this.store = metrics.store;
      try {
        metrics.diagnostics.appVersion = await getVersion().catch(() => "unknown");
        const report = await this.syncRound(options);
        metrics.diagnostics.conflicts = countSyncConflicts(report.conflicts);
        for (const message of report.errors) {
          if (/^Failed to pull (snapshot|config|session|tombstone|session-delete|edit) object$/.test(message)) continue;
          const reason = message === "Failed to read sync manifest" ? "manifest-read"
            : message === "Sync manifest is too large" ? "manifest-size"
              : message === "Failed to write sync manifest" ? "manifest-write"
                : message === "Immutable sync object changed" ? "immutable-changed" : "apply-failed";
          const kind = /snapshot|config|session|tombstone|edit|manifest/.exec(message.toLowerCase())?.[0] ?? "sync";
          const phase = reason === "manifest-read" ? "manifestsDownload"
            : reason.startsWith("manifest-") ? "manifestWrite"
              : reason === "immutable-changed" || /^Failed to (push|verify) /.test(message) ? "push"
                : message === "Failed to prune old sync object" ? "prune" : "localScan";
          const failure = metrics.diagnostics.failures!.find((item) =>
            item.phase === phase && item.kind === kind && item.reason === reason);
          if (failure) failure.count++;
          else metrics.diagnostics.failures!.push({ phase, kind, reason, count: 1 });
        }
        return { ...report, diagnostics: metrics.diagnostics };
      } finally {
        const state = this.activeState;
        if (state) {
          metrics.diagnostics.snapshots = Object.keys(state.snapshotHashes ?? {}).length;
          metrics.diagnostics.knownTokens = state.known?.length ?? 0;
          metrics.diagnostics.failedPulls = summarizeFailedPulls(state.failedPulls);
        }
        if (metrics.diagnostics.failures?.length) console.warn("Sync diagnostics failures", metrics.diagnostics.failures);
        metrics.finish();
        this.requestHistory.record(metrics.diagnostics, this.now());
        try { options.onDiagnostics?.(metrics.diagnostics); } catch { /* Diagnostics must not change sync results. */ }
        this.store = original;
        this.roundDiagnostics = undefined;
        this.activeState = undefined;
      }
    });
  }

  private async syncRound(options: SyncOptions): Promise<SyncReport> {
    const report: SyncReport = { pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [] };
    if (options.signal?.aborted) throw new Error("Sync aborted");
    const header = await readSyncHeader(this.store);
    if (!header) throw new Error("Sync has not been initialized");
    this.roundDiagnostics?.phase("keyDerivation");
    validateSyncHeader(header);
    const keyId = JSON.stringify(header);
    if (this.cachedKey && this.cachedKey.header !== keyId) this.dispose();
    if (this.cachedKey) await verifySyncHeaderKey(header, this.cachedKey.key);
    const key = this.cachedKey?.key ?? (this.rootKey
      ? await unlockSyncHeaderWithKey(header, this.rootKey)
      : await unlockSyncHeader(header, this.passphrase));
    if (!this.cachedKey) {
      this.cachedKey = { header: keyId, key };
      this.rootKey?.fill(0);
      this.rootKey = undefined;
    }
    if (options.signal?.aborted) throw new Error("Sync aborted");
    const stateReady = this.tombstoneQueue.then(async () => {
      let state = await this.repo.loadState();
      const headerId = await digest(encoder.encode(keyId));
      if (state.headerSalt && state.headerSalt !== header.kdf.salt ||
          state.headerId && state.headerId !== headerId) {
        await this.repo.clearManifestCache?.();
        state = resetSyncState(state);
        this.discovered = false;
      }
      state.headerSalt = header.kdf.salt;
      state.headerId = headerId;
      if (!options.dryRun) this.activeState = state;
      return state;
    });
    this.tombstoneQueue = stateReady.then(() => undefined, () => undefined);
    const state = await stateReady;
    const hkdf = await crypto.subtle.importKey("raw", key, "HKDF", false, ["deriveKey"]);
    const secretKey = await crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: encoder.encode("track3-sync-v1"), info: encoder.encode("config-fingerprints") },
      hkdf, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign"],
    );
    const configHash = async (value: string | null): Promise<string> => {
      if (value === null) return "";
      return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", secretKey, encoder.encode(value))),
        (byte) => byte.toString(16).padStart(2, "0")).join("");
    };
    const validClock = (value: Hlc, owner: string) => {
      if (validRemoteClock(value, owner, this.now())) return true;
      if (value && Number.isSafeInteger(value.ms) && value.ms > this.now() + MAX_REMOTE_SKEW_MS) {
        throw new FutureRemoteEntry();
      }
      throw new InvalidRemoteEntry("invalid-remote-entry:clock");
    };
    this.roundDiagnostics?.phase("localScan");
    await this.device(state, !options.dryRun);
    state.known ??= [];
    state.published ??= [];
    state.config ??= {};
    state.pendingConfig ??= {};
    state.configConflicts ??= {};
    state.configResolutions ??= {};
    state.applyingConfig ??= {};
    state.tombstones ??= {};
    state.pendingTombstones ??= {};
    state.sessionHashes ??= {};
    state.trackedSessions ??= [];
    state.sessionDeletions ??= {};
    state.pendingSessionDeletions ??= {};
    state.snapshotHashes ??= {};
    state.snapshotEdits ??= {};
    state.pendingSnapshotEdits ??= {};
    state.assetRows ??= {};
    state.rowEvents ??= {};
    state.transactionRows ??= {};
    state.transactionEvents ??= {};
    const enabled = (category: SyncCategory | "chat" | "history") => options.categories?.[category] !== false;
    const publishedSnapshotIds = new Set(state.published);
    const localIdsBeforePull = new Set(enabled("history") ? await this.repo.listSnapshotIds() : []);
    for (const id of enabled("history") ? new Set([...Object.keys(state.snapshotHashes), ...Object.keys(state.tombstones)]) : []) {
      if (state.snapshotHashes[id] && !localIdsBeforePull.has(id) && !state.tombstones[id]?.deleted) {
        const event = { deleted: true, clock: this.tick(state, state.tombstones[id]?.clock) };
        state.tombstones[id] = event;
        state.pendingTombstones[id] = event;
      } else if (localIdsBeforePull.has(id) && state.tombstones[id]?.deleted) {
        const event = { deleted: false, clock: this.tick(state, state.tombstones[id].clock) };
        state.tombstones[id] = event;
        state.pendingTombstones[id] = event;
      }
    }
    const known = new Set(state.known);
    const aborted = () => {
      if (options.signal?.aborted) {
        if (!options.dryRun && (report.pulled || report.tombstonesApplied || report.configChanges)) this.repo.dataChanged();
        throw new Error("Sync aborted");
      }
    };
    const pathFor = async (owner: string, entry: Entry) => {
      if (entry.kind === "tombstone") {
        const uuidName = (await objectName(key, `tombstone/${entry.id}`)).split("/")[1];
        const versionName = (await objectName(key, `tombstone-version/${owner}/${entry.id}/${entry.version}`)).split("/")[1];
        return `devices/${owner}/tombstone/${uuidName}/${versionName}`;
      }
      const name = (await objectName(key, `${entry.kind}/${owner}/${entry.id}/${entry.version}`)).split("/")[1];
      return `devices/${owner}/${entry.kind}/${name}`;
    };
    const readBytes = async (path: string, bytes: number, sha256: string): Promise<Uint8Array> => {
      const object = await this.store.getObject(path, options.signal);
      if (!object || !("body" in object)) throw new InvalidRemoteEntry("read-failed:missing");
      if (object.body.length !== bytes || object.body.length > MAX_OBJECT_BYTES) throw new InvalidRemoteEntry("read-failed:size");
      if (await digest(object.body) !== sha256) throw new InvalidRemoteEntry("read-failed:hash");
      try { return await decryptObject(key, path, JSON.parse(decoder.decode(object.body))); }
      catch { throw new InvalidRemoteEntry("read-failed:decrypt"); }
    };
    const readRoot = async (owner: string, entry: Entry): Promise<unknown> => {
      try { return JSON.parse(decoder.decode(await readBytes(await pathFor(owner, entry), entry.bytes, entry.sha256))); }
      catch (error) {
        if (error instanceof SyntaxError) throw new InvalidRemoteEntry("invalid-remote-entry:json");
        throw error;
      }
    };
    const fetchEntry = async <T>(owner: string, entry: Entry): Promise<{ value: T } | { load: () => Promise<T> }> => {
      const root = await readRoot(owner, entry);
      if (!root || typeof root !== "object" || !("multipart" in root)) return { value: root as T };
      const descriptor = root as ObjectParts;
      if (!validObjectParts(descriptor)) throw new InvalidRemoteEntry("invalid-remote-entry:multipart");
      return { load: async () => {
        const result = new Uint8Array(descriptor.total);
        const rootPath = await pathFor(owner, entry);
        let offset = 0;
        for (const [index, part] of descriptor.parts.entries()) {
          const bytes = await readBytes(`${rootPath}/part/${index}`, part.bytes, part.sha256);
          if (offset + bytes.length > result.length) throw new InvalidRemoteEntry("invalid-remote-entry:multipart");
          result.set(bytes, offset);
          offset += bytes.length;
        }
        if (offset !== result.length) throw new InvalidRemoteEntry("invalid-remote-entry:multipart");
        try { return JSON.parse(decoder.decode(result)) as T; }
        catch { throw new InvalidRemoteEntry("invalid-remote-entry:json"); }
      } };
    };
    let currentPullIndex = -1;
    let fillPulls = () => {};
    const pendingPulls = new Map<number, Promise<{ value: unknown } | { load: () => Promise<unknown> } | { error: unknown }>>();
    const read = async <T>(owner: string, entry: Entry): Promise<T> => {
      const pending = pendingPulls.get(currentPullIndex);
      const result = pending ? await pending : await fetchEntry<T>(owner, entry);
      if (pending) {
        pendingPulls.delete(currentPullIndex);
        fillPulls();
      }
      if ("error" in result) throw result.error;
      return "load" in result ? await result.load() as T : result.value as T;
    };
    const manifests: Array<{ owner: string; manifest: Manifest; etag: string }> = [];
    if (!state.unfinishedPush || this.unfinishedListedKeys?.deviceId !== state.deviceId) this.unfinishedListedKeys = undefined;
    const listedKeys = new Set<string>(this.unfinishedListedKeys?.keys);
    let fullListingCompleted = false;
    report.devices = [];
    let manifestReadFailed = false;
    this.roundDiagnostics?.phase("discover");
    if (!this.discovered || options.manual || !state.deviceListAt || this.now() - state.deviceListAt >= 6 * 60 * 60_000) {
      const ids = new Set<string>();
      let continuationToken: string | undefined;
      let fullListing = this.delimiterUnsupported;
      for (;;) {
        aborted();
        let page;
        try {
          page = await this.store.listObjectsV2({
            prefix: "devices/", ...(!fullListing ? { delimiter: "/" } : {}), continuationToken, signal: options.signal,
          });
        } catch (error) {
          if (!fullListing && error instanceof S3Error && [400, 501].includes(error.status)) {
            this.delimiterUnsupported = true;
            fullListing = true;
            continuationToken = undefined;
            ids.clear();
            continue;
          }
          throw error;
        }
        if (!fullListing && !page.commonPrefixes?.length && page.objects.length) {
          this.delimiterUnsupported = true;
          fullListing = true;
          continuationToken = undefined;
          ids.clear();
          continue;
        }
        for (const prefix of page.commonPrefixes ?? []) {
          const match = /^devices\/([0-9a-f-]{36})\/$/.exec(prefix);
          if (match && UUID_PATTERN.test(match[1])) ids.add(match[1]);
        }
        if (fullListing) for (const item of page.objects) {
          if (item.key.startsWith(`devices/${state.deviceId}/`)) listedKeys.add(item.key);
          const match = /^devices\/([0-9a-f-]{36})\/manifest$/.exec(item.key);
          if (match && UUID_PATTERN.test(match[1])) ids.add(match[1]);
        }
        continuationToken = page.nextContinuationToken;
        if (!continuationToken) break;
      }
      fullListingCompleted = fullListing;
      state.deviceIds = [...ids];
      state.deviceListAt = this.now();
      this.discovered = true;
    }
    for (const owner of state.deviceIds ?? []) {
      if (owner !== state.deviceId && UUID_PATTERN.test(owner)) this.roundDiagnostics!.diagnostics.perDevice![owner.slice(0, 8)] = {
        failed: 0, succeeded: 0, manifestVersion: "unknown", appVersion: "unknown",
      };
      aborted();
      const path = `devices/${owner}/manifest`;
      try {
        this.roundDiagnostics?.phase("manifestsDownload");
        let cached = await this.repo.loadManifestCache?.(owner, header.kdf.salt);
        let object = cached
          ? await this.store.getObject(path, options.signal, cached.etag)
          : await this.store.getObject(path, options.signal);
        if (object && "notModified" in object) {
          if (!cached || cached.etag !== object.etag) {
            await this.repo.clearManifestCache?.(owner);
            object = await this.store.getObject(path, options.signal);
            cached = null;
          }
        }
        if (!object) {
          if (await this.store.headObject(path, options.signal)) throw new Error("Missing sync manifest");
          await this.repo.clearManifestCache?.(owner);
          state.deviceIds = state.deviceIds?.filter((id) => id !== owner);
          continue;
        }
        const manifest = "notModified" in object ? cached?.manifest as Manifest :
          JSON.parse(decoder.decode(await decryptObject(key, path, JSON.parse(decoder.decode(object.body))))) as Manifest;
        if (!manifest || manifest.version !== 1 || manifest.deviceId !== owner ||
            (manifest.name !== undefined && (typeof manifest.name !== "string" || !manifest.name.trim() ||
              manifest.name.length > 60)) ||
            !Array.isArray(manifest.entries) || manifest.entries.length > 100_000 ||
            !manifest.entries.every(validEntry) ||
            ("body" in object && object.body.length > MAX_MANIFEST_BYTES)) throw new Error("Invalid sync manifest");
        if ("body" in object) await this.repo.saveManifestCache?.(owner, header.kdf.salt, object.etag, manifest, object.lastModified);
        manifests.push({ owner, manifest, etag: object.etag });
        report.devices.push({ id: owner, name: manifest.name,
          lastUpload: "notModified" in object ? object.lastModified ?? cached?.lastModified : object.lastModified });
      } catch {
        try { await this.repo.clearManifestCache?.(owner); } catch { /* Retrying this manifest must not fail the round. */ }
        manifestReadFailed = true;
        report.errors.push("Failed to read sync manifest");
      } finally {
        this.roundDiagnostics?.phase("discover");
      }
    }
    const own = manifests.find((item) => item.owner === state.deviceId);
    for (const { owner, manifest } of manifests) {
      if (owner !== state.deviceId && UUID_PATTERN.test(owner)) this.roundDiagnostics!.diagnostics.perDevice![owner.slice(0, 8)].manifestVersion = manifest.version;
    }
    const entries = manifests.flatMap(({ owner, manifest }) => manifest.entries.map((entry) => ({ owner, entry })));
    const prePullChanges = enabled("history") ? await this.repo.listChangedSnapshotIds?.(state.snapshotRevision) : undefined;
    if (enabled("history")) await this.repo.loadSnapshotDetails?.(state, new Set([
      ...(prePullChanges?.ids ?? localIdsBeforePull),
      ...Object.keys(state.pendingSnapshotEdits),
      ...entries.filter(({ owner, entry }) => ["snapshot", "edit", "tombstone"].includes(entry.kind) &&
        !known.has(entryToken(owner, entry))).map(({ entry }) => entry.id),
    ]));
    this.roundDiagnostics!.diagnostics.entries = entries.length;
    this.roundDiagnostics?.phase("localScan");
    if (!manifestReadFailed) {
      const visible = new Set(entries.map(({ owner, entry }) => entryToken(owner, entry)));
      for (const token of known) if (!visible.has(token)) known.delete(token);
      for (const token of Object.keys(state.failedPulls ?? {})) {
        if (!visible.has(token)) delete state.failedPulls![token];
      }
      for (const token of Object.keys(state.failedPullInfo ?? {})) {
        if (!visible.has(token)) delete state.failedPullInfo![token];
      }
    }
    const blockedConfig = new Set<string>();
    let configReadFailed = false;
    for (const [id, source] of Object.entries(state.applyingConfig)) {
      if (!enabled(syncCategory(id) ?? "settings")) continue;
      if (options.dryRun) continue;
      try {
        const value = await read<ConfigVersion>(source.owner, source.entry);
        await this.repo.writeConfig(id, value.value);
        const hash = await configHash(value.value);
        state.config[id] = { clock: value.clock, hash };
        delete state.pendingConfig[id];
        delete state.applyingConfig[id];
        this.tick(state, value.clock);
        await this.saveState(state);
      } catch {
        blockedConfig.add(id);
        report.errors.push("Failed to recover config apply");
      }
    }
    const localConfig = await this.repo.listConfig();
    for (const id of this.repo.takeReadErrors?.().configIds ?? []) {
      blockedConfig.add(id);
      report.errors.push("Failed to read local config");
    }
    const remoteConfig = new Map<string, { value: ConfigVersion; owner: string; entry: Entry }>();
    const remoteTombstones = new Map<string, Tombstone>();
    const remoteSessions = new Map<string, SyncSession>();
    const remoteSessionDeletions = new Map<string, Hlc>();
    const remoteEdits = new Map<string, SnapshotEdit>();
    const remoteRowEvents = new Map<string, Record<string, Tombstone>>();
    const remoteTransactionEvents = new Map<string, TransactionEvents>();
    this.roundDiagnostics?.phase("pull");
    const orderedPulls = entries.slice().sort((a, b) =>
      Number(b.entry.kind === "tombstone") - Number(a.entry.kind === "tombstone"));
    const tombstonedSnapshotIds = new Set(entries
      .filter(({ entry }) => entry.kind === "tombstone").map(({ entry }) => entry.id));
    const recordPullFailure = (owner: string, entry: Entry, reason: string, detail: { path?: string; date?: string }) => {
      const diagnostics = this.roundDiagnostics!.diagnostics;
      const grouped = diagnostics.failures!.find((item) => item.phase === "pull" && item.kind === entry.kind && item.reason === reason);
      if (grouped) grouped.count++;
      else diagnostics.failures!.push({ phase: "pull", kind: entry.kind, reason, count: 1 });
      const device = UUID_PATTERN.test(owner) ? owner.slice(0, 8) : "unknown";
      if (owner !== state.deviceId && device !== "unknown") diagnostics.perDevice![device].failed++;
      if (entry.kind === "snapshot" && reason.startsWith("import-failed:")) {
        (diagnostics.invalidSnapshots ??= []).push({ device, reason, ...detail });
      }
    };
    const retryParked = (token: string) => {
      const info = state.failedPullInfo?.[token];
      return !!options.manual && !options.dryRun && !!info &&
        (info.reason.startsWith("import-failed:") ||
          (info.reason === "read-failed:missing" || info.transientRead === true ||
            (info.transientRead === undefined && (info.reason === "read-failed:http" || info.reason === "read-failed:status"))) &&
          this.now() - (info.lastManualRetryAt ?? -Infinity) >= 10 * 60_000);
    };
    let nextPull = 0;
    fillPulls = () => {
      while (pendingPulls.size < 4 && nextPull < orderedPulls.length) {
        const index = nextPull++;
        const { owner, entry } = orderedPulls[index];
        const token = entryToken(owner, entry);
        if (known.has(token) || state.failedPulls?.[token] && state.failedPulls[token] > this.now() && !retryParked(token) ||
            entry.kind === "snapshot" && tombstonedSnapshotIds.has(entry.id) ||
            !enabled("history") && ["snapshot", "edit", "tombstone"].includes(entry.kind) ||
            !enabled("chat") && ["session", "session-delete"].includes(entry.kind) ||
            entry.kind === "config" && (!syncCategory(entry.id) || !enabled(syncCategory(entry.id)!) || blockedConfig.has(entry.id))) continue;
        pendingPulls.set(index, fetchEntry(owner, entry).catch((error) => ({ error })));
      }
    };
    fillPulls();
    for (const [index, { owner, entry }] of orderedPulls.entries()) {
      currentPullIndex = index;
      aborted();
      const token = entryToken(owner, entry);
      // Sync now tries parked import failures again: an app update can fix those, unlike malformed remote bytes.
      if (!retryParked(token) && state.failedPulls?.[token] && state.failedPulls[token] > this.now()) {
        pendingPulls.delete(index);
        fillPulls();
        if (entry.kind === "config") configReadFailed = true;
        if (enabled("history") || !["snapshot", "edit", "tombstone"].includes(entry.kind)) {
          // Parked objects stay visible in Details every round without being downloaded again.
          report.skipped = (report.skipped ?? 0) + 1;
          const { reason, fails: _fails, ...detail } = state.failedPullInfo?.[token] ?? { reason: "", fails: 0 };
          if (reason) recordPullFailure(owner, entry, reason, detail);
        }
        continue;
      }
      if (known.has(token) && !(entry.kind === "config" && state.configConflicts[entry.id])) continue;
      if (!enabled("history") && ["snapshot", "edit", "tombstone"].includes(entry.kind)) continue;
      let pullStage: "read" | "import" | "apply" = "read";
      let pulledDay: string | undefined;
      try {
        if ((entry.kind === "session" || entry.kind === "session-delete") && !enabled("chat")) continue;
        if (entry.kind === "config") {
          if (!syncCategory(entry.id) || !enabled(syncCategory(entry.id)!) || blockedConfig.has(entry.id)) continue;
          const value = await read<ConfigVersion>(owner, entry);
          pullStage = "apply";
          if (!validClock(value.clock, owner) || typeof value.value !== "string" && value.value !== null) throw new InvalidRemoteEntry("invalid-remote-entry:clock");
          const old = remoteConfig.get(entry.id);
          if (!old || compareClock(value.clock, old.value.clock) > 0) remoteConfig.set(entry.id, { value, owner, entry });
        } else if (entry.kind === "tombstone") {
          const value = await read<Tombstone>(owner, entry);
          pullStage = "apply";
          if (!validClock(value.clock, owner) || typeof value.deleted !== "boolean") throw new InvalidRemoteEntry("invalid-remote-entry:clock");
          const old = remoteTombstones.get(entry.id);
          if (!old || compareClock(value.clock, old.clock) > 0) remoteTombstones.set(entry.id, value);
        } else if (entry.kind === "snapshot") {
          const tombstone = state.tombstones[entry.id];
          const remoteTombstone = remoteTombstones.get(entry.id);
          const deleted = remoteTombstone && (!tombstone || compareClock(remoteTombstone.clock, tombstone.clock) > 0)
            ? remoteTombstone.deleted : tombstone?.deleted;
          if (!deleted) {
            const value = await read<Snapshot>(owner, entry);
            pullStage = "apply";
            if (value.uuid !== entry.id) throw new InvalidRemoteEntry("invalid-remote-entry:uuid");
            if (!Array.isArray(value.assets)) throw new InvalidRemoteEntry("invalid-remote-entry:assets");
            if (!Array.isArray(value.prices)) throw new InvalidRemoteEntry("invalid-remote-entry:prices");
            if (!Array.isArray(value.transactions)) throw new InvalidRemoteEntry("invalid-remote-entry:transactions");
            if (options.dryRun) {
              if (!localIdsBeforePull.has(entry.id)) report.pulled++;
            } else {
              pullStage = "import";
              pulledDay = snapshotDay(value);
              const imported = await this.repo.importSnapshot(value);
              if (imported) {
                report.pulled++;
                (report.pulledFrom ??= []).push(owner);
              }
              const local = imported ? value : await this.repo.readSnapshot(entry.id);
              if (!imported && snapshotContent(local) !== snapshotContent(value)) {
                report.conflicts.push(`snapshot:${entry.id}`);
              } else {
                state.snapshotHashes[entry.id] ??= await snapshotHash(local);
                state.assetRows[entry.id] ??= await assetKeys(local);
                state.transactionRows[entry.id] ??= await transactionRows(local);
              }
            }
          }
        } else if (entry.kind === "edit") {
          const value = await read<SnapshotEdit>(owner, entry);
          pullStage = "apply";
          if (!validClock(value.clock, owner)) throw new InvalidRemoteEntry("invalid-remote-entry:clock");
          if (value.snapshot?.uuid !== entry.id) throw new InvalidRemoteEntry("invalid-remote-entry:uuid");
          if (!Array.isArray(value.snapshot.assets)) throw new InvalidRemoteEntry("invalid-remote-entry:assets");
          if (!Array.isArray(value.snapshot.prices)) throw new InvalidRemoteEntry("invalid-remote-entry:prices");
          if (!Array.isArray(value.snapshot.transactions)) throw new InvalidRemoteEntry("invalid-remote-entry:transactions");
          for (const [rowKey, event] of Object.entries(value.rowEvents ?? {})) {
            if (!/^[a-f0-9]{64}$/.test(rowKey) || !validClock(event.clock, event.clock?.deviceId) ||
                !UUID_PATTERN.test(event.clock.deviceId) || typeof event.deleted !== "boolean") throw new InvalidRemoteEntry("invalid-remote-entry:clock");
            const events = remoteRowEvents.get(entry.id) ?? {};
            if (!events[rowKey] || compareClock(event.clock, events[rowKey].clock) > 0) events[rowKey] = event;
            remoteRowEvents.set(entry.id, events);
          }
          for (const [rowKey, event] of Object.entries(value.txnEvents ?? {})) {
            if (!/^[a-f0-9]{64}$/.test(rowKey) || !event || typeof event !== "object") throw new InvalidRemoteEntry("invalid-remote-entry:json");
            const events = remoteTransactionEvents.get(entry.id) ?? {};
            const fields = events[rowKey] ?? {};
            for (const name of ["price", "txnType"] as const) {
              const field = event[name];
              if (!field) continue;
              if (!validClock(field.clock, field.clock?.deviceId) || !UUID_PATTERN.test(field.clock.deviceId) ||
                  name === "price" && (typeof field.value !== "number" || !Number.isFinite(field.value)) ||
                  name === "txnType" && typeof field.value !== "string") throw new InvalidRemoteEntry("invalid-remote-entry:clock");
              const previous = fields[name];
              if (!previous || compareClock(field.clock, previous.clock) > 0) {
                fields[name] = field as never;
              }
            }
            events[rowKey] = fields;
            remoteTransactionEvents.set(entry.id, events);
          }
          const old = remoteEdits.get(entry.id);
          if (!old || compareClock(value.clock, old.clock) > 0) remoteEdits.set(entry.id, value);
        } else if (entry.kind === "session" && enabled("chat")) {
          const value = await read<SyncSession>(owner, entry);
          pullStage = "apply";
          if (value.id !== entry.id) throw new InvalidRemoteEntry("invalid-remote-entry:uuid");
          if (!Array.isArray(value.messages)) throw new InvalidRemoteEntry("invalid-remote-entry:messages");
          remoteSessions.set(value.id, mergeSessions(remoteSessions.get(value.id), value));
        } else if (entry.kind === "session-delete" && enabled("chat")) {
          const value = await read<{ clock: Hlc }>(owner, entry);
          pullStage = "apply";
          if (!validClock(value.clock, owner)) throw new InvalidRemoteEntry("invalid-remote-entry:clock");
          const old = remoteSessionDeletions.get(entry.id);
          if (!old || compareClock(value.clock, old) > 0) remoteSessionDeletions.set(entry.id, value.clock);
        }
        if (!options.dryRun) known.add(token);
        delete state.failedPulls?.[token];
        delete state.failedPullInfo?.[token];
        if (owner !== state.deviceId && UUID_PATTERN.test(owner)) this.roundDiagnostics!.diagnostics.perDevice![owner.slice(0, 8)].succeeded++;
        options.onProgress?.({ phase: "pull", completed: known.size, total: entries.length });
      } catch (error) {
        if (entry.kind === "config") configReadFailed = true;
        const { reason, path } = splitSnapshotReason(error instanceof InvalidRemoteEntry ? error.reason
          : error instanceof FutureRemoteEntry ? "invalid-remote-entry:clock"
          : pullStage === "read" ? (error instanceof S3Error && error.status === 404 ? "read-failed:missing" : "read-failed:http")
            : pullStage === "import" ? `import-failed: ${sanitizeImportError(error)}` : "apply-failed");
        const detail = { ...(path ? { path } : {}), ...(pulledDay ? { date: pulledDay } : {}) };
        recordPullFailure(owner, entry, reason, detail);
        const transientRead = pullStage === "read" && (
          error instanceof S3Error && (error.status === 408 || error.status === 429 || error.status >= 500) ||
          error instanceof SyncTimeoutError ||
          error instanceof Error && error.message === "S3 network request failed"
        );
        const missingRead = reason === "read-failed:missing";
        // The same bytes fail the same way every round, so these are parked and skipped instead of failing the round.
        if (!options.dryRun && (error instanceof InvalidRemoteEntry || DETERMINISTIC_IMPORT_FAILURE.test(reason) || transientRead || missingRead)) {
          const fails = (state.failedPullInfo?.[token]?.fails ?? 0) + 1;
          const lastManualRetryAt = options.manual && (transientRead || missingRead) ? this.now()
            : state.failedPullInfo?.[token]?.lastManualRetryAt;
          (state.failedPullInfo ??= {})[token] = { reason, fails, ...detail,
            ...(transientRead ? { transientRead: true } : {}),
            ...(lastManualRetryAt !== undefined ? { lastManualRetryAt } : {}) };
          const delay = transientRead
            ? [5, 30, 120, 360][Math.min(fails - 1, 3)] * 60_000
            : (fails > 1 ? 7 : 1) * 24 * 60 * 60_000;
          (state.failedPulls ??= {})[token] = this.now() + delay;
          report.skipped = (report.skipped ?? 0) + 1;
        } else report.errors.push(`Failed to pull ${entry.kind} object`);
      } finally {
        if (pendingPulls.has(index)) await pendingPulls.get(index);
        pendingPulls.delete(index);
        fillPulls();
      }
    }
    aborted();
    this.roundDiagnostics?.phase("localScan");
    const resolvedLocalConfig = new Set<string>();
    for (const id of new Set([...Object.keys(localConfig), ...Object.keys(state.config), ...Object.keys(state.configConflicts)])) {
      const category = syncCategory(id);
      if (!category || !enabled(category) || blockedConfig.has(id)) continue;
      const value = localConfig[id] ?? null;
      const hash = await configHash(value);
      if (state.configConflicts[id]) {
        const remote = remoteConfig.get(id);
        if (remote && value === remote.value.value ||
            !remote && !manifestReadFailed && !entries.some(({ entry }) => entry.kind === "config" && entry.id === id)) {
          delete state.configConflicts[id];
          delete state.configResolutions[id];
        }
      }
      if (state.config[id]?.hash === hash) continue;
      if (!state.config[id] && (manifestReadFailed || configReadFailed)) {
        report.configDecisionDeferred = true;
        continue;
      }
      if (state.configConflicts[id] && !remoteConfig.has(id)) continue;
      if (!state.config[id] && remoteConfig.has(id)) {
        const source = remoteConfig.get(id)!;
        const token = entryToken(source.owner, source.entry);
        if ((value !== null || !!state.configConflicts[id]) && value !== source.value.value) {
          const resolution = state.configResolutions[id];
          if (resolution?.token === token && resolution.choice === "remote") continue;
          if (resolution?.token !== token || resolution.choice !== "local") {
            state.configConflicts[id] = token;
            delete state.configResolutions[id];
            report.conflicts.push(id);
            continue;
          }
          const version = { clock: this.tick(state, source.value.clock), hash };
          state.config[id] = version;
          state.pendingConfig[id] = version;
          delete state.configConflicts[id];
          delete state.configResolutions[id];
          resolvedLocalConfig.add(id);
          continue;
        }
        continue;
      }
      const version = { clock: this.tick(state, state.config[id]?.clock), hash };
      state.config[id] = version;
      state.pendingConfig[id] = version;
    }
    const changes = enabled("history") ? await this.repo.listChangedSnapshotIds?.(state.snapshotRevision) : undefined;
    if (enabled("history")) await this.repo.loadSnapshotDetails?.(state, changes?.ids ?? await this.repo.listSnapshotIds());
    let snapshotScanFailed = false;
    const failedSnapshotIds = new Set<string>();
    const locallyChanged = new Set<string>();
    for (const id of enabled("history") ? remoteTombstones.keys() : []) {
      if (!localIdsBeforePull.has(id) || state.snapshotHashes[id]) continue;
      const edit = remoteEdits.get(id);
      const source = entries.find(({ entry }) => entry.kind === "snapshot" && entry.id === id);
      if (!edit && !source) continue;
      try {
        const local = await this.repo.readSnapshot(id);
        const original = source && await read<Snapshot>(source.owner, source.entry);
        const baseline = original && snapshotContent(local) === snapshotContent(original)
          ? original : edit?.snapshot ?? original!;
        state.snapshotHashes[id] = await snapshotHash(baseline);
        state.assetRows[id] = await assetKeys(baseline);
        state.transactionRows[id] = await transactionRows(baseline);
        if (edit && baseline === edit.snapshot) state.snapshotEdits[id] = edit.clock;
      } catch {
        failedSnapshotIds.add(id);
        report.errors.push("Failed to read remote snapshot");
      }
    }
    const snapshotIdsToScan = enabled("history") ? new Set([
      ...(changes?.ids ?? await this.repo.listSnapshotIds()),
      ...[...remoteTombstones.keys()].filter((id) => localIdsBeforePull.has(id)),
    ]) : new Set<string>();
    for (const id of snapshotIdsToScan) {
      if (state.tombstones[id]?.deleted) continue;
      try {
        const snapshot = await this.repo.readSnapshot(id);
        const hash = await snapshotHash(snapshot);
        const old = state.snapshotHashes[id];
        if (!old) {
          if (publishedSnapshotIds.has(id)) state.snapshotHashes[id] = hash;
          state.assetRows[id] ??= await assetKeys(snapshot);
          state.transactionRows[id] ??= await transactionRows(snapshot);
          continue;
        }
        if (old === hash) {
          state.assetRows[id] ??= await assetKeys(snapshot);
          state.transactionRows[id] ??= await transactionRows(snapshot);
        }
        if (old !== hash) {
          locallyChanged.add(id);
          const clock = this.tick(state, state.snapshotEdits[id]);
          const currentKeys = await assetKeys(snapshot);
          const events = state.rowEvents[id] ??= {};
          for (const rowKey of state.assetRows[id] ?? []) {
            if (!currentKeys.includes(rowKey)) events[rowKey] = { deleted: true, clock };
          }
          for (const rowKey of currentKeys) {
            if (events[rowKey]?.deleted) events[rowKey] = { deleted: false, clock };
          }
          const currentTransactions = await transactionRows(snapshot);
          const transactionEvents = state.transactionEvents[id] ??= {};
          for (const [rowKey, current] of Object.entries(currentTransactions)) {
            const previous = state.transactionRows[id]?.[rowKey];
            if (!previous) continue;
            const fields = transactionEvents[rowKey] ??= {};
            if (current.price !== previous.price) fields.price = { value: current.price, clock };
            if (current.txnType !== previous.txnType) fields.txnType = { value: current.txnType, clock };
          }
          state.assetRows[id] = currentKeys;
          state.transactionRows[id] = currentTransactions;
          state.snapshotHashes[id] = hash;
          state.snapshotEdits[id] = clock;
          state.pendingSnapshotEdits[id] = clock;
        }
      } catch {
        snapshotScanFailed = true;
        failedSnapshotIds.add(id);
        report.errors.push("Failed to read local snapshot");
      }
    }
    if (changes && !snapshotScanFailed && !options.dryRun) state.snapshotRevision = changes.revision;
    for (const [id, value] of remoteTombstones) {
      const old = state.tombstones[id];
      if (old && compareClock(value.clock, old.clock) <= 0) continue;
      if (value.deleted && localIdsBeforePull.has(id) &&
          (failedSnapshotIds.has(id) || locallyChanged.has(id) ||
            state.snapshotEdits[id] && compareClock(value.clock, state.snapshotEdits[id]) < 0)) {
        if (failedSnapshotIds.has(id)) {
          for (const { owner, entry } of entries) {
            if (entry.kind === "tombstone" && entry.id === id) known.delete(entryToken(owner, entry));
          }
          continue;
        }
        report.conflicts.push(`snapshot:${id}`);
        if (!options.dryRun) {
          const clock = this.tick(state, value.clock);
          const undo = { deleted: false, clock };
          state.tombstones[id] = undo;
          state.pendingTombstones[id] = undo;
          state.snapshotEdits[id] = clock;
          state.pendingSnapshotEdits[id] = clock;
        }
        continue;
      }
      try {
        if (!options.dryRun) {
          if (value.deleted) await this.repo.deleteSnapshot(id);
          else {
            const source = entries.find(({ entry }) => entry.kind === "snapshot" && entry.id === id);
            if (source) {
              const base = await read<Snapshot>(source.owner, source.entry);
              if (await this.repo.importSnapshot(base)) {
                report.pulled++;
                (report.pulledFrom ??= []).push(source.owner);
              }
              let latest: SnapshotEdit | undefined;
              for (const editSource of entries.filter(({ entry }) => entry.kind === "edit" && entry.id === id)) {
                const edit = await read<SnapshotEdit>(editSource.owner, editSource.entry);
                if (!validClock(edit.clock, editSource.owner) || edit.snapshot?.uuid !== id) throw new Error();
                if (!latest || compareClock(edit.clock, latest.clock) > 0) latest = edit;
              }
              if (latest) {
                await this.repo.replaceSnapshot(latest.snapshot);
                state.snapshotEdits[id] = latest.clock;
              }
              state.snapshotHashes[id] = await snapshotHash(latest?.snapshot ?? base);
              state.assetRows[id] = await assetKeys(latest?.snapshot ?? base);
              state.transactionRows[id] = await transactionRows(latest?.snapshot ?? base);
            }
          }
          state.tombstones[id] = value;
          if (state.pendingTombstones[id] && compareClock(state.pendingTombstones[id].clock, value.clock) <= 0) {
            delete state.pendingTombstones[id];
          }
        }
        if (value.deleted) report.tombstonesApplied++;
        this.tick(state, value.clock);
      } catch {
        for (const { owner, entry } of entries) {
          if (entry.kind === "tombstone" && entry.id === id) known.delete(entryToken(owner, entry));
        }
        report.errors.push("Failed to apply tombstone object");
      }
    }
    for (const [id, events] of remoteRowEvents) {
      const local = state.rowEvents[id] ??= {};
      for (const [rowKey, event] of Object.entries(events)) {
        if (!local[rowKey] || compareClock(event.clock, local[rowKey].clock) > 0) local[rowKey] = event;
      }
    }
    for (const [id, events] of remoteTransactionEvents) {
      const local = state.transactionEvents[id] ??= {};
      for (const [rowKey, fields] of Object.entries(events)) {
        const target = local[rowKey] ??= {};
        for (const name of ["price", "txnType"] as const) {
          const field = fields[name];
          const previous = target[name];
          if (field && (!previous || compareClock(field.clock, previous.clock) > 0)) {
            target[name] = field as never;
          }
        }
      }
    }
    for (const [id, value] of remoteEdits) {
      if (state.tombstones[id]?.deleted) continue;
      if (!state.snapshotHashes[id]) {
        for (const { owner, entry } of entries) {
          if (entry.kind === "edit" && entry.id === id) known.delete(entryToken(owner, entry));
        }
        continue;
      }
      const old = state.snapshotEdits[id];
      if (old && compareClock(value.clock, old) <= 0) {
        if (compareClock(value.clock, old) < 0) report.conflicts.push(`edit:${id}`);
        continue;
      }
      try {
        if (!options.dryRun) {
          const merged = await applyEditEvents(value.snapshot, state.rowEvents[id] ?? {}, state.transactionEvents[id] ?? {});
          await this.repo.replaceSnapshot(merged);
          state.snapshotHashes[id] = await snapshotHash(merged);
          state.assetRows[id] = await assetKeys(merged);
          state.transactionRows[id] = await transactionRows(merged);
          state.snapshotEdits[id] = value.clock;
          if (!state.pendingSnapshotEdits[id] || compareClock(state.pendingSnapshotEdits[id], value.clock) < 0 &&
              !Object.values(state.rowEvents[id] ?? {}).some((event) => event.clock.deviceId === state.deviceId) &&
              !Object.values(state.transactionEvents[id] ?? {}).some((fields) =>
                Object.values(fields).some((event) => event.clock.deviceId === state.deviceId))) {
            delete state.pendingSnapshotEdits[id];
          }
        }
        this.tick(state, value.clock);
        report.pulled++;
      } catch {
        for (const { owner, entry } of entries) {
          if (entry.kind === "edit" && entry.id === id) known.delete(entryToken(owner, entry));
        }
        report.errors.push("Failed to apply snapshot edit");
      }
    }
    for (const id of new Set([...remoteRowEvents.keys(), ...remoteTransactionEvents.keys()])) {
      if (state.tombstones[id]?.deleted || !state.snapshotHashes[id]) continue;
      try {
        const local = await this.repo.readSnapshot(id);
        const filtered = await applyEditEvents(local, state.rowEvents[id] ?? {}, state.transactionEvents[id] ?? {});
        if (snapshotContent(local) !== snapshotContent(filtered) && !options.dryRun) {
          await this.repo.replaceSnapshot(filtered);
          state.snapshotHashes[id] = await snapshotHash(filtered);
          state.assetRows[id] = await assetKeys(filtered);
          state.transactionRows[id] = await transactionRows(filtered);
          report.pulled++;
        }
      } catch {
        report.errors.push("Failed to apply asset deletion");
      }
    }
    const configApplies: Array<[string, { value: ConfigVersion; owner: string; entry: Entry }]> = [];
    for (const [id, source] of remoteConfig) {
      if (blockedConfig.has(id)) continue;
      if (state.configConflicts[id] && state.configResolutions[id]?.choice !== "remote") {
        if (!report.conflicts.includes(id)) report.conflicts.push(id);
        continue;
      }
      const { value } = source;
      const old = state.config[id];
      if (!old && (manifestReadFailed || configReadFailed)) {
        report.configDecisionDeferred = true;
        known.delete(entryToken(source.owner, source.entry));
        continue;
      }
      if (old && compareClock(value.clock, old.clock) <= 0) {
        if (compareClock(value.clock, old.clock) < 0 && !resolvedLocalConfig.has(id)) report.conflicts.push(id);
        continue;
      }
      if (options.dryRun) {
        report.configChanges++;
        continue;
      }
      configApplies.push([id, source]);
      state.applyingConfig[id] = { owner: source.owner, entry: source.entry };
    }
    if (configApplies.length) {
      let markersSaved = false;
      try {
        await this.saveState(state);
        markersSaved = true;
      } catch {
        for (const [id, source] of configApplies) {
          blockedConfig.add(id);
          delete state.applyingConfig[id];
          known.delete(entryToken(source.owner, source.entry));
        }
        report.errors.push("Failed to apply config object");
      }
      if (markersSaved) {
        for (const [id, source] of configApplies) {
          const { value } = source;
          try {
            await this.repo.writeConfig(id, value.value);
            const hash = await configHash(value.value);
            state.config[id] = { clock: value.clock, hash };
            delete state.pendingConfig[id];
            delete state.configConflicts[id];
            delete state.configResolutions[id];
            this.tick(state, value.clock);
            delete state.applyingConfig[id];
            report.configChanges++;
          } catch {
            blockedConfig.add(id);
            report.errors.push("Failed to apply config object");
          }
        }
        try {
          await this.saveState(state);
        } catch {
          report.errors.push("Failed to apply config object");
        }
      }
    }
    const localSessions = new Map(enabled("chat")
      ? (await this.repo.listSessions()).map((session) => [session.id, session]) : []);
    const blockedSessions = new Set<string>();
    if (enabled("chat")) {
      for (const _id of this.repo.takeReadErrors?.().sessionIds ?? []) {
        report.errors.push("Failed to read local session");
      }
    }
    if (enabled("chat")) {
      const sessionIds = new Set(await this.repo.listSessionIds());
      for (const id of state.trackedSessions) {
        if (!sessionIds.has(id) && !state.sessionDeletions[id]) {
          const clock = this.tick(state);
          state.sessionDeletions[id] = clock;
          state.pendingSessionDeletions[id] = clock;
        }
      }
      for (const [id, clock] of remoteSessionDeletions) {
        const old = state.sessionDeletions[id];
        if (old && compareClock(clock, old) <= 0) continue;
        const local = localSessions.get(id);
        const changed = local && (state.sessionHashes[id]
          ? await digest(encoder.encode(canonical(local))) !== state.sessionHashes[id]
          : !!remoteSessions.get(id) && canonical(local) !== canonical(remoteSessions.get(id)));
        const updatedAt = local ? Date.parse(local.updatedAt) : NaN;
        if (local && Number.isFinite(updatedAt) && (updatedAt > clock.ms || changed)) {
          report.conflicts.push(`session:${id}`);
          try {
            if (!options.dryRun) {
              const retained = { ...local, updatedAt: new Date(Math.max(clock.ms, updatedAt) + 1).toISOString() };
              await this.repo.writeSession(retained);
              localSessions.set(id, retained);
            }
          } catch {
            blockedSessions.add(id);
            for (const { owner, entry } of entries) {
              if (entry.kind === "session-delete" && entry.id === id) known.delete(entryToken(owner, entry));
            }
            report.errors.push("Failed to retain local session");
          }
          this.tick(state, clock);
          continue;
        }
        try {
          if (!options.dryRun) {
            await this.repo.deleteSession(id);
            localSessions.delete(id);
            state.sessionDeletions[id] = clock;
            delete state.pendingSessionDeletions[id];
          }
          this.tick(state, clock);
        } catch {
          for (const { owner, entry } of entries) {
            if (entry.kind === "session-delete" && entry.id === id) known.delete(entryToken(owner, entry));
          }
          report.errors.push("Failed to apply session deletion");
        }
      }
    }
    for (const [id, remote] of remoteSessions) {
      const deletion = state.sessionDeletions[id] ?? remoteSessionDeletions.get(id);
      if (deletion && !(Date.parse(remote.updatedAt) > deletion.ms)) continue;
      if (deletion && !options.dryRun) {
        delete state.sessionDeletions[id];
        delete state.pendingSessionDeletions[id];
      }
      try {
        const merged = mergeSessions(localSessions.get(id), remote);
        if (canonical(merged) !== canonical(localSessions.get(id))) {
          if (!options.dryRun) await this.repo.writeSession(merged);
          localSessions.set(id, merged);
          report.pulled++;
        }
      } catch {
        for (const { owner, entry } of entries) {
          if (entry.kind === "session" && entry.id === id) known.delete(entryToken(owner, entry));
        }
        report.errors.push("Failed to apply session object");
      }
    }
    if (!options.dryRun) {
      if (enabled("chat")) state.trackedSessions = [...new Set([...state.trackedSessions, ...localSessions.keys()])];
      state.known = [...known];
      await this.saveState(state);
    }
    const writes: Array<{ kind: Kind; id: string; version: string; value: unknown }> = [];
    const remoteSnapshotIds = new Set(entries.filter(({ entry }) => entry.kind === "snapshot").map(({ entry }) => entry.id));
    for (const id of enabled("history") ? await this.repo.listSnapshotIds() : []) {
      if (state.tombstones[id]?.deleted || publishedSnapshotIds.has(id) || manifestReadFailed) continue;
      if (remoteSnapshotIds.has(id)) continue;
      writes.push({ kind: "snapshot", id, version: "1", value: await this.repo.readSnapshot(id) });
    }
    for (const [id, marker] of Object.entries(state.pendingConfig)) {
      const category = syncCategory(id);
      if (!category || !enabled(category) || blockedConfig.has(id)) continue;
      writes.push({ kind: "config", id, version: `${marker.clock.ms}-${marker.clock.counter}`, value: {
        value: localConfig[id] ?? null, clock: marker.clock,
      } satisfies ConfigVersion });
    }
    for (const [id, value] of enabled("history") ? Object.entries(state.pendingTombstones) : []) {
      writes.push({ kind: "tombstone", id, version: `${value.clock.ms}-${value.clock.counter}`, value });
    }
    for (const [id, clock] of enabled("history") ? Object.entries(state.pendingSnapshotEdits) : []) {
      if (state.tombstones[id]?.deleted) continue;
      writes.push({ kind: "edit", id, version: `${clock.ms}-${clock.counter}`, value: {
        clock, snapshot: await this.repo.readSnapshot(id),
        rowEvents: state.rowEvents[id] ?? {}, txnEvents: state.transactionEvents[id] ?? {},
      } satisfies SnapshotEdit });
    }
    if (enabled("chat")) for (const [id, clock] of Object.entries(state.pendingSessionDeletions)) {
      writes.push({ kind: "session-delete", id, version: `${clock.ms}-${clock.counter}`, value: { clock } });
    }
    if (enabled("chat")) for (const session of localSessions.values()) {
      if (state.sessionDeletions[session.id] || blockedSessions.has(session.id)) continue;
      const hash = await digest(encoder.encode(canonical(session)));
      if (hash !== state.sessionHashes[session.id]) {
        writes.push({ kind: "session", id: session.id, version: hash, value: session });
      }
    }
    if (options.dryRun) {
      report.pushed = writes.length;
      return report;
    }
    this.roundDiagnostics?.phase("push");
    if (writes.length) {
      const identity = await digest(encoder.encode(this.environment.storeIdentity ?? "default"));
      if (state.probe?.identity !== identity || this.now() - state.probe.checkedAt >= 24 * 60 * 60_000) {
        const probe = `devices/${state.deviceId}/probe/${crypto.randomUUID()}`;
        const content = encoder.encode("conditional-write-probe");
        try {
          await this.store.putObject(probe, content, { ifNoneMatch: "*" }, options.signal);
          for (const conditions of [{ ifNoneMatch: "*" as const }, { ifMatch: '"stale-etag"' }]) {
            let rejected = false;
            try {
              await this.store.putObject(probe, content, conditions, options.signal);
            } catch (error) {
              if (!isS3Conflict(error)) throw error;
              rejected = true;
            }
            if (!rejected) throw new Error("Sync store does not enforce conditional writes");
          }
        } finally {
          await this.store.deleteObject(probe, options.signal);
        }
        state.probe = { identity, checkedAt: this.now() };
        await this.saveState(state);
      }
      if (state.unfinishedPush && !fullListingCompleted) {
        if (!this.unfinishedListedKeys) {
          let continuationToken: string | undefined;
          do {
            const page = await this.store.listObjectsV2({
              prefix: `devices/${state.deviceId}/`, continuationToken, signal: options.signal,
            });
            for (const item of page.objects) listedKeys.add(item.key);
            continuationToken = page.nextContinuationToken;
          } while (continuationToken);
          this.unfinishedListedKeys = { deviceId: state.deviceId!, keys: new Set(listedKeys) };
        }
      }
      state.unfinishedPush = true;
      await this.saveState(state);
    }
    let ownEntries = [...(own?.manifest.entries ?? [])];
    let manifestEtag = own?.etag;
    const deviceName = options.deviceName?.trim().slice(0, 60) || own?.manifest.name;
    let written = 0;
    const upload = async (write: typeof writes[number], plaintext: Uint8Array): Promise<Entry | undefined> => {
      aborted();
      const entry: Entry = { kind: write.kind, id: write.id, version: write.version, bytes: 0, sha256: "" };
      const path = await pathFor(state.deviceId!, entry);
      let storedValue: unknown = write.value;
      try {
        let reused = false;
        if (write.kind === "snapshot" && plaintext.length > MAX_OBJECT_BYTES / 2) {
          const existingRoot = await this.store.getObject(path, options.signal);
          if (existingRoot) {
            entry.bytes = existingRoot.body.length;
            entry.sha256 = await digest(existingRoot.body);
            if (snapshotContent(await read<Snapshot>(state.deviceId!, entry)) !== snapshotContent(write.value as Snapshot)) {
              throw new Error("Immutable sync object changed");
            }
            reused = true;
          }
        }
        if (!reused && plaintext.length > MAX_OBJECT_BYTES / 2) {
          if (plaintext.length > MAX_PAYLOAD_BYTES) throw new Error("Payload too large");
          const parts: ObjectParts["parts"] = [];
          for (let offset = 0, index = 0; offset < plaintext.length; offset += PART_BYTES, index++) {
            const chunk = plaintext.slice(offset, offset + PART_BYTES);
            const chunkPath = `${path}/part/${index}`;
            let chunkBody = encoder.encode(JSON.stringify(await encryptObject(key, chunkPath, chunk)));
            if (chunkBody.length > MAX_OBJECT_BYTES) throw new Error("Sync part too large");
            try {
              await this.store.putObject(chunkPath, chunkBody, { ifNoneMatch: "*" }, options.signal);
            } catch (error) {
              if (!isS3Conflict(error)) throw error;
              const existing = await this.store.getObject(chunkPath, options.signal);
              if (!existing || existing.body.length > MAX_OBJECT_BYTES) {
                throw new Error("Immutable sync part changed");
              }
              let same = false;
              try {
                const previous = await decryptObject(key, chunkPath, JSON.parse(decoder.decode(existing.body)));
                same = previous.length === chunk.length && !previous.some((byte, index) => byte !== chunk[index]);
              } catch {
                // An unpublished part can be replaced below.
              }
              if (same) chunkBody = existing.body;
              else {
                if (await this.store.headObject(path, options.signal)) throw new Error("Immutable sync part changed");
                await this.store.deleteObject(chunkPath, options.signal);
                await this.store.putObject(chunkPath, chunkBody, { ifNoneMatch: "*" }, options.signal);
              }
            }
            parts.push({ bytes: chunkBody.length, sha256: await digest(chunkBody) });
          }
          storedValue = { multipart: 1, total: plaintext.length, parts } satisfies ObjectParts;
          plaintext = encoder.encode(JSON.stringify(storedValue));
        }
        if (!reused) {
          if (plaintext.length > MAX_OBJECT_BYTES / 2) throw new Error("Object too large");
          const body = encoder.encode(JSON.stringify(await encryptObject(key, path, plaintext)));
          if (body.length > MAX_OBJECT_BYTES) throw new Error("Object too large");
          entry.bytes = body.length;
          entry.sha256 = await digest(body);
          if (listedKeys.has(path)) throw new S3Error("S3 precondition failed", 412);
          await this.store.putObject(path, body, { ifNoneMatch: "*" }, options.signal);
        }
      } catch (error) {
        if (!isS3Conflict(error)) {
          report.errors.push(error instanceof Error && error.message === "Immutable sync object changed"
            ? error.message : `Failed to push ${write.kind} object`);
          return undefined;
        }
        const existing = await this.store.getObject(path, options.signal);
        if (!existing || existing.body.length > MAX_OBJECT_BYTES) { report.errors.push(`Failed to verify ${write.kind} object`); return undefined; }
        try {
          const value = JSON.parse(decoder.decode(await decryptObject(key, path, JSON.parse(decoder.decode(existing.body)))));
          const same = write.kind === "snapshot" && !(storedValue && typeof storedValue === "object" && "multipart" in storedValue)
            ? snapshotContent(value as Snapshot) === snapshotContent(write.value as Snapshot)
            : canonical(value) === canonical(storedValue);
          if (!same) {
            report.errors.push("Immutable sync object changed");
            return undefined;
          }
        } catch {
          report.errors.push(`Failed to verify ${write.kind} object`);
          return undefined;
        }
        entry.bytes = existing.body.length;
        entry.sha256 = await digest(existing.body);
      }
      aborted();
      return entry;
    };
    const checkpoint = async (published: Array<{ entry: Entry; write: typeof writes[number] }>): Promise<boolean> => {
      if (!published.length && (deviceName === undefined || own?.manifest.name === deviceName)) return true;
      this.roundDiagnostics?.phase("manifestWrite");
      const entriesToPublish = published.map(({ entry }) => entry);
      const candidateEntries = [...ownEntries, ...entriesToPublish];
      const replacedSessions = new Set(entriesToPublish
        .filter((entry) => entry.kind === "session" || entry.kind === "session-delete")
        .map((entry) => entry.id));
      const replacedEdits = new Set(entriesToPublish.filter((entry) => entry.kind === "edit").map((entry) => entry.id));
      const obsolete = candidateEntries.filter((entry) =>
        !entriesToPublish.includes(entry) && (entry.kind === "session" && replacedSessions.has(entry.id) ||
          entry.kind === "edit" && replacedEdits.has(entry.id)));
      const latest = new Map<string, Entry>();
      for (const entry of candidateEntries) {
        if (entry.kind === "config" || entry.kind === "tombstone") latest.set(`${entry.kind}:${entry.id}`, entry);
      }
      for (const entry of candidateEntries) {
        if ((entry.kind === "config" || entry.kind === "tombstone") &&
            latest.get(`${entry.kind}:${entry.id}`) !== entry) obsolete.push(entry);
      }
      const manifestEntries = candidateEntries.filter((entry) => !obsolete.includes(entry));
      const liveTokens = new Set(manifestEntries.map((entry) => entryToken(state.deviceId!, entry)));
      const path = `devices/${state.deviceId}/manifest`;
      const body = encoder.encode(JSON.stringify(await encryptObject(key, path, encoder.encode(JSON.stringify({
        version: 1, deviceId: state.deviceId!, name: deviceName, entries: manifestEntries,
      } satisfies Manifest)))));
      if (manifestEntries.length > 100_000 || body.length > MAX_MANIFEST_BYTES) {
        report.errors.push("Sync manifest is too large");
        this.roundDiagnostics?.phase("push");
        return false;
      }
      try {
        const result = await this.store.putObject(path, body,
          manifestEtag ? { ifMatch: manifestEtag } : { ifNoneMatch: "*" }, options.signal);
        this.roundDiagnostics?.phase("push");
        manifestEtag = result.etag;
        ownEntries = manifestEntries;
        state.deviceIds = [...new Set([...(state.deviceIds ?? []), state.deviceId!])];
        try {
          await this.repo.saveManifestCache?.(state.deviceId!, header.kdf.salt, result.etag,
            { version: 1, deviceId: state.deviceId!, name: deviceName, entries: manifestEntries }, new Date(this.now()).toISOString());
        } catch { /* A cache failure cannot undo the published manifest. */ }
        const currentDevice = report.devices!.find((device) => device.id === state.deviceId);
        if (currentDevice) {
          currentDevice.lastUpload = new Date(this.now()).toISOString();
          currentDevice.name = deviceName;
        } else report.devices!.push({ id: state.deviceId!, name: deviceName, lastUpload: new Date(this.now()).toISOString() });
        report.pushed += published.length;
        for (const { entry, write } of published) {
          known.add(entryToken(state.deviceId!, entry));
          if (entry.kind === "snapshot") {
            state.published!.push(entry.id);
            publishedSnapshotIds.add(entry.id);
          }
          if (entry.kind === "snapshot") {
            const snapshot = write.value as Snapshot;
            state.snapshotHashes![entry.id] = await snapshotHash(snapshot);
            state.assetRows![entry.id] = await assetKeys(snapshot);
            state.transactionRows![entry.id] = await transactionRows(snapshot);
          }
          const pendingTombstone = state.pendingTombstones![entry.id];
          if (entry.kind === "tombstone" && pendingTombstone &&
              entry.version === `${pendingTombstone.clock.ms}-${pendingTombstone.clock.counter}`) {
            delete state.pendingTombstones![entry.id];
          }
          if (entry.kind === "edit") delete state.pendingSnapshotEdits![entry.id];
          if (entry.kind === "config") delete state.pendingConfig![entry.id];
          if (entry.kind === "session") state.sessionHashes![entry.id] = entry.version;
          if (entry.kind === "session-delete") delete state.pendingSessionDeletions![entry.id];
        }
        state.known = [...known];
        await this.saveState(state);
        this.roundDiagnostics?.phase("prune");
        for (const entry of obsolete) {
          if (entry.kind === "config" || entry.kind === "tombstone") continue;
          if (liveTokens.has(entryToken(state.deviceId!, entry))) continue;
          try {
            const oldPath = await pathFor(state.deviceId!, entry);
            if (entry.kind === "session" || entry.kind === "edit") {
              const root = await readRoot(state.deviceId!, entry);
              if (root && typeof root === "object" && "multipart" in root) {
                if (!validObjectParts(root as ObjectParts)) throw new Error("Invalid sync object parts");
                for (const [index] of (root as ObjectParts).parts.entries()) {
                  await this.store.deleteObject(`${oldPath}/part/${index}`, options.signal);
                }
              }
            }
            await this.store.deleteObject(oldPath, options.signal);
          } catch {
            report.errors.push("Failed to prune old sync object");
          }
        }
        this.roundDiagnostics?.phase("push");
        return true;
      } catch {
        this.roundDiagnostics?.phase("push");
        report.errors.push("Failed to write sync manifest");
        return false;
      }
    };
    const pending: Array<{ entry: Entry; write: typeof writes[number] }> = [];
    let checkpointFailed = false;
    for (let offset = 0; offset < writes.length && !checkpointFailed; offset += PUSH_CHECKPOINT_SIZE) {
      const batch = writes.slice(offset, offset + PUSH_CHECKPOINT_SIZE);
      const results: Array<{ entry: Entry; write: typeof writes[number] } | undefined> = Array(batch.length);
      let failed = false;
      let failure: unknown;
      const active = new Set<Promise<void>>();
      const start = (index: number, plaintext: Uint8Array) => {
        let task!: Promise<void>;
        task = (async () => {
          try {
            const entry = await upload(batch[index], plaintext);
            if (entry) {
              results[index] = { entry, write: batch[index] };
              written++;
              options.onProgress?.({ phase: "push", completed: written, total: writes.length });
            }
          } catch (error) {
            failed = true;
            failure ??= error;
          }
        })().finally(() => { active.delete(task); });
        active.add(task);
      };
      for (let index = 0; index < batch.length && !failed && !options.signal?.aborted; index++) {
        if (active.size >= PUSH_CONCURRENCY) await Promise.race(active);
        if (failed || options.signal?.aborted) break;
        const plaintext = encoder.encode(JSON.stringify(batch[index].value));
        if (plaintext.length > MAX_OBJECT_BYTES / 2) {
          await Promise.all(active);
          if (failed || options.signal?.aborted) break;
          start(index, plaintext);
          await Promise.all(active);
        } else start(index, plaintext);
      }
      await Promise.all(active);
      if (failed) throw failure;
      aborted();
      pending.push(...results.filter((result): result is NonNullable<typeof result> => !!result));
      if (pending.length >= PUSH_CHECKPOINT_SIZE) {
        checkpointFailed = !await checkpoint(pending.splice(0, PUSH_CHECKPOINT_SIZE));
      }
    }
    if (!checkpointFailed && (pending.length || !written)) checkpointFailed = !await checkpoint(pending);
    aborted();
    if (!checkpointFailed && state.unfinishedPush) {
      delete state.unfinishedPush;
      this.unfinishedListedKeys = undefined;
      if (report.errors.length) await this.saveState(state);
    }
    if (!report.errors.length) {
      for (const id of Object.keys(state.sessionDeletions)) {
        if (!state.pendingSessionDeletions[id]) delete state.sessionHashes[id];
      }
      state.trackedSessions = state.trackedSessions.filter((id) =>
        !state.sessionDeletions?.[id] || !!state.pendingSessionDeletions?.[id]);
      const deletedIds = Object.entries(state.tombstones)
        .filter(([id, tombstone]) => tombstone.deleted && !state.pendingSnapshotEdits?.[id])
        .map(([id]) => id);
      await this.repo.loadDeletedSnapshotRows?.(state, deletedIds);
      for (const id of deletedIds) {
        delete state.assetRows[id];
        delete state.transactionRows[id];
      }
      state.lastSync = this.now();
      await this.saveState(state);
    }
    if (report.pulled || report.tombstonesApplied || report.configChanges) this.repo.dataChanged();
    return report;
  }
}
