import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import CurrencySwitchButton from "./currency-switch-button";
import { I18nProvider, localeLocalStorageKey } from "@/i18n";

const usd = { currency: "USD", alias: "US dollar", symbol: "$", rate: 1 };
const cny = { currency: "CNY", alias: "Chinese yuan", symbol: "¥", rate: 7.1 };

it("hides when USD is preferred", () => {
  render(<CurrencySwitchButton preferredCurrency={usd} displayCurrency={usd} onToggle={() => {}} />);
  expect(screen.queryByRole("button", { name: /Show in/ })).toBeNull();
});

it("announces the next currency and highlights USD while overridden", () => {
  const onToggle = vi.fn();
  const rendered = render(<CurrencySwitchButton preferredCurrency={cny} displayCurrency={cny} onToggle={onToggle} />);
  const button = screen.getByRole("button", { name: "Show in USD" });
  expect(button).toHaveAttribute("aria-pressed", "false");
  expect(button).toHaveTextContent("CNY");
  fireEvent.click(button);
  expect(onToggle).toHaveBeenCalledOnce();
  rendered.rerender(<CurrencySwitchButton preferredCurrency={cny} displayCurrency={usd} onToggle={onToggle} />);
  expect(screen.getByRole("button", { name: "Show in CNY" })).toHaveAttribute("aria-pressed", "true");
  expect(button).toHaveTextContent("USD");
});

it.each(["en", "zh"] as const)("renders the desktop and mobile labels in %s", (locale) => {
  localStorage.setItem(localeLocalStorageKey, locale);
  const label = locale === "zh" ? "显示为USD" : "Show in USD";
  const view = render(<I18nProvider><CurrencySwitchButton preferredCurrency={cny} displayCurrency={cny} onToggle={() => {}} /></I18nProvider>);
  expect(screen.getByRole("button", { name: label })).toBeVisible();
  view.unmount();
  render(<I18nProvider><CurrencySwitchButton preferredCurrency={cny} displayCurrency={cny} onToggle={() => {}} mobile /></I18nProvider>);
  expect(screen.getByRole("button", { name: label })).toBeVisible();
  localStorage.removeItem(localeLocalStorageKey);
});
