// A basis point is 0.01%. The receipt limit keeps every product below MAX_SAFE_INTEGER.
function splitFeeByPercent(totalFen, basisPoints) {
  const numerators = basisPoints.map(points => totalFen * points)
  const target = Math.round(numerators.reduce((sum, value) => sum + value, 0) / 10000)
  const amounts = numerators.map(value => Math.floor(value / 10000))
  const spare = target - amounts.reduce((sum, amount) => sum + amount, 0)
  const order = numerators.map((value, index) => ({ remainder: value % 10000, index }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index)
  for (const { index } of order.slice(0, spare)) amounts[index]++
  return amounts
}
module.exports = { splitFeeByPercent }
