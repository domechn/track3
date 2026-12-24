import { PRO_API_ENDPOINT } from '@/middlelayers/configuration'
import { sendHttpRequest } from '../utils/http'

export interface StableCoinsQuerier {
	listAllStableCoins(): Promise<string[]>
}

export class StableCoinsQuery implements StableCoinsQuerier {
	async listAllStableCoins(): Promise<string[]> {
		return ["USDT", "USDC", "DAI", "FDUSD", "TUSD", "USDD", "PYUSD", "USDP", "FRAX", "LUSD", "GUSD", "BUSD"]
	}
}

// No licence needed. Sent on every refresh, so it carries no install ID (see README "Network requests").
export class RemoteStableCoinsQuery implements StableCoinsQuerier {
	private readonly queryUrl = PRO_API_ENDPOINT + "/api/coins/listStableCoins"

	async listAllStableCoins(): Promise<string[]> {
		const resp = await sendHttpRequest<{
			data: { symbol: string }[]
		}>("GET", this.queryUrl, 10000)
		return resp.data.map(d => d.symbol)
	}
}
