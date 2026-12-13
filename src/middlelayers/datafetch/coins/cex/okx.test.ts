import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendHttpRequest } from "../../utils/http";
import { OkxExchange } from "./okx";
import { getMemoryCacheInstance } from "../../utils/cache";
import { takeOptionalSourceFailures } from "../../utils/source-failure";
import bluebird from "bluebird";

vi.mock("../../utils/http", () => ({
  sendHttpRequest: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2023-11-14T22:13:20.000Z"));
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("OkxExchange", () => {
  it("stops dual investment pagination when the cursor repeats", async () => {
    vi.spyOn(bluebird, "delay").mockResolvedValue(undefined);
    vi.mocked(sendHttpRequest).mockImplementation(async (_method, url) => {
      if (url.includes("/account/balance")) return { data: [] } as never;
      if (url.includes("/finance/sfp/dcd/order-history")) {
        const calls = vi.mocked(sendHttpRequest).mock.calls.filter(([, path]) => path.includes("/finance/sfp/dcd/order-history")).length;
        if (calls > 2) throw new Error("unbounded pagination");
        return { data: Array.from({ length: 100 }, () =>
          ({ ordId: "same", state: "live", notionalSz: "1", notionalCcy: "BTC" })) } as never;
      }
      return { data: [] } as never;
    });
    const exchange = new OkxExchange("key", "secret", "pass");
    await exchange.fetchTotalBalance();
    expect(vi.mocked(sendHttpRequest).mock.calls.filter(([, url]) => url.includes("/finance/sfp/dcd/order-history"))).toHaveLength(2);
    expect(takeOptionalSourceFailures(exchange)?.endpoints).toContain("Dual investment");
  });

  it("stops dual investment pagination at 100 pages", async () => {
    vi.spyOn(bluebird, "delay").mockResolvedValue(undefined);
    let page = 0;
    vi.mocked(sendHttpRequest).mockImplementation(async (_method, url) => {
      if (url.includes("/account/balance")) return { data: [] } as never;
      if (url.includes("/finance/sfp/dcd/order-history")) {
        if (++page > 100) throw new Error("unbounded pagination");
        return { data: Array.from({ length: 100 }, () => ({
          ordId: String(page), state: "live", notionalSz: "1", notionalCcy: "BTC",
        })) } as never;
      }
      return { data: [] } as never;
    });
    const exchange = new OkxExchange("key", "secret", "pass");
    await exchange.fetchTotalBalance();
    expect(page).toBe(100);
    expect(takeOptionalSourceFailures(exchange)?.endpoints).toContain("Dual investment");
  });

  it("expires staking offer limits before a later portfolio refresh", async () => {
    getMemoryCacheInstance().clearCache();
    let offerLimit = "2";
    vi.mocked(sendHttpRequest).mockImplementation(async (_method, url) => {
      if (url.includes("/account/balance")) return { data: [] } as never;
      if (url.includes("/finance/staking-defi/orders-active")) return { data: [
        { productId: "p", state: "2", ccy: "BTC", investData: [{ amt: "10" }] },
      ] } as never;
      if (url.includes("/finance/staking-defi/offers")) return { data: [
        { productId: "p", fastRedemptionDailyLimit: offerLimit },
      ] } as never;
      return { data: [] } as never;
    });
    const exchange = new OkxExchange("key", "secret", "pass");
    expect(await exchange.fetchTotalBalance()).toEqual({ BTC: 8 });
    offerLimit = "4";
    await vi.advanceTimersByTimeAsync(601000);
    expect(await exchange.fetchTotalBalance()).toEqual({ BTC: 6 });
  });
  it("rejects an HTTP 200 response carrying a nonzero OKX error code", async () => {
    vi.mocked(sendHttpRequest).mockResolvedValue({ code: "50001", msg: "API error", data: [] });
    await expect(new OkxExchange("key", "secret", "pass").fetchTotalBalance()).rejects.toThrow("OKX API error");
  });
  it("signs private paths and merges normalized non-zero balances", async () => {
    vi.mocked(sendHttpRequest)
      .mockResolvedValueOnce({
        data: [
          {
            details: [
              { ccy: "btc", eq: "1" },
              { ccy: "eth", eq: "0" },
            ],
          },
        ],
      })
      .mockResolvedValueOnce({
        data: [
          { ccy: "btc", amt: "2" },
          { ccy: "sol", amt: "0" },
        ],
      })
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValueOnce({ data: [] });
    const exchange = new OkxExchange(
      "test-key",
      "test-secret",
      "test-passphrase",
    );

    await expect(exchange.fetchTotalBalance()).resolves.toEqual({ BTC: 3 });
    expect(sendHttpRequest).toHaveBeenNthCalledWith(
      1,
      "GET",
      "https://www.okx.com/api/v5/account/balance",
      5000,
      {
        Accept: "application/json",
        "Content-Type": "application/json",
        "OK-ACCESS-SIGN": "R/Lhks5ByWxJgdTcfdhiv8GUcmIM43DuLsoJqM7j73k=",
        "OK-ACCESS-TIMESTAMP": "1700000000",
        "OK-ACCESS-KEY": "test-key",
        "OK-ACCESS-PASSPHRASE": "test-passphrase",
      },
    );
    expect(sendHttpRequest).toHaveBeenCalledWith(
      "GET",
      "https://www.okx.com/api/v5/finance/sfp/dcd/order-history?state=live&limit=100",
      5000,
      expect.objectContaining({
        "OK-ACCESS-SIGN": "e1aSXGH6v2UY1dQNube04v4a4gMXxfSt8BfGp2/BcBk=",
      }),
    );
  });

  it("validates only the required spot endpoint when optional products fail", async () => {
    vi.mocked(sendHttpRequest)
      .mockResolvedValueOnce({
        data: [{ details: [{ ccy: "btc", eq: "1" }] }],
      })
      .mockRejectedValueOnce(new Error("savings unavailable"))
      .mockRejectedValueOnce(new Error("funding unavailable"))
      .mockRejectedValueOnce(new Error("staking unavailable"))
      .mockRejectedValueOnce(new Error("defi unavailable"))
      .mockRejectedValueOnce(new Error("dual unavailable"));
    const exchange = new OkxExchange("key", "secret", "passphrase");

    await expect(exchange.verifyConfig()).resolves.toBe(true);

    vi.mocked(sendHttpRequest).mockReset();
    vi.mocked(sendHttpRequest).mockRejectedValue(new Error("invalid key"));
    await expect(exchange.verifyConfig()).resolves.toBe(false);
  });

  it("maps only positive spot USDT ticker prices", async () => {
    vi.mocked(sendHttpRequest).mockResolvedValue({
      data: [
        { instId: "BTC-USDT", last: "65000" },
        { instId: "ETH-USDT", last: "0" },
        { instId: "SOL-BTC", last: "0.002" },
      ],
    });
    const exchange = new OkxExchange("key", "secret", "passphrase");

    await expect(exchange.fetchCoinsPrice()).resolves.toEqual({ BTC: 65000 });
    expect(sendHttpRequest).toHaveBeenCalledWith(
      "GET",
      "https://www.okx.com/api/v5/market/tickers?instType=SPOT",
    );
  });
});
