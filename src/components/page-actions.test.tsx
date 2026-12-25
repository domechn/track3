import { useState } from "react";
import { createPortal } from "react-dom";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PageActionsSlot, PageActionsSlotContext } from "./page-actions";

function Shell({ showPage }: { showPage: boolean }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return <PageActionsSlotContext.Provider value={setSlot}>
    {slot && createPortal(<button type="button">7D</button>, slot)}
    {showPage && <header data-testid="title-row"><h1>Summary</h1><PageActionsSlot /></header>}
  </PageActionsSlotContext.Provider>;
}

describe("PageActionsSlot", () => {
  it("renders the shell's page controls inside the page title row", () => {
    render(<Shell showPage />);
    expect(screen.getByTestId("title-row").querySelector("[data-page-actions]")).toContainElement(screen.getByRole("button", { name: "7D" }));
  });

  it("renders nothing when the page has no title-row slot", () => {
    render(<Shell showPage={false} />);
    expect(screen.queryByRole("button", { name: "7D" })).toBeNull();
  });
});
