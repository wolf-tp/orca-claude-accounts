import { dirname, join } from 'node:path'

export const TOKEN_ENV_KEY = 'CLAUDE_CODE_OAUTH_TOKEN'

function shellQuote(value) {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'"
}

export function helperTokenPath(path) {
  return join(dirname(path), 'orca-claude-accounts-token.json')
}

export function accountHelper(path) {
  return `/usr/bin/plutil -extract accessToken raw -o - ${shellQuote(helperTokenPath(path))}`
}

export function legacyAccountHelper(path) {
  return `/usr/bin/plutil -extract env.${TOKEN_ENV_KEY} raw -o - ${shellQuote(path)}`
}

export function withClaudeAuth(settings, path, token, platform) {
  const next = { ...settings }
  const env = { ...settings.env }
  const helper = accountHelper(path)
  const owned = settings.apiKeyHelper === helper || settings.apiKeyHelper === legacyAccountHelper(path)
  const useHelper = platform === 'darwin' && (owned || !Object.hasOwn(settings, 'apiKeyHelper'))
  if (token && !useHelper) env[TOKEN_ENV_KEY] = token
  else delete env[TOKEN_ENV_KEY]
  if (Object.keys(env).length) next.env = env
  else delete next.env

  if (useHelper) {
    if (token) next.apiKeyHelper = helper
    else if (owned) delete next.apiKeyHelper
  }
  return next
}
