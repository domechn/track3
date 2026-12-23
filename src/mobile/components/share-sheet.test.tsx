import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { fakeCanvas } from "@/components/share-card/test-canvas";

const charts = vi.hoisted(() => ({
  calculateTotalProfit: vi.fn(),
  getAvailableDates: vi.fn(),
  queryLatestAssetsPercentage: vi.fn(),
  queryTotalValue: vi.fn(),
}));
vi.mock("@/middlelayers/charts", () => charts);
const exporter = vi.hoisted(() => ({ copyShareCard: vi.fn(), shareShareCard: vi.fn(), canShareShareCard: vi.fn(() => true) }));
vi.mock("@/components/share-card/export", async (original) => ({ ...(await original<typeof import("@/components/share-card/export")>()), ...exporter }));

import ShareSheet from "./share-sheet";

const latest = new Date("2026-10-31T08:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  exporter.canShareShareCard.mockReturnValue(true);
  charts.getAvailableDates.mockResolvedValue(Array.from({ length: 40 }, (_, index) => new Date(latest.getTime() - (39 - index) * 86_400_000)));
  charts.queryLatestAssetsPercentage.mockResolvedValue([{ coin: "ETH", assetType: "crypto", amount: 3, value: 9_000, percentage: 100, chartColor: "x", wallet: "0xwallet" }]);
  charts.queryTotalValue.mockResolvedValue({ totalValue: 9_000 });
  charts.calculateTotalProfit.mockResolvedValue({ total: null, knownTotal: 10, percentage: null, unknownCoins: [{ symbol: "ETH", assetType: "crypto" }], coins: [{ symbol: "ETH", assetType: "crypto", value: null, percentage: null, isUnknown: true }] });
  exporter.shareShareCard.mockResolvedValue("shared");
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => fakeCanvas().ctx as never);
});

const currency = { currency: "USD", alias: "USD", symbol: "$", rate: 1 };

async function openSheet() {
  fireEvent.click(screen.getByRole("button", { name: "Share" }));
  const sheet = await screen.findByRole("dialog", { name: "Share image" });
  await within(sheet).findByRole("img");
  return sheet;
}

it("opens a sheet with money off and shares the PNG through the system sheet", async () => {
  render(<ShareSheet currency={currency} quoteColor="green-up-red-down" />);
  const sheet = await openSheet();
  const img = within(sheet).getByRole("img");
  await waitFor(() => expect(img).toHaveAttribute("aria-label", expect.stringContaining("Return · 30D: — (Cost basis missing for some coins)")));
  expect(img.getAttribute("aria-label")).not.toMatch(/\$|0xwallet/);
  for (const name of ["Total value", "Profit/loss amount", "Per-coin amount and price"]) {
    expect(within(sheet).getByRole("switch", { name })).toHaveAttribute("aria-checked", "false");
  }
  await act(async () => { fireEvent.click(within(sheet).getByRole("button", { name: "Share image" })); });
  expect(exporter.shareShareCard).toHaveBeenCalledWith(expect.objectContaining({ title: "My portfolio" }), "track3-share-2026-10-31.png");
  await waitFor(() => expect(sheet.querySelector(".t3-share-layout")).toHaveAttribute("data-action", "shared"));
});

it("resets money options each time the sheet opens", async () => {
  render(<ShareSheet currency={currency} quoteColor="green-up-red-down" />);
  let sheet = await openSheet();
  fireEvent.click(within(sheet).getByRole("switch", { name: "Total value" }));
  await waitFor(() => expect(within(sheet).getByRole("img").getAttribute("aria-label")).toContain("Total value: $9,000.00"));
  fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  sheet = await openSheet();
  expect(within(sheet).getByRole("switch", { name: "Total value" })).toHaveAttribute("aria-checked", "false");
  expect(within(sheet).getByRole("img").getAttribute("aria-label")).not.toMatch(/\$/);
});

it("falls back to saving the PNG when there is no system share sheet", async () => {
  exporter.canShareShareCard.mockReturnValue(false);
  exporter.shareShareCard.mockResolvedValue("saved");
  render(<ShareSheet currency={currency} quoteColor="green-up-red-down" />);
  fireEvent.click(screen.getByRole("button", { name: "Share" }));
  const sheet = await screen.findByRole("dialog", { name: "Share image" });
  await within(sheet).findByRole("img");
  await act(async () => { fireEvent.click(within(sheet).getByRole("button", { name: "Save PNG" })); });
  await waitFor(() => expect(within(sheet).getByRole("status")).toHaveTextContent("PNG saved"));
});

it("waits for returns before sharing, locks the options while sharing and links details to Total value", async () => {
  let loaded!: (value: unknown) => void;
  charts.calculateTotalProfit.mockReturnValue(new Promise((resolve) => { loaded = resolve; }));
  let shared!: (value: "shared") => void;
  exporter.shareShareCard.mockReturnValue(new Promise((resolve) => { shared = resolve; }));
  render(<ShareSheet currency={currency} quoteColor="green-up-red-down" />);
  const sheet = await openSheet();
  expect(within(sheet).getByTestId("share-money-reveals")).toHaveTextContent("Per-coin amount and price can only be on together with Total value");
  const share = within(sheet).getByRole("button", { name: "Share image" });
  expect(share).toBeDisabled();
  expect(within(sheet).getByRole("button", { name: "Copy image" })).toBeDisabled();
  await act(async () => { loaded({ total: 10, percentage: 1, unknownCoins: [], coins: [] }); });
  await waitFor(() => expect(share).toBeEnabled());

  fireEvent.click(within(sheet).getByRole("switch", { name: "Per-coin amount and price" }));
  expect(within(sheet).getByRole("switch", { name: "Total value" })).toHaveAttribute("aria-checked", "true");
  await act(async () => { fireEvent.click(share); });
  expect(sheet.querySelector(".t3-share-layout")).toHaveAttribute("data-action", "working");
  expect(within(sheet).getByRole("switch", { name: "Total value" })).toBeDisabled();
  expect(within(sheet).getByRole("radio", { name: "Light" })).toBeDisabled();
  await act(async () => { shared("shared"); });
  await waitFor(() => expect(sheet.querySelector(".t3-share-layout")).toHaveAttribute("data-action", "shared"));
  fireEvent.click(within(sheet).getByRole("switch", { name: "Total value" }));
  expect(within(sheet).getByRole("switch", { name: "Per-coin amount and price" })).toHaveAttribute("aria-checked", "false");
});
