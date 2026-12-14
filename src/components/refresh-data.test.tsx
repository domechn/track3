import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import RefreshData from "@/components/refresh-data";
import { refreshAllData } from "@/middlelayers/charts";
import { getConfiguration, updateAllCurrencyRates } from "@/middlelayers/configuration";
import { listPortfolioSources } from "@/middlelayers/data";
import { isProVersion } from "@/middlelayers/license";
import { getMemoryCacheInstance } from "@/middlelayers/datafetch/utils/cache";
import { I18nProvider, localeLocalStorageKey } from "@/i18n";
import { FullRefreshRequiredError } from "@/middlelayers/refresh-error";
import { processAlerts } from "@/middlelayers/alerts";
import { deliverAlerts } from "@/middlelayers/alert-notifications";
import { cancelInsightRefresh, refreshInsights } from "@/middlelayers/insights-service";
import axe from "axe-core";
import { refreshRetryScheduler } from "@/middlelayers/refresh-retry-scheduler";
import { writeStoredStatuses } from "@/middlelayers/ui-state/source-status-store";

// Hoist mock fn references so they're available inside vi.mock factories
const mockSetButtonLoading = vi.hoisted(() => vi.fn());
const mockSetProgress = vi.hoisted(() => vi.fn());
const mockToast = vi.hoisted(() => vi.fn());
const mockGetUsage = vi.hoisted(() => vi.fn());
const mockInvalidateUsageCache = vi.hoisted(() => vi.fn());

vi.mock("@/components/index/index", async () => {
  const { createContext } = await import("react");
  return {
    RefreshButtonLoadingContext: createContext({
      buttonLoading: false,
      setButtonLoading: mockSetButtonLoading,
      progress: 0,
      setProgress: mockSetProgress,
    }),
  };
});

vi.mock("@/middlelayers/charts", () => ({
  refreshAllData: vi.fn(),
}));

vi.mock("@/middlelayers/configuration", () => ({
  getConfiguration: vi.fn(),
  updateAllCurrencyRates: vi.fn(),
}));
vi.mock("@/middlelayers/data", () => ({ listPortfolioSources: vi.fn() }));
vi.mock("@/middlelayers/license", () => ({
  isProVersion: vi.fn(),
  invalidateUsageCache: mockInvalidateUsageCache,
  LicenseCenter: { getInstance: () => ({ getUsage: mockGetUsage }) },
}));

vi.mock("@/middlelayers/datafetch/utils/cache", () => ({
  getMemoryCacheInstance: vi.fn(),
}));

vi.mock("@/utils/app", () => ({
  trackEventWithClientID: vi.fn(),
}));

vi.mock("@/components/ui/use-toast", () => ({
  useToast: () => ({ toast: mockToast }),
}));
vi.mock("@/middlelayers/alerts", () => ({
  ALERT_SOURCE_STATUS_STORAGE_KEY: "track3-refresh-source-statuses",
  processAlerts: vi.fn(),
}));
vi.mock("@/middlelayers/alert-notifications", () => ({ deliverAlerts: vi.fn() }));
vi.mock("@/middlelayers/insights-service", () => ({
  cancelInsightRefresh: vi.fn(),
  refreshInsights: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  vi.mocked(updateAllCurrencyRates).mockResolvedValue(undefined as never);
  vi.mocked(getConfiguration).mockResolvedValue(undefined);
  vi.mocked(isProVersion).mockResolvedValue({ isPro: false });
  vi.mocked(listPortfolioSources).mockReturnValue([]);
  mockGetUsage.mockResolvedValue(undefined);
  vi.mocked(refreshAllData).mockResolvedValue({
    failedSources: [],
    requiresDataSourceAction: false,
    usedLastKnownData: false,
  } as never);
  vi.mocked(getMemoryCacheInstance).mockReturnValue({
    clearCache: vi.fn(),
  } as never);
  vi.mocked(processAlerts).mockResolvedValue([]);
  vi.mocked(deliverAlerts).mockResolvedValue();
  vi.mocked(refreshInsights).mockResolvedValue(true);
});

describe("RefreshData — currency rates refresh ordering", () => {
  it("dismisses a finished Overview panel when navigation changes the route", async () => {
    render(<div className="t3-overview-grid"><RefreshData loading={false} overviewFlow /></div>);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("alertdialog", { name: "Refresh finished" })).toBeVisible();
    act(() => window.dispatchEvent(new HashChangeEvent("hashchange")));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });
  it("opens the source progress panel for a manual refresh at 1440 px", async () => {
    const previousWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    vi.mocked(refreshAllData).mockReturnValueOnce(new Promise(() => {}));
    try {
      render(<div className="t3-overview-grid"><RefreshData loading={false} overviewFlow /></div>);
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      expect(await screen.findByRole("alertdialog", { name: "Refreshing sources" })).toBeVisible();
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: previousWidth });
    }
  });
  it("chooses the Overview progress flow from its route even before the grid mounts", async () => {
    const previousWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    vi.mocked(refreshAllData).mockReturnValueOnce(new Promise(() => {}));
    try {
      render(<RefreshData loading={false} overviewFlow />);
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      expect(await screen.findByRole("alertdialog", { name: "Refreshing sources" })).toBeVisible();
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: previousWidth });
    }
  });
  it("does not offer a retry for a quota-limited Overview source", async () => {
    vi.mocked(refreshAllData).mockResolvedValue({
      ...partialResult, sourceStatuses: [{ sourceId: "erc20:0", label: "Wallet", status: "failed", category: "quota" }],
    } as never);
    render(<div className="t3-overview-grid"><RefreshData loading={false} overviewFlow /></div>);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("alertdialog", { name: "Refresh finished" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Retry failed" })).not.toBeInTheDocument();
  });
  it("shows the real quota usage and a plan action for a quota-limited source", async () => {
    mockGetUsage.mockResolvedValue({
      enforced: true,
      usage: {
        erc20: { limit: 50, used: 50, remaining: 0, periodStart: "2026-10-01", periodEnd: "2026-11-01" },
        tron: { limit: 300, used: 8, remaining: 292, periodStart: "2026-10-01", periodEnd: "2026-11-01" },
      },
    });
    vi.mocked(refreshAllData).mockResolvedValue({
      ...partialResult, sourceStatuses: [
        { sourceId: "btc:0", label: "Cold wallet", status: "ok" },
        { sourceId: "erc20:0", label: "0x4f…a91c", status: "failed", category: "quota" },
      ],
    } as never);
    render(<div className="t3-overview-grid"><RefreshData loading={false} overviewFlow /></div>);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Refresh finished" });
    expect(dialog).toHaveTextContent("1 of 2 refreshed · 1 needs a plan change");
    expect(await within(dialog).findByText("Pro limit reached: 50 of 50 ERC20 refreshes used, resets 1 Nov")).toBeVisible();
    fireEvent.click(within(dialog).getByRole("button", { name: "Manage plan" }));
    expect(window.location.hash).toBe("#/settings/systemInfo");
    window.location.hash = "";
  });
  it("counts partial and stale sources in the finished Overview summary", async () => {
    vi.mocked(refreshAllData).mockResolvedValue({
      ...partialResult, sourceStatuses: [
        { sourceId: "btc:0", label: "BTC", status: "ok" },
        { sourceId: "cex:0", label: "OKX", status: "failed", category: "network" },
        { sourceId: "cex:1", label: "Binance", status: "stale", category: "network" },
        { sourceId: "erc20:0", label: "Wallet", status: "partial" },
      ],
    } as never);
    render(<div className="t3-overview-grid"><RefreshData loading={false} overviewFlow /></div>);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("alertdialog", { name: "Refresh finished" }))
      .toHaveTextContent("1 of 4 refreshed · 3 failed");
  });
  it("offers an explicit Close action after every source refreshes", async () => {
    render(<div className="t3-overview-grid"><RefreshData loading={false} overviewFlow /></div>);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Refresh finished" });
    expect(within(dialog).getByRole("button", { name: "Close" })).toBeVisible();
  });
  it("retries the failed Overview source from the finished panel", async () => {
    vi.mocked(refreshAllData).mockResolvedValue(partialResult as never);
    render(<div className="t3-overview-grid"><RefreshData loading={false} overviewFlow /></div>);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retry failed" }));
    await waitFor(() => expect(refreshAllData).toHaveBeenCalledTimes(2));
    expect(vi.mocked(refreshAllData).mock.calls[1][1]).toMatchObject({ retrySourceId: "btc:0" });
  });
  it("posts a styled success notice from a completed refresh", async () => {
    render(<RefreshData loading={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Refresh complete",
      tone: "success",
    })));
  });
  it("asks before consuming more Pro ERC20 refreshes than remain", async () => {
    vi.mocked(getConfiguration).mockResolvedValue({} as never);
    vi.mocked(isProVersion).mockResolvedValue({ isPro: true, license: "pro" });
    vi.mocked(listPortfolioSources).mockReturnValue([
      { sourceId: "erc20:0", label: "Wallet 1" },
      { sourceId: "erc20:1", label: "Wallet 2" },
    ]);
    mockGetUsage.mockResolvedValue({
      enforced: true,
      usage: {
        erc20: { limit: 300, used: 299, remaining: 1, periodStart: "2026-10-01", periodEnd: "2026-11-01" },
        tron: { limit: 300, used: 0, remaining: 300, periodStart: "2026-10-01", periodEnd: "2026-11-01" },
      },
    });
    render(<RefreshData loading={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("alertdialog", { name: "Refresh limit" })).toHaveTextContent("ERC20 wallet refreshes needed: 2; remaining: 1");
    expect(refreshAllData).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Continue refresh" }));
    await waitFor(() => expect(refreshAllData).toHaveBeenCalledOnce());
  });

  it("starts a Pro refresh without a usage request when no metered wallet is configured", async () => {
    vi.mocked(getConfiguration).mockResolvedValue({} as never);
    vi.mocked(isProVersion).mockResolvedValue({ isPro: true, license: "pro" });
    vi.mocked(listPortfolioSources).mockReturnValue([{ sourceId: "btc:0", label: "Bitcoin" }]);
    render(<RefreshData loading={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(refreshAllData).toHaveBeenCalledOnce());
    expect(mockGetUsage).not.toHaveBeenCalled();
  });
  it("shows preflight progress and starts only one refresh for two clicks during usage lookup", async () => {
    vi.mocked(getConfiguration).mockResolvedValue({} as never);
    vi.mocked(isProVersion).mockResolvedValue({ isPro: true, license: "pro" });
    vi.mocked(listPortfolioSources).mockReturnValue([{ sourceId: "erc20:0", label: "Wallet" }]);
    let finishUsage: ((value: undefined) => void) | undefined;
    mockGetUsage.mockImplementation(() => new Promise((resolve) => { finishUsage = resolve; }));
    render(<RefreshData loading={false} />);
    const button = screen.getByRole("button", { name: "Refresh" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Refreshing portfolio");
    await waitFor(() => expect(finishUsage).toBeDefined());
    await act(async () => { finishUsage?.(undefined); });
    await waitFor(() => expect(refreshAllData).toHaveBeenCalledOnce());
  });
  it("refreshes when the usage lookup rejects", async () => {
    vi.mocked(getConfiguration).mockResolvedValue({} as never);
    vi.mocked(isProVersion).mockResolvedValue({ isPro: true, license: "pro" });
    vi.mocked(listPortfolioSources).mockReturnValue([{ sourceId: "erc20:0", label: "Wallet" }]);
    mockGetUsage.mockRejectedValue(new Error("offline"));
    render(<RefreshData loading={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(refreshAllData).toHaveBeenCalledOnce());
    expect(screen.queryByRole("alertdialog", { name: "Refresh limit" })).not.toBeInTheDocument();
    await waitFor(() => expect(mockInvalidateUsageCache).toHaveBeenCalledOnce());
  });
  it("hides retry controls when every failed source has exhausted its quota", async () => {
    vi.mocked(refreshAllData).mockResolvedValue({
      ...partialResult, sourceStatuses: [{ sourceId: "erc20:0", label: "Wallet", status: "failed", category: "quota" }],
    } as never);
    render(<RefreshData loading={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Source status" });
    expect(dialog).toHaveTextContent("Monthly refresh limit reached");
    expect(screen.queryByRole("button", { name: "Retry Wallet" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry all failed" })).not.toBeInTheDocument();
    const quotaToast = mockToast.mock.lastCall?.[0];
    expect(quotaToast.title).toBe("Pro refresh limit reached");
    expect(quotaToast.description).toContain("Wallet");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    render(<div>{quotaToast.action}</div>);
    fireEvent.click(screen.getByRole("button", { name: "See usage" }));
    expect(window.location.hash).toBe("#/settings/systemInfo");
    window.location.hash = "";
  });
  it("offers Retry and Details on a failed source toast", async () => {
    vi.mocked(refreshAllData).mockResolvedValue(partialResult as never);
    render(<RefreshData loading={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({
      title: "BTC wallet 1 refresh failed",
    })));
    const failedToast = mockToast.mock.lastCall?.[0];
    const notice = within(render(<div>{failedToast.action}</div>).container);
    expect(notice.getByRole("button", { name: "Retry" })).toBeVisible();
    expect(notice.getByRole("button", { name: /^Details$/ })).toBeVisible();
    fireEvent.click(notice.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(refreshAllData).toHaveBeenCalledTimes(2));
    expect(vi.mocked(refreshAllData).mock.calls[1][1]).toMatchObject({
      retrySourceId: "btc:0",
      previousSourceStatuses: [{ sourceId: "btc:0", status: "stale" }],
    });
  });
  it("announces an active refresh to assistive technology", () => {
    render(<RefreshData loading={true} />);
    expect(screen.getByRole("status")).toHaveTextContent("Refreshing portfolio");
  });

  it("starts insights after refresh without waiting for insight generation", async () => {
    let finish: () => void = () => {};
    vi.mocked(refreshInsights).mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(true); }));
    const afterRefresh = vi.fn();
    const user = userEvent.setup();
    render(<RefreshData loading={false} afterRefresh={afterRefresh} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(refreshInsights).toHaveBeenCalledOnce());
    expect(cancelInsightRefresh).toHaveBeenCalledOnce();
    expect(afterRefresh).toHaveBeenCalledWith(true);
    finish();
  });
  it("evaluates alerts after a persisted refresh using source freshness", async () => {
    const statuses = [{ sourceId: "btc:0", label: "BTC wallet 1", status: "stale" as const }];
    vi.mocked(refreshAllData).mockResolvedValue({
      failedSources: [], requiresDataSourceAction: false, usedLastKnownData: true,
      persisted: true, sourceResults: [], sourceStatuses: statuses,
    });
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(processAlerts).toHaveBeenCalledWith([], statuses));
    await waitFor(() => expect(deliverAlerts).toHaveBeenCalledTimes(1));
  });

  it("finishes the refresh before a slow alert evaluation completes", async () => {
    let finishAlerts: (value: []) => void = () => {};
    vi.mocked(processAlerts).mockImplementationOnce(() => new Promise((resolve) => { finishAlerts = resolve; }));
    const afterRefresh = vi.fn();
    const user = userEvent.setup();
    render(<RefreshData loading={false} afterRefresh={afterRefresh} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(processAlerts).toHaveBeenCalledOnce());
    expect(mockSetButtonLoading).toHaveBeenLastCalledWith(false);
    expect(afterRefresh).toHaveBeenCalledWith(true);
    finishAlerts([]);
  });

  it("does not evaluate alerts when no snapshot was persisted", async () => {
    vi.mocked(refreshAllData).mockResolvedValue({
      failedSources: [], requiresDataSourceAction: true, usedLastKnownData: false, persisted: false,
    });
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(refreshAllData).toHaveBeenCalledOnce());
    expect(processAlerts).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({
      description: "All sources failed. The saved snapshot is unchanged.",
    }));
  });
  it("calls updateAllCurrencyRates before refreshAllData on button click", async () => {
    const callOrder: string[] = [];
    vi.mocked(updateAllCurrencyRates).mockImplementation(async () => {
      callOrder.push("updateAllCurrencyRates");
      return undefined as never;
    });
    vi.mocked(refreshAllData).mockImplementation(async () => {
      callOrder.push("refreshAllData");
      return {
        failedSources: [],
        requiresDataSourceAction: false,
        usedLastKnownData: false,
      } as never;
    });

    const user = userEvent.setup();
    render(<RefreshData loading={false} />);

    await user.click(screen.getByRole("button"));

    await waitFor(() => {
      expect(callOrder).toEqual(["updateAllCurrencyRates", "refreshAllData"]);
    });
  });

  it("still calls refreshAllData when updateAllCurrencyRates rejects", async () => {
    vi.mocked(updateAllCurrencyRates).mockRejectedValue(
      new Error("network error"),
    );

    const user = userEvent.setup();
    render(<RefreshData loading={false} />);

    await user.click(screen.getByRole("button"));

    await waitFor(() => {
      expect(refreshAllData).toHaveBeenCalledTimes(1);
    });
  });

  it("invokes afterRefresh(true) when the full refresh sequence succeeds", async () => {
    const afterRefresh = vi.fn();
    const user = userEvent.setup();
    render(<RefreshData loading={false} afterRefresh={afterRefresh} />);

    await user.click(screen.getByRole("button"));

    await waitFor(() => {
      expect(afterRefresh).toHaveBeenCalledWith(true);
    });
  });

  const failedSource = {
    sourceId: "btc:0", label: "BTC wallet 1", walletIdentities: ["wallet-a"],
    status: "stale" as const, coins: [], category: "network" as const,
  };
  const partialResult = {
    failedSources: [{ sourceId: "btc:0", analyzerName: "BTC wallet 1", walletIdentities: ["wallet-a"], error: "network", category: "network" }],
    sourceResults: [failedSource],
    sourceStatuses: [{ sourceId: "btc:0", label: "BTC wallet 1", status: "stale", category: "network" }],
    requiresDataSourceAction: false, usedLastKnownData: true, persisted: true,
    snapshotId: "previous",
    snapshotKey: "snapshot-key",
  };
  it("shows the saved last-known choice once for each manual partial refresh", async () => {
    vi.mocked(refreshAllData).mockResolvedValue(partialResult as never);
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("button", { name: "Use last known values" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Use last known values" }));
    expect(screen.queryByRole("button", { name: "Use last known values" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Source status" }));
    expect(screen.queryByRole("button", { name: "Use last known values" })).not.toBeInTheDocument();
  });

  it("shows the scheduled time and automatically retries only the failed source", async () => {
    vi.mocked(refreshAllData).mockResolvedValue(partialResult as never);
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Source status" });
    await waitFor(() => expect(dialog).toHaveTextContent("Next automatic try at"));
    expect(refreshRetryScheduler.status().nextBySource["btc:0"]).toBeDefined();
    vi.useFakeTimers();
    try {
      refreshRetryScheduler.poke();
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(refreshAllData).toHaveBeenCalledTimes(2);
      expect(vi.mocked(refreshAllData).mock.calls[1][1]).toMatchObject({ retrySourceId: "btc:0" });
      expect(screen.getByRole("button", { name: "Use last known values" })).toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });

  it("keeps a closed source dialog closed and skips routine toasts on automatic retry", async () => {
    vi.mocked(refreshAllData).mockResolvedValue(partialResult as never);
    render(<RefreshData loading={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await screen.findByRole("alertdialog", { name: "Source status" });
    await waitFor(() => expect(refreshRetryScheduler.status().nextBySource["btc:0"]).toBeDefined());
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog", { name: "Source status" })).toBeNull());
    mockToast.mockClear();
    vi.useFakeTimers();
    try {
      refreshRetryScheduler.poke();
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(refreshAllData).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("alertdialog", { name: "Source status" })).toBeNull();
      expect(mockToast).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("retains retry inputs when the refresh control remounts before the scheduled attempt", async () => {
    vi.mocked(refreshAllData).mockResolvedValue(partialResult as never);
    const view = render(<RefreshData loading={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(refreshRetryScheduler.status().nextBySource["btc:0"]).toBeDefined());
    view.unmount();
    render(<RefreshData loading={false} />);
    vi.useFakeTimers();
    try {
      refreshRetryScheduler.poke();
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(refreshAllData).toHaveBeenCalledTimes(2);
      expect(vi.mocked(refreshAllData).mock.calls[1][1]).toMatchObject({ retrySourceId: "btc:0" });
    } finally { vi.useRealTimers(); }
  });

  it("shows a stale source and its reason after saving a partial refresh", async () => {
    vi.mocked(refreshAllData).mockResolvedValue(partialResult as never);
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("alertdialog", { name: "Source status" })).toBeTruthy();
    expect(screen.getByText("BTC wallet 1")).toBeTruthy();
    expect(screen.getByText(/Network or timeout/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry BTC wallet 1" })).toBeTruthy();
  });

  it("shows the Pro service reason and approved detail with retry actions", async () => {
    vi.mocked(refreshAllData).mockResolvedValue({
      ...partialResult,
      sourceStatuses: [
        { sourceId: "erc20:0", label: "ERC20 wallet 1", status: "stale", category: "service",
          detail: "ERC20 balance provider is not configured" },
        { sourceId: "trc20:0", label: "TRC20 wallet 1", status: "failed", category: "service",
          detail: "No duneApiKey or defiApiKey or debankApiKey" },
      ],
      sourceResults: [
        { ...failedSource, sourceId: "erc20:0", label: "ERC20 wallet 1", category: "service" },
        { ...failedSource, sourceId: "trc20:0", label: "TRC20 wallet 1", category: "service" },
      ],
    } as never);
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Source status" });
    expect(dialog).toHaveTextContent("Pro service error");
    expect(dialog).not.toHaveTextContent("No duneApiKey or defiApiKey or debankApiKey");
    expect(screen.getByRole("button", { name: "Retry ERC20 wallet 1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry all failed" })).toBeInTheDocument();
    await user.click(screen.getByText("Details"));
    expect(dialog).toHaveTextContent("The Pro service has no data provider configured");
  });

  it("retries one failed source and updates its status", async () => {
    vi.mocked(refreshAllData)
      .mockResolvedValueOnce(partialResult as never)
      .mockResolvedValueOnce({ ...partialResult, failedSources: [], sourceStatuses: [{ sourceId: "btc:0", label: "BTC wallet 1", status: "ok" }], persisted: true, usedLastKnownData: false } as never);
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await user.click(await screen.findByRole("button", { name: "Retry BTC wallet 1" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await user.click(screen.getByRole("button", { name: "Source status" }));
    expect(screen.getByText("OK")).toBeTruthy();
    expect(refreshAllData).toHaveBeenLastCalledWith(
      expect.any(Function),
      {
        retrySourceId: "btc:0",
        previousSourceResults: [failedSource],
        previousSourceStatuses: partialResult.sourceStatuses,
        previousSnapshotId: "previous",
        previousSnapshotKey: "snapshot-key",
      },
      expect.any(Object), expect.any(Function),
    );
  });

  it("offers a full manual refresh when source retries must stop", async () => {
    vi.mocked(refreshAllData).mockResolvedValueOnce(partialResult as never)
      .mockRejectedValueOnce(new FullRefreshRequiredError("Source changed"));
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await user.click(await screen.findByRole("button", { name: "Retry BTC wallet 1" }));
    expect(await screen.findByRole("button", { name: "Run full refresh" })).toBeVisible();
  });

  it("reports the refresh and automatic retry states as data attributes", async () => {
    let finish!: (result: never) => void;
    vi.mocked(refreshAllData).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    refreshRetryScheduler.manualStart(); // earlier tests leave their schedule in the shared scheduler
    render(<RefreshData loading={false} />);
    const button = screen.getByRole("button", { name: "Refresh" });
    expect(button).toHaveAttribute("data-state", "idle");
    expect(screen.getByRole("status")).toHaveAttribute("data-retry-state", "idle");
    fireEvent.click(button);
    await waitFor(() => expect(refreshAllData).toHaveBeenCalledTimes(1));
    expect(button).toHaveAttribute("data-state", "running");
    await act(async () => { finish(partialResult as never); });
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh", hidden: true })).toHaveAttribute("data-state", "idle"));
    expect(screen.getByRole("status", { hidden: true })).toHaveAttribute("data-retry-state", "waiting");
    act(() => refreshRetryScheduler.stop());
    expect(screen.getByRole("status", { hidden: true })).toHaveAttribute("data-retry-state", "stopped");
  });

  it("keeps the single-source retry after an ordinary refresh error", async () => {
    vi.mocked(refreshAllData).mockResolvedValueOnce(partialResult as never)
      .mockRejectedValueOnce(new Error("socket closed"))
      .mockResolvedValueOnce(partialResult as never);
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await user.click(await screen.findByRole("button", { name: "Retry BTC wallet 1" }));
    await waitFor(() => expect(mockInvalidateUsageCache).toHaveBeenCalledTimes(2));
    await user.click(screen.getByRole("button", { name: "Retry BTC wallet 1" }));
    await waitFor(() => expect(refreshAllData).toHaveBeenCalledTimes(3));
    expect(vi.mocked(refreshAllData).mock.calls[2][1]).toMatchObject({ retrySourceId: "btc:0" });
  });

  it("turns every retry into a full refresh once a source retry must stop", async () => {
    vi.mocked(refreshAllData).mockResolvedValueOnce(partialResult as never)
      .mockRejectedValueOnce(new FullRefreshRequiredError("Source changed"))
      .mockResolvedValue(partialResult as never);
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await user.click(await screen.findByRole("button", { name: "Retry BTC wallet 1" }));
    await waitFor(() => expect(mockInvalidateUsageCache).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: "Run full refresh" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Retry BTC wallet 1" })).toBeNull();
    const firstToast = mockToast.mock.calls.map(([notice]) => notice).find((notice) => notice.action);
    fireEvent.click(within(render(<div>{firstToast.action}</div>).container).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(refreshAllData).toHaveBeenCalledTimes(3));
    expect(vi.mocked(refreshAllData).mock.calls[2][1]).not.toHaveProperty("retrySourceId");
    expect(await screen.findByRole("button", { name: "Retry BTC wallet 1" })).toBeVisible();
  });

  it("runs a full refresh from the Overview panel once a source retry must stop", async () => {
    vi.mocked(refreshAllData).mockResolvedValueOnce(partialResult as never)
      .mockRejectedValueOnce(new FullRefreshRequiredError("Source changed"))
      .mockResolvedValue(partialResult as never);
    render(<div className="t3-overview-grid"><RefreshData loading={false} overviewFlow /></div>);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retry failed" }));
    await waitFor(() => expect(mockInvalidateUsageCache).toHaveBeenCalledTimes(2));
    fireEvent.click(await screen.findByRole("button", { name: "Retry failed" }));
    await waitFor(() => expect(refreshAllData).toHaveBeenCalledTimes(3));
    expect(vi.mocked(refreshAllData).mock.calls[2][1]).not.toHaveProperty("retrySourceId");
  });

  it("checks the quota of every source when a source retry falls back to a full refresh", async () => {
    vi.mocked(refreshAllData).mockResolvedValueOnce(partialResult as never)
      .mockRejectedValueOnce(new FullRefreshRequiredError("Source changed"));
    render(<div className="t3-overview-grid"><RefreshData loading={false} overviewFlow /></div>);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retry failed" }));
    await waitFor(() => expect(mockInvalidateUsageCache).toHaveBeenCalledTimes(2));
    vi.mocked(getConfiguration).mockResolvedValue({} as never);
    vi.mocked(isProVersion).mockResolvedValue({ isPro: true, license: "pro" });
    vi.mocked(listPortfolioSources).mockReturnValue([
      { sourceId: "btc:0", label: "BTC wallet 1" }, { sourceId: "trc20:0", label: "TRON wallet" }]);
    mockGetUsage.mockResolvedValue({
      enforced: true,
      usage: {
        erc20: { limit: 300, used: 0, remaining: 300, periodStart: "2026-10-01", periodEnd: "2026-11-01" },
        tron: { limit: 300, used: 300, remaining: 0, periodStart: "2026-10-01", periodEnd: "2026-11-01" },
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Retry failed" }));
    expect(await screen.findByRole("alertdialog", { name: "Refresh limit" })).toBeVisible();
    expect(refreshAllData).toHaveBeenCalledTimes(2);
  });

  it("keeps a failed status visible when a single-source retry fails", async () => {
    vi.mocked(refreshAllData)
      .mockResolvedValueOnce(partialResult as never)
      .mockResolvedValueOnce({ ...partialResult, persisted: false } as never);
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await user.click(await screen.findByRole("button", { name: "Retry BTC wallet 1" }));
    await waitFor(() => expect(refreshAllData).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: "Retry BTC wallet 1" })).toBeTruthy();
  });

  it("names only the retried source when its retry fails", async () => {
    const sourceStatuses = [
      { sourceId: "btc:0", label: "Cold vault", status: "stale" as const, category: "network" as const },
      { sourceId: "cex:0", label: "Main", kind: "exchange" as const, provider: "OKX", hint: "#1", status: "failed" as const, category: "network" as const },
    ];
    const result = {
      ...partialResult,
      sourceStatuses,
      sourceResults: [
        { ...failedSource, label: "Cold vault" },
        { sourceId: "cex:0", label: "Main", walletIdentities: ["exchange-a"], status: "stale", coins: [] },
      ],
      persisted: false,
    };
    vi.mocked(refreshAllData).mockResolvedValueOnce(result as never).mockResolvedValueOnce(result as never);
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await user.click(await screen.findByRole("button", { name: "Retry Cold vault" }));
    await waitFor(() => expect(mockToast).toHaveBeenLastCalledWith(expect.objectContaining({
      description: "Source retry failed: Cold vault. The saved snapshot is unchanged.",
    })));
  });

  it("warns that totals are incomplete when every source has no history", async () => {
    vi.mocked(refreshAllData).mockResolvedValue({
      ...partialResult, usedLastKnownData: false,
      sourceStatuses: [{ sourceId: "btc:0", label: "BTC wallet 1", status: "failed", category: "network" }],
      persisted: false, requiresDataSourceAction: true,
    } as never);
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText(/Failed sources \(1 of 1\): BTC wallet 1/)).toBeTruthy();
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({
      description: "All sources failed: BTC wallet 1. The saved snapshot is unchanged.",
    }));
  });

  it("keeps the status dialog closed after an all-successful refresh", async () => {
    vi.mocked(refreshAllData).mockResolvedValue({
      failedSources: [], requiresDataSourceAction: false, usedLastKnownData: false,
      sourceStatuses: [{ sourceId: "btc:0", label: "BTC wallet 1", status: "ok" }],
      persisted: true,
    } as never);
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("button", { name: "Source status" })).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("shows the safe missing configuration guidance", async () => {
    vi.mocked(refreshAllData).mockRejectedValue(new Error("no configuration found,\n please add configuration first"));
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({
      description: "No configuration found. Add a data source in Settings first.",
    })));
  });

  it("does not render an upstream error containing a secret", async () => {
    vi.mocked(refreshAllData).mockResolvedValue({
      ...partialResult,
      failedSources: [{ ...partialResult.failedSources[0], error: "401 secret-token" }],
      sourceStatuses: [{ sourceId: "btc:0", label: "BTC wallet 1", status: "stale", category: "auth" }],
    } as never);
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await screen.findByText(/Authentication or invalid key/);
    expect(document.body.textContent).not.toContain("secret-token");
  });

  it("translates wallet source labels in Chinese", async () => {
    localStorage.setItem(localeLocalStorageKey, "zh");
    vi.mocked(refreshAllData).mockResolvedValue(partialResult as never);
    const user = userEvent.setup();
    render(<I18nProvider><RefreshData loading={false} /></I18nProvider>);

    await user.click(screen.getByRole("button", { name: "刷新" }));
    expect(await screen.findByText("BTC 钱包 1")).toBeTruthy();
  });

  it("shows a wallet alias in the status dialog and retry button", async () => {
    vi.mocked(refreshAllData).mockResolvedValue({
      ...partialResult,
      sourceStatuses: [{ sourceId: "btc:0", label: "Cold vault", status: "stale", category: "network" }],
    } as never);
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText("Cold vault")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry Cold vault" })).toBeTruthy();
    expect(localStorage.getItem("track3-refresh-source-statuses")).toContain("Cold vault");
  });

  it("distinguishes four Main sources, sorts failures first, and retries all failed", async () => {
    const localLastSuccess = new Date(2026, 9, 17, 12, 30).toISOString();
    const sourceStatuses = [
      { sourceId: "cex:0", label: "Main", kind: "exchange", provider: "Binance", hint: "ab12…9xyz", status: "ok" },
      { sourceId: "cex:1", label: "Main", kind: "exchange", provider: "OKX", hint: "#1", status: "failed", category: "network" },
      { sourceId: "btc:0", label: "Main", kind: "wallet", provider: "BTC", hint: "bc1q12…abcd", status: "stale", category: "auth", lastSuccessAt: localLastSuccess },
      { sourceId: "cex:2", label: "Main", kind: "exchange", provider: "Binance", hint: "#2", status: "failed", category: "network" },
    ] as const;
    vi.mocked(refreshAllData).mockResolvedValue({
      ...partialResult, sourceStatuses, sourceResults: sourceStatuses.map((source) => ({
        sourceId: source.sourceId, label: source.label, kind: source.kind, provider: source.provider,
        hint: source.hint, walletIdentities: [source.sourceId], status: source.status === "ok" ? "ok" : "stale", coins: [],
      })),
    } as never);
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Source status" });
    expect(dialog).toHaveTextContent("Failed sources (2 of 4)");
    const rows = Array.from(dialog.querySelectorAll("[data-source-status-row]"));
    expect(rows).toHaveLength(4);
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "Main (OKX · #1)", "Main (Binance · #2)", "Main (BTC · bc1q12…abcd)", "Main (Binance · ab12…9xyz)",
    ]);
    expect(dialog).toHaveTextContent("Binance · API key ab12…9xyz");
    expect(localStorage.getItem("track3-refresh-source-statuses")).toContain("ab12…9xyz");
    expect(localStorage.getItem("track3-refresh-source-statuses")).not.toContain("API key");
    expect(localStorage.getItem("track3-refresh-source-statuses")).not.toContain("ab12-secret-9xyz");
    expect(screen.getByRole("button", { name: "Retry Main (OKX · #1)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry Main (OKX · #1)" })).toHaveTextContent(/^Retry$/);
    expect(screen.getByRole("button", { name: "Retry all failed" })).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Last data 2026-10-17 12:30");
    expect((await axe.run(dialog, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Retry all failed" }));
    await waitFor(() => expect(refreshAllData).toHaveBeenCalledTimes(2));
    expect(vi.mocked(refreshAllData).mock.calls[1][1]).toEqual({
      previousSourceStatuses: sourceStatuses,
    });
  });

  it("shows partial endpoints and a retry beside failed and current sources", async () => {
    vi.mocked(refreshAllData).mockResolvedValue({
      ...partialResult, failedSources: [], usedLastKnownData: false,
      sourceResults: [
        { sourceId: "cex:0", label: "Gate.io", walletIdentities: ["gate-key"], status: "partial",
          partial: { category: "network", endpoints: ["Earn", "Staking"], lowerThanPrevious: true }, coins: [] },
      ],
      sourceStatuses: [
        { sourceId: "cex:0", label: "Gate.io", kind: "exchange", provider: "Gate",
          status: "partial", partial: { category: "network", endpoints: ["Earn", "Staking"], lowerThanPrevious: true } },
        { sourceId: "cex:1", label: "Coinbase", kind: "exchange", provider: "Coinbase", status: "failed", category: "auth" },
        { sourceId: "btc:0", label: "BTC wallet 1", status: "ok" },
      ],
    } as never);
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Source status" });
    expect(dialog).toHaveTextContent("1 failed, 1 partial");
    const partialRow = screen.getByRole("group", { name: "Gate.io (Gate)" });
    expect(partialRow).toHaveTextContent("Partial");
    expect(partialRow).toHaveTextContent("Earn and Staking could not be read this time");
    expect(partialRow).toHaveTextContent("totals may be lower than usual");
    expect(screen.getByRole("button", { name: "Retry Gate.io (Gate)" })).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Coinbase");
    expect(dialog).toHaveTextContent("OK");
    expect(JSON.parse(localStorage.getItem("track3-refresh-source-statuses") ?? "[]")[0].status).toBe("partial");
  });

  it("shows an omitted exchange debt as an incomplete source in the status dialog", async () => {
    writeStoredStatuses([
      { sourceId: "cex:0", label: "OKX", kind: "exchange", provider: "OKX",
        status: "partial", partial: { category: "other", endpoints: ["Some assets"] } },
    ]);
    render(<RefreshData loading={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Source status" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("OKX");
    expect(dialog).toHaveTextContent("Some assets could not be read this time");
  });

  it("shows a quiet warning and one toast for a partial-only refresh without opening the dialog", async () => {
    vi.mocked(refreshAllData).mockResolvedValue({
      ...partialResult, failedSources: [], usedLastKnownData: false,
      sourceStatuses: [{ sourceId: "cex:0", label: "Coinbase", status: "partial",
        partial: { category: "auth", endpoints: ["Some assets", "Portfolio FUTURES"] } }],
    } as never);
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    const indicator = await screen.findByRole("button", { name: "Source status" });
    expect(indicator).toHaveAttribute("data-tone", "warn");
    expect(indicator.querySelectorAll("svg")).toHaveLength(1);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(mockToast).toHaveBeenCalledTimes(1);
    expect(mockToast.mock.calls[0][0].description).toContain("Partial sources: Coinbase");
    await user.click(indicator);
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("Some assets and Some products could not be read this time");
    expect(dialog).not.toHaveTextContent("refresh.endpoint.");
  });

  it("translates API key and safe error details for Chinese source rows", async () => {
    localStorage.setItem(localeLocalStorageKey, "zh");
    localStorage.setItem("track3-refresh-source-statuses", JSON.stringify([
      { sourceId: "cex:0", label: "Main", kind: "exchange", provider: "Binance",
        hint: "ab12…9xyz", status: "failed", detail: "Source timed out" },
      { sourceId: "cex:1", label: "Second", kind: "exchange", provider: "OKX",
        hint: "#1", status: "failed", detail: "Unsupported exchange" },
      { sourceId: "btc:0", label: "Wallet", kind: "wallet", provider: "BTC",
        hint: "#1", status: "stale", detail: "Invalid source holdings" },
    ]));
    const user = userEvent.setup();
    render(<I18nProvider><RefreshData loading={false} /></I18nProvider>);
    await user.click(screen.getByRole("button", { name: "数据源状态" }));
    const dialog = screen.getByRole("alertdialog", { name: "数据源状态" });
    expect(dialog).toHaveTextContent("Binance · API 密钥 ab12…9xyz");
    expect(dialog).toHaveTextContent("数据源超时");
    expect(dialog).toHaveTextContent("不支持的交易所");
    expect(dialog).toHaveTextContent("数据源持仓无效");
    expect(dialog).not.toHaveTextContent("API key");
    expect(dialog.querySelectorAll("[data-source-status-row] svg").length).toBeGreaterThanOrEqual(6);
  });

  it("shows actionable IBKR token expiry and rate limit details", async () => {
    writeStoredStatuses([
      { sourceId: "stock:0", label: "IBKR 1", kind: "broker", provider: "IBKR",
        status: "stale", category: "auth", detail: "IBKR token expired" },
      { sourceId: "stock:1", label: "IBKR 2", kind: "broker", provider: "IBKR",
        status: "stale", category: "rateLimit", detail: "IBKR rate limited" },
    ]);
    render(<RefreshData loading={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Source status" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Needs attention: token expired");
    expect(dialog).toHaveTextContent("Client Portal");
    expect(dialog).toHaveTextContent("rate limiting, try again in a minute");
    expect(dialog).not.toHaveTextContent("refresh.detail.");
  });

  it("shows the short IBKR access denied guidance without an HTML page", async () => {
    writeStoredStatuses([
      { sourceId: "stock:0", label: "IBKR", kind: "broker", provider: "IBKR",
        status: "stale", category: "network", detail: "IBKR access denied" },
    ]);
    render(<RefreshData loading={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Source status" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("IBKR refused the request (403 Access Denied). Your IP or network may be blocked or rate limited. Try another network or wait a while.");
    expect(dialog).not.toHaveTextContent("<html>");
    expect(dialog).not.toHaveTextContent("refresh.detail.");
  });

  it("shows IBKR missing cash and excluded categories in a partial source", async () => {
    writeStoredStatuses([
      { sourceId: "stock:0", label: "IBKR 1", kind: "broker", provider: "IBKR",
        status: "partial", partial: { category: "other",
          endpoints: ["IBKR cash", "IBKR positions: OPT x2, BOND x1"] } },
    ]);
    render(<RefreshData loading={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Source status" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("IBKR cash not included: enable Account Information or Currency Breakout");
    expect(dialog).toHaveTextContent("IBKR: 3 positions not included (OPT x2, BOND x1)");
    expect(dialog).not.toHaveTextContent("refresh.endpoint.");
  });

  it("carries the last successful time into a full refresh that fails without saved holdings", async () => {
    localStorage.setItem("track3-refresh-source-statuses", JSON.stringify([
      { sourceId: "cex:0", label: "Main", kind: "exchange", provider: "Binance", hint: "#1",
        status: "ok", lastSuccessAt: "2026-10-17T12:30:00Z" },
    ]));
    vi.mocked(refreshAllData).mockResolvedValue({
      ...partialResult, sourceStatuses: [
        { sourceId: "cex:0", label: "Main", kind: "exchange", provider: "Binance", hint: "#1", status: "failed",
          lastSuccessAt: "2026-10-17T12:30:00Z" },
      ],
    } as never);
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(vi.mocked(refreshAllData).mock.calls[0][1]).toEqual({
      previousSourceStatuses: [{
        sourceId: "cex:0", label: "Main", kind: "exchange", provider: "Binance", hint: "#1",
        status: "ok", lastSuccessAt: "2026-10-17T12:30:00Z",
      }],
    });
  });

  it("ignores malformed saved source statuses", () => {
    localStorage.setItem("track3-refresh-source-statuses", "[null]");
    render(<RefreshData loading={false} />);
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Source status" })).toBeNull();
  });

  it("restores a failed source indicator from saved statuses", () => {
    localStorage.setItem("track3-refresh-source-statuses", JSON.stringify([
      { sourceId: "btc:0", label: "Private wallet", status: "failed", category: "network" },
    ]));
    render(<RefreshData loading={false} />);
    expect(screen.getByRole("button", { name: "Source status" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Source status" }));
    expect(screen.getByText("Private wallet")).toBeInTheDocument();
  });

  it("offers a full retry of failed sources after restarting", async () => {
    const statuses = [{ sourceId: "btc:0", label: "Private wallet", status: "failed" as const, category: "network" as const }];
    localStorage.setItem("track3-refresh-source-statuses", JSON.stringify(statuses));
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Source status" }));
    await user.click(screen.getByRole("button", { name: "Retry all failed" }));
    await waitFor(() => expect(refreshAllData).toHaveBeenCalledWith(
      expect.any(Function), { previousSourceStatuses: statuses }, expect.any(Object), expect.any(Function),
    ));
  });

  it("redacts credential-like text from persisted source labels", async () => {
    vi.mocked(refreshAllData).mockResolvedValue({
      ...partialResult,
      sourceStatuses: [{ sourceId: "btc:0", label: "Wallet sk-abcdefghijklmnop1234567890", status: "stale", category: "network" }],
    } as never);
    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(localStorage.getItem("track3-refresh-source-statuses")).not.toContain("sk-abcdefghijklmnop1234567890");
  });

  it("cleans a credential in an older saved source label on load", () => {
    localStorage.setItem("track3-refresh-source-statuses", JSON.stringify([
      { sourceId: "btc:0", label: "Wallet sk-abcdefghijklmnop1234567890", status: "stale", category: "network", error: "upstream detail" },
    ]));
    render(<RefreshData loading={false} />);
    expect(screen.getByRole("button", { name: "Source status" })).toBeInTheDocument();
    expect(localStorage.getItem("track3-refresh-source-statuses")).not.toContain("sk-abcdefghijklmnop1234567890");
    expect(localStorage.getItem("track3-refresh-source-statuses")).not.toContain("upstream detail");
  });

  it("passes automatic retries into one refresh operation call", async () => {
    vi.useFakeTimers();
    try {
      let persistenceAttempts = 0;
      vi.mocked(refreshAllData).mockImplementation(
        async (_addProgress, _options, _operation, retry) => {
          await retry!(async () => {
            persistenceAttempts += 1;
            if (persistenceAttempts === 1) {
              throw new Error("temporary failure");
            }
          });
          return {
            failedSources: [],
            requiresDataSourceAction: false,
            usedLastKnownData: false,
          } as never;
        },
      );

      render(<RefreshData loading={false} />);

      act(() => {
        screen.getByRole("button", { name: "Refresh" }).click();
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(refreshAllData).toHaveBeenCalledTimes(1);
      expect(persistenceAttempts).toBe(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });

      expect(refreshAllData).toHaveBeenCalledTimes(1);
      expect(persistenceAttempts).toBe(2);
      expect(refreshAllData).toHaveBeenCalledWith(
        expect.any(Function),
        {},
        {
          operationUuid: expect.stringMatching(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
          ),
        },
        expect.any(Function),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retry when the source requires a full refresh", async () => {
    vi.useFakeTimers();
    try {
    let attempts = 0;
    vi.mocked(refreshAllData).mockImplementation(async (_progress, _options, _operation, retry) => {
      await retry!(async () => {
        attempts += 1;
        throw new FullRefreshRequiredError("Source no longer exists. Run a full refresh.");
      });
      throw new Error("unreachable");
    });
    render(<RefreshData loading={false} />);
    act(() => { screen.getByRole("button", { name: "Refresh" }).click(); });
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(9_000); });
    expect(attempts).toBe(1);
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({
      description: "Portfolio changed. Run a full refresh before retrying this source.",
    }));
    } finally { vi.useRealTimers(); }
  });

  it("forwards refresh progress as absolute values across query retries", async () => {
    vi.mocked(refreshAllData).mockImplementation(async (setProgress) => {
      setProgress(75);
      setProgress(0);
      setProgress(90);
      setProgress(100);
      return {
        failedSources: [],
        requiresDataSourceAction: false,
        usedLastKnownData: false,
      } as never;
    });

    const user = userEvent.setup();
    render(<RefreshData loading={false} />);
    await user.click(screen.getByRole("button", { name: "Refresh" }));

    await waitFor(() => {
      expect(refreshAllData).toHaveBeenCalledOnce();
      expect(mockSetProgress).toHaveBeenCalledTimes(6);
    });
    expect(mockSetProgress.mock.calls.map(([value]) => value)).toEqual([
      0,
      75,
      0,
      90,
      100,
      0,
    ]);
  });
  it("uses the current alias in a refresh failure notice", async () => {
    const stored = { sourceId: "btc:0", label: "Cold", kind: "wallet", provider: "BTC",
      hint: "bc1q-d…rage", status: "stale", category: "network" } as const;
    writeStoredStatuses([stored]);
    vi.mocked(getConfiguration).mockResolvedValue({
      btc: { addresses: [{ address: "bc1q-demo-cold-storage", alias: "Vault" }] },
    } as never);
    vi.mocked(refreshAllData).mockResolvedValue({
      ...partialResult, sourceStatuses: [stored],
    } as never);
    render(<RefreshData loading={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Source status" }));
    expect(await screen.findByText("Vault")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Vault refresh failed",
    })));
  });

  it("keeps provider details in stored Overview row names", async () => {
    writeStoredStatuses([
      { sourceId: "cex:0", label: "Main", status: "failed", kind: "exchange", provider: "OKX", hint: "#1" },
      { sourceId: "cex:1", label: "Main", status: "ok", kind: "exchange", provider: "Binance", hint: "#2" },
    ]);
    render(<RefreshData loading={false} overviewFlow />);
    fireEvent.click(screen.getByRole("button", { name: "Source status" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getAllByRole("group").map((row) => row.getAttribute("aria-label")))
      .toEqual(["Main (OKX · #1)", "Main (Binance · #2)"]);
  });
});
