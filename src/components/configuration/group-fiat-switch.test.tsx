import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GlobalConfig } from "@/middlelayers/datafetch/types";
import { isGroupFiatShown, setGroupFiatShown } from "@/contexts/group-fiat";
import Configuration from "./index";

const mocks = vi.hoisted(() => ({ save: vi.fn(), saveGroupFiat: vi.fn(), toast: vi.fn() }));
vi.mock("react-router-dom", async (original) => ({
  ...await original<typeof import("react-router-dom")>(), useOutletContext: () => "currency",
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
  saveGroupFiat: mocks.saveGroupFiat,
  getGroupFiat: async () => false,
  queryQuerySize: async () => 10,
  queryPreferCurrency: async () => ({ currency: "USD", rate: 1, symbol: "$" }),
  listAllCurrencyRates: async () => [],
}));

let loaded: GlobalConfig;
const base: GlobalConfig = {
  configs: { groupUSD: true, hideInactive: false },
  exchanges: [], stockConfig: { brokers: [] },
  btc: { addresses: [] }, erc20: { addresses: [] }, sol: { addresses: [] }, doge: { addresses: [] },
  trc20: { addresses: [] }, ton: { addresses: [] }, sui: { addresses: [] }, others: [],
};

async function findSwitch() {
  const panel = await screen.findByTestId("currency-settings");
  return within(panel).findByRole("switch", { name: "Combine fiat into USD" });
}

beforeEach(() => {
  vi.clearAllMocks();
  act(() => setGroupFiatShown(false));
  loaded = base;
  mocks.save.mockResolvedValue(undefined);
  mocks.saveGroupFiat.mockResolvedValue(undefined);
});

describe("desktop Combine fiat into USD switch", () => {
  it("sits next to the stablecoin switch, off by default", async () => {
    render(<MemoryRouter><Configuration initialPreferCurrency="USD" /></MemoryRouter>);
    const control = await findSwitch();
    expect(control).toHaveAttribute("aria-checked", "false");
    const rows = [...document.querySelectorAll("[data-testid=currency-settings] .setting-row b")].map((node) => node.textContent);
    expect(rows.indexOf("Combine fiat into USD")).toBe(rows.indexOf("Group USD stablecoins") + 1);
    // The wide layout has a fixed-height card: both switches share the stablecoin row, so the
    // card keeps its rows and spacing. The full display-only note is the hint's title.
    const stable = within(await screen.findByTestId("currency-settings")).getByRole("switch", { name: "Group USD stablecoins" });
    expect(stable.closest(".setting-row")).toBe(control.closest(".setting-row"));
    expect(document.querySelectorAll("[data-testid=currency-settings] .setting-row")).toHaveLength(5);
    expect(screen.getAllByTitle(/Display only: stored data keeps each currency/)[0]).toHaveTextContent("Fiat and broker cash as one USD line.");
  });

  it("writes only the setting (not the full configuration save) and updates the display", async () => {
    render(<MemoryRouter><Configuration initialPreferCurrency="USD" /></MemoryRouter>);
    fireEvent.click(await findSwitch());
    await waitFor(() => expect(mocks.saveGroupFiat).toHaveBeenCalledWith(true));
    await waitFor(() => expect(isGroupFiatShown()).toBe(true));
    expect(await findSwitch()).toHaveAttribute("aria-checked", "true");
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("loads a stored on value; later form saves leave the key to saveConfiguration, which keeps row 12's value", async () => {
    loaded = { ...base, configs: { ...base.configs, groupFiat: true } };
    render(<MemoryRouter><Configuration initialPreferCurrency="USD" /></MemoryRouter>);
    await waitFor(async () => expect(await findSwitch()).toHaveAttribute("aria-checked", "true"));
    fireEvent.click(within(screen.getByTestId("currency-settings")).getByRole("switch", { name: "Group USD stablecoins" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({
      configs: { groupUSD: false, hideInactive: false },
    })));
    expect(await findSwitch()).toHaveAttribute("aria-checked", "true");
    expect(mocks.saveGroupFiat).not.toHaveBeenCalled();
  });

  it("reverts the switch when the write fails", async () => {
    mocks.saveGroupFiat.mockRejectedValue(new Error("locked"));
    render(<MemoryRouter><Configuration initialPreferCurrency="USD" /></MemoryRouter>);
    fireEvent.click(await findSwitch());
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    expect(await findSwitch()).toHaveAttribute("aria-checked", "false");
    expect(isGroupFiatShown()).toBe(false);
  });
});
