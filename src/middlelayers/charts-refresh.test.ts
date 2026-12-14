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

describe("refresh amount noise", () => {
  const at = "2026-12-04T00:00:00.000Z";
  const wallet = md5("Main (2)");
  const before = (amount: number, price = 60_000, assetType: "crypto" | "stock" = "crypto", symbol = "BTC"): AssetModel => ({
    id: 1, uuid: "previous", createdAt: at, assetType, symbol, wallet, amount, price, value: amount * price,
  });
  const after = (amount: number, price = 60_000, assetType: "crypto" | "stock" = "crypto", symbol = "BTC") => ({
    wallet: "Main (2)", symbol, assetType, amount, price, usdValue: amount * price,
  });
  const diff = (oldAmount: number | undefined, nextAmount: number | undefined, price = 60_000,
    assetType: "crypto" | "stock" = "crypto", symbol = "BTC") =>
    generateTransactions("refresh", at, oldAmount === undefined ? [] : [before(oldAmount, price, assetType, symbol)],
      nextAmount === undefined ? [] : [after(nextAmount, price, assetType, symbol)], [],
      { [`${assetType}:${symbol}`]: price });

  it.each([
    ["buy", 1, 1 + 1e-13, 60_000, "crypto", "BTC", undefined],
    ["sell", 1, 1 - 1e-13, 60_000, "crypto", "BTC", undefined],
    ["buy drift", 1, 1 + 1e-7, 60_000, "crypto", "BTC", undefined],
    ["sell drift", 1, 1 - 1e-7, 60_000, "crypto", "BTC", undefined],
    ["buy", 100, 100 + 1e-7, 60_000, "crypto", "BTC", undefined],
    ["sell", 100, 100 - 1e-7, 60_000, "crypto", "BTC", undefined],
    ["buy", 1, 1 + 0.00001, 60_000, "crypto", "BTC", "buy"],
    ["sell", 1, 1 - 0.00001, 60_000, "crypto", "BTC", "sell"],
    ["stock buy", 1, 1.0003, 200, "stock", "AAPL", "buy"],
    ["token drift", 1, 1 + 1e-12, 0.0000001, "crypto", "TINY", undefined],
    ["unpriced move", 1, 1 + 1e-13, 0, "crypto", "BTC", "buy"],
  ] as const)("handles %s amounts", (_name, oldAmount, nextAmount, price, assetType, symbol, expectedType) => {
    const drafts = diff(oldAmount, nextAmount, price, assetType, symbol);
    expect(drafts.map((draft) => draft.txnType)).toEqual(expectedType ? [expectedType] : []);
  });

  it("keeps new and vanished holdings as transactions", () => {
    expect(diff(undefined, 0.00001)[0]).toMatchObject({ txnType: "buy", amount: 0.00001 });
    expect(diff(0.0001, 0)[0]).toMatchObject({ txnType: "sell", amount: 0.0001 });
    expect(diff(0.0001, undefined)[0]).toMatchObject({ txnType: "sell", amount: 0.0001 });
  });

  it("does not turn a disappearing sub-dollar row into a sale or withdrawal", () => {
    const dust = before(0.5, 1, "crypto", "DUST");
    expect(generateTransactions("refresh", at, [dust], [], [], { "crypto:DUST": 1 })).toEqual([]);
    expect(generateTransactions("refresh", at, [dust], [after(0, 1, "crypto", "DUST")],
      [], { "crypto:DUST": 1 })).toEqual([]);
  });

  it("keeps a vanished row with an unknown saved price eligible for a transaction", () => {
    const unknown = { ...before(0.5, 0, "crypto", "DUST"), value: 0 };
    expect(generateTransactions("refresh", at, [unknown], [], [], { "crypto:DUST": 1 }))
      .toEqual([expect.objectContaining({ symbol: "DUST", txnType: "sell" })]);
  });

  it("records no later transaction across all six three-source BTC orders or a matching tiny sale", () => {
    const sources = [0.1, 0.2, 0.3];
    const orders = [
      sources, [sources[0], sources[2], sources[1]], [sources[1], sources[0], sources[2]],
      [sources[1], sources[2], sources[0]], [sources[2], sources[0], sources[1]], [...sources].reverse(),
    ];
    let previous: AssetModel[] = [];
    for (const [day, ordered] of orders.entries()) {
      const [coin] = combineCoinLists(ordered.map((amount) => [{ wallet: "Main (2)", symbol: "BTC", assetType: "crypto", amount }]));
      const drafts = generateTransactions(`day-${day}`, at, previous,
        [{ ...coin, price: 60_000, usdValue: coin.amount * 60_000 }]);
      expect(drafts).toHaveLength(day === 0 ? 1 : 0);
      previous = [before(coin.amount)];
    }
    expect(diff(1, 1 - 1e-7)).toHaveLength(0);
  });

  it("ignores eight Main (2) refreshes while keeping Main (1)'s real buy and sell", () => {
    let main2 = 2.1e-7;
    for (const next of [2.1e-7, 2.05e-7, 1.98e-7, 1.92e-7, 1.85e-7, 1.78e-7, 1.7e-7, 1.6e-7]) {
      expect(diff(main2, next, 47_300)).toEqual([]);
      main2 = next;
    }
    const main1 = (amount: number, price: number) => ({
      ...before(amount, price), wallet: md5("Main (1)"),
    });
    const nextMain1 = (amount: number, price: number) => ({
      ...after(amount, price), wallet: "Main (1)",
    });
    expect(generateTransactions("refresh", at, [], [nextMain1(0.0008, 48_637.5)]))
      .toEqual([expect.objectContaining({ txnType: "buy", amount: 0.0008, price: 48_637.5 })]);
    expect(generateTransactions("refresh", at, [main1(0.0008, 48_637.5)], [nextMain1(0.0006, 43_750)]))
      .toEqual([expect.objectContaining({ txnType: "sell", amount: expect.closeTo(0.0002), price: 43_750 })]);
  });
});

let operation: RefreshOperation & { refreshCreatedAt: string };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((promiseResolve) => {
    resolve = promiseResolve;
  });
  return { promise, resolve };
}

function serializeWriteWork() {
  let writeQueue: Promise<void> = Promise.resolve();
  vi.mocked(executeWriteWork).mockImplementation((callback) => {
    const result = writeQueue.then(() => callback({} as never));
    writeQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  });
}

function mockCommittedRefreshMarkers() {
  let latestCommittedTimestamp: string | undefined;
  const payloads: Array<{
    operationUuid: string;
    createdAt: string;
    assets: unknown[];
    txns: unknown[];
  }> = [];
  vi.mocked(getLatestCommittedRefreshCreatedAt).mockImplementation(
    async () => latestCommittedTimestamp,
  );
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    expect(command).toBe("persist_refresh");
    const payload = args as (typeof payloads)[number];
    payloads.push(payload);
    latestCommittedTimestamp = payload.createdAt;
  });
  return payloads;
}

function mockCanonicalStablecoinDiff(
  beforeAmount: number,
  afterAmount: number,
  blacklistedSymbols: string[] = [],
) {
  const wallet = "wallet-a";
  const storedWallet = md5(wallet);
  vi.mocked(getConfiguration).mockResolvedValue({
    configs: { groupUSD: true },
  } as never);
  vi.mocked(queryStableCoins).mockResolvedValue(["USDT", "USDC"]);
  vi.mocked(getBlacklistCoins).mockResolvedValue(blacklistedSymbols);
  vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([
    [
      {
        id: 41,
        uuid: "old-snapshot",
        createdAt: "2026-07-13T01:02:03.000Z",
        assetType: "crypto",
        wallet: storedWallet,
        symbol: "USDC",
        amount: beforeAmount,
        value: beforeAmount,
        price: 1,
      },
    ],
  ] as never);
  vi.mocked(fetchPortfolios).mockResolvedValue({
    coins: [
      {
        assetType: "crypto",
        wallet,
        symbol: "USDT",
        amount: afterAmount,
        price: { base: "usd", value: 1 },
      },
    ],
    failedSources: [
      {
        analyzerName: "CEX Analyzer",
        walletIdentities: [wallet],
        error: "Binance maintenance",
      },
    ],
  } as never);

  return storedWallet;
}

afterEach(() => vi.restoreAllMocks());

beforeEach(() => {
  vi.resetAllMocks();
  operation = {
    operationUuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    refreshCreatedAt: "2026-07-14T08:09:10.123Z",
  };
  vi.mocked(executeWriteWork).mockImplementation(async (callback) =>
    callback({} as never),
  );
  vi.mocked(getLatestCommittedRefreshCreatedAt).mockResolvedValue(undefined);
  vi.mocked(invoke).mockResolvedValue(undefined);
  vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([]);
  vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([]);
  vi.mocked(getConfiguration).mockResolvedValue({
    configs: { groupUSD: false },
  } as never);
  vi.mocked(getPortfolioInputGeneration).mockReturnValue(0);
  vi.mocked(getBlacklistCoins).mockResolvedValue([]);
  vi.mocked(saveStableCoins).mockResolvedValue(undefined as never);
  vi.mocked(listAllCurrencyRates).mockResolvedValue([]);
  vi.mocked(queryStableCoins).mockResolvedValue([]);
  vi.mocked(queryCoinPrices).mockResolvedValue({ USDT: 1, BTC: 100 });
  vi.mocked(fetchStockPrices).mockResolvedValue({});
  vi.mocked(isProVersion).mockResolvedValue({ isPro: false });
  vi.mocked(readStoredStatuses).mockReturnValue([]);
});

describe("small holding save rule", () => {
  it("omits a new 0.4 USD coin without changing the snapshot transaction", async () => {
    const payloads = mockCommittedRefreshMarkers();
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "crypto", wallet: "wallet-a", symbol: "DUST", amount: 2,
        price: { base: "usd", value: 0.2 } }],
      failedSources: [],
    });
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads).toHaveLength(1);
    expect(payloads[0].assets).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "DUST" }),
    ]));
    expect(payloads[0].txns).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "DUST" }),
    ]));
  });

  it("keeps an existing 0.4 USD coin at its real amount and value", async () => {
    const payloads = mockCommittedRefreshMarkers();
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[
      { id: 1, uuid: "old", createdAt: "2026-07-13T00:00:00.000Z",
        assetType: "crypto", wallet: md5("wallet-a"), symbol: "DUST",
        amount: 2, price: 1, value: 2 },
    ]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "crypto", wallet: "wallet-a", symbol: "DUST", amount: 2,
        price: { base: "usd", value: 0.2 } }],
      failedSources: [],
    });
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads[0].assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "DUST", amount: 2, value: 0.4 }),
    ]));
  });

  it("records a zero quantity once and omits its repeated zero", async () => {
    const payloads = mockCommittedRefreshMarkers();
    const previous = { id: 1, uuid: "old", createdAt: "2026-07-13T00:00:00.000Z",
      assetType: "crypto" as const, wallet: md5("wallet-a"), symbol: "DUST",
      amount: 2, price: 1, value: 2 };
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[previous]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "crypto", wallet: "wallet-a", symbol: "DUST", amount: 0,
        price: { base: "usd", value: 1 } }],
      failedSources: [],
    });
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads[0].assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "DUST", amount: 0, value: 0 }),
    ]));
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{ ...previous, amount: 0, value: 0 }]] as never);
    await refreshAllData(() => undefined, {}, {
      operationUuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      refreshCreatedAt: "2026-07-15T08:09:10.123Z",
    });
    expect(payloads[1].assets).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "DUST" }),
    ]));
  });

  it.each([0.5, 60000])("keeps IBKR USD cash worth %s through refresh", async (amount) => {
    const payloads = mockCommittedRefreshMarkers();
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [
        { assetType: "stock", wallet: "ibkr:one", symbol: "USD", amount,
          price: { base: "usd", value: 1 } },
        { assetType: "crypto", wallet: "wallet-a", symbol: "USD", amount: 2,
          price: { base: "usd", value: 1 } },
      ],
      failedSources: [],
    });
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads[0].assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ assetType: "stock", wallet: md5("ibkr:one"),
        symbol: "USD", amount, price: 1, value: amount }),
    ]));
    expect(payloads[0].assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ assetType: "crypto", wallet: md5("wallet-a"),
        symbol: "USD", amount: 2, price: 1, value: 2 }),
    ]));
  });

  it.each(["EUR", "JPY", "CNY", "HKD"])("keeps small IBKR %s cash through refresh", async (symbol) => {
    const payloads = mockCommittedRefreshMarkers();
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "stock", wallet: "ibkr:one", symbol, amount: 0.5,
        price: { base: "usd", value: 1 } }],
      failedSources: [],
    });
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads[0].assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ assetType: "stock", symbol, amount: 0.5, value: 0.5 }),
    ]));
  });

  it("drops USDC below 1 USD and keeps custom price holdings", async () => {
    const payloads = mockCommittedRefreshMarkers();
    vi.mocked(getConfiguration).mockResolvedValue({
      configs: { groupUSD: false },
      others: [{ symbol: "CUSTOM", amount: 5,
        price: { kind: "manual", usd: 0.1, setAt: "2026-07-14T00:00:00.000Z" } }],
    } as never);
    vi.mocked(queryStableCoins).mockResolvedValue(["USDC"]);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [
        { assetType: "crypto", wallet: "wallet-a", symbol: "USDC", amount: 0.98,
          price: { base: "usd", value: 1 } },
        { assetType: "crypto", wallet: "wallet-b", symbol: "USDC", amount: 0.05,
          price: { base: "usd", value: 1 } },
        { assetType: "crypto", wallet: "others", symbol: "CUSTOM", amount: 5,
          price: { base: "usd", value: 0.1 } },
      ],
      failedSources: [],
    });
    await refreshAllData(() => undefined, {}, operation);
    expect((payloads[0].assets as Array<{ symbol: string }>).filter((row) => row.symbol === "USDC")).toEqual([]);
    expect(payloads[0].assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "CUSTOM", value: 0.5 }),
    ]));
  });

  it.each([true, false])("drops screenshot stablecoin dust in one refresh with previous dust %s", async (previousDust) => {
    const payloads = mockCommittedRefreshMarkers();
    const amounts = [0.02, 0.0001, 0.003, 0.04, 0.0251, 0.05];
    const symbols = ["USD₮0", "LISUSD", "USDT0", "VBUSDC", "USDG", "USDT"];
    const coins = symbols.map((symbol, index) => ({
      assetType: "crypto" as const, wallet: "wallet-a", symbol, amount: amounts[index],
      price: { base: "usd" as const, value: 1 },
    }));
    coins.push({ assetType: "crypto", wallet: "wallet-a", symbol: "PLUME",
      amount: 291.7, price: { base: "usd", value: 2.48 / 291.7 } });
    vi.mocked(queryStableCoins).mockResolvedValue(symbols);
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([coins
      .filter((coin) => previousDust || coin.symbol === "PLUME").map((coin, index) => ({
      id: index + 1, uuid: "old", createdAt: "2026-07-13T00:00:00.000Z",
      assetType: "crypto", wallet: md5("wallet-a"), symbol: coin.symbol,
      amount: coin.amount, price: coin.price.value, value: coin.amount * coin.price.value,
    }))] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({ coins, failedSources: [] });
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads[0].assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "USDT", amount: 0.05, value: 0.05 }),
      expect.objectContaining({ symbol: "PLUME", amount: 291.7, value: 2.48 }),
    ]));
    expect(payloads[0].assets).toHaveLength(2);
    expect((payloads[0].txns as Array<{ symbol: string }>).filter((row) => row.symbol !== "USDT")).toEqual([]);
  });

  it("saves a 5 to 0.05 stablecoin drop once, then drops it without another sale", async () => {
    const payloads = mockCommittedRefreshMarkers();
    const previous = { id: 1, uuid: "old", createdAt: "2026-07-13T00:00:00.000Z",
      assetType: "crypto" as const, wallet: md5("wallet-a"), symbol: "USDC",
      amount: 5, price: 1, value: 5 };
    vi.mocked(queryStableCoins).mockResolvedValue(["USDC"]);
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[previous]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "crypto", wallet: "wallet-a", symbol: "USDC",
        amount: 0.05, price: { base: "usd", value: 1 } }], failedSources: [],
    });
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads[0].assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "USDC", value: 0.05 }),
    ]));
    expect(payloads[0].txns).toEqual([
      expect.objectContaining({ symbol: "USDC", amount: 4.95, txnType: "sell" }),
    ]);
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      ...previous, uuid: operation.operationUuid, amount: 0.05, value: 0.05,
    }]] as never);
    await refreshAllData(() => undefined, {}, {
      operationUuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      refreshCreatedAt: "2026-07-15T08:09:10.123Z",
    });
    expect(payloads[1].assets).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "USDC" }),
    ]));
    expect(payloads[1].txns).toEqual([]);
  });

  it("drops USDC at 0.5 when its previous row was also under 1 USD", async () => {
    const payloads = mockCommittedRefreshMarkers();
    vi.mocked(queryStableCoins).mockResolvedValue(["USDC"]);
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "old", createdAt: "2026-07-13T00:00:00.000Z",
      assetType: "crypto", wallet: md5("wallet-a"), symbol: "USDC",
      amount: 0.6, price: 1, value: 0.6,
    }]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "crypto", wallet: "wallet-a", symbol: "USDC",
        amount: 0.5, price: { base: "usd", value: 1 } }], failedSources: [],
    });
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads[0].assets).toEqual([]);
    expect(payloads[0].txns).toEqual([]);
  });

  it.each([
    ["USDT", 0.05, true],
    ["usdt", 0.0005, true],
    ["USDT0", 0.02, false],
  ] as const)("saves %s worth %s only when exempt", async (symbol, amount, kept) => {
    const payloads = mockCommittedRefreshMarkers();
    vi.mocked(queryStableCoins).mockResolvedValue([symbol]);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "crypto", wallet: "wallet-a", symbol, amount,
        price: { base: "usd", value: 1 } }], failedSources: [],
    });
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads[0].assets).toEqual(kept
      ? [expect.objectContaining({ symbol, amount })] : []);
  });

  it("keeps zero USDT and records its amount change", async () => {
    const payloads = mockCommittedRefreshMarkers();
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[
      { id: 1, uuid: "old", createdAt: "2026-07-13T00:00:00.000Z",
        assetType: "crypto", wallet: md5("wallet-a"), symbol: "USDT",
        amount: 0.05, price: 1, value: 0.05 },
    ]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "crypto", wallet: "wallet-a", symbol: "USDT",
        amount: 0, price: { base: "usd", value: 1 } }], failedSources: [],
    });
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads[0].assets).toEqual([expect.objectContaining({ symbol: "USDT", amount: 0 })]);
    expect(payloads[0].txns).toEqual([
      expect.objectContaining({ symbol: "USDT", txnType: "sell", amount: 0.05 }),
    ]);
  });

  it("saves a token falling from 5 to 0.5 once, then drops the row without a sale", async () => {
    const payloads = mockCommittedRefreshMarkers();
    const previous = { id: 1, uuid: "old", createdAt: "2026-07-13T00:00:00.000Z",
      assetType: "crypto" as const, wallet: md5("wallet-a"), symbol: "TOKEN",
      amount: 5, price: 1, value: 5 };
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[previous]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "crypto", wallet: "wallet-a", symbol: "TOKEN",
        amount: 0.5, price: { base: "usd", value: 1 } }], failedSources: [],
    });
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads[0].assets).toEqual([expect.objectContaining({ symbol: "TOKEN", value: 0.5 })]);
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      ...previous, uuid: operation.operationUuid, amount: 0.5, value: 0.5,
    }]] as never);
    await refreshAllData(() => undefined, {}, {
      operationUuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      refreshCreatedAt: "2026-07-15T08:09:10.123Z",
    });
    expect(payloads[1].assets).toEqual([]);
    expect(payloads[1].txns).toEqual([]);
  });

  it("records a sale when a material holding falls below 0.001 and drops the dust", async () => {
    const payloads = mockCommittedRefreshMarkers();
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "old", createdAt: "2026-07-13T00:00:00.000Z",
      assetType: "crypto", wallet: md5("wallet-a"), symbol: "TOKEN",
      amount: 5, price: 1, value: 5,
    }]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "crypto", wallet: "wallet-a", symbol: "TOKEN",
        amount: 0.0005, price: { base: "usd", value: 1 } }], failedSources: [],
    });
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads[0].assets).toEqual([
      expect.objectContaining({ symbol: "TOKEN", amount: 0, value: 0 }),
    ]);
    expect(payloads[0].txns).toEqual([
      expect.objectContaining({ symbol: "TOKEN", txnType: "sell", amount: 5, price: 1 }),
    ]);
  });

  it("does not save a new zero BTC placeholder when its quote fails", async () => {
    const payloads = mockCommittedRefreshMarkers();
    vi.mocked(queryCoinPrices).mockResolvedValue({ USDT: 1 });
    vi.mocked(fetchPortfolios).mockResolvedValue({ coins: [], failedSources: [] });

    await refreshAllData(() => undefined, {}, operation);

    expect(payloads[0].assets).toEqual([]);
    expect(payloads[0].txns).toEqual([]);
  });

  it("drops a prior sub-dollar holding reported at zero without a transaction", async () => {
    const payloads = mockCommittedRefreshMarkers();
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "old", createdAt: "2026-07-13T00:00:00.000Z",
      assetType: "crypto", wallet: md5("wallet-a"), symbol: "USDC",
      amount: 0.5, price: 1, value: 0.5,
    }]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "crypto", wallet: "wallet-a", symbol: "USDC",
        amount: 0, price: { base: "usd", value: 1 } }], failedSources: [],
    });
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads[0].assets).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "USDC" }),
    ]));
    expect(payloads[0].txns).toEqual([]);
  });

  it("uses the previous amount and price when its stored value is invalid before dropping zero", async () => {
    const payloads = mockCommittedRefreshMarkers();
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "old", createdAt: "2026-07-13T00:00:00.000Z",
      assetType: "crypto", wallet: md5("wallet-a"), symbol: "TOKEN",
      amount: 0.5, price: 1, value: Number.NaN,
    }]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "crypto", wallet: "wallet-a", symbol: "TOKEN",
        amount: 0, price: { base: "usd", value: 1 } }], failedSources: [],
    });
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads[0].assets).toEqual([]);
    expect(payloads[0].txns).toEqual([]);
  });

  it.each([1, 0])("keeps a stored dust holding with saved price %s when its source fails", async (price) => {
    const payloads = mockCommittedRefreshMarkers();
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "old", createdAt: "2026-07-13T00:00:00.000Z",
      assetType: "crypto", wallet: md5("wallet-a"), symbol: "USDC",
      amount: 0.05, price, value: 0.05,
    }]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "crypto", wallet: "wallet-b", symbol: "BTC", amount: 1,
        price: { base: "usd", value: 100 } }],
      sourceResults: [
        { sourceId: "one", label: "Failed", walletIdentities: ["wallet-a"], status: "stale", coins: [] },
        { sourceId: "two", label: "Fresh", walletIdentities: ["wallet-b"], status: "ok", coins: [] },
      ],
      failedSources: [{ sourceId: "one", analyzerName: "Failed",
        walletIdentities: ["wallet-a"], error: "network", category: "network" }],
    } as never);
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads[0].assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "USDC", value: 0.05 }),
    ]));
    expect(payloads[0].txns).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "USDC" }),
    ]));
  });

  it("keeps stored dust when the current quote is zero", async () => {
    const payloads = mockCommittedRefreshMarkers();
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "old", createdAt: "2026-07-13T00:00:00.000Z",
      assetType: "crypto", wallet: md5("wallet-a"), symbol: "DUST",
      amount: 1, price: 0.5, value: 0.5,
    }]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "crypto", wallet: "wallet-a", symbol: "DUST",
        amount: 1, price: { base: "usd", value: 0 } }], failedSources: [],
    });
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads[0].assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "DUST", amount: 1, value: 0.5 }),
    ]));
    expect(payloads[0].txns).toEqual([]);
  });

  it("uses amount times price when the previous stored value is unavailable", async () => {
    const payloads = mockCommittedRefreshMarkers();
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "old", createdAt: "2026-07-13T00:00:00.000Z",
      assetType: "crypto", wallet: md5("wallet-a"), symbol: "DUST",
      amount: 2, price: 0.2, value: Number.NaN,
    }]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "crypto", wallet: "wallet-a", symbol: "DUST",
        amount: 2, price: { base: "usd", value: 0.2 } }], failedSources: [],
    });
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads[0].assets).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "DUST" }),
    ]));
    expect(payloads[0].txns).toEqual([]);
  });

  it.each([0, undefined, Number.NaN])(
    "keeps an under-dollar holding with previous price %s", async (price) => {
      const payloads = mockCommittedRefreshMarkers();
      vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
        id: 1, uuid: "old", createdAt: "2026-07-13T00:00:00.000Z",
        assetType: "crypto", wallet: md5("wallet-a"), symbol: "DUST",
        amount: 1, price, value: 0,
      }]] as never);
      vi.mocked(fetchPortfolios).mockResolvedValue({
        coins: [{ assetType: "crypto", wallet: "wallet-a", symbol: "DUST",
          amount: 1, price: { base: "usd", value: 0.5 } }], failedSources: [],
      });
      await refreshAllData(() => undefined, {}, operation);
      expect(payloads[0].assets).toEqual(expect.arrayContaining([
        expect.objectContaining({ symbol: "DUST", value: 0.5 }),
      ]));
    });

  it("keeps a coin rising from 0.5 to 3 USD", async () => {
    const payloads = mockCommittedRefreshMarkers();
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "old", createdAt: "2026-07-13T00:00:00.000Z",
      assetType: "crypto", wallet: md5("wallet-a"), symbol: "DUST",
      amount: 0.5, price: 1, value: 0.5,
    }]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "crypto", wallet: "wallet-a", symbol: "DUST",
        amount: 3, price: { base: "usd", value: 1 } }], failedSources: [],
    });
    await refreshAllData(() => undefined, {}, operation);
    expect(payloads[0].assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "DUST", value: 3 }),
    ]));
  });
});

describe("live partial prices", () => {
  it("does not mark unsupported-only dust partial", async () => {
    const rows = [
      { id: 1, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z",
        assetType: "crypto" as const, wallet: md5("wallet-a"), symbol: "BTC", amount: 1, price: 10000, value: 10000 },
      { id: 2, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z",
        assetType: "crypto" as const, wallet: md5("wallet-a"), symbol: "FOUR WIN", amount: 1, price: 0, value: 0.1 },
    ];
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([rows] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([rows] as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ BTC: 10000, USDT: 1 });

    const live = await queryRealTimeAssetsValue();

    expect(live.partial).toBe(false);
    expect(live.reason).toBeUndefined();
    expect(live.dustSymbols).toEqual([
      { symbol: "FOUR WIN", assetType: "crypto", lastValue: 0.1, reason: "unsupported" },
    ]);
  });

  it("skips only known unpriced dust in Live and refresh, while querying custom, material, and new holdings", async () => {
    let now = Date.parse("2026-11-18T00:00:00Z");
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const cacheEntries = new Map<string, { value: unknown; validUntil: number }>();
    vi.mocked(getMemoryCacheInstance).mockImplementation((group) => group === "missing-coin-prices"
      ? {
          getCache: (key: string) => {
            const entry = cacheEntries.get(key);
            return entry && entry.validUntil >= Date.now() ? entry.value : undefined;
          },
          setCache: (key: string, value: unknown, ttl: number) =>
            cacheEntries.set(key, { value, validUntil: Date.now() + ttl * 1000 }),
        } as never
      : { getCache: () => undefined, setCache: () => undefined } as never);
    vi.mocked(getConfiguration).mockResolvedValue({
      configs: { groupUSD: false },
      others: [{ symbol: "CUSTOM", amount: 1,
        price: { kind: "manual", usd: 0.1, setAt: "2026-11-15T00:00:00.000Z" } }],
    } as never);
    const row = (id: number, symbol: string, value: number, wallet = "wallet-a") => ({
      id, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z",
      assetType: "crypto" as const, wallet: md5(wallet), symbol, amount: 1, price: 0, value,
    });
    const rows = [row(1, "BTC", 10000), row(2, "DUST", 0.1), row(3, "BIG", 2),
      row(4, "CUSTOM", 0.1, "others")];
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([rows] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([rows] as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ BTC: 10000, USDT: 1 });

    await queryRealTimeAssetsValue();
    expect(vi.mocked(queryCoinPrices).mock.calls[0][0]).toContain("DUST");

    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([[...rows, row(5, "NEW", 0.1)]] as never);
    const second = await queryRealTimeAssetsValue();
    const secondRequest = vi.mocked(queryCoinPrices).mock.calls[1][0];
    expect(secondRequest).not.toContain("DUST");
    expect(secondRequest).toEqual(expect.arrayContaining(["BIG", "CUSTOM", "NEW"]));
    expect(second.dustSymbols).toContainEqual({
      symbol: "DUST", assetType: "crypto", lastValue: 0.1, reason: "skipped",
    });

    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [
        { assetType: "crypto", wallet: "wallet-a", symbol: "BTC", amount: 1 },
        { assetType: "crypto", wallet: "wallet-a", symbol: "DUST", amount: 1 },
        { assetType: "crypto", wallet: "wallet-a", symbol: "BIG", amount: 1 },
        { assetType: "crypto", wallet: "others", symbol: "CUSTOM", amount: 1 },
      ],
      failedSources: [],
    } as never);
    await refreshAllData(vi.fn(), {}, operation);
    expect(vi.mocked(queryCoinPrices).mock.calls[2][0]).not.toContain("DUST");

    now += 24 * 60 * 60 * 1000;
    await queryRealTimeAssetsValue();
    expect(vi.mocked(queryCoinPrices).mock.calls[3][0]).toContain("DUST");
  });

  it("keeps polling a small coin with a valid Others price when the coin is also in a wallet", async () => {
    const checked = new Map<string, number>();
    vi.mocked(getMemoryCacheInstance).mockImplementation((group) => group === "missing-coin-prices"
      ? { getCache: (key: string) => checked.get(key),
          setCache: (key: string, value: number) => { checked.set(key, value); } } as never
      : { getCache: () => undefined, setCache: () => undefined } as never);
    vi.mocked(getConfiguration).mockResolvedValue({
      configs: { groupUSD: false },
      others: [{ symbol: "XYZ", amount: 1,
        price: { kind: "manual", usd: 0.1, setAt: "2026-11-15T00:00:00.000Z" } }],
    } as never);
    const rows = [
      { id: 1, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z",
        assetType: "crypto" as const, wallet: md5("wallet-a"), symbol: "BTC", amount: 1, price: 10000, value: 10000 },
      { id: 2, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z",
        assetType: "crypto" as const, wallet: md5("others"), symbol: "XYZ", amount: 1, price: 0, value: 0.1 },
      { id: 3, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z",
        assetType: "crypto" as const, wallet: md5("wallet-a"), symbol: "XYZ", amount: 0.05, price: 0, value: 0.005 },
    ];
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([rows] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([[
      rows[0], { ...rows[1], amount: 1.05, value: 0.105 },
    ]] as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ BTC: 10000, USDT: 1 });

    await queryRealTimeAssetsValue();
    const second = await queryRealTimeAssetsValue();

    expect(vi.mocked(queryCoinPrices).mock.calls[1][0]).toContain("XYZ");
    expect(second.dustSymbols).not.toContainEqual(expect.objectContaining({
      symbol: "XYZ", reason: "skipped",
    }));
  });

  it("does not use blacklisted value to classify an active coin as dust", async () => {
    const checked = new Map<string, number>();
    vi.mocked(getMemoryCacheInstance).mockImplementation((group) => group === "missing-coin-prices"
      ? { getCache: (key: string) => checked.get(key),
          setCache: (key: string, value: number) => { checked.set(key, value); } } as never
      : { getCache: () => undefined, setCache: () => undefined } as never);
    const rows = [
      ["BTC", 100], ["DUST", 0.5], ["WHALE", 1_000_000],
    ].map(([symbol, value], index) => ({
      id: index + 1, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z",
      assetType: "crypto" as const, wallet: md5("wallet-a"), symbol, amount: 1, price: 0, value,
    }));
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([rows] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([rows] as never);
    vi.mocked(getBlacklistCoins).mockResolvedValue(["WHALE"]);
    vi.mocked(queryCoinPrices).mockResolvedValue({ BTC: 100, USDT: 1 });

    await queryRealTimeAssetsValue();
    const second = await queryRealTimeAssetsValue();

    expect(vi.mocked(queryCoinPrices).mock.calls[1][0]).toContain("DUST");
    expect(second.missingSymbols).toContainEqual({
      symbol: "DUST", assetType: "crypto", lastValue: 0.5,
    });
  });

  it("clears a no-price marker after a later query returns a price", async () => {
    const checked = new Map<string, number>();
    vi.mocked(getMemoryCacheInstance).mockImplementation((group) => group === "missing-coin-prices"
      ? { getCache: (key: string) => checked.get(key),
          setCache: (key: string, value: number) => { checked.set(key, value); },
          deleteCache: (key: string) => { checked.delete(key); } } as never
      : { getCache: () => undefined, setCache: () => undefined } as never);
    const rows = [
      { id: 1, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z",
        assetType: "crypto" as const, wallet: md5("wallet-a"), symbol: "BTC", amount: 1, price: 10000, value: 10000 },
      { id: 2, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z",
        assetType: "crypto" as const, wallet: md5("wallet-a"), symbol: "DUST", amount: 1, price: 0, value: 0.1 },
    ];
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([rows] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([rows] as never);
    vi.mocked(queryCoinPrices)
      .mockResolvedValueOnce({ BTC: 10000, USDT: 1 })
      .mockResolvedValue({ BTC: 10000, USDT: 1, DUST: 2 });

    await queryRealTimeAssetsValue();
    const materialRows = [rows[0], { ...rows[1], value: 2 }];
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([materialRows] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([materialRows] as never);
    await queryRealTimeAssetsValue();
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([rows] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([rows] as never);
    await queryRealTimeAssetsValue();

    expect(vi.mocked(queryCoinPrices).mock.calls[2][0]).toContain("DUST");
  });

  it("keeps unsupported symbols in the small group and identifies failed requests separately", async () => {
    const symbols = ["BTC", "SOL", "比特币", "FOUR WIN", "FAIL", "NOPRICE"];
    const rows = symbols.map((symbol, index) => ({
      id: index + 1, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z",
      assetType: "crypto" as const, wallet: md5("wallet-a"), symbol, amount: 1,
      price: symbol === "BTC" ? 1000 : 0, value: symbol === "BTC" ? 1000 : 2,
    }));
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([rows] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([rows] as never);
    const prices = { BTC: 1000, SOL: 10 };
    Object.defineProperty(prices, COIN_PRICE_ISSUES, {
      value: { unsupported: new Set(["比特币", "FOUR WIN"]), requestFailed: new Set(["FAIL"]) },
    });
    vi.mocked(queryCoinPrices).mockResolvedValue(prices);

    const live = await queryRealTimeAssetsValue();

    expect(live.missingCount).toBe(2);
    expect(live.missingSymbols).toEqual([
      { symbol: "FAIL", assetType: "crypto", lastValue: 2, reason: "requestFailed" },
      { symbol: "NOPRICE", assetType: "crypto", lastValue: 2 },
    ]);
    expect(live.dustSymbols).toEqual([
      { symbol: "FOUR WIN", assetType: "crypto", lastValue: 2, reason: "unsupported" },
      { symbol: "比特币", assetType: "crypto", lastValue: 2, reason: "unsupported" },
    ]);
  });

  function domSnapshot() {
    vi.mocked(getConfiguration).mockResolvedValue({
      configs: { groupUSD: false },
      erc20: { addresses: [
        { address: "0xMain1", alias: "Main(1)" },
        { address: "0xMain2", alias: "Main(2)" },
      ] },
      exchanges: [{ name: "binance", alias: "Main CEX",
        initParams: { apiKey: "fixture-key", secret: "fixture-secret" } }],
      stockConfig: { brokers: [{ name: "ibkr", alias: "Main IBKR",
        initParams: { token: "fixture-token", queryId: "fixture-query" } }] },
      others: [{ symbol: "CUSTOM", amount: 1,
        customPrice: { kind: "manual", usd: 3, setAt: "2026-11-15T00:00:00.000Z" } }],
    } as never);
    const rows = [
      ["crypto", "Main(1)", "ETH", 2, 100],
      ["crypto", "Main(2)", "PLUME", 3, 0],
      ["crypto", "Main(2)", "KAT", 4, 0],
      ["crypto", "binance", "USDT", 5, 1],
      ["stock", "ibkr:one", "USD", 6, 1],
      ["stock", "ibkr:one", "AAPL", 2, 10],
      ["stock", "ibkr:one", "EUR", 8, 0],
    ].map(([assetType, wallet, symbol, amount, price], index) => ({
      id: index + 1, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z",
      assetType, wallet: md5(String(wallet)), symbol, amount, price,
      value: symbol === "PLUME" ? 3 : symbol === "KAT" ? 4 : Number(amount) * Number(price),
    }));
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([rows] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([rows] as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ ETH: 110, USDT: 1 });
    vi.mocked(fetchStockPrices).mockResolvedValue({ AAPL: 12 });
    vi.mocked(listAllCurrencyRates).mockResolvedValue([{ currency: "EUR", rate: 0.8 }] as never);
    return rows;
  }

  it("keeps known cash and stocks when CoinGecko rejects the batch", async () => {
    domSnapshot();
    vi.mocked(queryCoinPrices).mockRejectedValue(new Error("CoinGecko 429"));
    const live = await queryRealTimeAssetsValue();
    expect(live.partial).toBe(true);
    expect(live.reason).toBe("rateLimited");
    expect(live).toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "USD", value: 6 }),
      expect.objectContaining({ symbol: "AAPL", value: 24 }),
    ]));
    expect(live.every((asset) => Number.isFinite(asset.value))).toBe(true);
  });

  it("does not call a known stock total complete when the price service failed", async () => {
    const saved = { id: 1, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z",
      assetType: "stock", wallet: md5("ibkr:one"), symbol: "USD", amount: 6, price: 1, value: 6 };
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[saved]] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([[saved]] as never);
    vi.mocked(queryCoinPrices).mockRejectedValue(new Error("CoinGecko 429"));

    const live = await queryRealTimeAssetsValue();

    expect(live).toContainEqual(expect.objectContaining({ symbol: "USD", value: 6 }));
    expect(live.reason).toBe("rateLimited");
    expect(live.partial).toBe(true);
  });

  it("reports the missing coin count when the quote call fails for a crypto holding", async () => {
    const saved = [
      { id: 1, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z",
        assetType: "crypto", wallet: md5("wallet-a"), symbol: "ETH", amount: 2, price: 100, value: 200 },
      { id: 2, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z",
        assetType: "stock", wallet: md5("ibkr:one"), symbol: "USD", amount: 6, price: 1, value: 6 },
    ];
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([saved] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([saved] as never);
    vi.mocked(queryCoinPrices).mockRejectedValue(new Error("coin prices unavailable"));

    const live = await queryRealTimeAssetsValue();

    expect(live.partial).toBe(true);
    expect(live.reason).toBe("pricesMissing");
    expect(live.missingCount).toBe(1);
  });

  it("counts a saved-price coin as missing while excluding saved-price dust", async () => {
    const rows = [
      { id: 1, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z", assetType: "crypto" as const,
        wallet: md5("wallet-a"), symbol: "BTC", amount: 1, price: 10000, value: 10000 },
      { id: 2, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z", assetType: "crypto" as const,
        wallet: md5("wallet-a"), symbol: "ETH", amount: 2, price: 100, value: 200 },
      { id: 3, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z", assetType: "crypto" as const,
        wallet: md5("wallet-a"), symbol: "DUST", amount: 1, price: 0.1, value: 0.1 },
    ];
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([rows] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([rows] as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ BTC: 10000, USDT: 1 });

    const live = await queryRealTimeAssetsValue();

    expect(live.partial).toBe(true);
    expect(live.reason).toBe("pricesMissing");
    expect(live.missingCount).toBe(1);
    expect(live.missingSymbols).toEqual([{ symbol: "ETH", assetType: "crypto", lastValue: 200 }]);
    expect(live.dustSymbols).toEqual([{ symbol: "DUST", assetType: "crypto", lastValue: 0.1 }]);
    expect(live).toContainEqual(expect.objectContaining({ symbol: "ETH", price: 100, value: 200 }));
  });

  it("keeps a fully priced stock total complete when the unused coin quote call fails", async () => {
    const saved = { id: 1, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z",
      assetType: "stock", wallet: md5("ibkr:one"), symbol: "USD", amount: 6, price: 1, value: 6 };
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[saved]] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([[saved]] as never);
    vi.mocked(queryCoinPrices).mockRejectedValue(new Error("coin prices unavailable"));

    const live = await queryRealTimeAssetsValue();

    expect(live).toContainEqual(expect.objectContaining({ symbol: "USD", value: 6 }));
    expect(live.partial).toBe(false);
    expect(live.reason).toBeUndefined();
    expect(live.missingCount).toBe(0);
  });

  it("shows missing PLUME and KAT without adding a zero or invented quote", async () => {
    domSnapshot();
    const live = await queryRealTimeAssetsValue();
    expect(live.partial).toBe(true);
    expect(live.missingCount).toBeGreaterThanOrEqual(2);
    expect(live.some((asset) => ["PLUME", "KAT"].includes(asset.symbol))).toBe(false);
    expect(live).toContainEqual(expect.objectContaining({ symbol: "ETH", price: 110, value: 220 }));
  });

  it("uses a configured manual quote for an Others coin absent from market prices", async () => {
    vi.mocked(getConfiguration).mockResolvedValue({ configs: { groupUSD: false },
      others: [{ symbol: "NOVA", amount: 2,
        price: { kind: "manual", usd: 3, setAt: "2026-11-15T00:00:00.000Z" } }] } as never);
    const saved = { id: 1, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z",
      assetType: "crypto", wallet: md5("others"), symbol: "NOVA", amount: 2, price: 2, value: 4 };
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[saved]] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([[saved]] as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ USDT: 1, BTC: 100 });

    const live = await queryRealTimeAssetsValue();

    expect(live).toContainEqual(expect.objectContaining({ symbol: "NOVA", price: 3, value: 6 }));
    expect(live.partial).toBe(false);
    expect(live.missingCount).toBe(0);
  });

  it("uses a configured follow quote for an Others coin absent from market prices", async () => {
    vi.mocked(getConfiguration).mockResolvedValue({ configs: { groupUSD: false },
      others: [{ symbol: "NOVA", amount: 2,
        price: { kind: "follow", assetType: "crypto", symbol: "BTC", ratio: 0.5 } }] } as never);
    const saved = { id: 1, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z",
      assetType: "crypto", wallet: md5("others"), symbol: "NOVA", amount: 2, price: 40, value: 80 };
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[saved]] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([[saved]] as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ USDT: 1, BTC: 100 });

    const live = await queryRealTimeAssetsValue();

    expect(live).toContainEqual(expect.objectContaining({ symbol: "NOVA", price: 50, value: 100 }));
    expect(live.partial).toBe(false);
  });

  it("uses the full saved value, not an Others rule, for a symbol shared with another wallet", async () => {
    vi.mocked(getConfiguration).mockResolvedValue({ configs: { groupUSD: false },
      others: [{ symbol: "NOVA", amount: 2,
        price: { kind: "manual", usd: 3, setAt: "2026-11-15T00:00:00.000Z" } }] } as never);
    const saved = [
      { id: 1, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z",
        assetType: "crypto", wallet: md5("others"), symbol: "NOVA", amount: 2, price: 2, value: 4 },
      { id: 2, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z",
        assetType: "crypto", wallet: md5("wallet-a"), symbol: "NOVA", amount: 1, price: 4, value: 4 },
    ];
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([saved] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([[{
      ...saved[0], amount: 3, value: 8,
    }]] as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ USDT: 1, BTC: 100 });

    const live = await queryRealTimeAssetsValue();

    expect(live.partial).toBe(true);
    expect(live.missingSymbols).toEqual([{ symbol: "NOVA", assetType: "crypto", lastValue: 8 }]);
    expect(live.missingCount).toBe(1);
    expect(live).toContainEqual(expect.objectContaining({ symbol: "NOVA", value: 8, price: 8 / 3 }));
    expect(live).not.toContainEqual(expect.objectContaining({ symbol: "NOVA", price: 3 }));
  });

  it("counts distinct unresolved symbols from three wallets and excludes dust", async () => {
    const symbols = ["BTC", "USDT", ...Array.from({ length: 17 }, (_, index) => `S${index}`), "DUST"];
    const rows = ["wallet-a", "wallet-b", "wallet-c"].flatMap((wallet, walletIndex) =>
      symbols.map((symbol, symbolIndex) => {
        const missingIndex = Number(symbol.slice(1));
        const unresolved = /^S[0-5]$/.test(symbol);
        const price = unresolved || symbol === "DUST" ? 0 : symbol === "BTC" ? 90 : symbol === "USDT" ? 1 : 2;
        const value = unresolved ? 60 - missingIndex * 10 : symbol === "DUST" ? 0.01 : price;
        return { id: walletIndex * 20 + symbolIndex + 1, uuid: "saved",
          createdAt: "2026-11-15T00:00:00.000Z", assetType: "crypto" as const,
          wallet: md5(wallet), symbol, amount: 1, price, value };
      }));
    const grouped = symbols.map((symbol) => {
      const matching = rows.filter((row) => row.symbol === symbol);
      return { ...matching[0], amount: 3, value: matching.reduce((sum, row) => sum + row.value, 0) };
    });
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([rows] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([grouped] as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({
      BTC: 100, USDT: 1,
      ...Object.fromEntries(Array.from({ length: 11 }, (_, index) => [`S${index + 6}`, 2])),
    });
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});

    const live = await queryRealTimeAssetsValue();

    expect(live.missingCount).toBe(6);
    expect(live.missingSymbols).toEqual([0, 1, 2, 3, 4, 5].map((index) => ({
      symbol: `S${index}`, assetType: "crypto", lastValue: 3 * (60 - index * 10),
    })));
    expect(live.dustSymbols).toEqual([{ symbol: "DUST", assetType: "crypto", lastValue: 0.03 }]);
    expect(live.missingShare).toBeCloseTo(630 / 969.03);
    expect(live).toContainEqual(expect.objectContaining({ symbol: "BTC", price: 100, value: 300 }));
    expect(live).toContainEqual(expect.objectContaining({ symbol: "S6", price: 2, value: 6 }));
    expect(live.some((asset) => ["S0", "S1", "S2", "S3", "S4", "S5", "DUST"].includes(asset.symbol))).toBe(false);
    expect(debug).toHaveBeenCalledOnce();
    expect(debug).toHaveBeenCalledWith("Live missing price symbols:", {
      noPrice: { count: 7, symbols: ["S0", "S1", "S2", "S3", "S4", "S5", "DUST"] },
      unsupported: { count: 0, symbols: [] },
      requestFailed: { count: 0, symbols: [] },
      skipped: { count: 0, symbols: [] },
    });
  });

  it("does not mark a dust-only missing quote partial", async () => {
    const rows = [
      { id: 1, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z", assetType: "crypto" as const,
        wallet: md5("wallet-a"), symbol: "BTC", amount: 1, price: 10000, value: 10000 },
      { id: 2, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z", assetType: "crypto" as const,
        wallet: md5("wallet-a"), symbol: "DUST", amount: 1, price: 0, value: 0.1 },
    ];
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([rows] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([rows] as never);

    const live = await queryRealTimeAssetsValue();

    expect(live.partial).toBe(false);
    expect(live.reason).toBeUndefined();
    expect(live.missingCount).toBe(0);
    expect(live.dustSymbols).toEqual([{ symbol: "DUST", assetType: "crypto", lastValue: 0.1 }]);
  });

  it("keeps a failed quote request partial and uncached even when saved prices cover the total", async () => {
    const rows = [
      { id: 1, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z", assetType: "crypto" as const,
        wallet: md5("wallet-a"), symbol: "BTC", amount: 1, price: 10000, value: 10000 },
      { id: 2, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z", assetType: "crypto" as const,
        wallet: md5("wallet-a"), symbol: "DUST", amount: 1, price: 0, value: 0.1 },
    ];
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([rows] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([rows] as never);
    vi.mocked(queryCoinPrices).mockRejectedValue(new Error("generic quote error"));
    const entries = new Map<string, unknown>();
    vi.mocked(getMemoryCacheInstance).mockReturnValue({
      getCache: (key: string) => entries.get(key),
      setCache: (key: string, value: unknown) => { entries.set(key, value); },
    } as never);

    const live = await queryRealTimeAssetsValue();
    await queryRealTimeAssetsValue();

    expect(live.partial).toBe(true);
    expect(live.reason).toBe("pricesMissing");
    expect(live.missingCount).toBe(1);
    expect(live.missingSymbols).toEqual([{ symbol: "BTC", assetType: "crypto", lastValue: 10000, reason: "requestFailed" }]);
    expect(live.dustSymbols).toEqual([{ symbol: "DUST", assetType: "crypto", lastValue: 0.1, reason: "requestFailed" }]);
    expect(live).toContainEqual(expect.objectContaining({ symbol: "BTC", price: 10000 }));
    expect(queryCoinPrices).toHaveBeenCalledTimes(2);
    expect(entries.size).toBe(0);
  });

  it("counts an unpriced coin with unknown snapshot value as missing, not dust", async () => {
    const rows = [
      { id: 1, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z", assetType: "crypto" as const,
        wallet: md5("wallet-a"), symbol: "BTC", amount: 1, price: 100, value: 100 },
      { id: 2, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z", assetType: "crypto" as const,
        wallet: md5("wallet-a"), symbol: "UNKNOWN", amount: 1000, price: 0, value: 0 },
    ];
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([rows] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([rows] as never);

    const live = await queryRealTimeAssetsValue();

    expect(live.partial).toBe(true);
    expect(live.reason).toBe("pricesMissing");
    expect(live.missingCount).toBe(1);
    expect(live.missingSymbols).toEqual([{ symbol: "UNKNOWN", assetType: "crypto", lastValue: 0 }]);
    expect(live.dustSymbols).toEqual([]);
    expect(live.missingShare).toBeUndefined();
  });

  it("does not price a grouped holding from only its first wallet", async () => {
    const rows = [
      { id: 1, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z", assetType: "crypto" as const,
        wallet: md5("wallet-a"), symbol: "NOVA", amount: 2, price: 2, value: 4 },
      { id: 2, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z", assetType: "crypto" as const,
        wallet: md5("wallet-b"), symbol: "NOVA", amount: 1, price: 0, value: 10 },
      { id: 3, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z", assetType: "crypto" as const,
        wallet: md5("wallet-a"), symbol: "BTC", amount: 1, price: 100, value: 100 },
    ];
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([rows] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([[
      { ...rows[0], amount: 3, value: 14 }, rows[2],
    ]] as never);

    const live = await queryRealTimeAssetsValue();

    expect(live.missingSymbols).toEqual([{ symbol: "NOVA", assetType: "crypto", lastValue: 14 }]);
    expect(live).not.toContainEqual(expect.objectContaining({ symbol: "NOVA" }));
    expect(live).toContainEqual(expect.objectContaining({ symbol: "BTC", price: 100 }));
  });

  it("uses a valid saved per-wallet price even when the saved value rounded to zero", async () => {
    const rows = [
      { id: 1, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z", assetType: "crypto" as const,
        wallet: md5("wallet-a"), symbol: "NOVA", amount: 1, price: 2, value: 0 },
      { id: 2, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z", assetType: "crypto" as const,
        wallet: md5("wallet-b"), symbol: "NOVA", amount: 1, price: 4, value: 4 },
    ];
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([rows] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([[
      { ...rows[0], amount: 2, value: 4 },
    ]] as never);

    const live = await queryRealTimeAssetsValue();

    expect(live.missingCount).toBe(1);
    expect(live.missingSymbols).toEqual([{ symbol: "NOVA", assetType: "crypto", lastValue: 4 }]);
    expect(live).toContainEqual(expect.objectContaining({ symbol: "NOVA", amount: 2, price: 3, value: 6 }));
  });

  it("bases missing value on the grouped snapshot when snapshots share a timestamp", async () => {
    const latest = [
      { id: 3, uuid: "latest", createdAt: "2026-11-15T00:00:00.000Z", assetType: "crypto" as const,
        wallet: md5("wallet-a"), symbol: "BTC", amount: 1, price: 100, value: 100 },
      { id: 4, uuid: "latest", createdAt: "2026-11-15T00:00:00.000Z", assetType: "crypto" as const,
        wallet: md5("wallet-a"), symbol: "KAT", amount: 1, price: 0, value: 20 },
    ];
    const older = latest.map((row, index) => ({
      ...row, id: index + 1, uuid: "older", value: 999,
    }));
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([latest, older] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([latest, older] as never);

    const live = await queryRealTimeAssetsValue();

    expect(live.missingSymbols).toEqual([{ symbol: "KAT", assetType: "crypto", lastValue: 20 }]);
    expect(live.missingShare).toBeCloseTo(20 / 120);
  });

  it("keeps coin and cash values when a stock quote fails", async () => {
    domSnapshot();
    vi.mocked(fetchStockPrices).mockRejectedValue(new Error("stock service unavailable"));
    const live = await queryRealTimeAssetsValue();
    expect(live.partial).toBe(true);
    expect(live).toContainEqual(expect.objectContaining({ symbol: "ETH", value: 220 }));
    expect(live).toContainEqual(expect.objectContaining({ symbol: "USD", value: 6 }));
  });

  it("shows a stock rate limit when coin and stock price requests both fail", async () => {
    domSnapshot();
    vi.mocked(queryCoinPrices).mockRejectedValue(new Error("coin prices unavailable"));
    vi.mocked(fetchStockPrices).mockRejectedValue(new Error("stock service 429"));

    const live = await queryRealTimeAssetsValue();

    expect(live.reason).toBe("rateLimited");
    expect(live.partial).toBe(true);
  });

  it("excludes non-USD cash when exchange rates fail", async () => {
    domSnapshot();
    vi.mocked(listAllCurrencyRates).mockRejectedValue(new Error("rates unavailable"));
    const live = await queryRealTimeAssetsValue();
    expect(live.partial).toBe(true);
    expect(live.reason).toBe("rateUnavailable");
    expect(live.some((asset) => asset.symbol === "EUR")).toBe(false);
    expect(live.every((asset) => Number.isFinite(asset.value))).toBe(true);
  });

  it.each(["IBKR token expired", "IBKR rate limited"])("marks a saved %s source partial", async (detail) => {
    domSnapshot();
    vi.mocked(readStoredStatuses).mockReturnValue([{
      sourceId: "stock:0", label: "IBKR", status: "stale", kind: "broker", provider: "IBKR",
      detail, category: detail.includes("expired") ? "auth" : "rateLimit",
    }]);
    const live = await queryRealTimeAssetsValue();
    expect(live.partial).toBe(true);
    expect(live.reason).toBe(detail.includes("expired") ? "ibkrToken" : "rateLimited");
    expect(live.some((asset) => asset.symbol === "ETH")).toBe(true);
  });

  it("marks a partially reported exchange source partial", async () => {
    domSnapshot();
    vi.mocked(queryCoinPrices).mockResolvedValue({ ETH: 110, PLUME: 2, KAT: 3, USDT: 1 });
    vi.mocked(readStoredStatuses).mockReturnValue([{
      sourceId: "cex:0", label: "Binance", status: "partial", kind: "exchange", provider: "Binance",
      partial: { category: "network", endpoints: ["Earn"] },
    }]);
    const live = await queryRealTimeAssetsValue();
    expect(live.partial).toBe(true);
    expect(live.reason).toBe("partialSource");
  });

  it("caches complete prices despite a stored source error", async () => {
    domSnapshot();
    vi.mocked(queryCoinPrices).mockResolvedValue({ ETH: 110, PLUME: 2, KAT: 3, USDT: 1 });
    vi.mocked(readStoredStatuses).mockReturnValue([{
      sourceId: "stock:0", label: "IBKR", status: "stale", kind: "broker", provider: "IBKR",
      detail: "IBKR token expired", category: "auth",
    }]);
    const entries = new Map<string, unknown>();
    vi.mocked(getMemoryCacheInstance).mockReturnValue({
      getCache: (key: string) => entries.get(key),
      setCache: (key: string, value: unknown) => { entries.set(key, value); },
    } as never);

    const first = await queryRealTimeAssetsValue();
    const second = await queryRealTimeAssetsValue();

    expect(first.partial).toBe(true);
    expect(first.reason).toBe("ibkrToken");
    expect(first.missingCount).toBe(0);
    expect(second).toBe(first);
    expect(queryCoinPrices).toHaveBeenCalledTimes(1);
  });

  it("does not call a zero-value BTC placeholder a known portfolio price", async () => {
    const rows = [{ id: 1, uuid: "saved", createdAt: "2026-11-15T00:00:00.000Z",
      assetType: "crypto", wallet: md5("Main(1)"), symbol: "PLUME", amount: 3, price: 0, value: 0 }];
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([rows] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([rows] as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ BTC: 100, USDT: 1 });
    await expect(queryRealTimeAssetsValue()).rejects.toThrow("pricesMissing");
  });
});

describe("live broker cash prices", () => {
  it("prices USD cash at one, quotes real stocks, and matches the refresh total", async () => {
    const saved = [
      { id: 1, uuid: "before", createdAt: "2026-07-13T01:02:03.000Z",
        assetType: "stock", wallet: md5("ibkr:one"), symbol: "USD", amount: 4, value: 4, price: 1 },
      { id: 2, uuid: "before", createdAt: "2026-07-13T01:02:03.000Z",
        assetType: "stock", wallet: md5("ibkr:one"), symbol: "AMD", amount: 10, value: 80, price: 8 },
      { id: 3, uuid: "before", createdAt: "2026-07-13T01:02:03.000Z",
        assetType: "crypto", wallet: md5("wallet-b"), symbol: "BTC", amount: 1, value: 90, price: 90 },
    ];
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([saved] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([saved] as never);
    vi.mocked(fetchStockPrices).mockResolvedValue({ USD: 366.21, AMD: 10 });
    const live = await queryRealTimeAssetsValue();
    expect(live).toContainEqual(expect.objectContaining({ symbol: "USD", price: 1, value: 4 }));
    expect(live).toContainEqual(expect.objectContaining({ symbol: "AMD", price: 10, value: 100 }));
    expect(fetchStockPrices).toHaveBeenCalled();
    expect(vi.mocked(fetchStockPrices).mock.calls.every(([symbols]) =>
      !symbols.includes("USD") && symbols.includes("AMD"))).toBe(true);

    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [
        { assetType: "stock", wallet: "ibkr:one", symbol: "USD", amount: 4, price: { base: "usd", value: 1 } },
        { assetType: "stock", wallet: "ibkr:one", symbol: "AMD", amount: 10 },
        { assetType: "crypto", wallet: "wallet-b", symbol: "BTC", amount: 1 },
      ],
      failedSources: [],
    } as never);
    await refreshAllData(vi.fn(), {}, operation);
    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{ value: number }>;
    };
    expect(live.reduce((sum, asset) => sum + asset.value, 0)).toBe(204);
    expect(payload.assets.reduce((sum, asset) => sum + asset.value, 0)).toBe(204);
  });

  it("persists stock quotes for currency ticker collisions even when rates exist", async () => {
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: ["AMD", "NIO", "TTD", "ALL", "TOP", "COP", "PEN", "MOP"].map((symbol) => ({
        assetType: "stock", wallet: "ibkr:one", symbol, amount: 2,
      })),
      failedSources: [],
    } as never);
    vi.mocked(fetchStockPrices).mockResolvedValue(Object.fromEntries(
      ["AMD", "NIO", "TTD", "ALL", "TOP", "COP", "PEN", "MOP"].map((symbol) => [symbol, 10]),
    ));
    vi.mocked(listAllCurrencyRates).mockResolvedValue(
      ["AMD", "NIO", "TTD", "ALL", "TOP", "COP", "PEN", "MOP"].map((currency) => ({ currency, rate: 100 })) as never,
    );

    await refreshAllData(vi.fn(), {}, operation);

    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{ symbol: string; price: number; value: number }>;
    };
    expect(payload.assets.filter((asset) => asset.symbol !== "BTC")).toEqual(
      ["AMD", "NIO", "TTD", "ALL", "TOP", "COP", "PEN", "MOP"].map((symbol) =>
        expect.objectContaining({ symbol, price: 10, value: 20 })),
    );
  });

  it("uses currency rates for EUR and HKD cash instead of stock quotes", async () => {
    const saved = [
      { id: 1, uuid: "before", createdAt: "2026-07-13T01:02:03.000Z",
        assetType: "stock", wallet: md5("ibkr:one"), symbol: "EUR", amount: 8, value: 8, price: 1 },
      { id: 2, uuid: "before", createdAt: "2026-07-13T01:02:03.000Z",
        assetType: "stock", wallet: md5("ibkr:one"), symbol: "HKD", amount: 78, value: 78, price: 1 },
    ];
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([saved] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([saved] as never);
    vi.mocked(listAllCurrencyRates).mockResolvedValue([
      { currency: "EUR", rate: 0.8 },
      { currency: "HKD", rate: 7.8 },
    ] as never);
    vi.mocked(fetchStockPrices).mockResolvedValue({ EUR: 200, HKD: 300 });

    const live = await queryRealTimeAssetsValue();

    expect(live).toContainEqual(expect.objectContaining({ symbol: "EUR", price: 1.25, value: 10 }));
    expect(live.find((asset) => asset.symbol === "HKD")?.price).toBeCloseTo(1 / 7.8);
    expect(live.find((asset) => asset.symbol === "HKD")?.value).toBeCloseTo(10);
    expect(fetchStockPrices).not.toHaveBeenCalled();
  });

  it.each([undefined, 0, -1])("uses the saved cash price when the EUR rate is %s", async (rate) => {
    const saved = [{ id: 1, uuid: "before", createdAt: "2026-07-13T01:02:03.000Z",
      assetType: "stock", wallet: md5("ibkr:one"), symbol: "EUR", amount: 8, value: 10, price: 1.25 }];
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([saved] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([saved] as never);
    vi.mocked(listAllCurrencyRates).mockResolvedValue(
      rate === undefined ? [] : [{ currency: "EUR", rate }] as never,
    );
    vi.mocked(fetchStockPrices).mockResolvedValue({ EUR: 200 });

    const live = await queryRealTimeAssetsValue();

    expect(live).toContainEqual(expect.objectContaining({ symbol: "EUR", price: 1.25, value: 10 }));
    expect(fetchStockPrices).not.toHaveBeenCalled();
  });

  it("does not use a crypto quote for cash when its currency rate is missing", async () => {
    const saved = [
      { id: 1, uuid: "before", createdAt: "2026-07-13T01:02:03.000Z",
        assetType: "stock", wallet: md5("ibkr:one"), symbol: "EUR", amount: 8, value: 10, price: 1.25 },
      { id: 2, uuid: "before", createdAt: "2026-07-13T01:02:03.000Z",
        assetType: "crypto", wallet: md5("wallet-b"), symbol: "EUR", amount: 1, value: 20, price: 20 },
    ];
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([saved] as never);
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([saved] as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ EUR: 30, BTC: 100, USDT: 1 });

    const live = await queryRealTimeAssetsValue();

    expect(live).toContainEqual(expect.objectContaining({ assetType: "stock", symbol: "EUR", price: 1.25, value: 10 }));
    expect(live).toContainEqual(expect.objectContaining({ assetType: "crypto", symbol: "EUR", price: 30, value: 30 }));
  });

  it("filters an unpriced cash row when neither a rate nor a saved price exists", async () => {
    vi.mocked(ASSET_HANDLER.listSymbolGroupedAssets).mockResolvedValue([[{
      id: 1, uuid: "before", createdAt: "2026-07-13T01:02:03.000Z",
      assetType: "stock", wallet: md5("ibkr:one"), symbol: "EUR", amount: 8, value: 0, price: 0,
    }]] as never);
    vi.mocked(fetchStockPrices).mockResolvedValue({ EUR: 200 });

    await expect(queryRealTimeAssetsValue()).rejects.toThrow("rateUnavailable");
    expect(fetchStockPrices).not.toHaveBeenCalled();
  });
});

describe("custom asset refresh prices", () => {
  it("queries a follow target and saves its ratio price only for the custom row", async () => {
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{
        assetType: "crypto", wallet: "others", symbol: "NOVA", amount: 10,
        customPrice: { kind: "follow", assetType: "crypto", symbol: "BTC", ratio: 0.5 },
      }],
      failedSources: [],
    } as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ BTC: 100, USDT: 1 });

    await refreshAllData(vi.fn(), {}, operation);

    expect(queryCoinPrices).toHaveBeenCalledWith(expect.arrayContaining(["NOVA", "BTC"]), { isPro: false });
    const payload = vi.mocked(invoke).mock.calls[0][1] as { assets: Array<{ symbol: string; price: number }> };
    expect(payload.assets).toContainEqual(expect.objectContaining({ symbol: "NOVA", price: 50 }));
  });

  it("does not save a zero row when an existing unpriced follow target has no quote", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 41, uuid: "old-snapshot", createdAt: "2026-07-13T01:02:03.000Z",
      assetType: "crypto", wallet: md5("others"), symbol: "NOVA",
      amount: 10, value: 0, price: 0,
    }]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{
        assetType: "crypto", wallet: "others", symbol: "NOVA", amount: 10,
        customPrice: { kind: "follow", assetType: "crypto", symbol: "MISSING", ratio: 1 },
      }],
      failedSources: [],
    } as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ USDT: 1, BTC: 100 });

    await refreshAllData(vi.fn(), {}, operation);

    const payload = vi.mocked(invoke).mock.calls[0][1] as { assets: Array<{ symbol: string }> };
    expect(payload.assets.map((asset) => asset.symbol)).not.toContain("NOVA");
  });
});

describe("generateTransactions", () => {
  it("uses the refresh timestamp and identity for new, changed, and removed assets", () => {
    const before = [
      {
        id: 11,
        uuid: "old-snapshot",
        createdAt: "2026-07-13T01:02:03.000Z",
        assetType: "crypto" as const,
        wallet: "wallet-a",
        symbol: "BTC",
        amount: 1,
        value: 100,
        price: 100,
      },
      {
        id: 12,
        uuid: "old-snapshot",
        createdAt: "2026-07-13T01:02:03.000Z",
        assetType: "stock" as const,
        wallet: "broker-a",
        symbol: "ACME",
        amount: 2,
        value: 40,
        price: 20,
      },
    ];
    const afterCoins = [
      {
        assetType: "crypto" as const,
        wallet: "md5:wallet-a",
        symbol: "BTC",
        amount: 3,
        usdValue: 330,
        price: 110,
      },
      {
        assetType: "crypto" as const,
        wallet: "md5:wallet-b",
        symbol: "SOL",
        amount: 4,
        usdValue: 600,
        price: 150,
      },
    ];

    const result = generateTransactions(
      operation.operationUuid,
      operation.refreshCreatedAt,
      before,
      afterCoins,
      [],
      { "stock:ACME": 20 },
    );

    expect(result).toEqual([
      {
        uuid: operation.operationUuid,
        assetType: "crypto",
        wallet: "wallet-a",
        symbol: "BTC",
        amount: 2,
        price: 110,
        txnType: "buy",
        txnCreatedAt: operation.refreshCreatedAt,
        createdAt: operation.refreshCreatedAt,
        updatedAt: operation.refreshCreatedAt,
      },
      {
        uuid: operation.operationUuid,
        assetType: "crypto",
        wallet: "wallet-b",
        symbol: "SOL",
        amount: 4,
        price: 150,
        txnType: "buy",
        txnCreatedAt: operation.refreshCreatedAt,
        createdAt: operation.refreshCreatedAt,
        updatedAt: operation.refreshCreatedAt,
      },
      {
        uuid: operation.operationUuid,
        assetType: "stock",
        wallet: "broker-a",
        symbol: "ACME",
        amount: 2,
        price: 20,
        txnType: "sell",
        txnCreatedAt: operation.refreshCreatedAt,
        createdAt: operation.refreshCreatedAt,
        updatedAt: operation.refreshCreatedAt,
      },
    ]);
    expect(result.every((transaction) => !("assetID" in transaction))).toBe(
      true,
    );
  });

  it("keeps a partial sale at the current holding price", () => {
    const before = [{
      id: 1, uuid: "before", createdAt: "2024-01-01T00:00:00.000Z",
      assetType: "crypto" as const, wallet: "wallet-a", symbol: "BTC",
      amount: 2, value: 200, price: 100,
    }];
    const after = [{
      assetType: "crypto" as const, wallet: "md5:wallet-a", symbol: "BTC",
      amount: 1, usdValue: 300, price: 300,
    }];
    const transactions = generateTransactions("after", "2024-01-02T00:00:00.000Z", before, after);
    expect(transactions).toMatchObject([{ symbol: "BTC", txnType: "sell", amount: 1, price: 300 }]);
  });

  it("flags a vanished position with no current quote using the previous positive price", () => {
    const before = [{
      id: 1, uuid: "before", createdAt: "2024-01-01T00:00:00.000Z",
      assetType: "crypto" as const, wallet: "wallet-a", symbol: "ETH",
      amount: 1, value: 100, price: 100,
    }];
    const transactions = generateTransactions("after", "2024-01-02T00:00:00.000Z", before, [], [], {});
    expect(transactions).toMatchObject([{ symbol: "ETH", txnType: "withdraw", amount: 1, price: 100 }]);
  });

  it("skips a vanished position when neither current nor previous price is usable", () => {
    const before = [{
      id: 1, uuid: "before", createdAt: "2024-01-01T00:00:00.000Z",
      assetType: "crypto" as const, wallet: "wallet-a", symbol: "ETH",
      amount: 1, value: 0, price: 0,
    }];
    expect(generateTransactions("after", "2024-01-02T00:00:00.000Z", before, [], [], {}))
      .toEqual([]);
  });

  it("derives a withdrawal price from previous value when its saved price is invalid", () => {
    const before = [{
      id: 1, uuid: "before", createdAt: "2024-01-01T00:00:00.000Z",
      assetType: "crypto" as const, wallet: "wallet-a", symbol: "ETH",
      amount: 2, value: 300, price: Number.NaN,
    }];
    expect(generateTransactions("after", "2024-01-02T00:00:00.000Z", before, [], [], {}))
      .toMatchObject([{ symbol: "ETH", txnType: "withdraw", price: 150 }]);
  });

  it.each([0, Number.NaN])("treats an invalid current quote %s as unavailable", (invalid) => {
    const before = [{
      id: 1, uuid: "before", createdAt: "2024-01-01T00:00:00.000Z",
      assetType: "crypto" as const, wallet: "wallet-a", symbol: "ETH",
      amount: 1, value: 100, price: 100,
    }];
    expect(generateTransactions("after", "2024-01-02T00:00:00.000Z", before, [],
      [], { "crypto:ETH": invalid })).toMatchObject([
      { symbol: "ETH", txnType: "withdraw", price: 100 },
    ]);
  });

  it("uses the known current stablecoin quote without assuming a peg", () => {
    const before = [{
      id: 1, uuid: "before", createdAt: "2024-01-01T00:00:00.000Z",
      assetType: "crypto" as const, wallet: "wallet-a", symbol: "USDC",
      amount: 100, value: 98, price: 0.98,
    }];
    expect(generateTransactions("after", "2024-01-02T00:00:00.000Z", before, [],
      [], { "crypto:USDC": 0.95 })).toMatchObject([
      { symbol: "USDC", txnType: "sell", price: 0.95 },
    ]);
    expect(generateTransactions("after", "2024-01-02T00:00:00.000Z", before, [],
      [], {})).toMatchObject([
      { symbol: "USDC", txnType: "withdraw", price: 0.98 },
    ]);
  });
});

describe("refreshAllData persistence", () => {
  it.each([
    [0.05, 0.025],
    [200, 100],
  ])("keeps a held quantity worth %s and its prior price when its quote is missing", async (value, price) => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[
      { id: 1, uuid: "before", createdAt: "2024-01-01T00:00:00.000Z",
        assetType: "crypto", wallet: md5("wallet-a"), symbol: "ETH",
        amount: 2, value, price },
    ]] as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ BTC: 100, USDT: 1 });
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "crypto", wallet: "wallet-a", symbol: "ETH", amount: 2 }],
      failedSources: [],
    } as never);

    await refreshAllData(vi.fn(), {}, operation);

    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{ symbol: string; amount: number; value: number; price: number }>;
      txns: Array<{ symbol: string }>;
      partial?: { missing: Array<{ wallet: string }> };
    };
    expect(payload.assets).toContainEqual(expect.objectContaining({
      symbol: "ETH", amount: 2, value, price,
    }));
    expect(payload.txns.some((txn) => txn.symbol === "ETH")).toBe(false);
    expect(payload.partial?.missing).toContainEqual(expect.objectContaining({ wallet: md5("wallet-a") }));
  });

  it("waits for a valid quote before recording a new holding", async () => {
    vi.mocked(queryCoinPrices).mockResolvedValue({ BTC: 100, USDT: 1 });
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "crypto", wallet: "wallet-a", symbol: "ETH", amount: 2 }],
      failedSources: [],
    } as never);

    const result = await refreshAllData(vi.fn(), {}, operation);

    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{ symbol: string; amount: number }>;
      txns: Array<{ symbol: string }>;
      partial?: { missing: Array<{ wallet: string }> };
    };
    expect(payload.assets.some((asset) => asset.symbol === "ETH")).toBe(false);
    expect(payload.txns.some((txn) => txn.symbol === "ETH")).toBe(false);
    expect(payload.partial).toBeUndefined();
    expect(result.usedLastKnownData).toBe(false);
  });

  it("records a buy at the first real quote after an unpriced refresh, without a gain", async () => {
    const payloads: Array<{
      operationUuid: string;
      createdAt: string;
      assets: Array<{ assetType: "crypto" | "stock"; wallet: string; symbol: string; amount: number; value: number; price: number }>;
      txns: Array<{ assetType: "crypto" | "stock"; wallet: string; symbol: string; amount: number; price: number; txnType: "buy"; txnCreatedAt: string }>;
      partial?: unknown;
    }> = [];
    vi.mocked(ASSET_HANDLER.listAssets).mockImplementation(async () => {
      const last = payloads.at(-1);
      return last ? [last.assets.map((asset, index) => ({
        ...asset, id: index + 1, uuid: last.operationUuid, createdAt: last.createdAt,
      }))] : [];
    });
    vi.mocked(invoke).mockImplementation(async (_command, args) => {
      payloads.push(args as (typeof payloads)[number]);
    });
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "crypto", wallet: "wallet-a", symbol: "ETH", amount: 2 }],
      failedSources: [],
    } as never);
    vi.mocked(queryCoinPrices)
      .mockResolvedValueOnce({ BTC: 100, USDT: 1 })
      .mockResolvedValueOnce({ BTC: 100, USDT: 1, ETH: 100 });

    await refreshAllData(vi.fn(), {}, operation);
    await refreshAllData(vi.fn(), {}, {
      operationUuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    });

    expect(payloads[0].assets.some((asset) => asset.symbol === "ETH")).toBe(false);
    expect(payloads[0].txns).toEqual([]);
    expect(payloads[1].assets).toContainEqual(expect.objectContaining({
      symbol: "ETH", amount: 2, value: 200, price: 100,
    }));
    expect(payloads[1].txns).toContainEqual(expect.objectContaining({
      symbol: "ETH", amount: 2, price: 100, txnType: "buy",
    }));
    const snapshots = payloads.map((payload) => ({
      createdAt: payload.createdAt,
      assets: payload.assets.map((asset, index) => ({
        ...asset, id: index + 1, uuid: payload.operationUuid, createdAt: payload.createdAt,
      })),
      transactions: payload.txns.map((transaction, index) => ({
        ...transaction, id: index + 1, assetID: index + 1, uuid: payload.operationUuid,
        createdAt: payload.createdAt, updatedAt: payload.createdAt,
      })),
    }));
    const profit = calculateSnapshotProfit(snapshots, {
      start: new Date(payloads[0].createdAt),
      end: new Date(payloads[1].createdAt),
    });
    expect(profit.total).toBe(0);
    expect(profit.unknownCoins).toEqual([]);
    const basis = calculateCostBasis(fromStoredTransactions(
      snapshots.flatMap((snapshot) => snapshot.transactions),
    ), { method: "FIFO" });
    expect(basis.openLots).toEqual([expect.objectContaining({ amount: 2, costBasis: 200 })]);
  });

  it.each([0.0005, 0])("does not dispose of a held dust or unpriced position at quote %s", async (quote) => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[
      { id: 1, uuid: "before", createdAt: "2024-01-01T00:00:00.000Z",
        assetType: "crypto", wallet: md5("wallet-a"), symbol: "RUG",
        amount: 1000, value: 500, price: 0.5 },
    ]] as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ BTC: 100, USDT: 1, ...(quote ? { RUG: quote } : {}) });
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "crypto", wallet: "wallet-a", symbol: "RUG", amount: 1000 }],
      failedSources: [],
    } as never);

    await refreshAllData(vi.fn(), {}, operation);

    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{ symbol: string; amount: number; value: number }>;
      txns: Array<{ symbol: string; wallet: string; amount: number; price: number; txnType: string }>;
    };
    expect(payload.assets).toContainEqual(expect.objectContaining({
      symbol: "RUG", amount: 1000, value: quote ? 0.5 : 500,
    }));
    expect(payload.txns.some((txn) => txn.symbol === "RUG")).toBe(false);
    const stored = [
      { id: 1, uuid: "buy", assetType: "crypto" as const, symbol: "RUG", wallet: md5("wallet-a"),
        amount: 1000, price: 0.5, txnType: "buy", txnCreatedAt: "2024-01-01T00:00:00.000Z" },
      ...payload.txns.filter((txn) => txn.symbol === "RUG").map((txn, index) => ({
        id: index + 2, uuid: operation.operationUuid, assetType: "crypto" as const, symbol: txn.symbol,
        wallet: txn.wallet, amount: txn.amount, price: txn.price, txnType: txn.txnType,
        txnCreatedAt: operation.refreshCreatedAt,
      })),
    ];
    const basis = calculateCostBasis(fromStoredTransactions(stored), { method: "FIFO" });
    expect(basis.disposals).toEqual([]);
    expect(basis.openLots).toEqual([expect.objectContaining({ amount: 1000, costBasis: 500 })]);
  });

  it("does not assume a stablecoin peg when its current quote is missing", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[
      {
        id: 1, uuid: "before", createdAt: "2024-01-01T00:00:00.000Z",
        assetType: "crypto", wallet: md5("wallet-a"), symbol: "USDC",
        amount: 100, value: 98, price: 0.98,
      },
    ]] as never);
    vi.mocked(queryStableCoins).mockResolvedValue(["USDC"]);
    vi.mocked(queryCoinPrices).mockResolvedValue({ BTC: 100, USDT: 1 });
    vi.mocked(fetchPortfolios).mockResolvedValue({ coins: [], failedSources: [] } as never);

    await refreshAllData(vi.fn(), {}, operation);

    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      txns: Array<{ symbol: string; txnType: string; price: number }>;
    };
    expect(payload.txns).toContainEqual(expect.objectContaining({
      symbol: "USDC", txnType: "withdraw", price: 0.98,
    }));
    expect(queryCoinPrices).toHaveBeenCalledWith(["USDC"], { isPro: false });
  });

  it("uses an explicit zero-balance row's current quote for its sale", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[
      {
        id: 1, uuid: "before", createdAt: "2024-01-01T00:00:00.000Z",
        assetType: "crypto", wallet: md5("wallet-a"), symbol: "ETH",
        amount: 1, value: 100, price: 100,
      },
    ]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{
        assetType: "crypto", wallet: "wallet-a", symbol: "ETH",
        amount: 0, price: { base: "usd", value: 200 },
      }],
      failedSources: [],
    } as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ BTC: 300, USDT: 1 });

    await refreshAllData(vi.fn(), {}, operation);

    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{ symbol: string; amount: number; price: number }>;
      txns: Array<{ symbol: string; txnType: string; price: number }>;
    };
    expect(payload.txns).toContainEqual(expect.objectContaining({
      symbol: "ETH", txnType: "sell", price: 200,
    }));
    expect(payload.assets).toContainEqual(expect.objectContaining({
      symbol: "ETH", amount: 0, price: 200,
    }));
  });

  it("persists a no-quote disappearance as an uncertain withdrawal at the last positive price", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[
      {
        id: 1, uuid: "before", createdAt: "2024-01-01T00:00:00.000Z",
        assetType: "crypto", wallet: md5("wallet-a"), symbol: "ETH",
        amount: 1, value: 100, price: 100,
      },
    ]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({ coins: [], failedSources: [] } as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ BTC: 100, USDT: 1 });

    await refreshAllData(vi.fn(), {}, operation);

    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{ symbol: string; amount: number; price: number }>;
      txns: Array<{ symbol: string; txnType: string; price: number }>;
    };
    expect(payload.txns).toContainEqual(expect.objectContaining({
      symbol: "ETH", txnType: "withdraw", price: 100,
    }));
    expect(payload.assets).toContainEqual(expect.objectContaining({
      symbol: "ETH", amount: 0, price: 100,
    }));
    expect(queryCoinPrices).toHaveBeenCalledWith(["ETH"], { isPro: false });
  });
  it("prices a whole BTC sale at today's quote in the persisted batch", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[
      {
        id: 1, uuid: "before", createdAt: "2024-01-01T00:00:00.000Z",
        assetType: "crypto", wallet: md5("wallet-a"), symbol: "BTC",
        amount: 1, value: 100, price: 100,
      },
    ]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{
        assetType: "crypto", wallet: "wallet-a", symbol: "USDT",
        amount: 300, price: { base: "usd", value: 1 },
      }],
      failedSources: [],
    } as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ BTC: 300, USDT: 1 });

    await refreshAllData(vi.fn(), {}, operation);

    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{ symbol: string; amount: number; price: number }>;
      txns: Array<{ symbol: string; txnType: string; amount: number; price: number }>;
    };
    expect(payload.txns).toContainEqual(expect.objectContaining({
      symbol: "BTC", txnType: "sell", amount: 1, price: 300,
    }));
    expect(payload.assets).toContainEqual(expect.objectContaining({
      symbol: "BTC", amount: 0, price: 300,
    }));
  });
  it("allocates distinct marker timestamps for concurrent empty refreshes in one wall-clock millisecond", async () => {
    vi.useFakeTimers();
    try {
      const wallClock = "2026-07-15T00:00:00.000Z";
      vi.setSystemTime(new Date(wallClock));
      serializeWriteWork();
      vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([]);
      vi.mocked(getBlacklistCoins).mockResolvedValue(["BTC"]);
      vi.mocked(fetchPortfolios).mockResolvedValue({
        coins: [],
        failedSources: [],
      } as never);
      const payloads = mockCommittedRefreshMarkers();

      await Promise.all([
        refreshAllData(vi.fn(), {}, {
          operationUuid: "55555555-5555-4555-8555-555555555555",
        }),
        refreshAllData(vi.fn(), {}, {
          operationUuid: "66666666-6666-4666-8666-666666666666",
        }),
      ]);

      expect(payloads.map(({ assets, txns }) => ({ assets, txns }))).toEqual([
        { assets: [], txns: [] },
        { assets: [], txns: [] },
      ]);
      expect(payloads.map(({ createdAt }) => createdAt)).toEqual([
        wallClock,
        "2026-07-15T00:00:00.001Z",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("allocates a later timestamp for a non-empty refresh started beside an empty refresh in the same millisecond", async () => {
    vi.useFakeTimers();
    try {
      const wallClock = "2026-07-15T00:00:00.000Z";
      vi.setSystemTime(new Date(wallClock));
      serializeWriteWork();
      vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([]);
      vi.mocked(getBlacklistCoins).mockResolvedValue(["BTC"]);
      const emptyFetch = deferred<{
        coins: WalletCoin[];
        failedSources: [];
      }>();
      const nonEmptyFetch = deferred<{
        coins: WalletCoin[];
        failedSources: [];
      }>();
      const emptyFetchStarted = deferred<void>();
      const nonEmptyFetchStarted = deferred<void>();
      vi.mocked(fetchPortfolios)
        .mockImplementationOnce(async () => {
          emptyFetchStarted.resolve();
          return emptyFetch.promise as never;
        })
        .mockImplementationOnce(async () => {
          nonEmptyFetchStarted.resolve();
          return nonEmptyFetch.promise as never;
        });
      const payloads = mockCommittedRefreshMarkers();

      const emptyRefresh = refreshAllData(vi.fn(), {}, {
        operationUuid: "77777777-7777-4777-8777-777777777777",
      });
      await emptyFetchStarted.promise;
      const nonEmptyRefresh = refreshAllData(vi.fn(), {}, {
        operationUuid: "88888888-8888-4888-8888-888888888888",
      });
      await nonEmptyFetchStarted.promise;

      emptyFetch.resolve({ coins: [], failedSources: [] });
      await emptyRefresh;
      nonEmptyFetch.resolve({
        coins: [
          {
            assetType: "crypto",
            wallet: "wallet-a",
            symbol: "ETH",
            amount: 1,
            price: { base: "usd", value: 100 },
          },
        ],
        failedSources: [],
      });
      await nonEmptyRefresh;

      expect(payloads[0]).toMatchObject({
        createdAt: wallClock,
        assets: [],
        txns: [],
      });
      expect(payloads[1]).toMatchObject({
        createdAt: "2026-07-15T00:00:00.001Z",
        assets: [expect.objectContaining({ symbol: "ETH", amount: 1 })],
        txns: [expect.objectContaining({ symbol: "ETH", txnType: "buy" })],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits behind an already queued configuration write before saving a partial snapshot", async () => {
    let writeQueue: Promise<void> = Promise.resolve();
    vi.mocked(executeWriteWork).mockImplementation((callback) => {
      const result = writeQueue.then(() => callback({} as never));
      writeQueue = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    });

    const oldConfig = {
      configs: { groupUSD: false },
      btc: { addresses: ["old-wallet"] },
    };
    const newConfig = {
      configs: { groupUSD: false },
      btc: { addresses: ["new-wallet"] },
    };
    let currentConfig = oldConfig;
    let portfolioInputGeneration = 7;
    vi.mocked(getConfiguration).mockImplementation(
      async () => currentConfig as never,
    );
    vi.mocked(getPortfolioInputGeneration).mockImplementation(
      () => portfolioInputGeneration,
    );

    const oldFetchCanReturn = deferred<void>();
    const oldFetchStarted = deferred<void>();
    const oldFetchReturned = deferred<void>();
    vi.mocked(fetchPortfolios).mockImplementation(async (config) => {
      const wallet = (config as never as typeof oldConfig).btc.addresses[0];
      if (wallet === "old-wallet") {
        oldFetchStarted.resolve();
        await oldFetchCanReturn.promise;
        oldFetchReturned.resolve();
        return {
          coins: [],
          failedSources: [
            {
              analyzerName: "Old Source",
              walletIdentities: ["old-wallet"],
              error: "old failure",
            },
          ],
        } as never;
      }
      return {
        coins: [],
        failedSources: [
          {
            analyzerName: "New Source",
            walletIdentities: ["new-wallet"],
            error: "new failure",
          },
        ],
      } as never;
    });

    const queueBlockerStarted = deferred<void>();
    const queueBlockerCanFinish = deferred<void>();
    const queueBlocker = executeWriteWork(async () => {
      queueBlockerStarted.resolve();
      await queueBlockerCanFinish.promise;
    });
    await queueBlockerStarted.promise;

    let configWriteStarted = false;
    const configWrite = executeWriteWork(async () => {
      configWriteStarted = true;
      portfolioInputGeneration += 1;
      currentConfig = newConfig;
      portfolioInputGeneration += 1;
    });

    let refreshSettled = false;
    const refresh = refreshAllData(vi.fn(), {}, operation).finally(() => {
      refreshSettled = true;
    });
    await oldFetchStarted.promise;

    oldFetchCanReturn.resolve();
    await oldFetchReturned.promise;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(refreshSettled).toBe(false);
    expect(configWriteStarted).toBe(false);
    expect(portfolioInputGeneration).toBe(7);

    queueBlockerCanFinish.resolve();
    await queueBlocker;
    await configWrite;
    await expect(refresh).resolves.toMatchObject({
      failedSources: [
        {
          analyzerName: "New Source",
          walletIdentities: ["new-wallet"],
          error: "new failure",
        },
      ],
      requiresDataSourceAction: false,
      persisted: true,
    });

    expect(fetchPortfolios).toHaveBeenCalledTimes(2);
    expect(fetchPortfolios).toHaveBeenNthCalledWith(
      1,
      oldConfig,
      expect.any(Function),
      expect.any(Object),
    );
    expect(fetchPortfolios).toHaveBeenNthCalledWith(
      2,
      newConfig,
      expect.any(Function),
      expect.any(Object),
    );
    expect(ASSET_HANDLER.listAssets).toHaveBeenCalledTimes(5);
    expect(invoke).toHaveBeenCalledOnce();
  });

  it("assigns commit-ordered timestamps when concurrent fetches finish in reverse order", async () => {
    vi.useFakeTimers();
    try {
      const wallClock = "2026-07-15T00:00:00.000Z";
      vi.setSystemTime(new Date(wallClock));
      let writeQueue: Promise<void> = Promise.resolve();
      vi.mocked(executeWriteWork).mockImplementation((callback) => {
        const result = writeQueue.then(() => callback({} as never));
        writeQueue = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      });

      let latestSnapshots: AssetModel[][] = [];
      vi.mocked(ASSET_HANDLER.listAssets).mockImplementation(
        async () => latestSnapshots,
      );
      const slowFetch = deferred<{
        coins: WalletCoin[];
        failedSources: [];
      }>();
      const fastFetch = deferred<{
        coins: WalletCoin[];
        failedSources: [];
      }>();
      const slowFetchStarted = deferred<void>();
      const fastFetchStarted = deferred<void>();
      vi.mocked(fetchPortfolios)
        .mockImplementationOnce(async () => {
          slowFetchStarted.resolve();
          return slowFetch.promise as never;
        })
        .mockImplementationOnce(async () => {
          fastFetchStarted.resolve();
          return fastFetch.promise as never;
        });

      const commits: Array<{
        operationUuid: string;
        createdAt: string;
      }> = [];
      vi.mocked(invoke).mockImplementation(async (_command, args) => {
        const payload = args as {
          operationUuid: string;
          createdAt: string;
          assets: Array<{
            assetType: "crypto" | "stock";
            wallet: string;
            symbol: string;
            amount: number;
            value: number;
            price: number;
          }>;
        };
        commits.push({
          operationUuid: payload.operationUuid,
          createdAt: payload.createdAt,
        });
        latestSnapshots = [
          payload.assets.map((asset, index) => ({
            ...asset,
            id: commits.length * 100 + index,
            uuid: payload.operationUuid,
            createdAt: payload.createdAt,
          })),
        ];
      });

      const slowOperation: RefreshOperation = {
        operationUuid: "11111111-1111-4111-8111-111111111111",
        refreshCreatedAt: "2026-07-15T00:00:00.001Z",
      };
      const fastOperation: RefreshOperation = {
        operationUuid: "22222222-2222-4222-8222-222222222222",
        refreshCreatedAt: "2026-07-15T00:00:00.002Z",
      };
      const slowRefresh = refreshAllData(vi.fn(), {}, slowOperation);
      await slowFetchStarted.promise;
      const fastRefresh = refreshAllData(vi.fn(), {}, fastOperation);
      await fastFetchStarted.promise;

      fastFetch.resolve({
        coins: [
          {
            assetType: "crypto",
            wallet: "wallet-a",
            symbol: "BTC",
            amount: 1,
            price: { base: "usd", value: 100 },
          },
        ],
        failedSources: [],
      });
      await fastRefresh;
      slowFetch.resolve({
        coins: [
          {
            assetType: "crypto",
            wallet: "wallet-a",
            symbol: "BTC",
            amount: 2,
            price: { base: "usd", value: 100 },
          },
        ],
        failedSources: [],
      });
      await slowRefresh;

      expect(commits.map(({ operationUuid }) => operationUuid)).toEqual([
        fastOperation.operationUuid,
        slowOperation.operationUuid,
      ]);
      expect(Date.parse(commits[0].createdAt)).toBeGreaterThanOrEqual(
        Date.parse(wallClock),
      );
      expect(Date.parse(commits[1].createdAt)).toBeGreaterThan(
        Date.parse(commits[0].createdAt),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("allocates distinct timestamps for concurrent commits in the same wall-clock millisecond", async () => {
    vi.useFakeTimers();
    try {
      const wallClock = "2026-07-15T00:00:00.000Z";
      vi.setSystemTime(new Date(wallClock));
      let writeQueue: Promise<void> = Promise.resolve();
      vi.mocked(executeWriteWork).mockImplementation((callback) => {
        const result = writeQueue.then(() => callback({} as never));
        writeQueue = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      });

      let latestSnapshots: AssetModel[][] = [];
      vi.mocked(ASSET_HANDLER.listAssets).mockImplementation(
        async () => latestSnapshots,
      );
      vi.mocked(fetchPortfolios)
        .mockResolvedValueOnce({
          coins: [
            {
              assetType: "crypto",
              wallet: "wallet-a",
              symbol: "BTC",
              amount: 1,
              price: { base: "usd", value: 100 },
            },
          ],
          failedSources: [],
        } as never)
        .mockResolvedValueOnce({
          coins: [
            {
              assetType: "crypto",
              wallet: "wallet-a",
              symbol: "BTC",
              amount: 2,
              price: { base: "usd", value: 100 },
            },
          ],
          failedSources: [],
        } as never);

      const committedTimestamps: string[] = [];
      vi.mocked(invoke).mockImplementation(async (_command, args) => {
        const payload = args as {
          operationUuid: string;
          createdAt: string;
          assets: Array<{
            assetType: "crypto" | "stock";
            wallet: string;
            symbol: string;
            amount: number;
            value: number;
            price: number;
          }>;
        };
        committedTimestamps.push(payload.createdAt);
        latestSnapshots = [
          payload.assets.map((asset, index) => ({
            ...asset,
            id: committedTimestamps.length * 100 + index,
            uuid: payload.operationUuid,
            createdAt: payload.createdAt,
          })),
        ];
      });

      const sameEarlyTimestamp = "2026-07-15T00:00:00.000Z";
      await Promise.all([
        refreshAllData(vi.fn(), {}, {
          operationUuid: "33333333-3333-4333-8333-333333333333",
          refreshCreatedAt: sameEarlyTimestamp,
        }),
        refreshAllData(vi.fn(), {}, {
          operationUuid: "44444444-4444-4444-8444-444444444444",
          refreshCreatedAt: sameEarlyTimestamp,
        }),
      ]);

      expect(committedTimestamps).toHaveLength(2);
      expect(committedTimestamps[0]).toBe(wallClock);
      expect(Date.parse(committedTimestamps[1])).toBe(
        Date.parse(committedTimestamps[0]) + 1,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses one complete legacy snapshot when multiple UUIDs share the latest timestamp", async () => {
    vi.useFakeTimers();
    try {
      const legacyTimestamp = "2026-07-15T00:00:00.000Z";
      vi.setSystemTime(new Date(legacyTimestamp));
      operation.refreshCreatedAt = legacyTimestamp;
      vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([
        [
          {
            id: 1,
            uuid: "legacy-a",
            createdAt: legacyTimestamp,
            assetType: "crypto",
            wallet: md5("wallet-a"),
            symbol: "BTC",
            amount: 10,
            value: 1000,
            price: 100,
          },
          {
            id: 2,
            uuid: "legacy-a",
            createdAt: legacyTimestamp,
            assetType: "crypto",
            wallet: md5("wallet-a"),
            symbol: "ETH",
            amount: 5,
            value: 50,
            price: 10,
          },
        ],
        [
          {
            id: 3,
            uuid: "legacy-b",
            createdAt: legacyTimestamp,
            assetType: "crypto",
            wallet: md5("wallet-a"),
            symbol: "BTC",
            amount: 20,
            value: 2000,
            price: 100,
          },
        ],
      ] as never);
      vi.mocked(fetchPortfolios).mockResolvedValue({
        coins: [
          {
            assetType: "crypto",
            wallet: "wallet-a",
            symbol: "BTC",
            amount: 21,
            price: { base: "usd", value: 100 },
          },
        ],
        failedSources: [],
      } as never);

      await refreshAllData(vi.fn(), {}, operation);

      const payload = vi.mocked(invoke).mock.calls[0][1] as {
        createdAt: string;
        txns: Array<{ symbol: string; amount: number; txnType: string }>;
      };
      expect(payload.createdAt).toBe("2026-07-15T00:00:00.001Z");
      expect(payload.txns).toEqual([
        expect.objectContaining({
          symbol: "BTC",
          amount: 1,
          txnType: "buy",
        }),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("diffs an equal canonical stablecoin baseline without synthetic trades", async () => {
    const storedWallet = mockCanonicalStablecoinDiff(10, 10);

    await refreshAllData(
      vi.fn(),
      {},
      operation,
    );

    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{ wallet: string; symbol: string; amount: number }>;
      txns: Array<{ symbol: string; amount: number; txnType: string }>;
    };
    expect(
      payload.assets.filter((asset) => asset.wallet === storedWallet),
    ).toEqual([
      expect.objectContaining({ symbol: "USDT", amount: 10 }),
    ]);
    expect(payload.txns).toEqual([]);
  });

  it("applies a canonical blacklist to the raw stablecoin baseline before diffing", async () => {
    const storedWallet = mockCanonicalStablecoinDiff(10, 10, ["USDT"]);

    await refreshAllData(
      vi.fn(),
      {},
      operation,
    );

    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{ wallet: string; symbol: string }>;
      txns: Array<{ wallet: string; symbol: string; txnType: string }>;
    };
    expect(
      payload.assets.some((asset) => asset.wallet === storedWallet),
    ).toBe(false);
    expect(
      payload.txns.some((transaction) => transaction.wallet === storedWallet),
    ).toBe(false);
  });

  it("emits one canonical stablecoin transaction for a real amount change", async () => {
    const storedWallet = mockCanonicalStablecoinDiff(10, 12);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ assetType: "crypto", wallet: "wallet-a", symbol: "USDT", amount: 12, price: { base: "usd", value: 1 } }],
      failedSources: [],
    } as never);

    await refreshAllData(
      vi.fn(),
      {},
      operation,
    );

    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{ wallet: string; symbol: string; amount: number }>;
      txns: Array<{
        wallet: string;
        symbol: string;
        amount: number;
        txnType: string;
      }>;
    };
    expect(
      payload.assets.filter((asset) => asset.wallet === storedWallet),
    ).toEqual([
      expect.objectContaining({ symbol: "USDT", amount: 12 }),
    ]);
    expect(payload.txns).toEqual([
      expect.objectContaining({
        wallet: storedWallet,
        symbol: "USDT",
        amount: 2,
        txnType: "buy",
      }),
    ]);
  });

  it("canonicalizes stablecoin identities before conservative failed-source fallback", async () => {
    const wallet = "wallet-a";
    const storedWallet = md5(wallet);
    vi.mocked(getConfiguration).mockResolvedValue({
      configs: { groupUSD: true },
    } as never);
    vi.mocked(queryStableCoins).mockResolvedValue(["USDT", "USDC"]);
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([
      [
        {
          id: 31,
          uuid: "old-snapshot",
          createdAt: "2026-07-13T01:02:03.000Z",
          assetType: "crypto",
          wallet: storedWallet,
          symbol: "USDT",
          amount: 10,
          value: 10,
          price: 1,
        },
      ],
    ] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [
        {
          assetType: "crypto",
          wallet,
          symbol: "USDC",
          amount: 5,
          price: { base: "usd", value: 1 },
        },
      ],
      failedSources: [
        {
          analyzerName: "CEX Analyzer",
          walletIdentities: [wallet],
          error: "Binance maintenance",
        },
      ],
    } as never);

    await refreshAllData(
      vi.fn(),
      {},
      operation,
    );

    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{
        assetType: string;
        wallet: string;
        symbol: string;
        amount: number;
      }>;
      txns: Array<{ symbol: string }>;
    };
    expect(
      payload.assets.filter(
        (asset) => asset.wallet === storedWallet && asset.symbol === "USDT",
      ),
    ).toEqual([
      expect.objectContaining({
        assetType: "crypto",
        amount: 10,
      }),
    ]);
    expect(payload.txns).toEqual([]);
  });

  it("canonicalizes every configured stablecoin without merging nonstable or blacklisted symbols", async () => {
    const wallet = "wallet-a";
    const storedWallet = md5(wallet);
    vi.mocked(getConfiguration).mockResolvedValue({
      configs: { groupUSD: true },
    } as never);
    vi.mocked(queryStableCoins).mockResolvedValue([
      "USDT",
      "USDC",
      "USDP",
      "DAI",
    ]);
    vi.mocked(getBlacklistCoins).mockResolvedValue(["DAI"]);
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [
        {
          assetType: "crypto",
          wallet,
          symbol: "USDP",
          amount: 2,
          price: { base: "usd", value: 1 },
        },
        {
          assetType: "crypto",
          wallet,
          symbol: "DAI",
          amount: 100,
          price: { base: "usd", value: 1 },
        },
        {
          assetType: "crypto",
          wallet,
          symbol: "ETH",
          amount: 3,
          price: { base: "usd", value: 20 },
        },
      ],
      failedSources: [],
    } as never);

    await refreshAllData(vi.fn(), {}, operation);

    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{
        wallet: string;
        symbol: string;
        amount: number;
      }>;
      txns: Array<{ symbol: string }>;
    };
    expect(
      payload.assets.filter((asset) => asset.wallet === storedWallet),
    ).toEqual([
      expect.objectContaining({ symbol: "USDT", amount: 2 }),
      expect.objectContaining({ symbol: "ETH", amount: 3 }),
    ]);
    expect(
      payload.assets.some((asset) => asset.symbol === "DAI"),
    ).toBe(false);
    expect(payload.txns.map((transaction) => transaction.symbol)).toEqual([
      "USDT",
      "ETH",
    ]);
  });

  it("uses only the baseline imported while network fetching is in flight", async () => {
    let barrierActive = false;
    let importCommitted = false;
    let writeQueue: Promise<void> = Promise.resolve();
    const baselineReads: Array<{
      barrierActive: boolean;
      importCommitted: boolean;
    }> = [];
    vi.mocked(executeWriteWork).mockImplementation((callback) => {
      const result = writeQueue.then(async () => {
        barrierActive = true;
        try {
          return await callback({} as never);
        } finally {
          barrierActive = false;
        }
      });
      writeQueue = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    });
    vi.mocked(ASSET_HANDLER.listAssets).mockImplementation(async () => {
      baselineReads.push({ barrierActive, importCommitted });
      const amount = importCommitted ? 20 : 10;
      return [
        [
          {
            id: amount,
            uuid: importCommitted ? "imported-snapshot" : "old-snapshot",
            createdAt: importCommitted
              ? "2026-07-14T07:00:00.000Z"
              : "2026-07-13T07:00:00.000Z",
            assetType: "crypto",
            wallet: "wallet-a",
            symbol: "BTC",
            amount,
            value: amount * 100,
            price: 100,
          },
        ],
      ] as never;
    });
    const networkFetch = deferred<{
      coins: Array<{
        assetType: "crypto";
        wallet: string;
        symbol: string;
        amount: number;
        price: { base: "usd"; value: number };
      }>;
      failedSources: Array<{
        analyzerName: string;
        walletIdentities: string[];
        error: string;
      }>;
    }>();
    vi.mocked(fetchPortfolios).mockReturnValue(networkFetch.promise as never);
    const refresh = refreshAllData(
      vi.fn(),
      {},
      operation,
    );
    await vi.waitFor(() => {
      expect(fetchPortfolios).toHaveBeenCalledTimes(1);
    });

    const concurrentImport = executeWriteWork(async () => {
      expect(barrierActive).toBe(true);
      importCommitted = true;
    });
    await concurrentImport;
    networkFetch.resolve({
      coins: [
        {
          assetType: "crypto",
          wallet: "md5:wallet-a",
          symbol: "BTC",
          amount: 5,
          price: { base: "usd", value: 100 },
        },
      ],
      failedSources: [
        {
          analyzerName: "CEX Analyzer",
          walletIdentities: ["wallet-a"],
          error: "Binance maintenance",
        },
      ],
    });
    await refresh;

    expect(fetchPortfolios).toHaveBeenCalledTimes(1);
    expect(baselineReads).toEqual([
      { barrierActive: false, importCommitted: true },
      { barrierActive: false, importCommitted: true },
      { barrierActive: true, importCommitted: true },
    ]);
    expect(invoke).toHaveBeenCalledWith("persist_refresh", {
      operationUuid: operation.operationUuid,
      createdAt: operation.refreshCreatedAt,
      assets: [
        expect.objectContaining({
          wallet: "wallet-a",
          symbol: "BTC",
          amount: 20,
          value: 2000,
        }),
      ],
      txns: [],
    });
  });

  it("discards remote data fetched with configuration replaced by an in-flight import", async () => {
    const oldConfig = {
      configs: { groupUSD: false },
      btc: { addresses: ["old-wallet"] },
    };
    const newConfig = {
      configs: { groupUSD: false },
      btc: { addresses: ["new-wallet"] },
    };
    let currentConfig = oldConfig;
    let portfolioInputGeneration = 4;
    vi.mocked(getConfiguration).mockImplementation(
      async () => currentConfig as never,
    );
    vi.mocked(getPortfolioInputGeneration).mockImplementation(
      () => portfolioInputGeneration,
    );
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([
      [
        {
          id: 61,
          uuid: "imported-snapshot",
          createdAt: "2026-07-14T07:00:00.000Z",
          assetType: "crypto",
          wallet: md5("new-wallet"),
          symbol: "BTC",
          amount: 5,
          value: 500,
          price: 100,
        },
      ],
    ] as never);

    const oldConfigurationFetch = deferred<{
      coins: Array<{
        assetType: "crypto";
        wallet: string;
        symbol: string;
        amount: number;
        price: { base: "usd"; value: number };
      }>;
      failedSources: [];
    }>();
    vi.mocked(fetchPortfolios).mockImplementation(async (config) => {
      const configuredWallet = (config as never as typeof oldConfig).btc
        .addresses[0];
      if (configuredWallet === "old-wallet") {
        return oldConfigurationFetch.promise as never;
      }
      return {
        coins: [
          {
            assetType: "crypto",
            wallet: "new-wallet",
            symbol: "BTC",
            amount: 7,
            price: { base: "usd", value: 100 },
          },
        ],
        failedSources: [],
      } as never;
    });

    const refresh = refreshAllData(vi.fn(), {}, operation);
    await vi.waitFor(() => {
      expect(fetchPortfolios).toHaveBeenCalledTimes(1);
    });

    await executeWriteWork(async () => {
      currentConfig = newConfig;
      portfolioInputGeneration += 1;
    });
    oldConfigurationFetch.resolve({
      coins: [
        {
          assetType: "crypto",
          wallet: "old-wallet",
          symbol: "BTC",
          amount: 99,
          price: { base: "usd", value: 100 },
        },
      ],
      failedSources: [],
    });

    await refresh;

    expect(fetchPortfolios).toHaveBeenCalledTimes(2);
    expect(fetchPortfolios).toHaveBeenNthCalledWith(
      1,
      oldConfig,
      expect.any(Function),
      expect.any(Object),
    );
    expect(fetchPortfolios).toHaveBeenNthCalledWith(
      2,
      newConfig,
      expect.any(Function),
      expect.any(Object),
    );
    expect(ASSET_HANDLER.listAssets).toHaveBeenCalledTimes(3);
    expect(invoke).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenCalledWith("persist_refresh", {
      operationUuid: operation.operationUuid,
      createdAt: operation.refreshCreatedAt,
      assets: [
        expect.objectContaining({
          wallet: md5("new-wallet"),
          symbol: "BTC",
          amount: 7,
        }),
      ],
      txns: [
        expect.objectContaining({
          wallet: md5("new-wallet"),
          symbol: "BTC",
          amount: 2,
          txnType: "buy",
        }),
      ],
    });
  });

  it("builds from the latest baseline and retries persistence inside one write barrier", async () => {
    let barrierActive = false;
    vi.mocked(executeWriteWork).mockImplementation(async (callback) => {
      barrierActive = true;
      try {
        return await callback({} as never);
      } finally {
        barrierActive = false;
      }
    });
    vi.mocked(ASSET_HANDLER.listAssets).mockImplementation(async () => {
      expect(barrierActive).toBe(vi.mocked(ASSET_HANDLER.listAssets).mock.calls.length === 2);
      return [
        [
          {
            id: 2,
            uuid: "latest-baseline",
            createdAt: "2026-07-14T01:02:03.000Z",
            assetType: "crypto",
            wallet: "wallet-a",
            symbol: "BTC",
            amount: 1,
            value: 100,
            price: 100,
          },
        ],
      ] as never;
    });
    vi.mocked(fetchPortfolios).mockImplementation(
      async (_config, addProgress) => {
        expect(barrierActive).toBe(false);
        addProgress(70);
        return {
          coins: [
            {
              assetType: "crypto",
              wallet: "md5:wallet-a",
              symbol: "BTC",
              amount: 2,
              price: { base: "usd", value: 100 },
            },
          ],
          failedSources: [],
        } as never;
      },
    );

    let committedPayload: unknown;
    vi.mocked(invoke)
      .mockImplementationOnce(async (_command, payload) => {
        expect(barrierActive).toBe(true);
        committedPayload = payload;
        throw new Error("persistence response lost");
      })
      .mockImplementationOnce(async (_command, payload) => {
        expect(barrierActive).toBe(true);
        expect(payload).toBe(committedPayload);
      });
    const retry = async <T,>(attempt: () => Promise<T>): Promise<T> => {
      try {
        return await attempt();
      } catch {
        expect(barrierActive).toBe(true);
        return attempt();
      }
    };

    const progressHistory: number[] = [];
    await refreshAllData(
      (progress) => progressHistory.push(progress),
      {},
      operation,
      retry,
    );

    expect(executeWriteWork).toHaveBeenCalledTimes(1);
    expect(ASSET_HANDLER.listAssets).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(vi.mocked(invoke).mock.calls[0][1]).toEqual(
      expect.objectContaining({
        txns: [
          expect.objectContaining({
            symbol: "BTC",
            amount: 1,
            txnType: "buy",
          }),
        ],
      }),
    );
    expect(progressHistory.at(-1)).toBe(100);
    expect(
      progressHistory.every(
        (progress, index) =>
          index === 0 || progress >= progressHistory[index - 1],
      ),
    ).toBe(true);
  });

  it("resets absolute query progress before retrying a failed price stage", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([] as never);
    vi.mocked(fetchPortfolios).mockImplementation(
      async (_config, addProgress) => {
        addProgress(70);
        return {
          coins: [
            {
              assetType: "crypto",
              wallet: "wallet-a",
              symbol: "BTC",
              amount: 1,
            },
          ],
          failedSources: [],
        } as never;
      },
    );
    vi.mocked(queryCoinPrices)
      .mockRejectedValueOnce(new Error("price service unavailable"))
      .mockResolvedValueOnce({ BTC: 100, USDT: 1 });
    const retry = async <T,>(attempt: () => Promise<T>): Promise<T> => {
      try {
        return await attempt();
      } catch {
        return attempt();
      }
    };

    const progressHistory: number[] = [];
    await refreshAllData(
      (progress) => progressHistory.push(progress),
      {},
      operation,
      retry,
    );

    expect(fetchPortfolios).toHaveBeenCalledTimes(2);
    expect(progressHistory).toEqual([
      0,
      1,
      3,
      5,
      75,
      0,
      1,
      3,
      5,
      75,
      85,
      90,
      100,
    ]);
  });

  it("replays the complete payload without refetching after a lost persistence response", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([] as never);
    vi.mocked(fetchPortfolios)
      .mockResolvedValueOnce({
        coins: [
          {
            assetType: "crypto",
            wallet: "md5:wallet-a",
            symbol: "BTC",
            amount: 1,
            price: { base: "usd", value: 100 },
          },
        ],
        failedSources: [],
      } as never)
      .mockResolvedValueOnce({
        coins: [
          {
            assetType: "crypto",
            wallet: "md5:wallet-b",
            symbol: "SOL",
            amount: 99,
            price: { base: "usd", value: 150 },
          },
        ],
        failedSources: [],
      } as never);

    let committedPayload: unknown;
    vi.mocked(invoke)
      .mockImplementationOnce(async (_command, payload) => {
        committedPayload = payload;
        throw new Error("persistence response lost");
      })
      .mockResolvedValueOnce(undefined);

    const replayProgress: number[] = [];
    await expect(refreshAllData(vi.fn(), {}, operation)).rejects.toThrow(
      "persistence response lost",
    );
    await refreshAllData(
      (progress) => replayProgress.push(progress),
      {},
      operation,
    );

    expect(ASSET_HANDLER.listAssets).toHaveBeenCalledTimes(2);
    expect(fetchPortfolios).toHaveBeenCalledTimes(1);
    expect(queryCoinPrices).toHaveBeenCalledTimes(1);
    expect(queryStableCoins).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(vi.mocked(invoke).mock.calls[1][1]).toBe(committedPayload);
    expect(replayProgress).toEqual([90, 100]);
  });

  it("rebuilds an operation when fetching fails before a payload exists", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([] as never);
    vi.mocked(fetchPortfolios)
      .mockRejectedValueOnce(new Error("source unavailable"))
      .mockResolvedValueOnce({
        coins: [
          {
            assetType: "crypto",
            wallet: "md5:wallet-a",
            symbol: "BTC",
            amount: 1,
            price: { base: "usd", value: 100 },
          },
        ],
        failedSources: [],
      } as never);

    await expect(refreshAllData(vi.fn(), {}, operation)).rejects.toThrow(
      "source unavailable",
    );
    await refreshAllData(vi.fn(), {}, operation);

    expect(ASSET_HANDLER.listAssets).toHaveBeenCalledTimes(2);
    expect(fetchPortfolios).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("adds a zero asset only for a positive balance that truly disappeared", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([
      [
        {
          id: 21,
          uuid: "old-snapshot",
          createdAt: "2026-07-13T01:02:03.000Z",
          assetType: "crypto",
          wallet: "wallet-zero",
          symbol: "ZERO",
          amount: 0,
          value: 0,
          price: 1,
        },
        {
          id: 22,
          uuid: "old-snapshot",
          createdAt: "2026-07-13T01:02:03.000Z",
          assetType: "crypto",
          wallet: "wallet-blocked",
          symbol: "BLOCK",
          amount: 3,
          value: 30,
          price: 10,
        },
        {
          id: 23,
          uuid: "old-snapshot",
          createdAt: "2026-07-13T01:02:03.000Z",
          assetType: "stock",
          wallet: "broker-gone",
          symbol: "GONE",
          amount: 2,
          value: 40,
          price: 20,
        },
      ],
    ] as never);
    vi.mocked(getBlacklistCoins).mockResolvedValue(["block"]);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [
        {
          assetType: "crypto",
          wallet: "md5:wallet-current",
          symbol: "BTC",
          amount: 1,
          price: { base: "usd", value: 100 },
        },
      ],
      failedSources: [],
    } as never);

    await refreshAllData(vi.fn(), {}, operation);

    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{ symbol: string; amount: number; price: number }>;
      txns: Array<{
        symbol: string;
        txnType: string;
        txnCreatedAt: string;
      }>;
    };
    expect(payload.assets).toEqual([
      expect.objectContaining({ symbol: "BTC", amount: 1 }),
      expect.objectContaining({ symbol: "GONE", amount: 0, price: 20 }),
    ]);
    expect(payload.txns).toEqual([
      expect.objectContaining({ symbol: "BTC", txnType: "buy" }),
      expect.objectContaining({
        symbol: "GONE",
        txnType: "withdraw",
        txnCreatedAt: operation.refreshCreatedAt,
      }),
    ]);
    expect(
      payload.assets.some(({ symbol }) => ["ZERO", "BLOCK"].includes(symbol)),
    ).toBe(false);
    expect(
      payload.txns.some(({ symbol }) => ["ZERO", "BLOCK"].includes(symbol)),
    ).toBe(false);
  });

  it("persists the snapshot and transaction drafts with one queued Rust command", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([
      [
        {
          id: 12,
          uuid: "old-snapshot",
          createdAt: "2026-07-13T01:02:03.000Z",
          assetType: "stock",
          wallet: "broker-a",
          symbol: "ACME",
          amount: 2,
          value: 40,
          price: 20,
        },
      ],
    ] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [
        {
          assetType: "crypto",
          wallet: "md5:wallet-a",
          symbol: "BTC",
          amount: 1,
          price: { base: "usd", value: 100 },
        },
      ],
      failedSources: [],
    } as never);

    await refreshAllData(vi.fn(), {}, operation);

    expect(ASSET_HANDLER.listAssets).toHaveBeenCalledTimes(2);
    expect(ASSET_HANDLER.saveCoinsToDatabase).not.toHaveBeenCalled();
    expect(TRANSACTION_HANDLER.saveTransactions).not.toHaveBeenCalled();
    expect(executeWriteWork).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("persist_refresh", {
      operationUuid: operation.operationUuid,
      createdAt: operation.refreshCreatedAt,
      assets: [
        {
          assetType: "crypto",
          wallet: "wallet-a",
          symbol: "BTC",
          amount: 1,
          value: 100,
          price: 100,
        },
        {
          assetType: "stock",
          wallet: "broker-a",
          symbol: "ACME",
          amount: 0,
          value: 0,
          price: 20,
        },
      ],
      txns: [
        expect.objectContaining({
          uuid: operation.operationUuid,
          assetType: "crypto",
          wallet: "wallet-a",
          symbol: "BTC",
          txnType: "buy",
          txnCreatedAt: operation.refreshCreatedAt,
        }),
        expect.objectContaining({
          uuid: operation.operationUuid,
          assetType: "stock",
          wallet: "broker-a",
          symbol: "ACME",
          txnType: "withdraw",
          txnCreatedAt: operation.refreshCreatedAt,
        }),
      ],
    });
  });

  it("batch-prices vanished stock tickers that are currency codes before persisting", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[
      { id: 1, uuid: "before", createdAt: "2024-01-01T00:00:00.000Z",
        assetType: "stock", wallet: "broker", symbol: "AMD",
        amount: 1, value: 100, price: 100 },
      { id: 2, uuid: "before", createdAt: "2024-01-01T00:00:00.000Z",
        assetType: "stock", wallet: "broker", symbol: "NIO",
        amount: 2, value: 100, price: 50 },
    ]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({ coins: [], failedSources: [] } as never);
    vi.mocked(fetchStockPrices).mockImplementation(async (symbols): Promise<Record<string, number>> =>
      symbols.length ? { AMD: 150, NIO: 75 } : {});

    await refreshAllData(vi.fn(), {}, operation);

    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      txns: Array<{ symbol: string; txnType: string; price: number }>;
    };
    expect(payload.txns).toEqual([
      expect.objectContaining({ symbol: "AMD", txnType: "sell", price: 150 }),
      expect.objectContaining({ symbol: "NIO", txnType: "sell", price: 75 }),
    ]);
    expect(fetchStockPrices).toHaveBeenCalledWith(["AMD", "NIO"]);
  });

  it("withdraws vanished IBKR NOK cash at its saved price when NOK has an unrelated stock quote", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[
      { id: 1, uuid: "before", createdAt: "2024-01-01T00:00:00.000Z",
        assetType: "stock", wallet: md5("ibkr:one"), symbol: "NOK",
        amount: 1000, value: 90, price: 0.09 },
    ]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [],
      sourceResults: [
        { sourceId: "stock:0", label: "IBKR 1", walletIdentities: ["ibkr:one"], status: "ok", coins: [] },
      ],
      failedSources: [],
    } as never);
    vi.mocked(fetchStockPrices).mockResolvedValue({ NOK: 5 });

    await refreshAllData(vi.fn(), {}, operation);

    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{ symbol: string; wallet: string; price: number }>;
      txns: Array<{ symbol: string; wallet: string; txnType: string; price: number }>;
    };
    expect(payload.txns).toContainEqual(expect.objectContaining({
      symbol: "NOK", wallet: md5("ibkr:one"), txnType: "withdraw", price: 0.09,
    }));
    expect(payload.assets).toContainEqual(expect.objectContaining({
      symbol: "NOK", wallet: md5("ibkr:one"), price: 0.09,
    }));
  });
});

describe("partial source snapshots", () => {
  const previous = [
    { sourceId: "btc:0", label: "BTC wallet 1", walletIdentities: ["wallet-a"], status: "stale" as const, coins: [], category: "network" as const },
    { sourceId: "btc:1", label: "BTC wallet 2", walletIdentities: ["wallet-b"], status: "ok" as const, coins: [{ symbol: "ETH", assetType: "crypto" as const, amount: 2, wallet: "wallet-b", price: { base: "usd" as const, value: 20 } }] },
  ];

  it("quotes a failed wallet's holding once during stale-price recovery", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[
      { id: 1, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z",
        assetType: "crypto", wallet: md5("failed"), symbol: "ETH",
        amount: 2, value: 400, price: 200 },
    ]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [],
      sourceResults: [
        { sourceId: "failed", label: "Failed", walletIdentities: ["failed"], status: "stale", coins: [] },
      ],
      failedSources: [{ sourceId: "failed", analyzerName: "Failed", walletIdentities: ["failed"],
        error: "network", category: "network" }],
    } as never);

    await refreshAllData(vi.fn(), {}, operation);

    const ethRequests = vi.mocked(queryCoinPrices).mock.calls.filter(([symbols]) =>
      symbols.includes("ETH"));
    expect(ethRequests).toHaveLength(1);
  });

  it("values the same symbol in another wallet from a fresh source quote", async () => {
    const unpriced = { symbol: "ETH", assetType: "crypto" as const, amount: 2, wallet: "wallet-a" };
    const priced = { symbol: "ETH", assetType: "crypto" as const, amount: 3, wallet: "wallet-b",
      price: { base: "usd" as const, value: 25 } };
    vi.mocked(queryCoinPrices).mockResolvedValue({ BTC: 100, USDT: 1 });
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [unpriced, priced],
      sourceResults: [
        { sourceId: "one", label: "Wallet A", walletIdentities: ["wallet-a"], status: "ok", coins: [unpriced] },
        { sourceId: "two", label: "Wallet B", walletIdentities: ["wallet-b"], status: "ok", coins: [priced] },
      ],
      failedSources: [],
    } as never);

    await refreshAllData(vi.fn(), {}, operation);
    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{ symbol: string; wallet: string; price: number; value: number }>;
    };
    expect(payload.assets).toContainEqual(expect.objectContaining({
      symbol: "ETH", wallet: md5("wallet-a"), price: 25, value: 50,
    }));
    expect(payload.assets).toContainEqual(expect.objectContaining({
      symbol: "ETH", wallet: md5("wallet-b"), price: 25, value: 75,
    }));
  });

  it("does not price a vanished holding from a failed wallet's carried price", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[
      { id: 1, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z", assetType: "crypto",
        wallet: md5("vanished"), symbol: "ETH", amount: 1, value: 100, price: 100 },
      { id: 2, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z", assetType: "crypto",
        wallet: md5("failed"), symbol: "ETH", amount: 2, value: 400, price: 200 },
    ]] as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ BTC: 100, USDT: 1 });
    const freshCoin = { symbol: "BTC", assetType: "crypto" as const, amount: 1, wallet: "fresh",
      price: { base: "usd" as const, value: 100 } };
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [freshCoin],
      sourceResults: [
        { sourceId: "one", label: "Vanished", walletIdentities: ["vanished"], status: "ok", coins: [] },
        { sourceId: "two", label: "Failed", walletIdentities: ["failed"], status: "stale", coins: [] },
        { sourceId: "three", label: "Fresh", walletIdentities: ["fresh"], status: "ok", coins: [freshCoin] },
      ],
      failedSources: [{ sourceId: "two", analyzerName: "Failed", walletIdentities: ["failed"],
        error: "network", category: "network" }],
    } as never);

    await refreshAllData(vi.fn(), {}, operation);
    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      txns: Array<{ wallet: string; symbol: string; txnType: string; price: number }>;
    };
    expect(payload.txns).toContainEqual(expect.objectContaining({
      wallet: md5("vanished"), symbol: "ETH", txnType: "withdraw", price: 100,
    }));
  });

  it("does not use a fresh wallet's price derived from a failed wallet baseline as a sale quote", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[
      { id: 1, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z", assetType: "crypto",
        wallet: md5("vanished"), symbol: "ETH", amount: 1, value: 100, price: 100 },
      { id: 2, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z", assetType: "crypto",
        wallet: md5("failed"), symbol: "ETH", amount: 2, value: 400, price: 200 },
    ]] as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ BTC: 100, USDT: 1 });
    const freshCoin = { symbol: "ETH", assetType: "crypto" as const, amount: 1, wallet: "fresh" };
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [freshCoin],
      sourceResults: [
        { sourceId: "one", label: "Vanished", walletIdentities: ["vanished"], status: "ok", coins: [] },
        { sourceId: "two", label: "Failed", walletIdentities: ["failed"], status: "stale", coins: [] },
        { sourceId: "three", label: "Fresh", walletIdentities: ["fresh"], status: "ok", coins: [freshCoin] },
      ],
      failedSources: [{ sourceId: "two", analyzerName: "Failed", walletIdentities: ["failed"],
        error: "network", category: "network" }],
    } as never);

    await refreshAllData(vi.fn(), {}, operation);
    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      txns: Array<{ wallet: string; symbol: string; txnType: string; price: number }>;
    };
    expect(payload.txns).toContainEqual(expect.objectContaining({
      wallet: md5("vanished"), symbol: "ETH", txnType: "withdraw", price: 100,
    }));
  });

  it("does not use a failed source's carried supplied quote as a current sale price", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[
      { id: 1, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z", assetType: "crypto",
        wallet: md5("vanished"), symbol: "ETH", amount: 1, value: 100, price: 100 },
      { id: 2, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z", assetType: "crypto",
        wallet: md5("failed"), symbol: "ETH", amount: 2, value: 400, price: 200 },
    ]] as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ BTC: 100, USDT: 1 });
    const staleCoin = { symbol: "ETH", assetType: "crypto" as const, amount: 2, wallet: "failed",
      price: { base: "usd" as const, value: 200 } };
    const freshCoin = { symbol: "BTC", assetType: "crypto" as const, amount: 1, wallet: "fresh",
      price: { base: "usd" as const, value: 100 } };
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [freshCoin, staleCoin],
      sourceResults: [
        { sourceId: "one", label: "Vanished", walletIdentities: ["vanished"], status: "ok", coins: [] },
        { sourceId: "two", label: "Failed", walletIdentities: ["failed"], status: "stale", coins: [staleCoin] },
        { sourceId: "three", label: "Fresh", walletIdentities: ["fresh"], status: "ok", coins: [freshCoin] },
      ],
      failedSources: [{ sourceId: "two", analyzerName: "Failed", walletIdentities: ["failed"],
        error: "network", category: "network" }],
    } as never);

    await refreshAllData(vi.fn(), {}, operation);
    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      txns: Array<{ wallet: string; symbol: string; txnType: string; price: number }>;
    };
    expect(payload.txns).toContainEqual(expect.objectContaining({
      wallet: md5("vanished"), symbol: "ETH", txnType: "withdraw", price: 100,
    }));
  });

  it("persists fresh partial balances without replacing them with the previous source total", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z", assetType: "crypto",
      wallet: md5("wallet-a"), symbol: "BTC", amount: 3, value: 300, price: 100,
    }]] as never);
    const partialCoin = { symbol: "BTC", assetType: "crypto" as const, amount: 2, wallet: "wallet-a",
      price: { base: "usd" as const, value: 100 } };
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [partialCoin],
      sourceResults: [{ sourceId: "cex:0", label: "Gate", kind: "exchange", provider: "Gate",
        walletIdentities: ["wallet-a"], status: "partial",
        partial: { category: "network", endpoints: ["Dual investment"] }, coins: [partialCoin] }],
      failedSources: [],
    } as never);
    const result = await refreshAllData(vi.fn(), {}, operation);
    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{ symbol: string; amount: number; value: number }>; partial?: unknown;
    };
    expect(result.persisted).toBe(true);
    expect(result.usedLastKnownData).toBe(false);
    expect(result.sourceStatuses).toEqual([expect.objectContaining({
      status: "partial", partial: { category: "network", endpoints: ["Dual investment"], lowerThanPrevious: true },
    })]);
    expect(payload.assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "BTC", amount: 2, value: 200 }),
    ]));
    expect(payload.partial).toBeUndefined();
  });

  it("omits the source value comparison when a manual entry shares its wallet", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z", assetType: "crypto",
      wallet: md5("wallet-a"), symbol: "BTC", amount: 3, value: 300, price: 100,
    }]] as never);
    const exchangeCoin = { symbol: "BTC", assetType: "crypto" as const, amount: 2, wallet: "wallet-a",
      price: { base: "usd" as const, value: 100 } };
    const manualCoin = { ...exchangeCoin, amount: 1 };
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ ...exchangeCoin, amount: 3 }],
      sourceResults: [
        { sourceId: "cex:0", label: "Gate", walletIdentities: ["wallet-a"], status: "partial",
          partial: { category: "network", endpoints: ["Earn"] }, coins: [exchangeCoin] },
        { sourceId: "others", label: "Others", walletIdentities: ["others"], status: "ok", coins: [manualCoin] },
      ], failedSources: [],
    } as never);
    const result = await refreshAllData(vi.fn(), {}, operation);
    expect(result.sourceStatuses?.[0].partial).toEqual({ category: "network", endpoints: ["Earn"] });
  });

  it("saves successful holdings and carries a failed wallet without a synthetic sale", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z", assetType: "crypto", wallet: md5("wallet-a"), symbol: "BTC", amount: 3, value: 300, price: 100,
    }]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: previous[1].coins, sourceResults: previous,
      failedSources: [{ sourceId: "btc:0", analyzerName: "BTC wallet 1", walletIdentities: ["wallet-a"], error: "network", category: "network" }],
    } as never);

    const result = await refreshAllData(vi.fn(), {}, operation);
    const payload = vi.mocked(invoke).mock.calls[0][1] as { assets: Array<{ symbol: string; amount: number }>; txns: Array<{ symbol: string; txnType: string }> };
    expect(payload.assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "BTC", amount: 3 }),
      expect.objectContaining({ symbol: "ETH", amount: 2 }),
    ]));
    expect(payload.txns).not.toContainEqual(expect.objectContaining({ symbol: "BTC", txnType: "sell" }));
    expect(result.sourceStatuses).toEqual(expect.arrayContaining([expect.objectContaining({ sourceId: "btc:0", status: "stale" })]));
    expect(result.sourceStatuses?.find((source) => source.sourceId === "btc:0")?.lastSuccessAt)
      .toBe("2026-07-13T01:02:03.000Z");
  });

  it("keeps the previous IBKR balance when access is denied during refresh", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z", assetType: "stock",
      wallet: md5("ibkr:one"), symbol: "AAPL", amount: 3, value: 600, price: 200,
    }]] as never);
    const freshCoin = { symbol: "BTC", assetType: "crypto" as const, amount: 2,
      wallet: "wallet-b", price: { base: "usd" as const, value: 100 } };
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [freshCoin],
      sourceResults: [
        { sourceId: "stock:0", label: "IBKR", kind: "broker", provider: "IBKR",
          walletIdentities: ["ibkr:one"], status: "stale", coins: [],
          category: "network", detail: "IBKR access denied" },
        { sourceId: "btc:0", label: "BTC wallet", walletIdentities: ["wallet-b"],
          status: "ok", coins: [freshCoin] },
      ],
      failedSources: [{ sourceId: "stock:0", analyzerName: "IBKR",
        walletIdentities: ["ibkr:one"], error: "network", category: "network" }],
    } as never);

    const result = await refreshAllData(vi.fn(), {}, operation);
    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{ symbol: string; wallet: string; amount: number }>;
      txns: Array<{ symbol: string; wallet: string; txnType: string }>;
    };
    expect(result.sourceStatuses).toContainEqual(expect.objectContaining({
      sourceId: "stock:0", status: "stale", category: "network", detail: "IBKR access denied",
    }));
    expect(payload.assets).toContainEqual(expect.objectContaining({
      symbol: "AAPL", wallet: md5("ibkr:one"), amount: 3,
    }));
    expect(payload.txns).not.toContainEqual(expect.objectContaining({
      symbol: "AAPL", wallet: md5("ibkr:one"), txnType: "sell",
    }));
  });

  it("keeps the last snapshot when all sources fail", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z", assetType: "crypto", wallet: md5("wallet-a"), symbol: "BTC", amount: 3, value: 300, price: 100,
    }]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [], sourceResults: [previous[0]],
      failedSources: [{ sourceId: "btc:0", analyzerName: "BTC wallet 1", walletIdentities: ["wallet-a"], error: "network", category: "network" }],
    } as never);
    const result = await refreshAllData(vi.fn(), {}, operation);
    expect(result.persisted).toBe(false);
    expect(result.sourceStatuses).toEqual([expect.objectContaining({ sourceId: "btc:0", status: "stale" })]);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("does not zero a low value stale holding", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z", assetType: "crypto",
      wallet: md5("wallet-a"), symbol: "DUST", amount: 0.25, value: 0.25, price: 1,
    }]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: previous[1].coins, sourceResults: previous,
      failedSources: [{ sourceId: "btc:0", analyzerName: "BTC wallet 1", walletIdentities: ["wallet-a"], error: "network", category: "network" }],
    } as never);

    await refreshAllData(vi.fn(), {}, operation);
    const payload = vi.mocked(invoke).mock.calls[0][1] as { assets: Array<{ symbol: string; amount: number }>; txns: Array<{ symbol: string; txnType: string }> };
    expect(payload.assets).toContainEqual(expect.objectContaining({ symbol: "DUST", amount: 0.25 }));
    expect(payload.txns).not.toContainEqual(expect.objectContaining({ symbol: "DUST", txnType: "sell" }));
  });

  it("queries a stale symbol and values it with the fresh source at today's price", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z", assetType: "crypto",
      wallet: md5("wallet-a"), symbol: "ETH", amount: 3, value: 30, price: 10,
    }]] as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ ETH: 24, BTC: 100, USDT: 1 });
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ symbol: "ETH", assetType: "crypto", amount: 2, wallet: "wallet-b", price: { base: "usd", value: 25 } }],
      sourceResults: [
        { sourceId: "btc:0", label: "BTC wallet 1", kind: "wallet", provider: "BTC", walletIdentities: ["wallet-a"], status: "stale", coins: [], category: "network" },
        { sourceId: "btc:1", label: "BTC wallet 2", kind: "wallet", provider: "BTC", walletIdentities: ["wallet-b"], status: "ok", coins: [{ symbol: "ETH", assetType: "crypto", amount: 2, wallet: "wallet-b", price: { base: "usd", value: 25 } }] },
      ],
      failedSources: [{ sourceId: "btc:0", analyzerName: "BTC wallet 1", walletIdentities: ["wallet-a"], error: "network", category: "network" }],
    } as never);
    await refreshAllData(vi.fn(), {}, operation);
    const payload = vi.mocked(invoke).mock.calls[0][1] as { assets: Array<{ symbol: string; amount: number; price: number; value: number }>; partial?: { missing: Array<{ wallet: string }> } };
    expect(payload.partial?.missing).toEqual([{ wallet: md5("wallet-a"), kind: "wallet", provider: "BTC",
      category: "network", lastSuccessAt: "2026-07-13T01:02:03.000Z" }]);
    expect(payload.assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "ETH", amount: 3, price: 25, value: 75 }),
      expect.objectContaining({ symbol: "ETH", amount: 2, price: 25, value: 50 }),
    ]));
    expect(vi.mocked(queryCoinPrices).mock.calls.some(([symbols]) => symbols.includes("ETH"))).toBe(true);
  });

  it("saves fresh holdings when the stale stock price provider rejects", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z", assetType: "stock",
      wallet: md5("ibkr:one"), symbol: "AAPL", amount: 3, value: 600, price: 200,
    }]] as never);
    vi.mocked(fetchStockPrices).mockImplementation(async (symbols) => {
      if (symbols.length) throw new Error("provider rate limited");
      return {};
    });
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ symbol: "BTC", assetType: "crypto", amount: 2, wallet: "wallet-b", price: { base: "usd", value: 100 } }],
      sourceResults: [
        { sourceId: "stock:0", label: "IBKR 1", walletIdentities: ["ibkr:one"], status: "stale", coins: [], category: "network" },
        { sourceId: "btc:0", label: "BTC wallet 1", walletIdentities: ["wallet-b"], status: "ok", coins: [{ symbol: "BTC", assetType: "crypto", amount: 2, wallet: "wallet-b", price: { base: "usd", value: 100 } }] },
      ],
      failedSources: [{ sourceId: "stock:0", analyzerName: "IBKR 1", walletIdentities: ["ibkr:one"], error: "network", category: "network" }],
    } as never);

    const result = await refreshAllData(vi.fn(), {}, operation);
    const payload = vi.mocked(invoke).mock.calls[0][1] as { assets: Array<{ symbol: string; amount: number; price: number; value: number }> };
    expect(result.persisted).toBe(true);
    expect(payload.assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "AAPL", amount: 3, price: 200, value: 600 }),
      expect.objectContaining({ symbol: "BTC", amount: 2, price: 100, value: 200 }),
    ]));
  });

  it("uses a fresh quote for a stale stock ticker that is also a currency code", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z", assetType: "stock",
      wallet: md5("ibkr:one"), symbol: "TTD", amount: 3, value: 300, price: 100,
    }]] as never);
    vi.mocked(fetchStockPrices).mockResolvedValue({ TTD: 150 });
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ symbol: "BTC", assetType: "crypto", amount: 2, wallet: "wallet-b", price: { base: "usd", value: 100 } }],
      sourceResults: [
        { sourceId: "stock:0", label: "IBKR 1", walletIdentities: ["ibkr:one"], status: "stale", coins: [], category: "network" },
        { sourceId: "btc:0", label: "BTC wallet 1", walletIdentities: ["wallet-b"], status: "ok", coins: [{ symbol: "BTC", assetType: "crypto", amount: 2, wallet: "wallet-b", price: { base: "usd", value: 100 } }] },
      ],
      failedSources: [{ sourceId: "stock:0", analyzerName: "IBKR 1", walletIdentities: ["ibkr:one"], error: "network", category: "network" }],
    } as never);

    await refreshAllData(vi.fn(), {}, operation);

    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{ symbol: string; wallet: string; price: number; value: number }>;
    };
    expect(payload.assets).toContainEqual(expect.objectContaining({
      symbol: "TTD", wallet: md5("ibkr:one"), price: 150, value: 450,
    }));
  });

  it("keeps a stale IBKR cash price instead of applying an unrelated stock quote", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z", assetType: "stock",
      wallet: md5("ibkr:one"), symbol: "EUR", amount: 50, value: 62.5, price: 1.25,
    }]] as never);
    vi.mocked(fetchStockPrices).mockResolvedValue({ EUR: 200 });
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [
        { symbol: "BTC", assetType: "crypto", amount: 2, wallet: "wallet-b", price: { base: "usd", value: 100 } },
        { symbol: "EUR", assetType: "stock", amount: 1, wallet: "ibkr:two", price: { base: "usd", value: 1.3 } },
      ],
      sourceResults: [
        { sourceId: "stock:0", label: "IBKR 1", walletIdentities: ["ibkr:one"], status: "stale", coins: [], category: "network" },
        { sourceId: "btc:0", label: "BTC wallet 1", walletIdentities: ["wallet-b"], status: "ok", coins: [{ symbol: "BTC", assetType: "crypto", amount: 2, wallet: "wallet-b", price: { base: "usd", value: 100 } }] },
        { sourceId: "stock:1", label: "IBKR 2", walletIdentities: ["ibkr:two"], status: "ok", coins: [{ symbol: "EUR", assetType: "stock", amount: 1, wallet: "ibkr:two", price: { base: "usd", value: 1.3 } }] },
      ],
      failedSources: [{ sourceId: "stock:0", analyzerName: "IBKR 1", walletIdentities: ["ibkr:one"], error: "network", category: "network" }],
    } as never);

    await refreshAllData(vi.fn(), {}, operation);
    const payload = vi.mocked(invoke).mock.calls[0][1] as { assets: Array<{ symbol: string; wallet: string; price: number; value: number }> };
    expect(payload.assets).toContainEqual(expect.objectContaining({
      symbol: "EUR", wallet: md5("ibkr:one"), price: 1.25, value: 62.5,
    }));
    expect(payload.assets).toContainEqual(expect.objectContaining({
      symbol: "EUR", wallet: md5("ibkr:two"), price: 1.3, value: 1.3,
    }));
    expect(vi.mocked(fetchStockPrices).mock.calls.some(([symbols]) => symbols.includes("EUR"))).toBe(false);
  });

  it("does not use a stale stock quote for an unpriced crypto with the same ticker", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z", assetType: "stock",
      wallet: md5("ibkr:one"), symbol: "ABC", amount: 3, value: 600, price: 200,
    }]] as never);
    vi.mocked(queryCoinPrices).mockResolvedValue({ BTC: 100, USDT: 1 });
    vi.mocked(fetchStockPrices).mockResolvedValue({ ABC: 200 });
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ symbol: "ABC", assetType: "crypto", amount: 2, wallet: "wallet-b" }],
      sourceResults: [
        { sourceId: "stock:0", label: "IBKR 1", kind: "broker", provider: "IBKR", walletIdentities: ["ibkr:one"], status: "stale", coins: [], category: "network" },
        { sourceId: "btc:0", label: "BTC wallet 1", kind: "wallet", provider: "BTC", walletIdentities: ["wallet-b"], status: "ok", coins: [{ symbol: "ABC", assetType: "crypto", amount: 2, wallet: "wallet-b" }] },
      ],
      failedSources: [{ sourceId: "stock:0", analyzerName: "IBKR 1", walletIdentities: ["ibkr:one"], error: "network", category: "network" }],
    } as never);
    await refreshAllData(vi.fn(), {}, operation);
    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{ symbol: string; assetType: string; amount: number; value: number; price: number }>;
      partial?: { missing: Array<{ wallet: string }> };
    };
    expect(payload.assets.some((asset) => asset.assetType === "crypto" && asset.symbol === "ABC")).toBe(false);
    expect(payload.partial?.missing).toEqual([expect.objectContaining({
      wallet: md5("ibkr:one"), kind: "broker", provider: "IBKR",
    })]);
    expect(payload.assets.find((asset) => asset.assetType === "stock" && asset.symbol === "ABC")?.value).toBe(600);
  });

  it("uses the saved price when the stale crypto price lookup rejects", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z", assetType: "crypto",
      wallet: md5("wallet-a"), symbol: "ETH", amount: 3, value: 30, price: 10,
    }]] as never);
    vi.mocked(queryCoinPrices)
      .mockResolvedValueOnce({ BTC: 100, USDT: 1 })
      .mockRejectedValueOnce(new Error("price provider unavailable"));
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ symbol: "BTC", assetType: "crypto", amount: 2, wallet: "wallet-b", price: { base: "usd", value: 100 } }],
      sourceResults: [
        { sourceId: "btc:0", label: "BTC wallet 1", walletIdentities: ["wallet-a"], status: "stale", coins: [], category: "network" },
        { sourceId: "btc:1", label: "BTC wallet 2", walletIdentities: ["wallet-b"], status: "ok", coins: [{ symbol: "BTC", assetType: "crypto", amount: 2, wallet: "wallet-b", price: { base: "usd", value: 100 } }] },
      ],
      failedSources: [{ sourceId: "btc:0", analyzerName: "BTC wallet 1", walletIdentities: ["wallet-a"], error: "network", category: "network" }],
    } as never);

    const result = await refreshAllData(vi.fn(), {}, operation);
    const payload = vi.mocked(invoke).mock.calls[0][1] as { assets: Array<{ symbol: string; amount: number; price: number; value: number }> };
    expect(result.persisted).toBe(true);
    expect(payload.assets).toContainEqual(expect.objectContaining({ symbol: "ETH", amount: 3, price: 10, value: 30 }));
  });

  it("does not carry zero holdings from a stale source into a new snapshot", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z", assetType: "stock",
      wallet: md5("ibkr:one"), symbol: "AAPL", amount: 0, value: 0, price: 200,
    }]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ symbol: "BTC", assetType: "crypto", amount: 2, wallet: "wallet-b", price: { base: "usd", value: 100 } }],
      sourceResults: [
        { sourceId: "stock:0", label: "IBKR 1", kind: "broker", provider: "IBKR",
          walletIdentities: ["ibkr:one"], status: "stale", coins: [], category: "network" },
        { sourceId: "btc:0", label: "BTC wallet 1", walletIdentities: ["wallet-b"], status: "ok", coins: [{ symbol: "BTC", assetType: "crypto", amount: 2, wallet: "wallet-b", price: { base: "usd", value: 100 } }] },
      ],
      failedSources: [{ sourceId: "stock:0", analyzerName: "IBKR 1", walletIdentities: ["ibkr:one"], error: "network", category: "network" }],
    } as never);

    const result = await refreshAllData(vi.fn(), { previousSourceStatuses: [{
      sourceId: "stock:0", label: "IBKR 1", status: "ok", lastSuccessAt: "2026-07-12T12:30:00Z",
    }] }, operation);
    expect(result.sourceStatuses?.find((source) => source.sourceId === "stock:0")).toMatchObject({
      status: "failed", lastSuccessAt: "2026-07-12T12:30:00Z",
    });
    const payload = vi.mocked(invoke).mock.calls[0][1] as {
      assets: Array<{ symbol: string }>; partial?: unknown;
    };
    expect(payload.assets.some((asset) => asset.symbol === "AAPL")).toBe(false);
    expect(payload.partial).toBeUndefined();
  });

  it("includes the BTC placeholder when a non-BTC source fails", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([]);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ symbol: "SOL", assetType: "crypto", amount: 2, wallet: "wallet-b", price: { base: "usd", value: 10 } }],
      sourceResults: [
        { sourceId: "sol:0", label: "SOL wallet 1", walletIdentities: ["wallet-a"], status: "stale", coins: [], category: "network" },
        { sourceId: "sol:1", label: "SOL wallet 2", walletIdentities: ["wallet-b"], status: "ok", coins: [{ symbol: "SOL", assetType: "crypto", amount: 2, wallet: "wallet-b", price: { base: "usd", value: 10 } }] },
      ],
      failedSources: [{ sourceId: "sol:0", analyzerName: "SOL wallet 1", walletIdentities: ["wallet-a"], error: "network", category: "network" }],
    } as never);
    await refreshAllData(vi.fn(), {}, operation);
    const payload = vi.mocked(invoke).mock.calls[0][1] as { assets: Array<{ symbol: string; amount: number }> };
    expect(payload.assets).toContainEqual(expect.objectContaining({ symbol: "BTC", amount: 0 }));
  });

  it("retries one source and merges its holdings with the latest snapshot", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "previous", createdAt: "2026-07-13T01:02:03.000Z", assetType: "crypto", wallet: md5("wallet-a"), symbol: "BTC", amount: 3, value: 300, price: 100,
    }]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ symbol: "BTC", assetType: "crypto", amount: 4, wallet: "wallet-a", price: { base: "usd", value: 100 } }],
      sourceResults: [{ sourceId: "btc:0", label: "BTC wallet 1", walletIdentities: ["wallet-a"], status: "ok", coins: [{ symbol: "BTC", assetType: "crypto", amount: 4, wallet: "wallet-a", price: { base: "usd", value: 100 } }] }],
      failedSources: [],
    } as never);
    const result = await refreshAllData(vi.fn(), {
      retrySourceId: "btc:0", previousSourceResults: previous, previousSnapshotId: "previous",
      previousSnapshotKey: JSON.stringify([["crypto", md5("wallet-a"), "BTC", 3, 300, 100]]),
    }, operation);
    expect(fetchPortfolios).toHaveBeenCalledWith(expect.anything(), expect.any(Function), expect.anything(), { sourceId: "btc:0" });
    const payload = vi.mocked(invoke).mock.calls[0][1] as { assets: Array<{ symbol: string; amount: number }> };
    expect(payload.assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "BTC", amount: 4 }),
      expect.objectContaining({ symbol: "ETH", amount: 2 }),
    ]));
    expect(result.sourceStatuses).toEqual(expect.arrayContaining([expect.objectContaining({ sourceId: "btc:0", status: "ok" })]));
    expect(result.sourceStatuses?.find((source) => source.sourceId === "btc:0")?.lastSuccessAt)
      .toBe(result.refreshCreatedAt);
  });

  it("does not replace the snapshot when a single-source retry fails", async () => {
    vi.mocked(fetchPortfolios).mockResolvedValue({ coins: [], sourceResults: [previous[0]], failedSources: [{ sourceId: "btc:0", analyzerName: "BTC wallet 1", walletIdentities: ["wallet-a"], error: "network", category: "network" }] } as never);
    const result = await refreshAllData(vi.fn(), {
      retrySourceId: "btc:0",
      previousSourceResults: previous,
      previousSourceStatuses: [
        { sourceId: "btc:0", label: "BTC wallet 1", status: "stale", category: "network" },
        { sourceId: "btc:1", label: "BTC wallet 2", status: "ok" },
      ],
    }, operation);
    expect(result.persisted).toBe(false);
    expect(result.sourceStatuses).toEqual([
      { sourceId: "btc:0", label: "BTC wallet 1", status: "stale", category: "network" },
      { sourceId: "btc:1", label: "BTC wallet 2", status: "ok", category: undefined },
    ]);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("keeps the saved partial warning when a retry fails before writing", async () => {
    const partial = { category: "network" as const, endpoints: ["Earn"] };
    const oldResult = { sourceId: "cex:0", label: "Gate", walletIdentities: ["gate-key"],
      status: "partial" as const, partial, coins: [] };
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [], sourceResults: [{ ...oldResult, status: "stale", partial: undefined, category: "network" }],
      failedSources: [{ sourceId: "cex:0", analyzerName: "Gate", walletIdentities: ["gate-key"],
        error: "network", category: "network" }],
    } as never);
    const result = await refreshAllData(vi.fn(), {
      retrySourceId: "cex:0", previousSourceResults: [oldResult],
      previousSourceStatuses: [{ sourceId: "cex:0", label: "Gate", status: "partial", partial }],
    }, operation);
    expect(result.persisted).toBe(false);
    expect(result.sourceStatuses?.[0]).toMatchObject({ status: "partial", partial });
  });

  it("does not carry an old partial warning onto an OK source after a failed retry", async () => {
    const oldPartial = { category: "network" as const, endpoints: ["Earn"] };
    const current = { sourceId: "cex:0", label: "Gate", walletIdentities: ["gate-key"],
      status: "ok" as const, coins: [] };
    const failed = { sourceId: "btc:0", label: "BTC wallet 1", walletIdentities: ["wallet-a"],
      status: "stale" as const, coins: [], category: "network" as const };
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [], sourceResults: [failed],
      failedSources: [{ sourceId: "btc:0", analyzerName: "BTC wallet 1",
        walletIdentities: ["wallet-a"], error: "network", category: "network" }],
    } as never);
    const result = await refreshAllData(vi.fn(), {
      retrySourceId: "btc:0",
      previousSourceResults: [current, failed],
      previousSourceStatuses: [
        { sourceId: "cex:0", label: "Gate", status: "partial", partial: oldPartial },
        { sourceId: "btc:0", label: "BTC wallet 1", status: "stale" },
      ],
    }, operation);
    expect(result.persisted).toBe(false);
    expect(result.sourceStatuses?.[0]).toMatchObject({ sourceId: "cex:0", status: "ok" });
    expect(result.sourceStatuses?.[0].partial).toBeUndefined();
  });

  it("rejects a retry when source configuration changed since the saved refresh", async () => {
    vi.mocked(getPortfolioInputGeneration).mockReturnValue(2);
    await expect(refreshAllData(vi.fn(), {
      retrySourceId: "btc:0",
      previousSourceResults: previous,
      previousInputGeneration: 1,
    }, operation)).rejects.toThrow("Source changed");
    expect(fetchPortfolios).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("throws a non-retryable error when a source changes", async () => {
    vi.mocked(getPortfolioInputGeneration).mockReturnValue(2);
    let retries = 0;
    await expect(refreshAllData(vi.fn(), {
      retrySourceId: "btc:0", previousSourceResults: previous, previousInputGeneration: 1,
    }, operation, async (attempt) => {
      try { return await attempt(); }
      catch (error) {
        retries += 1;
        throw error;
      }
    })).rejects.toMatchObject({ name: "FullRefreshRequiredError" });
    expect(retries).toBe(1);
  });

  it("does not overwrite a newer snapshot with source results from an older refresh", async () => {
    vi.mocked(getLatestCommittedRefreshCreatedAt).mockResolvedValue("2026-07-15T00:00:00.000Z");
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([]);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ symbol: "BTC", assetType: "crypto", amount: 4, wallet: "wallet-a", price: { base: "usd", value: 100 } }],
      sourceResults: [{ sourceId: "btc:0", label: "BTC wallet 1", walletIdentities: ["wallet-a"], status: "ok", coins: [{ symbol: "BTC", assetType: "crypto", amount: 4, wallet: "wallet-a", price: { base: "usd", value: 100 } }] }],
      failedSources: [],
    } as never);
    await expect(refreshAllData(vi.fn(), {
      retrySourceId: "btc:0",
      previousSourceResults: previous,
      previousRefreshCreatedAt: "2026-07-14T00:00:00.000Z",
      previousSnapshotId: null,
    }, operation)).rejects.toThrow("Portfolio changed");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("rejects a retry after the latest snapshot is deleted without a new refresh operation", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "older", createdAt: "2026-07-13T00:00:00.000Z", assetType: "crypto",
      wallet: md5("wallet-a"), symbol: "BTC", amount: 1, value: 100, price: 100,
    }]] as never);
    vi.mocked(getLatestCommittedRefreshCreatedAt).mockResolvedValue("2026-07-14T00:00:00.000Z");
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ symbol: "BTC", assetType: "crypto", amount: 4, wallet: "wallet-a" }],
      sourceResults: [{ sourceId: "btc:0", label: "BTC wallet 1", walletIdentities: ["wallet-a"], status: "ok",
        coins: [{ symbol: "BTC", assetType: "crypto", amount: 4, wallet: "wallet-a" }] }],
      failedSources: [],
    } as never);
    await expect(refreshAllData(vi.fn(), {
      retrySourceId: "btc:0", previousSourceResults: previous,
      previousRefreshCreatedAt: "2026-07-14T00:00:00.000Z",
      previousSnapshotId: "deleted",
    }, operation)).rejects.toThrow("Portfolio changed");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("rejects a retry after an import when there was no earlier committed refresh", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "imported", createdAt: "2026-07-13T00:00:00.000Z", assetType: "crypto",
      wallet: md5("wallet-a"), symbol: "BTC", amount: 1, value: 100, price: 100,
    }]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ symbol: "BTC", assetType: "crypto", amount: 4, wallet: "wallet-a" }],
      sourceResults: [{ sourceId: "btc:0", label: "BTC wallet 1", walletIdentities: ["wallet-a"], status: "ok",
        coins: [{ symbol: "BTC", assetType: "crypto", amount: 4, wallet: "wallet-a" }] }],
      failedSources: [],
    } as never);
    await expect(refreshAllData(vi.fn(), {
      retrySourceId: "btc:0", previousSourceResults: previous,
      previousSnapshotId: null,
    }, operation)).rejects.toThrow("Portfolio changed");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("rejects a retry after an import replaces the latest snapshot in place", async () => {
    vi.mocked(ASSET_HANDLER.listAssets).mockResolvedValue([[{
      id: 1, uuid: "previous", createdAt: "2026-07-13T00:00:00.000Z", assetType: "crypto",
      wallet: md5("wallet-a"), symbol: "BTC", amount: 5, value: 500, price: 100,
    }]] as never);
    vi.mocked(fetchPortfolios).mockResolvedValue({
      coins: [{ symbol: "BTC", assetType: "crypto", amount: 4, wallet: "wallet-a" }],
      sourceResults: [{ sourceId: "btc:0", label: "BTC wallet 1", walletIdentities: ["wallet-a"], status: "ok",
        coins: [{ symbol: "BTC", assetType: "crypto", amount: 4, wallet: "wallet-a" }] }],
      failedSources: [],
    } as never);
    await expect(refreshAllData(vi.fn(), {
      retrySourceId: "btc:0", previousSourceResults: previous,
      previousSnapshotId: "previous",
      previousSnapshotKey: JSON.stringify([["crypto", md5("wallet-a"), "BTC", 3, 300, 100]]),
    }, operation)).rejects.toThrow("Portfolio changed");
    expect(invoke).not.toHaveBeenCalled();
  });
});
