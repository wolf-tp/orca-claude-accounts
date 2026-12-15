export const TOKEN_ENV_KEY = 'CLAUDE_CODE_OAUTH_TOKEN'

function shellQuote(value) {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'"
}

export function withClaudeAuth(settings, path, token, platform) {
  const next = { ...settings }
  const env = { ...settings.env }
  if (token) env[TOKEN_ENV_KEY] = token
  else delete env[TOKEN_ENV_KEY]
  if (Object.keys(env).length) next.env = env
  else delete next.env

  if (platform === 'darwin') {
    const helper = `/usr/bin/plutil -extract env.${TOKEN_ENV_KEY} raw -o - ${shellQuote(path)}`
    if (token && !Object.hasOwn(settings, 'apiKeyHelper')) next.apiKeyHelper = helper
    if (!token && settings.apiKeyHelper === helper) delete next.apiKeyHelper
  }
  return next
}
