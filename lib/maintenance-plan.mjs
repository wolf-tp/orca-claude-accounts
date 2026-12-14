const MINUTE_MS = 60_000
const ACTIVE_QUOTA_INTERVAL_MS = 30 * MINUTE_MS
export const REFRESH_LEAD_MS = 5 * MINUTE_MS

function nextPoll(lastPoll, interval, now) {
  const previous = Date.parse(lastPoll)
  return Number.isFinite(previous) ? previous + interval : now
}

function nextCredentialCheck(account, now) {
  if (!account?.oauth) return Infinity
  const expiry = Number.isFinite(account.expiresAt) ? account.expiresAt : 0
  const { refreshFailure } = account
  if (!refreshFailure) return expiry - REFRESH_LEAD_MS

  const expiryCheck = (account.credentialCheckedAt ?? -Infinity) < expiry ? expiry : Infinity
  if (refreshFailure.rejected) return expiryCheck
  return Math.min(expiryCheck, refreshFailure.retryAt ?? now)
}

export function maintenancePlan(meta, now) {
  const active = meta.accounts.find((account) => account.id === meta.active)
  const activeAt = active
    ? nextPoll(active.lastQuotaPollAt ?? active.usage?.at, ACTIVE_QUOTA_INTERVAL_MS, now)
    : Infinity
  const allAt = meta.rotation.pollAll && meta.accounts.some((account) => account !== active)
    ? nextPoll(meta.lastFullPollAt, meta.rotation.pollMinutes * MINUTE_MS, now)
    : Infinity
  const credentialAt = nextCredentialCheck(active, now)
  const nextAt = Math.min(activeAt, allAt, credentialAt)
  return {
    pollActive: activeAt <= now,
    pollAll: allAt <= now,
    checkCredential: credentialAt <= now,
    nextAt: Number.isFinite(nextAt) ? nextAt : null
  }
}
