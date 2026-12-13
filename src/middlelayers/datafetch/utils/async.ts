import bluebird from 'bluebird'
import { getMemoryCacheInstance } from './cache'

// send http request and cache the result for ttl
export async function asyncMap<K, V>(items: K[], fn: (item: K) => Promise<V>, concurrency = 1, delay = 0, ttl = 600, namespace = ""): Promise<V[]> {
	const cc = getMemoryCacheInstance("data-fetch")
	return bluebird.map(items, async item => {
		const cacheGeneration = cc.getGeneration()
		let cacheKey: string
		if (typeof item === "string") {
			cacheKey = item as string
		} else {
			cacheKey = JSON.stringify(item)
		}
		if (namespace) cacheKey = `${namespace}:${cacheKey}`

		const cacheResult = cc.getCache<V>(cacheKey)
		if (cacheResult) {
			console.debug("cache hit for data fetch")
			return cacheResult
		}

		const res = await fn(item)

		cc.setCache(cacheKey, res, ttl, cacheGeneration)
		await bluebird.delay(delay)
		return res
	}, { concurrency })
}
