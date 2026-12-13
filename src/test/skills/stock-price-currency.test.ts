import { expect, it, vi } from "vitest";
import { fetchStockPrices } from "../../middlelayers/datafetch/utils/price";
import { getPrices } from "../../middlelayers/ai/skills/functions/prices";
import { ASSET_HANDLER } from "../../middlelayers/entities/assets";
import { invoke } from "@tauri-apps/api/core";

vi.mock("../../middlelayers/datafetch/utils/price", () => ({
  fetchStockPrices: vi.fn(),
}));
vi.mock("../../middlelayers/entities/assets", () => ({
  ASSET_HANDLER: { listAllSymbols: vi.fn(), listAssetsAfterCreatedAt: vi.fn() },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

it("quotes a held stock in auto mode even when the all-symbol list includes it", async () => {
  vi.mocked(ASSET_HANDLER.listAllSymbols).mockResolvedValue(["AAPL"]);
  vi.mocked(ASSET_HANDLER.listAssetsAfterCreatedAt).mockResolvedValue([
    { symbol: "AAPL", assetType: "stock" },
  ] as never);
  vi.mocked(fetchStockPrices).mockResolvedValue({ AAPL: 200 });
  expect(await getPrices(["AAPL"], "auto")).toEqual({ AAPL: { priceUsd: 200, type: "stock" } });
  expect(invoke).not.toHaveBeenCalled();
});

it("keeps broker cash symbols out of explicit stock price queries", async () => {
  vi.mocked(fetchStockPrices).mockResolvedValue({ USD: 366.21, AAPL: 200 });

  const prices = await getPrices(["USD", "AAPL"], "stock");

  expect(fetchStockPrices).toHaveBeenCalledWith(["AAPL"]);
  expect(prices).toEqual({ AAPL: { priceUsd: 200, type: "stock" } });
});

it("quotes real stock tickers that also name currencies", async () => {
  vi.mocked(fetchStockPrices).mockResolvedValue({ AMD: 10, NIO: 20, TTD: 30 });

  const prices = await getPrices(["AMD", "NIO", "TTD"], "stock");

  expect(fetchStockPrices).toHaveBeenCalledWith(["AMD", "NIO", "TTD"]);
  expect(prices).toEqual({
    AMD: { priceUsd: 10, type: "stock" },
    NIO: { priceUsd: 20, type: "stock" },
    TTD: { priceUsd: 30, type: "stock" },
  });
});
