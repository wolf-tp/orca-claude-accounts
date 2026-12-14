import { execFile } from 'node:child_process'
import { PLATFORM } from './platform.mjs'

const COPY_TIMEOUT_MS = 5000

export function copyToHostClipboard(value) {
  const [file, args] = PLATFORM === 'darwin' ? ['/usr/bin/pbcopy', []]
    : PLATFORM === 'win32' ? ['clip.exe', []]
      : process.env.WAYLAND_DISPLAY ? ['wl-copy', []]
        : ['xclip', ['-selection', 'clipboard']]

  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { timeout: COPY_TIMEOUT_MS, windowsHide: true }, (error) => {
      if (error) reject(new Error('Could not copy the access token to the host clipboard.'))
      else resolve()
    })
    child.stdin.on('error', () => reject(new Error('Could not copy the access token to the host clipboard.')))
    child.stdin.end(value)
  })
}
