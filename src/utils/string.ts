export const insertEllipsis = (str: string, maxLength: number) => {
	if (str.length <= maxLength) {
		return str
	}
	if (maxLength <= 3) return '.'.repeat(Math.max(0, maxLength))

	const ellipsisLength = 3 // length of ...
	const charsToShow = maxLength - ellipsisLength
	const frontChars = Math.ceil(charsToShow / 2)
	const backChars = Math.floor(charsToShow / 2)

	const front = str.slice(0, frontChars)
	const back = backChars ? str.slice(-backChars) : ""

	return front + '...' + back
};
