// Calendar dates in the service timezone, clamped to the last day of the target month.
function nextDate(completedAt, number) {
  if (!Number.isInteger(number) || number < 1 || number >= 8) return '';
  const local = new Date(+new Date(completedAt) + 8 * 3600000);
  const month = local.getUTCMonth() + (number < 6 ? 1 : 3);
  const last = new Date(Date.UTC(local.getUTCFullYear(), month + 1, 0));
  last.setUTCDate(Math.min(local.getUTCDate(), last.getUTCDate()));
  return last.toISOString().slice(0, 10);
}
module.exports = { nextDate };
