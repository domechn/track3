import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { installTauriBridge } from "./fidelity-scenes";

test.use({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });

/** Screenshots go to ASSISTANT_PANE_SHOTS when set, else to the test's output folder. */
function shot(name: string) {
  const dir = process.env.ASSISTANT_PANE_SHOTS ?? test.info().outputPath("shots");
  mkdirSync(dir, { recursive: true });
  return join(dir, `${name}.png`);
}

async function seedLongChat(page: Page, paragraphs = 35, userText = "Explain my portfolio in detail") {
  await page.evaluate(async ({ paragraphs, userText }) => {
    const invoke = (command: string, args: unknown, options?: unknown) =>
      (window as any).__e2eInvoke(command, args, options);
    const at = new Date().toISOString();
    const messages = [
      { role: "user", content: userText, at },
      { role: "assistant", blocks: [{ kind: "text", text: Array.from({ length: paragraphs }, (_, i) =>
        `Paragraph ${i + 1}. BTC and ETH changed value over the past month. This longer answer keeps the thread scrollable as panes resize.`).join("\n\n") }], at },
    ];
    await invoke("plugin:sql|execute", {
      query: "INSERT INTO chat_sessions (id, title, createdAt, updatedAt, pinned, messageCount, preview) VALUES (?, ?, ?, ?, 0, 2, ?)",
      values: ["panes-e2e", "Portfolio detail", at, at, "A long answer"],
    });
    const text = `!ent:e2e:${JSON.stringify({ version: 1, messages })}`;
    await invoke("plugin:fs|write_text_file", [...new TextEncoder().encode(text)],
      { headers: { path: encodeURIComponent("/e2e/app/ai/sessions/panes-e2e.json.ent") } });
  }, { paragraphs, userText });
}

async function expectComposerUncovered(page: Page, width: number, choice: string) {
  const hit = await page.evaluate(() => {
    const send = document.querySelector<HTMLElement>('[data-testid="chat-send"]')!;
    const input = document.querySelector<HTMLElement>('[data-testid="chat-card"] textarea')!;
    const samples = [
      { name: "Send", target: send, x: send.getBoundingClientRect().left + send.getBoundingClientRect().width / 2 },
      { name: "input right edge", target: input, x: input.getBoundingClientRect().right - 3 },
    ];
    return samples.map(({ name, target, x }) => {
      const y = target.getBoundingClientRect().top + target.getBoundingClientRect().height / 2;
      const top = document.elementFromPoint(x, y);
      return { name, uncovered: top === target || target.contains(top) };
    });
  });
  expect(hit, `${width}px, ${choice}`).toEqual([
    { name: "Send", uncovered: true },
    { name: "input right edge", uncovered: true },
  ]);
}

const threadViewport = (page: Page) => page.getByTestId("chat-card").locator("[data-radix-scroll-area-viewport]").first();
const distanceFromEnd = (viewport: Locator) => viewport.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop);
const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
const box = async (locator: Locator) => (await locator.boundingBox())!;

/** Drags the chat list handle by dx with a real mouse, checking that no text is selected meanwhile. */
async function dragHandle(page: Page, dx: number) {
  const handle = await box(page.getByTestId("chats-resize-handle"));
  const x = handle.x + handle.width / 2;
  const y = handle.y + handle.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y, { steps: 4 });
  await page.mouse.move(x + dx, y + 40, { steps: 4 });
  await expect(page.getByTestId("chat-session-layout")).toHaveAttribute("data-resizing", "true");
  expect(await page.evaluate(() => getComputedStyle(document.body).userSelect)).toBe("none");
  expect(await page.evaluate(() => String(getSelection() ?? ""))).toBe("");
  await page.mouse.up();
  await expect(page.getByTestId("chat-session-layout")).not.toHaveAttribute("data-resizing", "true");
  expect(await page.evaluate(() => getComputedStyle(document.body).userSelect)).not.toBe("none");
}

test("restored chat list choices keep the composer visible at narrow desktop widths", async ({ page }) => {
  test.setTimeout(180_000);
  await installTauriBridge(page, { fidelitySample: "full" });
  await page.goto("/#/assistant");
  await expect(page.getByTestId("chat-card")).toBeVisible({ timeout: 120_000 });
  for (const choice of ["default", "saved open", "saved open at 480px"]) {
    for (const width of [1119, 1100, 1000, 900, 800]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((choice) => {
        localStorage.removeItem("track3.ui.assistant.chatsWidth");
        if (choice === "default") localStorage.removeItem("track3.ui.assistant.panes");
        else localStorage.setItem("track3.ui.assistant.panes", JSON.stringify({ chats: true }));
        if (choice === "saved open at 480px") localStorage.setItem("track3.ui.assistant.chatsWidth", "480");
      }, choice);
      await page.reload();
      await expect(page.getByTestId("chat-card")).toBeVisible({ timeout: 30_000 });
      await page.getByTestId("chat-input").fill("Hello");
      await expectComposerUncovered(page, width, choice);
      expect((await box(page.getByTestId("chat-card"))).width, `${width}px, ${choice}`).toBeGreaterThanOrEqual(360);
      expect(await overflowX(page)).toBeLessThanOrEqual(0);
    }
  }
});

test("the narrow chat drawer has a scrim, closes on outside click, and gives way to Context", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 800, height: 900 });
  await installTauriBridge(page, { fidelitySample: "full" });
  await page.goto("/#/assistant");
  await expect(page.getByTestId("chat-card")).toBeVisible({ timeout: 120_000 });
  await page.getByRole("button", { name: "Expand chats" }).click();
  await expect(page.getByTestId("chats-pane")).toHaveAttribute("data-collapsed", "false");
  await expect(page.getByTestId("assistant-pane-scrim")).toBeVisible();
  await expect(page.getByTestId("chats-resize-handle")).toHaveCount(0);
  await page.keyboard.press("Control+Shift+]");
  await expect(page.getByRole("dialog", { name: "Context" })).toBeVisible();
  await expect(page.getByTestId("chats-pane")).toHaveAttribute("data-collapsed", "true");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Context" })).toHaveCount(0);
  await page.getByRole("button", { name: "Expand chats" }).click();
  await page.getByTestId("assistant-pane-scrim").click({ position: { x: 350, y: 400 } });
  await expect(page.getByTestId("chats-pane")).toHaveAttribute("data-collapsed", "true");
  await expect(page.getByTestId("assistant-pane-scrim")).toHaveCount(0);
  await page.getByTestId("chat-input").fill("Hello");
  await expectComposerUncovered(page, 800, "after drawer closes");
});

for (const width of [1000, 1280, 1600]) {
  test(`Context opens as an overlay drawer that does not resize the chat at ${width}px`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height: 900 });
    await installTauriBridge(page, { fidelitySample: "full" });
    await seedLongChat(page, 100);
    await page.goto("/#/assistant/panes-e2e");
    const card = page.getByTestId("chat-card");
    await expect(page.getByTestId("chat-thread")).toContainText("Paragraph 100", { timeout: 30_000 });
    await expect(page.getByTestId("context-pane")).toHaveCount(0);
    await expect(page.locator(".t3-assistant-context")).toHaveCount(0);

    // The chat takes every pixel the chat list and the 16px gap leave.
    const layout = await box(page.getByTestId("chat-session-layout"));
    const chats = await box(page.getByTestId("chats-pane"));
    const before = await box(card);
    expect(chats.width).toBe(300);
    expect(Math.abs(before.x + before.width - (layout.x + layout.width))).toBeLessThanOrEqual(1);
    expect(Math.abs(before.width - (layout.width - 300 - 16))).toBeLessThanOrEqual(1);
    await expect.poll(() => distanceFromEnd(threadViewport(page))).toBeLessThan(5);

    // Attention from the fixture's unread alerts stays visible on the closed button.
    const toggle = page.getByTestId("context-toggle");
    await expect(toggle).toHaveAccessibleName("Context");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toHaveAttribute("aria-description", "needs attention");
    await expect(toggle.locator(".t3-assistant-attention")).toBeVisible();
    const toggleBox = await box(toggle);
    expect(toggleBox.x + toggleBox.width).toBeLessThanOrEqual(before.x + before.width);
    await page.mouse.move(width - 5, 5);
    await page.screenshot({ path: shot(`desktop-${width}-drawer-closed`) });

    await toggle.click();
    const drawer = page.getByRole("dialog", { name: "Context" });
    await expect(drawer).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(drawer).toContainText("2 unread");
    for (const text of ["Holdings", "Usage this month", "Actions", "Tools"]) await expect(drawer).toContainText(text);
    const drawerBox = await box(drawer);
    expect(Math.round(drawerBox.x + drawerBox.width)).toBe(width);
    expect(drawerBox.width).toBeLessThanOrEqual(340);
    expect(await box(card)).toEqual(before);
    expect(await box(page.getByTestId("chats-pane"))).toEqual(chats);
    expect(await overflowX(page)).toBeLessThanOrEqual(0);
    await expect.poll(() => drawer.evaluate((node) => node.contains(document.activeElement))).toBe(true);
    await expect.poll(() => distanceFromEnd(threadViewport(page))).toBeLessThan(5);
    await page.screenshot({ path: shot(`desktop-${width}-drawer-open`) });

    // Tab stays inside the drawer.
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press("Tab");
      expect(await drawer.evaluate((node) => node.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");

    await toggle.click();
    await expect(drawer).toBeVisible();
    await page.mouse.click(Math.round(before.x + 40), Math.round(before.y + before.height / 2));
    await expect(drawer).toHaveCount(0);

    await toggle.click();
    await drawer.getByRole("button", { name: "Close context" }).click();
    await expect(drawer).toHaveCount(0);
    await expect(toggle).toBeFocused();
    expect(await box(card)).toEqual(before);

    // Not remembered: a reload starts with the drawer closed.
    await toggle.click();
    await expect(drawer).toBeVisible();
    await page.reload();
    await expect(page.getByTestId("context-toggle")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
}

for (const width of [1000, 1280, 1600]) {
  test(`the chat list resizes by drag, keyboard and double-click at ${width}px`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width, height: 900 });
    await installTauriBridge(page, { fidelitySample: "full" });
    await seedLongChat(page, 100);
    await page.goto("/#/assistant/panes-e2e");
    const card = page.getByTestId("chat-card");
    const pane = page.getByTestId("chats-pane");
    const handle = page.getByRole("separator", { name: "Resize chat list" });
    const viewport = threadViewport(page);
    await expect(page.getByTestId("chat-thread")).toContainText("Paragraph 100", { timeout: 30_000 });
    await expect.poll(() => distanceFromEnd(viewport)).toBeLessThan(5);
    await expect(pane).toHaveCSS("width", "300px");
    const layout = await box(page.getByTestId("chat-session-layout"));
    // The widest list still leaves the chat 360px beside it.
    const max = Math.min(480, Math.floor(layout.width - 16 - 360));
    await expect(handle).toHaveAttribute("aria-valuenow", "300");
    await expect(handle).toHaveAttribute("aria-valuemin", "220");
    await expect(handle).toHaveAttribute("aria-valuemax", String(max));
    const initialCard = (await box(card)).width;

    await dragHandle(page, 400);
    await expect(pane).toHaveCSS("width", `${max}px`);
    await expect(handle).toHaveAttribute("aria-valuenow", String(max));
    expect(Math.abs((await box(card)).width - (initialCard - (max - 300)))).toBeLessThanOrEqual(1);
    expect((await box(card)).width).toBeGreaterThanOrEqual(360);
    expect(await overflowX(page)).toBeLessThanOrEqual(0);
    await expect.poll(() => distanceFromEnd(viewport)).toBeLessThan(5);
    expect(await page.evaluate(() => localStorage.getItem("track3.ui.assistant.chatsWidth"))).toBe(String(max));
    await page.mouse.move(width - 5, 5);
    await page.screenshot({ path: shot(`desktop-${width}-list-widest`) });

    await page.reload();
    await expect(page.getByTestId("chat-thread")).toContainText("Paragraph 100", { timeout: 30_000 });
    await expect(pane).toHaveCSS("width", `${max}px`);
    await expect.poll(() => distanceFromEnd(viewport)).toBeLessThan(5);

    await dragHandle(page, -400);
    await expect(pane).toHaveCSS("width", "220px");
    await expect(handle).toHaveAttribute("aria-valuenow", "220");
    expect(Math.abs((await box(card)).width - (initialCard + 80))).toBeLessThanOrEqual(1);
    await expect.poll(() => distanceFromEnd(viewport)).toBeLessThan(5);
    await page.mouse.move(width - 5, 5);
    await page.screenshot({ path: shot(`desktop-${width}-list-narrowest`) });

    await handle.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(pane).toHaveCSS("width", "220px");
    await page.keyboard.press("ArrowRight");
    await expect(pane).toHaveCSS("width", "230px");
    await page.keyboard.press("Shift+ArrowRight");
    await expect(pane).toHaveCSS("width", "280px");
    await page.keyboard.press("End");
    await expect(pane).toHaveCSS("width", `${max}px`);
    await page.keyboard.press("Home");
    await expect(pane).toHaveCSS("width", "220px");
    await expect.poll(() => distanceFromEnd(viewport)).toBeLessThan(5);
    expect(await page.evaluate(() => localStorage.getItem("track3.ui.assistant.chatsWidth"))).toBe("220");

    await handle.dblclick();
    await expect(pane).toHaveCSS("width", "300px");
    expect(await page.evaluate(() => localStorage.getItem("track3.ui.assistant.chatsWidth"))).toBe("300");

    // Collapse and expand keep the chosen width.
    await page.keyboard.press("Shift+ArrowRight");
    await expect(pane).toHaveCSS("width", "350px");
    await page.getByRole("button", { name: "Collapse chats" }).click();
    await expect(pane).toHaveCSS("width", "44px");
    await expect(handle).toHaveCount(0);
    await page.getByRole("button", { name: "Expand chats" }).click();
    await expect(pane).toHaveCSS("width", "350px");
    await expect.poll(() => distanceFromEnd(viewport)).toBeLessThan(5);
  });
}

test("a stored wide chat list gives way to the chat in a smaller window", async ({ page }) => {
  test.setTimeout(180_000);
  await installTauriBridge(page, { fidelitySample: "full" });
  await page.goto("/#/assistant");
  await expect(page.getByTestId("chat-card")).toBeVisible({ timeout: 120_000 });
  await page.evaluate(() => localStorage.setItem("track3.ui.assistant.chatsWidth", "480"));
  for (const width of [1600, 1000, 900]) {
    await page.setViewportSize({ width, height: 900 });
    await page.reload();
    await expect(page.getByTestId("chat-card")).toBeVisible({ timeout: 30_000 });
    const layout = await box(page.getByTestId("chat-session-layout"));
    const expected = Math.max(220, Math.min(480, Math.floor(layout.width - 16 - 360)));
    await expect(page.getByTestId("chats-pane")).toHaveCSS("width", `${expected}px`);
    expect((await box(page.getByTestId("chat-card"))).width, `${width}px`).toBeGreaterThanOrEqual(360);
    expect(await overflowX(page)).toBeLessThanOrEqual(0);
  }
  // The stored preference is unchanged, so a wide window gets it back.
  expect(await page.evaluate(() => localStorage.getItem("track3.ui.assistant.chatsWidth"))).toBe("480");
});

test("desktop chat list rail, shortcuts, persistence, and thread anchoring at four widths", async ({ page }) => {
  test.setTimeout(480_000);
  await installTauriBridge(page, { fidelitySample: "full" });
  await seedLongChat(page, 100);

  for (const width of [1440, 1280, 1100, 900]) {
    await page.setViewportSize({ width, height: 900 });
    if (width === 1440) await page.goto("/#/assistant/panes-e2e");
    else await page.reload();
    await expect(page.getByTestId("chat-card")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("chat-thread")).toContainText("Paragraph 35", { timeout: 30_000 });
    await expect(page.getByTestId("chats-pane")).toHaveAttribute("data-collapsed", "false");
    await expect(page.getByTestId("context-pane")).toHaveCount(0);
    const card = page.getByTestId("chat-card");
    const viewport = threadViewport(page);
    await expect.poll(() => distanceFromEnd(viewport)).toBeLessThan(5);
    await page.getByTestId("context-toggle").click();
    await expect(page.getByRole("dialog", { name: "Context" })).toBeVisible();
    expect(await overflowX(page)).toBeLessThanOrEqual(0);
    await page.getByRole("button", { name: "Close context" }).click();
    await expect.poll(() => distanceFromEnd(viewport)).toBeLessThan(5);
    const wide = (await box(card)).width;
    const cardRight = (await box(card)).x + wide;
    for (const prompt of await card.locator(".t3-assistant-design-prompts button").all()) {
      expect((await box(prompt)).x + (await box(prompt)).width).toBeLessThanOrEqual(cardRight - 12);
    }
    await page.waitForTimeout(500);
    await viewport.evaluate((node) => { node.scrollTo({ top: 1500, behavior: "instant" as ScrollBehavior }); });
    const startScroll = await viewport.evaluate((node) => node.scrollTop);
    expect(startScroll).toBe(1500);
    expect(await distanceFromEnd(viewport)).toBeGreaterThan(100);
    const visibleParagraph = () => viewport.evaluate((node) => {
      const top = node.getBoundingClientRect().top;
      const paragraph = [...node.querySelectorAll<HTMLElement>(".markdown-content p")]
        .find((item) => item.getBoundingClientRect().bottom > top + 1);
      return paragraph ? { text: paragraph.textContent, offset: paragraph.getBoundingClientRect().top - top } : null;
    });
    const anchor = await visibleParagraph();
    expect(anchor?.text).toMatch(/^Paragraph \d+\./);
    await page.waitForTimeout(350);
    expect(await visibleParagraph()).toEqual(anchor);

    await page.getByRole("button", { name: "Collapse chats" }).click();
    await expect(page.getByRole("button", { name: "Expand chats" })).toBeFocused();
    await expect(page.getByTestId("chats-pane")).toHaveCSS("width", "44px");
    if (width === 1440) {
      await expect(page.getByTestId("context-toggle").locator(".t3-assistant-attention")).toBeVisible();
      await expect(page.getByTestId("context-toggle")).toHaveAccessibleName("Context");
      await expect(page.getByTestId("context-toggle")).toHaveAttribute("aria-description", "needs attention");
    }
    // Collapsing the list gives the chat its 300px less the 44px rail.
    expect((await box(card)).width).toBeGreaterThan(wide + 250);
    await expect.poll(async () => {
      const current = await visibleParagraph();
      return current?.text === anchor?.text && Math.abs((current?.offset ?? 1000) - (anchor?.offset ?? 0)) < 3;
    }).toBe(true);
    const geometry = await card.evaluate((node) => {
      const composer = node.lastElementChild!.getBoundingClientRect();
      const card = node.getBoundingClientRect();
      return { bottomGap: card.bottom - composer.bottom, overflow: document.documentElement.scrollWidth - innerWidth };
    });
    expect(geometry.bottomGap).toBeLessThanOrEqual(2);
    expect(geometry.overflow).toBeLessThanOrEqual(0);

    await page.keyboard.press("Control+Shift+[");
    await expect(page.getByRole("button", { name: "Collapse chats" })).toBeFocused();
    await page.keyboard.press("Control+Shift+]");
    await expect(page.getByRole("dialog", { name: "Context" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("context-toggle")).toBeFocused();
    expect(await overflowX(page)).toBeLessThanOrEqual(0);
    await expect.poll(async () => {
      const current = await visibleParagraph();
      return current?.text === anchor?.text && Math.abs((current?.offset ?? 1000) - (anchor?.offset ?? 0)) < 3;
    }).toBe(true);
    await page.waitForTimeout(250);
    await viewport.evaluate((node) => {
      node.scrollTo({ top: node.scrollHeight, behavior: "instant" as ScrollBehavior });
    });
    await expect.poll(() => distanceFromEnd(viewport)).toBeLessThan(5);
    await page.getByRole("button", { name: "Collapse chats" }).click();
    await expect.poll(() => distanceFromEnd(viewport)).toBeLessThan(5);
    await page.getByRole("button", { name: "Expand chats" }).click();
    await expect(page.getByRole("button", { name: "Collapse chats" })).toBeFocused();
    await page.evaluate(() => localStorage.removeItem("track3.ui.assistant.panes"));
  }

  await page.evaluate(() => localStorage.setItem("track3-ui-theme", "light"));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await expect(page.getByTestId("chat-card")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("chat-card")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await page.getByRole("button", { name: "Collapse chats" }).click();
  await page.reload();
  await expect(page.getByTestId("chat-card")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("chats-pane")).toHaveAttribute("data-collapsed", "true");
});

test("narrow desktop keeps the thread readable when the chat list or Context opens", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 600, height: 800 });
  await installTauriBridge(page, { fidelitySample: "full" });
  await page.goto("/#/assistant");
  const card = page.getByTestId("chat-card");
  await expect(card).toBeVisible({ timeout: 120_000 });
  await page.getByRole("button", { name: "Expand chats" }).click();
  expect((await box(card)).width).toBeGreaterThan(320);
  const chats = await box(page.getByTestId("chats-pane"));
  expect(chats.width).toBeLessThanOrEqual(600);
  await page.getByRole("button", { name: "Collapse chats" }).click();
  const before = await box(card);
  await page.getByTestId("context-toggle").click();
  await expect(page.getByRole("dialog", { name: "Context" })).toBeVisible();
  expect(await box(card)).toEqual(before);
  expect(before.width).toBeGreaterThan(320);
  const drawer = await box(page.getByRole("dialog", { name: "Context" }));
  expect(drawer.x).toBeGreaterThanOrEqual(48);
});

test("a saved open chat list becomes a rail until it fits inline", async ({ page }) => {
  test.setTimeout(180_000);
  await installTauriBridge(page, { fidelitySample: "full" });
  await page.goto("/#/assistant");
  await expect(page.getByTestId("chat-card")).toBeVisible({ timeout: 120_000 });
  await page.evaluate(() => localStorage.setItem("track3.ui.assistant.panes", JSON.stringify({ chats: true, context: true })));
  for (const width of [1000, 900, 800]) {
    await page.setViewportSize({ width, height: 900 });
    await page.reload();
    const card = page.getByTestId("chat-card");
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("chats-pane")).toHaveAttribute("data-collapsed", width < 880 ? "true" : "false");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect((await box(card)).width, `${width}px window`).toBeGreaterThanOrEqual(360);
    expect(await overflowX(page)).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.reload();
  await expect(page.getByTestId("chats-pane")).toHaveAttribute("data-collapsed", "false");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("pane transition preserves the visible paragraph and bottom without CSS scroll anchoring", async ({ page }) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 1100, height: 900 });
  await installTauriBridge(page, { fidelitySample: "full" });
  await seedLongChat(page, 100);
  await page.goto("/#/assistant/panes-e2e");
  const viewport = threadViewport(page);
  await expect(page.getByTestId("chat-thread")).toContainText("Paragraph 100", { timeout: 30_000 });
  await viewport.evaluate((node) => { (node as HTMLElement).style.overflowAnchor = "none"; });
  await viewport.evaluate((node) => node.scrollTo({ top: 1500, behavior: "instant" as ScrollBehavior }));
  const visibleParagraph = () => viewport.evaluate((node) => {
    const top = node.getBoundingClientRect().top;
    const paragraph = [...node.querySelectorAll<HTMLElement>(".markdown-content p")]
      .find((item) => item.getBoundingClientRect().bottom > top + 1);
    return paragraph ? { text: paragraph.textContent, offset: paragraph.getBoundingClientRect().top - top } : null;
  });
  const anchor = await visibleParagraph();
  expect(anchor?.text).toMatch(/^Paragraph \d+\./);
  await page.getByRole("button", { name: "Collapse chats" }).click();
  await expect(page.getByTestId("chats-pane")).toHaveCSS("width", "44px");
  expect(await visibleParagraph()).toEqual(anchor);
  await page.getByRole("button", { name: "Expand chats" }).click();
  await expect(page.getByTestId("chats-pane")).toHaveCSS("width", "300px");
  // Resizing the list by keyboard keeps the same paragraph at the top.
  const resized = await visibleParagraph();
  await page.getByRole("separator", { name: "Resize chat list" }).focus();
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(page.getByTestId("chats-pane")).toHaveCSS("width", "400px");
  await expect.poll(async () => (await visibleParagraph())?.text).toBe(resized?.text);
  await page.keyboard.press("Home");
  await viewport.evaluate((node) => node.scrollTo({ top: node.scrollHeight, behavior: "instant" as ScrollBehavior }));
  await expect.poll(() => distanceFromEnd(viewport)).toBeLessThan(5);
  await page.getByRole("button", { name: "Collapse chats" }).click();
  await expect(page.getByTestId("chats-pane")).toHaveCSS("width", "44px");
  await page.getByRole("button", { name: "Expand chats" }).click();
  await expect(page.getByTestId("chats-pane")).toHaveCSS("width", "220px");
  await expect.poll(() => distanceFromEnd(viewport)).toBeLessThan(5);
});

test("pane transition preserves a visible user message without CSS scroll anchoring", async ({ page }) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 1280, height: 900 });
  await installTauriBridge(page, { fidelitySample: "full" });
  await seedLongChat(page, 35, "Explain my portfolio in detail. ".repeat(60));
  await page.goto("/#/assistant/panes-e2e");
  const viewport = threadViewport(page);
  const bubble = page.getByTestId("user-bubble");
  await expect(bubble).toBeVisible({ timeout: 30_000 });
  await viewport.evaluate((node) => {
    (node as HTMLElement).style.overflowAnchor = "none";
    node.scrollTo({ top: 80, behavior: "instant" as ScrollBehavior });
  });
  const offset = () => bubble.evaluate((node) => {
    const viewport = node.closest("[data-radix-scroll-area-viewport]")!;
    return node.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
  });
  const before = await offset();
  await page.getByRole("button", { name: "Collapse chats" }).click();
  await expect(page.getByTestId("chats-pane")).toHaveCSS("width", "44px");
  await expect.poll(async () => Math.abs(await offset() - before)).toBeLessThan(3);
});

test("pane shortcuts do not change panes behind a delete confirmation", async ({ page }) => {
  test.setTimeout(180_000);
  await installTauriBridge(page, { fidelitySample: "full" });
  await seedLongChat(page);
  await page.goto("/#/assistant/panes-e2e");
  await expect(page.getByTestId("chat-card")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("chats-pane")).toHaveAttribute("data-collapsed", "false");
  await page.getByTestId("session-menu-panes-e2e").click();
  await page.getByTestId("session-delete-panes-e2e").click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[role="alertdialog"]') !== null)).toBe(true);
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "[", ctrlKey: true, shiftKey: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "]", ctrlKey: true, shiftKey: true }));
  });
  await expect(page.getByTestId("chats-pane")).toHaveAttribute("data-collapsed", "false");
  await expect(page.getByRole("dialog", { name: "Context" })).toHaveCount(0);
});
