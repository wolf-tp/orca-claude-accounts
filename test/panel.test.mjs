import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'

const html = await readFile(new URL('../panel.html', import.meta.url), 'utf8')
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1])

test('both views order accounts by weekly percent used with missing values last', async () => {
  const manager = await readFile(new URL('../ui/manager.html', import.meta.url), 'utf8')
  const account = (id, percent) => ({ id, usage: { sevenDay: { percent } } })
  const accounts = Object.freeze([account('high', 100), { id: 'unknown' }, account('tied', 50),
    account('zero', 0), account('also-tied', 50), account('invalid', null)])
  for (const view of [html, manager]) {
    const source = view.match(/function sortByWeeklyUsage\(accounts\) \{[\s\S]*?^\s*\n\s*function /m)
    assert.ok(source, 'expected weekly sort function')
    const sort = vm.runInNewContext('(' + source[0].replace(/\s*function $/, '') + ')')
    assert.deepEqual(Array.from(sort(accounts), (entry) => entry.id),
      ['zero', 'tied', 'also-tied', 'high', 'unknown', 'invalid'])
  }
})

test('quota bars use the same usage bands in the panel and manager', async () => {
  const manager = await readFile(new URL('../ui/manager.html', import.meta.url), 'utf8')
  const palettes = []
  for (const view of [html, manager]) {
    const source = view.match(/function quotaBand\(used\) \{[\s\S]*?^\s*\}/m)
    assert.ok(source)
    const band = vm.runInNewContext('(' + source[0] + ')')
    for (let index = 0; index < 10; index++) {
      assert.equal(band(index * 10), index)
      assert.equal(band(index * 10 + 9.9), index)
    }
    assert.equal(band(100), 9)
    const colors = Array.from(view.matchAll(/-fill\.band-\d \{ background: (#[0-9a-f]{6}); \}/g), (match) => match[1])
    assert.equal(new Set(colors).size, 10)
    palettes.push(colors)
  }
  assert.deepEqual(palettes[0], palettes[1])
})

test('the sidebar omits missing 5-hour quota but keeps a 0% reading', () => {
  const source = scripts[0].slice(scripts[0].indexOf('function quotaBand'), scripts[0].indexOf('function rotationView'))
  const h = (tag, props, children) => ({ tag, props, children: children?.filter(Boolean), style: {} })
  const usageView = vm.runInNewContext(source + '\nusageView', { h })
  const week = { percent: 72 }
  const weekOnly = usageView({ sevenDay: week }).children
  assert.equal(weekOnly.length, 1)
  assert.equal(weekOnly[0].children[0].children[1].props.text, '72% used')
  assert.equal(weekOnly[0].children[1].children[0].style.width, '72%')
  const withFiveHour = usageView({ fiveHour: { percent: 0 }, sevenDay: week }).children
  assert.equal(withFiveHour.length, 2)
  assert.equal(withFiveHour[0].children[0].children[1].props.text, '0% used')
})

test('weekly reset stays compact in the sidebar and counts down beyond 48 hours in both views', async () => {
  const manager = await readFile(new URL('../ui/manager.html', import.meta.url), 'utf8')
  const now = Date.parse('2026-12-17T00:00:00Z')
  for (const view of [html, manager]) {
    const source = view.match(/function resetText\(iso\) \{[\s\S]*?^\s*\}/m)
    assert.ok(source, 'expected reset formatter')
    const resetText = vm.runInNewContext('(' + source[0] + ')', { Date: { parse: Date.parse, now: () => now } })
    const sidebar = view === html
    assert.equal(resetText('2026-12-19T03:07:00Z'), sidebar ? '2d 3h 7m' : 'Resets in 2d 3h 7m')
    assert.equal(resetText('2026-12-17T00:00:01Z'), sidebar ? '1m' : 'Resets in 1m')
    assert.equal(resetText('2026-12-16T23:59:59Z'), sidebar ? '0m' : 'Reset time passed')
    assert.equal(resetText('invalid'), sidebar ? '—' : 'Reset time unavailable')
  }
  assert.match(scripts[0], /var meta = \[expiryBadge\(account\), weeklyResetBadge\(account\.usage\)\]/)
})

test('the panel has exactly one inline script and it parses', () => {
  assert.equal(scripts.length, 1)
  assert.doesNotThrow(() => new vm.Script(scripts[0], { filename: 'panel.html' }))
})

test('the panel loads nothing from outside itself (browser clients cannot fetch files)', () => {
  assert.ok(!/<script[^>]*\ssrc=/i.test(html), 'no external script')
  assert.ok(!/<link[^>]*rel=["']stylesheet/i.test(html), 'no external stylesheet')
  assert.ok(!/https?:\/\//i.test(html), 'no absolute URL')
})

test('the panel never builds markup from account text', () => {
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(scripts[0]))
})

test('the panel only calls handlers the worker registers', async () => {
  const { createAccountsApi } = await import('../lib/accounts-api.mjs')
  const registered = new Set(Object.keys(createAccountsApi({})))
  // `accounts.changed` is the event the worker pushes, not a handler.
  const called = new Set(
    [...scripts[0].matchAll(/['"](accounts\.[A-Za-z]+)['"]/g)].map((match) => match[1]).filter((name) => name !== 'accounts.changed')
  )
  assert.ok(called.size > 0)
  for (const name of called) assert.ok(registered.has(name), `panel calls ${name}, which the worker does not handle`)
})

test('add routes by selected token type and OAuth requests omit untouched scopes', async () => {
  const buttons = new Map()
  const fields = new Map()
  const requests = []
  const window = { orca: { plugin: { request(name, input) {
    requests.push({ name, fields: Object.entries(input) })
    return Promise.resolve({})
  } } } }
  const document = { createElement() {
    return {
      appendChild() {},
      setAttribute(key, value) { if (key === 'id') fields.set(value, this) },
      addEventListener(event, callback) {
        if (event === 'click') buttons.set(this.textContent, callback)
        else this[event] = callback
      }
    }
  } }
  const source = scripts[0].replace('        render()\n        if (ready) {', `
        render = function () {}
        addOpen = true
        drafts['add-label'] = 'Work'
        drafts['add-token'] = 'sk-ant-ort01-fixture'
        addView()
        window.showAdd = function () { addOpen = true; drafts['add-label'] = 'Work'; addView() }
        openForm = { id: 'work', kind: 'token' }
        drafts['token-work'] = 'sk-ant-ort01-replacement'
        formFor({ id: 'work', oauth: true })
        return
        if (ready) {`)
  vm.runInNewContext(source, { window, document })
  assert.ok(fields.has('add-scopes'))
  buttons.get('Add')()
  await new Promise((resolve) => setImmediate(resolve))
  fields.get('add-token-type').value = 'access'
  fields.get('add-token-type').change()
  fields.delete('add-scopes')
  window.showAdd()
  assert.ok(!fields.has('add-scopes'), 'access-only mode must hide OAuth scopes')
  const access = fields.get('add-token')
  access.value = 'sk-ant-oat01-fixture'
  access.input()
  buttons.get('Add')()
  buttons.get('Save token')()
  assert.deepEqual(requests, [
    { name: 'accounts.importRefresh', fields: [['label', 'Work'], ['refreshToken', 'sk-ant-ort01-fixture']] },
    { name: 'accounts.add', fields: [['label', 'Work'], ['token', 'sk-ant-oat01-fixture']] },
    { name: 'accounts.importRefresh', fields: [['id', 'work'], ['refreshToken', 'sk-ant-ort01-replacement']] }
  ])
})

test('the panel listens for the event the worker pushes', async () => {
  const worker = await readFile(new URL('../main.mjs', import.meta.url), 'utf8')
  assert.ok(worker.includes("'accounts.changed'"))
  assert.ok(scripts[0].includes("'accounts.changed'"))
})

test('the panel ignores snapshots older than the newest it has seen', () => {
  assert.match(scripts[0], /\bseq\b/)
  assert.equal(scripts[0].match(/snapshot\s*=\s*fresh/g)?.length, 1, 'only the seq check assigns a snapshot')
})

test('writes wait up to Orca\'s maximum, because they queue behind a long token check', () => {
  assert.ok(!/timeoutMs:\s*30000/.test(scripts[0]), 'no 30 s default for writes')
  assert.match(scripts[0], /timeoutMs:\s*WRITE_TIMEOUT_MS/)
  assert.match(scripts[0], /WRITE_TIMEOUT_MS\s*=\s*120000/)
  assert.match(scripts[0], /accounts\.list['"],\s*\{\},\s*\{\s*timeoutMs:\s*15000/)
})

test('the panel does not re-render under a focused text field', () => {
  assert.match(scripts[0], /focusout/)
  assert.match(scripts[0], /dirty/)
})

test('a press is not lost when a redraw is waiting for the field to lose focus', () => {
  assert.match(scripts[0], /pointerIsDown/)
  assert.match(scripts[0], /['"]pointerdown['"]/)
  assert.match(scripts[0], /['"]pointerup['"]/)
  assert.match(scripts[0], /['"]pointercancel['"]/)
})

test('the panel copy makes no claim it cannot keep', () => {
  assert.ok(!html.includes('me@'), 'no email address in examples (labels are shown on remote clients)')
  assert.ok(!html.includes('It stays on this computer'))
})

test('the remove confirmation does not claim where the token lives', () => {
  assert.ok(!/deleted from this computer/.test(html))
})
