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

import { useState } from "react";
import ShareDialog from "./share-dialog";

// The trigger lives in the desktop sidebar (src/components/sidebar); this stands in for it.
function Harness() {
  const [open, setOpen] = useState(false);
  return <><button type="button" onClick={() => setOpen(true)}>Share</button>
    <ShareDialog currency={currency} quoteColor="green-up-red-down" open={open} onOpenChange={setOpen} /></>;
}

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
  it("renders no trigger of its own and nothing while closed", () => {
    render(<ShareDialog currency={currency} quoteColor="green-up-red-down" open={false} onOpenChange={() => {}} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(charts.queryLatestAssetsPercentage).not.toHaveBeenCalled();
  });

  it("opens with money off, draws no amounts or wallets, and resets money options on reopen", async () => {
    render(<Harness />);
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

  // Owner report: a card with Allocation and Return off. They default ON on every opening and
  // nothing is persisted, so turning them off only lasts until the dialog closes.
  it("opens with Allocation and Return on, and turns them back on after a reopen", async () => {
    localStorage.clear();
    render(<Harness />);
    let dialog = await open();
    const contentSwitches = ["Allocation percentages", "Return %"];
    for (const name of contentSwitches) expect(within(dialog).getByRole("switch", { name })).toHaveAttribute("aria-checked", "true");
    for (const name of contentSwitches) fireEvent.click(within(dialog).getByRole("switch", { name }));
    for (const name of contentSwitches) expect(within(dialog).getByRole("switch", { name })).toHaveAttribute("aria-checked", "false");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    dialog = await open();
    for (const name of contentSwitches) expect(within(dialog).getByRole("switch", { name })).toHaveAttribute("aria-checked", "true");
    expect(Object.keys(localStorage).filter((key) => /share/i.test(key))).toEqual([]);
  });

  it("saves and copies the current card and reports the result", async () => {
    render(<Harness />);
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
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(within(dialog).getByRole("img")).toHaveAttribute("aria-label", expect.stringContaining("Return · 30D: — (Not enough history for this range)")));
    expect(charts.calculateTotalProfit).not.toHaveBeenCalled();
  });

  it("lets hand-picked holdings include a losing coin", async () => {
    render(<Harness />);
    const dialog = await open();
    fireEvent.click(within(dialog).getByRole("radio", { name: "Pick" }));
    const picker = within(dialog).getByRole("group", { name: "Coins on the card" });
    fireEvent.click(within(picker).getByRole("button", { name: /BTC/ }));
    await waitFor(() => expect(within(dialog).getByRole("img").getAttribute("aria-label")).toMatch(/Holdings: LUNA 40\.0% −4\.80%, Others \(1\) 60\.0%/));
  });

  it("links per-coin details to Total value and says what the money options reveal", async () => {
    render(<Harness />);
    const dialog = await open();
    expect(within(dialog).getByTestId("share-money-reveals")).toHaveTextContent("Profit/loss amount with Return % shows your cost basis");
    expect(within(dialog).getByTestId("share-money-reveals")).toHaveTextContent("Total value with allocation percentages shows what each coin is worth");
    const total = within(dialog).getByRole("switch", { name: "Total value" });
    const details = within(dialog).getByRole("switch", { name: "Per-coin amount and price" });
    fireEvent.click(details);
    expect(details).toHaveAttribute("aria-checked", "true");
    expect(total).toHaveAttribute("aria-checked", "true");
    await waitFor(() => expect(within(dialog).getByRole("img").getAttribute("aria-label")).toMatch(/Total value: \$100,000\.00.*BTC 0\.5 × \$120,000\.00/));
    fireEvent.click(total);
    expect(total).toHaveAttribute("aria-checked", "false");
    expect(details).toHaveAttribute("aria-checked", "false");
    await waitFor(() => expect(within(dialog).getByRole("img").getAttribute("aria-label")).not.toMatch(/\$/));
  });

  it("keeps Copy and Save disabled while returns load", async () => {
    let finish!: (value: unknown) => void;
    charts.calculateTotalProfit.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(within(dialog).getByRole("img")).toHaveAttribute("aria-label", expect.stringContaining("Loading")));
    expect(within(dialog).getByRole("button", { name: "Save PNG" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Copy image" })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save PNG" }));
    expect(exporter.exportShareCard).not.toHaveBeenCalled();
    await act(async () => { finish({ total: 5, percentage: 1, unknownCoins: [], coins: [] }); });
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Save PNG" })).toBeEnabled());
    expect(within(dialog).getByRole("button", { name: "Copy image" })).toBeEnabled();
  });

  it("locks the options while an export runs", async () => {
    let finish!: (value: boolean) => void;
    exporter.exportShareCard.mockReturnValue(new Promise<boolean>((resolve) => { finish = resolve; }));
    render(<Harness />);
    const dialog = await open();
    const layout = dialog.querySelector(".t3-share-layout")!;
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Save PNG" })); });
    expect(layout).toHaveAttribute("data-action", "working");
    expect(within(dialog).getByRole("switch", { name: "Total value" })).toBeDisabled();
    expect(within(dialog).getByRole("switch", { name: "Return %" })).toBeDisabled();
    expect(within(dialog).getByRole("radio", { name: "Light" })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("switch", { name: "Total value" }));
    expect(within(dialog).getByRole("switch", { name: "Total value" })).toHaveAttribute("aria-checked", "false");
    await act(async () => { finish(true); });
    await waitFor(() => expect(layout).toHaveAttribute("data-action", "exported"));
    expect(within(dialog).getByRole("switch", { name: "Total value" })).toBeEnabled();
    expect(within(dialog).getByRole("radio", { name: "Light" })).toBeEnabled();
  });
});
