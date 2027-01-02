import { expect, type Page } from "@playwright/test";
import { installTauriBridge } from "./fidelity-scenes";

export const shots = "test-results/assistant-session";
// The tests run in 2027; session dates below are relative to this instant.
const now = new Date("2027-01-02T09:52:00.000Z");

export async function invoke(page: Page, command: string, args: unknown, options?: unknown) {
  return page.evaluate(({ command, args, options }) =>
    (window as any).__e2eInvoke(command, args, options), { command, args, options });
}

export async function seedSession(page: Page, id: string, title: string, updatedAt: string, messages: unknown[], pinned = 0) {
  await invoke(page, "plugin:sql|execute", {
    query: "INSERT INTO chat_sessions (id, title, createdAt, updatedAt, pinned, messageCount, preview) VALUES (?, ?, ?, ?, ?, ?, ?)",
    values: [id, title, updatedAt, updatedAt, pinned, messages.length, `${title} preview`],
  });
  const text = `!ent:e2e:${JSON.stringify({ version: 1, messages })}`;
  await invoke(page, "plugin:fs|write_text_file", [...new TextEncoder().encode(text)],
    { headers: { path: encodeURIComponent(`/e2e/app/ai/sessions/${id}.json.ent`) } });
}

export async function storedPinned(page: Page, id: string) {
  const rows = await invoke(page, "plugin:sql|select", {
    query: "SELECT pinned FROM chat_sessions WHERE id = ?", values: [id],
  }) as Array<{ pinned: number }>;
  return rows[0]?.pinned;
}

const table = ["| Asset | Value | Change |", "| :-- | --: | --: |",
  ...Array.from({ length: 24 }, (_, i) => `| COIN${i} | $${(i + 1) * 1000}.00 | +${i}.0% |`)].join("\n");

export function longChat(tag: string) {
  return Array.from({ length: 5 }, (_, turn) => [
    { role: "user", content: `${tag} question ${turn + 1}`, at: `2027-01-02T09:${10 + turn}:00.000Z` },
    { role: "assistant", blocks: [{ kind: "text", text: [`${tag} answer ${turn + 1}`, table,
      ...Array.from({ length: 5 }, (_, p) => `Paragraph ${p + 1} of ${tag} turn ${turn + 1}, with **bold** text:\n\n- one\n- two`),
      `${tag} END ${turn + 1}`].join("\n\n") }], at: `2027-01-02T09:${10 + turn}:30.000Z` },
  ]).flat();
}

/** `olderChats` adds that many short chats from December and `archivedChats` adds archived ones, to fill the list past one screen. */
export async function openAssistant(page: Page, route = "/#/assistant", { olderChats = 0, archivedChats = 0 } = {}) {
  await page.clock.install({ time: now });
  await page.addInitScript(() => {
    localStorage.setItem("track3-ui-theme", "dark");
    localStorage.setItem("track3-ui-locale", "zh");
    // The app runs in WebKit (WKWebView), which has no scroll anchoring. Chromium's anchoring
    // would silently keep a grown thread pinned to its end, so turn it off to match WebKit.
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = "* { overflow-anchor: none !important; }";
      document.head.append(style);
    });
  });
  await installTauriBridge(page, { fidelitySample: "full" });
  await invoke(page, "plugin:sql|execute", {
    query: "INSERT OR REPLACE INTO configuration (id, data) VALUES (994, ?)",
    values: [`!ent:e2e:${JSON.stringify({ endpoint: "https://assistant.test/v1", apiKey: "sk-e2e", model: "gpt-4.1", contextSize: 8192 })}`],
  });
  await seedSession(page, "alpha", "Alpha chat", "2027-01-02T09:40:00.000Z", longChat("Alpha"));
  await seedSession(page, "beta", "Beta chat", "2027-01-02T09:30:00.000Z", longChat("Beta"));
  await seedSession(page, "gamma", "Gamma chat", "2026-12-20T09:30:00.000Z", longChat("Gamma"));
  const short = (tag: string) => [{ role: "user", content: `${tag} question`, at: "2026-12-01T09:00:00.000Z" }];
  for (let i = 0; i < olderChats; i++) {
    await seedSession(page, `old-${i}`, `Old chat ${i}`, new Date(Date.parse("2026-12-19T09:00:00.000Z") - i * 3_600_000).toISOString(), short(`Old ${i}`));
  }
  for (let i = 0; i < archivedChats; i++) {
    await seedSession(page, `archived-${i}`, `Archived chat ${i}`, new Date(Date.parse("2026-11-30T09:00:00.000Z") - i * 3_600_000).toISOString(), short(`Archived ${i}`), 2);
  }
  await page.goto(route);
  await expect(page.getByTestId("chat-session-layout")).toBeVisible({ timeout: 60_000 });
}

export function threadGap(page: Page) {
  return page.getByTestId("chat-card").locator("[data-radix-scroll-area-viewport]").first()
    .evaluate((node) => Math.round(node.scrollHeight - node.clientHeight - node.scrollTop));
}

/** The centre of the element is the element the user would hit, and it can be seen. */
export async function expectHittable(page: Page, testId: string) {
  await expect.poll(() => page.getByTestId(testId).evaluate((node) => {
    const rect = node.getBoundingClientRect();
    const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    let opacity = 1;
    for (let el: Element | null = node; el; el = el.parentElement) opacity *= Number(getComputedStyle(el).opacity);
    return { hit: !!top && (top === node || node.contains(top)), visibility: getComputedStyle(node).visibility,
      visible: opacity > 0.5 && rect.width >= 20 };
  }), { message: testId }).toEqual({ hit: true, visibility: "visible", visible: true });
}
