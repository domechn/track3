import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import Sidebar from "./index";

vi.mock("../use-alert-badge", () => ({ useAlertBadge: () => 0 }));

it("shows a cog for Settings in expanded and collapsed navigation", () => {
  const view = (collapsed: boolean) => <MemoryRouter><Sidebar collapsed={collapsed} onToggle={() => {}} isProUser={false} /></MemoryRouter>;
  const rendered = render(view(false));
  const markup = screen.getByRole("link", { name: "Settings" }).querySelector("svg")?.innerHTML;
  expect(markup).toMatchInlineSnapshot(`"<circle cx="9" cy="9" r="2.5"></circle><path d="M7 1.5h4l.5 2 1.2.7 2-.6 2 3.4-1.5 1.4v1.2l1.5 1.4-2 3.4-2-.6-1.2.7-.5 2H7l-.5-2-1.2-.7-2 .6-2-3.4 1.5-1.4V8.4L1.3 7l2-3.4 2 .6 1.2-.7z"></path>"`);
  rendered.rerender(view(true));
  expect(screen.getByRole("link", { name: "Settings" }).querySelector("svg")?.innerHTML).toBe(markup);
});

it.each([false, true])("gives History filters a distinct footer icon when collapsed is %s", (collapsed) => {
  render(<MemoryRouter initialEntries={["/history"]}>
    <Sidebar collapsed={collapsed} onToggle={() => {}} isProUser={false} recordsToolsOpen={false} />
  </MemoryRouter>);
  const footer = screen.getByRole("link", { name: "Settings" }).parentElement!;
  const filters = screen.getByRole("button", { name: "History filters" });
  const settings = screen.getByRole("link", { name: "Settings" });
  const cogPath = "M7 1.5h4l.5 2 1.2.7 2-.6 2 3.4-1.5 1.4v1.2l1.5 1.4-2 3.4-2-.6-1.2.7-.5 2H7l-.5-2-1.2-.7-2 .6-2-3.4 1.5-1.4V8.4L1.3 7l2-3.4 2 .6 1.2-.7z";
  const slidersPath = "M2.5 5h2m4 0h7M2.5 13h8m4 0h1";
  expect(footer.querySelectorAll(`path[d="${cogPath}"]`)).toHaveLength(1);
  expect(footer.querySelectorAll(`path[d="${slidersPath}"]`)).toHaveLength(1);
  expect(filters.querySelector("svg")?.innerHTML).not.toBe(settings.querySelector("svg")?.innerHTML);
  expect(footer.children[0]).toContainElement(filters);
  expect(footer.children[1]).toContainElement(settings);
  expect(filters).toHaveAttribute("aria-controls", "t3-records-toolbar-panel");
  expect(filters).toHaveAttribute("aria-expanded", "false");
  expect(filters).toHaveAttribute("aria-pressed", "false");
  expect(filters).toHaveClass("t3-nav-item");
  if (!collapsed) expect(filters).toHaveTextContent("History filters");
});

it("reports the History filters panel state and dispatches its toggle", () => {
  const toggle = vi.fn();
  window.addEventListener("records-controls-toggle", toggle);
  const view = (open: boolean) => <MemoryRouter initialEntries={["/history"]}>
    <Sidebar collapsed onToggle={() => {}} isProUser={false} recordsToolsOpen={open} />
  </MemoryRouter>;
  const rendered = render(view(false));
  const filters = screen.getByRole("button", { name: "History filters" });
  fireEvent.click(filters);
  expect(toggle).toHaveBeenCalledOnce();
  rendered.rerender(view(true));
  expect(filters).toHaveAttribute("aria-expanded", "true");
  expect(filters).toHaveAttribute("aria-pressed", "true");
  window.removeEventListener("records-controls-toggle", toggle);
});

it.each(["/overview", "/summary", "/history"])("uses the same rail rows and footer slots on %s", (route) => {
  render(<MemoryRouter initialEntries={[route]}>
    <Sidebar collapsed onToggle={() => {}} isProUser={false} fidelity={route === "/summary"} />
  </MemoryRouter>);
  const rail = document.querySelector("aside.t3-desktop-rail")!;
  expect(rail).toHaveClass("t3-rail-collapsed");
  expect(rail.querySelectorAll("nav .t3-nav-item")).toHaveLength(8);
  expect(rail.querySelectorAll("nav .t3-nav-divider")).toHaveLength(2);
  expect(rail.querySelectorAll("nav [aria-current='page']")).toHaveLength(1);
  expect(rail.querySelector(".t3-rail-footer .t3-records-control")).toBeTruthy();
  expect(rail.querySelector(".t3-rail-footer .t3-nav-item")).toBeTruthy();
});

describe("Share action", () => {
  it.each([false, true])("sits in the footer above Settings and opens the dialog when collapsed is %s", (collapsed) => {
    const onOpen = vi.fn();
    render(<MemoryRouter initialEntries={["/summary"]}>
      <Sidebar collapsed={collapsed} onToggle={() => {}} isProUser={false} share={{ state: "ready", onOpen }} />
    </MemoryRouter>);
    const share = screen.getByRole("button", { name: "Share" });
    const settings = screen.getByRole("link", { name: "Settings" });
    expect(share.closest(".t3-rail-footer")).toBe(settings.closest(".t3-rail-footer"));
    expect(share.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(share).toHaveClass("t3-nav-item");
    expect(share).toHaveAttribute("aria-haspopup", "dialog");
    expect(share).toHaveAttribute("data-state", "ready");
    expect(share.querySelector("svg")).toBeTruthy();
    if (collapsed) expect(share).not.toHaveTextContent("Share");
    else expect(share).toHaveTextContent("Share");
    expect(share).not.toHaveAttribute("aria-current");
    fireEvent.click(share);
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it.each([
    ["empty", "Nothing to share yet. Add a source and refresh first."],
    ["booting", "Share is available once your portfolio has loaded."],
    ["failed", "Your portfolio data didn't load, so there is nothing to share."],
  ] as const)("is unavailable and explains itself when the portfolio is %s", (state, reason) => {
    const onOpen = vi.fn();
    render(<MemoryRouter><Sidebar collapsed={false} onToggle={() => {}} isProUser={false} share={{ state, onOpen }} /></MemoryRouter>);
    const share = screen.getByRole("button", { name: "Share" });
    expect(share).toHaveAttribute("aria-disabled", "true");
    expect(share).toHaveAttribute("data-state", state);
    expect(share).toHaveAccessibleDescription(reason);
    fireEvent.click(share);
    expect(onOpen).not.toHaveBeenCalled();
  });
});
