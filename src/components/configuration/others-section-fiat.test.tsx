import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { OthersSection } from "./others-section";
import type { OtherRow } from "./types";

const manual = { kind: "manual" as const, usd: 0.2, setAt: "2026-01-01T00:00:00.000Z" };

function setup(others: OtherRow[] = [{ symbol: "BTC", amount: 1 }]) {
  const props = {
    others, othersPage: 0, othersPageCount: 1, pagedOthers: others, pagedOthersStartIndex: 0,
    otherAmountDraftMap: {}, onAdd: vi.fn(), onPriceChange: vi.fn(), onOthersChange: vi.fn(),
    onOtherUpdate: vi.fn(), onOtherAmountInputChange: vi.fn(), onCommitOtherAmountInput: vi.fn(),
    onOthersPageChange: vi.fn(), onRemove: vi.fn(), onOpenAttachModal: vi.fn(), getAttachDisplayLabel: vi.fn(),
  };
  render(<OthersSection {...props} />);
  return props;
}

function addSymbol(symbol: string, amount = "5") {
  fireEvent.click(screen.getByRole("button", { name: "Add Symbol" }));
  const dialog = screen.getByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Symbol"), { target: { value: symbol } });
  fireEvent.change(within(dialog).getByLabelText("Amount"), { target: { value: amount } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
}

const question = () => screen.getByTestId("fiat-kind-question");

describe("OthersSection fiat question", () => {
  it("asks before adding a fiat code and saves Yes as fiat", () => {
    const props = setup();
    addSymbol("hkd");
    expect(props.onAdd).not.toHaveBeenCalled();
    expect(question()).toHaveAttribute("data-state", "asking");
    expect(question()).toHaveTextContent(/Is this the fiat currency HKD \(Hong Kong dollar\)\?/i);
    fireEvent.click(within(question()).getByRole("button", { name: "Yes" }));
    expect(props.onAdd).toHaveBeenCalledWith(expect.objectContaining({ symbol: "HKD", amount: 5, kind: "fiat", kindSymbol: "HKD" }));
    expect(screen.queryByTestId("fiat-kind-question")).toBeNull();
  });

  it("saves No as crypto, with the price the user entered", () => {
    const props = setup();
    addSymbol("CAD");
    fireEvent.click(within(question()).getByRole("button", { name: "No" }));
    expect(props.onAdd).toHaveBeenCalledWith(expect.objectContaining({ symbol: "CAD", amount: 5, kind: "crypto", kindSymbol: "CAD" }));
  });

  it("does not ask for other symbols and saves them as today", () => {
    const props = setup();
    addSymbol("NOVA");
    expect(screen.queryByTestId("fiat-kind-question")).toBeNull();
    expect(props.onAdd).toHaveBeenCalledWith({ symbol: "NOVA", amount: 5 });
  });

  it("closing the question saves nothing and keeps the add form", () => {
    const props = setup();
    addSymbol("TWD");
    fireEvent.keyDown(question(), { key: "Escape" });
    expect(props.onAdd).not.toHaveBeenCalled();
    expect(screen.queryByTestId("fiat-kind-question")).toBeNull();
    expect(screen.getByRole("dialog")).toHaveTextContent("Add Other");
    expect(screen.getByLabelText("Symbol")).toHaveValue("TWD");
  });

  it("asks when a row is renamed to a fiat code, and only on commit", () => {
    const props = setup([{ symbol: "BTC", amount: 1, price: manual }]);
    const input = screen.getByDisplayValue("BTC");
    fireEvent.change(input, { target: { value: "TW" } });
    fireEvent.change(input, { target: { value: "TWD" } });
    expect(screen.queryByTestId("fiat-kind-question")).toBeNull();
    fireEvent.blur(input);
    fireEvent.click(within(question()).getByRole("button", { name: "Yes" }));
    expect(props.onOtherUpdate).toHaveBeenCalledWith(0, { symbol: "TWD", amount: 1, price: manual, kind: "fiat", kindSymbol: "TWD" });
    expect(props.onOthersChange).not.toHaveBeenCalledWith(0, "symbol", expect.anything());
  });

  it("restores the old symbol when the rename question is closed", () => {
    const props = setup([{ symbol: "BTC", amount: 1 }]);
    const input = screen.getByDisplayValue("BTC");
    fireEvent.change(input, { target: { value: "KRW" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(question(), { key: "Escape" });
    expect(props.onOtherUpdate).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("BTC")).toBeInTheDocument();
  });

  it("renaming a fiat row to a non-fiat symbol drops the answer without asking", () => {
    const props = setup([{ symbol: "HKD", amount: 1, kind: "fiat", kindSymbol: "HKD" }]);
    const input = screen.getByDisplayValue("HKD");
    fireEvent.change(input, { target: { value: "NOVA" } });
    fireEvent.blur(input);
    expect(screen.queryByTestId("fiat-kind-question")).toBeNull();
    expect(props.onOtherUpdate).toHaveBeenCalledWith(0, { symbol: "NOVA", amount: 1 });
  });

  it("labels fiat rows, offers Set as fiat on unanswered fiat codes, and lets the answer change", () => {
    const others: OtherRow[] = [
      { symbol: "HKD", amount: 1, kind: "fiat", kindSymbol: "HKD", price: manual },
      { symbol: "CAD", amount: 2 },
      { symbol: "NOVA", amount: 3 },
    ];
    const props = setup(others);
    expect(screen.getAllByRole("button", { name: /^Set \w+ as fiat currency$/ })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Set price for HKD/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Set CAD as fiat currency" }));
    expect(props.onOtherUpdate).toHaveBeenCalledWith(1, { symbol: "CAD", amount: 2, kind: "fiat", kindSymbol: "CAD" });

    fireEvent.click(screen.getByRole("button", { name: "Fiat: change the type of HKD" }));
    fireEvent.click(within(question()).getByRole("button", { name: "No" }));
    expect(props.onOtherUpdate).toHaveBeenLastCalledWith(0, { symbol: "HKD", amount: 1, kind: "crypto", kindSymbol: "HKD", price: manual });
  });
});
