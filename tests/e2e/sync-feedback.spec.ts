import { expect, test, type Page } from "@playwright/test";
import { ControlledS3, registerSyncFeedbackScenes } from "./sync-feedback-scenes";
import { installTauriBridge } from "./tauri-bridge";

registerSyncFeedbackScenes("desktop");

async function syncGeometry(page: Page) {
  return page.evaluate(() => {
    const root = document.querySelector(".sync-settings-page")!;
    const pageBox = root.getBoundingClientRect();
    const inputBox = document.querySelector("#sync-passphrase")!.getBoundingClientRect();
    const card = document.querySelector(".t3-sync-connection")!;
    const cardBox = card.getBoundingClientRect();
    const outsideCard = [...card.querySelectorAll("input, button, [role=switch]")].some((control) => {
      const box = control.getBoundingClientRect();
      return box.left < cardBox.left || box.right > cardBox.right;
    });
    return {
      pageWidth: pageBox.width,
      passphrase: { x: inputBox.x, y: inputBox.y, width: inputBox.width },
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      pageOverflow: root.scrollWidth - root.clientWidth,
      outsideCard,
      paddingBottom: getComputedStyle(root).paddingBottom,
    };
  });
}

for (const [width, height] of [[1280, 800], [1024, 768]] as const) {
  test(`Sync page width and passphrase position stay fixed through an Enable toast at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(() => localStorage.setItem("track3-ui-locale", "en"));
    const store = new ControlledS3();
    store.failList = true;
    await installTauriBridge(page, store);
    await page.goto("/#/settings/sync");
    for (const [field, value] of Object.entries({
      endpoint: "https://s3.example.test", region: "us-east-1", bucket: "track3",
      accessKeyId: "key", secretAccessKey: "secret",
    })) await page.locator(`#sync-${field}`).fill(value);
    await page.locator("#sync-passphrase").fill("correct horse battery staple");
    await page.locator("#sync-confirm").fill("correct horse battery staple");
    const enable = page.getByRole("button", { name: "Enable sync" });
    await enable.scrollIntoViewIfNeeded();
    const before = await syncGeometry(page);

    store.hold();
    await enable.click();
    const toast = page.locator(".desktop-toast-viewport > li[data-state=open]");
    await expect(toast).toHaveAttribute("data-sync-status", "pending");
    const pending = await syncGeometry(page);
    expect(pending.pageWidth).toBe(before.pageWidth);
    expect(pending.passphrase).toEqual(before.passphrase);
    expect(pending.paddingBottom).toBe("128px");
    expect(pending.overflow).toBe(0);
    expect(pending.pageOverflow).toBe(0);
    expect(pending.outsideCard).toBe(false);

    store.release();
    await expect(toast).toHaveAttribute("data-sync-status", "error");
    const error = await syncGeometry(page);
    expect(error.pageWidth).toBe(before.pageWidth);
    expect(error.passphrase).toEqual(before.passphrase);
    expect(error.overflow).toBe(0);
    expect(error.pageOverflow).toBe(0);
    expect(error.outsideCard).toBe(false);

    await toast.locator("[toast-close]").click();
    await expect(toast).toHaveCount(0);
    const after = await syncGeometry(page);
    expect(after.pageWidth).toBe(before.pageWidth);
    expect(after.passphrase).toEqual(before.passphrase);
    expect(after.overflow).toBe(0);
    expect(after.pageOverflow).toBe(0);
    expect(after.outsideCard).toBe(false);
  });
}
