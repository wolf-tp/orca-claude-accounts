// What the sidebar panel may ask the worker to do. Every handler returns the fresh
// snapshot, so the panel redraws at once. Writes run one at a time on the queue
// passed in as `serial`, so two panels (or a panel and a worker command, which
// share that queue) cannot interleave their read-modify-write cycles. The CLI and
// the Manage page run in other processes and are not on this queue, so they can
// still race with the worker (this was already true before the panel existed).
//
// `store` is lib/store.mjs; tests pass a fake. Accounts are addressed by id, not
// slot, because a slot number shifts when another client removes an account.
import { readSnapshot } from './snapshot.mjs'
import { createWriteQueue } from './write-queue.mjs'

// Orca returns a handler's error message verbatim to the panel, which can run on a
// remote client. Only the messages the store writes on purpose may pass; anything
// else (file paths, Keychain output, system errors) stays in the plugin log.
const PUBLIC_MESSAGES = [
  /^label cannot be empty$/,
  /^label is longer than \d+ characters$/,
  /^that does not look like a `claude setup-token` token \(expected sk-ant-oat01-…\)$/,
  /^this token is already saved as ".+"$/,
  /^token rejected by Anthropic: .+$/,
  /^no account in slot \d+ \(\d+ configured\)$/,
  /^unknown account ".*"$/,
  /^several accounts are labeled ".+"; use the slot number$/,
  // The bare form is kept so a caller (or test) that throws the short text still passes.
  /^no stored token( for ".+"; update its token)?$/,
  /^no accounts yet; add one first$/,
  /^Paste a Claude Code OAuth refresh token \(sk-ant-ort…\)\.$/,
  /^Enter the original OAuth scopes separated by spaces\.$/,
  /^This refresh token is already assigned to an account\.$/,
  /^Claude rejected the refresh token\. Replace it in this account\.$/,
  /^Claude rejected the OAuth scopes\. Paste the exact scopes issued with this refresh token\.$/,
  /^Could not refresh Claude OAuth\. Check the network and original OAuth scopes\.$/,
  /^Could not (?:read OAuth credentials from the system secret store|save the new OAuth credentials to the system secret store\. Try again)\.$/,
  /^Claude Code CLI was not found\. Install it and try again\.$/,
  /^OAuth refresh is unavailable for this account\. Replace its refresh token or try again later\.$/,
  /^Claude Accounts is busy\. Try again shortly\.$/,
  /^Use Import refresh token to update this OAuth account\.$/,
  /^This account does not have an OAuth refresh token\.$/,
  /^Select an account first\.$/,
  /^No current access token is available\. Refresh or update it before applying\.$/,
  /^The current access token has expired\. Refresh it before copying\.$/,
  /^Could not copy the access token to the host clipboard\.$/,
  /^Set a rotation threshold and fallback from 1 to 100%, with the fallback at or above the threshold\.$/,
  /^Choose an account polling interval of 2, 4, 10 or 20 minutes\.$/
]
const SETTINGS_NOT_JSON = /^.+[\\/]settings\.json is not valid JSON; fix it before switching accounts$/
const TOKEN_SHAPE = /sk-ant-[A-Za-z0-9_-]{8,}/
export const GENERIC_MESSAGE = 'Something went wrong. Details are in the plugin log.'

export function publicMessage(error) {
  const text = typeof error?.message === 'string' ? error.message : ''
  if (TOKEN_SHAPE.test(text)) return GENERIC_MESSAGE
  if (SETTINGS_NOT_JSON.test(text)) return '~/.claude/settings.json is not valid JSON; fix it before switching accounts'
  return PUBLIC_MESSAGES.some((pattern) => pattern.test(text)) ? text : GENERIC_MESSAGE
}

export function createAccountsApi(store, { onChange = () => {}, serial = createWriteQueue(), log = () => {}, copyAccessToken } = {}) {

  const mutate = (work) => async (input = {}) => {
    await serial(() => work(input))
    const fresh = await readSnapshot(store)
    onChange(fresh)
    return fresh
  }

  // A new Error, so neither the original message nor its stack reaches the panel.
  const guarded = (handler) => async (input) => {
    try {
      return await handler(input)
    } catch (error) {
      log(`panel request failed: ${error?.message ?? error}`)
      throw new Error(publicMessage(error))
    }
  }

  const handlers = {
    'accounts.list': () => readSnapshot(store),
    'accounts.use': mutate(({ id }) => store.useAccount(id)),
    'accounts.apply': mutate(({ id }) => store.applyAccount(id)),
    'accounts.useNone': mutate(() => store.useNone()),
    'accounts.check': mutate(({ id }) => store.checkAccounts(id)),
    'accounts.inspect': async ({ id } = {}) => {
      if (typeof id !== 'string' || !id.trim()) throw new Error('Select an account first.')
      const [account] = await serial(() => store.checkAccounts(id, { currentOnly: true }))
      const { state, orgId, at } = account.lastCheck
      const snapshot = await readSnapshot(store)
      onChange(snapshot)
      return {
        ...snapshot,
        inspection: {
          state, at, tokenUpdatedAt: account.tokenUpdatedAt ?? null,
          orgId: orgId ?? null, email: orgId && orgId === account.orgId ? account.email ?? null : null
        }
      }
    },
    'accounts.usage': mutate(({ id }) => store.refreshUsage(id)),
    'accounts.rotation': mutate((input) => store.updateRotation(input)),
    'accounts.add': mutate(({ label, token }) => store.addAccount(label, token)),
    'accounts.importRefresh': mutate(({ id, label, refreshToken, scopes }) =>
      store.importRefreshAccount({ id, label, refreshToken, scopes })),
    'accounts.refreshToken': mutate(({ id }) => store.refreshOAuthAccount(id)),
    'accounts.copyToken': async ({ id } = {}) => {
      await serial(async () => copyAccessToken(await store.currentAccessToken(id)))
      return readSnapshot(store)
    },
    'accounts.updateToken': mutate(({ id, token }) => store.updateToken(id, token)),
    'accounts.rename': mutate(({ id, label }) => store.renameAccount(id, label)),
    'accounts.remove': mutate(({ id }) => store.removeAccount(id))
  }
  return Object.fromEntries(Object.entries(handlers).map(([name, handler]) => [name, guarded(handler)]))
}
