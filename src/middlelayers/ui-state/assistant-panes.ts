export type AssistantPanes = { chats: boolean };

const assistantPanesStorageKey = "track3.ui.assistant.panes";
const assistantChatsWidthStorageKey = "track3.ui.assistant.chatsWidth";

export const ASSISTANT_CHATS_WIDTH = { min: 220, max: 480, default: 300 } as const;
/** Narrowest chat the list may leave beside it, and the gap between the two. */
const CHAT_MIN_WIDTH = 360;
const LAYOUT_GAP = 16;

export function readAssistantPanes(width: number): AssistantPanes {
  const fallback = { chats: width >= 900 };
  try {
    const raw = localStorage.getItem(assistantPanesStorageKey);
    if (!raw) return fallback;
    const stored: unknown = JSON.parse(raw);
    // Values written before the Context drawer also hold a `context` flag; only `chats` is read.
    if (stored && typeof stored === "object" && !Array.isArray(stored)
      && "chats" in stored && typeof stored.chats === "boolean") {
      return { chats: stored.chats };
    }
  } catch {
    // Corrupt or unavailable local storage leaves the page usable.
  }
  return fallback;
}

export function writeAssistantPanes(panes: AssistantPanes): void {
  try {
    localStorage.setItem(assistantPanesStorageKey, JSON.stringify({ chats: panes.chats }));
  } catch {
    // The in-memory choice still works when storage is unavailable.
  }
}

/** The widest the chat list may be in a layout this wide, so the chat keeps a readable width. */
export function maxChatsWidth(layoutWidth: number): number {
  return Math.max(ASSISTANT_CHATS_WIDTH.min,
    Math.min(ASSISTANT_CHATS_WIDTH.max, Math.floor(layoutWidth - LAYOUT_GAP - CHAT_MIN_WIDTH)));
}

export function clampChatsWidth(width: number, layoutWidth = Infinity): number {
  return Math.min(maxChatsWidth(layoutWidth), Math.max(ASSISTANT_CHATS_WIDTH.min, Math.round(width)));
}

export function readAssistantChatsWidth(): number {
  try {
    const raw = localStorage.getItem(assistantChatsWidthStorageKey);
    const value = raw ? Number(raw) : NaN;
    if (Number.isFinite(value)) return clampChatsWidth(value);
  } catch {
    // Unavailable storage falls back to the default width.
  }
  return ASSISTANT_CHATS_WIDTH.default;
}

export function writeAssistantChatsWidth(width: number): void {
  try {
    localStorage.setItem(assistantChatsWidthStorageKey, String(clampChatsWidth(width)));
  } catch {
    // The in-memory width still works when storage is unavailable.
  }
}
