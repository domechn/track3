import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isIOS } from "@/utils/platform";
vi.mock("@/utils/platform", async (original) => ({
  ...await original<typeof import("@/utils/platform")>(), isIOS: vi.fn(() => false),
}));
vi.mock("@/middlelayers/entities/assets", () => ({ ASSET_HANDLER: { listAssets: async () => [] } }));
vi.mock("@/middlelayers/database", () => ({ selectFromDatabase: async () => [] }));
import { GeneralSettings } from "@/mobile/components/configuration/general-settings";

const props = () => ({
  groupUSD: true, onGroupUSDChange: vi.fn(),
  groupFiat: false, onGroupFiatChange: vi.fn(),
  querySize: 10, onQuerySizeChange: vi.fn(),
  preferCurrency: "USD", preferCurrencyLoading: false,
  preferCurrencyOptions: [{ value: "USD", label: "USD - US Dollar" }],
  preferredCurrencyDetail: undefined, onPreferCurrencyChange: vi.fn(),
  refreshCurrencyLoading: false, onUpdateCurrencyRatesClick: vi.fn(),
});

afterEach(() => vi.mocked(isIOS).mockReturnValue(false));

describe("mobile Combine fiat into USD switch", () => {
  it.each([
    ["iPhone fidelity layout", true, true],
    ["iPad list layout", true, false],
    ["desktop-style card", false, false],
  ])("is next to the stablecoin switch on the %s", (_name, ios, fidelityLayout) => {
    vi.mocked(isIOS).mockReturnValue(ios);
    const next = props();
    render(<GeneralSettings {...next} fidelityLayout={fidelityLayout} />);
    const switches = screen.getAllByRole("switch");
    const fiat = screen.getByRole("switch", { name: "Combine fiat into USD" });
    const stable = switches.find((item) => /stable/i.test(item.getAttribute("aria-label") ?? "") ||
      item.id === "groupUSD")!;
    expect(switches.indexOf(fiat)).toBe(switches.indexOf(stable) + 1);
    expect(fiat).toHaveAttribute("aria-checked", "false");
    fireEvent.click(fiat);
    expect(next.onGroupFiatChange).toHaveBeenCalledWith(true);
    expect(next.onGroupUSDChange).not.toHaveBeenCalled();
  });
});
