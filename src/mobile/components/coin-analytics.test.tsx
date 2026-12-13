import React from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import CoinAnalysis from "@/mobile/components/coin-analytics";
import { ChartResizeContext } from "@/mobile/App";
import { OverviewLoadingContext } from "@/contexts/overview-loading";
import { DataChangedContext } from "@/contexts/data-changed";
import type {
  CurrencyRateDetail,
  QuoteColor,
  TDateRange,
  Transaction,
} from "@/middlelayers/types";

const mocks = vi.hoisted(() => ({
  listAllowedSymbols: vi.fn(),
  queryTransactionsBySymbolAndDateRange: vi.fn(),
  calculateTotalProfit: vi.fn(),
  queryLastAssetsBySymbol: vi.fn(),
  queryAllDataDates: vi.fn(),
  queryHistoricalData: vi.fn(),
  queryEditLog: vi.fn(),
  getConfiguration: vi.fn(),
  saveConfiguration: vi.fn(),
  getCostBasisMethod: vi.fn(),
  queryAssetMaxAmountBySymbol: vi.fn(),
  updateTransactionPrice: vi.fn(),
  updateTransactionTxnType: vi.fn(),
  applyTransactionSplit: vi.fn(),
  downloadCoinLogos: vi.fn(),
  getImageApiPath: vi.fn(),
  appCacheDir: vi.fn(),
  listWalletAliases: vi.fn(),
  toast: vi.fn(),
  findNoiseTransactions: vi.fn(),
}));

vi.mock("@/middlelayers/noise-transactions", () => ({
  findNoiseTransactions: mocks.findNoiseTransactions,
}));

vi.mock("@/middlelayers/charts", () => ({
  listAllowedSymbols: mocks.listAllowedSymbols,
  queryTransactionsBySymbolAndDateRange:
    mocks.queryTransactionsBySymbolAndDateRange,
  calculateTotalProfit: mocks.calculateTotalProfit,
  queryLastAssetsBySymbol: mocks.queryLastAssetsBySymbol,
  queryAllDataDates: mocks.queryAllDataDates,
  queryHistoricalData: mocks.queryHistoricalData,
  queryEditLog: mocks.queryEditLog,
  queryAssetMaxAmountBySymbol: mocks.queryAssetMaxAmountBySymbol,
  updateTransactionPrice: mocks.updateTransactionPrice,
  updateTransactionTxnType: mocks.updateTransactionTxnType,
  applyTransactionSplit: mocks.applyTransactionSplit,
}));

vi.mock("@/middlelayers/configuration", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/middlelayers/configuration")>(),
  getConfiguration: mocks.getConfiguration,
  saveConfiguration: mocks.saveConfiguration,
  getCostBasisMethod: mocks.getCostBasisMethod,
}));

vi.mock("@/middlelayers/data", () => ({
  downloadCoinLogos: mocks.downloadCoinLogos,
}));

vi.mock("@/middlelayers/wallet", () => ({
  WalletAnalyzer: class {
    listWalletAliases(walletMd5s: string[]) {
      return mocks.listWalletAliases(walletMd5s);
    }
  },
}));

vi.mock("@/utils/app", () => ({
  getImageApiPath: mocks.getImageApiPath,
}));

vi.mock("@tauri-apps/api/path", () => ({
  appCacheDir: mocks.appCacheDir,
}));

vi.mock("@/mobile/components/ui/use-toast", () => ({
  toast: mocks.toast,
}));

vi.mock("@/mobile/components/ui/dialog", () => ({
  Dialog: ({
    open,
    onOpenChange,
    children,
  }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    children: React.ReactNode;
  }) =>
    open ? (
      <div role="dialog" data-testid="mock-dialog">
        {children}
        <button type="button" onClick={() => onOpenChange(false)}>
          Close
        </button>
      </div>
    ) : null,
  DialogContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DialogFooter: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DialogHeader: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DialogTitle: ({ children }: { children: React.ReactNode }) => (
    <h2>{children}</h2>
  ),
}));

vi.mock("@/mobile/components/coins-amount-and-value-change", () => ({
  default: () => <div data-testid="coins-amount-and-value-change-stub" />,
}));

vi.mock("@/mobile/components/wallet-assets-percentage", () => ({
  default: () => <div data-testid="wallet-assets-percentage-stub" />,
}));

vi.mock("@/components/common/asset-label", () => ({
  default: ({ asset }: { asset: { symbol: string } }) => (
    <span data-testid="asset-label">{asset.symbol}</span>
  ),
}));

vi.mock("@/components/motion", () => ({
  StaggerContainer: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  FadeUp: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("@radix-ui/react-icons", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@radix-ui/react-icons")>();
  return {
    ...actual,
    Pencil2Icon: () => <svg data-testid="transaction-edit" />,
  };
});

vi.mock("@/components/ui/select", () => ({
  Select: ({
    children,
    onValueChange,
  }: {
    children: React.ReactNode;
    onValueChange?: (value: string) => void;
  }) => (
    <div>
      {children}
      <button
        type="button"
        data-testid="select-transaction-sell"
        onClick={() => onValueChange?.("sell")}
      >
        select sell
      </button>
    </div>
  ),
  SelectTrigger: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  SelectGroup: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  SelectItem: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
}));

const usdCurrency = {
  currency: "USD",
  symbol: "$",
  rate: 1,
  alias: "usd",
} as unknown as CurrencyRateDetail;

const dateRange: TDateRange = {
  start: new Date("2024-04-01T00:00:00.000Z"),
  end: new Date("2024-04-30T00:00:00.000Z"),
};

function NextCoin() {
  const navigate = useNavigate();
  return <button onClick={() => navigate("/coins/ETH")}>Next coin</button>;
}

function CoinAnalysisTestTree({
  initialEntries = ["/coins/BTC"],
  currency = usdCurrency,
  onDataChanged,
  dataVersion = 0,
  quoteColor = "green-up-red-down",
}: {
  initialEntries?: string[];
  currency?: CurrencyRateDetail;
  onDataChanged?: () => void;
  dataVersion?: number;
  quoteColor?: QuoteColor;
}) {
  return (
    <DataChangedContext.Provider value={dataVersion}>
      <ChartResizeContext.Provider
        value={{
          needResize: 0,
          setNeedResize: vi.fn() as React.Dispatch<React.SetStateAction<number>>,
        }}
      >
        <OverviewLoadingContext.Provider value={{ reportLoaded: vi.fn() }}>
          <MemoryRouter initialEntries={initialEntries}>
            <NextCoin />
            <Routes>
              <Route
                path="/coins/:symbol"
                element={
                  <CoinAnalysis
                    currency={currency}
                    dateRange={dateRange}
                    onDataChanged={onDataChanged}
                    quoteColor={quoteColor}
                  />
                }
              />
              <Route path="/settings/configuration" element={<div>Configuration editor</div>} />
            </Routes>
          </MemoryRouter>
        </OverviewLoadingContext.Provider>
      </ChartResizeContext.Provider>
    </DataChangedContext.Provider>
  );
}

it("clears four BTC trade metrics and breakeven when ETH has no profit detail", async () => {
  mocks.calculateTotalProfit.mockImplementation(async (_range: TDateRange, symbol: string) =>
    symbol === "BTC"
      ? { total: 50, percentage: 50, coins: [{ symbol: "BTC", assetType: "crypto", value: 50, percentage: 50, buyAmount: 1, sellAmount: 0.5, costAvgPrice: 12345, sellAvgPrice: 23456 }] }
      : { total: 0, percentage: undefined, coins: [] });
  mocks.queryLastAssetsBySymbol.mockImplementation(async (symbol: string) =>
    ({ symbol, assetType: "crypto", amount: 1, price: 3000, value: 3000 }));
  renderCoinAnalysis();
  await screen.findByText("$12,345.00");
  fireEvent.click(screen.getByText("Next coin"));
  await waitFor(() => expect(screen.queryByText("$12,345.00")).not.toBeInTheDocument());
  expect(screen.queryByText("$23,456.00")).not.toBeInTheDocument();
  expect(screen.getByText("Avg. buy price (selected range)").closest(".coin-metric-card")).toHaveTextContent(/—.*—/);
  expect(screen.getByText("Avg. sell price (selected range)").closest(".coin-metric-card")).toHaveTextContent(/—.*—/);
  expect(screen.getByText("Breakeven price").closest(".coin-metric-card")).toHaveTextContent("—");
  fireEvent.click(screen.getByRole("button", { name: "Holdings at the start of the range are counted at the market price of the first day." }));
  expect(screen.getByText("Holdings at the start of the range are counted at the market price of the first day.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Cost price minus realised profit per coin held." }));
  expect(screen.getByText("Cost price minus realised profit per coin held.")).toBeVisible();
}, 20_000);

it("shows infinite return for a zero-cost airdrop and no breakeven after selling all", async () => {
  mocks.calculateTotalProfit.mockResolvedValue({
    total: 50, percentage: undefined,
    coins: [{ symbol: "BTC", assetType: "crypto", value: 50, percentage: undefined, buyAmount: 1, sellAmount: 0, costAvgPrice: 0, sellAvgPrice: 0 }],
  });
  mocks.queryLastAssetsBySymbol.mockResolvedValue({ symbol: "BTC", assetType: "crypto", amount: 0, value: 0, price: 50 });
  renderCoinAnalysis();
  await waitFor(() => expect(screen.getByText("Breakeven price").closest(".coin-metric-card")).toHaveTextContent("—"));
  expect(screen.getByText("Return").parentElement).toHaveTextContent("∞");
});

it("shows unknown profit after switching from a priced coin to an unmatched withdrawal", async () => {
  mocks.calculateTotalProfit.mockImplementation(async (_range: TDateRange, symbol: string) =>
    symbol === "BTC"
      ? { total: 50, percentage: 50, coins: [{ symbol: "BTC", assetType: "crypto", value: 50, percentage: 50, buyAmount: 1, sellAmount: 0, costAvgPrice: 100, sellAvgPrice: 0 }] }
      : { total: null, percentage: null, coins: [{ symbol: "ETH", assetType: "crypto", value: null, percentage: null, buyAmount: 2, sellAmount: 0, costAvgPrice: 300, sellAvgPrice: 0 }] });
  mocks.queryLastAssetsBySymbol.mockImplementation(async (symbol: string) =>
    ({ symbol, assetType: "crypto", amount: 2, price: 300, value: 600 }));
  renderCoinAnalysis();
  await screen.findByText("$50.00");
  fireEvent.click(screen.getByText("Next coin"));
  await waitFor(() => expect(screen.getByText("Avg. buy price (selected range)").closest(".coin-metric-card")).toHaveTextContent("$300.00"));
  expect(screen.getByText("Breakeven price").closest(".coin-metric-card")).toHaveTextContent("—");
  const profitCard = screen.getByText("Return").closest(".coin-metric-card");
  expect(profitCard).toHaveTextContent(/—.*—/);
  expect(profitCard).not.toHaveTextContent("—%");
});

function renderCoinAnalysis(
  initialEntries: string[] = ["/coins/BTC"],
  currency: CurrencyRateDetail = usdCurrency,
  onDataChanged?: () => void,
) {
  return render(
    <CoinAnalysisTestTree
      initialEntries={initialEntries}
      currency={currency}
      onDataChanged={onDataChanged}
    />,
  );
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

it("shows a retry when the coin load rejects and recovers on retry", async () => {
  mocks.queryTransactionsBySymbolAndDateRange
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue([]);
  renderCoinAnalysis();
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load asset details.");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(mocks.queryTransactionsBySymbolAndDateRange).toHaveBeenCalledTimes(2);
});

beforeEach(() => {
  mocks.findNoiseTransactions.mockReset();
  mocks.listAllowedSymbols.mockReset();
  mocks.queryTransactionsBySymbolAndDateRange.mockReset();
  mocks.calculateTotalProfit.mockReset();
  mocks.queryLastAssetsBySymbol.mockReset();
  mocks.queryAllDataDates.mockReset();
  mocks.queryHistoricalData.mockReset();
  mocks.queryEditLog.mockReset();
  mocks.getConfiguration.mockReset();
  mocks.saveConfiguration.mockReset();
  mocks.getCostBasisMethod.mockReset();
  mocks.queryAssetMaxAmountBySymbol.mockReset();
  mocks.updateTransactionPrice.mockReset();
  mocks.updateTransactionTxnType.mockReset();
  mocks.downloadCoinLogos.mockReset();
  mocks.getImageApiPath.mockReset();
  mocks.appCacheDir.mockReset();
  mocks.listWalletAliases.mockReset();
  mocks.toast.mockReset();

  // Default: BTC is at position 0, ETH at position 1. The detail page is
  // mounted with /coins/BTC, so the rank should be #1 once allowSymbols
  // is loaded. /coins/ETH should resolve to #2.
  mocks.listAllowedSymbols.mockResolvedValue([
    { symbol: "BTC", assetType: "crypto" },
    { symbol: "ETH", assetType: "crypto" },
  ]);
  mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([]);
  mocks.calculateTotalProfit.mockResolvedValue({
    total: 0,
    percentage: 0,
    coins: [],
  });
  mocks.queryLastAssetsBySymbol.mockResolvedValue(undefined);
  mocks.queryAllDataDates.mockResolvedValue([{ id: "latest", date: "2024-04-30", createdAt: "2024-04-30T00:00:00.000Z" }]);
  mocks.queryHistoricalData.mockResolvedValue([]);
  mocks.queryEditLog.mockResolvedValue([]);
  mocks.getConfiguration.mockResolvedValue({ others: [] });
  mocks.saveConfiguration.mockResolvedValue(undefined);
  mocks.getCostBasisMethod.mockResolvedValue("FIFO");
  mocks.queryAssetMaxAmountBySymbol.mockResolvedValue(0);
  mocks.updateTransactionPrice.mockResolvedValue(undefined);
  mocks.updateTransactionTxnType.mockResolvedValue(undefined);
  mocks.downloadCoinLogos.mockResolvedValue(undefined);
  mocks.getImageApiPath.mockResolvedValue("");
  mocks.appCacheDir.mockResolvedValue("/tmp/track3-cache");
  mocks.listWalletAliases.mockResolvedValue({});
});

it("opens a read-only tiny transaction review on the phone", async () => {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("pointer: coarse"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList);
  mocks.findNoiseTransactions.mockResolvedValue([{
    symbol: "BTC", assetType: "crypto", wallet: "wallet-1", count: 1, totalAmount: 1e-13,
    totalValueUSD: 6e-9, rows: [{
      id: 99, uuid: "snapshot", assetID: 1, assetType: "crypto", symbol: "BTC", wallet: "wallet-1",
      amount: 1e-13, price: 60_000, txnType: "sell", txnCreatedAt: "2026-12-04T00:00:00.000Z",
      createdAt: "2026-12-04T00:00:00.000Z", updatedAt: "2026-12-04T00:00:00.000Z",
    }],
  }]);
  renderCoinAnalysis();
  const button = await screen.findByTestId("coin-tiny-transactions-review");
  fireEvent.click(button);
  const dialog = await screen.findByTestId("coin-tiny-transactions-dialog");
  await waitFor(() => expect(dialog.querySelector("[data-state=ready]")).toBeInTheDocument());
  expect(dialog).toHaveAttribute("data-state", "open");
  expect(within(dialog).getByText("1 tiny transaction found")).toBeInTheDocument();
  expect(within(dialog).getByText(/0\.0000000000001 BTC/)).toBeInTheDocument();
  expect(within(dialog).queryByRole("button", { name: /delete/i })).not.toBeInTheDocument();
});

it("counts the two Main (2) screenshot rows and shows the legacy rule note on the phone", async () => {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("pointer: coarse"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList);
  const sell = (id: number, at: string) => ({
    id, uuid: "refresh", assetID: 2, assetType: "crypto" as const, symbol: "BTC", wallet: "Main (2)",
    amount: 2.5e-8, price: id === 2 ? 47_300 : 48_900, txnType: "sell" as const,
    txnCreatedAt: at, createdAt: at, updatedAt: at,
  });
  mocks.findNoiseTransactions.mockResolvedValue([{
    symbol: "BTC", assetType: "crypto", wallet: "Main (2)", count: 2, totalAmount: 5e-8,
    totalValueUSD: 0.002405, rows: [
      sell(4, "2026-12-11T00:00:00.000Z"), sell(2, "2026-12-10T00:00:00.000Z"),
    ],
  }]);
  renderCoinAnalysis();
  fireEvent.click(await screen.findByTestId("coin-tiny-transactions-review"));
  const dialog = await screen.findByTestId("coin-tiny-transactions-dialog");
  await waitFor(() => expect(dialog.querySelector("[data-state=ready]")).toBeInTheDocument());
  expect(within(dialog).getByText("2 tiny transactions found")).toBeInTheDocument();
  expect(within(dialog).getByText("These older rows were created before the rule changed; they are listed for review only")).toBeInTheDocument();
  expect(within(dialog).getByText(/holdings below \$1/)).toBeInTheDocument();
  expect(within(dialog).getByText(/holdings of \$1 or more/)).toBeInTheDocument();
});

it("shows the tiny transaction review in the iPad transactions header", async () => {
  vi.spyOn(window, "innerWidth", "get").mockReturnValue(1180);
  vi.spyOn(window, "matchMedia").mockImplementation(() => ({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList);
  renderCoinAnalysis();
  await waitFor(() => expect(document.querySelector(".coin-ipad-transactions .coin-tiny-review-button")).toBeInTheDocument());
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("CoinAnalysis allowSymbols population", () => {
  it("links to the existing cost basis route", () => {
    renderCoinAnalysis();
    expect(screen.getByRole("button", { name: "Open cost basis" })).toBeInTheDocument();
  });
  it("populates allowSymbols on first mount so the rank is computed", async () => {
    renderCoinAnalysis();

    // The stale-generation check on loadAllowedSymbols used to discard
    // the resolved list when a sibling effect bumped the shared gen ref
    // before listAllowedSymbols() resolved. After the fix, the resolved
    // list must drive the rank display.
    await waitFor(() => {
      expect(mocks.listAllowedSymbols).toHaveBeenCalled();
    });

    await waitFor(() => {
      // rank is rendered as "#1" in the symbol card
      expect(screen.getByText(/#1/)).toBeInTheDocument();
    });

    // The dash fallback indicates allowSymbols never reached the renderer.
    expect(screen.queryByText(/^-$/)).not.toBeInTheDocument();
  });

  it("computes the correct rank for whichever symbol is in the URL", async () => {
    renderCoinAnalysis(["/coins/ETH"]);

    await waitFor(() => {
      expect(mocks.listAllowedSymbols).toHaveBeenCalled();
    });

    // ETH is at position 1 in the allowed-symbols list, so its rank is #2.
    await waitFor(() => {
      expect(screen.getByText(/#2/)).toBeInTheDocument();
    });
  });
});

const transaction: Transaction = {
  id: 42,
  assetID: 7,
  uuid: "refresh-1",
  assetType: "crypto",
  symbol: "BTC",
  wallet: "wallet-1",
  amount: 1,
  price: 100,
  txnType: "buy",
  txnCreatedAt: "2024-04-15T00:00:00.000Z",
};

const secondTransaction: Transaction = {
  ...transaction,
  id: 43,
  assetID: 8,
  amount: 2,
  price: 200,
  txnType: "deposit",
  txnCreatedAt: "2024-04-16T00:00:00.000Z",
};

it("keeps loading placeholders out of the coin transaction row selector", () => {
  vi.spyOn(window, "innerWidth", "get").mockReturnValue(390);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("pointer: coarse"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList);
  mocks.queryTransactionsBySymbolAndDateRange.mockReturnValue(new Promise(() => {}));
  renderCoinAnalysis();
  expect(document.querySelector(".fd-coin-loading-transactions")).toBeInTheDocument();
  expect(document.querySelector(".fd-coin-transactions .fd-tx-row")).not.toBeInTheDocument();
});

it("keeps the iPad transaction page while refreshed rows load and clamps after a deletion", async () => {
  const rows = Array.from({ length: 51 }, (_, index) => ({
    ...transaction, id: index + 1, txnCreatedAt: new Date(Date.UTC(2024, 3, 30) - index * 60000).toISOString(),
  }));
  mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue(rows);
  const mounted = render(<CoinAnalysisTestTree />);
  await screen.findByText("Showing 1-25 of 51");
  const scrollArea = document.querySelector(".coin-ipad-transactions .overflow-auto") as HTMLElement;
  expect(scrollArea).toHaveAttribute("role", "region");
  scrollArea.scrollTop = 300;
  fireEvent.click(within(screen.getByRole("navigation", { name: "History" })).getByRole("button", { name: "Next" }));
  expect(scrollArea.scrollTop).toBe(0);
  expect(screen.getByText("Showing 26-50 of 51")).toBeInTheDocument();
  fireEvent.click(within(screen.getByRole("navigation", { name: "History" })).getByRole("button", { name: "Next" }));
  expect(screen.getByText("Showing 51-51 of 51")).toBeInTheDocument();
  const pending = deferred<Transaction[]>();
  mocks.queryTransactionsBySymbolAndDateRange.mockReturnValue(pending.promise);
  mounted.rerender(<CoinAnalysisTestTree dataVersion={1} />);
  expect(screen.getByText("Showing 51-51 of 51")).toBeInTheDocument();
  pending.resolve(rows.slice(0, 50));
  await screen.findByText("Showing 26-50 of 50");
}, 30_000);

it("shortens an unaliased SOL address in the phone transaction list", async () => {
  vi.spyOn(window, "innerWidth", "get").mockReturnValue(800);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("pointer: coarse"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList);
  const address = "HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH";
  mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([{ ...transaction, wallet: "sol-id" }]);
  mocks.listWalletAliases.mockResolvedValue({ "sol-id": { wallet: address, alias: address, type: "SOL" } });
  renderCoinAnalysis();
  await screen.findByText("Apr 15");
  const records = document.querySelector(".coin-mobile-transactions") as HTMLElement;
  await waitFor(() => expect(records).toHaveTextContent("Apr 15"));
  fireEvent.click(records.querySelector(".mobile-list-row")!);
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent("HN7cAB…YWrH");
  expect(dialog).not.toHaveTextContent(address);
});

it("shows a compact phone identity, 24h price change, and an unbroken transaction date", async () => {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("pointer: coarse"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList);
  mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([transaction]);
  const snapshot = (day: number, value: number) => ({
    createdAt: `2024-04-${day}T00:00:00.000Z`,
    assets: [{ symbol: "BTC", assetType: "crypto", amount: 1, value, wallet: "wallet-1" }],
  });
  mocks.queryHistoricalData.mockImplementation((count: number) => Promise.resolve(
    count === 1 ? [snapshot(30, 100)] : [snapshot(30, 100), snapshot(29, 80)]));
  renderCoinAnalysis();
  await waitFor(() => expect(document.querySelector(".fd-coin-hero")).toHaveTextContent("+25.00%"));
  const hero = document.querySelector(".fd-coin-hero")!;
  expect(hero).toHaveTextContent("BTC");
  expect(hero).toHaveTextContent("24h");
  const history = document.querySelector(".fd-coin-transactions")!;
  expect(history).toHaveTextContent("15 Apr 2024");
  fireEvent.click(history.querySelector(".fd-tx-row")!);
  expect(await screen.findByRole("dialog", { name: /buy 1\.0000 BTC/i })).toHaveTextContent("2024");
}, 20_000);

it("changes the iPad 24h loss badge with the quote-colour preference", async () => {
  const originalWidth = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 820 });
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("pointer: coarse"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList);
  try {
    mocks.queryAllDataDates.mockResolvedValue([
      { id: "latest", date: "2024-04-30", createdAt: "2024-04-30T00:00:00.000Z" },
      { id: "prior", date: "2024-04-29", createdAt: "2024-04-29T00:00:00.000Z" },
    ]);
    mocks.queryLastAssetsBySymbol.mockImplementation(async (_symbol: string, range: TDateRange) => ({
      symbol: "BTC", assetType: "crypto", amount: 1, value: 100,
      price: range.end.getDate() === 29 ? 101 : 100,
    }));
    const view = render(<CoinAnalysisTestTree quoteColor="green-up-red-down" />);
    await waitFor(() => expect(document.querySelector(".coin-detail-change .mobile-delta-pill")).toHaveTextContent("-0.99%"));
    expect(document.querySelector(".coin-detail-change .mobile-delta-pill")).toHaveAttribute("data-tone", "loss");
    view.rerender(<CoinAnalysisTestTree quoteColor="red-up-green-down" />);
    expect(document.querySelector(".coin-detail-change .mobile-delta-pill")).toHaveAttribute("data-tone", "gain");
  } finally {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
  }
});

it("anchors the prior-day coin price to the latest snapshot instead of the range end", async () => {
  mocks.queryAllDataDates.mockResolvedValue([
    { id: "old", date: "2024-04-18", createdAt: "2024-04-18T12:00:00.000Z" },
    { id: "prior", date: "2024-04-17", createdAt: "2024-04-17T12:00:00.000Z" },
  ]);
  mocks.queryLastAssetsBySymbol.mockResolvedValue({
    symbol: "BTC", assetType: "crypto", amount: 1, value: 100, price: 100,
  });
  renderCoinAnalysis();
  await waitFor(() => expect(mocks.queryLastAssetsBySymbol).toHaveBeenCalledTimes(2));
  const previousRange = mocks.queryLastAssetsBySymbol.mock.calls[1][1] as TDateRange;
  expect(previousRange.end.toISOString()).toBe("2024-04-17T12:00:00.000Z");
});

it("uses the closest stored snapshot from roughly a day before for 24h change", async () => {
  mocks.queryAllDataDates.mockResolvedValue([
    { id: "latest", date: "2024-04-18", createdAt: "2024-04-18T12:00:00.000Z" },
    { id: "prior", date: "2024-04-17", createdAt: "2024-04-17T13:00:00.000Z" },
    { id: "older", date: "2024-04-16", createdAt: "2024-04-16T12:00:00.000Z" },
  ]);
  mocks.queryLastAssetsBySymbol.mockResolvedValue({
    symbol: "BTC", assetType: "crypto", amount: 1, value: 100, price: 100,
  });
  renderCoinAnalysis();
  await waitFor(() => expect(mocks.queryLastAssetsBySymbol).toHaveBeenCalledTimes(2));
  const previousRange = mocks.queryLastAssetsBySymbol.mock.calls[1][1] as TDateRange;
  expect(previousRange.end.toISOString()).toBe("2024-04-17T13:00:00.000Z");
});

it("does not label a multi-day coin price gap as 24h", async () => {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("pointer: coarse"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList);
  const snapshot = (day: number, value: number) => ({
    createdAt: `2024-04-${day}T12:00:00.000Z`,
    assets: [{ symbol: "BTC", assetType: "crypto", amount: 1, value, wallet: "wallet-1" }],
  });
  mocks.queryHistoricalData.mockImplementation((count: number) => Promise.resolve(
    count === 1 ? [snapshot(18, 100)] : [snapshot(18, 100), snapshot(15, 80)]));
  renderCoinAnalysis();
  await waitFor(() => expect(document.querySelector(".fd-coin-hero")).toHaveTextContent("$100.00"));
  expect(document.querySelector(".fd-coin-changes .fd-coin-metric")).toHaveTextContent("–");
});

it("keeps the stored price when a compact phone edit changes only the transaction type", async () => {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("pointer: coarse"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList);
  mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([{ ...transaction, price: 100.123456 }]);
  renderCoinAnalysis(["/coins/BTC"], hkdCurrency);
  const row = (await screen.findByText("Transactions")).closest(".fd-card")!.querySelector(".fd-tx-row")!;
  fireEvent.click(row);
  fireEvent.click(screen.getByRole("button", { name: "Edit type or price" }));
  fireEvent.click(screen.getByRole("button", { name: "sell", pressed: false }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(mocks.updateTransactionTxnType).toHaveBeenCalledWith(42, "sell"));
  expect(mocks.updateTransactionPrice).not.toHaveBeenCalled();
}, 20_000);

it("refreshes after the type saves even if the price update fails", async () => {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("pointer: coarse"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList);
  mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([transaction]);
  mocks.updateTransactionPrice.mockRejectedValue(new Error("price failed"));
  const changed = vi.fn();
  renderCoinAnalysis(["/coins/BTC"], usdCurrency, changed);
  const row = (await screen.findByText("Transactions")).closest(".fd-card")!.querySelector(".fd-tx-row")!;
  fireEvent.click(row);
  fireEvent.click(screen.getByRole("button", { name: "Edit type or price" }));
  fireEvent.click(screen.getByRole("button", { name: "sell", pressed: false }));
  fireEvent.change(screen.getByLabelText("Price per BTC"), { target: { value: "123" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: "Unable to update transaction. Please try again." })));
  expect(changed).toHaveBeenCalledTimes(1);
});

it("splits a transaction on a compact phone from the edit sheet, with the transfer prefilled and one commit", async () => {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("pointer: coarse"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList);
  Element.prototype.scrollIntoView = vi.fn();
  const sell: Transaction = { ...transaction, id: 41, assetID: 6, wallet: "wallet-0", txnType: "sell", amount: 1 };
  const buy: Transaction = { ...transaction, id: 42, amount: 2 };
  mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([sell, buy]);
  mocks.applyTransactionSplit.mockResolvedValue({ withdrawFailed: false });
  const changed = vi.fn();
  // `txn` is what the cost basis "Resolve" link passes: the sell and the buy it may be hidden in are marked.
  renderCoinAnalysis(["/coins/BTC?assetType=crypto&txn=41"], usdCurrency, changed);
  const card = (await screen.findByText("Transactions")).closest(".fd-card")!;
  await waitFor(() => expect(card.querySelectorAll(".fd-tx-row[data-highlight]")).toHaveLength(2));

  fireEvent.click(card.querySelector(".fd-tx-row")!);
  fireEvent.click(screen.getByRole("button", { name: "Edit type or price" }));
  fireEvent.click(screen.getByRole("button", { name: "Split" }));
  const sheet = within(screen.getByRole("dialog", { name: "Split transaction" }));
  const form = document.querySelector("form.split-transaction")!;
  expect(form).toHaveAttribute("data-state", "idle");
  expect(sheet.getByText(/^Part of this buy looks like the transfer of the sell in /)).toBeInTheDocument();
  expect(sheet.getByRole("status")).toHaveTextContent("Allocated 2 / 2 BTC");
  // This file mocks the Select family; its stand-in button is not a form control.
  for (const control of form.querySelectorAll("input:not([type=checkbox]), button:not([data-testid=select-transaction-sell])")) {
    expect(control.className).toContain("min-h-11");
  }
  expect(sheet.getByText("Parts with the same amount may later sync their price/type edits together.")).toBeInTheDocument();

  fireEvent.change(sheet.getByRole("textbox", { name: "Part 1 amount" }), { target: { value: "3" } });
  expect(form).toHaveAttribute("data-state", "invalid");
  expect(sheet.getByRole("button", { name: "Apply" })).toBeDisabled();
  fireEvent.change(sheet.getByRole("textbox", { name: "Part 1 amount" }), { target: { value: "1" } });
  expect(form).toHaveAttribute("data-state", "editing");
  fireEvent.click(sheet.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(mocks.applyTransactionSplit).toHaveBeenCalledTimes(1);
  expect(mocks.applyTransactionSplit).toHaveBeenCalledWith(42, [
    { amount: "1", price: 100, txnType: "deposit" }, { amount: "1", price: 100, txnType: "buy" },
  ], 41);
  expect(mocks.toast).toHaveBeenCalledWith({ description: "Transaction split into 2 parts." });
  expect(screen.queryByRole("dialog", { name: "Split transaction" })).not.toBeInTheDocument();
}, 20_000);

it("keeps the phone split sheet open with an error when the commit fails", async () => {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("pointer: coarse"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList);
  mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([{ ...transaction, amount: 2 }]);
  mocks.applyTransactionSplit.mockRejectedValue(new Error("Transaction not found"));
  const changed = vi.fn();
  renderCoinAnalysis(["/coins/BTC"], usdCurrency, changed);
  fireEvent.click((await screen.findByText("Transactions")).closest(".fd-card")!.querySelector(".fd-tx-row")!);
  fireEvent.click(screen.getByRole("button", { name: "Edit type or price" }));
  fireEvent.click(screen.getByRole("button", { name: "Split" }));
  const sheet = within(screen.getByRole("dialog", { name: "Split transaction" }));
  expect(sheet.getByRole("button", { name: "Apply" })).toBeDisabled();
  fireEvent.change(sheet.getByRole("textbox", { name: "Part 1 amount" }), { target: { value: "0.5" } });
  fireEvent.click(sheet.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(document.querySelector("form.split-transaction")).toHaveAttribute("data-state", "failed"));
  expect(sheet.getByRole("alert")).toHaveTextContent("Could not split the transaction. The original was left untouched.");
  expect(changed).not.toHaveBeenCalled();
  expect(mocks.toast).not.toHaveBeenCalled();
}, 20_000);

it("rejects an empty price in a compact phone transaction edit", async () => {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("pointer: coarse"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList);
  mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([transaction]);
  renderCoinAnalysis();
  const row = (await screen.findByText("Transactions")).closest(".fd-card")!.querySelector(".fd-tx-row")!;
  fireEvent.click(row);
  fireEvent.click(screen.getByRole("button", { name: "Edit type or price" }));
  fireEvent.change(screen.getByLabelText("Price per BTC"), { target: { value: " " } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(mocks.updateTransactionPrice).not.toHaveBeenCalled();
  expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: "Invalid price" }));
});

it("does not mix range return with realized P&L on a compact phone", async () => {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("pointer: coarse"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList);
  mocks.calculateTotalProfit.mockResolvedValue({
    total: 50, percentage: undefined,
    coins: [{ symbol: "BTC", assetType: "crypto", value: 50, percentage: undefined, buyAmount: 1, sellAmount: 0, costAvgPrice: 0, sellAvgPrice: 0 }],
  });
  renderCoinAnalysis();
  await waitFor(() => expect(document.querySelector(".fd-coin-hero")).toHaveTextContent("Realized P&L"));
  expect(screen.queryByText("Return")).not.toBeInTheDocument();
});

it("keeps the two compact phone cost explanations accessible without extra icons", async () => {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("pointer: coarse"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList);
  renderCoinAnalysis();
  await waitFor(() => expect(document.querySelector(".fd-position-grid")).toHaveTextContent("Cost price"));
  const labels = document.querySelectorAll(".fd-position-grid .fd-label");
  expect(labels[1].querySelector("button")).toHaveAttribute("aria-description", "Holdings at the start of the range are counted at the market price of the first day.");
  expect(labels[3].querySelector("button")).toHaveAttribute("aria-description", "Cost price minus realised profit per coin held.");
  expect(document.querySelectorAll(".fd-position-grid .fd-info-button")).toHaveLength(2);
});

it("uses a configured asset alias and stored source name on a compact phone", async () => {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("pointer: coarse"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList);
  mocks.getConfiguration.mockResolvedValue({ others: [{ symbol: "BTC", alias: "Treasury coin" }] });
  mocks.queryHistoricalData.mockResolvedValue([{ createdAt: "2024-04-30T00:00:00.000Z",
    assets: [{ symbol: "BTC", assetType: "crypto", amount: 1, value: 100, wallet: "onchain" }] }]);
  renderCoinAnalysis();
  await waitFor(() => expect(document.querySelector(".fd-coin-head")).toHaveTextContent("Treasury coin"));
  expect(document.querySelector(".fd-source-row")).toHaveTextContent("onchain");
  expect(document.querySelector(".fd-coin-head")).not.toHaveTextContent("0x4f");
});

it("limits a compact coin chart by elapsed days within the selected date range", async () => {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("pointer: coarse"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList);
  const snapshot = (day: number) => ({ createdAt: `2024-04-${String(day).padStart(2, "0")}T00:00:00.000Z`,
    assets: [{ symbol: "BTC", assetType: "crypto", amount: 1, value: day, wallet: "wallet-1" }] });
  mocks.queryHistoricalData.mockImplementation((count: number) => Promise.resolve(
    count === 1 ? [snapshot(30)] : [snapshot(30), snapshot(2)]));
  renderCoinAnalysis();
  await waitFor(() => expect(document.querySelector(".fd-coin-hero")).toHaveTextContent("$30.00"));
  fireEvent.click(screen.getByRole("button", { name: "7D", pressed: false }));
  expect(document.querySelector(".fd-coin-chart-empty")).toBeInTheDocument();
  expect(mocks.queryHistoricalData).toHaveBeenCalledWith(expect.any(Number), true,
    expect.objectContaining({ dateRange: expect.objectContaining({ start: dateRange.start, end: dateRange.end }) }));
});

it("opens the existing configuration editor for a manual price", async () => {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("pointer: coarse"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList);
  mocks.getConfiguration.mockResolvedValue({ configs: { groupUSD: false }, exchanges: [], wallets: [],
    others: [{ symbol: "BTC", amount: 1, price: { kind: "manual", usd: 0.42, setAt: "2024-04-01T00:00:00.000Z" } }] });
  renderCoinAnalysis(["/coins/BTC"], hkdCurrency);
  fireEvent.click(await screen.findByRole("button", { name: "Set current price" }));
  expect(screen.getByText("Configuration editor")).toBeInTheDocument();
});

const hkdCurrency = {
  currency: "HKD",
  symbol: "HK$",
  rate: 7.8,
  alias: "hkd",
} as CurrencyRateDetail;

async function openPriceDialog() {
  await screen.findByText("buy");
  const transactionRow = screen.getByText("buy").closest("tr");
  expect(transactionRow).not.toBeNull();

  const editButtons = within(transactionRow!).getAllByTestId(
    "transaction-edit",
  );
  fireEvent.click(editButtons[1]);

  return screen.findByRole("dialog");
}

async function openTypeDialog() {
  await screen.findByText("buy");
  const transactionRow = screen.getByText("buy").closest("tr");
  expect(transactionRow).not.toBeNull();

  const editButtons = within(transactionRow!).getAllByTestId(
    "transaction-edit",
  );
  fireEvent.click(editButtons[0]);

  return screen.findByRole("dialog");
}

async function openTransactionDialogByType(
  transactionType: string,
  editButtonIndex: number,
) {
  await screen.findByText(transactionType);
  await waitFor(() => {
    expect(mocks.listWalletAliases).toHaveBeenCalled();
  });

  const transactionTypeCell = screen.getByText(transactionType);
  const transactionRow = transactionTypeCell.closest("tr");
  expect(transactionRow).not.toBeNull();

  const editButtons = within(transactionRow!).getAllByTestId(
    "transaction-edit",
  );
  fireEvent.click(editButtons[editButtonIndex]);

  return screen.findByRole("dialog");
}

describe("CoinAnalysis transaction price editing", () => {
  it("keeps dialog state in quote currency when saving unchanged and edited prices", async () => {
    mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([
      { ...transaction },
    ]);
    renderCoinAnalysis(["/coins/BTC"], hkdCurrency);

    let dialog = await openPriceDialog();
    expect(within(dialog).getByRole("spinbutton")).toHaveValue(780);

    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(mocks.updateTransactionPrice).toHaveBeenNthCalledWith(1, 42, 100);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    dialog = await openPriceDialog();
    const input = within(dialog).getByRole("spinbutton");
    expect(input).toHaveValue(780);
    fireEvent.change(input, { target: { value: "858" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(mocks.updateTransactionPrice).toHaveBeenNthCalledWith(2, 42, 110);
    });
  });

  it("allows a zero quote-currency price", async () => {
    mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([
      { ...transaction },
    ]);
    renderCoinAnalysis(["/coins/BTC"], hkdCurrency);

    const dialog = await openPriceDialog();
    fireEvent.change(within(dialog).getByRole("spinbutton"), {
      target: { value: "0" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(mocks.updateTransactionPrice).toHaveBeenCalledWith(42, 0);
    });
  });

  it("uses the original USD price when the currency rate changes before an unedited save", async () => {
    mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([
      { ...transaction },
    ]);
    const view = renderCoinAnalysis(["/coins/BTC"], hkdCurrency);

    const dialog = await openPriceDialog();
    expect(within(dialog).getByRole("spinbutton")).toHaveValue(780);

    view.rerender(
      <CoinAnalysisTestTree
        currency={{ ...hkdCurrency, rate: 8.8 }}
      />,
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Save" }),
    );

    await waitFor(() => {
      expect(mocks.updateTransactionPrice).toHaveBeenCalledWith(42, 100);
    });
  });

  it("uses the opening currency rate when the rate changes after the price is edited", async () => {
    mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([
      { ...transaction },
    ]);
    const view = renderCoinAnalysis(["/coins/BTC"], hkdCurrency);

    const dialog = await openPriceDialog();
    fireEvent.change(within(dialog).getByRole("spinbutton"), {
      target: { value: "858" },
    });

    view.rerender(
      <CoinAnalysisTestTree
        currency={{ ...hkdCurrency, rate: 8.8 }}
      />,
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Save" }),
    );

    await waitFor(() => {
      expect(mocks.updateTransactionPrice).toHaveBeenCalledWith(42, 110);
    });
  });

  it("shows a stable quote value and preserves the exact original price when unedited", async () => {
    mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([
      { ...transaction, price: 1.1 },
    ]);
    renderCoinAnalysis(
      ["/coins/BTC"],
      { ...hkdCurrency, rate: 0.92 },
    );

    const dialog = await openPriceDialog();
    const input = within(dialog).getByRole("spinbutton");
    expect(input).toHaveValue(1.012);
    expect((input as HTMLInputElement).value).toBe("1.012");

    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(mocks.updateTransactionPrice).toHaveBeenCalledWith(42, 1.1);
    });
  });

  it.each([
    ["an empty price", ""],
    ["a negative price", "-1"],
  ])("rejects %s", async (_label, value) => {
    mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([
      { ...transaction },
    ]);
    renderCoinAnalysis(["/coins/BTC"], hkdCurrency);

    const dialog = await openPriceDialog();
    fireEvent.change(within(dialog).getByRole("spinbutton"), {
      target: { value },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(mocks.updateTransactionPrice).not.toHaveBeenCalled();
    });
  });

  it.each([
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
  ])("rejects a non-finite %s transaction price", async (_label, price) => {
    mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([
      { ...transaction, price },
    ]);
    renderCoinAnalysis(["/coins/BTC"], usdCurrency);

    const dialog = await openPriceDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(mocks.updateTransactionPrice).not.toHaveBeenCalled();
    });
  });

  it.each([
    ["zero", 0],
    ["negative", -1],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
  ])("rejects a %s currency rate", async (_label, rate) => {
    mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([
      { ...transaction },
    ]);
    renderCoinAnalysis(
      ["/coins/BTC"],
      { ...hkdCurrency, rate },
    );

    const dialog = await openPriceDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(mocks.updateTransactionPrice).not.toHaveBeenCalled();
    });
  });
});

describe("CoinAnalysis transaction mutation notifications", () => {
  it("blocks reopening the same pending price edit and uses the committed price after settlement", async () => {
    const pending = deferred<void>();
    mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([
      { ...transaction },
    ]);
    mocks.updateTransactionPrice.mockReturnValueOnce(pending.promise);
    renderCoinAnalysis();

    let dialog = await openTransactionDialogByType("buy", 1);
    fireEvent.change(within(dialog).getByRole("spinbutton"), {
      target: { value: "120" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    const pendingRow = screen.getByText("buy").closest("tr");
    expect(pendingRow).not.toBeNull();
    fireEvent.click(
      within(pendingRow!).getAllByTestId("transaction-edit")[1],
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    pending.resolve();
    await waitFor(() => {
      expect(screen.getByText("$120.00")).toBeInTheDocument();
    });

    dialog = await openTransactionDialogByType("buy", 1);
    expect(within(dialog).getByRole("spinbutton")).toHaveValue(120);
    expect(mocks.updateTransactionPrice).toHaveBeenCalledTimes(1);
  });

  it("blocks reopening the same pending type edit and uses the committed type after settlement", async () => {
    const pending = deferred<void>();
    mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([
      { ...transaction },
    ]);
    mocks.updateTransactionTxnType.mockReturnValueOnce(pending.promise);
    renderCoinAnalysis();

    let dialog = await openTransactionDialogByType("buy", 0);
    fireEvent.click(within(dialog).getByTestId("select-transaction-sell"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    const pendingRow = screen.getByText("buy").closest("tr");
    expect(pendingRow).not.toBeNull();
    fireEvent.click(
      within(pendingRow!).getAllByTestId("transaction-edit")[0],
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    pending.resolve();
    await waitFor(() => {
      expect(screen.getByText("sell")).toBeInTheDocument();
    });

    dialog = await openTransactionDialogByType("sell", 0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(mocks.updateTransactionTxnType).toHaveBeenNthCalledWith(
        2,
        42,
        "sell",
      );
    });
  });

  it("allows another transaction price edit while the first price mutation is pending", async () => {
    const pending = deferred<void>();
    mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([
      { ...transaction },
      { ...secondTransaction },
    ]);
    mocks.updateTransactionPrice.mockReturnValueOnce(pending.promise);
    renderCoinAnalysis();

    let dialog = await openTransactionDialogByType("buy", 1);
    fireEvent.change(within(dialog).getByRole("spinbutton"), {
      target: { value: "120" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    dialog = await openTransactionDialogByType("deposit", 1);
    const save = within(dialog).getByRole("button", { name: "Save" });
    expect(save).not.toBeDisabled();
    fireEvent.change(within(dialog).getByRole("spinbutton"), {
      target: { value: "250" },
    });
    fireEvent.click(save);

    await waitFor(() => {
      expect(mocks.updateTransactionPrice).toHaveBeenNthCalledWith(2, 43, 250);
    });
    pending.resolve();
  });

  it("keeps a newer price edit session open when an older save resolves", async () => {
    const pending = deferred<void>();
    const onDataChanged = vi.fn();
    mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([
      { ...transaction },
      { ...secondTransaction },
    ]);
    mocks.updateTransactionPrice.mockReturnValueOnce(pending.promise);
    renderCoinAnalysis(["/coins/BTC"], usdCurrency, onDataChanged);

    let dialog = await openTransactionDialogByType("buy", 1);
    expect(dialog).toHaveAttribute("data-testid", "mock-dialog");
    fireEvent.change(within(dialog).getByRole("spinbutton"), {
      target: { value: "120" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    dialog = await openTransactionDialogByType("deposit", 1);
    expect(within(dialog).getByRole("spinbutton")).toHaveValue(200);

    pending.resolve();
    await waitFor(() => {
      expect(onDataChanged).toHaveBeenCalledTimes(1);
      expect(screen.getByText("$120.00")).toBeInTheDocument();
    });

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(
      within(screen.getByRole("dialog")).getByRole("spinbutton"),
    ).toHaveValue(200);

    fireEvent.change(
      within(screen.getByRole("dialog")).getByRole("spinbutton"),
      { target: { value: "250" } },
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Save" }),
    );

    await waitFor(() => {
      expect(mocks.updateTransactionPrice).toHaveBeenNthCalledWith(2, 43, 250);
      expect(onDataChanged).toHaveBeenCalledTimes(2);
    });
  });

  it("does not show an old price error or invalidate a newer type edit session", async () => {
    const pending = deferred<void>();
    const onDataChanged = vi.fn();
    mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([
      { ...transaction },
      { ...secondTransaction },
    ]);
    mocks.updateTransactionPrice.mockReturnValueOnce(pending.promise);
    renderCoinAnalysis(["/coins/BTC"], usdCurrency, onDataChanged);

    let dialog = await openTransactionDialogByType("buy", 1);
    fireEvent.change(within(dialog).getByRole("spinbutton"), {
      target: { value: "120" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    dialog = await openTransactionDialogByType("deposit", 0);
    fireEvent.click(within(dialog).getByTestId("select-transaction-sell"));

    pending.reject(new Error("old write failed"));
    await waitFor(() => {
      expect(mocks.updateTransactionPrice).toHaveBeenCalledTimes(1);
    });
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Save" }),
    );

    await waitFor(() => {
      expect(mocks.updateTransactionTxnType).toHaveBeenCalledWith(43, "sell");
      expect(onDataChanged).toHaveBeenCalledTimes(1);
    });
  });

  it("disables price saving and ignores a double click while the write is pending", async () => {
    const pending = deferred<void>();
    mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([
      { ...transaction },
    ]);
    mocks.updateTransactionPrice.mockReturnValueOnce(pending.promise);
    renderCoinAnalysis();

    const dialog = await openPriceDialog();
    const save = within(dialog).getByRole("button", { name: "Save" });
    fireEvent.click(save);
    fireEvent.click(save);

    expect(mocks.updateTransactionPrice).toHaveBeenCalledTimes(1);
    expect(save).toBeDisabled();

    pending.resolve();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("disables type saving and ignores a double click while the write is pending", async () => {
    const pending = deferred<void>();
    mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([
      { ...transaction },
    ]);
    mocks.updateTransactionTxnType.mockReturnValueOnce(pending.promise);
    renderCoinAnalysis();

    const dialog = await openTypeDialog();
    fireEvent.click(within(dialog).getByTestId("select-transaction-sell"));
    const save = within(dialog).getByRole("button", { name: "Save" });
    fireEvent.click(save);
    fireEvent.click(save);

    expect(mocks.updateTransactionTxnType).toHaveBeenCalledTimes(1);
    expect(save).toBeDisabled();

    pending.resolve();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("updates the local price row and broadcasts after a successful write", async () => {
    const onDataChanged = vi.fn();
    mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([
      { ...transaction },
    ]);
    renderCoinAnalysis(["/coins/BTC"], usdCurrency, onDataChanged);

    const dialog = await openPriceDialog();
    fireEvent.change(within(dialog).getByRole("spinbutton"), {
      target: { value: "120" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(mocks.updateTransactionPrice).toHaveBeenCalledWith(42, 120);
      expect(onDataChanged).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.getByText("$120.00")).toBeInTheDocument();
    });
  });

  it("updates the local type row and broadcasts after a successful write", async () => {
    const onDataChanged = vi.fn();
    mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([
      { ...transaction },
    ]);
    renderCoinAnalysis(["/coins/BTC"], usdCurrency, onDataChanged);

    const dialog = await openTypeDialog();
    fireEvent.click(within(dialog).getByTestId("select-transaction-sell"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(mocks.updateTransactionTxnType).toHaveBeenCalledWith(42, "sell");
      expect(onDataChanged).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.getByText("sell")).toBeInTheDocument();
    });
  });

  it("does not broadcast or change the price row after a failed write", async () => {
    const onDataChanged = vi.fn();
    mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([
      { ...transaction },
    ]);
    mocks.updateTransactionPrice.mockRejectedValueOnce(
      new Error("write failed"),
    );
    renderCoinAnalysis(["/coins/BTC"], usdCurrency, onDataChanged);

    const dialog = await openPriceDialog();
    fireEvent.change(within(dialog).getByRole("spinbutton"), {
      target: { value: "120" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(mocks.updateTransactionPrice).toHaveBeenCalledWith(42, 120);
    });
    expect(mocks.toast).toHaveBeenCalledWith({
      description: "Unable to update transaction. Please try again.",
      variant: "destructive",
    });
    expect(JSON.stringify(mocks.toast.mock.calls)).not.toContain("write failed");
    expect(onDataChanged).not.toHaveBeenCalled();
    expect(screen.getByText("$100.00")).toBeInTheDocument();
  });

  it("does not broadcast or change the type row after a failed write", async () => {
    const onDataChanged = vi.fn();
    mocks.queryTransactionsBySymbolAndDateRange.mockResolvedValue([
      { ...transaction },
    ]);
    mocks.updateTransactionTxnType.mockRejectedValueOnce(
      new Error("write failed"),
    );
    renderCoinAnalysis(["/coins/BTC"], usdCurrency, onDataChanged);

    const dialog = await openTypeDialog();
    fireEvent.click(within(dialog).getByTestId("select-transaction-sell"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(mocks.updateTransactionTxnType).toHaveBeenCalledWith(42, "sell");
    });
    expect(mocks.toast).toHaveBeenCalledWith({
      description: "Unable to update transaction. Please try again.",
      variant: "destructive",
    });
    expect(JSON.stringify(mocks.toast.mock.calls)).not.toContain("write failed");
    expect(onDataChanged).not.toHaveBeenCalled();
    const transactionRow = screen.getByText("$100.00").closest("tr");
    expect(transactionRow).not.toBeNull();
    expect(within(transactionRow!).getByText("buy")).toBeInTheDocument();
  });
});
