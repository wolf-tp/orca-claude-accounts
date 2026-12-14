import assert from 'node:assert/strict'
import { test } from 'node:test'
import { accountUsagePercent, defaultRotation, rotationDecision, validateRotation } from '../lib/rotation-policy.mjs'

const candidate = (percent) => ({ percent })

test('rotation uses the higher reported window and switches at the configured percent', () => {
  assert.equal(accountUsagePercent({ ok: true, fiveHour: { percent: 29 }, sevenDay: { percent: 70 } }), 70)
  assert.equal(accountUsagePercent({ ok: false, fiveHour: { percent: 5 } }), null)
  const options = [candidate(72), candidate(67)]
  assert.deepEqual(rotationDecision({ percent: 69 }, options, defaultRotation), { threshold: 70, next: null })
  assert.deepEqual(rotationDecision({ percent: 70 }, options, defaultRotation), { threshold: 70, next: options[1] })
})

test('fallback retains an account below 95 and selects the first eligible account after 95', () => {
  const options = [candidate(98), candidate(82), candidate(75)]
  assert.deepEqual(rotationDecision({ percent: 88 }, options, defaultRotation), { threshold: 95, next: null })
  assert.deepEqual(rotationDecision({ percent: 95 }, options, defaultRotation), { threshold: 95, next: options[1] })
  assert.deepEqual(rotationDecision({ percent: 100 }, [candidate(100)], defaultRotation), { threshold: 95, next: null })
})

test('unknown quota does not confirm fallback; revoked accounts do not block viable failover', () => {
  const healthy = candidate(83)
  assert.deepEqual(rotationDecision({ percent: 97 }, [{ unknown: true }, healthy], defaultRotation), { threshold: 70, next: null })
  assert.deepEqual(rotationDecision({ percent: 97 }, [{}, healthy], defaultRotation), { threshold: 95, next: healthy })
  assert.deepEqual(rotationDecision({ blocked: true }, [{ unknown: true }, healthy], defaultRotation), { threshold: 95, next: healthy })
  const almostFull = candidate(98)
  assert.deepEqual(rotationDecision({ blocked: true }, [almostFull], defaultRotation), { threshold: 95, next: almostFull })
})

test('rotations and polling are configurable within the supported ranges', () => {
  const rotation = validateRotation({ threshold: 65, fallback: 90, pollAll: true, pollMinutes: 4 })
  assert.equal(rotation.pollMinutes, 4)
  assert.equal(rotationDecision({ percent: 66 }, [candidate(64)], rotation).next.percent, 64)
  assert.throws(() => validateRotation({ ...rotation, threshold: 96 }), /threshold/i)
  assert.throws(() => validateRotation({ ...rotation, pollMinutes: 1 }), /polling/i)
})
