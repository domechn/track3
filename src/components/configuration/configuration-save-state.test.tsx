import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GlobalConfig } from "@/middlelayers/datafetch/types";
import { configurationFromForm } from "@/middlelayers/ui-state/config-form";
import Configuration from "./index";

const mocks = vi.hoisted(() => ({ save: vi.fn(), toast: vi.fn() }));
vi.mock("react-router-dom", async (original) => ({
  ...await original<typeof import("react-router-dom")>(), useOutletContext: () => "sources",
}));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/middlelayers/license", () => ({
  isProVersion: vi.fn().mockResolvedValue({ isPro: false }),
  LicenseCenter: { getInstance: () => ({ getUsage: async () => undefined }) },
}));
vi.mock("@/middlelayers/charts-history", () => ({ queryHistoricalData: vi.fn(async () => []) }));
vi.mock("@tauri-apps/api/path", () => ({ appCacheDir: vi.fn().mockResolvedValue("/cache") }));
vi.mock("@/middlelayers/configuration", () => ({
  DEFAULT_AI_CONTEXT_SIZE: 12,
  getCachedPreferCurrency: () => "USD",
  getConfiguration: async () => structuredClone(loaded),
  saveConfiguration: mocks.save,
  queryQuerySize: async () => 10,
  queryPreferCurrency: async () => ({ currency: "USD", rate: 1, symbol: "$" }),
  listAllCurrencyRates: async () => [],
}));

const stored: GlobalConfig = {
  configs: { groupUSD: true, hideInactive: false },
  exchanges: [{ name: "binance", alias: "Main", initParams: { apiKey: "sample-key", secret: "sample-secret" }, active: true }],
  stockConfig: { brokers: [] },
  btc: { addresses: [{ address: "paused-wallet", active: false, alias: "Paused wallet" }] }, erc20: { addresses: [] }, sol: { addresses: [] },
  doge: { addresses: [] }, trc20: { addresses: [] }, ton: { addresses: [] },
  sui: { addresses: [] }, others: [],
};
let loaded = stored;

// Each save stays pending until the test settles it, so every state is observed without waiting on time.
let saves: { resolve: () => void; reject: (error: Error) => void }[];
const settle = (run: () => void) => act(async () => { run(); });
const pageState = () => document.querySelector("[data-save-state]")?.getAttribute("data-save-state");

async function renderSources() {
  render(<MemoryRouter initialEntries={["/settings/configuration?section=sources"]}>
    <Configuration initialPreferCurrency="USD" />
  </MemoryRouter>);
  await findRename("Main");
}
const findRename = (name: string) => within(document.querySelector(".t3-fidelity-source-page") as HTMLElement)
  .findByRole("button", { name: `Rename ${name}` });
async function rename(from: string, to: string) {
  fireEvent.click(await findRename(from));
  fireEvent.change(screen.getByRole("textbox", { name: "Alias" }), { target: { value: to } });
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  await findRename(to);
}

beforeEach(() => {
  vi.clearAllMocks();
  loaded = stored;
  saves = [];
  mocks.save.mockImplementation(() => new Promise<void>((resolve, reject) => { saves.push({ resolve, reject }); }));
  window.location.hash = "#/settings/configuration?section=sources";
});

describe("desktop sources auto-save", () => {
  it("does not show a hidden count when the current tab has no inactive sources", async () => {
    await renderSources();
    fireEvent.click(screen.getByRole("switch", { name: /Hide inactive exchanges/i }));
    expect(screen.queryByText(/Hidden:/)).not.toBeInTheDocument();
    expect(screen.getByTestId("source-table")).toHaveTextContent("Main");
  });
  it("keeps one source filter ID in the wide fidelity layout", async () => {
    const media = vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      matches: query === "(min-width: 1500px)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    }));
    try {
      const view = render(<MemoryRouter initialEntries={["/settings/configuration?section=sources"]}>
        <Configuration initialPreferCurrency="USD" />
      </MemoryRouter>);
      await within(document.querySelector(".t3-fidelity-source-tabs") as HTMLElement)
        .findByRole("switch", { name: /Hide inactive exchanges/i });
      expect(document.querySelectorAll("#hideInactive")).toHaveLength(1);
      view.unmount();
    } finally {
      media.mockRestore();
    }
  });
  it("filters the active source tab, saves the preference, and restores it after reload", async () => {
    loaded = configurationFromForm({
      groupUSD: true, hideInactive: false,
      exchanges: [
        { type: "binance", alias: "Main", apiKey: "sample-key", secret: "sample-secret", active: true },
        { type: "okex", alias: "Dormant exchange", apiKey: "sample-key-2", secret: "sample-secret-2", active: false },
      ],
      wallets: [{ type: "btc", alias: "Paused wallet", address: "paused-wallet", active: false }],
      stockBrokers: [{ type: "ibkr", alias: "Dormant broker", queryId: "sample-id", token: "sample-token", active: false }],
      others: [],
    });
    const view = render(<MemoryRouter initialEntries={["/settings/configuration?section=sources"]}>
      <Configuration initialPreferCurrency="USD" />
    </MemoryRouter>);
    expect(document.querySelectorAll("#hideInactive")).toHaveLength(1);
    const toolbar = within(document.querySelector(".t3-settings-source-tabs") as HTMLElement);
    const control = await toolbar.findByRole("switch", { name: /Hide inactive exchanges/i });
    expect(toolbar.queryByText("Hidden: 1")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("source-table")).toHaveTextContent("Dormant exchange"));
    fireEvent.click(control);
    expect(toolbar.getByText("Hidden: 1")).toBeInTheDocument();
    const checked = toolbar.getByRole("switch", { name: "Hide inactive exchanges, brokers, and wallets" });
    expect(checked).toBeChecked();
    expect(checked).toHaveAccessibleDescription("Hidden: 1");
    expect(screen.getByTestId("source-table")).not.toHaveTextContent("Dormant exchange");
    fireEvent.click(toolbar.getByRole("button", { name: /^Wallets 1$/ }));
    expect(toolbar.getByText("Hidden: 1")).toBeInTheDocument();
    expect(screen.getByTestId("source-table")).not.toHaveTextContent("Paused wallet");
    fireEvent.click(toolbar.getByRole("button", { name: /^Brokers 1$/ }));
    expect(toolbar.getByText("Hidden: 1")).toBeInTheDocument();
    expect(screen.getByTestId("source-table")).not.toHaveTextContent("Dormant broker");
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({
      configs: { groupUSD: true, hideInactive: true },
    })));
    loaded = { ...loaded, configs: { ...loaded.configs, hideInactive: true } };
    await settle(() => saves[0].resolve());
    view.unmount();
    await renderSources();
    expect(within(document.querySelector(".t3-settings-source-tabs") as HTMLElement)
      .getByRole("switch", { name: /Hide inactive exchanges/i })).toBeChecked();
    fireEvent.click(within(document.querySelector(".t3-settings-source-tabs") as HTMLElement)
      .getByRole("button", { name: /^Custom assets 0$/ }));
    expect(within(document.querySelector(".t3-settings-source-tabs") as HTMLElement)
      .queryByRole("switch", { name: /Hide inactive exchanges/i })).not.toBeInTheDocument();
  });
  it("saves the merged configuration once for one edit", async () => {
    await renderSources();
    await rename("Main", "Trading");
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({
      configs: { groupUSD: true, hideInactive: false },
      exchanges: [expect.objectContaining({ name: "binance", alias: "Trading", initParams: { apiKey: "sample-key", secret: "sample-secret" } })],
    }));
    await settle(() => saves[0].resolve());
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });

  it("reports a rejected save in a destructive toast", async () => {
    await renderSources();
    await rename("Main", "Trading");
    await waitFor(() => expect(saves).toHaveLength(1));
    await settle(() => saves[0].reject(new Error("database is locked")));
    expect(mocks.toast).toHaveBeenCalledWith({ description: "database is locked", variant: "destructive" });
  });

  it("exposes clean, saving and saved on the page root", async () => {
    await renderSources();
    expect(pageState()).toBe("clean");
    await rename("Main", "Trading");
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(pageState()).toBe("saving");
    await settle(() => saves[0].resolve());
    expect(pageState()).toBe("saved");
  });

  it("exposes error after a rejected save and saving again on the next edit", async () => {
    await renderSources();
    await rename("Main", "Trading");
    await waitFor(() => expect(saves).toHaveLength(1));
    await settle(() => saves[0].reject(new Error("database is locked")));
    expect(pageState()).toBe("error");
    await rename("Trading", "Retry");
    await waitFor(() => expect(saves).toHaveLength(2));
    expect(pageState()).toBe("saving");
  });

  it("stays saving until the last of two quick edits resolves", async () => {
    await renderSources();
    await rename("Main", "Trading");
    await rename("Trading", "Second");
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(pageState()).toBe("saving");
    await settle(() => saves[0].resolve());
    await waitFor(() => expect(saves).toHaveLength(2));
    expect(pageState()).toBe("saving");
    await settle(() => saves[1].resolve());
    expect(pageState()).toBe("saved");
  });

  it("queues a newer alias until the older save finishes", async () => {
    await renderSources();
    await rename("Main", "Trading");
    await rename("Trading", "Second");
    vi.useFakeTimers();
    try {
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(saves).toHaveLength(1);
      await settle(() => saves[0].resolve());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(saves).toHaveLength(2);
      expect(mocks.save).toHaveBeenLastCalledWith(expect.objectContaining({
        exchanges: [expect.objectContaining({ alias: "Second" })],
      }));
      await settle(() => saves[1].resolve());
      expect(pageState()).toBe("saved");
    } finally {
      vi.useRealTimers();
    }
  });
});
