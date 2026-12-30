import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import md5 from "md5";
import { SourceDesign } from "./source-design";
import { SourceEditorDesign } from "./source-editor-design";
import type { OtherRow } from "./types";

vi.mock("@/middlelayers/configuration", () => ({
  listStoredCurrencyRates: vi.fn(async () => [{ currency: "CAD", rate: 1.25 }, { currency: "HKD", rate: 4 }]),
}));
vi.mock("@/middlelayers/charts-history", () => ({ queryHistoricalData: vi.fn(async () => [{
  id: "latest", createdAt: "2026-12-30T09:41:00.000Z",
  assets: [
    { wallet: md5("others"), assetType: "fiat", symbol: "HKD", amount: 800, value: 100, price: 0.125 },
    { wallet: md5("others"), assetType: "crypto", symbol: "HKD", amount: 10, value: 5, price: 0.5 },
  ],
}]) }));
vi.mock("@/middlelayers/license", () => ({
  LicenseCenter: { getInstance: () => ({ getUsage: async () => undefined }) },
}));
vi.mock("@/middlelayers/ui-state/source-status-store", () => ({ readStoredStatuses: () => [] }));

function editor(onSaveCustom = vi.fn((_row: OtherRow) => true)) {
  render(<SourceEditorDesign tab="custom" onClose={vi.fn()}
    onSaveExchange={async () => true} onSaveWallet={async () => true}
    onSaveBroker={async () => true} onSaveCustom={onSaveCustom}
    exchanges={[]} wallets={[]} brokers={[]} />);
  return onSaveCustom;
}

it("asks before adding a fiat code and saves Yes without needing a price", () => {
  const onSaveCustom = editor();
  fireEvent.change(screen.getByRole("textbox", { name: "Symbol" }), { target: { value: "hkd" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "800" } });
  fireEvent.click(screen.getByRole("button", { name: "Add asset" }));
  expect(onSaveCustom).not.toHaveBeenCalled();
  expect(screen.getByTestId("fiat-kind-question")).toHaveAttribute("data-state", "asking");
  expect(screen.getByTestId("fiat-kind-question")).toHaveTextContent(/fiat currency HKD \(Hong Kong dollar\)/i);
  fireEvent.click(screen.getByRole("button", { name: "Yes" }));
  expect(onSaveCustom).toHaveBeenCalledWith({ symbol: "HKD", amount: 800, kind: "fiat", kindSymbol: "HKD" });
});

it("answers No, then needs a price as before and does not ask twice", () => {
  const onSaveCustom = editor();
  fireEvent.change(screen.getByRole("textbox", { name: "Symbol" }), { target: { value: "CAD" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "3" } });
  fireEvent.click(screen.getByRole("button", { name: "Add asset" }));
  fireEvent.click(screen.getByRole("button", { name: "No" }));
  expect(onSaveCustom).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("textbox", { name: "Price in USD" }), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "Add asset" }));
  expect(screen.queryByTestId("fiat-kind-question")).toBeNull();
  expect(onSaveCustom).toHaveBeenCalledWith(expect.objectContaining({
    symbol: "CAD", amount: 3, kind: "crypto", kindSymbol: "CAD", price: expect.objectContaining({ kind: "manual", usd: 2 }),
  }));
});

it("asks again when the symbol changes to another fiat code after an answer", () => {
  const onSaveCustom = editor();
  fireEvent.change(screen.getByRole("textbox", { name: "Symbol" }), { target: { value: "CAD" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "3" } });
  fireEvent.click(screen.getByRole("button", { name: "Add asset" }));
  fireEvent.click(screen.getByRole("button", { name: "No" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Symbol" }), { target: { value: "EUR" } });
  fireEvent.click(screen.getByRole("button", { name: "Add asset" }));
  expect(screen.getByTestId("fiat-kind-question")).toHaveTextContent(/EUR/);
  fireEvent.click(screen.getByRole("button", { name: "Yes" }));
  expect(onSaveCustom).toHaveBeenCalledWith({ symbol: "EUR", amount: 3, kind: "fiat", kindSymbol: "EUR" });
});

it("lists fiat rows with a Fiat label, their rate value, and the type actions", async () => {
  const noop = vi.fn();
  const onOtherUpdate = vi.fn();
  render(<SourceDesign loading={false} tab="custom" setTab={noop} hideInactive={false} onHideInactiveChange={noop} hiddenSourceCount={0}
    exchanges={[]} wallets={[]} brokers={[]}
    others={[{ symbol: "HKD", amount: 800, kind: "fiat", kindSymbol: "HKD" }, { symbol: "HKD", amount: 10, price: { kind: "manual", usd: 0.5, setAt: "2026-12-01" } }, { symbol: "TWD", amount: 5 }]}
    onExchangeToggle={noop} onWalletToggle={noop} onBrokerToggle={noop}
    onExchangeRemove={noop} onWalletRemove={noop} onBrokerRemove={noop} onOtherRemove={noop} onOtherAttach={noop}
    onExchangeQuickLook={noop} onWalletQuickLook={noop} onBrokerQuickLook={noop}
    onSaveExchange={async () => true} onSaveWallet={async () => true}
    onSaveBroker={async () => true} onSaveCustom={() => true} onOtherUpdate={onOtherUpdate} />);
  await waitFor(() => expect(screen.getByText("Fiat · $0.13")).toBeInTheDocument());
  expect(screen.getByText("$100.00")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Set TWD as fiat currency" }));
  expect(onOtherUpdate).toHaveBeenCalledWith(2, { symbol: "TWD", amount: 5, kind: "fiat", kindSymbol: "TWD" });
  fireEvent.click(screen.getByRole("button", { name: "Fiat: change the type of HKD" }));
  fireEvent.click(screen.getByRole("button", { name: "No" }));
  expect(onOtherUpdate).toHaveBeenLastCalledWith(0, { symbol: "HKD", amount: 800, kind: "crypto", kindSymbol: "HKD" });
});

it("prices a fiat entry the last refresh did not see from the saved rates, and keeps a dash without a rate", async () => {
  const noop = vi.fn();
  render(<SourceDesign loading={false} tab="custom" setTab={noop} hideInactive={false} onHideInactiveChange={noop} hiddenSourceCount={0}
    exchanges={[]} wallets={[]} brokers={[]}
    others={[{ symbol: "CAD", amount: 250, kind: "fiat", kindSymbol: "CAD" }, { symbol: "SEK", amount: 10, kind: "fiat", kindSymbol: "SEK" }]}
    onExchangeToggle={noop} onWalletToggle={noop} onBrokerToggle={noop}
    onExchangeRemove={noop} onWalletRemove={noop} onBrokerRemove={noop} onOtherRemove={noop} onOtherAttach={noop}
    onExchangeQuickLook={noop} onWalletQuickLook={noop} onBrokerQuickLook={noop}
    onSaveExchange={async () => true} onSaveWallet={async () => true}
    onSaveBroker={async () => true} onSaveCustom={() => true} />);
  await waitFor(() => expect(screen.getByText(/Fiat · \$0\.80/)).toBeInTheDocument());
  expect(screen.getAllByText("$200.00").length).toBeGreaterThan(0);
  expect(screen.getByText(/Fiat · —/)).toBeInTheDocument();
});
