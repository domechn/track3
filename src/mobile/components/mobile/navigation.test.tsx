import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { MobileNavigation, MobileSidebar, routeTitle, tabForPath } from "@/mobile/components/mobile/navigation";

function Path() {
  const location = useLocation();
  return <output>{location.pathname + location.search + location.hash}</output>;
}

describe("mobile navigation", () => {
  it("uses one navigation item and divider structure on iPad and phone", () => {
    const rendered = render(<MemoryRouter initialEntries={["/summary"]}><MobileSidebar collapsed /></MemoryRouter>);
    expect(document.querySelectorAll(".mobile-sidebar .t3-nav-item")).toHaveLength(10);
    expect(document.querySelectorAll(".mobile-sidebar .t3-nav-divider")).toHaveLength(4);
    rendered.rerender(<MemoryRouter initialEntries={["/summary"]}><MobileNavigation /></MemoryRouter>);
    expect(document.querySelectorAll(".mobile-tab-bar .t3-nav-item")).toHaveLength(4);
  });
  it("shows grouped routes and the unread alert on the regular-width rail", () => {
    render(<MemoryRouter initialEntries={["/goals"]}>
      <MobileSidebar unread={3} />
      <Routes><Route path="*" element={<Path />} /></Routes>
    </MemoryRouter>);
    const sidebar = document.querySelector(".mobile-sidebar")!;
    expect(sidebar).toHaveAttribute("aria-label", "Main navigation");
    expect(sidebar).toHaveTextContent("Analyze");
    expect(sidebar).toHaveTextContent("Manage");
    expect(sidebar.querySelector('a[href="/cost-basis"]')).toBeTruthy();
    const goals = sidebar.querySelector('a[href="/goals"]')!;
    expect(goals).toHaveAttribute("aria-current", "page");
    expect(goals).toHaveTextContent("3");
    expect(goals).toHaveAccessibleName("Goals & Alerts 3 unread alerts");
    fireEvent.click(sidebar.querySelector('a[href="/history"]')!);
    expect(screen.getByText("/history")).toBeInTheDocument();
  });
  it("uses an Overview link for the two-peak iPad brand", () => {
    render(<MemoryRouter initialEntries={["/history"]}>
      <MobileSidebar collapsed />
      <Routes><Route path="*" element={<Path />} /></Routes>
    </MemoryRouter>);
    const brand = screen.getByRole("link", { name: "Track3", hidden: true });
    expect(brand.querySelectorAll("polygon")).toHaveLength(2);
    fireEvent.click(brand);
    expect(screen.getByText("/overview")).toBeInTheDocument();
  });
  it.each([false, true])("puts Share in the iPad rail footer above Settings when collapsed is %s", (collapsed) => {
    let opened = 0;
    render(<MemoryRouter initialEntries={["/history"]}>
      <MobileSidebar collapsed={collapsed} share={{ state: "ready", onOpen: () => { opened += 1; } }} />
    </MemoryRouter>);
    const footer = document.querySelector(".mobile-rail-footer")!;
    const share = within(footer as HTMLElement).getByRole("button", { name: "Share", hidden: true });
    const settings = within(footer as HTMLElement).getByRole("link", { name: "Settings", hidden: true });
    expect(share.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(share).toHaveClass("t3-nav-item", "mobile-rail-item");
    expect(share).toHaveAttribute("aria-haspopup", "dialog");
    expect(share).toHaveAttribute("data-state", "ready");
    if (collapsed) expect(share).toHaveAttribute("title", "Share");
    else expect(share).toHaveTextContent("Share");
    fireEvent.click(share);
    expect(opened).toBe(1);
  });
  it("keeps the iPad Share item unavailable with a reason when there is no data", () => {
    let opened = 0;
    render(<MemoryRouter><MobileSidebar share={{ state: "empty", onOpen: () => { opened += 1; } }} /></MemoryRouter>);
    const share = screen.getByRole("button", { name: "Share", hidden: true });
    expect(share).toHaveAttribute("aria-disabled", "true");
    expect(share).toHaveAccessibleDescription("Nothing to share yet. Add a source and refresh first.");
    fireEvent.click(share);
    expect(opened).toBe(0);
  });
  it("names an asset detail page for its asset", () => {
    expect(routeTitle("/coins/BTC", (key) => key)).toBe("BTC");
    expect(tabForPath("/coins/BTC")).toBe("overview");
    expect(tabForPath("/coins/BTC", true)).toBe("analytics");
  });
  it("uses the four-square overview icon in the phone rail", () => {
    render(<MemoryRouter initialEntries={["/coins/BTC"]}><MobileNavigation /></MemoryRouter>);
    const overview = screen.getByRole("link", { name: /overview/i });
    expect(overview).toHaveAttribute("aria-current", "page");
    expect(overview.querySelectorAll("svg rect")).toHaveLength(4);
  });
  it("shows four tabs and opens each tab at its root", () => {
    render(<MemoryRouter initialEntries={["/cost-basis"]}>
      <MobileNavigation unread={2} />
      <Routes><Route path="*" element={<Path />} /></Routes>
    </MemoryRouter>);
    const tabs = screen.getAllByRole("link", { name: /overview|history|analytics|more/i, hidden: true });
    expect(tabs).toHaveLength(4);
    expect(screen.getByRole("link", { name: /analytics/i, hidden: true })).toHaveAttribute("aria-current", "page");
    fireEvent.click(screen.getByRole("link", { name: /history/i, hidden: true }));
    expect(screen.getByText("/history")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: /analytics/i, hidden: true }));
    expect(screen.getByText("/summary")).toBeInTheDocument();
  });

  it("uses the records grid and outline history artwork", () => {
    render(<MemoryRouter initialEntries={["/history"]}><MobileNavigation /></MemoryRouter>);
    const overview = document.querySelector('.mobile-tab-bar a[href="/overview"] svg')!;
    const history = document.querySelector('.mobile-tab-bar a[href="/history"] svg')!;
    expect(overview.querySelectorAll("rect")).toHaveLength(4);
    expect(history.querySelector("circle")).toBeNull();
    expect(history.querySelector("path")).toBeTruthy();
  });

  it("does not retain a stock detail query when returning to Analytics", () => {
    render(<MemoryRouter initialEntries={["/coins/AAPL?assetType=stock"]}>
      <MobileNavigation />
      <Routes><Route path="*" element={<Path />} /></Routes>
    </MemoryRouter>);
    fireEvent.click(screen.getByRole("link", { name: /history/i, hidden: true }));
    fireEvent.click(screen.getByRole("link", { name: /analytics/i, hidden: true }));
    expect(screen.getByText("/summary")).toBeInTheDocument();
  });

  it("shows that the active Analytics tab opens more destinations", () => {
    render(<MemoryRouter initialEntries={["/summary"]}><MobileNavigation /></MemoryRouter>);
    const analytics = screen.getByRole("link", { name: "Analytics" });
    expect(analytics).toHaveAttribute("aria-description", "Tap again for Wallets, Comparison, and Cost basis");
    expect(analytics.querySelector(".mobile-analytics-disclosure")).toBeInTheDocument();
  });

  it.each(["?range=7d", "#details"])("clears an active tab's %s when tapping its root", (suffix) => {
    render(<MemoryRouter initialEntries={[`/overview${suffix}`]}>
      <MobileNavigation />
      <Routes><Route path="*" element={<Path />} /></Routes>
    </MemoryRouter>);
    fireEvent.click(screen.getByRole("link", { name: /overview/i, hidden: true }));
    expect(screen.getByText("/overview")).toBeInTheDocument();
  });
});
