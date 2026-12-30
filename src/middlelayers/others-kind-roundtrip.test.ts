import { beforeEach, describe, expect, it, vi } from "vitest"
import yaml from "yaml"
import { getDatabase, executeWrite, executeWriteWork } from "./database"
import { exportConfigurationString, getConfiguration, saveConfiguration } from "./configuration"
import { configurationFromForm, configurationToForm } from "./ui-state/config-form"

// Written against the 0.9.32 release: an Others entry carrying `kind` must keep it
// through every path an older build uses to load, edit and save configuration.
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: { data: string }) => {
    if (command === "encrypt") return `!ent:${args.data}`
    if (command === "decrypt") return args.data.replace(/^!ent:/, "")
    if (command === "encrypt_export_with_passphrase") return `!ent:v3:${args.data}`
    throw new Error(`unknown command ${command}`)
  }),
}))

vi.mock("./database", () => ({
  getDatabase: vi.fn(),
  executeWrite: vi.fn(),
  executeWriteWork: vi.fn(),
}))

const general = yaml.stringify({
  configs: { groupUSD: true, hideInactive: false },
  others: [
    { symbol: "HKD", amount: 1000, kind: "fiat", price: { kind: "manual", usd: 0.5, setAt: "2026-01-01" } },
    { symbol: "CAD", amount: 3, kind: "crypto" },
    { symbol: "NOVA", amount: 1 },
  ],
})

let writes: { sql: string; values: unknown[] }[]

beforeEach(() => {
  writes = []
  const db = {
    select: vi.fn(async () => [
      { id: "10", data: "!ent:exchanges: []\n" },
      { id: "11", data: "!ent:{}\n" },
      { id: "12", data: general },
      { id: "20", data: "!ent:brokers: []\n" },
    ]),
    execute: vi.fn(async (sql: string, values: unknown[]) => {
      writes.push({ sql, values })
      return { rowsAffected: 1 }
    }),
  }
  vi.mocked(getDatabase).mockResolvedValue(db as never)
  vi.mocked(executeWrite).mockImplementation(async (sql, values) => db.execute(sql, values ?? []))
  vi.mocked(executeWriteWork).mockImplementation(async (operation) => operation(db as never))
})

function savedGeneral() {
  const values = writes.at(-1)!.values
  const index = values.findIndex((value) => value === "12")
  return yaml.parse(String(values[index + 1])) as { others: Record<string, unknown>[] }
}

describe("Others kind survives load, edit and save", () => {
  it("keeps kind and the stored custom price through the settings form edits", async () => {
    const form = configurationToForm((await getConfiguration())!)
    // The edits the settings pages make: alias rename, amount, attachment and price all spread the row.
    const others = form.others
      .map((row, index) => index === 0 ? { ...row, alias: "Cash" } : row)
      .map((row, index) => index === 0 ? { ...row, amount: 2000 } : row)
      .map((row, index) => index === 1 ? { ...row, attachTo: { kind: "cex" as const, type: "binance", identity: "k" } } : row)
    await saveConfiguration(configurationFromForm({ ...form, others }))
    const saved = savedGeneral().others
    expect(saved[0]).toMatchObject({ symbol: "HKD", amount: 2000, alias: "Cash", kind: "fiat",
      price: { kind: "manual", usd: 0.5 } })
    expect(saved[1]).toMatchObject({ symbol: "CAD", kind: "crypto" })
    expect(saved[2]).not.toHaveProperty("kind")
  })

  it("keeps kind in a configuration export", async () => {
    const exported = await exportConfigurationString("passphrase-123")
    expect(exported).toContain("kind: fiat")
    expect(exported).toContain("kind: crypto")
  })
})
