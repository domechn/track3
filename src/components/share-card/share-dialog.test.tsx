import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeCanvas } from "./test-canvas";

const charts = vi.hoisted(() => ({
  calculateTotalProfit: vi.fn(),
  getAvailableDates: vi.fn(),
  queryLatestAssetsPercentage: vi.fn(),
  queryTotalValue: vi.fn(),
}));
vi.mock("@/middlelayers/charts", () => charts);
const exporter = vi.hoisted(() => ({ copyShareCard: vi.fn(), exportShareCard: vi.fn() }));
vi.mock("./export", async (original) => ({ ...(await original<typeof import("./export")>()), ...exporter }));

import ShareDialog from "./share-dialog";

const day = 86_400_000;
const latest = new Date("2026-10-31T08:00:00Z");
const drawn: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  drawn.length = 0;
  charts.getAvailableDates.mockResolvedValue(Array.from({ length: 40 }, (_, index) => new Date(latest.getTime() - (39 - index) * day)));
  charts.queryLatestAssetsPercentage.mockResolvedValue([
    { coin: "BTC", assetType: "crypto", amount: 0.5, value: 60_000, percentage: 60, chartColor: "x", wallet: "bc1qsecretwallet" },
    { coin: "LUNA", assetType: "crypto", amount: 100, value: 40_000, percentage: 40, chartColor: "x", wallet: "Binance main" },
  ]);
  charts.queryTotalValue.mockResolvedValue({ totalValue: 100_000 });
  charts.calculateTotalProfit.mockResolvedValue({
    total: -1_234.5, percentage: -1.2, unknownCoins: [],
    coins: [{ symbol: "BTC", assetType: "crypto", value: 800, percentage: 1.4 }, { symbol: "LUNA", assetType: "crypto", value: -2_034.5, percentage: -4.8 }],
  });
  exporter.exportShareCard.mockResolvedValue(true);
  exporter.copyShareCard.mockResolvedValue(undefined);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => {
    const { ctx, texts } = fakeCanvas();
    const fill = ctx.fillText.bind(ctx);
    ctx.fillText = (text: string, x: number, y: number) => { drawn.push(text); texts.length = 0; fill(text, x, y); };
    return ctx as never;
  });
});

const currency = { currency: "USD", alias: "USD", symbol: "$", rate: 1 };
const moneySwitches = ["Total value", "Profit/loss amount", "Per-coin amount and price"];

async function open() {
  fireEvent.click(screen.getByRole("button", { name: "Share" }));
  const dialog = await screen.findByRole("dialog");
  await waitFor(() => expect(dialog.querySelector(".t3-share-layout")).toHaveAttribute("data-state", "ready"));
  await waitFor(() => expect(within(dialog).getByRole("img")).toHaveAttribute("aria-label", expect.stringContaining("Return · 30D: −1.20%")));
  return dialog;
}

describe("ShareDialog", () => {
  it("opens with money off, draws no amounts or wallets, and resets money options on reopen", async () => {
    render(<ShareDialog currency={currency} quoteColor="green-up-red-down" />);
    let dialog = await open();
    for (const name of moneySwitches) expect(within(dialog).getByRole("switch", { name })).toHaveAttribute("aria-checked", "false");
    const alt = within(dialog).getByRole("img").getAttribute("aria-label")!;
    expect(alt).toContain("LUNA 40.0% −4.80%");
    expect(alt).not.toMatch(/\$/);
    await waitFor(() => expect(drawn).toContain("track3.dev"));
    expect(drawn.join("\n")).not.toMatch(/\$|secretwallet|Binance/);
    expect(charts.calculateTotalProfit).toHaveBeenCalledTimes(1);

    for (const name of moneySwitches) fireEvent.click(within(dialog).getByRole("switch", { name }));
    await waitFor(() => expect(within(dialog).getByRole("img")).toHaveAttribute("aria-label", expect.stringContaining("Total value: $100,000.00")));
    expect(within(dialog).getByRole("img").getAttribute("aria-label")).toContain("Profit/loss · 30D: −$1,234.50");
    expect(drawn.join("\n")).not.toMatch(/secretwallet|Binance/);

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    dialog = await open();
    for (const name of moneySwitches) expect(within(dialog).getByRole("switch", { name })).toHaveAttribute("aria-checked", "false");
    expect(within(dialog).getByRole("img").getAttribute("aria-label")).not.toMatch(/\$/);
  });

  it("saves and copies the current card and reports the result", async () => {
    render(<ShareDialog currency={currency} quoteColor="green-up-red-down" />);
    const dialog = await open();
    const layout = dialog.querySelector(".t3-share-layout")!;
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Save PNG" })); });
    expect(exporter.exportShareCard).toHaveBeenCalledWith(expect.objectContaining({ title: "My portfolio" }), "track3-share-2026-10-31.png");
    await waitFor(() => expect(layout).toHaveAttribute("data-action", "exported"));
    expect(within(dialog).getByRole("status")).toHaveTextContent("PNG saved");
    exporter.copyShareCard.mockRejectedValueOnce(new Error("no clipboard"));
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Copy image" })); });
    await waitFor(() => expect(layout).toHaveAttribute("data-action", "failed"));
    expect(within(dialog).getByRole("status")).toHaveTextContent("Could not finish. Try again.");
  });

  it("shows a dash and the reason when the range has too little history", async () => {
    charts.getAvailableDates.mockResolvedValue([new Date(latest.getTime() - 3 * day), latest]);
    render(<ShareDialog currency={currency} quoteColor="green-up-red-down" />);
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(within(dialog).getByRole("img")).toHaveAttribute("aria-label", expect.stringContaining("Return · 30D: — (Not enough history for this range)")));
    expect(charts.calculateTotalProfit).not.toHaveBeenCalled();
  });

  it("lets hand-picked holdings include a losing coin", async () => {
    render(<ShareDialog currency={currency} quoteColor="green-up-red-down" />);
    const dialog = await open();
    fireEvent.click(within(dialog).getByRole("radio", { name: "Pick" }));
    const picker = within(dialog).getByRole("group", { name: "Coins on the card" });
    fireEvent.click(within(picker).getByRole("button", { name: /BTC/ }));
    await waitFor(() => expect(within(dialog).getByRole("img").getAttribute("aria-label")).toMatch(/Holdings: LUNA 40\.0% −4\.80%, Others \(1\) 60\.0%/));
  });
});
