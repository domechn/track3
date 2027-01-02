import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SessionSidebar from "@/mobile/components/assistant/session-sidebar";
import { I18nProvider } from "@/mobile/i18n";
import type { ChatSessionMeta } from "@/middlelayers/ai";
import axe from "axe-core";

function makeSession(overrides: Partial<ChatSessionMeta> = {}): ChatSessionMeta {
  return {
    id: "s1",
    title: "Test Session",
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    pinned: 0,
    messageCount: 2,
    preview: "Hello",
    ...overrides,
  };
}

describe("SessionSidebar", () => {
  it("keeps the current thread and pinned state visible on the phone list", () => {
    const onBack = vi.fn();
    render(<SessionSidebar mobile sessions={[makeSession({ pinned: 1 })]} activeId="s1" isLoading={false}
      onBack={onBack} onSelect={vi.fn()} onNew={vi.fn()} onDelete={vi.fn()} onPin={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Back" })).toBeVisible();
    expect(screen.getByTestId("session-item-s1")).toHaveAttribute("data-active", "true");
    expect(screen.getByTestId("session-item-s1")).toHaveTextContent("Pinned");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("formats phone session dates in Chinese for the Chinese locale", () => {
    const storedLocale = vi.spyOn(Storage.prototype, "getItem").mockReturnValue("zh");
    try {
      render(<I18nProvider><SessionSidebar mobile sessions={[makeSession()]} activeId={null} isLoading={false}
        onSelect={vi.fn()} onNew={vi.fn()} onDelete={vi.fn()} onPin={vi.fn()} /></I18nProvider>);
      expect(screen.getByText("1月1日")).toBeVisible();
    } finally {
      storedLocale.mockRestore();
    }
  });

  it("reveals session actions with a left swipe on iPhone", () => {
    render(<SessionSidebar mobile sessions={[makeSession()]} activeId={null} isLoading={false}
      onSelect={vi.fn()} onNew={vi.fn()} onDelete={vi.fn()} onPin={vi.fn()} />);
    const row = screen.getByTestId("session-item-s1");
    expect(row).toHaveAttribute("data-actions-open", "false");
    fireEvent.touchStart(row, { touches: [{ clientX: 240, clientY: 90 }] });
    fireEvent.touchEnd(row, { changedTouches: [{ clientX: 145, clientY: 92 }] });
    expect(row).toHaveAttribute("data-actions-open", "true");
    expect(screen.getByTestId("session-pin-s1")).toBeVisible();
  });

  it("has no axe violations with a selectable session", async () => {
    const { container } = render(
      <SessionSidebar sessions={[makeSession()]} activeId="s1" isLoading={false}
        onSelect={vi.fn()} onNew={vi.fn()} onDelete={vi.fn()} onPin={vi.fn()} />,
    );
    const results = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations.map(({ id }) => id)).toEqual([]);
  });
  const onNew = vi.fn();
  const onSelect = vi.fn();
  const onDelete = vi.fn();
  const onPin = vi.fn();

  beforeEach(() => {
    onNew.mockReset();
    onSelect.mockReset();
    onDelete.mockReset();
    onPin.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("renders the header with title and new-chat button", () => {
    render(
      <SessionSidebar
        sessions={[]}
        activeId={null}
        isLoading={false}
        onSelect={onSelect}
        onNew={onNew}
        onDelete={onDelete}
        onPin={onPin}
      />,
    );
    expect(screen.getByTestId("session-sidebar")).toBeTruthy();
    expect(screen.getByTestId("session-new-chat")).toBeTruthy();
  });

  it("shows skeletons while loading", () => {
    const { container } = render(
      <SessionSidebar
        sessions={[]}
        activeId={null}
        isLoading={true}
        onSelect={onSelect}
        onNew={onNew}
        onDelete={onDelete}
        onPin={onPin}
      />,
    );
    const skeletons = container.querySelectorAll('[data-slot="skeleton"]');
    expect(skeletons.length).toBeGreaterThanOrEqual(4);
  });

  it("shows empty message when there are no sessions", () => {
    render(
      <SessionSidebar
        sessions={[]}
        activeId={null}
        isLoading={false}
        onSelect={onSelect}
        onNew={onNew}
        onDelete={onDelete}
        onPin={onPin}
      />,
    );
    expect(screen.getByText(/No conversations/i)).toBeTruthy();
  });

  it("renders sessions grouped by pinned and recent", () => {
    const sessions = [
      makeSession({ id: "a", title: "Pinned One", pinned: 1 }),
      makeSession({ id: "b", title: "Recent One", pinned: 0 }),
    ];
    render(
      <SessionSidebar
        sessions={sessions}
        activeId={null}
        isLoading={false}
        onSelect={onSelect}
        onNew={onNew}
        onDelete={onDelete}
        onPin={onPin}
      />,
    );
    expect(screen.getByText("Pinned One")).toBeTruthy();
    expect(screen.getByText("Recent One")).toBeTruthy();
  });

  it("calls onNew when new-chat button is clicked", async () => {
    render(
      <SessionSidebar
        sessions={[]}
        activeId={null}
        isLoading={false}
        onSelect={onSelect}
        onNew={onNew}
        onDelete={onDelete}
        onPin={onPin}
      />,
    );
    await userEvent.click(screen.getByTestId("session-new-chat"));
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  it("calls onSelect when a session item is clicked", async () => {
    const sessions = [makeSession({ id: "x1" })];
    render(
      <SessionSidebar
        sessions={sessions}
        activeId={null}
        isLoading={false}
        onSelect={onSelect}
        onNew={onNew}
        onDelete={onDelete}
        onPin={onPin}
      />,
    );
    await userEvent.click(screen.getByTestId("session-select-x1"));
    expect(onSelect).toHaveBeenCalledWith("x1");
  });

  it("highlights the active session with data-active attribute", () => {
    const sessions = [
      makeSession({ id: "a" }),
      makeSession({ id: "b" }),
    ];
    render(
      <SessionSidebar
        sessions={sessions}
        activeId="a"
        isLoading={false}
        onSelect={onSelect}
        onNew={onNew}
        onDelete={onDelete}
        onPin={onPin}
      />,
    );
    const active = screen.getByTestId("session-item-a");
    expect(active.getAttribute("data-active")).toBe("true");
    const notActive = screen.getByTestId("session-item-b");
    expect(notActive.getAttribute("data-active")).toBeNull();
  });

  it("calls onPin when pin icon button is clicked", async () => {
    const sessions = [makeSession({ id: "p1", pinned: 0 })];
    render(
      <SessionSidebar
        sessions={sessions}
        activeId={null}
        isLoading={false}
        onSelect={onSelect}
        onNew={onNew}
        onDelete={onDelete}
        onPin={onPin}
      />,
    );
    const pinBtn = screen.getByTestId("session-pin-p1");
    await userEvent.click(pinBtn);
    expect(onPin).toHaveBeenCalledWith("p1", true);
  });

  it("calls onPin with false for already-pinned sessions", async () => {
    const sessions = [makeSession({ id: "p2", pinned: 1 })];
    render(
      <SessionSidebar
        sessions={sessions}
        activeId={null}
        isLoading={false}
        onSelect={onSelect}
        onNew={onNew}
        onDelete={onDelete}
        onPin={onPin}
      />,
    );
    await userEvent.click(screen.getByTestId("session-pin-p2"));
    expect(onPin).toHaveBeenCalledWith("p2", false);
  });

  it("opens delete confirmation dialog and calls onDelete when confirmed", async () => {
    const sessions = [makeSession({ id: "d1" })];
    render(
      <SessionSidebar
        sessions={sessions}
        activeId={null}
        isLoading={false}
        onSelect={onSelect}
        onNew={onNew}
        onDelete={onDelete}
        onPin={onPin}
      />,
    );
    const delBtn = screen.getByTestId("session-delete-d1");
    await userEvent.click(delBtn);

    // The dialog should open with delete text
    expect(screen.getByText("Delete conversation?")).toBeTruthy();
    await userEvent.click(screen.getByText("Delete"));
    expect(onDelete).toHaveBeenCalledWith("d1");
  });

  it("cancels delete when Cancel is clicked in the dialog", async () => {
    const sessions = [makeSession({ id: "d2" })];
    render(
      <SessionSidebar
        sessions={sessions}
        activeId={null}
        isLoading={false}
        onSelect={onSelect}
        onNew={onNew}
        onDelete={onDelete}
        onPin={onPin}
      />,
    );
    await userEvent.click(screen.getByTestId("session-delete-d2"));
    expect(screen.getByText("Delete conversation?")).toBeTruthy();
    await userEvent.click(screen.getByText("Cancel"));
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("keeps archived chats reachable in the non-iOS layout", async () => {
    const onArchive = vi.fn();
    render(<SessionSidebar sessions={[makeSession({ id: "k1", title: "Kept" }), makeSession({ id: "a2", title: "Synced archive", pinned: 2 })]}
      activeId={null} isLoading={false} onSelect={onSelect} onNew={onNew} onDelete={onDelete} onPin={onPin}
      onArchive={onArchive} />);
    expect(screen.queryByText("Synced archive")).toBeNull();
    const toggle = screen.getByTestId("session-archived-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("Archived");
    await userEvent.click(screen.getByTestId("session-archive-k1"));
    expect(onArchive).toHaveBeenCalledWith("k1", true);
    await userEvent.click(toggle);
    expect(screen.getByText("Synced archive")).toBeTruthy();
    expect(screen.queryByTestId("session-pin-a2")).toBeNull();
    expect(screen.getByTestId("session-archive-a2").getAttribute("title")).toBe("Unarchive");
    await userEvent.click(screen.getByTestId("session-archive-a2"));
    expect(onArchive).toHaveBeenCalledWith("a2", false);
  });

  it("opens Archived in the non-iOS layout when the open chat is archived", () => {
    render(<SessionSidebar sessions={[makeSession({ id: "a2", title: "Synced archive", pinned: 2 })]}
      activeId="a2" isLoading={false} onSelect={onSelect} onNew={onNew} onDelete={onDelete} onPin={onPin} />);
    expect(screen.getByTestId("session-archived-toggle").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Synced archive")).toBeTruthy();
  });

  for (const mobile of [true, false]) {
    it(`opens Archived and marks an archived chat that waits for approval (${mobile ? "iOS" : "non-iOS"})`, () => {
      render(<SessionSidebar mobile={mobile} sessions={[makeSession({ id: "k1", title: "Kept" }), makeSession({ id: "a3", title: "Waiting", pinned: 2 })]}
        activeId="k1" isLoading={false} onSelect={onSelect} onNew={onNew} onDelete={onDelete} onPin={onPin}
        onArchive={vi.fn()} pendingApprovalIds={new Set(["a3"])} />);
      expect(screen.getByTestId("session-archived-toggle").getAttribute("aria-expanded")).toBe("true");
      expect(screen.getByTestId("session-item-a3").getAttribute("data-attention")).toBe("true");
      expect(screen.getByTestId("session-item-a3").textContent).toContain("Needs approval");
      expect(screen.getByTestId("session-item-k1").getAttribute("data-attention")).toBeNull();
    });
  }

  it("shows untitled for sessions without a title", () => {
    const sessions = [makeSession({ id: "u1", title: "" })];
    render(
      <SessionSidebar
        sessions={sessions}
        activeId={null}
        isLoading={false}
        onSelect={onSelect}
        onNew={onNew}
        onDelete={onDelete}
        onPin={onPin}
      />,
    );
    expect(screen.getByText("Untitled")).toBeTruthy();
  });
});
