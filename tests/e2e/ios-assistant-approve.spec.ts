import { expect, test } from "@playwright/test";
import { installTauriBridge } from "./fidelity-captures";

test.use({
  viewport: { width: 390, height: 844 },
  userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
});

test("phone approves and saves a pending assistant action", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-10-31T09:45:00.000Z"));
  await installTauriBridge(page);
  await page.goto("/");
  await page.evaluate(async () => {
    const invoke = (window as any).__e2eInvoke;
    const id = "phone-action";
    const at = "2026-10-31T09:42:00.000Z";
    const args = { kind: "asset_price_target", symbol: "BTC", assetType: "crypto", comparator: "gte",
      threshold: 70000, cooldownSeconds: 86400, enabled: true };
    const action = { kind: "pending_action", id: "action-1", toolCallId: "call-1", name: "create_alert", args,
      preview: { before: "{}", after: JSON.stringify(args) }, risk: "low", status: "pending", createdAt: at,
      expiresAt: "2026-11-10T00:00:00.000Z" };
    const payload = `!ent:e2e:${JSON.stringify({ version: 1, messages: [
      { role: "assistant", blocks: [{ kind: "text", text: "I can create the alert." }, action], at },
    ] })}`;
    await invoke("plugin:sql|execute", { query: "UPDATE configuration SET data = ? WHERE id = 994",
      values: [`!ent:e2e:${JSON.stringify({ endpoint: "https://assistant.test/v1", apiKey: "sk-e2e",
        model: "gpt-4.1", contextSize: 8192, allowActions: true })}`] });
    await invoke("plugin:sql|execute", { query: "INSERT INTO chat_sessions (id, title, createdAt, updatedAt, pinned, messageCount, preview) VALUES (?, ?, ?, ?, 0, 1, ?)",
      values: [id, "BTC alert", at, at, "I can create the alert."] });
    await invoke("plugin:fs|write_text_file", [...new TextEncoder().encode(payload)],
      { headers: { path: `/e2e/app/ai/sessions/${id}.json.ent` } });
  });
  await page.goto("/#/assistant/phone-action");
  const card = page.getByRole("region", { name: "Confirm assistant action" });
  await expect(card).toHaveAttribute("data-state", "pending");
  await card.getByRole("button", { name: "Approve" }).click();
  await expect(card).toHaveAttribute("data-state", "approved");
  await page.reload();
  await expect(card).toHaveAttribute("data-state", "approved");
});
