// Cross-version check for fiat Others holdings, run by `node scripts/compat/run-fiat-0932.mjs`.
// produce (this checkout): a real refresh writes a fiat holding; the payload, the synced
//   snapshot rows and an export file go to tests/compat/forward/fiat-0932.
// consume (copied into an app-v0.9.32 worktree): the released 0.9.32 code imports that export
//   and refreshes on top of those rows with the same configuration. Its payloads are written
//   back so the released Rust code can persist them (tests/compat/fiat-0932.rs).
// verify (this checkout): the new build refreshes on top of the 0.9.32 snapshot.
// Every import below resolves to the checkout the file runs in, so in consume mode this is
// the 0.9.32 refresh, transaction, export/import and live-value code, unchanged.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import initSqlJs, { type Database } from "sql.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The 0.9.4 harness runs every file in src/test/compat with TRACK3_COMPAT_MODE set, but only
// run-fiat-0932.mjs produces the fiat-0932 fixtures, so this suite also needs its own marker.
const mode = process.env.TRACK3_COMPAT_SUITE === "fiat-0932" ? process.env.TRACK3_COMPAT_MODE : undefined;
const directory = resolve("tests/compat/forward/fiat-0932");
const read = <T,>(name: string) => JSON.parse(readFileSync(resolve(directory, name), "utf8")) as T;
const write = (name: string, value: unknown) => {
  mkdirSync(directory, { recursive: true });
  writeFileSync(resolve(directory, name), JSON.stringify(value, null, 2));
};

type Row = Record<string, unknown>;
type Payload = { operationUuid: string; createdAt: string; assets: Row[]; txns: Row[]; partial?: unknown };

const state = vi.hoisted(() => ({
  db: undefined as unknown as Database,
  config: undefined as unknown,
  rates: [] as Array<{ currency: string; rate: number }>,
  coinPrices: {} as Record<string, number>,
  payloads: [] as Array<Record<string, unknown>>,
  imports: [] as unknown[],
  files: new Map<string, string>(),
}));

function rows(sql: string, values: unknown[] = []): Row[] {
  const statement = state.db.prepare(sql);
  statement.bind(values as (string | number | null)[]);
  const result: Row[] = [];
  while (statement.step()) result.push(statement.getAsObject());
  statement.free();
  return result;
}

// A stand-in for the Rust persist_refresh write: one snapshot of asset rows plus the
// transactions pointing at them. The Rust validation itself runs in fiat-0932.rs.
function applyRefresh(payload: Payload) {
  for (const asset of payload.assets) {
    state.db.run(
      "INSERT INTO assets_v2 (uuid, createdAt, wallet, asset_type, symbol, amount, value, price) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [payload.operationUuid, payload.createdAt, asset.wallet, asset.assetType, asset.symbol, asset.amount, asset.value, asset.price] as never,
    );
  }
  for (const txn of payload.txns) {
    const [asset] = rows("SELECT id FROM assets_v2 WHERE uuid = ? AND asset_type = ? AND wallet = ? AND symbol = ?",
      [payload.operationUuid, txn.assetType, txn.wallet, txn.symbol]);
    state.db.run(
      "INSERT INTO transactions (uuid, assetID, asset_type, wallet, symbol, amount, price, txnType, txnCreatedAt, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [payload.operationUuid, asset.id, txn.assetType, txn.wallet, txn.symbol, txn.amount, txn.price, txn.txnType,
        txn.txnCreatedAt, txn.createdAt, txn.updatedAt] as never,
    );
  }
}

// Rows as another device receives them through sync (raw table rows, see snapshot.ts).
function insertSnapshot(snapshot: { assets: Row[]; transactions: Row[] }) {
  const ids = new Map<unknown, unknown>();
  for (const asset of snapshot.assets) {
    state.db.run(
      "INSERT INTO assets_v2 (uuid, createdAt, wallet, asset_type, symbol, amount, value, price) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [asset.uuid, asset.createdAt, asset.wallet, asset.asset_type, asset.symbol, asset.amount, asset.value, asset.price] as never,
    );
    ids.set(asset.id, rows("SELECT last_insert_rowid() AS id")[0].id);
  }
  for (const txn of snapshot.transactions) {
    state.db.run(
      "INSERT INTO transactions (uuid, assetID, asset_type, wallet, symbol, amount, price, txnType, txnCreatedAt, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [txn.uuid, ids.get(txn.assetID), txn.asset_type, txn.wallet, txn.symbol, txn.amount, txn.price, txn.txnType,
        txn.txnCreatedAt, txn.createdAt, txn.updatedAt] as never,
    );
  }
}

const sqlDatabase = {
  select: async (sql: string, values?: unknown[]) => rows(sql, values ?? []),
  execute: async (sql: string, values?: unknown[]) => {
    state.db.run(sql, values as never);
    return { rowsAffected: state.db.getRowsModified() };
  },
};

vi.mock("@tauri-apps/plugin-sql", () => ({ default: { load: async () => sqlDatabase } }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: Record<string, unknown>) => {
    if (command === "get_database_url") return "sqlite:compat.db";
    if (command === "persist_refresh") {
      state.payloads.push(structuredClone(args));
      applyRefresh(args as unknown as Payload);
      return;
    }
    if (command === "import_sync_snapshot" || command === "replace_import_snapshot") {
      state.imports.push({ command, snapshot: structuredClone(args.snapshot) });
      return true;
    }
    if (command === "encrypt") return `!ent:compat:${args.data}`;
    if (command === "decrypt") return String(args.data).slice("!ent:compat:".length);
    throw new Error(`Unexpected command: ${command}`);
  },
}));
vi.mock("@tauri-apps/plugin-fs", () => ({
  writeTextFile: async (path: string, text: string) => { state.files.set(path, text); },
  readTextFile: async (path: string) => state.files.get(path) ?? "",
}));
vi.mock("@/utils/app", () => ({
  getClientID: async () => "compat-fiat",
  getVersion: async () => JSON.parse(readFileSync("package.json", "utf8")).version,
}));
vi.mock("@/middlelayers/configuration", async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  getConfiguration: async () => structuredClone(state.config),
  getBlacklistCoins: async () => [],
  getStableCoins: async () => [],
  getPortfolioInputGeneration: () => 0,
  listAllCurrencyRates: async () => state.rates.map((rate) => ({ ...rate, alias: rate.currency, symbol: "$", priority: 1 })),
  listStoredCurrencyRates: async () => [],
  saveStableCoins: async () => undefined,
  exportConfigurationString: async () => undefined,
}));
vi.mock("@/middlelayers/data", async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  queryCoinPrices: async (symbols: string[]) => Object.fromEntries(symbols
    .filter((symbol) => state.coinPrices[symbol.toUpperCase()] !== undefined)
    .map((symbol) => [symbol.toUpperCase(), state.coinPrices[symbol.toUpperCase()]])),
  queryStableCoins: async () => [],
}));
vi.mock("@/middlelayers/datafetch/utils/price", () => ({
  // Stock quotes are not available for any symbol here, which is also what the price service
  // returns for the stored fiat symbol.
  fetchStockPrices: async () => ({}),
}));
vi.mock("@/middlelayers/license", async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  isProVersion: async () => ({ isPro: false }),
}));
vi.mock("@/middlelayers/ui-state/source-status-store", async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  readStoredStatuses: () => [],
}));
vi.mock("@/middlelayers/charts", async () => ({
  queryHistoricalData: (await import("@/middlelayers/charts-history")).queryHistoricalData,
}));

import { queryRealTimeAssetsValue, refreshAllData } from "@/middlelayers/charts-refresh";
import { DATA_MANAGER } from "@/middlelayers/datamanager";
import { readSnapshot } from "@/middlelayers/snapshot";
import { CACHE_GROUP_KEYS } from "@/middlelayers/consts";
import { invalidateCacheGroups } from "@/middlelayers/datafetch/utils/cache";

function clearMemoryCache() {
  invalidateCacheGroups({ memory: [...Object.values(CACHE_GROUP_KEYS), "missing-coin-prices", "default"] });
}

// The 0.9.32 init scripts, applied in the order database_path.rs uses.
const INIT = ["configuration", "assets_v2", "currency_rates", "asset_prices", "transactions", "chat_sessions",
  "cloud_sync", "rebalance_profiles", "alerts", "history_snapshots", "sync_state", "sync_manifest_cache",
  "sync_snapshot_state", "snapshot_edit_log", "snapshot_partial"];

async function freshDb() {
  state.db?.close();
  const SQL = await initSqlJs();
  state.db = new SQL.Database();
  for (const name of INIT) {
    const path = resolve(`src-tauri/migrations/init/${name}_up.sql`);
    if (existsSync(path)) state.db.run(readFileSync(path, "utf8"));
  }
  state.payloads = [];
  state.imports = [];
  state.files.clear();
  clearMemoryCache();
}

// The configuration both devices share through sync. 0.9.32 does not know `kind`/`kindSymbol`.
const sharedConfig = {
  configs: { groupUSD: false, hideInactive: false },
  exchanges: [], erc20: { addresses: [] }, btc: { addresses: [] }, sol: { addresses: [] },
  doge: { addresses: [] }, trc20: { addresses: [] }, ton: { addresses: [] }, sui: { addresses: [] },
  others: [
    { symbol: "CAD", amount: 1000, kind: "fiat", kindSymbol: "CAD" },
    { symbol: "BTC", amount: 0.5 },
  ],
};
const CAD_RATE = 1.25; // CAD per USD, so 1 CAD = 0.8 USD
const BTC_USD = 100000;

const assetTypes = (payload: Payload) => [...payload.assets, ...payload.txns].map((row) => row.assetType);
const shape = (payload: Payload) => ({
  assets: payload.assets.map((row) => [row.assetType, row.symbol, row.amount, row.price]).sort(),
  txns: payload.txns.map((row) => [row.txnType, row.assetType, row.symbol, row.amount, row.price]).sort(),
});

beforeEach(() => {
  state.config = sharedConfig;
  state.rates = [{ currency: "CAD", rate: CAD_RATE }];
  state.coinPrices = { BTC: BTC_USD, USDT: 1 };
});

describe.skipIf(!mode)("fiat Others holdings across 0.9.32", () => {
  it.skipIf(mode !== "produce")("the new build writes fiat holdings only as crypto/stock rows", async () => {
    await freshDb();
    await refreshAllData(() => undefined);
    const payload = state.payloads[0] as unknown as Payload;
    expect(assetTypes(payload).every((type) => type === "crypto" || type === "stock")).toBe(true);
    expect(shape(payload)).toEqual({
      assets: [["crypto", "BTC", 0.5, BTC_USD], ["stock", "CAD..FIAT", 1000, 1 / CAD_RATE]],
      txns: [["buy", "crypto", "BTC", 0.5, BTC_USD], ["buy", "stock", "CAD..FIAT", 1000, 1 / CAD_RATE]],
    });

    // Inside the new app the row is the fiat holding CAD, never the stored symbol.
    const live = await queryRealTimeAssetsValue();
    expect(live.map((row) => [row.assetType, row.symbol])).toEqual(expect.arrayContaining([["fiat", "CAD"], ["crypto", "BTC"]]));
    expect(JSON.stringify(live)).not.toContain("..FIAT");

    await DATA_MANAGER.exportHistoricalData("/export.json");
    const exported = state.files.get("/export.json")!;
    expect(exported).toContain("CAD..FIAT");
    expect(exported).not.toMatch(/"(asset_type|assetType)":"fiat"/);

    const sync = await readSnapshot(payload.operationUuid);
    expect(JSON.stringify(sync)).not.toMatch(/"(asset_type|assetType)":"fiat"/);
    write("new-device.json", { refresh: payload, sync, export: JSON.parse(exported) });
  });

  it.skipIf(mode !== "consume")("0.9.32 imports a new export with the fiat rows", async () => {
    const { export: exported } = read<{ export: never }>("new-device.json");
    await freshDb();
    const preview = await DATA_MANAGER.previewImport(exported);
    expect(preview.rows.map((row) => row.status)).toEqual(["new"]);
    const result = await DATA_MANAGER.importSelected(exported, {});
    expect(result).toMatchObject({ imported: 1, failures: [] });
    expect(state.imports).toEqual([expect.objectContaining({ command: "import_sync_snapshot" })]);
    write("old-import.json", (state.imports[0] as { snapshot: unknown }).snapshot);
  });

  for (const scenario of [
    { name: "no-quote", coinPrices: { BTC: BTC_USD, USDT: 1 } as Record<string, number> },
    // A token with the ticker CAD exists on some exchanges; 0.9.32 values the entry with it.
    { name: "quote", coinPrices: { BTC: BTC_USD, USDT: 1, CAD: 0.02 } },
  ]) {
    it.skipIf(mode !== "consume")(`0.9.32 refreshes on top of a synced fiat snapshot (${scenario.name})`, async () => {
      const { sync } = read<{ sync: { assets: Row[]; transactions: Row[] } }>("new-device.json");
      await freshDb();
      insertSnapshot(sync);
      state.coinPrices = scenario.coinPrices;

      // What a 0.9.32 device shows before it refreshes: the stored row, at its saved price.
      const live = await queryRealTimeAssetsValue();
      const shown = live.map((row) => ({ assetType: row.assetType, symbol: row.symbol, amount: row.amount, price: row.price }));

      const result = await refreshAllData(() => undefined);
      expect(result.persisted).toBe(true);
      expect(state.payloads).toHaveLength(1);
      const payload = state.payloads[0] as unknown as Payload;
      expect(assetTypes(payload).every((type) => type === "crypto" || type === "stock")).toBe(true);
      write(`old-refresh-${scenario.name}.json`, { live: shown, refresh: payload, after: await readSnapshot(payload.operationUuid) });
    });
  }

  it.skipIf(mode !== "verify")("records what 0.9.32 showed and wrote, and the new build refreshes after it", async () => {
    const noQuote = read<{ live: Row[]; refresh: Payload; after: { assets: Row[]; transactions: Row[] } }>("old-refresh-no-quote.json");
    const quote = read<{ live: Row[]; refresh: Payload; after: { assets: Row[]; transactions: Row[] } }>("old-refresh-quote.json");
    const price = 1 / CAD_RATE;

    // 0.9.32 live view: the synced row as a stock "CAD..FIAT" at its saved price, BTC as usual.
    for (const old of [noQuote, quote]) {
      expect(old.live).toEqual(expect.arrayContaining([
        { assetType: "stock", symbol: "CAD..FIAT", amount: 1000, price },
        expect.objectContaining({ assetType: "crypto", symbol: "BTC", amount: 0.5 }),
      ]));
    }
    // 0.9.32 refresh, no CAD token quote: it cannot see the fiat entry, so it closes the stored
    // row with a withdrawal at the last price and keeps a zero marker row. BTC is unchanged.
    expect(shape(noQuote.refresh)).toEqual({
      assets: [["crypto", "BTC", 0.5, BTC_USD], ["stock", "CAD..FIAT", 0, price]],
      txns: [["withdraw", "stock", "CAD..FIAT", 1000, price]],
    });
    // With a CAD token quote it also buys 1000 of that token, as it always did for this entry.
    expect(shape(quote.refresh)).toEqual({
      assets: [["crypto", "BTC", 0.5, BTC_USD], ["crypto", "CAD", 1000, 0.02], ["stock", "CAD..FIAT", 0, price]],
      txns: [["buy", "crypto", "CAD", 1000, 0.02], ["withdraw", "stock", "CAD..FIAT", 1000, price]],
    });

    // Back on the new build, the next refresh restores the fiat holding with a buy.
    for (const old of [noQuote, quote]) {
      await freshDb();
      insertSnapshot(old.after);
      await refreshAllData(() => undefined);
      const payload = state.payloads[0] as unknown as Payload;
      expect(assetTypes(payload).every((type) => type === "crypto" || type === "stock")).toBe(true);
      expect(shape(payload).txns).toEqual(expect.arrayContaining([["buy", "stock", "CAD..FIAT", 1000, price]]));
      write(`new-after-${old === quote ? "quote" : "no-quote"}.json`, payload);
    }
  });
});
