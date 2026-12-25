import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ChartResizeContext } from "@/App";
import { DATE_RANGE_KEY } from "@/middlelayers/ai/actions";

const lazySummary = vi.hoisted(() => {
  let shouldHold = false;
  let releaseImport!: () => void;
  const importGate = new Promise<void>((resolve) => {
    releaseImport = resolve;
  });
  const importStarted = vi.fn();

  return {
    importStarted,
    releaseImport,
    startHolding: () => {
      shouldHold = true;
    },
    waitIfHeld: () => (shouldHold ? importGate : Promise.resolve()),
  };
});

vi.mock("../settings", () => ({
  default: () => <div>settings</div>,
}));

vi.mock("../refresh-data", () => ({
  default: () => null,
}));

vi.mock("../historical-data", () => ({
  default: () => <div>history</div>,
}));

vi.mock("../overview", () => ({
  default: () => <div>overview</div>,
}));

vi.mock("../comparison", () => ({
  default: () => <div>comparison</div>,
}));

vi.mock("../page-wrapper", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("../wallet-analytics", () => ({
  default: () => <div>wallets</div>,
}));

vi.mock("../coin-analytics", async () => {
  const { PageActionsSlot } = await import("../page-actions");
  return { default: () => <div>coin analytics<PageActionsSlot /></div> };
});

vi.mock("../date-picker", () => ({
  default: ({ value }: { value?: { from?: Date; to?: Date } }) =>
    <div data-testid="selected-range">{value?.from?.toISOString()}|{value?.to?.toISOString()}</div>,
}));

vi.mock("../realtime-total-value", () => ({
  default: () => <button type="button" aria-label="Live total" />,
}));

vi.mock("../sidebar", () => ({
  default: () => null,
}));

vi.mock("../motion", () => ({
  AnimatedPage: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("@/components/configuration", () => ({
  default: () => <div>configuration</div>,
}));

vi.mock("@/components/data-management", () => ({
  default: () => <div>data management</div>,
}));

vi.mock("@/components/system-info", () => ({
  default: () => <div>system info</div>,
}));

vi.mock("../summary", async () => {
  lazySummary.importStarted();
  await lazySummary.waitIfHeld();
  const { createElement } = await import("react");
  const { PageActionsSlot } = await import("../page-actions");
  return {
    default: ({
      dateRange,
    }: {
      dateRange: { start: Date; end: Date };
    }) =>
      createElement("div", null,
        createElement(
          "div",
          { "data-testid": "summary-range" },
          `${dateRange.start.toISOString()}|${dateRange.end.toISOString()}`,
        ),
        // The real Summary heading hosts the shell's page controls here.
        createElement(PageActionsSlot)),
  };
});

vi.mock("@/middlelayers/charts", () => ({
  getAvailableDates: vi.fn(),
  queryLastRefreshAt: vi.fn(),
}));

vi.mock("@/middlelayers/configuration", () => ({
  queryPreferCurrency: vi.fn(),
  getLicenseIfIsPro: vi.fn(),
  getInitialQueryDateRange: vi.fn(),
  getQuoteColor: vi.fn(),
  getDefaultCurrencyRate: vi.fn(),
}));

vi.mock("@/middlelayers/data", () => ({
  autoBackupHistoricalData: vi.fn(),
  autoImportHistoricalData: vi.fn(),
}));

vi.mock("@/middlelayers/datafetch/utils/cache", () => ({
  invalidateCacheGroups: vi.fn(),
  getLocalStorageCacheInstance: vi.fn().mockReturnValue({ clearCache: vi.fn() }),
  getMemoryCacheInstance: vi.fn().mockReturnValue({ clearCache: vi.fn() }),
}));

import { getAvailableDates, queryLastRefreshAt } from "@/middlelayers/charts";
import {
  getDefaultCurrencyRate,
  getInitialQueryDateRange,
  getLicenseIfIsPro,
  getQuoteColor,
  queryPreferCurrency,
} from "@/middlelayers/configuration";
import {
  autoBackupHistoricalData,
  autoImportHistoricalData,
} from "@/middlelayers/data";

let App: typeof import("./index").default;

beforeAll(async () => {
  App = (await import("./index")).default;
});

beforeEach(() => {
  window.location.hash = "#/summary";

  vi.mocked(queryLastRefreshAt).mockResolvedValue("2024-04-13T00:00:00.000Z");
  vi.mocked(getAvailableDates).mockResolvedValue([
    new Date("2024-04-01T00:00:00.000Z"),
    new Date("2024-04-02T00:00:00.000Z"),
    new Date("2024-04-03T00:00:00.000Z"),
    new Date("2024-04-04T00:00:00.000Z"),
  ]);
  vi.mocked(getInitialQueryDateRange).mockResolvedValue({
    dr: {
      from: new Date("2024-04-02T00:00:00.000Z"),
      to: new Date("2024-04-03T00:00:00.000Z"),
    },
    size: 1,
  });
  vi.mocked(queryPreferCurrency).mockResolvedValue({
    currency: "USD",
    symbol: "$",
    rate: 1,
    alias: "usd",
  });
  vi.mocked(getDefaultCurrencyRate).mockResolvedValue({
    currency: "USD",
    symbol: "$",
    rate: 1,
    alias: "usd",
  });
  vi.mocked(getLicenseIfIsPro).mockResolvedValue(undefined);
  vi.mocked(getQuoteColor).mockResolvedValue("green-up-red-down");
  vi.mocked(autoBackupHistoricalData).mockResolvedValue(false);
  vi.mocked(autoImportHistoricalData).mockResolvedValue(false);
});

describe("Summary route date range", () => {
  it("shows a localized fallback while the summary route import is pending", async () => {
    expect(lazySummary.importStarted).not.toHaveBeenCalled();
    lazySummary.startHolding();
    render(
      <ChartResizeContext.Provider
        value={{
          needResize: 0,
          setNeedResize: vi.fn() as React.Dispatch<
            React.SetStateAction<number>
          >,
        }}
      >
        <App />
      </ChartResizeContext.Provider>,
    );

    try {
      expect(await screen.findByText("Loading page")).toBeInTheDocument();
      expect(screen.getByText("Preparing this view.")).toBeInTheDocument();
    } finally {
      lazySummary.releaseImport();
    }
    expect(await screen.findByTestId("summary-range")).toBeInTheDocument();
  });

  it("shows an app loading overlay while startup data is still being prepared", async () => {
    vi.mocked(queryPreferCurrency).mockImplementation(
      () => new Promise(() => {})
    );

    render(
      <ChartResizeContext.Provider
        value={{
          needResize: 0,
          setNeedResize: vi.fn() as React.Dispatch<React.SetStateAction<number>>,
        }}
      >
        <App />
      </ChartResizeContext.Provider>
    );

    const loadingStatus = (await screen.findByText("Loading portfolio data")).closest('[role="status"]');
    expect(loadingStatus).toHaveTextContent(
      /preparing your latest balances/i,
    );
  });

  it("passes the full available range to the summary page instead of the selected date range", async () => {
    render(
      <ChartResizeContext.Provider
        value={{
          needResize: 0,
          setNeedResize: vi.fn() as React.Dispatch<React.SetStateAction<number>>,
        }}
      >
        <App />
      </ChartResizeContext.Provider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("summary-range")).toHaveTextContent(
        "2024-04-01T00:00:00.000Z|2024-04-04T00:00:00.000Z"
      );
    });
  });
  it("consumes an assistant date selection on startup", async () => {
    localStorage.setItem(DATE_RANGE_KEY, JSON.stringify({ from: "2024-04-01", to: "2024-04-04" }));
    render(
      <ChartResizeContext.Provider value={{ needResize: 0, setNeedResize: vi.fn() }}>
        <App />
      </ChartResizeContext.Provider>,
    );
    await waitFor(() => expect(screen.getByTestId("selected-range")).toHaveTextContent(
      `${new Date(2024, 3, 1).toISOString()}|${new Date(2024, 3, 4).toISOString()}`));
    expect(localStorage.getItem(DATE_RANGE_KEY)).toBeNull();
  });
});

describe("Summary live control", () => {
  it("keeps the Pro live control in the top bar and the range group in the Summary title row", async () => {
    vi.mocked(getLicenseIfIsPro).mockResolvedValue("pro");
    const { container } = render(
      <ChartResizeContext.Provider value={{ needResize: 0, setNeedResize: vi.fn() }}>
        <App />
      </ChartResizeContext.Provider>,
    );

    await screen.findByTestId("summary-range");
    await waitFor(() => expect(container.querySelector("#app-main-content > div")).toHaveAttribute("aria-busy", "false"));
    await waitFor(() => expect(container.querySelector(".t3-fidelity-topbar-summary .t3-fidelity-ranges")).toBeInTheDocument());
    expect(container.querySelector(".t3-fidelity-topbar-summary .t3-fidelity-live-control")).toBeNull();
    expect(container.querySelector("[data-page-actions] .t3-fidelity-topbar-summary")).toBeInTheDocument();
    expect(screen.getByTestId("desktop-topbar-left").querySelector("button[aria-label='Live total']")).toBeInTheDocument();
  });

  it("keeps the Pro live control in the top bar on the coin page", async () => {
    window.location.hash = "#/coins/BTC";
    vi.mocked(getLicenseIfIsPro).mockResolvedValue("pro");
    const { container } = render(
      <ChartResizeContext.Provider value={{ needResize: 0, setNeedResize: vi.fn() }}>
        <App />
      </ChartResizeContext.Provider>,
    );

    await waitFor(() => expect(container.querySelector("[data-page-actions] .t3-fidelity-topbar-coin")).toBeInTheDocument());
    expect(screen.getByTestId("desktop-topbar-left").querySelector("button")).toHaveAttribute("aria-label", "Live total");
    expect(container.querySelector(".t3-fidelity-topbar-coin button[aria-label='Live total']")).toBeNull();
  });
});
