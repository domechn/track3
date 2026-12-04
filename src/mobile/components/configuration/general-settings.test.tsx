import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { isIOS } from "@/utils/platform";
vi.mock("@/utils/platform", async (original) => ({
  ...await original<typeof import("@/utils/platform")>(), isIOS: vi.fn(() => false),
}));
import axe from "axe-core";
import { GeneralSettings } from "@/mobile/components/configuration/general-settings";

const baseProps = {
  groupUSD: true,
  onGroupUSDChange: vi.fn(),
  querySize: 10,
  onQuerySizeChange: vi.fn(),
  preferCurrency: "USD",
  preferCurrencyLoading: false,
  preferCurrencyOptions: [
    { value: "USD", label: "USD - US Dollar" },
    { value: "EUR", label: "EUR - Euro" },
  ],
  preferredCurrencyDetail: undefined,
  onPreferCurrencyChange: vi.fn(),
  refreshCurrencyLoading: false,
  onUpdateCurrencyRatesClick: vi.fn(),
};

describe("GeneralSettings", () => {
  it("names each settings control and has no axe rule violations", async () => {
    const { container } = render(<GeneralSettings {...baseProps} />);
    expect(screen.getByRole("combobox", { name: "Count of Results" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Base Currency" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Update currency rates" })).toBeInTheDocument();
    const results = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations.map(({ id }) => id)).toEqual([]);
  });
  it("renders groupUSD switch", () => {
    render(<GeneralSettings {...baseProps} />);

    const groupSwitch = screen.getByRole("switch", {
      name: /Group stable coins/i,
    });
    expect(groupSwitch).toBeInTheDocument();
  });

  it("turns off groupUSD when its label is clicked", () => {
    const onGroupUSDChange = vi.fn();
    render(<GeneralSettings {...baseProps} onGroupUSDChange={onGroupUSDChange} />);

    fireEvent.click(screen.getByText(/Group stable coins into USDT/i));
    expect(onGroupUSDChange).toHaveBeenCalledWith(false);
  });

  it("does not show the source filter in general settings", () => {
    render(<GeneralSettings {...baseProps} />);
    expect(screen.queryByRole("checkbox", { name: /Hide inactive/i })).not.toBeInTheDocument();
  });

  it("uses native style switches for source preferences on iPhone", () => {
    vi.mocked(isIOS).mockReturnValue(true);
    render(<GeneralSettings {...baseProps} />);
    expect(screen.getByRole("switch", { name: /Group stable coins/i })).toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: /Hide inactive/i })).not.toBeInTheDocument();
    vi.mocked(isIOS).mockReturnValue(false);
  });
  it("turns off groupUSD when its iPhone row label is clicked", () => {
    vi.mocked(isIOS).mockReturnValue(true);
    const onGroupUSDChange = vi.fn();
    render(<GeneralSettings {...baseProps} onGroupUSDChange={onGroupUSDChange} />);

    fireEvent.click(screen.getByText(/Group stable coins into USDT/i));
    expect(onGroupUSDChange).toHaveBeenCalledWith(false);
    vi.mocked(isIOS).mockReturnValue(false);
  });
  it("omits the source filter from the iPhone fidelity layout", () => {
    vi.mocked(isIOS).mockReturnValue(true);
    render(<GeneralSettings {...baseProps} fidelityLayout />);
    expect(screen.queryByRole("switch", { name: /Hide inactive/i })).not.toBeInTheDocument();
    vi.mocked(isIOS).mockReturnValue(false);
  });

  it("opens a pushed currency picker with the selected value in the row", () => {
    vi.mocked(isIOS).mockReturnValue(true);
    render(<GeneralSettings {...baseProps} />);
    expect(screen.getByRole("button", { name: /Base currency.*USD/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Base currency.*USD/ }));
    expect(screen.getByRole("dialog", { name: "Base currency" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /EUR - Euro/ }));
    expect(baseProps.onPreferCurrencyChange).toHaveBeenCalledWith("EUR");
    vi.mocked(isIOS).mockReturnValue(false);
  });

  it("shows skeleton when preferCurrencyLoading", () => {
    const { container } = render(
      <GeneralSettings {...baseProps} preferCurrencyLoading={true} />,
    );

    expect(container.querySelector('[data-slot="skeleton"]')).toBeInTheDocument();
  });

  it("shows exchange rate text when non-USD currency is selected", () => {
    render(
      <GeneralSettings
        {...baseProps}
        preferCurrency="EUR"
        preferredCurrencyDetail={{
          currency: "EUR",
          alias: "Euro",
          rate: 0.9,
          symbol: "EUR",
        }}
      />,
    );

    expect(screen.getByText(/1 USD =/)).toBeInTheDocument();
  });
});
