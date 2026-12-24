import { CurrencyRate } from '../types'
import { sendHttpRequest } from '../utils/http'

export interface CurrencyRateQuerier {
	listAllCurrencyRates(): Promise<CurrencyRate[]>
}

export class ExchangeRate implements CurrencyRateQuerier {

	// Always-on rate refresh. The server rejects requests without x-track3-client-id, so each
	// request sends a fresh random UUID, never the persistent install ID (see README "Network requests").
	private readonly queryUrl = "https://currency-rate-api.track3.dev/api/currency-rate/"
	async listAllCurrencyRates(): Promise<CurrencyRate[]> {
		const currentDate = new Date().toISOString().split('T')[0]
		const resp = await sendHttpRequest<{
			success: boolean,
			base: string,
			rates: {
				[key: string]: number
			}
		}>("GET", this.queryUrl + currentDate, 10000, {
			"x-track3-client-id": globalThis.crypto.randomUUID(),
		})
		if (!resp.success) {
			throw new Error("Failed to fetch currency rates")
		}

		const usd = "USD"
		const usdRate = resp.rates[usd]
		if (!usdRate) {
			throw new Error("Failed to fetch USD currency rates")
		}

		let usdBasedRates = resp.rates
		const base = resp.base
		// convert rates' base into usd
		if (base !== usd) {

			usdBasedRates = Object.fromEntries(
			Object.entries(resp.rates).map(([k, v]) => [k, v / usdRate]),
		)
		}

		return Object.entries(usdBasedRates).map(([currency, rate]) => ({ currency, rate }))
	}
}
