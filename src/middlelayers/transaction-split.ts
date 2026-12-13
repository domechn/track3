import type { Transaction, TransactionType } from "./types"

// One part of a split. The amount is a plain decimal string so it reaches the backend without float drift.
export type SplitPart = { amount: string; price: number; txnType: TransactionType }
export type TransferSplitSuggestion = {
  // The buy or deposit to split, and the sell or withdraw in another wallet of the same snapshot.
  incoming: Transaction
  outgoing: Transaction
  // Set when the incoming row is clearly larger: the transferred amount plus a new buy.
  // Unset when it is clearly smaller: no split of the incoming row is suggested, only a hint.
  parts?: SplitPart[]
}

export const SPLIT_TYPES: readonly TransactionType[] = ["buy", "sell", "deposit", "withdraw"]
export const MIN_SPLIT_PARTS = 2
export const MAX_SPLIT_PARTS = 10

// Amounts are compared as integers in units of 10^-36, the same limit the backend accepts.
const SCALE = 36

function units(text: string): bigint | undefined {
  if (!/^\d+(\.\d+)?$/.test(text)) return undefined
  const [whole, fraction = ""] = text.split(".")
  return fraction.length > SCALE ? undefined : BigInt(whole + fraction.padEnd(SCALE, "0"))
}

function fromUnits(value: bigint): string {
  const digits = (value < 0n ? -value : value).toString().padStart(SCALE + 1, "0")
  const fraction = digits.slice(-SCALE).replace(/0+$/, "")
  return `${value < 0n ? "-" : ""}${digits.slice(0, -SCALE)}${fraction ? `.${fraction}` : ""}`
}

// The shortest decimal that round-trips the number, without an exponent ("1e-7" becomes "0.0000001").
export function plainDecimal(value: number): string {
  const text = String(value)
  const match = /^(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(text)
  if (!match) return text
  const digits = match[1] + (match[2] ?? "")
  const point = match[1].length + Number(match[3])
  if (point <= 0) return `0.${"0".repeat(-point)}${digits}`
  return point >= digits.length ? digits + "0".repeat(point - digits.length) : `${digits.slice(0, point)}.${digits.slice(point)}`
}

// Sum of the amounts that parse and what is left of the original, both as exact decimals.
// The remainder is negative when the amounts exceed the original; undefined when the original cannot be split.
export function splitAllocation(original: number, amounts: readonly string[]): { allocated: string; remainder: string } | undefined {
  const total = units(plainDecimal(original))
  if (total === undefined || total <= 0n) return undefined
  const allocated = amounts.reduce((sum, amount) => sum + (units(amount.trim()) ?? 0n), 0n)
  return { allocated: fromUnits(allocated), remainder: fromUnits(total - allocated) }
}

// HARD INVARIANT: the part amounts add up to the original amount, compared as exact decimals.
// Returns the parts to send to the backend, or throws when the split is not allowed.
export function planSplit(
  original: { amount: number },
  parts: readonly { amount: string; price: number; txnType: string }[],
): SplitPart[] {
  if (parts.length < MIN_SPLIT_PARTS || parts.length > MAX_SPLIT_PARTS) throw new Error("A split needs 2 to 10 parts")
  let sum = 0n
  const planned = parts.map((part) => {
    const amount = units(part.amount.trim())
    if (amount === undefined || amount <= 0n) throw new Error("Invalid split amount")
    if (!Number.isFinite(part.price) || part.price < 0) throw new Error("Invalid transaction price")
    if (!SPLIT_TYPES.includes(part.txnType as TransactionType)) throw new Error("Invalid transaction type")
    sum += amount
    return { amount: fromUnits(amount), price: part.price, txnType: part.txnType as TransactionType }
  })
  if (sum !== units(plainDecimal(original.amount))) throw new Error("Split amounts do not add up to the original amount")
  return planned
}

// Finds a transfer hidden in one refresh: for one asset in one snapshot, exactly one sell or withdraw of S
// in wallet A and exactly one buy or deposit of B in another wallet. B more than 1% above S looks like
// "transfer S + new buy (B - S)"; B more than 1% below S gets a hint only. Within 1% the cost-basis
// engine already pairs the rows, so nothing is suggested.
export function suggestTransferSplit(transactions: readonly Transaction[]): TransferSplitSuggestion[] {
  const groups = new Map<string, Transaction[]>()
  for (const row of transactions) {
    const key = `${row.uuid}\n${row.assetType}\n${row.symbol}`
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  const suggestions: TransferSplitSuggestion[] = []
  for (const rows of groups.values()) {
    const out = rows.filter((row) => row.txnType === "sell" || row.txnType === "withdraw")
    const into = rows.filter((row) => row.txnType === "buy" || row.txnType === "deposit")
    if (out.length !== 1 || into.length !== 1 || out[0].wallet === into[0].wallet) continue
    const [outgoing, incoming] = [out[0], into[0]]
    const sent = units(plainDecimal(outgoing.amount))
    const received = units(plainDecimal(incoming.amount))
    if (!sent || !received || sent <= 0n || received <= 0n) continue
    if (received * 100n > sent * 101n) {
      suggestions.push({ incoming, outgoing, parts: [
        { amount: fromUnits(sent), price: incoming.price, txnType: "deposit" },
        { amount: fromUnits(received - sent), price: incoming.price, txnType: "buy" },
      ] })
    } else if (received * 100n < sent * 99n) {
      suggestions.push({ incoming, outgoing })
    }
  }
  return suggestions
}
