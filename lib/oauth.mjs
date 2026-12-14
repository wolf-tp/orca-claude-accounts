import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, rm } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { HOME, PLATFORM } from './platform.mjs'

const run = promisify(execFile)
const LOGIN_TIMEOUT_MS = 25_000
const DEFAULT_SCOPES = 'user:profile user:inference user:sessions:claude_code'
const ACCESS_TOKEN = /^sk-ant-oat\d+-[\w-]+$/
const REFRESH_TOKEN = /^sk-ant-ort\d+-[\w-]+$/

export function importCredentials(refreshToken, scopes) {
  const token = typeof refreshToken === 'string' ? refreshToken.trim() : ''
  const granted = typeof scopes === 'string' ? scopes.trim() : ''
  if (token.length > 4096 || !REFRESH_TOKEN.test(token)) {
    throw new Error('Paste a Claude Code OAuth refresh token (sk-ant-ort…).')
  }
  if (granted.length > 500 || (granted && !/^[\w: -]+$/.test(granted))) {
    throw new Error('Enter the original OAuth scopes separated by spaces.')
  }
  return { refreshToken: token, scopes: granted || DEFAULT_SCOPES }
}

function matchingScopes(data, refreshToken) {
  const oauth = data?.claudeAiOauth
  if (oauth?.refreshToken !== refreshToken || !Array.isArray(oauth.scopes)) return ''
  return oauth.scopes.filter((scope) => typeof scope === 'string').join(' ')
}

export async function resolveImportCredentials(refreshToken, scopes, home) {
  const requested = importCredentials(refreshToken, scopes)
  if (typeof scopes === 'string' && scopes.trim()) return requested
  if (PLATFORM === 'darwin' && home === HOME) {
    const localScopes = await run('/usr/bin/security', [
      'find-generic-password', '-w', '-s', 'Claude Code-credentials', '-a', userInfo().username
    ], { timeout: 5000 }).then(({ stdout }) => matchingScopes(JSON.parse(stdout), requested.refreshToken)).catch(() => '')
    if (localScopes) return importCredentials(requested.refreshToken, localScopes)
  }
  const localScopes = await readFile(join(home, '.claude', '.credentials.json'), 'utf8')
    .then((json) => matchingScopes(JSON.parse(json), requested.refreshToken)).catch(() => '')
  return localScopes ? importCredentials(requested.refreshToken, localScopes) : requested
}

function rotatedCredentials(data, previous) {
  const { accessToken, refreshToken, expiresAt, scopes } = data?.claudeAiOauth ?? {}
  if (typeof accessToken !== 'string' || !ACCESS_TOKEN.test(accessToken) ||
      typeof refreshToken !== 'string' || !REFRESH_TOKEN.test(refreshToken) ||
      refreshToken === previous || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null
  return { accessToken, refreshToken, expiresAt, scopes: Array.isArray(scopes) ? scopes.join(' ') : null }
}

async function readStage(dir, keychainArgs, previous, execute) {
  if (keychainArgs) {
    try {
      const { stdout } = await execute('/usr/bin/security', ['find-generic-password', '-w', ...keychainArgs], { timeout: 5000 })
      const pair = rotatedCredentials(JSON.parse(stdout), previous)
      if (pair) return pair
    } catch {
      // Claude Code documents a file fallback when Keychain is unavailable.
    }
  }
  try {
    return rotatedCredentials(JSON.parse(await readFile(join(dir, '.credentials.json'), 'utf8')), previous)
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    return null
  }
}

async function login(dir, credentials, execute) {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: dir }
  for (const name of Object.keys(env)) {
    if (name.startsWith('ANTHROPIC_') || /^CLAUDE_CODE_(?:OAUTH_|USE_)/.test(name)) delete env[name]
  }
  env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN = credentials.refreshToken
  env.CLAUDE_CODE_OAUTH_SCOPES = credentials.scopes
  const options = { cwd: dir, env, timeout: LOGIN_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 256 * 1024, windowsHide: true }
  try {
    await execute('claude', ['auth', 'login', '--claudeai'], options)
  } catch (error) {
    if (error.code !== 'ENOENT' || PLATFORM === 'win32') throw error
    await execute(join(HOME, '.local', 'bin', 'claude'), ['auth', 'login', '--claudeai'], options)
  }
}

function exchangeFailure(error) {
  const output = `${error?.stderr ?? ''}\n${error?.stdout ?? ''}`
  if (/invalid_scope|scope mismatch/i.test(output)) {
    return new Error('Claude rejected the OAuth scopes. Paste the exact scopes issued with this refresh token.')
  }
  if (/invalid_grant|(?:refresh token|oauth token).{0,50}(?:revoked|expired|invalid)/i.test(output)) {
    return Object.assign(new Error('Claude rejected the refresh token. Replace it in this account.'), { rejected: true })
  }
  if (error?.code === 'ENOENT') return new Error('Claude Code CLI was not found. Install it and try again.')
  return new Error('Could not refresh Claude OAuth. Check the network and original OAuth scopes.')
}

/** Leave successful staging credentials in place until the secure store accepts them. */
export async function exchangeOAuth(root, credentials, { execute = run, recoverOnly = false } = {}) {
  const key = credentials.refreshToken
  const dir = join(root, 'oauth-exchange', createHash('sha256').update(key).digest('hex'))
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const profile = await realpath(dir)
  const suffix = createHash('sha256').update(profile).digest('hex').slice(0, 8)
  // The profile-specific service identifies the item. Claude Code can name the
  // item account differently from the username of the Orca worker.
  const keychainArgs = PLATFORM === 'darwin'
    ? ['-s', `Claude Code-credentials-${suffix}`]
    : null
  let pair = await readStage(profile, keychainArgs, key, execute)
  if (!pair && recoverOnly) throw new Error('No recoverable Claude OAuth exchange was found.')
  let failed
  if (!pair) {
    try {
      await login(profile, credentials, execute)
    } catch (error) {
      failed = error
    }
    pair = await readStage(profile, keychainArgs, key, execute)
  }
  if (!pair) throw exchangeFailure(failed)
  return {
    pair: { ...pair, scopes: pair.scopes || credentials.scopes },
    async clearStage() {
      if (keychainArgs) {
        try {
          await execute('/usr/bin/security', ['delete-generic-password', ...keychainArgs], { timeout: 5000 })
        } catch (error) {
          if (!/could not be found/i.test(error.stderr ?? '')) {
            throw new Error('Could not clear the temporary Claude Keychain entry.')
          }
        }
      }
      await rm(profile, { recursive: true, force: true })
    }
  }
}
