import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import type { Transaction } from "@/middlelayers/types";
import { applyTransactionSplit } from "@/middlelayers/charts";
import CoinFidelityView from "./coin-fidelity-view";
import { findNoiseTransactions } from "@/middlelayers/noise-transactions";
import { chooseSelect } from "@/test/radix-select";

vi.mock("@/middlelayers/noise-transactions", () => ({
  findNoiseTransactions: vi.fn(),
}));

vi.mock("@/middlelayers/charts", () => ({
  queryCoinsAmountChange: () => Promise.resolve({ timestamps: [], values: [], amounts: [] }),
  queryTotalValue: () => Promise.resolve({ totalValue: 0 }),
  WALLET_ANALYZER: { queryWalletAssetsPercentage: () => Promise.resolve([]) },
  applyTransactionSplit: vi.fn(() => Promise.resolve({ withdrawFailed: false })),
}));
vi.mock("@/middlelayers/cost-basis-data", () => ({
  loadCostBasisReport: () => Promise.resolve({ openLots: [], unrealized: [], disposals: [] }),
}));
vi.mock("@/middlelayers/configuration", () => ({
  getConfiguration: () => Promise.resolve({ others: [] }),
}));

const transactions = Array.from({ length: 51 }, (_, index): Transaction => ({
  id: index + 1, uuid: "snapshot", assetID: 1, assetType: "crypto", symbol: "BTC",
  wallet: "binance", amount: index + 1, price: 100,
  txnType: index % 2 ? "sell" : "buy",
  txnCreatedAt: new Date(Date.UTC(2026, 9, 31) - index * 86400000).toISOString(),
}));

function view(rows: Transaction[], transactionsLoading = false, extra: { onSplitApplied?: () => void; highlightIds?: number[] } = {}) {
  return <MemoryRouter><CoinFidelityView symbol="BTC" assetType="crypto"
    currency={{ currency: "USD", alias: "USD", symbol: "$", rate: 1 }} dateRange={{
      start: new Date("2020-01-01T00:00:00Z"), end: new Date("2026-10-31T12:00:00Z"),
    }} transactions={rows} transactionsLoading={transactionsLoading} walletAliasMap={{}} quoteColor="green-up-red-down" onEdit={async () => true} {...extra} /></MemoryRouter>;
}

it("shows empty sections after transactions finish loading", () => {
  const mounted = render(view([], true));
  const transactionsCard = within(document.querySelector(".coin-fidelity-transactions") as HTMLElement);
  expect(transactionsCard.queryByText("No transactions yet")).not.toBeInTheDocument();
  expect(document.querySelectorAll(".coin-fidelity-row-skeleton")).toHaveLength(25);
  mounted.rerender(view([]));
  expect(screen.getByText("No transactions yet")).toBeInTheDocument();
  expect(screen.getByText("No sources yet")).toBeInTheDocument();
  expect(screen.getByText("No open lots yet")).toBeInTheDocument();
});

it("shows a themed position range menu and changes the selected range", async () => {
  render(view(transactions));
  const trigger = screen.getByRole("combobox", { name: "Position" });
  expect(trigger.tagName).toBe("BUTTON");
  expect(trigger).toHaveTextContent("Range: All time");
  await chooseSelect(trigger, "Range: 30D");
  expect(trigger).toHaveTextContent("Range: 30D");
});

it("pages transactions, resets on a filter, and clamps after a last-page deletion", async () => {
  Element.prototype.scrollIntoView = vi.fn();
  const user = userEvent.setup();
  const mounted = render(view(transactions));
  const card = within(document.querySelector(".coin-fidelity-transactions") as HTMLElement);
  expect(card.getAllByRole("row")).toHaveLength(26);
  expect(card.getByText("Showing 1-25 of 51")).toBeInTheDocument();
  expect(card.getByRole("button", { name: "Previous" })).toBeDisabled();
  const scrollArea = document.querySelector(".coin-fidelity-transaction-scroll") as HTMLElement;
  expect(scrollArea).toHaveAttribute("role", "region");
  scrollArea.scrollTop = 300;
  await user.click(card.getByRole("button", { name: "Next" }));
  expect(scrollArea.scrollTop).toBe(0);
  await user.click(card.getByRole("button", { name: "Next" }));
  expect(card.getByText("Showing 51-51 of 51")).toBeInTheDocument();
  expect(card.getByRole("button", { name: "Next" })).toBeDisabled();
  mounted.rerender(view(transactions.slice(0, 50)));
  expect(card.getByText("Showing 26-50 of 50")).toBeInTheDocument();
  await user.click(card.getByRole("button", { name: "Buy 25" }));
  expect(card.queryByText(/Showing/)).not.toBeInTheDocument();
  expect(card.getAllByRole("row")).toHaveLength(26);
  await user.click(card.getByRole("button", { name: "All 50" }));
  expect(card.getByText("Showing 1-25 of 50")).toBeInTheDocument();
});

it("splits from the edit dialog with the transfer suggestion prefilled and reloads after the single commit", async () => {
  const user = userEvent.setup();
  const onSplitApplied = vi.fn();
  const at = "2026-10-30T00:00:00.000Z";
  const sell: Transaction = { id: 1, uuid: "refresh", assetID: 1, assetType: "crypto", symbol: "BTC", wallet: "binance", amount: 1, price: 90_000, txnType: "sell", txnCreatedAt: at };
  const buy: Transaction = { ...sell, id: 2, assetID: 2, wallet: "bitget", amount: 2, txnType: "buy" };
  render(view([sell, buy], false, { onSplitApplied, highlightIds: [1, 2] }));
  expect(document.querySelectorAll(".coin-fidelity-transactions tr[data-highlight]")).toHaveLength(2);

  // Rows are newest first, then highest id first: the buy is the first row.
  await user.click(screen.getAllByRole("button", { name: /^Edit/ })[0]);
  await user.click(within(screen.getByRole("dialog", { name: "Edit transaction" })).getByRole("button", { name: "Split" }));
  expect(screen.queryByRole("dialog", { name: "Edit transaction" })).not.toBeInTheDocument();
  const dialog = within(screen.getByRole("dialog", { name: "Split transaction" }));
  expect(dialog.getByText(/^Part of this buy looks like the transfer of the sell in /)).toBeInTheDocument();
  expect(document.querySelector("form.split-transaction")).toHaveAttribute("data-state", "idle");
  expect(applyTransactionSplit).not.toHaveBeenCalled();

  await user.click(dialog.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(onSplitApplied).toHaveBeenCalledTimes(1));
  expect(applyTransactionSplit).toHaveBeenCalledTimes(1);
  expect(applyTransactionSplit).toHaveBeenCalledWith(2, [
    { amount: "1", price: 90_000, txnType: "deposit" }, { amount: "1", price: 90_000, txnType: "buy" },
  ], 1);
  expect(screen.queryByRole("dialog", { name: "Split transaction" })).not.toBeInTheDocument();
});

it("turns to the page of a highlighted transaction", async () => {
  Element.prototype.scrollIntoView = vi.fn();
  render(view(transactions, false, { highlightIds: [51] }));
  const card = within(document.querySelector(".coin-fidelity-transactions") as HTMLElement);
  expect(await card.findByText("Showing 51-51 of 51")).toBeInTheDocument();
  expect(document.querySelectorAll(".coin-fidelity-transactions tr[data-highlight]")).toHaveLength(1);
});

it("opens a read-only review of tiny stored transactions", async () => {
  vi.mocked(findNoiseTransactions).mockResolvedValue([{
    symbol: "BTC", assetType: "crypto", wallet: "binance", count: 1, totalAmount: 1e-13,
    totalValueUSD: 6e-9, rows: [{
      id: 99, uuid: "snapshot", assetID: 1, assetType: "crypto", symbol: "BTC", wallet: "binance",
      amount: 1e-13, price: 60_000, txnType: "sell", txnCreatedAt: "2026-12-04T00:00:00.000Z",
      createdAt: "2026-12-04T00:00:00.000Z", updatedAt: "2026-12-04T00:00:00.000Z",
    }],
  }]);
  render(view(transactions));
  await userEvent.setup().click(screen.getByTestId("coin-tiny-transactions-review"));
  const dialog = await screen.findByTestId("coin-tiny-transactions-dialog");
  await waitFor(() => expect(dialog.querySelector("[data-state=ready]")).toBeInTheDocument());
  expect(dialog).toHaveAttribute("data-state", "open");
  expect(within(dialog).getByText("1 tiny transaction found")).toBeInTheDocument();
  expect(within(dialog).getByText(/2026-12-4/)).toBeInTheDocument();
  expect(within(dialog).getByText(/0\.0000000000001 BTC/)).toBeInTheDocument();
  expect(within(dialog).queryByRole("button", { name: /delete/i })).not.toBeInTheDocument();
});

it("counts the two Main (2) screenshot rows and explains that they are for review only", async () => {
  const sell = (id: number, at: string) => ({
    id, uuid: "refresh", assetID: 2, assetType: "crypto" as const, symbol: "BTC", wallet: "Main (2)",
    amount: 2.5e-8, price: id === 2 ? 47_300 : 48_900, txnType: "sell" as const,
    txnCreatedAt: at, createdAt: at, updatedAt: at,
  });
  vi.mocked(findNoiseTransactions).mockResolvedValue([{
    symbol: "BTC", assetType: "crypto", wallet: "Main (2)", count: 2, totalAmount: 5e-8,
    totalValueUSD: 0.002405, rows: [
      sell(4, "2026-12-11T00:00:00.000Z"), sell(2, "2026-12-10T00:00:00.000Z"),
    ],
  }]);
  render(view(transactions));
  await userEvent.setup().click(screen.getByTestId("coin-tiny-transactions-review"));
  const dialog = await screen.findByTestId("coin-tiny-transactions-dialog");
  await waitFor(() => expect(dialog.querySelector("[data-state=ready]")).toBeInTheDocument());
  expect(within(dialog).getByText("2 tiny transactions found")).toBeInTheDocument();
  expect(within(dialog).getByText("These older rows were created before the rule changed; they are listed for review only")).toBeInTheDocument();
  expect(within(dialog).getByText(/holdings below \$1/)).toBeInTheDocument();
  expect(within(dialog).getByText(/holdings of \$1 or more/)).toBeInTheDocument();
});

it("omits the legacy note when no tiny transactions are found", async () => {
  vi.mocked(findNoiseTransactions).mockResolvedValue([]);
  render(view(transactions));
  await userEvent.setup().click(screen.getByTestId("coin-tiny-transactions-review"));
  const dialog = await screen.findByTestId("coin-tiny-transactions-dialog");
  await waitFor(() => expect(dialog.querySelector("[data-state=ready]")).toBeInTheDocument());
  expect(within(dialog).getByText("No tiny transactions found.")).toBeInTheDocument();
  expect(within(dialog).queryByText("These older rows were created before the rule changed; they are listed for review only")).not.toBeInTheDocument();
});
