import { beforeEach, describe, expect, it, vi } from "vitest";
import { OthersAnalyzer } from "./others";
import { GlobalConfig } from "../types";
import { listAllCurrencyRates, listStoredCurrencyRates } from "../../configuration";
import { takeOptionalSourceFailures } from "../utils/source-failure";

vi.mock("../../configuration", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../configuration")>()),
  listAllCurrencyRates: vi.fn(),
  listStoredCurrencyRates: vi.fn(),
}));

function makeConfig(others: GlobalConfig["others"], overrides: Partial<GlobalConfig> = {}): GlobalConfig {
  return {
    configs: { groupUSD: false }, exchanges: [], erc20: { addresses: [] }, trc20: { addresses: [] },
    btc: { addresses: [] }, sol: { addresses: [] }, doge: { addresses: [] }, ton: { addresses: [] },
    sui: { addresses: [] }, stockConfig: { brokers: [] }, others, ...overrides,
  } as GlobalConfig;
}

const rate = (currency: string, value: number) => ({ currency, rate: value, alias: currency, symbol: currency, priority: 1 });
const manual = { kind: "manual" as const, usd: 7, setAt: "2026-01-01T00:00:00.000Z" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listAllCurrencyRates).mockResolvedValue([rate("USD", 1), rate("HKD", 8), rate("TWD", 32)] as never);
  vi.mocked(listStoredCurrencyRates).mockResolvedValue([rate("HKD", 7.8), rate("TWD", 31)] as never);
});

describe("OthersAnalyzer fiat entries", () => {
  it("values a fiat entry from currency rates as cash and ignores its stored custom price", async () => {
    const analyzer = new OthersAnalyzer(makeConfig([
      { symbol: "HKD", amount: 800, kind: "fiat", kindSymbol: "HKD", price: manual },
      { symbol: "usd", amount: 5, kind: "fiat", kindSymbol: "USD" },
    ]));
    expect(await analyzer.loadPortfolio()).toEqual([
      { symbol: "HKD", assetType: "fiat", amount: 800, wallet: "others", chain: "unknown", price: { base: "usd", value: 1 / 8 } },
      { symbol: "USD", assetType: "fiat", amount: 5, wallet: "others", chain: "unknown", price: { base: "usd", value: 1 } },
    ]);
    expect(takeOptionalSourceFailures(analyzer)).toBeUndefined();
  });

  it("does not ask for rates when no entry is fiat, and entries without kind are unchanged", async () => {
    const analyzer = new OthersAnalyzer(makeConfig([
      { symbol: "HKD", amount: 2, price: manual },
      { symbol: "CAD", amount: 3, kind: "crypto", kindSymbol: "CAD" },
      { symbol: "NOVA", amount: 1, kind: "fiat", kindSymbol: "NOVA" },
    ]));
    expect(await analyzer.loadPortfolio()).toEqual([
      { symbol: "HKD", assetType: "crypto", amount: 2, wallet: "others", chain: "unknown", customPrice: manual },
      { symbol: "CAD", assetType: "crypto", amount: 3, wallet: "others", chain: "unknown" },
      // kind: fiat on a code the app does not know falls back to today's behaviour.
      { symbol: "NOVA", assetType: "crypto", amount: 1, wallet: "others", chain: "unknown" },
    ]);
    expect(listAllCurrencyRates).not.toHaveBeenCalled();
  });

  it("uses the last stored rate with a source warning when the rate refresh fails", async () => {
    vi.mocked(listAllCurrencyRates).mockRejectedValue(new Error("rate request failed"));
    const analyzer = new OthersAnalyzer(makeConfig([{ symbol: "HKD", amount: 78, kind: "fiat", kindSymbol: "HKD" }]));
    expect(await analyzer.loadPortfolio()).toEqual([
      expect.objectContaining({ symbol: "HKD", assetType: "fiat", amount: 78, price: { base: "usd", value: 1 / 7.8 } }),
    ]);
    expect(takeOptionalSourceFailures(analyzer)).toEqual({ category: "network", endpoints: ["Fiat rate"] });
  });

  it("uses the stored rate when the refreshed list no longer has the currency", async () => {
    vi.mocked(listAllCurrencyRates).mockResolvedValue([rate("HKD", 8)] as never);
    const analyzer = new OthersAnalyzer(makeConfig([{ symbol: "TWD", amount: 31, kind: "fiat", kindSymbol: "TWD" }]));
    expect(await analyzer.loadPortfolio()).toEqual([
      expect.objectContaining({ symbol: "TWD", price: { base: "usd", value: 1 / 31 } }),
    ]);
    expect(takeOptionalSourceFailures(analyzer)?.endpoints).toEqual(["Fiat rate"]);
  });

  it("reports a failure and emits the holding unpriced, never at zero, when there is no rate at all", async () => {
    vi.mocked(listAllCurrencyRates).mockRejectedValue(new Error("rate request failed"));
    vi.mocked(listStoredCurrencyRates).mockResolvedValue([] as never);
    const analyzer = new OthersAnalyzer(makeConfig([
      { symbol: "KRW", amount: 1000, kind: "fiat", kindSymbol: "KRW" },
      { symbol: "NOVA", amount: 1 },
    ]));
    const coins = await analyzer.loadPortfolio();
    expect(coins.map((coin) => [coin.assetType, coin.symbol, coin.amount])).toEqual([["fiat", "KRW", 1000], ["crypto", "NOVA", 1]]);
    expect(coins[0].price).toBeUndefined();
    expect(coins.some((coin) => coin.price?.value === 0)).toBe(false);
    expect(takeOptionalSourceFailures(analyzer)?.endpoints).toEqual(["Fiat rate", "Fiat rate missing"]);
  });

  it("emits fiat, crypto and attached entries with the same symbol as separate identities", async () => {
    const analyzer = new OthersAnalyzer(makeConfig([
      { symbol: "HKD", amount: 8, kind: "fiat", kindSymbol: "HKD" },
      { symbol: "HKD", amount: 1, kind: "crypto", kindSymbol: "HKD" },
      { symbol: "HKD", amount: 16, kind: "fiat", kindSymbol: "HKD", attachTo: { kind: "cex", type: "binance", identity: "k" } },
    ], { exchanges: [{ name: "binance", initParams: { apiKey: "k", secret: "s" } }] }));
    expect((await analyzer.loadPortfolio()).map((coin) => [coin.assetType, coin.symbol, coin.wallet])).toEqual([
      ["fiat", "HKD", "others"],
      ["crypto", "HKD", "others"],
      ["fiat", "HKD", "binance-k"],
    ]);
  });
});
