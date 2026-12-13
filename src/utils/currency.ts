import { CurrencyRateDetail } from '../middlelayers/types'

export function currencyWrapper(currencyInfo: CurrencyRateDetail) {
	return (valueInUsd: number) => {
		return valueInUsd * currencyInfo.rate
	}
}

export function prettyNumberToLocaleString(value: number) {
	return value.toLocaleString("en-US", {
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	})
}

// keep n digits after decimal point, value needs to > 1
// 1 => 1
// 1.23456 => 1.234
// 1.23000 => 1.23
export function prettyNumberKeepNDigitsAfterDecimalPoint(value: number, keepLen: number) {
	if (Number.isInteger(value)) {
		return "" + value
	}
	const fixed = value.toFixed(keepLen)
	if (keepLen === 0) return fixed
	const zeroSuffix = "0".repeat(keepLen)
	if (fixed.endsWith("." + zeroSuffix)) {
		const whole = fixed.slice(0, -keepLen - 1)
		return Number(whole) === 0 ? "0" : whole
	}

	return fixed.replace(/0+$/, "")
}

// pretty to show price, if price >= 1, keep 3 digits after decimal point
export function prettyPriceNumberToLocaleString(value: number) {
	if (value >= 1) {
		return prettyNumberToLocaleString(value)
	}

	// find last 0, and keep 3 digits after last 0
	const str = safeNumberToString(value)
	// +2 because of "0." at begin
	let last0 = 2
	for (let i = 0; i < str.length; i++) {
		if (str[i] === ".") {
			continue
		}
		if (str[i] !== "0") {
			last0 = i
			break
		}
	}
	// if there are over 3 0 between 0. and first non zero number, simplify 0.00000001 => 0.0(7)1
	if (last0 >= 5) {
		return str.substring(0, 3) + "(" + (last0 - 2) + ")" + str.substring(last0, last0 + 4)
	}

	return str.substring(0, last0 + 4)
}

// safe transfer number to string without scientific notation 
function safeNumberToString(inputNumber: number) {
	const text = String(inputNumber)
	const scientific = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(text)
	if (!scientific) return text
	const digits = scientific[2] + (scientific[3] ?? "")
	const point = scientific[2].length + Number(scientific[4])
	if (point <= 0) return `${scientific[1]}0.${"0".repeat(-point)}${digits}`
	return point >= digits.length
		? scientific[1] + digits + "0".repeat(point - digits.length)
		: `${scientific[1]}${digits.slice(0, point)}.${digits.slice(point)}`
}

// 1 => 1
// 1000 => 1k
// 1000000 => 1m
// ...
export function simplifyNumber(num: number) {
	const absNum = Math.abs(num)
	const isNegative = num < 0
	const abbreviations: { [k: string]: number } = {
		q: 1000000000000000,
		t: 1000000000000,
		b: 1000000000,
		m: 1000000,
		k: 1000,
	}

	const negativeWrapper = (str: string) => {
		return isNegative ? "-" + str : str
	}

	for (const abbreviation in abbreviations) {
		if (absNum >= abbreviations[abbreviation]) {
			const val = (absNum / abbreviations[abbreviation])
			if (Number.isInteger(val)) {
				return negativeWrapper(val + abbreviation)
			}
			return negativeWrapper(val.toFixed(1) + abbreviation)
		}
	}

	return negativeWrapper(absNum.toFixed(1))
}
