import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { expectHittable, openAssistant, shots, storedPinned, threadGap } from "./assistant-session-fixtures";

const devices = [
  { name: "iphone", viewport: { width: 390, height: 844 },
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148" },
  { name: "ipad", viewport: { width: 820, height: 1180 }, userAgent: "Track3 iPad" },
] as const;

test.beforeAll(() => mkdirSync(shots, { recursive: true }));

for (const device of devices) {
  test(`${device.name} chat list shows a menu on every row with pin, archive and delete`, async ({ browser }) => {
    test.setTimeout(240_000);
    const context = await browser.newContext({ viewport: device.viewport, userAgent: device.userAgent,
      hasTouch: true, isMobile: true, colorScheme: "dark" });
    const page = await context.newPage();
    try {
      await openAssistant(page, "/#/assistant/alpha");
      await page.getByTestId("sidebar-toggle").first().tap();
      await expect(page.getByTestId("session-sidebar")).toBeVisible();
      // No hover on touch screens: every row's menu button must be visible and tappable.
      for (const id of ["alpha", "beta", "gamma"]) await expectHittable(page, `session-menu-${id}`);
      await page.screenshot({ path: `${shots}/${device.name}-list.png` });

      await page.getByTestId("session-menu-beta").tap();
      await expect(page.getByTestId("session-pin-beta")).toHaveText("置顶");
      await expect(page.getByTestId("session-archive-beta")).toHaveText("归档");
      await expect(page.getByTestId("session-delete-beta")).toHaveText("删除");
      await page.screenshot({ path: `${shots}/${device.name}-menu.png` });
      await page.getByTestId("session-pin-beta").tap();
      await expect.poll(() => storedPinned(page, "beta")).toBe(1);

      await page.getByTestId("session-menu-gamma").tap();
      await page.getByTestId("session-archive-gamma").tap();
      await expect.poll(() => storedPinned(page, "gamma")).toBe(2);
      await expect(page.getByTestId("session-item-gamma")).toHaveCount(0);
      const toggle = page.getByTestId("session-archived-toggle");
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await toggle.tap();
      await expect(page.getByTestId("session-item-gamma")).toBeVisible();
      await page.screenshot({ path: `${shots}/${device.name}-archived.png` });
      await page.getByTestId("session-menu-gamma").tap();
      await expect(page.getByTestId("session-archive-gamma")).toHaveText("取消归档");
      await page.getByTestId("session-archive-gamma").tap();
      await expect.poll(() => storedPinned(page, "gamma")).toBe(0);

      await page.getByTestId("session-menu-gamma").tap();
      await page.getByTestId("session-delete-gamma").tap();
      await page.getByRole("alertdialog").getByRole("button", { name: "删除" }).tap();
      await expect.poll(() => storedPinned(page, "gamma")).toBeUndefined();
      await expect(page.getByTestId("session-item-gamma")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test(`${device.name} opening a chat ends the thread at the bottom`, async ({ browser }) => {
    test.setTimeout(240_000);
    const context = await browser.newContext({ viewport: device.viewport, userAgent: device.userAgent,
      hasTouch: true, isMobile: true, colorScheme: "dark" });
    const page = await context.newPage();
    try {
      await openAssistant(page, "/#/assistant/alpha");
      await expect(page.getByTestId("chat-thread")).toContainText("Alpha END 5");
      await expect.poll(() => threadGap(page), { timeout: 5_000 }).toBeLessThan(5);
      await page.addStyleTag({ content: '[data-testid="chat-thread"] table td { padding-block: 14px !important; }' });
      await expect.poll(() => threadGap(page), { timeout: 5_000 }).toBeLessThan(5);
      await page.getByTestId("sidebar-toggle").first().tap();
      await page.getByTestId("session-select-beta").tap();
      await expect(page.getByTestId("chat-thread")).toContainText("Beta END 5");
      await expect.poll(() => threadGap(page), { timeout: 5_000 }).toBeLessThan(5);
      await page.addStyleTag({ content: '[data-testid="chat-thread"] table td { padding-block: 20px !important; }' });
      await expect.poll(() => threadGap(page), { timeout: 5_000 }).toBeLessThan(5);
      await page.screenshot({ path: `${shots}/${device.name}-thread.png` });

      // A reader who scrolled up is not pulled back down when content grows.
      await page.getByTestId("chat-card").locator("[data-radix-scroll-area-viewport]").first()
        .evaluate((node) => { node.scrollTop = Math.max(0, node.scrollTop - 1500); });
      await expect.poll(() => threadGap(page)).toBeGreaterThan(1000);
      await page.addStyleTag({ content: '[data-testid="chat-thread"] table td { padding-block: 26px !important; }' });
      await page.waitForTimeout(400);
      expect(await threadGap(page)).toBeGreaterThan(1000);
    } finally {
      await context.close();
    }
  });

}

const listDevices = [...devices,
  { name: "ipad-landscape", viewport: { width: 1180, height: 820 }, userAgent: "Track3 iPad" }] as const;

for (const device of listDevices) {
  test(`${device.name} chat list scrolls to its oldest chat and the Archived section`, async ({ browser }) => {
    test.setTimeout(240_000);
    const context = await browser.newContext({ viewport: device.viewport, userAgent: device.userAgent,
      hasTouch: true, isMobile: true, colorScheme: "dark" });
    const page = await context.newPage();
    try {
      await openAssistant(page, "/#/assistant/alpha", { olderChats: 32, archivedChats: 6 });
      await page.getByTestId("sidebar-toggle").first().tap();
      await expect(page.getByTestId("session-item-old-31")).toHaveCount(1);
      const list = page.getByTestId("session-sidebar");
      const box = (await list.boundingBox())!;
      // Scroll like a reader would, with the wheel over the list; never scrollIntoView, which also moves clipped boxes.
      const wheelUntilHittable = async (testId: string) => {
        await expect.poll(async () => {
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.mouse.wheel(0, 600);
          return page.getByTestId(testId).evaluate((node) => {
            const rect = node.getBoundingClientRect();
            const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            return !!top && (top === node || node.contains(top));
          });
        }, { message: `${testId} reachable by scrolling`, timeout: 20_000 }).toBe(true);
      };
      await wheelUntilHittable("session-select-old-31");
      await wheelUntilHittable("session-archived-toggle");
      await page.getByTestId("session-archived-toggle").tap();
      await wheelUntilHittable("session-select-archived-5");
      await expectHittable(page, "session-menu-archived-5");
      // The list header stays put: the rows scroll, not the whole page.
      await expect(page.getByTestId("session-new-chat")).toBeInViewport();
      await page.screenshot({ path: `${shots}/${device.name}-long-list-end.png` });
      await page.getByTestId("session-select-archived-5").tap();
      await expect(page.getByTestId("chat-thread")).toContainText("Archived 5 question");
    } finally {
      await context.close();
    }
  });
}
