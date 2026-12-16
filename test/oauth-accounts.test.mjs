import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { exchangeOAuth } from '../lib/oauth.mjs'
import * as store from '../lib/store.mjs'
import { helperTokenPath, legacyAccountHelper, TOKEN_ENV_KEY } from '../lib/claude-auth-settings.mjs'

test('recovers a staged Mac OAuth pair by its unique service without exchanging again', { skip: process.platform !== 'darwin' }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'accounts-stage-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const credentials = { refreshToken: 'sk-ant-ort01-original', scopes: 'user:inference' }
  const pair = {
    accessToken: 'sk-ant-oat01-new', refreshToken: 'sk-ant-ort01-new',
    expiresAt: Date.now() + 60_000, scopes: ['user:inference']
  }
  const calls = []
  const execute = async (file, args) => {
    calls.push([file, ...args])
    assert.equal(file, '/usr/bin/security', 'staged recovery must never run login')
    assert.ok(!args.includes('-a'), 'the CLI chooses the Keychain account')
    return { stdout: JSON.stringify({ claudeAiOauth: pair }) }
  }
  const result = await exchangeOAuth(root, credentials, { execute, recoverOnly: true })
  assert.equal(result.pair.refreshToken, pair.refreshToken)
  const dir = await realpath(join(root, 'oauth-exchange', createHash('sha256').update(credentials.refreshToken).digest('hex')))
  const service = 'Claude Code-credentials-' + createHash('sha256').update(dir).digest('hex').slice(0, 8)
  assert.deepEqual(calls, [['/usr/bin/security', 'find-generic-password', '-w', '-s', service]])
  await result.clearStage()
  assert.deepEqual(calls[1], ['/usr/bin/security', 'delete-generic-password', '-s', service])
  const readMissing = async (file, args) => {
    assert.deepEqual([file, ...args], calls[0])
    throw new Error('Keychain item not found')
  }
  await assert.rejects(exchangeOAuth(root, credentials, { execute: readMissing, recoverOnly: true }),
    /No recoverable Claude OAuth exchange was found/)
})

test('imports, uses and rotates OAuth accounts, skipping a revoked refresh and exhausted quotas', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'accounts-oauth-test-'))
  const env = { ...process.env }
  const realFetch = globalThis.fetch
  t.after(async () => {
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key]
    Object.assign(process.env, env)
    globalThis.fetch = realFetch
    await rm(root, { recursive: true, force: true })
  })
  Object.assign(process.env, {
    CLAUDE_ACCOUNTS_ROOT: root,
    CLAUDE_ACCOUNTS_SECRET_BACKEND: 'file',
    CLAUDE_ACCOUNTS_SKIP_CHECK: '1',
    PATH: `${root}:${env.PATH}`,
    OAUTH_TEST_CALLS: join(root, 'calls')
  })
  const fullScopes = ['user:profile', 'user:inference', 'user:sessions:claude_code', 'user:mcp_servers']
  await mkdir(join(root, '.claude'))
  await writeFile(join(root, '.claude', '.credentials.json'), JSON.stringify({
    claudeAiOauth: { refreshToken: 'sk-ant-ort01-A0', scopes: fullScopes }
  }))
  await writeFile(join(root, 'claude'), `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const { CLAUDE_CONFIG_DIR, CLAUDE_CODE_OAUTH_REFRESH_TOKEN, CLAUDE_CODE_OAUTH_SCOPES, OAUTH_TEST_CALLS } = process.env
const [, label, generation] = /sk-ant-ort01-([ABC])(\\d+)/.exec(CLAUDE_CODE_OAUTH_REFRESH_TOKEN)
const next = Number(generation) + 1
fs.appendFileSync(OAUTH_TEST_CALLS, label + generation + '\\n')
const scopes = CLAUDE_CODE_OAUTH_SCOPES.split(' ')
if (scopes.includes('user:mcp_servers') !== (label === 'A')) {
  console.error('invalid_scope')
  process.exit(1)
}
if ((label === 'B' && next > 1) || (label === 'C' && next > 4)) {
  console.error('invalid_grant')
  process.exit(1)
}
fs.writeFileSync(path.join(CLAUDE_CONFIG_DIR, '.credentials.json'), JSON.stringify({ claudeAiOauth: {
  accessToken: 'sk-ant-oat01-' + label + next, refreshToken: 'sk-ant-ort01-' + label + next,
  expiresAt: Date.now() + 60 * 60_000, scopes
}}), { mode: 0o600 })
`, { mode: 0o700 })

  let limited = false
  let genericThrottle = false
  let weekly = {}
  const probed = []
  globalThis.fetch = async (_url, { headers }) => {
    const label = headers.Authorization.at('Bearer sk-ant-oat01-'.length)
    probed.push(label)
    if (genericThrottle) return new Response('{}', { status: 429 })
    const rejected = limited && label === 'A'
    return new Response('{}', { status: rejected ? 429 : 200, headers: {
      'anthropic-ratelimit-unified-status': rejected ? 'rejected' : 'allowed',
      'anthropic-ratelimit-unified-5h-utilization': rejected ? '1' : '0.1',
      'anthropic-ratelimit-unified-7d-utilization': String(weekly[label] ?? 0.1),
      'anthropic-ratelimit-unified-5h-reset': String(Math.floor(Date.now() / 1000) + 3600)
    } })
  }

  for (const label of ['A', 'B', 'C']) {
    await store.importRefreshAccount({ label, refreshToken: `sk-ant-ort01-${label}0` })
  }
  await store.useAccount('A')
  assert.equal(await store.readActiveToken(), 'sk-ant-oat01-A1')
  const runQuotaCheck = () => store.maintainActiveAccount({ scheduled: false })
  await runQuotaCheck()
  assert.deepEqual(probed, ['A'])
  assert.equal(await readFile(process.env.OAUTH_TEST_CALLS, 'utf8'), 'A0\nB0\nC0\n')

  const meta = await store.loadMetadata()
  for (const account of meta.accounts) {
    const secretPath = join(store.configDir(), 'tokens', account.id)
    const pair = JSON.parse(await readFile(secretPath, 'utf8'))
    assert.ok(pair.expiresAt > Date.now())
    if (account.label !== 'A') await writeFile(secretPath, JSON.stringify({ ...pair, expiresAt: 1 }))
  }
  limited = true
  await Promise.all([runQuotaCheck(), runQuotaCheck()])
  assert.equal(await store.readActiveToken(), 'sk-ant-oat01-C2')
  const state = await store.status()
  assert.equal(state.active.label, 'C')
  assert.equal(state.accounts.find((account) => account.label === 'B').refreshFailure.rejected, true)
  const calls = await readFile(process.env.OAUTH_TEST_CALLS, 'utf8')
  assert.equal(calls, 'A0\nB0\nC0\nB1\nC1\n')
  assert.doesNotMatch(await readFile(store.metadataPath(), 'utf8'), /sk-ant-(?:ort|oat)/)
  assert.doesNotMatch(await readFile(store.claudeSettingsPath(), 'utf8'), /sk-ant-ort/)

  const secretPath = join(store.configDir(), 'tokens', state.active.id)
  const pair = JSON.parse(await readFile(secretPath, 'utf8'))
  await writeFile(secretPath, JSON.stringify({ ...pair, expiresAt: 1 }))
  genericThrottle = true
  assert.equal(await runQuotaCheck(), null)
  assert.equal(await store.readActiveToken(), 'sk-ant-oat01-C3')
  assert.equal((await store.status()).active.label, 'C')
  assert.equal(await readFile(process.env.OAUTH_TEST_CALLS, 'utf8'), calls + 'C2\n')

  limited = false
  genericThrottle = false
  weekly = { A: 0.66, C: 0.72 }
  await store.updateRotation({ threshold: 70, fallback: 95, pollAll: true, pollMinutes: 4 })
  probed.length = 0
  await runQuotaCheck()
  assert.deepEqual(probed, ['C', 'A'])
  assert.equal((await store.status()).active.label, 'A')
  assert.equal((await store.status()).accounts.find((account) => account.label === 'C').usage.sevenDay.percent, 72)
  assert.ok((await store.status()).rotation.lastFullPollAt)

  probed.length = 0
  await runQuotaCheck()
  assert.deepEqual(probed, ['A'])
  await store.updateRotation({ threshold: 65, fallback: 95, pollAll: true, pollMinutes: 4 })
  assert.equal(await runQuotaCheck(), null)
  assert.equal((await store.status()).rotation.effectiveThreshold, 95)
  weekly.A = 0.95
  await runQuotaCheck()
  assert.equal((await store.status()).active.label, 'C')

  const persisted = await store.loadMetadata()
  const current = persisted.accounts.find((account) => account.id === persisted.active)
  const now = Date.now()
  current.expiresAt = now + 4 * 60_000
  current.lastQuotaPollAt = new Date(now).toISOString()
  persisted.lastFullPollAt = new Date(now - 5 * 60_000).toISOString()
  const currentPair = JSON.parse(await readFile(secretPath, 'utf8'))
  await writeFile(secretPath, JSON.stringify({ ...currentPair, expiresAt: current.expiresAt }))
  await writeFile(store.metadataPath(), JSON.stringify(persisted))

  probed.length = 0
  assert.equal(await store.maintainActiveAccount(), null)
  assert.deepEqual(probed, ['A'])
  assert.equal(await store.readActiveToken(), 'sk-ant-oat01-C4')
  const renewed = (await store.status()).active
  assert.ok(renewed.expiresAt > current.expiresAt)
  assert.equal(renewed.lastQuotaPollAt, current.lastQuotaPollAt)

  probed.length = 0
  assert.equal(await store.maintainActiveAccount(), null)
  assert.deepEqual(probed, [])
  assert.equal(await readFile(process.env.OAUTH_TEST_CALLS, 'utf8'), calls + 'C2\nC3\n')

  async function changeActiveExpiry(expiresAt) {
    const meta = await store.loadMetadata()
    const account = meta.accounts.find((entry) => entry.id === meta.active)
    account.expiresAt = expiresAt
    const pair = JSON.parse(await readFile(secretPath, 'utf8'))
    await writeFile(secretPath, JSON.stringify({ ...pair, expiresAt }))
    await writeFile(store.metadataPath(), JSON.stringify(meta))
  }

  const revokedExpiry = Date.now() + 4 * 60_000
  await changeActiveExpiry(revokedExpiry)
  assert.equal(await store.maintainActiveAccount(), null)
  assert.equal(await store.readActiveToken(), 'sk-ant-oat01-C4')
  assert.equal((await store.status()).active.refreshFailure.rejected, true)
  assert.deepEqual(probed, [])

  t.mock.method(Date, 'now', () => revokedExpiry + 1000)
  assert.equal((await store.maintainActiveAccount()).label, 'A')
  assert.equal(await store.readActiveToken(), 'sk-ant-oat01-A1')
  assert.deepEqual(probed, ['A'])
  assert.equal(await readFile(process.env.OAUTH_TEST_CALLS, 'utf8'), calls + 'C2\nC3\nC4\n')

  const revokedPair = await readFile(secretPath, 'utf8')
  await assert.rejects(store.refreshOAuthAccount('C'), /Claude rejected the refresh token/)
  assert.equal(await readFile(secretPath, 'utf8'), revokedPair)
  assert.equal(await store.readActiveToken(), 'sk-ant-oat01-A1')
  await assert.rejects(store.currentAccessToken('C'), /access token has expired/)

  await store.refreshOAuthAccount('A')
  assert.equal(await store.currentAccessToken('A'), 'sk-ant-oat01-A2')
  assert.equal(await store.readActiveToken(), 'sk-ant-oat01-A2')
  assert.equal(await readFile(process.env.OAUTH_TEST_CALLS, 'utf8'), calls + 'C2\nC3\nC4\nC4\nA1\n')
  const exchanges = await readFile(process.env.OAUTH_TEST_CALLS, 'utf8')
  await store.checkAccounts('C', { currentOnly: true })
  await assert.rejects(store.applyAccount('C'), /No current access token is available/)
  assert.equal(await store.readActiveToken(), 'sk-ant-oat01-A2')
  await store.useNone()
  await store.applyAccount('A')
  assert.equal(await store.readActiveToken(), 'sk-ant-oat01-A2')
  assert.equal(await readFile(process.env.OAUTH_TEST_CALLS, 'utf8'), exchanges)
  if (process.platform === 'darwin') {
    const readSettings = async () => JSON.parse(await readFile(store.claudeSettingsPath(), 'utf8'))
    const path = store.claudeSettingsPath()
    const { apiKeyHelper } = await readSettings()
    const tokenPath = helperTokenPath(path)
    await rm(tokenPath)
    await writeFile(path, JSON.stringify({
      apiKeyHelper: legacyAccountHelper(path), env: { [TOKEN_ENV_KEY]: 'sk-ant-oat01-A2', CUSTOM: 'keep' }
    }))
    await store.syncActiveAuthentication()
    assert.equal((await readSettings()).apiKeyHelper, apiKeyHelper)
    assert.deepEqual((await readSettings()).env, { CUSTOM: 'keep' })
    assert.equal((await stat(tokenPath)).mode & 0o777, 0o600)
    assert.equal(await store.readActiveToken(), 'sk-ant-oat01-A2')
    await store.useNone()
    const settings = await readSettings()
    assert.ok(!Object.hasOwn(settings, 'apiKeyHelper'))
    assert.equal(await store.readActiveToken(), null)
    await assert.rejects(stat(tokenPath), { code: 'ENOENT' })
  }
})

test('independent processes cannot enter the account write lock concurrently', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'accounts-lock-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const run = promisify(execFile)
  const url = new URL('../lib/store-lock.mjs', import.meta.url).href
  const program = `
    import { withStoreLock } from ${JSON.stringify(url)}
    import { appendFile } from 'node:fs/promises'
    import { join } from 'node:path'
    import { setTimeout } from 'node:timers/promises'
    const [root, processName] = process.argv.slice(1)
    const log = join(root, 'events')
    await withStoreLock(root, async () => {
      await appendFile(log, processName + ' entered\\n')
      await setTimeout(200)
      await appendFile(log, processName + ' left\\n')
    })
  `
  await Promise.all(['one', 'two'].map((name) =>
    run(process.execPath, ['--input-type=module', '-e', program, root, name], { timeout: 8000 })))
  const events = (await readFile(join(root, 'events'), 'utf8')).trim().split('\n')
  assert.equal(events.length, 4)
  assert.equal(events[0].replace('entered', 'left'), events[1])
  assert.equal(events[2].replace('entered', 'left'), events[3])
})
