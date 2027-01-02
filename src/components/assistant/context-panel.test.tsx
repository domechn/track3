import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatSessionMeta } from "@/middlelayers/ai";
import { loadSession } from "@/middlelayers/ai";
import { listAlertHistory } from "@/middlelayers/alerts";
import { useAssistantAttention, useAssistantAttentionState } from "./context-panel";

vi.mock("@/middlelayers/ai", () => ({ loadSession: vi.fn() }));
vi.mock("@/middlelayers/alerts", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/middlelayers/alerts")>(),
  listAlertHistory: vi.fn(),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("clears Context attention when a pending action expires while the pane stays closed", async () => {
  vi.useFakeTimers();
  const now = new Date().toISOString();
  const meta: ChatSessionMeta = {
    id: "pending", title: "Pending", createdAt: now, updatedAt: now,
    pinned: 0, messageCount: 1, preview: "",
  };
  vi.mocked(listAlertHistory).mockResolvedValue([]);
  vi.mocked(loadSession).mockResolvedValue({ ...meta, messages: [{
    role: "assistant", at: now, blocks: [{
      kind: "pending_action", id: "one", toolCallId: "call-one", name: "blacklist_add",
      args: {}, preview: { before: "", after: "" }, risk: "low", status: "pending",
      createdAt: now, expiresAt: new Date(Date.now() + 1_000).toISOString(),
    }],
  }] });
  const { result } = renderHook(() => useAssistantAttention([meta]));
  await act(async () => { await Promise.resolve(); });
  expect(result.current).toBe(true);
  await act(async () => { vi.advanceTimersByTime(1_001); });
  expect(result.current).toBe(false);
});

it("names the chats that hold a live pending approval, archived ones included", async () => {
  vi.useFakeTimers();
  const now = new Date().toISOString();
  const archived: ChatSessionMeta = {
    id: "archived", title: "Archived", createdAt: now, updatedAt: now,
    pinned: 2, messageCount: 1, preview: "",
  };
  const plain: ChatSessionMeta = { ...archived, id: "plain", title: "Plain", pinned: 0 };
  const sessions = [archived, plain];
  const expiresAt = new Date(Date.now() + 1_000).toISOString();
  vi.mocked(listAlertHistory).mockResolvedValue([]);
  vi.mocked(loadSession).mockImplementation(async (id) => ({ ...(id === "archived" ? archived : plain), messages: id === "archived" ? [{
    role: "assistant", at: now, blocks: [{
      kind: "pending_action", id: "one", toolCallId: "call-one", name: "blacklist_add",
      args: {}, preview: { before: "", after: "" }, risk: "low", status: "pending",
      createdAt: now, expiresAt,
    }],
  }] : [] }));
  const { result } = renderHook(() => useAssistantAttentionState(sessions));
  await act(async () => { await Promise.resolve(); });
  expect(result.current.attention).toBe(true);
  expect([...result.current.pendingSessionIds]).toEqual(["archived"]);
  await act(async () => { vi.advanceTimersByTime(1_001); });
  expect(result.current.attention).toBe(false);
  expect(result.current.pendingSessionIds.size).toBe(0);
});
