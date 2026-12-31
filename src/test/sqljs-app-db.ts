// A real SQLite database (sql.js) with the app's init schema, served through the
// @tauri-apps/plugin-sql mock so tests run the real database.ts code path.
// Use from a test file:
//   vi.mock("@tauri-apps/plugin-sql", async () => (await import("@/test/sqljs-app-db")).pluginSqlMock)
//   vi.mock("@tauri-apps/api/core", async () => (await import("@/test/sqljs-app-db")).coreMock)
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import initSqlJs, { type Database } from "sql.js"

// The order database_path.rs applies the init scripts in.
const INIT = ["configuration", "assets_v2", "currency_rates", "asset_prices", "transactions", "chat_sessions",
  "cloud_sync", "rebalance_profiles", "alerts", "history_snapshots", "sync_state", "sync_manifest_cache",
  "sync_snapshot_state", "snapshot_edit_log", "snapshot_partial"]

type Row = Record<string, unknown>
let current: Database | undefined

export function rows(sql: string, values: unknown[] = []): Row[] {
  if (!current) throw new Error("createAppDb() first")
  const statement = current.prepare(sql)
  statement.bind(values as (string | number | null)[])
  const result: Row[] = []
  while (statement.step()) result.push(statement.getAsObject())
  statement.free()
  return result
}

export function run(sql: string, values: unknown[] = []) {
  if (!current) throw new Error("createAppDb() first")
  current.run(sql, values as never)
}

export async function createAppDb(): Promise<Database> {
  current?.close()
  const SQL = await initSqlJs()
  current = new SQL.Database()
  for (const name of INIT) current.run(readFileSync(resolve(`src-tauri/migrations/init/${name}_up.sql`), "utf8"))
  return current
}

// Every table's rows (all columns, by rowid) plus the schema, as one string.
export function dumpDatabase(): string {
  const tables = rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .map((row) => String(row.name))
  const out: Record<string, unknown> = { schema: rows("SELECT type, name, sql FROM sqlite_master ORDER BY type, name") }
  for (const table of tables) out[table] = rows(`SELECT rowid AS __rowid, * FROM "${table}" ORDER BY rowid`)
  return JSON.stringify(out)
}

export function totalChanges(): number {
  return Number(rows("SELECT total_changes() AS n")[0].n)
}

const adapter = {
  select: async (sql: string, values?: unknown[]) => rows(sql, values ?? []),
  execute: async (sql: string, values?: unknown[]) => {
    run(sql, values ?? [])
    return { rowsAffected: current!.getRowsModified() }
  },
}

export const pluginSqlMock = { default: { load: async () => adapter } }

// Plain-text stand-ins for the Rust encrypt/decrypt commands. Like the real AES-GCM-SIV
// payloads (random nonce), encrypting the same text twice gives different bytes.
let nonce = 0
let encryptHold: Promise<void> | undefined

// Makes every encrypt call wait until the returned release() is called, to hold a
// configuration save in flight.
export function holdEncrypt(): () => void {
  let release!: () => void
  encryptHold = new Promise((resolve) => { release = resolve })
  return () => { encryptHold = undefined; release() }
}

export const coreMock = {
  invoke: async (command: string, args: Record<string, unknown> = {}) => {
    if (command === "get_database_url") return "sqlite:test.db"
    if (command === "encrypt") {
      if (encryptHold) await encryptHold
      return `!ent:test:${++nonce}:${args.data}`
    }
    if (command === "decrypt") return String(args.data).replace(/^!ent:test:\d+:/, "")
    throw new Error(`Unexpected command: ${command}`)
  },
}
