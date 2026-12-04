import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import axe from "axe-core";
import { GeneralSettings } from "./general-settings";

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

  it("shows skeleton when preferCurrencyLoading", () => {
    const { container } = render(
      <GeneralSettings {...baseProps} preferCurrencyLoading={true} />,
    );

    expect(container.querySelector(".animate-pulse")).toBeInTheDocument();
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
