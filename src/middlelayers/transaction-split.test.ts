import { describe, expect, it } from "vitest"
import type { Transaction } from "./types"
import { calculateCostBasis, fromStoredTransactions } from "./cost-basis"
import { plainDecimal, planSplit, splitAllocation, suggestTransferSplit } from "./transaction-split"

const at = "2026-12-01T00:00:00.000Z"
const row = (id: number, wallet: string, txnType: Transaction["txnType"], amount: number, price = 90_000, uuid = "refresh-2"): Transaction => ({
  id, assetID: id, uuid, assetType: "crypto", symbol: "BTC", wallet, amount, price, txnType, txnCreatedAt: at,
})
const part = (amount: string, txnType = "buy", price = 1) => ({ amount, txnType, price })

describe("plainDecimal", () => {
  it("writes a number as its shortest decimal without an exponent", () => {
    expect([2, 0.1, 1e-7, 1.5e-7, 1.2345e21, 123.456].map(plainDecimal))
      .toEqual(["2", "0.1", "0.0000001", "0.00000015", "1234500000000000000000", "123.456"])
  })
})

describe("planSplit", () => {
  it("accepts parts whose decimal amounts add up exactly, where float addition would not", () => {
    expect(0.1 + 0.2).not.toBe(0.3)
    expect(planSplit({ amount: 0.3 }, [part("0.1", "deposit", 5), part(" 0.20 ", "buy", 0)])).toEqual([
      { amount: "0.1", price: 5, txnType: "deposit" }, { amount: "0.2", price: 0, txnType: "buy" },
    ])
    expect(planSplit({ amount: 1.23456789 }, [part("1"), part("0.2"), part("0.03456789")])).toHaveLength(3)
    expect(planSplit({ amount: 2 }, [part("1"), part("1")])).toHaveLength(2)
  })

  it.each([
    ["a sum below the original", { amount: 2 }, [part("1"), part("0.99")], "Split amounts do not add up to the original amount"],
    ["a sum one unit of 1e-18 above the original", { amount: 2 }, [part("1"), part("1.000000000000000001")], "Split amounts do not add up to the original amount"],
    ["one part", { amount: 2 }, [part("2")], "A split needs 2 to 10 parts"],
    ["eleven parts", { amount: 1.1 }, Array.from({ length: 11 }, () => part("0.1")), "A split needs 2 to 10 parts"],
    ["a zero part", { amount: 2 }, [part("2"), part("0")], "Invalid split amount"],
    ["a negative part", { amount: 2 }, [part("3"), part("-1")], "Invalid split amount"],
    ["an exponent", { amount: 2 }, [part("1"), part("1e0")], "Invalid split amount"],
    ["a non-finite amount", { amount: 2 }, [part("1"), part("Infinity")], "Invalid split amount"],
    ["an empty amount", { amount: 2 }, [part("2"), part("")], "Invalid split amount"],
    ["a negative price", { amount: 2 }, [part("1", "buy", -1), part("1")], "Invalid transaction price"],
    ["a non-finite price", { amount: 2 }, [part("1", "buy", Number.NaN), part("1")], "Invalid transaction price"],
    ["an unknown type", { amount: 2 }, [part("1", "swap"), part("1")], "Invalid transaction type"],
    ["a non-finite original", { amount: Number.NaN }, [part("1"), part("1")], "Split amounts do not add up to the original amount"],
  ])("rejects %s", (_name, original, parts, message) => {
    expect(() => planSplit(original, parts)).toThrow(message)
  })
})

describe("splitAllocation", () => {
  it("reports the exact allocated amount and the remainder for the last part", () => {
    expect(splitAllocation(0.3, ["0.1"])).toEqual({ allocated: "0.1", remainder: "0.2" })
    expect(splitAllocation(2, ["1", "", "abc"])).toEqual({ allocated: "1", remainder: "1" })
    expect(splitAllocation(2, ["1.5", "1"])).toEqual({ allocated: "2.5", remainder: "-0.5" })
    expect(splitAllocation(2, ["2"])).toEqual({ allocated: "2", remainder: "0" })
    expect(splitAllocation(Number.NaN, ["1"])).toBeUndefined()
  })
})

describe("suggestTransferSplit", () => {
  it("suggests transfer plus new buy when the buy is clearly larger than the sell in another wallet", () => {
    const sell = row(1, "binance", "sell", 1)
    const buy = row(2, "bitget", "buy", 2)
    expect(suggestTransferSplit([sell, buy, row(3, "okx", "buy", 5, 80_000, "refresh-1")])).toEqual([{
      incoming: buy, outgoing: sell, parts: [
        { amount: "1", price: 90_000, txnType: "deposit" },
        { amount: "1", price: 90_000, txnType: "buy" },
      ],
    }])
    expect(suggestTransferSplit([row(1, "binance", "withdraw", 0.1), row(2, "bitget", "deposit", 0.3)])[0].parts)
      .toEqual([{ amount: "0.1", price: 90_000, txnType: "deposit" }, { amount: "0.2", price: 90_000, txnType: "buy" }])
  })

  it("gives only a hint when the buy is clearly smaller, and nothing inside the 1% transfer tolerance", () => {
    const sell = row(1, "binance", "sell", 2)
    const buy = row(2, "bitget", "buy", 1)
    expect(suggestTransferSplit([sell, buy])).toEqual([{ incoming: buy, outgoing: sell }])
    for (const received of [0.99, 1, 1.01]) {
      expect(suggestTransferSplit([row(1, "binance", "sell", 1), row(2, "bitget", "buy", received)])).toEqual([])
    }
    expect(suggestTransferSplit([row(1, "binance", "sell", 1), row(2, "bitget", "buy", 1.0101)])).toHaveLength(1)
  })

  it("stays silent for the same wallet, another snapshot, another asset, or an ambiguous group", () => {
    const sell = row(1, "binance", "sell", 1)
    expect(suggestTransferSplit([sell, row(2, "binance", "buy", 2)])).toEqual([])
    expect(suggestTransferSplit([sell, row(2, "bitget", "buy", 2, 90_000, "refresh-3")])).toEqual([])
    expect(suggestTransferSplit([sell, { ...row(2, "bitget", "buy", 2), symbol: "ETH" }])).toEqual([])
    expect(suggestTransferSplit([sell, { ...row(2, "bitget", "buy", 2), assetType: "stock" }])).toEqual([])
    expect(suggestTransferSplit([sell, row(2, "bitget", "buy", 2), row(3, "okx", "buy", 3)])).toEqual([])
    expect(suggestTransferSplit([sell, row(4, "okx", "sell", 1), row(2, "bitget", "buy", 2)])).toEqual([])
  })
})

// The owner's case, through the real cost-basis engine: 1 BTC bought on Binance at 60k, 1 more bought and
// everything moved to Bitget between two refreshes. The refresh only sees Binance -1 and Bitget +2.
describe("split regression through the cost-basis engine", () => {
  const stored = (rows: Transaction[]) => rows.map((item) => ({ ...item, wallet: item.wallet ?? "" }))
  const firstBuy = { ...row(1, "binance", "buy", 1, 60_000, "refresh-1"), txnCreatedAt: "2026-11-01T00:00:00.000Z" }
  const sell = row(2, "binance", "sell", 1)
  const buy = row(3, "bitget", "buy", 2)
  const run = (rows: Transaction[]) => calculateCostBasis(fromStoredTransactions(stored(rows)), { method: "FIFO" })
  // What split_local_transaction leaves behind: the original row is gone and each part has a new id.
  const applySplit = (rows: Transaction[], id: number, parts: { amount: string; price: number; txnType: string }[]) => {
    const original = rows.find((item) => item.id === id)!
    const nextId = Math.max(...rows.map((item) => item.id)) + 1
    return [...rows.filter((item) => item.id !== id), ...planSplit(original, parts).map((planned, index) => ({
      ...original, id: nextId + index, amount: Number(planned.amount), price: planned.price, txnType: planned.txnType,
    }))]
  }

  it("before the split the sell is a real disposal and the 60k basis is lost", () => {
    const result = run([firstBuy, sell, buy])
    expect(result.disposals).toHaveLength(1)
    expect(result.disposals[0]).toMatchObject({ eventId: "2", amount: 1, costBasis: 60_000, proceeds: 90_000, gainLoss: 30_000 })
    expect(result.warnings.map((warning) => warning.code)).toEqual(["possible-transfer"])
    expect(result.openLots.map(({ amount, costBasis }) => ({ amount, costBasis }))).toEqual([{ amount: 2, costBasis: 180_000 }])
  })

  it("after the suggested split and the withdraw conversion the transfer pairs and both lots keep their basis", () => {
    const [suggestion] = suggestTransferSplit([firstBuy, sell, buy])
    expect(suggestion).toMatchObject({ incoming: { id: 3 }, outgoing: { id: 2 } })
    const rows = applySplit([firstBuy, sell, buy], 3, suggestion.parts!)
      .map((item) => item.id === 2 ? { ...item, txnType: "withdraw" as const } : item)
    expect(rows.map(({ wallet, txnType, amount, txnCreatedAt, uuid }) => [wallet, txnType, amount, txnCreatedAt, uuid])).toEqual([
      ["binance", "buy", 1, "2026-11-01T00:00:00.000Z", "refresh-1"], ["binance", "withdraw", 1, at, "refresh-2"],
      ["bitget", "deposit", 1, at, "refresh-2"], ["bitget", "buy", 1, at, "refresh-2"],
    ])
    const result = run(rows)
    expect(result.disposals).toEqual([])
    expect(result.warnings).toEqual([])
    expect(result.openLots.map(({ id, amount, costBasis, acquiredAt }) => ({ id, amount, costBasis, acquiredAt }))).toEqual([
      { id: "1", amount: 1, costBasis: 60_000, acquiredAt: "2026-11-01T00:00:00.000Z" },
      { id: "5", amount: 1, costBasis: 90_000, acquiredAt: at },
    ])
    // The pairing does not depend on the order the rows are read in.
    expect(run([...rows].reverse()).warnings).toEqual([])
    expect(run([...rows].reverse()).disposals).toEqual([])
  })

  it("keeps the engine totals for an equal split and for a three-part split", () => {
    const whole = run([firstBuy, row(2, "bitget", "buy", 2)])
    const equal = run(applySplit([firstBuy, row(2, "bitget", "buy", 2)], 2,
      [{ amount: "1", price: 90_000, txnType: "buy" }, { amount: "1", price: 90_000, txnType: "buy" }]))
    const three = run(applySplit([firstBuy, row(2, "bitget", "buy", 0.3)], 2, [
      { amount: "0.1", price: 90_000, txnType: "buy" }, { amount: "0.15", price: 80_000, txnType: "buy" },
      { amount: "0.05", price: 70_000, txnType: "buy" },
    ]))
    const totals = (result: ReturnType<typeof run>) => ({
      amount: result.openLots.reduce((sum, lot) => sum + lot.amount, 0),
      costBasis: result.openLots.reduce((sum, lot) => sum + lot.costBasis, 0),
    })
    expect(equal.openLots).toHaveLength(3)
    expect(totals(equal)).toEqual(totals(whole))
    expect(equal.warnings).toEqual([])
    expect(three.openLots.map((lot) => lot.amount)).toEqual([1, 0.1, 0.15, 0.05])
    expect(totals(three).amount).toBeCloseTo(1.3, 12)
    expect(totals(three).costBasis).toBeCloseTo(60_000 + 9_000 + 12_000 + 3_500, 6)
  })
})
