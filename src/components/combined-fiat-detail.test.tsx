import { act, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const detail = vi.hoisted(() => vi.fn());
vi.mock("@/middlelayers/charts-assets", async (original) => ({
  ...await original<typeof import("@/middlelayers/charts-assets")>(), queryCombinedFiatDetail: detail,
}));

import CombinedFiatDetail from "./combined-fiat-detail";
import { setGroupFiatShown } from "@/contexts/group-fiat";

const usd = { currency: "USD", rate: 1, alias: "US dollar", symbol: "$" };
const range = { start: new Date("2026-01-01"), end: new Date("2026-01-03") };
const t = (key: string) => ({
  "fiat.combined.change": "Change since {date}", "fiat.combined.fx": "Exchange-rate effect",
  "fiat.combined.flow": "Moved in or out", "fiat.combined.label": "Fiat cash",
}[key] ?? key);

beforeEach(() => {
  act(() => setGroupFiatShown(false));
  detail.mockResolvedValue({
    parts: [
      { currency: "EUR", amount: 1000, value: 1200, rate: 1000 / 1200 },
      { currency: "USD", amount: 500, value: 500, rate: 1 },
    ],
    total: 1700,
    firstAt: "2026-01-01T12:00:00.000Z",
    latestAt: "2026-01-02T12:00:00.000Z",
    change: { valueBefore: 1600, valueAfter: 1700, valueChange: 100, flow: 0, fxEffect: 100, parts: [] },
  });
});

describe("CombinedFiatDetail", () => {
  it("lists each currency with its own amount, rate and USD value, and an FX-only change", async () => {
    render(<CombinedFiatDetail currency={usd} dateRange={range} t={t} />);
    await waitFor(() => expect(screen.getByTestId("combined-fiat-detail")).toHaveAttribute("data-state", "ready"));
    const parts = screen.getAllByTestId("combined-fiat-part");
    expect(parts.map((row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent))).toEqual([
      ["EUR", "1,000.00 EUR", "0.8333", "$1,200.00"],
      ["USD", "500.00 USD", "1.00", "$500.00"],
    ]);
    expect(screen.getByTestId("combined-fiat-total")).toHaveTextContent("$1,700");
    const change = screen.getByTestId("combined-fiat-change");
    expect(within(change).getByText(/Change since 1 Jan 2026/)).toBeInTheDocument();
    expect(screen.getByTestId("combined-fiat-flow")).toHaveTextContent("$0");
    expect(screen.getByTestId("combined-fiat-fx")).toHaveTextContent("+$100");
  });

  it("converts USD values into the display currency", async () => {
    render(<CombinedFiatDetail currency={{ currency: "EUR", rate: 0.5, alias: "Euro", symbol: "€" }} dateRange={range} t={t} />);
    await waitFor(() => expect(screen.getByTestId("combined-fiat-total")).toHaveTextContent("€850"));
  });

  it("is what the coin route shows for fiat USD when the setting is on", async () => {
    const { default: CoinRoute } = await import("./coin-analytics");
    act(() => setGroupFiatShown(true));
    render(<MemoryRouter initialEntries={["/coins/USD?assetType=fiat"]}><Routes>
      <Route path="/coins/:symbol" element={<CoinRoute currency={usd} dateRange={range} />} />
    </Routes></MemoryRouter>);
    expect(await screen.findByTestId("combined-fiat-detail")).toBeInTheDocument();
  });
});
