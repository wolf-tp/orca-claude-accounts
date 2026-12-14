import assert from 'node:assert/strict'
import { test } from 'node:test'
import { maintenancePlan } from '../lib/maintenance-plan.mjs'

const minute = 60_000
const start = Date.parse('2026-12-14T00:00:00Z')
const iso = (time) => new Date(time).toISOString()
const expiresAt = start + 480 * minute

function state(account, rotation = {}) {
  return {
    accounts: [account], active: account.id,
    rotation: { pollAll: false, pollMinutes: 10, ...rotation },
    lastFullPollAt: iso(start)
  }
}

test('active quota is checked at 30 minutes independently of the five-minute renewal deadline', () => {
  const account = { id: 'a', oauth: true, expiresAt, lastQuotaPollAt: iso(start) }
  assert.deepEqual(maintenancePlan(state(account), start + 29 * minute), {
    pollActive: false, pollAll: false, checkCredential: false, nextAt: start + 30 * minute
  })
  assert.ok(maintenancePlan(state(account), start + 30 * minute).pollActive)
  account.lastQuotaPollAt = iso(start + 460 * minute)
  assert.equal(maintenancePlan(state(account), start + 474 * minute).nextAt, expiresAt - 5 * minute)
  const renewal = maintenancePlan(state(account), expiresAt - 5 * minute)
  assert.equal(renewal.checkCredential, true)
  assert.equal(renewal.pollActive, false)
})

test('a temporary failure retries at the earlier of backoff and expiry, then honours backoff', () => {
  const now = expiresAt - 2 * minute
  const account = {
    id: 'a', oauth: true, expiresAt, lastQuotaPollAt: iso(now),
    refreshFailure: { rejected: false, retryAt: expiresAt + 3 * minute }
  }
  assert.equal(maintenancePlan(state(account), now).nextAt, expiresAt)
  assert.equal(maintenancePlan(state(account), expiresAt).checkCredential, true)
  account.credentialCheckedAt = expiresAt
  assert.equal(maintenancePlan(state(account), expiresAt).nextAt, account.refreshFailure.retryAt)
})

test('optional all-account polling does not move forward the active quota poll', () => {
  const account = { id: 'a', oauth: true, expiresAt, lastQuotaPollAt: iso(start) }
  const meta = state(account, { pollAll: true, pollMinutes: 4 })
  meta.accounts.push({ id: 'b' })
  const result = maintenancePlan(meta, start + 4 * minute)
  assert.equal(result.pollAll, true)
  assert.equal(result.pollActive, false)
})

test('a revoked refresh with no recorded expiry is handled once', () => {
  const account = { id: 'a', oauth: true, expiresAt: null, lastQuotaPollAt: iso(start), refreshFailure: { rejected: true } }
  assert.equal(maintenancePlan(state(account), start).checkCredential, true)
  account.credentialCheckedAt = start
  assert.equal(maintenancePlan(state(account), start + 1).nextAt, start + 30 * minute)
})
