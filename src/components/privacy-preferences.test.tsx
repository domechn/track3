import { afterEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { PrivacyPreferencesCard } from "./privacy-preferences";
import { getUpdateInstallMode, isAnalyticsEnabled } from "@/middlelayers/privacy-preferences";

afterEach(() => localStorage.clear());

describe("PrivacyPreferencesCard", () => {
  it("shows analytics off and automatic install on for a new install", () => {
    render(<PrivacyPreferencesCard />);
    expect(screen.getByRole("switch", { name: "Share usage analytics" })).toHaveAttribute("data-state", "unchecked");
    expect(screen.getByRole("switch", { name: "Install updates automatically" })).toHaveAttribute("data-state", "checked");
    expect(screen.getByText(/eu\.aptabase\.com/)).toBeVisible();
  });

  it("stores the opt-in and the manual update mode", () => {
    render(<PrivacyPreferencesCard />);
    fireEvent.click(screen.getByRole("switch", { name: "Share usage analytics" }));
    fireEvent.click(screen.getByRole("switch", { name: "Install updates automatically" }));
    expect(isAnalyticsEnabled()).toBe(true);
    expect(getUpdateInstallMode()).toBe("manual");
    expect(screen.getByRole("switch", { name: "Share usage analytics" })).toHaveAttribute("data-state", "checked");
    expect(screen.getByRole("switch", { name: "Install updates automatically" })).toHaveAttribute("data-state", "unchecked");
    fireEvent.click(screen.getByRole("switch", { name: "Share usage analytics" }));
    expect(isAnalyticsEnabled()).toBe(false);
  });
});
