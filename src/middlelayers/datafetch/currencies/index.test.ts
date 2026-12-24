import { afterEach, expect, it, vi } from "vitest"
import { getClientID } from "../../../utils/app"
import { sendHttpRequest } from "../utils/http"
import { ExchangeRate } from "./index"

vi.mock("../../../utils/app", () => ({
	getClientID: vi.fn(),
}))

vi.mock("../utils/http", () => ({
	sendHttpRequest: vi.fn(),
}))

afterEach(() => {
	vi.useRealTimers()
	vi.clearAllMocks()
})

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

it("requests daily currency rates with a fresh random client ID, never the install ID", async () => {
	vi.useFakeTimers()
	vi.setSystemTime(new Date("2026-10-28T12:00:00Z"))
	vi.mocked(getClientID).mockResolvedValue("client-id")
	vi.mocked(sendHttpRequest).mockResolvedValue({
		success: true,
		base: "USD",
		rates: { USD: 1, EUR: 0.9 },
	})

	await expect(new ExchangeRate().listAllCurrencyRates()).resolves.toEqual([
		{ currency: "USD", rate: 1 },
		{ currency: "EUR", rate: 0.9 },
	])
	expect(sendHttpRequest).toHaveBeenCalledWith(
		"GET",
		"https://currency-rate-api.track3.dev/api/currency-rate/2026-10-28",
		10000,
		{ "x-track3-client-id": expect.stringMatching(UUID_RE) },
	)
	expect(getClientID).not.toHaveBeenCalled()

	await new ExchangeRate().listAllCurrencyRates()
	const ids = vi.mocked(sendHttpRequest).mock.calls.map(c => (c[3] as Record<string, string>)["x-track3-client-id"])
	expect(ids).toHaveLength(2)
	expect(ids[0]).not.toBe(ids[1])
	expect(ids).not.toContain("client-id")
})
