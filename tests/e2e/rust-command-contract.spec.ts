import { expect, test } from "@playwright/test";
import { installTauriBridge } from "./tauri-bridge";

test("encryption key rotation keeps the desktop form pending until the command resolves", async ({ page }) => {
  await installTauriBridge(page);
  await page.goto("/#/settings/data?section=security");
  await expect(page.getByRole("heading", { name: "Encryption Key" })).toBeVisible();

  await page.evaluate(() => {
    const tauri = (window as any).__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    tauri.invoke = (command: string, args: unknown, ...rest: unknown[]) => {
      if (command !== "rotate_encryption_key") return invoke(command, args, ...rest);
      (window as any).__rotationArgs = args;
      return new Promise<void>((resolve) => {
        (window as any).__finishRotation = resolve;
      });
    };
  });
  await page.getByPlaceholder("New encryption key (min 8 chars)").fill("new-key-123");
  await page.getByPlaceholder("Confirm new encryption key").fill("new-key-123");
  await page.getByRole("button", { name: "Update Encryption Key" }).click();
  await page.getByRole("alertdialog", { name: "Update Encryption Key" })
    .getByRole("button", { name: "Update Encryption Key" }).click();

  await expect(page.getByRole("button", { name: "Saving...", includeHidden: true })).toBeDisabled();
  expect(await page.evaluate(() => (window as any).__rotationArgs)).toEqual({ newKey: "new-key-123" });
  await page.evaluate(() => (window as any).__finishRotation());
  await expect(page.getByRole("button", { name: "Update Encryption Key" })).toBeEnabled();
  await expect(page.getByPlaceholder("New encryption key (min 8 chars)")).toHaveValue("");
});
