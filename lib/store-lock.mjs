import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'

const WAIT_MS = 45_000
const EMPTY_LEASE_MS = 5_000

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code !== 'ESRCH'
  }
}

async function reclaim(path) {
  const [owner] = await readdir(path)
  if (!owner) {
    if (Date.now() - (await stat(path)).mtimeMs > EMPTY_LEASE_MS) await rmdir(path)
    return
  }
  const match = /^(\d+)-[a-f0-9-]+$/.exec(owner)
  if (!match || alive(Number(match[1]))) return
  // Only the contender that removed this unique marker can remove the directory.
  await rm(join(path, owner))
  await rmdir(path)
}

/** Serialize all writes across the Orca worker, manager server and shell CLI. */
export async function withStoreLock(root, work) {
  await mkdir(root, { mode: 0o700, recursive: true })
  const path = join(root, '.write-lock')
  const owner = join(path, `${process.pid}-${randomUUID()}`)
  const deadline = Date.now() + WAIT_MS
  for (;;) {
    try {
      await mkdir(path, { mode: 0o700 })
      break
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      try {
        await reclaim(path)
      } catch (race) {
        if (!['ENOENT', 'ENOTEMPTY'].includes(race.code)) throw race
      }
      if (Date.now() > deadline) throw new Error('Claude Accounts is busy. Try again shortly.')
      await setTimeout(100)
    }
  }
  try {
    await writeFile(owner, '', { flag: 'wx', mode: 0o600 })
    return await work()
  } finally {
    await rm(owner, { force: true })
    await rmdir(path)
  }
}
