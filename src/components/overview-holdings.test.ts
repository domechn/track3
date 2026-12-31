import { describe, expect, it } from "vitest";
import { displayWeekPercent, holdingsWeekPriceChanges } from "./overview-holdings";

describe("overview holdings week change", () => {
  it("uses the same asset's unit price seven days apart across sources", () => {
    const rows = [
      { uuid: "week", assetType: "crypto", symbol: "BTC", amount: 2, value: 100 },
      { uuid: "week", assetType: "crypto", symbol: "BTC", amount: 1, value: 50 },
      { uuid: "latest", assetType: "crypto", symbol: "BTC", amount: 1, value: 60 },
      { uuid: "latest", assetType: "crypto", symbol: "USDT", amount: 50, value: 50 },
    ] as const;
    expect(holdingsWeekPriceChanges(rows, "week", "latest")["crypto:BTC"]).toBeCloseTo(20);
  });

  it("leaves unknown changes blank", () => {
    expect(holdingsWeekPriceChanges([
      { uuid: "latest", assetType: "stock", symbol: "AAPL", amount: 1, value: 30 },
    ], "week", "latest")).toEqual({});
  });

  it("renders rounded zero as neutral", () => {
    expect(displayWeekPercent(0.04)).toBe("0.0%");
    expect(displayWeekPercent(-0.04)).toBe("0.0%");
    expect(displayWeekPercent(6.4)).toBe("+6.4%");
  });
});

describe("holdingsWeekPriceChanges with groupFiat", () => {
  const rows = [
    { uuid: "a", assetType: "fiat" as const, symbol: "EUR", amount: 1000, value: 1100 },
    { uuid: "a", assetType: "stock" as const, symbol: "USD", amount: 900, value: 900 },
    { uuid: "a", assetType: "crypto" as const, symbol: "USD", amount: 10, value: 5 },
    // a week later: the euro is up 10%, 100 USD of broker cash was added, the USD token doubled
    { uuid: "b", assetType: "fiat" as const, symbol: "EUR", amount: 1000, value: 1210 },
    { uuid: "b", assetType: "stock" as const, symbol: "USD", amount: 1000, value: 1000 },
    { uuid: "b", assetType: "crypto" as const, symbol: "USD", amount: 10, value: 10 },
  ];

  it("gives the combined row the exchange-rate effect on held currency, not the deposit", () => {
    const changes = holdingsWeekPriceChanges(rows, "a", "b", { groupFiat: true });
    // FX effect 110 on 2000 held; the 100 USD deposit is a flow
    expect(changes["fiat:USD"]).toBeCloseTo(110 / 2000 * 100, 10);
    expect(changes["fiat:EUR"]).toBeUndefined();
    expect(changes["stock:USD"]).toBeUndefined();
    expect(changes["crypto:USD"]).toBeCloseTo(100, 10);
  });

  it("measures the exchange-rate move against the currency held at both ends, not cash that left", () => {
    const withdrawn = [
      { uuid: "a", assetType: "fiat" as const, symbol: "JPY", amount: 150000, value: 1000 },
      { uuid: "a", assetType: "fiat" as const, symbol: "EUR", amount: 9000, value: 10000 },
      // the yen is up 10%; all the euros left during the week
      { uuid: "b", assetType: "fiat" as const, symbol: "JPY", amount: 150000, value: 1100 },
    ];
    expect(holdingsWeekPriceChanges(withdrawn, "a", "b", { groupFiat: true })["fiat:USD"]).toBeCloseTo(10, 10);
  });

  it("is unchanged when off", () => {
    expect(holdingsWeekPriceChanges(rows, "a", "b", { groupFiat: false })).toEqual(holdingsWeekPriceChanges(rows, "a", "b"));
    expect(holdingsWeekPriceChanges(rows, "a", "b")["fiat:EUR"]).toBeCloseTo(10, 10);
  });
});
