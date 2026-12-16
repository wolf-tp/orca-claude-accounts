import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withClaudeAuth } from '../lib/claude-auth-settings.mjs'

const settingsPath = "/Users/tester's home/.claude/settings.json"
const token = 'fixture-access'

test('Mac OAuth tokens have a refreshable helper and the helper survives a subsequent rotation', () => {
  const legacy = "/usr/bin/plutil -extract env.CLAUDE_CODE_OAUTH_TOKEN raw -o - '/Users/tester'\"'\"'s home/.claude/settings.json'"
  const initial = withClaudeAuth({ apiKeyHelper: legacy, env: { CUSTOM: 'keep', CLAUDE_CODE_OAUTH_TOKEN: token } }, settingsPath, token, 'darwin')
  assert.equal(initial.apiKeyHelper, "/usr/bin/plutil -extract accessToken raw -o - '/Users/tester'\"'\"'s home/.claude/orca-claude-accounts-token.json'")
  assert.deepEqual(initial.env, { CUSTOM: 'keep' })
  const next = withClaudeAuth(initial, settingsPath, 'next-access', 'darwin')
  assert.equal(next.apiKeyHelper, initial.apiKeyHelper)
  assert.deepEqual(next.env, { CUSTOM: 'keep' })
  assert.deepEqual(withClaudeAuth(next, settingsPath, null, 'darwin'), { env: { CUSTOM: 'keep' } })
})

test('an existing custom helper survives both selecting an account and default login', () => {
  const custom = { apiKeyHelper: 'existing-helper', env: { CUSTOM: 'keep' } }
  const selected = withClaudeAuth(custom, settingsPath, token, 'darwin')
  assert.equal(selected.apiKeyHelper, custom.apiKeyHelper)
  assert.deepEqual(withClaudeAuth(selected, settingsPath, null, 'darwin'), custom)
})

test('other operating systems keep the launch token configuration without a macOS helper', () => {
  assert.deepEqual(withClaudeAuth({}, settingsPath, token, 'linux'), { env: { CLAUDE_CODE_OAUTH_TOKEN: token } })
})
