import { act, render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setGroupFiatShown } from "@/contexts/group-fiat";
import ComparisonFidelity from "./comparison-fidelity";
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
  StableCoinsQuery: class { listAllStableCoins() { return Promise.resolve([]); } },
}));
vi.mock("@/middlelayers/data", () => ({ listPortfolioSources: vi.fn(() => []) }));
vi.mock("@/middlelayers/sync/runtime", () => ({
  syncRuntime: { subscribe: () => () => {}, status: () => syncStatus },
}));
vi.mock("@/components/source-name-order", () => ({ useLatestWalletOrdinals: () => ordinals }));

const ordinals = {};
const syncStatus = { mode: "off" };

const currency = { currency: "USD", symbol: "$", rate: 1, alias: "usd" };

afterEach(() => act(() => setGroupFiatShown(false)));

describe.each([false, true])("iPhone with Combine fiat into USD %s", (groupFiat) => {
  it("tags a fiat USD row in the comparison only when the setting is on", () => {
    act(() => setGroupFiatShown(groupFiat));
    const coin = { symbol: "USD", assetType: "fiat" as const,
      amount: { base: 100, head: 150, changePercent: 50 }, price: { base: 1, head: 1, changePercent: 0 },
      value: { base: 100, head: 150, changePercent: 50 } };
    const { container } = render(<ComparisonFidelity currency={currency} quoteColor="green-up-red-down" busy={false}
      dateOptions={[
        { label: "2026-10-01", value: "a", snapshotLabel: "2026-10-01", displayLabel: "2026-10-01" },
        { label: "2026-10-31", value: "b", snapshotLabel: "2026-10-31", displayLabel: "2026-10-31" }]} baseId="a" headId="b"
      onBaseChange={vi.fn()} onHeadChange={vi.fn()} coins={[coin]} baseTotal={100} headTotal={150}
      masked={false} onToggleMask={vi.fn()} />);
    expect(container.querySelectorAll(".fd-fiat-cash-tag")).toHaveLength(groupFiat ? 1 : 0);
  });

  it("links overview movers as before when off, and the combined row to its fiat page when on", async () => {
    act(() => setGroupFiatShown(groupFiat));
    const at = "2026-10-31T09:41:00.000Z";
    const weekAgo = "2026-10-24T09:41:00.000Z";
    const asset = (uuid: string, createdAt: string, symbol: string, assetType: string, value: number) =>
      ({ id: 1, uuid, createdAt, symbol, assetType, amount: value, price: 1, value });
    vi.mocked(queryTotalValues).mockResolvedValue([
      { timestamp: Date.parse(weekAgo), totalValue: 300 },
      { timestamp: Date.parse(at), totalValue: 400 },
    ] as never);
    vi.mocked(queryHistoricalData).mockResolvedValue([
      { id: "latest", createdAt: at, total: 400, transactions: [], assets: [
        asset("latest", at, "BTC", "crypto", 200), asset("latest", at, "EUR", "fiat", 200)] },
      { id: "week", createdAt: weekAgo, total: 300, transactions: [], assets: [
        asset("week", weekAgo, "BTC", "crypto", 150), asset("week", weekAgo, "EUR", "fiat", 150)] },
    ] as never);
    vi.mocked(queryLatestAssetsPercentage).mockResolvedValue([
      { coin: "BTC", assetType: "crypto", amount: 1, value: 200, percentage: 50, chartColor: "red" },
    ]);
    vi.mocked(queryTotalValue).mockResolvedValue({ totalValue: 400, excludedSources: [] } as never);
    const range = { start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-11-01T00:00:00Z") };
    render(<MemoryRouter><OverviewFidelity currency={currency} dateRange={range} allTimeRange={range}
      quoteColor="green-up-red-down" /></MemoryRouter>);
    await waitFor(() => expect(document.querySelectorAll(".fd-overview-mover").length).toBeGreaterThan(1));
    const links = [...document.querySelectorAll<HTMLAnchorElement>(".fd-overview-mover")].map((link) => link.getAttribute("href"));
    // origin/master: anything not stock links as crypto.
    expect(links).toContain(groupFiat ? "/coins/USD?assetType=fiat" : "/coins/EUR?assetType=crypto");
  });
});

it("gives the combined row's 7D the exchange-rate move on currency held all week", async () => {
  act(() => setGroupFiatShown(true));
  const at = "2026-10-31T09:41:00.000Z";
  const weekAgo = "2026-10-24T09:41:00.000Z";
  const asset = (uuid: string, createdAt: string, symbol: string, amount: number, value: number) =>
    ({ id: 1, uuid, createdAt, symbol, assetType: "fiat", amount, price: value / amount, value });
  vi.mocked(queryTotalValues).mockResolvedValue([
    { timestamp: Date.parse(weekAgo), totalValue: 11000 },
    { timestamp: Date.parse(at), totalValue: 1100 },
  ] as never);
  // The yen is up 10%; all the euros left during the week.
  vi.mocked(queryHistoricalData).mockResolvedValue([
    { id: "latest", createdAt: at, total: 1100, transactions: [], assets: [asset("latest", at, "JPY", 150000, 1100)] },
    { id: "week", createdAt: weekAgo, total: 11000, transactions: [], assets: [
      asset("week", weekAgo, "JPY", 150000, 1000), asset("week", weekAgo, "EUR", 9000, 10000)] },
  ] as never);
  vi.mocked(queryLatestAssetsPercentage).mockResolvedValue([
    { coin: "USD", assetType: "fiat", amount: 1100, value: 1100, percentage: 100, chartColor: "red" },
  ]);
  vi.mocked(queryTotalValue).mockResolvedValue({ totalValue: 1100, excludedSources: [] } as never);
  const range = { start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-11-01T00:00:00Z") };
  render(<MemoryRouter><OverviewFidelity currency={currency} dateRange={range} allTimeRange={range}
    quoteColor="green-up-red-down" /></MemoryRouter>);
  await waitFor(() => expect(document.querySelector(".fd-overview-holdings .fd-overview-row")).toBeInTheDocument());
  expect(document.querySelector(".fd-overview-holdings .fd-overview-row")).toHaveTextContent(/\+10\.0%\s*7D/);
});
