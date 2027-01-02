import { beforeEach, expect, it } from "vitest";
import {
  ASSISTANT_CHATS_WIDTH,
  clampChatsWidth,
  maxChatsWidth,
  readAssistantChatsWidth,
  readAssistantPanes,
  writeAssistantChatsWidth,
  writeAssistantPanes,
} from "./assistant-panes";

beforeEach(() => localStorage.clear());

it.each([
  [1440, { chats: true }],
  [1280, { chats: true }],
  [1120, { chats: true }],
  [1100, { chats: true }],
  [900, { chats: true }],
  [899, { chats: false }],
])("uses the responsive chat list default at %ipx without stored data", (width, expected) => {
  expect(readAssistantPanes(width)).toEqual(expected);
});

it("stores the chat list choice and restores it at any width", () => {
  writeAssistantPanes({ chats: false });
  expect(localStorage.getItem("track3.ui.assistant.panes")).toBe('{"chats":false}');
  expect(readAssistantPanes(899)).toEqual({ chats: false });
  expect(readAssistantPanes(1440)).toEqual({ chats: false });
});

it("keeps the chat list choice from a stored value that still has the old Context flag", () => {
  localStorage.setItem("track3.ui.assistant.panes", '{"chats":false,"context":true}');
  expect(readAssistantPanes(1440)).toEqual({ chats: false });
});

it.each(["{", "[]", "null", '{"context":true}', '{"chats":1,"context":false}'])(
  "falls back to the responsive default for invalid stored JSON: %s", (raw) => {
    localStorage.setItem("track3.ui.assistant.panes", raw);
    expect(readAssistantPanes(899)).toEqual({ chats: false });
  },
);

it("ignores unrelated older UI state while reading a missing key", () => {
  localStorage.setItem("track3-assistant-date-range", '{"from":"2024-01-01","to":"2024-01-31"}');
  expect(readAssistantPanes(1100)).toEqual({ chats: true });
});

it("bounds the chat list width to 220-480px with a 300px default", () => {
  expect(ASSISTANT_CHATS_WIDTH).toEqual({ min: 220, max: 480, default: 300 });
  expect(readAssistantChatsWidth()).toBe(300);
  writeAssistantChatsWidth(412);
  expect(localStorage.getItem("track3.ui.assistant.chatsWidth")).toBe("412");
  expect(readAssistantChatsWidth()).toBe(412);
  writeAssistantChatsWidth(900);
  expect(readAssistantChatsWidth()).toBe(480);
  writeAssistantChatsWidth(10);
  expect(readAssistantChatsWidth()).toBe(220);
});

it.each(["", "abc", "NaN", "Infinity", "-5"])("reads a corrupt stored width %j as a bounded value", (raw) => {
  localStorage.setItem("track3.ui.assistant.chatsWidth", raw);
  const width = readAssistantChatsWidth();
  expect(width).toBeGreaterThanOrEqual(220);
  expect(width).toBeLessThanOrEqual(480);
  if (raw !== "-5") expect(width).toBe(300);
});

it("keeps at least 360px for the chat beside the list", () => {
  // layout width - 16px gap - 360px chat, inside 220-480
  expect(maxChatsWidth(1400)).toBe(480);
  expect(maxChatsWidth(856)).toBe(480);
  expect(maxChatsWidth(800)).toBe(424);
  expect(maxChatsWidth(500)).toBe(220);
  expect(clampChatsWidth(480, 800)).toBe(424);
  expect(clampChatsWidth(300, 800)).toBe(300);
  expect(clampChatsWidth(100, 1400)).toBe(220);
  expect(clampChatsWidth(333.6, 1400)).toBe(334);
});
