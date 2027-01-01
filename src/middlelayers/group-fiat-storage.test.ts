import yaml from "yaml"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/plugin-sql", async () => (await import("@/test/sqljs-app-db")).pluginSqlMock)
vi.mock("@tauri-apps/api/core", async () => (await import("@/test/sqljs-app-db")).coreMock)

import { createAppDb, dumpDatabase, holdEncrypt, rows, run, totalChanges } from "@/test/sqljs-app-db"
import { getConfiguration, getGroupFiat, importRawConfiguration, saveConfiguration, saveGroupFiat } from "./configuration"
import { configurationFromForm, configurationToForm } from "./ui-state/config-form"
import { queryCoinDataByUUID, queryLatestAssets, queryLatestAssetsPercentage } from "./charts-assets"
import {
  queryAssetsPercentageChange, queryCoinsAmountChange, queryTopCoinsPercentageChangeData, queryTopCoinsRank, queryTopNAssets,
} from "./charts-timeseries"

const range = { start: new Date("2026-01-01T00:00:00.000Z"), end: new Date("2026-01-03T00:00:00.000Z") }
// What 0.9.33's settings page writes to row 12.
const general = yaml.stringify({
  configs: { groupUSD: true, hideInactive: false },
  others: [{ symbol: "EUR", amount: 1000, kind: "fiat", kindSymbol: "EUR" }],
})

function configRows() {
  return Object.fromEntries(rows("SELECT id, data FROM configuration ORDER BY id").map((row) => [String(row.id), String(row.data)]))
}

beforeEach(async () => {
  await createAppDb()
  const assets: Array<[string, string, string, string, string, number, number, number]> = [
    ["s1", "2026-01-01T12:00:00.000Z", "others", "stock", "EUR..FIAT", 1000, 1100, 1.1],
    ["s1", "2026-01-01T12:00:00.000Z", "ibkr", "stock", "USD", 500, 500, 1],
    ["s1", "2026-01-01T12:00:00.000Z", "w", "crypto", "USDT", 300, 300, 1],
    ["s2", "2026-01-02T12:00:00.000Z", "others", "stock", "EUR..FIAT", 1000, 1200, 1.2],
    ["s2", "2026-01-02T12:00:00.000Z", "ibkr", "stock", "USD", 500, 500, 1],
    ["s2", "2026-01-02T12:00:00.000Z", "w", "crypto", "USDT", 300, 300, 1],
  ]
  for (const asset of assets) {
    run("INSERT INTO assets_v2 (uuid, createdAt, wallet, asset_type, symbol, amount, value, price) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", asset)
  }
  run(`INSERT INTO transactions (uuid, assetID, asset_type, wallet, symbol, amount, price, txnType, txnCreatedAt, createdAt, updatedAt)
    VALUES ('s1', 1, 'stock', 'others', 'EUR..FIAT', 1000, 1.1, 'buy', '2026-01-01T12:00:00.000Z', '2026-01-01T12:00:00.000Z', '2026-01-01T12:00:00.000Z')`)
  run("INSERT INTO configuration (id, data) VALUES (10, ?), (11, ?), (12, ?), (20, ?)", [
    "!ent:test:0:exchanges: []\n", "!ent:test:0:btc:\n  addresses: []\n", general, "!ent:test:0:brokers: []\n",
  ])
})

async function runEveryDisplayQuery() {
  const groupFiat = { groupFiat: true }
  await queryLatestAssets(undefined, groupFiat)
  await queryLatestAssets(range, groupFiat)
  await queryLatestAssetsPercentage(undefined, groupFiat)
  await queryLatestAssetsPercentage(range, groupFiat)
  await queryCoinDataByUUID("s2", groupFiat)
  await queryTopNAssets(range, 10, groupFiat)
  await queryAssetsPercentageChange(range, 10, groupFiat)
  await queryTopCoinsRank(range, 10, groupFiat)
  await queryTopCoinsPercentageChangeData(range, 10, groupFiat)
  await queryCoinsAmountChange("USD", range, Infinity, "fiat")
}

describe("Combine fiat into USD is display only", () => {
  it("is off for a configuration written by 0.9.33", async () => {
    expect(await getGroupFiat()).toBe(false)
  })

  it("toggling changes only row 12, and on then off restores the database exactly", async () => {
    const start = dumpDatabase()
    const startConfig = configRows()

    await saveGroupFiat(true)
    expect(await getGroupFiat()).toBe(true)
    const onConfig = configRows()
    expect({ ...onConfig, 12: undefined }).toEqual({ ...startConfig, 12: undefined })
    expect(yaml.parse(onConfig[12])).toEqual({ ...yaml.parse(general), configs: { groupUSD: true, hideInactive: false, groupFiat: true } })
    expect(JSON.parse(dumpDatabase()).assets_v2).toEqual(JSON.parse(start).assets_v2)
    expect(JSON.parse(dumpDatabase()).transactions).toEqual(JSON.parse(start).transactions)

    const changes = totalChanges()
    const onDump = dumpDatabase()
    await runEveryDisplayQuery()
    expect(totalChanges()).toBe(changes)
    expect(dumpDatabase()).toBe(onDump)

    // Saving the same value again does not write.
    await saveGroupFiat(true)
    expect(totalChanges()).toBe(changes)

    await saveGroupFiat(false)
    expect(await getGroupFiat()).toBe(false)
    expect(dumpDatabase()).toBe(start)
    expect(configRows()[12]).toBe(general)
  })

  it("does not create a settings row just to store off", async () => {
    run("DELETE FROM configuration")
    const start = dumpDatabase()
    await saveGroupFiat(false)
    expect(dumpDatabase()).toBe(start)
  })

  it("a full configuration save would rewrite the encrypted rows, which is why the switch does not use it", async () => {
    const before = configRows()
    const config = (await getConfiguration())!
    await saveConfiguration(configurationFromForm({ ...configurationToForm(config), groupFiat: true }))
    const after = configRows()
    expect(after[10]).not.toBe(before[10])
    // Only the switch writes the key: a form save keeps row 12's value.
    expect(await getGroupFiat()).toBe(false)
  })

  it("a form save keeps the stored value whatever the form carries", async () => {
    await saveGroupFiat(true)
    const form = configurationToForm((await getConfiguration())!)
    await saveConfiguration(configurationFromForm({ ...form, groupFiat: false }))
    expect(await getGroupFiat()).toBe(true)
  })

  it("import writes the imported value", async () => {
    const config = (await getConfiguration())!
    await importRawConfiguration(yaml.stringify({ ...config, configs: { ...config.configs, groupFiat: true } }))
    expect(await getGroupFiat()).toBe(true)
    await importRawConfiguration(yaml.stringify(config))
    expect(await getGroupFiat()).toBe(false)
  })

  it("survives a later settings form save on this build", async () => {
    await saveGroupFiat(true)
    const form = configurationToForm((await getConfiguration())!)
    expect(form.groupFiat).toBe(true)
    await saveConfiguration(configurationFromForm({ ...form, hideInactive: true }))
    expect(await getGroupFiat()).toBe(true)
  })

  it("is dropped (back to off) when 0.9.33 or 0.9.32 rebuilds configs from its form", async () => {
    await saveGroupFiat(true)
    const config = (await getConfiguration())!
    // 0.9.32/0.9.33 configurationFromForm: configs: { groupUSD, hideInactive }, written as-is.
    run("UPDATE configuration SET data = ? WHERE id = 12", [
      yaml.stringify({ configs: { groupUSD: config.configs.groupUSD, hideInactive: !!config.configs.hideInactive }, others: config.others }),
    ])
    expect(await getGroupFiat()).toBe(false)
  })

  describe("the switch and a settings save in flight keep both changes", () => {
    const edited = [{ symbol: "EUR", amount: 2500, kind: "fiat" as const, kindSymbol: "EUR" }]

    // Like the settings page: the form state is already loaded, and the auto-save builds the
    // configuration from it and calls saveConfiguration synchronously.
    async function loadedForm() {
      return configurationToForm((await getConfiguration())!)
    }
    function formSaveWithEditedOthers(form: Awaited<ReturnType<typeof loadedForm>>, groupFiat: boolean) {
      return saveConfiguration(configurationFromForm({ ...form, groupFiat, others: edited }))
    }

    it("toggling on while an Others edit is still saving", async () => {
      const form = await loadedForm()
      const release = holdEncrypt()
      // The form captured the switch as off when it submitted the edit.
      const formSave = formSaveWithEditedOthers(form, false)
      const toggle = saveGroupFiat(true)
      await new Promise((resolve) => setTimeout(resolve, 10))
      release()
      await Promise.all([formSave, toggle])

      const general12 = yaml.parse(configRows()[12])
      expect(general12.others).toEqual(edited)
      expect(general12.configs.groupFiat).toBe(true)
      expect(await getGroupFiat()).toBe(true)
    })

    it("toggling off while an Others edit is still saving", async () => {
      await saveGroupFiat(true)
      const form = await loadedForm()
      const release = holdEncrypt()
      const formSave = formSaveWithEditedOthers(form, true)
      const toggle = saveGroupFiat(false)
      await new Promise((resolve) => setTimeout(resolve, 10))
      release()
      await Promise.all([formSave, toggle])

      const general12 = yaml.parse(configRows()[12])
      expect(general12.others).toEqual(edited)
      expect(general12.configs.groupFiat).toBeUndefined()
      expect(await getGroupFiat()).toBe(false)
    })

    // The desktop settings page defers each auto-save behind the previous one
    // (saveChain.current.then(() => saveConfiguration(globalConfig))), with the switch value
    // captured when the save was submitted.
    function settingsPage(form: Awaited<ReturnType<typeof loadedForm>>) {
      let saveChain: Promise<void> = Promise.resolve()
      return (others: typeof edited, groupFiat: boolean) => {
        const globalConfig = configurationFromForm({ ...form, groupFiat, others })
        const save = saveChain.then(() => saveConfiguration(globalConfig))
        saveChain = save.then(() => {}, () => {})
        return save
      }
    }
    const firstEdit = [{ symbol: "EUR", amount: 1500, kind: "fiat" as const, kindSymbol: "EUR" }]

    it("toggling on while two queued Others saves are pending", async () => {
      const submit = settingsPage(await loadedForm())
      const release = holdEncrypt()
      const first = submit(firstEdit, false)
      const second = submit(edited, false)
      const toggle = saveGroupFiat(true)
      await new Promise((resolve) => setTimeout(resolve, 10))
      release()
      await Promise.all([first, second, toggle])

      const general12 = yaml.parse(configRows()[12])
      expect(general12.others).toEqual(edited)
      expect(general12.configs.groupFiat).toBe(true)
      expect(await getGroupFiat()).toBe(true)
    })

    it("toggling off while two queued Others saves are pending", async () => {
      await saveGroupFiat(true)
      const submit = settingsPage(await loadedForm())
      const release = holdEncrypt()
      const first = submit(firstEdit, true)
      const second = submit(edited, true)
      const toggle = saveGroupFiat(false)
      await new Promise((resolve) => setTimeout(resolve, 10))
      release()
      await Promise.all([first, second, toggle])

      const general12 = yaml.parse(configRows()[12])
      expect(general12.others).toEqual(edited)
      expect(general12.configs.groupFiat).toBeUndefined()
      expect(await getGroupFiat()).toBe(false)
    })

    it("a settings save submitted after the toggle keeps the toggle", async () => {
      const form = await loadedForm()
      const release = holdEncrypt()
      const toggle = saveGroupFiat(true)
      const formSave = formSaveWithEditedOthers(form, true)
      await new Promise((resolve) => setTimeout(resolve, 10))
      release()
      await Promise.all([formSave, toggle])

      const general12 = yaml.parse(configRows()[12])
      expect(general12.others).toEqual(edited)
      expect(general12.configs.groupFiat).toBe(true)
    })
  })
})
