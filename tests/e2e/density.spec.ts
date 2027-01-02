import { expect, test } from "@playwright/test";
import { installTauriBridge } from "./tauri-bridge";

test("mouse layout stays compact at narrow and wide desktop widths", async ({ page }) => {
  await installTauriBridge(page);
  for (const width of [600, 800, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/#/settings/sync");
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(false);
    const settingsTab = page.getByRole("link", { name: "Backup & sync", exact: true }).last();
    await expect(settingsTab).toBeVisible();
    expect((await settingsTab.boundingBox())!.height).toBeLessThanOrEqual(36.01);
    const track = page.getByRole("switch", { name: "Path style addressing" });
    expect((await track.boundingBox())!.height).toBeCloseTo(20, 2);
    expect((await page.getByRole("button", { name: "Enable sync" }).boundingBox())!.height).toBeCloseTo(34, 2);
    const sidebar = page.locator("aside").getByRole("link", { name: "Overview" });
    expect((await sidebar.boundingBox())!.height).toBe(40);
    expect((await page.locator("aside").boundingBox())!.width).toBe(56);
    await page.goto("/#/settings/configuration?section=currency");
    const groupRow = page.locator('label[for="groupUSD"]').locator("xpath=..");
    await expect(groupRow).toBeVisible();
    const nextRow = groupRow.locator("xpath=following-sibling::*[1]");
    const rowPitch = (await nextRow.boundingBox())!.y - (await groupRow.boundingBox())!.y;
    expect(rowPitch).toBeLessThanOrEqual(width === 600 ? 60.01 : 40.01);
    await expect(page.locator("#hideInactive")).toHaveCount(0);
    await page.goto("/#/settings/configuration?section=sources");
    const sourceControl = page.locator(".t3-settings-source-tabs .t3-hide-inactive-source-control");
    await expect(sourceControl.locator("#hideInactive")).toBeVisible();
    expect((await sourceControl.boundingBox())!.height).toBeLessThanOrEqual(44);
    await page.goto("/#/assistant");
    const send = page.getByTestId("chat-send");
    await expect(send).toBeVisible();
    expect((await send.boundingBox())!.height).toBeCloseTo(36, 2);
  }
});

test("composer has one visible focus style that clears on blur", async ({ page }) => {
  await installTauriBridge(page);
  await page.goto("/#/assistant");
  const input = page.getByTestId("chat-input");
  const box = input.locator("xpath=../..");
  await input.focus();
  expect(await input.evaluate((node) => getComputedStyle(node).boxShadow)).toBe("none");
  await expect.poll(() => box.evaluate((node) => getComputedStyle(node).boxShadow)).toContain("0px 0px 0px 2px");
  await input.blur();
  await expect.poll(() => box.evaluate((node) => getComputedStyle(node).boxShadow)).not.toContain("0px 0px 0px 2px");
});

test("mouse session actions keep a compact menu button that hover and focus reveal", async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 800 });
  await installTauriBridge(page, undefined, true);
  await page.goto("/#/assistant");
  await page.getByRole("button", { name: "Expand chats" }).click();
  const menu = page.getByTestId("session-menu-pinned-e2e");
  await expect(menu).toBeAttached();
  expect((await menu.boundingBox())!.height).toBe(28);
  // An inactive row keeps the list quiet until the pointer or focus reaches it.
  await page.mouse.move(590, 790);
  await expect.poll(() => menu.evaluate((node) => getComputedStyle(node).opacity)).toBe("0");
  await page.getByTestId("session-item-pinned-e2e").hover();
  await expect.poll(() => menu.evaluate((node) => getComputedStyle(node).opacity)).toBe("1");
  await page.mouse.move(590, 790);
  await menu.focus();
  await expect.poll(() => menu.evaluate((node) => getComputedStyle(node).opacity)).toBe("1");
});

test("mouse date popover opens with the overview end alignment", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await installTauriBridge(page);
  await page.goto("/#/overview");
  await page.getByRole("button", { name: "Choose date range" }).click();
  await expect(page.locator("[data-radix-popper-content-wrapper] [data-align]")).toHaveAttribute("data-align", "end");
  const options = page.locator("[data-radix-popper-content-wrapper]")
    .getByRole("button", { name: /^(Last (10|30|50|100) Times|All)$/ });
  await expect(options).toHaveCount(5);
  const positions = await options.evaluateAll((buttons) => buttons.map((button) => ({
    x: button.getBoundingClientRect().x,
    y: button.getBoundingClientRect().y,
  })));
  expect(Math.max(...positions.map(({ x }) => x)) - Math.min(...positions.map(({ x }) => x))).toBeLessThanOrEqual(1);
  expect(new Set(positions.map(({ y }) => y)).size).toBe(5);
  expect((await page.locator("[data-radix-popper-content-wrapper]").boundingBox())!.width).toBeLessThan(450);
});

test("mouse cost basis column stays in normal flow", async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 800 });
  await installTauriBridge(page);
  await page.goto("/#/cost-basis");
  await expect(page.getByRole("heading", { name: "Cost basis", exact: true })).toBeVisible();
  await page.evaluate(() => {
    const wrapper = document.createElement("div");
    wrapper.className = "table-scroll";
    wrapper.innerHTML = '<table class="sticky-first-column"><thead><tr><th>Asset</th></tr></thead></table>';
    document.body.append(wrapper);
  });
  const firstCell = page.locator("body > .table-scroll th");
  await expect(firstCell).toBeVisible();
  expect(await firstCell.evaluate((node) => getComputedStyle(node).position)).toBe("static");
});

test("mouse refresh icon retains its margin below 640px", async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 800 });
  await installTauriBridge(page);
  await page.goto("/#/overview");
  const icon = page.getByRole("button", { name: "Refresh" }).locator("svg");
  await expect(icon).toBeVisible();
  expect(await icon.evaluate((node) => getComputedStyle(node).marginRight)).toBe("8px");
});

test("history snapshot rows keep their compact desktop height", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await installTauriBridge(page);
  await page.goto("/#/history");
  const row = page.getByTestId("history-snapshot-row").first();
  await expect(row).toBeVisible();
  expect((await row.boundingBox())!.height).toBeLessThanOrEqual(50);
});

test("mouse history detail stays beside the list without clipping", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await installTauriBridge(page);
  await page.goto("/#/history");
  const row = page.getByTestId("history-snapshot-row").first();
  await expect(row).toBeVisible();
  await row.click();
  const detail = page.getByTestId("history-desktop-detail");
  await expect(detail).toBeVisible();
  const listBox = (await page.locator(".fidelity-history-list").boundingBox())!;
  const detailBox = (await detail.boundingBox())!;
  expect(detailBox.x).toBeGreaterThan(listBox.x + listBox.width);
  expect(detailBox.x + detailBox.width).toBeLessThanOrEqual(1280);
});

test("mouse history delete dialog fits inside the viewport", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 500 });
  await installTauriBridge(page);
  await page.goto("/#/history");
  const detail = page.getByTestId("history-desktop-detail");
  await expect(detail).toBeVisible();
  await detail.getByRole("button", { name: "Delete", exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  expect((await dialog.boundingBox())!.width).toBeLessThanOrEqual(520);
  expect((await dialog.boundingBox())!.height).toBeLessThanOrEqual(500);
  expect(await dialog.evaluate((node) => getComputedStyle(node).maxHeight)).toBe("none");
  expect(await dialog.evaluate((node) => getComputedStyle(node).overflow)).toBe("visible");
});

test("collapsed mouse sidebar keeps its rail padding", async ({ page }) => {
  await installTauriBridge(page);
  await page.goto("/#/overview");
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  expect(await page.locator("aside nav").evaluate((node) => getComputedStyle(node).paddingLeft)).toBe("8px");
});

test("mouse settings labels keep their original native layout", async ({ page }) => {
  await installTauriBridge(page);
  for (const [route, id] of [
    ["/settings/appearance", "green-up-red-down"],
    ["/settings/configuration?section=currency", "groupUSD"],
    ["/settings/data", "exportConfigurationCheckbox"],
  ]) {
    await page.goto(`/#${route}`);
    const label = page.locator(`label[for="${id}"]`);
    await expect(label).toBeVisible();
    expect(await label.evaluate((node) => getComputedStyle(node).display)).toBe("block");
  }
});

test.describe("coarse pointer", () => {
  test.use({ isMobile: true, hasTouch: true });

  test("controls have touch targets at wide and narrow widths", async ({ page }) => {
    await installTauriBridge(page);
    for (const width of [600, 800, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/#/settings/sync");
      expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
      await expect(page.getByRole("link", { name: "Backup & sync", exact: true }).last()).toBeVisible();
      for (const control of [
        page.getByRole("link", { name: "Backup & sync", exact: true }).last(),
        page.getByRole("switch", { name: "Path style addressing" }),
        page.locator("aside").getByRole("link", { name: "Overview" }),
      ]) {
        expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(43.99);
      }
      await page.goto("/#/assistant");
      await expect(page.getByTestId("chat-send")).toBeVisible();
      expect((await page.getByTestId("chat-send").boundingBox())!.height).toBeGreaterThanOrEqual(43.99);
    }
  });
});
