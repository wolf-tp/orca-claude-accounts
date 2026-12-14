export const pollIntervals = [2, 4, 10, 20]
export const defaultRotation = Object.freeze({ threshold: 70, fallback: 95, pollAll: false, pollMinutes: 10 })

export function validateRotation({ threshold, fallback, pollAll, pollMinutes } = {}) {
  const percent = (value) => Number.isInteger(value) && value >= 1 && value <= 100
  if (!percent(threshold) || !percent(fallback) || threshold > fallback) {
    throw new Error('Set a rotation threshold and fallback from 1 to 100%, with the fallback at or above the threshold.')
  }
  if (typeof pollAll !== 'boolean' || !pollIntervals.includes(pollMinutes)) {
    throw new Error('Choose an account polling interval of 2, 4, 10 or 20 minutes.')
  }
  return { threshold, fallback, pollAll, pollMinutes }
}

export function accountUsagePercent(usage) {
  if (!usage?.ok) return null
  const meters = [usage.fiveHour?.percent, usage.sevenDay?.percent].filter(Number.isFinite)
  return meters.length ? Math.max(...meters) : null
}

export function rotationDecision(current, candidates, { threshold, fallback }) {
  const base = { threshold, next: null }
  if (!current.blocked && (current.percent == null || current.percent < threshold)) return base
  const below = (limit) => candidates.find((entry) => Number.isFinite(entry.percent) && entry.percent < limit)
  const preferred = below(threshold)
  if (preferred) return { threshold, next: preferred }
  if (!current.blocked && candidates.some((entry) => entry.unknown)) return base
  if (!current.blocked && current.percent < fallback) return { threshold: fallback, next: null }
  const emergency = current.blocked ? below(100) : null
  return { threshold: fallback, next: below(fallback) ?? emergency ?? null }
}
