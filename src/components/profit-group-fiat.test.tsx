import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import DesktopProfit from "@/components/profit";
import MobileProfit from "@/mobile/components/profit";
import { setGroupFiatShown } from "@/contexts/group-fiat";

const { calculateTotalProfitMock } = vi.hoisted(() => ({ calculateTotalProfitMock: vi.fn() }));

vi.mock("@/middlelayers/charts", () => ({
  calculateTotalProfit: calculateTotalProfitMock,
  queryTotalValue: vi.fn(async () => ({ totalValue: 0 })),
}));
vi.mock("@/middlelayers/charts-attribution-data", () => ({ queryAttribution: vi.fn(async () => undefined) }));

const usd = { currency: "USD", symbol: "$", rate: 1, alias: "usd" };
const coin = (symbol: string, assetType: "fiat" | "stock" | "crypto", value: number, percentage: number) =>
  ({ symbol, assetType, value, percentage, buyAmount: 0, sellAmount: 0, costAvgPrice: 0, sellAvgPrice: 0 });

describe.each([["desktop", DesktopProfit], ["mobile", MobileProfit]] as const)("%s Profit card with Combine fiat into USD", (_name, Profit) => {
  beforeEach(() => {
    calculateTotalProfitMock.mockResolvedValue({
      total: 145, percentage: 5,
      coins: [coin("EUR", "fiat", 100, 10), coin("GBP", "stock", -5, -4), coin("BTC", "crypto", 50, 5)],
    });
  });
  afterEach(() => act(() => setGroupFiatShown(false)));

  const renderProfit = () => render(<MemoryRouter><Profit currency={usd} quoteColor="green-up-red-down"
    dateRange={{ start: new Date("2024-01-01"), end: new Date("2024-01-09") }} /></MemoryRouter>);

  it("lists each currency when off", async () => {
    renderProfit();
    expect(await screen.findAllByText("EUR")).not.toHaveLength(0);
    expect(screen.getAllByText("GBP")).not.toHaveLength(0);
  });

  it("lists one USD row with the summed per-currency P&L when on", async () => {
    act(() => setGroupFiatShown(true));
    renderProfit();
    await waitFor(() => expect(screen.getAllByText("USD")).not.toHaveLength(0));
    expect(screen.queryByText("EUR")).toBeNull();
    expect(screen.queryByText("GBP")).toBeNull();
    expect(screen.getByText(/Total 2 coins/)).toBeInTheDocument();
    expect(document.body.textContent).toMatch(/\+\$95(\.00)?(?!\d)/);
  });
});
