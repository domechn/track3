import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { expectHittable, openAssistant, shots, storedPinned, threadGap } from "./assistant-session-fixtures";

async function openChats(page: Page) {
  if (await page.getByTestId("chats-pane").getAttribute("data-collapsed") === "true") {
    await page.getByTestId("chats-rail-toggle").click();
  }
  await expect(page.getByTestId("session-sidebar")).toBeVisible();
}

test.beforeAll(() => mkdirSync(shots, { recursive: true }));

test("each chat row has a visible actions menu with pin, archive and delete at desktop widths", async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1600, height: 900 });
  await openAssistant(page, "/#/assistant/alpha");
  for (const width of [1600, 1280, 1000, 800]) {
    await page.setViewportSize({ width, height: 900 });
    await openChats(page);
    await page.mouse.move(width - 5, 5);
    // Without hovering, the active row shows its menu button.
    await expectHittable(page, "session-menu-alpha");
    // Hovering another row with a real mouse shows its menu button.
    const beta = (await page.getByTestId("session-item-beta").boundingBox())!;
    await page.mouse.move(beta.x + beta.width / 2, beta.y + beta.height / 2);
    await expectHittable(page, "session-menu-beta");
    await page.screenshot({ path: `${shots}/desktop-${width}-hover.png` });
    await page.getByTestId("session-menu-beta").click();
    await expect(page.getByRole("menu")).toBeVisible();
    await expect(page.getByRole("menuitem")).toHaveText(["置顶", "归档", "删除"]);
    await page.screenshot({ path: `${shots}/desktop-${width}-menu.png` });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
  }
});

test("pin, archive, unarchive and delete from the chat menu, with keyboard", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAssistant(page, "/#/assistant/alpha");
  const sidebar = page.getByTestId("session-sidebar");

  // Pin with the keyboard only.
  await expect(page.getByTestId("chat-thread")).toContainText("Alpha END 5");
  await page.getByTestId("session-select-beta").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("session-menu-beta")).toBeFocused();
  await expectHittable(page, "session-menu-beta");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("session-pin-beta")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(sidebar.locator('[data-section="pinned"]')).toContainText("Beta chat");
  await expect.poll(() => storedPinned(page, "beta")).toBe(1);

  // Archive: hidden from the main list, listed in a collapsed Archived section.
  await page.getByTestId("session-menu-gamma").click();
  await page.getByTestId("session-archive-gamma").click();
  await expect(page.getByTestId("session-item-gamma")).toHaveCount(0);
  const toggle = page.getByTestId("session-archived-toggle");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toContainText("已归档");
  await expect(toggle).toContainText("1");
  await expect.poll(() => storedPinned(page, "gamma")).toBe(2);
  await toggle.click();
  await expect(sidebar.locator('[data-section="archived"]').getByTestId("session-item-gamma")).toBeVisible();
  await page.screenshot({ path: `${shots}/desktop-archived-open.png` });
  await page.getByTestId("session-menu-gamma").click();
  await expect(page.getByRole("menuitem")).toHaveText(["取消归档", "删除"]);
  await page.getByTestId("session-archive-gamma").click();
  await expect(page.getByTestId("session-archived-toggle")).toHaveCount(0);
  // Like pin, a change of list state advances updatedAt (sync merges metadata by it), so it lists under Today.
  await expect(sidebar.locator('[data-section="today"]').getByTestId("session-item-gamma")).toBeVisible();
  await expect.poll(() => storedPinned(page, "gamma")).toBe(0);

  // Archiving a pinned chat unpins it.
  await page.getByTestId("session-menu-beta").click();
  await page.getByTestId("session-archive-beta").click();
  await expect.poll(() => storedPinned(page, "beta")).toBe(2);
  await expect(sidebar.locator('[data-section="pinned"]')).toHaveCount(0);

  // Delete asks first; Cancel keeps the chat.
  await page.getByTestId("session-menu-gamma").click();
  await page.getByTestId("session-delete-gamma").click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: `${shots}/desktop-delete-confirm.png` });
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(page.getByTestId("session-item-gamma")).toBeVisible();
  await page.getByTestId("session-menu-gamma").click();
  await page.getByTestId("session-delete-gamma").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "删除" }).click();
  await expect(page.getByTestId("session-item-gamma")).toHaveCount(0);
  await expect.poll(() => storedPinned(page, "gamma")).toBeUndefined();
});

test("opening a chat ends the thread at the bottom, and content that grows keeps it there", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  // First load of the page straight into a saved chat.
  await openAssistant(page, "/#/assistant/alpha");
  await expect(page.getByTestId("chat-thread")).toContainText("Alpha END 5");
  await expect.poll(() => threadGap(page), { timeout: 5_000 }).toBeLessThan(5);
  await page.waitForTimeout(600);
  expect(await threadGap(page)).toBeLessThan(5);
  await page.screenshot({ path: `${shots}/desktop-thread-first-load.png` });

  // Selecting another chat from the list.
  await page.getByTestId("session-select-beta").click();
  await expect(page.getByTestId("chat-thread")).toContainText("Beta END 5");
  await expect.poll(() => threadGap(page), { timeout: 5_000 }).toBeLessThan(5);
  await page.waitForTimeout(600);
  expect(await threadGap(page)).toBeLessThan(5);

  // Content that grows after render (late layout, fonts, tables) keeps the end in view.
  await page.addStyleTag({ content: '[data-testid="chat-thread"] table td { padding-block: 14px !important; }' });
  await expect.poll(() => threadGap(page), { timeout: 5_000 }).toBeLessThan(5);
  await page.screenshot({ path: `${shots}/desktop-thread-after-switch.png` });

  // A user who scrolled up is not pulled back down when content grows.
  const viewport = page.getByTestId("chat-card").locator("[data-radix-scroll-area-viewport]").first();
  const box = (await viewport.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -1500);
  await expect.poll(() => threadGap(page)).toBeGreaterThan(1000);
  await page.addStyleTag({ content: '[data-testid="chat-thread"] table td { padding-block: 20px !important; }' });
  await page.waitForTimeout(400);
  expect(await threadGap(page)).toBeGreaterThan(1000);

  // Going back to the first chat lands at its end again.
  await page.getByTestId("session-select-alpha").click();
  await expect(page.getByTestId("chat-thread")).toContainText("Alpha END 5");
  await expect.poll(() => threadGap(page), { timeout: 5_000 }).toBeLessThan(5);
});
