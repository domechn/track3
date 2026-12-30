import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import md5 from "md5";
import {
  executeWriteWork,
  getLatestCommittedRefreshCreatedAt,
} from "./database";
import {
  fetchPortfolios,
  queryCoinPrices,
  queryStableCoins,
} from "./data";
import {
  getBlacklistCoins,
  getConfiguration,
  getPortfolioInputGeneration,
  listAllCurrencyRates,
  saveStableCoins,
} from "./configuration";
import { ASSET_HANDLER } from "./entities/assets";
import { TRANSACTION_HANDLER } from "./entities/transactions";
import { fetchStockPrices } from "./datafetch/utils/price";
import { isProVersion } from "./license";
import type { WalletCoin } from "./datafetch/types";
import type { AssetModel } from "./types";
import {
  generateTransactions,
  queryRealTimeAssetsValue,
  refreshAllData,
  type RefreshOperation,
} from "./charts-refresh";
import { calculateCostBasis, fromStoredTransactions } from "./cost-basis";
import { calculateSnapshotProfit } from "./charts-interval-profit";
import { readStoredStatuses } from "./ui-state/source-status-store";
import { getMemoryCacheInstance } from "./datafetch/utils/cache";
import { COIN_PRICE_ISSUES } from "./datafetch/coins/price";
import { combineCoinLists } from "./datafetch/utils/coins";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("./database", () => ({
  executeWriteWork: vi.fn(),
  getLatestCommittedRefreshCreatedAt: vi.fn(),
}));

vi.mock("./data", () => ({
  fetchPortfolios: vi.fn(),
  queryCoinPrices: vi.fn(),
  queryStableCoins: vi.fn(),
}));

vi.mock("./configuration", () => ({
  getConfiguration: vi.fn(),
  getBlacklistCoins: vi.fn(),
  getPortfolioInputGeneration: vi.fn(),
  listAllCurrencyRates: vi.fn(),
  saveStableCoins: vi.fn(),
}));

vi.mock("./wallet", () => ({
  WalletAnalyzer: class {
    constructor(_listAssets: unknown) {}
  },
}));

vi.mock("./datafetch/coins/others", () => ({
  OthersAnalyzer: { wallet: "others" },
}));

vi.mock("./datafetch/utils/price", () => ({
  fetchStockPrices: vi.fn().mockResolvedValue({}),
}));

vi.mock("./license", () => ({
  isProVersion: vi.fn(),
}));

vi.mock("./ui-state/source-status-store", () => ({
  readStoredStatuses: vi.fn(() => []),
}));

vi.mock("./datafetch/utils/cache", () => ({
  getCacheGroupEpoch: vi.fn(() => 0),
  getMemoryCacheInstance: vi.fn(() => ({
    getCache: vi.fn(),
    setCache: vi.fn(),
  })),
}));

vi.mock("./entities/assets", () => ({
  ASSET_HANDLER: {
    listAssets: vi.fn(),
    listSymbolGroupedAssets: vi.fn(),
    saveCoinsToDatabase: vi.fn(),
  },
}));

vi.mock("./entities/transactions", () => ({
  TRANSACTION_HANDLER: {
    saveTransactions: vi.fn(),
  },
}));

let operation: RefreshOperation & { refreshCreatedAt: string };

function capturePayloads() {
  const payloads: Array<{ assets: Array<Record<string, unknown>>; txns: Array<Record<string, unknown>> }> = [];
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    expect(command).toBe("persist_refresh");
    payloads.push(args as never);
  });
  return payloads;
}

const others = md5("others");
const ibkr = md5("ibkr:q");

beforeEach(() => {
  vi.resetAllMocks();
  operation = { operationUuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", refreshCreatedAt: "2026-12-30T08:00:00.000Z" };
  vi.mocked(executeWriteWork).mockImplementation(async (callback) => callback({} as never));
  vi.mocked(getLatestCommittedRefreshCreatedAt).mockResolvedValue(undefined);
  vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([]);
  vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([]);
  vi.mocked(getConfiguration).mockResolvedValue({ configs: { groupUSD: false }, others: [] } as never);
  vi.mocked(getPortfolioInputGeneration).mockReturnValue(0);
  vi.mocked(getBlacklistCoins).mockResolvedValue([]);
  vi.mocked(saveStableCoins).mockResolvedValue(undefined as never);
  vi.mocked(listAllCurrencyRates).mockResolvedValue([{ currency: "HKD", rate: 8 }, { currency: "ALL", rate: 100 }] as never);
  vi.mocked(queryStableCoins).mockResolvedValue([]);
  vi.mocked(queryCoinPrices).mockResolvedValue({ USDT: 1, BTC: 100, HKD: 0.5, ALL: 3 });
  vi.mocked(fetchStockPrices).mockResolvedValue({ ALL: 40 });
  vi.mocked(isProVersion).mockResolvedValue({ isPro: false });
  vi.mocked(readStoredStatuses).mockReturnValue([]);
  vi.mocked(getMemoryCacheInstance).mockReturnValue({ getCache: vi.fn(), setCache: vi.fn(), deleteCache: vi.fn() } as never);
});

const fresh: WalletCoin[] = [
  { assetType: "fiat", wallet: "others", symbol: "HKD", amount: 800, price: { base: "usd", value: 1 / 8 } },
  { assetType: "crypto", wallet: "others", symbol: "HKD", amount: 10 },
  { assetType: "stock", wallet: "ibkr:q", symbol: "ALL", amount: 3 },
  { assetType: "fiat", wallet: "others", symbol: "ALL", amount: 1000, price: { base: "usd", value: 1 / 100 } },
  { assetType: "crypto", wallet: "others", symbol: "ALL", amount: 2 },
];

describe("fiat Others entries in a refresh", () => {
  it("keeps fiat, crypto and stock rows with one symbol apart in assets, prices and transactions", async () => {
    const payloads = capturePayloads();
    vi.mocked(fetchPortfolios).mockResolvedValue({ coins: fresh, failedSources: [] });
    await refreshAllData(() => undefined, {}, operation);

    const rows = payloads[0].assets.map((row) => [row.assetType, row.symbol, row.amount, row.price, row.value]);
    // Fiat goes to Rust in the stored form (stock "<CODE>..FIAT") that 0.9.32 also accepts.
    expect(rows).toEqual(expect.arrayContaining([
      ["stock", "HKD..FIAT", 800, 0.125, 100],
      ["crypto", "HKD", 10, 0.5, 5],
      ["stock", "ALL", 3, 40, 120],
      ["stock", "ALL..FIAT", 1000, 0.01, 10],
      ["crypto", "ALL", 2, 3, 6],
    ]));
    expect(payloads[0].assets.some((row) => row.assetType === "fiat")).toBe(false);
    expect(payloads[0].txns.some((txn) => txn.assetType === "fiat")).toBe(false);
    expect(rows).toHaveLength(5);
    expect(payloads[0].txns.map((txn) => [txn.assetType, txn.symbol, txn.txnType, txn.price])).toEqual(expect.arrayContaining([
      ["stock", "HKD..FIAT", "buy", 0.125],
      ["crypto", "HKD", "buy", 0.5],
      ["stock", "ALL", "buy", 40],
      ["stock", "ALL..FIAT", "buy", 0.01],
      ["crypto", "ALL", "buy", 3],
    ]));
    // Fiat is priced by its rate only: never sent to the coin or stock quote services.
    expect(vi.mocked(fetchStockPrices).mock.calls.flatMap(([symbols]) => symbols)).toEqual(["ALL"]);
    expect(vi.mocked(queryCoinPrices).mock.calls.flatMap(([symbols]) => symbols).filter((s: string) => s === "HKD")).toHaveLength(1);
  });

  it("keeps a sub-dollar fiat balance like broker cash instead of dropping it as dust", async () => {
    const payloads = capturePayloads();
    vi.mocked(fetchPortfolios).mockResolvedValue({ coins: [
      { assetType: "fiat", wallet: "others", symbol: "KRW", amount: 500, price: { base: "usd", value: 1 / 1400 } },
    ], failedSources: [] });
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads[0].assets).toEqual([expect.objectContaining({ assetType: "stock", symbol: "KRW..FIAT", amount: 500 })]);
  });

  it("records a removed fiat entry as a withdrawal at its last price, not a sale at a crypto quote", async () => {
    const payloads = capturePayloads();
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[
      { id: 1, uuid: "old", createdAt: "2026-12-29T00:00:00.000Z", assetType: "fiat", wallet: others,
        symbol: "HKD", amount: 800, price: 0.125, value: 100 },
      { id: 2, uuid: "old", createdAt: "2026-12-29T00:00:00.000Z", assetType: "crypto", wallet: others,
        symbol: "HKD", amount: 10, price: 0.5, value: 5 },
    ]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({ coins: [
      { assetType: "crypto", wallet: "others", symbol: "HKD", amount: 10 },
    ], failedSources: [] });
    await refreshAllData(() => undefined, {}, operation);
    // The closing zero row is the same marker a removed crypto or broker cash row gets.
    expect(payloads[0].assets.map((row) => [row.assetType, row.symbol, row.amount, row.price])).toEqual([
      ["crypto", "HKD", 10, 0.5], ["stock", "HKD..FIAT", 0, 0.125],
    ]);
    expect(payloads[0].txns).toEqual([expect.objectContaining({
      assetType: "stock", symbol: "HKD..FIAT", txnType: "withdraw", amount: 800, price: 0.125,
    })]);
  });

  const previousFiat = [
    { id: 1, uuid: "old", createdAt: "2026-12-29T00:00:00.000Z", assetType: "fiat", wallet: others,
      symbol: "HKD", amount: 800, price: 0.125, value: 100 },
    { id: 2, uuid: "old", createdAt: "2026-12-29T00:00:00.000Z", assetType: "crypto", wallet: others,
      symbol: "BTC", amount: 1, price: 100, value: 100 },
  ];

  it("carries a fiat holding at its latest snapshot price when no rate is available, with no transaction", async () => {
    const payloads = capturePayloads();
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([previousFiat] as never);
    vi.mocked(listAllCurrencyRates).mockRejectedValue(new Error("rate service down"));
    // What OthersAnalyzer emits when neither fresh nor stored rates have the code: no price.
    vi.mocked(fetchPortfolios).mockResolvedValue({ coins: [
      { assetType: "fiat", wallet: "others", symbol: "HKD", amount: 800 },
      { assetType: "crypto", wallet: "others", symbol: "BTC", amount: 1 },
    ], failedSources: [] });
    const result = await refreshAllData(() => undefined, {}, operation);

    expect(payloads[0].assets.map((row) => [row.assetType, row.symbol, row.amount, row.price, row.value])).toEqual(
      expect.arrayContaining([["stock", "HKD..FIAT", 800, 0.125, 100]]));
    expect(payloads[0].txns).toEqual([]);
    expect(result?.usedLastKnownData).toBe(true);
  });

  it("never withdraws a fiat holding because its rate was unavailable, even when the amount changed", async () => {
    const payloads = capturePayloads();
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([previousFiat] as never);
    vi.mocked(listAllCurrencyRates).mockResolvedValue([] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({ coins: [
      { assetType: "fiat", wallet: "others", symbol: "HKD", amount: 900 },
      { assetType: "crypto", wallet: "others", symbol: "BTC", amount: 1 },
    ], failedSources: [] });
    await refreshAllData(() => undefined, {}, operation);

    expect(payloads[0].assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ assetType: "stock", symbol: "HKD..FIAT", amount: 900, price: 0.125 }),
    ]));
    expect(payloads[0].txns.filter((txn) => txn.symbol === "HKD..FIAT")).toEqual([]);
  });

  it("leaves out a new fiat holding that has no rate and no earlier price, without any zero row", async () => {
    const payloads = capturePayloads();
    vi.mocked(listAllCurrencyRates).mockRejectedValue(new Error("rate service down"));
    vi.mocked(fetchPortfolios).mockResolvedValue({ coins: [
      { assetType: "fiat", wallet: "others", symbol: "HKD", amount: 800 },
      { assetType: "crypto", wallet: "others", symbol: "BTC", amount: 1 },
    ], failedSources: [] });
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads[0].assets.filter((row) => String(row.symbol).startsWith("HKD"))).toEqual([]);
    expect(payloads[0].txns.filter((txn) => String(txn.symbol).startsWith("HKD"))).toEqual([]);
  });

  it("keeps a fiat holding when the same code is on the hide list for tokens", async () => {
    const payloads = capturePayloads();
    vi.mocked(getBlacklistCoins).mockResolvedValue(["HKD"]);
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[
      previousFiat[0],
      { ...previousFiat[1], id: 3, symbol: "HKD", amount: 10, price: 0.5, value: 5 },
    ]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({ coins: [
      { assetType: "fiat", wallet: "others", symbol: "HKD", amount: 800, price: { base: "usd", value: 1 / 8 } },
      { assetType: "crypto", wallet: "others", symbol: "HKD", amount: 10 },
    ], failedSources: [] });
    await refreshAllData(() => undefined, {}, operation);
    const rows = payloads[0].assets.map((row) => [row.assetType, row.symbol]);
    expect(rows).toContainEqual(["stock", "HKD..FIAT"]);
    expect(rows).not.toContainEqual(["crypto", "HKD"]);
    expect(payloads[0].txns.filter((txn) => txn.symbol === "HKD..FIAT")).toEqual([]);
  });

  it("changes nothing for entries that only share a code with a fiat currency", async () => {
    const payloads = capturePayloads();
    vi.mocked(fetchPortfolios).mockResolvedValue({ coins: [
      { assetType: "crypto", wallet: "others", symbol: "HKD", amount: 10 },
      { assetType: "stock", wallet: "ibkr:q", symbol: "HKD", amount: 80, price: { base: "usd", value: 1 / 8 } },
    ], failedSources: [] });
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads[0].assets.map((row) => [row.assetType, row.symbol, row.value])).toEqual(expect.arrayContaining([
      ["crypto", "HKD", 5], ["stock", "HKD", 10],
    ]));
  });
});

describe("fiat Others entries in live values", () => {
  const saved = [
    { assetType: "fiat", wallet: others, symbol: "HKD", amount: 800, price: 0.125, value: 100 },
    { assetType: "crypto", wallet: others, symbol: "HKD", amount: 10, price: 0.4, value: 4 },
    { assetType: "stock", wallet: ibkr, symbol: "ALL", amount: 3, price: 30, value: 90 },
    { assetType: "fiat", wallet: others, symbol: "ALL", amount: 1000, price: 0.01, value: 10 },
  ].map((row, index) => ({ ...row, id: index + 1, uuid: "saved", createdAt: "2026-12-29T00:00:00.000Z" }));

  beforeEach(() => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([saved] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([saved] as never);
    vi.mocked(listAllCurrencyRates).mockResolvedValue([{ currency: "HKD", rate: 7.8125 }, { currency: "ALL", rate: 125 }] as never);
  });

  it("prices fiat from currency rates and keeps each same-symbol holding separate", async () => {
    const live = await queryRealTimeAssetsValue();
    expect(live.map((row) => [row.assetType, row.symbol, row.price])).toEqual(expect.arrayContaining([
      ["fiat", "HKD", 0.128], ["crypto", "HKD", 0.5], ["stock", "ALL", 40], ["fiat", "ALL", 0.008],
    ]));
    expect(live).toHaveLength(4);
    expect(vi.mocked(fetchStockPrices).mock.calls.flatMap(([symbols]) => symbols)).toEqual(["ALL"]);
  });

  it("keeps the saved fiat price and reports the result as partial when rates are unavailable", async () => {
    vi.mocked(listAllCurrencyRates).mockRejectedValue(new Error("rate service down"));
    const live = await queryRealTimeAssetsValue();
    expect(live).toEqual(expect.arrayContaining([
      expect.objectContaining({ assetType: "fiat", symbol: "HKD", price: 0.125, value: 100 }),
      expect.objectContaining({ assetType: "fiat", symbol: "ALL", price: 0.01, value: 10 }),
    ]));
    expect(live.partial).toBe(true);
  });
});
