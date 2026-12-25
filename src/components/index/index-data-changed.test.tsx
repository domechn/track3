import React from "react";
import { Outlet } from "react-router-dom";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "./index";
import { ChartResizeContext } from "@/App";
import { APP_SOFT_REFRESH_EVENT } from "@/utils/hook";
import { useDataChangedVersion } from "@/contexts/data-changed";
import { processAlerts } from "@/middlelayers/alerts";

let lastDataChangedVersion = 0;
let lastDateRange: { start: Date; end: Date } | undefined;

const cacheMocks = vi.hoisted(() => ({
  clearLocalStorageCache: vi.fn(),
  clearMemoryCache: vi.fn(),
  invalidateCacheGroups: vi.fn(),
}));
const syncMocks = vi.hoisted(() => ({
  listeners: new Set<() => void>(),
  trigger: vi.fn(),
  snapshot: { mode: "disabled", sync: { phase: "idle", report: undefined as
    undefined | { pulled: number; pushed: number; tombstonesApplied: number; configChanges: number;
      conflicts: string[]; errors: string[]; pulledFrom?: string[] } } },
}));
const syncToast = vi.hoisted(() => vi.fn());

vi.mock("@/middlelayers/sync/runtime", () => ({
  syncRuntime: {
    initialize: vi.fn(async () => {}),
    stop: vi.fn(),
    trigger: syncMocks.trigger,
    status: () => syncMocks.snapshot,
    subscribe: (listener: () => void) => {
      syncMocks.listeners.add(listener);
      return () => syncMocks.listeners.delete(listener);
    },
    getSettings: () => ({ deviceNames: { "device-one": "Laptop" } }),
  },
}));
vi.mock("@/components/ui/use-toast", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/components/ui/use-toast")>(),
  toast: syncToast,
}));

vi.mock("../settings", () => ({
  default: () => <div>settings<Outlet /></div>,
}));

vi.mock("../refresh-data", () => {
  // Surface an event payload through the click handler so the test can
  // confirm a refresh click also bumps the data version.
  return {
    default: ({
      afterRefresh,
    }: {
      afterRefresh?: (success: boolean) => unknown;
    }) => (
      <button
        type="button"
        data-testid="trigger-refresh"
        onClick={() => afterRefresh?.(true)}
      >
        refresh
      </button>
    ),
  };
});

vi.mock("../historical-data", () => ({
  default: ({
    afterDataChanged,
    dateRange,
  }: {
    afterDataChanged?: (action: "delete") => void;
    dateRange: { start: Date; end: Date };
  }) => (
    <button
      data-testid="trigger-history-delete"
      data-range={`${dateRange.start.toISOString()}|${dateRange.end.toISOString()}`}
      onClick={() => afterDataChanged?.("delete")}
    >
      history
    </button>
  ),
}));
vi.mock("../overview", () => ({
  default: () => <div>overview</div>,
}));
vi.mock("../comparison", () => ({
  default: () => <div>comparison</div>,
}));
vi.mock("../rebalance", () => ({
  default: () => <div>rebalance</div>,
}));
vi.mock("../goals-alerts", () => ({
  default: () => <div>goals</div>,
}));
vi.mock("../goals-desktop", () => ({
  GoalsKinds: () => <div>rule kinds</div>,
}));
vi.mock("../wallet-analytics", () => ({
  default: () => <div>wallets</div>,
}));
vi.mock("../coin-analytics", () => ({
  default: ({ onDataChanged }: { onDataChanged?: () => void }) => {
    const version = realUseDataChangedVersion();
    return (
      <button
        type="button"
        data-testid="trigger-coin-data-changed"
        data-version={version}
        onClick={onDataChanged}
      >
        coin analytics
      </button>
    );
  },
}));
vi.mock("../date-picker", () => ({
  default: () => <div>date picker</div>,
}));
vi.mock("../sidebar", () => ({
  default: ({ onToggle }: { onToggle: () => void }) => <button type="button" onClick={onToggle}>toggle sidebar</button>,
}));
vi.mock("../motion", () => ({
  AnimatedPage: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("../summary", () => ({
  default: ({ dateRange }: { dateRange: { start: Date; end: Date } }) => {
    lastDateRange = dateRange;
    const v = realUseDataChangedVersion();
    lastDataChangedVersion = v;
    return (
      <div data-testid="summary-range">
        {dateRange.start.toISOString()}|{dateRange.end.toISOString()}
      </div>
    );
  },
}));

vi.mock("@/components/configuration", () => ({
  default: ({ onConfigurationSave }: { onConfigurationSave?: (aliasChanged: boolean) => void }) =>
    <button data-testid="trigger-alias-save" onClick={() => onConfigurationSave?.(true)}>configuration</button>,
}));
vi.mock("@/components/data-management", () => ({
  default: () => <div>data management</div>,
}));
vi.mock("@/components/system-info", () => ({
  default: () => <div>system info</div>,
}));

vi.mock("@/middlelayers/charts", () => ({
  getAvailableDates: vi.fn(),
  queryLastRefreshAt: vi.fn(),
  getDataFingerprint: vi.fn().mockResolvedValue(""),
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
vi.mock("@/middlelayers/alerts", () => ({ processAlerts: vi.fn(), countUnreadAlerts: vi.fn().mockResolvedValue(0), ALERTS_CHANGED_EVENT: "alerts-changed" }));

vi.mock("@/middlelayers/datafetch/utils/cache", () => ({
  invalidateCacheGroups: cacheMocks.invalidateCacheGroups,
  getLocalStorageCacheInstance: vi.fn().mockReturnValue({
    clearCache: cacheMocks.clearLocalStorageCache,
  }),
  getMemoryCacheInstance: vi.fn().mockReturnValue({
    clearCache: cacheMocks.clearMemoryCache,
  }),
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
import { useDataChangedVersion as realUseDataChangedVersion } from "@/contexts/data-changed";
import { ASSISTANT_APP_ACTION_EVENT } from "@/middlelayers/ai/actions";

beforeEach(() => {
  vi.mocked(processAlerts).mockReset();
  vi.mocked(processAlerts).mockResolvedValue([]);
  lastDataChangedVersion = 0;
  lastDateRange = undefined;
  syncMocks.trigger.mockClear();
  syncMocks.snapshot = { mode: "disabled", sync: { phase: "idle", report: undefined } };
  syncToast.mockClear();
  window.location.hash = "#/summary";
  cacheMocks.clearLocalStorageCache.mockReset();
  cacheMocks.clearMemoryCache.mockReset();
  cacheMocks.invalidateCacheGroups.mockReset();
  cacheMocks.invalidateCacheGroups.mockImplementation(() => {
    try {
      cacheMocks.clearLocalStorageCache();
    } catch {
      console.warn("local storage cache cleanup failed");
    }
    try {
      cacheMocks.clearMemoryCache();
    } catch {
      console.warn("memory cache cleanup failed");
    }
  });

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

function renderApp() {
  return render(
    <ChartResizeContext.Provider
      value={{
        needResize: 0,
        setNeedResize: vi.fn() as React.Dispatch<React.SetStateAction<number>>,
      }}
    >
      <App />
    </ChartResizeContext.Provider>,
  );
}

describe("App data-changed version bumps on refresh and soft refresh", () => {
  it("handles a failed settings reload without an unhandled rejection", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const view = renderApp();
      await view.findByTestId("summary-range");
      vi.mocked(queryPreferCurrency).mockRejectedValueOnce(new Error("offline"));
      fireEvent(window, new Event(ASSISTANT_APP_ACTION_EVENT));
      await waitFor(() => expect(warning).toHaveBeenCalledWith("currency settings reload failed"));
      expect(view.getByTestId("summary-range")).toBeVisible();
    } finally {
      warning.mockRestore();
    }
  });
  it("shows a sanitized startup error, keeps settings reachable, and retries the load", async () => {
    window.location.hash = "#/summary";
    vi.mocked(autoBackupHistoricalData).mockClear();
    vi.mocked(getAvailableDates).mockRejectedValueOnce(new Error("database $& unavailable; token=secretABC123xyz"));
    const view = renderApp();

    const alert = await view.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load portfolio data");
    expect(alert).toHaveTextContent("database $& unavailable");
    expect(alert).not.toHaveTextContent("secretABC123xyz");
    expect(view.queryByTestId("summary-range")).not.toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(autoBackupHistoricalData).not.toHaveBeenCalled();

    window.location.hash = "#/settings";
    fireEvent(window, new HashChangeEvent("hashchange"));
    expect(await view.findByText("settings")).toBeInTheDocument();
    expect(view.getByRole("alert")).toHaveTextContent("Could not load portfolio data");

    window.location.hash = "#/summary";
    fireEvent(window, new HashChangeEvent("hashchange"));
    fireEvent.click(await view.findByRole("button", { name: "Retry" }));
    await waitFor(() => expect(view.queryByRole("alert")).not.toBeInTheDocument());
    expect(await view.findByTestId("summary-range")).toBeInTheDocument();
  });

  it.each(["/rebalance", "/goals", "/goals/kinds"])("keeps sync status in the unified top bar in the wide dark layout on %s", async (route) => {
    vi.stubGlobal("innerWidth", 1600);
    vi.stubGlobal("innerHeight", 900);
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(prefers-color-scheme: dark)",
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    syncMocks.snapshot = { mode: "ready", sync: { phase: "idle", report: undefined } };
    window.location.hash = `#${route}`;
    try {
      const view = renderApp();
      expect(await view.findByRole("button", { name: "Not synced yet - open Backup & sync" })).toBeInTheDocument();
      const bar = view.getByTestId("desktop-topbar-right");
      expect(bar.querySelector(".desktop-sync-status-indicator")).toBeInTheDocument();
      expect(view.container.querySelector(".t3-fidelity-rail-refresh-inner")).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["short window", "expanded sidebar"])("keeps sync available in the top bar for a %s", async (scenario) => {
    vi.stubGlobal("innerWidth", 1600);
    vi.stubGlobal("innerHeight", scenario === "short window" ? 700 : 900);
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(prefers-color-scheme: dark)",
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    syncMocks.snapshot = { mode: "ready", sync: { phase: "idle", report: undefined } };
    window.location.hash = "#/goals";
    try {
      const view = renderApp();
      if (scenario === "expanded sidebar") fireEvent.click(view.getByRole("button", { name: "toggle sidebar" }));
      expect(await view.findByRole("button", { name: "Not synced yet - open Backup & sync" })).toBeInTheDocument();
      expect(view.container.querySelector(".t3-fidelity-rail-refresh-inner")).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the Pro live portfolio control on wide Goals pages", async () => {
    vi.stubGlobal("innerWidth", 1600);
    vi.mocked(getLicenseIfIsPro).mockResolvedValue("pro");
    window.location.hash = "#/goals/kinds";
    try {
      const view = renderApp();
      expect(await view.findByRole("button", { name: "Live total" })).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows one sync status on records pages, in the top bar", async () => {
    syncMocks.snapshot = { mode: "ready", sync: { phase: "idle", report: undefined } };
    window.location.hash = "#/history";
    const view = renderApp();
    await view.findByTestId("trigger-history-delete");
    expect(view.container.querySelectorAll(".desktop-sync-status-indicator")).toHaveLength(1);
    expect(view.getByTestId("desktop-topbar-right").querySelector(".desktop-sync-status-indicator")).toBeInTheDocument();
  });
  it("names the boot state on the shell: booting, ready, empty, failed and back to ready after Retry", async () => {
    const shell = (view: ReturnType<typeof renderApp>) => view.container.querySelector(".t3-desktop-shell");
    let finishDates!: (dates: Date[]) => void;
    vi.mocked(getAvailableDates).mockReturnValueOnce(new Promise((resolve) => { finishDates = resolve; }));
    const booting = renderApp();
    expect(shell(booting)).toHaveAttribute("data-boot-state", "booting");
    finishDates([new Date("2024-04-01T00:00:00.000Z")]);
    await waitFor(() => expect(shell(booting)).toHaveAttribute("data-boot-state", "ready"));
    booting.unmount();

    vi.mocked(queryLastRefreshAt).mockResolvedValue(undefined);
    const empty = renderApp();
    await waitFor(() => expect(shell(empty)).toHaveAttribute("data-boot-state", "empty"));
    empty.unmount();

    vi.mocked(queryLastRefreshAt).mockResolvedValue("2024-04-13T00:00:00.000Z");
    vi.mocked(getAvailableDates).mockRejectedValueOnce(new Error("database unavailable"));
    const failed = renderApp();
    await waitFor(() => expect(shell(failed)).toHaveAttribute("data-boot-state", "failed"));
    expect(failed.getByRole("alert")).toHaveTextContent("database unavailable");
    fireEvent.click(failed.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(shell(failed)).toHaveAttribute("data-boot-state", "ready"));
  });

  it("finishes boot while startup alert evaluation is pending", async () => {
    vi.mocked(processAlerts).mockImplementation(() => new Promise(() => {}));
    const view = renderApp();
    await waitFor(() => expect(view.container.querySelector("[aria-busy]")).toHaveAttribute("aria-busy", "false"));
    expect(processAlerts).toHaveBeenCalledTimes(1);
  });

  it("forwards successful refreshes and window focus to the sync scheduler", async () => {
    const view = renderApp();
    await view.findByTestId("summary-range");
    fireEvent.click(view.getByTestId("trigger-refresh"));
    window.dispatchEvent(new Event("focus"));
    expect(syncMocks.trigger).toHaveBeenCalledWith("refresh");
    expect(syncMocks.trigger).toHaveBeenCalledWith("focus");
  });

  it("toasts pulled snapshots from the source device once per report", async () => {
    renderApp();
    const report = { pulled: 2, pushed: 0, tombstonesApplied: 0, configChanges: 0,
      conflicts: [], errors: [], pulledFrom: ["device-one", "device-one"] };
    act(() => {
      syncMocks.snapshot = { mode: "ready", sync: { phase: "idle", report } };
      for (const listener of syncMocks.listeners) listener();
      for (const listener of syncMocks.listeners) listener();
    });
    expect(syncToast).toHaveBeenCalledTimes(1);
    expect(syncToast).toHaveBeenCalledWith({ description: "2 new snapshots from Laptop" });
  });
  it("does not call pulled edits new snapshots", async () => {
    renderApp();
    act(() => {
      syncMocks.snapshot = { mode: "ready", sync: { phase: "idle", report: {
        pulled: 1, pushed: 0, tombstonesApplied: 0, configChanges: 0,
        conflicts: [], errors: [],
      } } };
      for (const listener of syncMocks.listeners) listener();
    });
    expect(syncToast).not.toHaveBeenCalled();
  });
  it("keeps the selected History range when a local delete updates app metadata", async () => {
    window.location.hash = "#/history";
    const view = renderApp();
    const history = await view.findByTestId("trigger-history-delete");
    const initialQueryCount = vi.mocked(getInitialQueryDateRange).mock.calls.length;
    const originalRange = history.getAttribute("data-range");

    vi.mocked(getInitialQueryDateRange).mockResolvedValue({
      dr: {
        from: new Date("2024-04-01T00:00:00.000Z"),
        to: new Date("2024-04-02T00:00:00.000Z"),
      },
      size: 1,
    });
    fireEvent.click(history);

    await waitFor(() => expect(vi.mocked(getInitialQueryDateRange).mock.calls.length).toBeGreaterThan(initialQueryCount));
    expect(view.getByTestId("trigger-history-delete")).toHaveAttribute("data-range", originalRange);
  });

  it("keeps History mounted when deleting its last snapshot", async () => {
    window.location.hash = "#/history";
    const view = renderApp();
    const history = await view.findByTestId("trigger-history-delete");
    const initialQueryCount = vi.mocked(queryLastRefreshAt).mock.calls.length;

    vi.mocked(queryLastRefreshAt).mockResolvedValueOnce(undefined);
    vi.mocked(getAvailableDates).mockResolvedValueOnce([]);
    fireEvent.click(history);

    await waitFor(() => expect(vi.mocked(queryLastRefreshAt).mock.calls.length).toBeGreaterThan(initialQueryCount));
    expect(view.getByTestId("trigger-history-delete")).toBe(history);
  });

  it("returns to empty History after leaving and coming back", async () => {
    window.location.hash = "#/history";
    const view = renderApp();
    const history = await view.findByTestId("trigger-history-delete");

    vi.mocked(queryLastRefreshAt).mockResolvedValueOnce(undefined);
    vi.mocked(getAvailableDates).mockResolvedValueOnce([]);
    fireEvent.click(history);
    window.location.hash = "#/settings";
    await view.findByText("settings");
    window.location.hash = "#/history";

    expect(await view.findByTestId("trigger-history-delete")).toBeInTheDocument();
    expect(view.queryByText("There is not enough data")).not.toBeInTheDocument();
  });

  it("bumps the data-changed version when the refresh button succeeds", async () => {
    const view = renderApp();

    // Wait for the route to mount and the summary mock to observe the
    // initial data-changed version. Nothing triggers onDataChanged on
    // mount, so it should still be the default 0.
    await view.findByTestId("summary-range");
    expect(lastDataChangedVersion).toBe(0);

    fireEvent.click(view.getByTestId("trigger-refresh"));

    await waitFor(() => {
      expect(lastDataChangedVersion).toBeGreaterThan(0);
    });
  });

  it("bumps the data-changed version when the soft refresh event fires", async () => {
    const view = renderApp();

    await view.findByTestId("summary-range");
    expect(lastDataChangedVersion).toBe(0);

    window.dispatchEvent(new Event(APP_SOFT_REFRESH_EVENT));

    await waitFor(() => {
      expect(lastDataChangedVersion).toBeGreaterThan(0);
    });
  });

  it("passes the data-changed callback to the coin analytics route", async () => {
    window.location.hash = "#/coins/BTC";
    const view = renderApp();

    const trigger = await view.findByTestId("trigger-coin-data-changed");
    expect(trigger).toHaveAttribute("data-version", "0");

    fireEvent.click(trigger);

    await waitFor(() => {
      expect(
        Number(
          view
            .getByTestId("trigger-coin-data-changed")
            .getAttribute("data-version"),
        ),
      ).toBe(1);
    });
    expect(cacheMocks.invalidateCacheGroups).toHaveBeenCalledTimes(1);
    expect(cacheMocks.invalidateCacheGroups).toHaveBeenCalledWith({
      localStorage: ["total-profit"],
      memory: ["realtime-asset-values"],
    });
  });

  it("handles rejected reload and forced backup promises without an unhandled rejection", async () => {
    window.location.hash = "#/coins/BTC";
    const unhandledRejection = vi.fn();
    const consoleWarn = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    process.on("unhandledRejection", unhandledRejection);

    try {
      const view = renderApp();
      const trigger = await view.findByTestId("trigger-coin-data-changed");

      vi.mocked(getAvailableDates).mockRejectedValueOnce(
        new Error("sensitive reload details"),
      );
      vi.mocked(autoBackupHistoricalData).mockRejectedValueOnce(
        new Error("sensitive backup details"),
      );
      fireEvent.click(trigger);

      await waitFor(() => {
        expect(consoleWarn).toHaveBeenCalledWith("data reload failed");
        expect(consoleWarn).toHaveBeenCalledWith("forced auto backup failed");
      });
      await new Promise((resolve) => window.setTimeout(resolve, 0));

      expect(unhandledRejection).not.toHaveBeenCalled();
      expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain(
        "sensitive reload details",
      );
      expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain(
        "sensitive backup details",
      );
      expect(
        Number(
          view
            .getByTestId("trigger-coin-data-changed")
            .getAttribute("data-version"),
        ),
      ).toBeGreaterThan(0);
    } finally {
      process.off("unhandledRejection", unhandledRejection);
      consoleWarn.mockRestore();
    }
  });

  it("contains cache cleanup failures while reload and backup continue independently", async () => {
    window.location.hash = "#/coins/BTC";
    const unhandledRejection = vi.fn();
    const consoleWarn = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    process.on("unhandledRejection", unhandledRejection);

    try {
      const view = renderApp();
      const trigger = await view.findByTestId("trigger-coin-data-changed");
      await waitFor(() => {
        expect(getAvailableDates).toHaveBeenCalled();
      });

      vi.mocked(getAvailableDates).mockClear();
      vi.mocked(autoBackupHistoricalData).mockClear();
      cacheMocks.clearLocalStorageCache.mockImplementationOnce(() => {
        throw new Error("sensitive localStorage details");
      });
      fireEvent.click(trigger);

      await waitFor(() => {
        expect(consoleWarn).toHaveBeenCalledWith(
          "local storage cache cleanup failed",
        );
        expect(getAvailableDates).toHaveBeenCalledTimes(1);
        expect(autoBackupHistoricalData).toHaveBeenCalledWith(true);
      });
      await new Promise((resolve) => window.setTimeout(resolve, 0));

      expect(cacheMocks.clearMemoryCache).toHaveBeenCalledTimes(1);
      expect(
        vi
          .mocked(autoBackupHistoricalData)
          .mock.calls.filter(([forced]) => forced === true),
      ).toHaveLength(1);
      expect(unhandledRejection).not.toHaveBeenCalled();
      expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain(
        "sensitive localStorage details",
      );
    } finally {
      process.off("unhandledRejection", unhandledRejection);
      consoleWarn.mockRestore();
    }
  });

  it("publishes a saved source alias to other views", async () => {
    window.location.hash = "#/settings/configuration";
    const view = renderApp();
    fireEvent.click(await view.findByTestId("trigger-alias-save"));
    window.location.hash = "#/summary";
    await view.findByTestId("summary-range");
    expect(lastDataChangedVersion).toBe(1);
  });
});

describe("background auto backup observability", () => {
  it("shows the running state, logs the redacted import and backup reasons, and returns to idle", async () => {
    window.location.hash = "#/summary";
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let failImport!: (error: Error) => void;
    vi.mocked(autoImportHistoricalData).mockReturnValueOnce(new Promise((_, reject) => { failImport = reject; }));
    vi.mocked(autoBackupHistoricalData).mockRejectedValueOnce(new Error("backup folder is gone; token=secretABC123xyz"));
    try {
      renderApp();
      const running = () => document.querySelector('[role="status"][data-state="running"]');
      await waitFor(() => expect(running()).toHaveAccessibleName("Backing up data"));
      await act(async () => { failImport(new Error("import file unreadable; token=secretDEF456uvw")); });
      await waitFor(() => expect(running()).not.toBeInTheDocument());
      expect(consoleError).toHaveBeenCalledWith("auto import failed", "Error: import file unreadable; token=<REDACTED>");
      expect(consoleError).toHaveBeenCalledWith("auto backup failed", "Error: backup folder is gone; token=<REDACTED>");
      expect(consoleError.mock.calls.flat().join(" ")).not.toMatch(/secretABC123xyz|secretDEF456uvw/);
    } finally {
      consoleError.mockRestore();
    }
  });
});
