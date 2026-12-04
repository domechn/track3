import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CurrencyRateDetail, Transaction } from "@/middlelayers/types";
import { applyTransactionSplit } from "@/middlelayers/charts";
import SplitTransactionForm from "./split-transaction-form";

vi.mock("@/middlelayers/charts", () => ({ applyTransactionSplit: vi.fn() }));

const usd = { currency: "USD", symbol: "$", rate: 1 } as CurrencyRateDetail;
const row = (id: number, wallet: string, txnType: Transaction["txnType"], amount: number): Transaction => ({
  id, assetID: id, uuid: "refresh-2", assetType: "crypto", symbol: "BTC", wallet, amount, price: 90_000, txnType,
  txnCreatedAt: "2026-12-01T00:00:00.000Z",
});
const sell = row(2, "binance", "sell", 1);
const buy = row(3, "bitget", "buy", 2);
const onApplied = vi.fn();
const onCancel = vi.fn();

function open(transaction: Transaction, transactions: Transaction[] = [transaction], extra: { currency?: CurrencyRateDetail; touch?: boolean } = {}) {
  const view = render(<SplitTransactionForm transaction={transaction} transactions={transactions} symbol="BTC"
    currency={extra.currency ?? usd} touch={extra.touch} detail="1 Dec 2026 · Bitget" sourceName={(wallet) => `Wallet ${wallet}`}
    onCancel={onCancel} onApplied={onApplied} />);
  return view.container.querySelector("form")!;
}
const amount = (part: number) => screen.getByRole<HTMLInputElement>("textbox", { name: `Part ${part} amount` });
const type = (part: number) => screen.getByRole("combobox", { name: `Part ${part} type` });
const apply = () => screen.getByRole<HTMLButtonElement>("button", { name: "Apply" });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(applyTransactionSplit).mockResolvedValue({ withdrawFailed: false });
});

describe("SplitTransactionForm", () => {
  it("prefills the owner's case as transfer plus new buy and commits it with the withdraw change in one apply", async () => {
    const form = open(buy, [sell, buy]);
    expect(form).toHaveAttribute("data-state", "idle");
    expect(screen.getByText("Part of this buy looks like the transfer of the sell in Wallet binance.")).toBeInTheDocument();
    expect([amount(1).value, amount(2).value]).toEqual(["1", "1"]);
    expect(type(1)).toHaveTextContent("deposit");
    expect(type(2)).toHaveTextContent("buy");
    expect(screen.getByRole("status")).toHaveTextContent("Allocated 2 / 2 BTC");
    expect(screen.getByText("Parts with the same amount may later sync their price/type edits together.")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Also change the sell in Wallet binance to a withdraw" })).toBeChecked();
    expect(apply()).toBeEnabled();

    fireEvent.click(apply());
    await waitFor(() => expect(onApplied).toHaveBeenCalledWith({ parts: 2, withdrawFailed: false, wallet: "Wallet binance" }));
    expect(applyTransactionSplit).toHaveBeenCalledTimes(1);
    expect(applyTransactionSplit).toHaveBeenCalledWith(3, [
      { amount: "1", price: 90_000, txnType: "deposit" }, { amount: "1", price: 90_000, txnType: "buy" },
    ], 2);
  });

  it("leaves the sending side alone when the withdraw box is cleared", async () => {
    open(buy, [sell, buy]);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(apply());
    await waitFor(() => expect(onApplied).toHaveBeenCalled());
    expect(vi.mocked(applyTransactionSplit).mock.calls[0][2]).toBeUndefined();
  });

  it("keeps Apply disabled until the parts are valid and fills the last part with the exact remainder", () => {
    const form = open(row(3, "bitget", "buy", 0.3));
    expect(form).toHaveAttribute("data-state", "idle");
    expect(apply()).toBeDisabled();
    expect(amount(2)).toHaveAttribute("readonly");
    expect(screen.queryByText(/looks like the transfer/)).not.toBeInTheDocument();

    fireEvent.change(amount(1), { target: { value: "0.1" } });
    expect(amount(2).value).toBe("0.2");
    expect(form).toHaveAttribute("data-state", "editing");
    expect(screen.getByRole("status")).toHaveTextContent("Allocated 0.3 / 0.3 BTC");
    expect(screen.getByRole("status")).toHaveAttribute("data-balanced", "true");
    expect(apply()).toBeEnabled();

    fireEvent.change(amount(1), { target: { value: "0.5" } });
    expect(form).toHaveAttribute("data-state", "invalid");
    expect(amount(2).value).toBe("");
    expect(screen.getByRole("status")).toHaveTextContent("Allocated 0.5 / 0.3 BTC");
    expect(amount(2)).toHaveAttribute("aria-invalid", "true");
    expect(amount(1)).toHaveAttribute("aria-invalid", "false");
    expect(amount(2).className).toContain("group-data-[state=invalid]:aria-[invalid=true]:border-destructive");
    expect(screen.getByRole("status")).toHaveAttribute("data-balanced", "false");
    expect(apply()).toBeDisabled();

    // The whole amount in the first part leaves nothing for the last one.
    fireEvent.change(amount(1), { target: { value: "0.3" } });
    expect(apply()).toBeDisabled();
    fireEvent.change(amount(1), { target: { value: "abc" } });
    expect(apply()).toBeDisabled();
    fireEvent.change(amount(1), { target: { value: "0.1" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Part 1 price (USD)" }), { target: { value: "-5" } });
    expect(form).toHaveAttribute("data-state", "invalid");
    expect(apply()).toBeDisabled();
  });

  it("adds parts up to ten, removes them, and sends a three-part split with an edited quote price in USD", async () => {
    open(row(3, "bitget", "buy", 0.3), undefined, { currency: { currency: "EUR", symbol: "€", rate: 2 } as CurrencyRateDetail });
    expect(screen.getByRole("button", { name: "Remove part 1" })).toBeDisabled();
    const add = screen.getByRole("button", { name: "Add part" });
    for (let count = 2; count < 10; count++) fireEvent.click(add);
    expect(add).toBeDisabled();
    expect(screen.getAllByRole("textbox", { name: /Part \d+ amount/ })).toHaveLength(10);
    for (let count = 10; count > 3; count--) fireEvent.click(screen.getByRole("button", { name: "Remove part 2" }));
    expect(screen.getAllByRole("textbox", { name: /Part \d+ amount/ })).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Remove part 3" })).toBeDisabled();

    fireEvent.change(amount(1), { target: { value: "0.1" } });
    fireEvent.change(amount(2), { target: { value: "0.15" } });
    expect(amount(3).value).toBe("0.05");
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Part 1 price (EUR)" }).value).toBe("180000");
    fireEvent.change(screen.getByRole("textbox", { name: "Part 2 price (EUR)" }), { target: { value: "190,000" } });
    HTMLElement.prototype.scrollIntoView = vi.fn();
    fireEvent.keyDown(type(1), { key: "ArrowDown" });
    fireEvent.keyDown(await screen.findByRole("option", { name: "deposit" }), { key: "Enter" });
    expect(type(1)).toHaveTextContent("deposit");
    expect(screen.queryByText(/same amount/)).not.toBeInTheDocument();
    fireEvent.click(apply());
    await waitFor(() => expect(onApplied).toHaveBeenCalledWith({ parts: 3, withdrawFailed: false, wallet: "" }));
    expect(applyTransactionSplit).toHaveBeenCalledWith(3, [
      { amount: "0.1", price: 90_000, txnType: "deposit" }, { amount: "0.15", price: 95_000, txnType: "buy" },
      { amount: "0.05", price: 90_000, txnType: "buy" },
    ], undefined);
  });

  it("shows submitting while the commit runs, then failed with the original untouched, and recovers on the next edit", async () => {
    let reject!: (error: Error) => void;
    vi.mocked(applyTransactionSplit).mockReturnValue(new Promise((_, fail) => { reject = fail; }));
    const form = open(buy, [sell, buy]);
    fireEvent.click(apply());
    expect(form).toHaveAttribute("data-state", "submitting");
    expect(apply()).toBeDisabled();
    fireEvent.click(apply());
    expect(applyTransactionSplit).toHaveBeenCalledTimes(1);

    reject(new Error("Transaction not found"));
    await waitFor(() => expect(form).toHaveAttribute("data-state", "failed"));
    expect(screen.getByRole("alert")).toHaveTextContent("Could not split the transaction. The original was left untouched.");
    expect(onApplied).not.toHaveBeenCalled();
    expect(apply()).toBeEnabled();

    fireEvent.change(amount(1), { target: { value: "0.5" } });
    expect(form).toHaveAttribute("data-state", "editing");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(amount(2).value).toBe("1.5");
  });

  it("only hints when the buy is smaller than the sell, and reports a failed withdraw change", async () => {
    const form = open(row(3, "bitget", "buy", 1), [row(2, "binance", "sell", 2), row(3, "bitget", "buy", 1)]);
    expect(form.querySelector("[data-suggestion]")).toHaveAttribute("data-suggestion", "hint");
    expect(screen.getByText("The sell in Wallet binance is larger than this buy, so no split is suggested here.")).toBeInTheDocument();
    expect(amount(1).value).toBe("");
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("passes on a withdraw change that failed after the split was stored", async () => {
    vi.mocked(applyTransactionSplit).mockResolvedValue({ withdrawFailed: true });
    open(buy, [sell, buy]);
    fireEvent.click(apply());
    await waitFor(() => expect(onApplied).toHaveBeenCalledWith({ parts: 2, withdrawFailed: true, wallet: "Wallet binance" }));
  });

  it("gives every control a 44px minimum height in the phone layout", () => {
    const form = open(buy, [sell, buy], { touch: true });
    const controls = [...form.querySelectorAll("input:not([type=checkbox]), button")];
    expect(controls.length).toBeGreaterThan(8);
    for (const control of controls) expect(control.className).toContain("min-h-11");
    expect(form.querySelector("label")!.className).toContain("min-h-11");
    expect(screen.getByRole("button", { name: "Remove part 1" }).className).toContain("min-w-11");
  });
});
