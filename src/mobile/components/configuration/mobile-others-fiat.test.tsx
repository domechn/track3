import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MobileOthers } from "@/mobile/components/configuration/mobile-others";
import type { OtherRow } from "@/components/configuration/types";

vi.mock("@/middlelayers/configuration", () => ({
  listStoredCurrencyRates: vi.fn(async () => [{ currency: "CAD", rate: 1.25 }, { currency: "HKD", rate: 4 }]),
}));
vi.mock("@/middlelayers/entities/assets", () => ({
  ASSET_HANDLER: { listAssets: vi.fn(async () => [[
    { assetType: "fiat", symbol: "HKD", price: 0.125, amount: 800, value: 100 },
    { assetType: "crypto", symbol: "HKD", price: 0.5, amount: 1, value: 0.5 },
  ]]) },
}));

const manual = { kind: "manual" as const, usd: 0.5, setAt: "2026-12-01T00:00:00.000Z" };

function setup(others: OtherRow[], fidelityLayout = true) {
  const onSave = vi.fn();
  render(<MobileOthers fidelityLayout={fidelityLayout} others={others} onSave={onSave} onRemove={vi.fn()} onAttach={vi.fn()}
    addRequest={others.length ? undefined : 1} />);
  return onSave;
}

const question = () => screen.getByTestId("fiat-kind-question");

function fill(symbol: string, amount: string) {
  fireEvent.change(screen.getByLabelText("Symbol"), { target: { value: symbol } });
  fireEvent.change(screen.getByLabelText("Amount"), { target: { value: amount } });
}

describe.each([true, false])("MobileOthers fiat question (fidelity layout: %s)", (fidelityLayout) => {
  it("asks before adding a fiat code and saves Yes as fiat", () => {
    const onSave = setup([], fidelityLayout);
    fill("hkd", "800");
    fireEvent.click(screen.getByRole("button", { name: fidelityLayout ? "Add asset" : "Save" }));
    expect(onSave).not.toHaveBeenCalled();
    expect(question()).toHaveAttribute("data-state", "asking");
    expect(screen.getByRole("alertdialog")).toHaveTextContent(/fiat currency HKD \(Hong Kong dollar\)/i);
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Yes" }));
    expect(onSave).toHaveBeenCalledWith(null, expect.objectContaining({ symbol: "HKD", amount: 800, kind: "fiat", kindSymbol: "HKD" }));
    expect(onSave.mock.calls[0][1]).not.toHaveProperty("price");
  });

  it("saves No as crypto and keeps the editor open when closed without an answer", () => {
    const onSave = setup([], fidelityLayout);
    fill("CAD", "3");
    fireEvent.click(screen.getByRole("button", { name: fidelityLayout ? "Add asset" : "Save" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Symbol")).toHaveValue("CAD");
    fireEvent.click(screen.getByRole("button", { name: fidelityLayout ? "Add asset" : "Save" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "No" }));
    expect(onSave).toHaveBeenCalledWith(null, expect.objectContaining({ symbol: "CAD", amount: 3, kind: "crypto", kindSymbol: "CAD" }));
  });

  it("does not ask for symbols that are not fiat codes", () => {
    const onSave = setup([], fidelityLayout);
    fill("nova", "1");
    fireEvent.click(screen.getByRole("button", { name: fidelityLayout ? "Add asset" : "Save" }));
    expect(screen.queryByTestId("fiat-kind-question")).toBeNull();
    expect(onSave).toHaveBeenCalledWith(null, { symbol: "NOVA", amount: 1, alias: "" });
  });

  it("switches an answered entry back to crypto in the editor and restores its kept price", () => {
    const onSave = setup([{ symbol: "HKD", amount: 800, kind: "fiat", kindSymbol: "HKD", price: manual }], fidelityLayout);
    fireEvent.click(screen.getAllByRole("button", { name: "Edit HKD" })[0]);
    const toggle = screen.getByRole("switch", { name: "Fiat currency" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("radio", { name: "Your price" })).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByRole("radio", { name: "Your price" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.queryByTestId("fiat-kind-question")).toBeNull();
    expect(onSave).toHaveBeenCalledWith(0, expect.objectContaining({ symbol: "HKD", kind: "crypto", kindSymbol: "HKD", price: manual }));
  });

  it("asks again when an entry is renamed to another fiat code", () => {
    const onSave = setup([{ symbol: "HKD", amount: 1, kind: "crypto", kindSymbol: "HKD" }], fidelityLayout);
    fireEvent.click(screen.getAllByRole("button", { name: "Edit HKD" })[0]);
    fireEvent.change(screen.getByLabelText("Symbol"), { target: { value: "TWD" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Yes" }));
    expect(onSave).toHaveBeenCalledWith(0, expect.objectContaining({ symbol: "TWD", kind: "fiat", kindSymbol: "TWD" }));
  });

  it("labels fiat rows and offers Set as fiat on unanswered fiat codes", () => {
    const onSave = setup([{ symbol: "HKD", amount: 800, kind: "fiat", kindSymbol: "HKD" }, { symbol: "CAD", amount: 2 }, { symbol: "NOVA", amount: 1 }], fidelityLayout);
    expect(screen.getAllByText(/Fiat/).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: /^Set \w+ as fiat currency$/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Set CAD as fiat currency" }));
    expect(onSave).toHaveBeenCalledWith(1, { symbol: "CAD", amount: 2, kind: "fiat", kindSymbol: "CAD" });
  });
});

it("values a fiat row from its saved rate in the fidelity list", async () => {
  setup([{ symbol: "HKD", amount: 800, kind: "fiat", kindSymbol: "HKD", price: manual }]);
  expect(await screen.findByText(/Fiat · \$0\.13/)).toBeInTheDocument();
  expect(screen.getAllByText("$100.00").length).toBeGreaterThan(0);
});

it("values a new fiat row from the saved currency rates before the next refresh", async () => {
  setup([{ symbol: "CAD", amount: 250, kind: "fiat", kindSymbol: "CAD" }, { symbol: "SEK", amount: 10, kind: "fiat", kindSymbol: "SEK" }]);
  expect(await screen.findByText(/Fiat · \$0\.80/)).toBeInTheDocument();
  expect(screen.getAllByText("$200.00").length).toBeGreaterThan(0);
  expect(screen.getByText(/Fiat · —/)).toBeInTheDocument();
});
