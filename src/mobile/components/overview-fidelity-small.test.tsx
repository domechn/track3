import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import OverviewFidelity from "./overview-fidelity";
import { queryHistoricalData, queryLatestAssetsPercentage, queryTotalValue, queryTotalValues } from "@/middlelayers/charts";

vi.mock("@/middlelayers/charts", () => ({
  queryHistoricalData: vi.fn(), queryLatestAssetsPercentage: vi.fn(),
  queryTotalValue: vi.fn(), queryTotalValues: vi.fn(), queryAssetChange: vi.fn(),
}));
vi.mock("@/middlelayers/configuration", () => ({
  loadAIConfig: vi.fn(async () => ({})),
  getConfiguration: vi.fn(async () => ({ configs: { groupUSD: false }, others: [] })),
}));
vi.mock("@/middlelayers/license", () => ({ isProVersion: vi.fn(async () => ({ isPro: false })) }));
vi.mock("@/middlelayers/datafetch/coins/stable", () => ({
  StableCoinsQuery: class { listAllStableCoins() { return Promise.resolve(["USDC"]); } },
}));
vi.mock("@/middlelayers/data", () => ({ listPortfolioSources: vi.fn(() => []) }));
vi.mock("@/middlelayers/sync/runtime", () => ({
  syncRuntime: { subscribe: () => () => {}, status: () => syncStatus },
}));
vi.mock("@/components/source-name-order", () => ({
  useLatestWalletOrdinals: () => ordinals,
}));

const syncStatus = { mode: "off" };
const ordinals = {};

it("hides USDC below 1 USD but keeps small USDT in phone overview", async () => {
  const at = "2026-10-31T09:41:00.000Z";
  vi.mocked(queryTotalValues).mockResolvedValue([
    { timestamp: Date.parse(at) - 86400000, totalValue: 900 },
    { timestamp: Date.parse(at), totalValue: 1001.05 },
  ] as never);
  vi.mocked(queryHistoricalData).mockResolvedValue([
    { id: "latest", createdAt: at, total: 1001.05,
      assets: [{ id: 1, uuid: "latest", createdAt: at, symbol: "BTC",
        assetType: "crypto", amount: 1, price: 1000, value: 1000 }], transactions: [] },
  ] as never);
  vi.mocked(queryLatestAssetsPercentage).mockResolvedValue([
    { coin: "BTC", assetType: "crypto", amount: 1, value: 1000, percentage: 99.9, chartColor: "red" },
    { coin: "USD", assetType: "stock", amount: 0.5, value: 0.5, percentage: 0.05, chartColor: "red" },
    { coin: "USDC", assetType: "crypto", amount: 0.5, value: 0.5, percentage: 0.05, chartColor: "red" },
    { coin: "USDT", assetType: "crypto", amount: 0.05, value: 0.05, percentage: 0.005, chartColor: "red" },
  ]);
  vi.mocked(queryTotalValue).mockResolvedValue({ totalValue: 1001.05, excludedSources: [] } as never);
  const dateRange = { start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-11-01T00:00:00Z") };
  render(<MemoryRouter><OverviewFidelity currency={{ currency: "USD", symbol: "$", rate: 1, alias: "usd" }}
    dateRange={dateRange} allTimeRange={dateRange} quoteColor="green-up-red-down" /></MemoryRouter>);
  await waitFor(() => expect(screen.getByTestId("small-holdings-toggle")).toHaveTextContent("Show 1 small holdings"));
  expect(document.querySelectorAll(".fd-overview-holdings .fd-overview-row")).toHaveLength(3);
  expect(document.querySelector(".fd-overview-holdings")).toHaveTextContent("USDT");
  expect(document.querySelector(".fd-overview-holdings")).not.toHaveTextContent("USDC");
  expect(document.querySelector(".fd-overview-value")).toHaveTextContent("$1,001.05");
  fireEvent.click(screen.getByTestId("small-holdings-toggle"));
  expect(document.querySelectorAll(".fd-overview-holdings .fd-overview-row")).toHaveLength(4);
  expect(document.querySelector(".fd-overview-holdings")).toHaveTextContent("USDC");
});

it("shows no phone small-holdings counter when the latest stored rows contain no small holding", async () => {
  const at = "2026-10-31T09:41:00.000Z";
  vi.mocked(queryTotalValues).mockResolvedValue([
    { timestamp: Date.parse(at), totalValue: 1000 },
  ] as never);
  vi.mocked(queryHistoricalData).mockResolvedValue([
    { id: "latest", createdAt: at, total: 1000,
      assets: [{ id: 1, uuid: "latest", createdAt: at, symbol: "BTC",
        assetType: "crypto", amount: 1, price: 1000, value: 1000 }], transactions: [] },
  ] as never);
  vi.mocked(queryLatestAssetsPercentage).mockResolvedValue([
    { coin: "BTC", assetType: "crypto", amount: 1, value: 1000, percentage: 100, chartColor: "red" },
  ]);
  vi.mocked(queryTotalValue).mockResolvedValue({ totalValue: 1000, excludedSources: [] } as never);
  const dateRange = { start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-11-01T00:00:00Z") };
  render(<MemoryRouter><OverviewFidelity currency={{ currency: "USD", symbol: "$", rate: 1, alias: "usd" }}
    dateRange={dateRange} allTimeRange={dateRange} quoteColor="green-up-red-down" /></MemoryRouter>);
  await waitFor(() => expect(document.querySelectorAll(".fd-overview-holdings .fd-overview-row")).toHaveLength(1));
  expect(screen.queryByTestId("small-holdings-toggle")).not.toBeInTheDocument();
});
