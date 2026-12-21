import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { SubmissionConnection } from './SubmissionConnection'
import { DocumentConnectionItem, documentLink, type ConnectionStatus, type DocumentSessionEvidence } from './DocumentConnectionItem'
import type { SubmissionJob } from './types'
import { migrateLegacyConnections } from './connection-summary'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../../bridge/index', () => ({ invoke }))
const firstUrl = 'https://docs.qq.com/sheet/one', secondUrl = 'https://docs.qq.com/sheet/two'
const closed: DocumentSessionEvidence = { state: 'closed', browserOpen: false, authentication: 'unknown', documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: null, message: '' }
const connected: DocumentSessionEvidence = { state: 'authenticated', browserOpen: true, authentication: 'authenticated', authenticationSource: 'server', authenticationObservedAt: '2026-11-16T01:30:00Z', documentAccess: 'allowed', editPermission: 'editable', verifiedAt: '2026-11-16T01:30:00Z', documentCheckedAt: '2026-11-16T01:30:00Z', documentType: 'spreadsheet', documentIdentity: firstUrl, targetDocumentUrl: firstUrl, documentName: '集团日报', message: '' }
const recentCheckedAt = () => new Date().toISOString()
const initialSummary = { state: 'NotConnected', configRevision: 8, confirmedAt: undefined as string | undefined, documentName: undefined as string | undefined, loginExpiresAt: undefined as string | undefined }
const connectedSummary = () => ({ ...initialSummary, state: 'Connected', confirmedAt: recentCheckedAt(), documentName: '集团日报' })
let summary: typeof initialSummary
let root: Root, container: HTMLDivElement
const ready = vi.fn(), active = vi.fn(), dirty = vi.fn()
const button = (name: string, parent: ParentNode = document) => [...parent.querySelectorAll<HTMLButtonElement>('button')].find(element => element.textContent?.trim() === name)!
const click = async (element: HTMLElement) => act(async () => { element.focus(); element.click() })
const settle = async () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const change = async (value: string) => act(async () => {
  const input = container.querySelector<HTMLInputElement>('#submission-document-url')!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})
const submit = () => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
async function menu(name?: string) {
  const trigger = container.querySelector<HTMLButtonElement>('[aria-label="文档更多操作"]')!
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) }); await settle()
  if (name) { await click([...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find(element => element.textContent === name)!); await settle() }
}
function Harness({ initial = firstUrl }: { initial?: string }) {
  const [job, setJob] = useState<SubmissionJob | undefined>(initial ? { id: 'one', configRevision: 8, config: { documentUrl: initial } } : undefined)
  return <SubmissionConnection job={job} onSaved={setJob} onCreated={id => setJob({ id, config: { documentUrl: secondUrl } })} onActive={active} onDirty={dirty} onReady={ready} />
}
const mount = async (initial = firstUrl) => act(async () => root.render(<Harness initial={initial} />))
beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  summary = { ...initialSummary }
  invoke.mockReset().mockImplementation(async operation => operation === 'tencentSheet.getConnectionSummary' ? summary : closed)
  vi.spyOn(toast, 'success').mockReturnValue('success')
  vi.spyOn(toast, 'error').mockReturnValue('error')
  ready.mockClear(); active.mockClear(); dirty.mockClear()
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it.each([
  ['unconfigured', '', '连接'], ['loadingSummary', '读取连接状态…', undefined], ['notConnected', '未连接', '连接'], ['checking', '检测中…', undefined],
  ['connected', '已连接', '打开文档'], ['notLoggedIn', '需要重新登录', undefined],
  ['invalidLink', '不是表格链接', '更换文档'], ['readOnly', '只读', '打开文档'], ['accessDenied', '无编辑权限', '重新检测'],
] as [ConnectionStatus, string, string | undefined][])('renders %s in the same outline Item with exactly its primary action', async (state, badge, primary) => {
  const action = vi.fn()
  await act(async () => root.render(<DocumentConnectionItem connection={{ state, documentName: '很长的集团日报名称'.repeat(30) }} url={state === 'unconfigured' ? '' : firstUrl} draft="" editing={state === 'unconfigured'} busy={state === 'checking'} onDraft={vi.fn()} onAction={action} onCancel={vi.fn()} onCopy={vi.fn()} />))
  const item = container.querySelector<HTMLElement>('[data-slot=item]')!
  expect(item.dataset.variant).toBe('outline'); expect(item.className).toContain('h-14')
  expect(item.querySelector('[data-slot=item-media]')?.getAttribute('data-variant')).toBe('default')
  expect(item.querySelector('[data-slot=item-media] svg')?.getAttribute('class')).toContain('size-5')
  expect(item.querySelector('[data-slot=badge]')?.textContent ?? '').toBe(badge)
  const actions = [...item.querySelectorAll<HTMLButtonElement>('[data-slot=item-actions] > button')].filter(element => element.getAttribute('aria-label') !== '文档更多操作')
  expect(actions).toHaveLength(primary ? 1 : 0)
  if (primary) expect(actions[0].textContent).toBe(primary)
  if (state === 'checking') expect(item.querySelector('[data-slot=badge] [aria-label="正在检测文档连接"]')).not.toBeNull()
  if (state !== 'unconfigured') expect(item.querySelector('[aria-label="文档名称"]')?.className).toContain('truncate')
})

it('disables empty and whitespace URLs, permits a valid URL and submits once via the form', async () => {
  await mount('')
  expect(container.querySelector('input')?.placeholder).toBe('粘贴腾讯文档链接')
  expect(button('连接').disabled).toBe(true)
  await change('   '); expect(button('连接').disabled).toBe(true)
  await change(secondUrl); expect(button('连接').disabled).toBe(false)
  let resolve!: (value: { id: string }) => void
  invoke.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  await act(async () => { submit(); submit() })
  expect(invoke).toHaveBeenCalledTimes(1); expect(invoke).toHaveBeenCalledWith('tencentSheet.create', { documentUrl: secondUrl, requestId: expect.stringMatching(/^[a-f0-9]{32}$/) })
  await act(async () => resolve({ id: 'new' }))
  expect(invoke).toHaveBeenCalledWith('settings.tencentSessionVerify', { documentUrl: secondUrl, id: 'new', configRevision: 0 }, 60000)
  expect(container.querySelector('[data-connection-state=connected]')).toBeNull()
})

it('reads the Sidecar summary and uses the returned name and confirmation age', async () => {
  summary = connectedSummary()
  await mount()
  expect(invoke.mock.calls).toEqual([['tencentSheet.getConnectionSummary', { id: 'one' }]])
  expect(container.querySelector('[aria-label="文档名称"]')?.textContent).toBe('集团日报')
  expect(container.querySelector('[data-slot=badge]')?.textContent).toMatch(/已连接 · .*确认/)
  expect(ready).toHaveBeenLastCalledWith(true)
  await click(button('打开文档'))
  expect(invoke).toHaveBeenCalledWith('tencentSheet.sessionOpen', { id: 'one', documentUrl: firstUrl, configRevision: 8 }, 60000)
})
it('refreshes from Sidecar on remount and focus without probing Tencent', async () => {
  summary = connectedSummary()
  await mount()
  await act(async () => root.unmount())
  root = createRoot(container)
  invoke.mockClear()
  await mount()
  expect(ready).toHaveBeenLastCalledWith(true)
  summary = { ...initialSummary, state: 'NeedsLogin' }
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(container.querySelector('[data-connection-state=notLoggedIn]')?.textContent).toContain('需要重新登录')
  expect(invoke.mock.calls.map(([operation]) => operation)).toEqual(['tencentSheet.getConnectionSummary', 'tencentSheet.getConnectionSummary'])
})
it('keeps editing available after temporary errors and shows explicit denial from Sidecar', async () => {
  summary = connectedSummary()
  await mount()
  invoke.mockRejectedValueOnce(new Error('temporary'))
  await menu('重新检测')
  expect(container.querySelector('[data-connection-state=connected]')).not.toBeNull()
  expect(ready).toHaveBeenLastCalledWith(true)
  summary = { ...initialSummary, state: 'AccessDenied' }
  await menu('重新检测')
  expect(container.querySelector('[data-connection-state=accessDenied]')?.textContent).toContain('无编辑权限')
})
it.each([undefined, '', '   '])('uses 腾讯文档 if title retrieval returns %j', async documentName => {
  summary = { ...connectedSummary(), documentName }
  await mount()
  expect(container.querySelector('[aria-label="文档名称"]')?.textContent).toBe('腾讯文档')
  expect(container.querySelector('[data-connection-state=connected]')).not.toBeNull()
})
it('imports the original timestamp and deletes the legacy keys only after acknowledgement', async () => {
  const key = 'pa.submission.last-connection.one'
  const legacy = JSON.stringify({ revision: 8, checkedAt: connected.documentCheckedAt, documentName: '日报' })
  localStorage.setItem(key, legacy)
  localStorage.setItem('another.preference', 'keep')
  invoke.mockRejectedValueOnce(new Error('Sidecar unavailable'))
  await expect(migrateLegacyConnections(localStorage)).rejects.toThrow('Sidecar unavailable')
  expect(localStorage.getItem(key)).not.toBeNull()

  invoke.mockResolvedValueOnce({ acknowledged: false })
  await expect(migrateLegacyConnections(localStorage)).rejects.toThrow('旧连接摘要尚未确认迁移')
  expect(localStorage.getItem(key)).toBe(legacy)

  let acknowledge!: (result: { acknowledged: boolean }) => void
  invoke.mockImplementationOnce(() => new Promise(resolve => { acknowledge = resolve }))
  const migrating = migrateLegacyConnections(localStorage)
  expect(invoke).toHaveBeenLastCalledWith('tencentSheet.importConnectionSummaries', { entries: [{
    taskId: 'one', configRevision: 8, checkedAt: connected.documentCheckedAt, documentName: '日报',
  }] })
  expect(localStorage.getItem(key)).toBe(legacy)
  acknowledge({ acknowledged: true })
  await migrating
  expect(localStorage.getItem(key)).toBeNull()
  expect(localStorage.getItem('another.preference')).toBe('keep')
  invoke.mockClear()
  await migrateLegacyConnections(localStorage)
  expect(invoke).not.toHaveBeenCalled()
})
it('keeps the complete URL in the keyboard-accessible Tooltip', async () => {
  await mount()
  const title = container.querySelector<HTMLElement>('[aria-label="文档名称"]')!
  await act(async () => title.focus())
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 750)) })
  expect(document.querySelector('[role=tooltip]')?.textContent).toBe(firstUrl)
})
it('offers the three ordered actions and copies the complete URL without changing connection state', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  summary = connectedSummary(); await mount(); await menu()
  expect([...document.querySelectorAll('[role=menuitem]')].map(element => element.textContent)).toEqual(['重新检测', '更换文档', '复制链接'])
  await click([...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find(element => element.textContent === '复制链接')!)
  expect(writeText).toHaveBeenCalledWith(firstUrl)
  expect(toast.success).toHaveBeenCalledWith('链接已复制')
  expect(container.querySelector('[data-connection-state=connected]')).not.toBeNull()
})
it('can edit and cancel without changing the persisted URL, then saves with the revision and verifies the new URL', async () => {
  await mount(); await menu('更换文档')
  expect(container.querySelector<HTMLInputElement>('input')?.value).toBe(firstUrl)
  await change(secondUrl); await click(button('取消'))
  expect(container.querySelector('#submission-document-url')).toBeNull()
  expect(invoke.mock.calls.some(([operation]) => operation === 'tencentSheet.save')).toBe(false)
  await menu('更换文档'); await change(secondUrl)
  invoke.mockImplementation(async (operation, payload) => operation === 'tencentSheet.save' ? { id: 'one', configRevision: 9, config: { documentUrl: payload.config.documentUrl } } : operation === 'tencentSheet.getConnectionSummary' ? { ...initialSummary, configRevision: 9 } : connected)
  await act(async () => { submit(); submit() })
  expect(invoke.mock.calls.filter(([operation]) => operation === 'tencentSheet.save')).toHaveLength(1)
  expect(invoke).toHaveBeenCalledWith('tencentSheet.save', { id: 'one', config: { documentUrl: secondUrl }, configRevision: 8 })
  expect(invoke).toHaveBeenCalledWith('settings.tencentSessionVerify', { documentUrl: secondUrl, id: 'one', configRevision: 9 }, 60000)
})
it('retains the draft and original configuration when saving fails', async () => {
  await mount(); await menu('更换文档'); await change(secondUrl)
  invoke.mockRejectedValueOnce(new Error('配置已变化'))
  await act(async () => { submit() })
  expect(container.querySelector<HTMLInputElement>('input')?.value).toBe(secondUrl)
  expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('配置已变化'))
  await click(button('取消')); await menu('更换文档')
  expect(container.querySelector<HTMLInputElement>('input')?.value).toBe(firstUrl)
})
it('suppresses duplicate checks while showing a Spinner and no primary action', async () => {
  await mount()
  let resolve!: (value: DocumentSessionEvidence) => void
  invoke.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  const before = invoke.mock.calls.length
  await act(async () => { button('连接').click(); button('连接')?.click(); window.dispatchEvent(new Event('focus')) })
  expect(invoke.mock.calls.length).toBe(before + 1)
  expect(button('连接')).toBeUndefined(); expect(button('打开文档')).toBeUndefined()
  expect(container.querySelector('[aria-label="正在检测文档连接"]')).not.toBeNull()
  summary = connectedSummary()
  await act(async () => resolve(connected)); expect(ready).toHaveBeenLastCalledWith(true)
})
it.each([
  { reason: undefined, expectedMessage: '腾讯文档尚未登录，请先在设置中扫码登录。' },
  { reason: 'LoginExpired', expectedMessage: '腾讯文档登录已过期，请先在设置中重新登录。' },
])('shows SettingsDeepLinkHint for notLoggedIn (reason=$reason) and navigates to settings?open=tencent', async ({ reason, expectedMessage }) => {
  window.history.replaceState(null, '', '?route=daily-report&taskType=tencent_sheet_fill&loadId=sub-1')
  summary = { ...initialSummary, state: 'NeedsLogin', ...(reason ? { reason } : {}) } as typeof initialSummary
  await mount()
  expect(document.querySelector('[role=dialog]')).toBeNull()
  expect(ready).toHaveBeenLastCalledWith(false)
  const hint = container.querySelector('[data-settings-hint="tencent"]')!
  expect(hint).not.toBeNull()
  expect(hint.textContent).toContain(expectedMessage)
  await click(button('在设置中管理', hint))
  const params = new URLSearchParams(window.location.search)
  expect(params.get('route')).toBe('settings')
  expect(params.get('open')).toBe('tencent')
  expect(params.get('loadId')).toBe('sub-1')
})

it.each([
  { label: 'invalidLink', url: 'https://docs.qq.com/doc/not-a-sheet', summaryState: 'NotConnected', expectedText: '文档链接无效，请更换为腾讯文档表格的 HTTPS 分享链接。' },
  { label: 'accessDenied', url: firstUrl, summaryState: 'AccessDenied', expectedText: '当前账号没有该文档的编辑权限，请向文档所有者申请权限后重新检测。' },
  { label: 'readOnly', url: firstUrl, summaryState: 'ReadOnly', expectedText: '该文档当前为只读，请切换为可编辑或更换文档。' },
])('keeps $label errors in-module without redirecting to settings', async ({ url, summaryState, expectedText }) => {
  summary = { ...initialSummary, state: summaryState }
  await mount(url)
  expect(container.querySelector('[data-settings-hint="tencent"]')).toBeNull()
  expect(container.textContent).toContain(expectedText)
})
it('keeps the unconnected display and connect entry after an incomplete detection', async () => {
  await mount()
  invoke.mockResolvedValueOnce({ ...closed, state: 'unavailable', code: 'SessionTimeout', message: '检测超时' })
  await click(button('连接'))
  expect(container.querySelector('[data-slot=badge]')?.textContent).toBe('未连接')
  expect(ready).toHaveBeenLastCalledWith(false)
  expect(button('连接')).toBeDefined()
})
it('ignores a late connection result after the target changes or unmounts', async () => {
  let resolve!: (value: ReturnType<typeof connectedSummary>) => void
  invoke.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  const render = (url: string) => <SubmissionConnection job={{ id: 'one', config: { documentUrl: url } }} onSaved={vi.fn()} onCreated={vi.fn()} onActive={active} onDirty={dirty} onReady={ready} />
  await act(async () => root.render(render(firstUrl)))
  await act(async () => root.render(render(secondUrl)))
  await act(async () => resolve({ ...connectedSummary(), configRevision: 0 }))
  expect(container.querySelector('[data-connection-state=connected]')).toBeNull(); expect(ready).toHaveBeenLastCalledWith(false)
})
it('does not actively probe Tencent on mount or focus even when confirmation is old', async () => {
  const thirteenDaysAgo = new Date(Date.now() - 13 * 24 * 60 * 60 * 1000).toISOString()
  summary = { ...connectedSummary(), confirmedAt: thirteenDaysAgo }
  await mount()
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(invoke.mock.calls.some(([operation]) => operation === 'settings.tencentSessionVerify')).toBe(false)
  expect(container.querySelector('[data-connection-state=connected]')).not.toBeNull()
})
it('passively syncs manual-open session status on focus without starting active sessionVerify when closed', async () => {
  summary = connectedSummary()
  let browserOpen = true
  invoke.mockImplementation(async operation => {
    if (operation === 'tencentSheet.getConnectionSummary') return summary
    if (operation === 'tencentSheet.sessionOpen') return { ...closed, state: 'unverified', browserOpen: true }
    if (operation === 'settings.tencentSessionStatus') {
      if (browserOpen) summary = { ...initialSummary, state: 'NeedsLogin' }
      return { ...closed, state: browserOpen ? 'login-required' : 'closed', browserOpen }
    }
    return closed
  })
  await mount()
  await click(button('打开文档'))
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(invoke).toHaveBeenCalledWith('settings.tencentSessionStatus', { id: 'one', documentUrl: firstUrl, configRevision: 8 }, 15000)
  expect(container.querySelector('[data-connection-state=notLoggedIn]')?.textContent).toContain('需要重新登录')

  browserOpen = false
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(invoke.mock.calls.some(([operation]) => operation === 'settings.tencentSessionVerify')).toBe(false)
})
it.each(['', 'https://docs.qq.com/', 'https://docs.qq.com/doc/one', 'http://docs.qq.com/sheet/one', 'https://docs.qq.com.evil.invalid/sheet/one', 'https://user:secret@docs.qq.com/sheet/one', 'https://docs.qq.com:8080/sheet/one'])('rejects invalid or unsafe sheet URLs: %s', value => expect(documentLink(value)).toBeUndefined())
it('accepts the two existing HTTPS document hosts', () => {
  expect(documentLink(' ' + firstUrl + ' ')).toBe(firstUrl)
  expect(documentLink('https://doc.weixin.qq.com/sheet/one')).toBe('https://doc.weixin.qq.com/sheet/one')
  expect(documentLink('https://DOCS.QQ.COM:443/sheet/one')).toBe(firstUrl)
})
it('renders connected status as neutral dot + text with neutral tabular-nums tooltip and warning/error statuses as light pills with icons', async () => {
  summary = connectedSummary()
  await mount()
  const badge = container.querySelector<HTMLElement>('[data-slot=badge]')!
  expect(badge.className).not.toContain('bg-success')
  expect(badge.querySelector('.bg-emerald-500')).not.toBeNull()
  await act(async () => badge.focus())
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)) })
  const tooltip = document.querySelector<HTMLElement>('[data-slot=tooltip-content]')
  expect(tooltip).not.toBeNull()
  expect(tooltip?.className).toContain('bg-neutral-900/95')
  expect(tooltip?.className).not.toContain('bg-primary')
  expect(tooltip?.className).toContain('tabular-nums')

  summary = { ...initialSummary, state: 'NeedsLogin' }
  await act(async () => window.dispatchEvent(new Event('focus')))
  const warnBadge = container.querySelector<HTMLElement>('[data-slot=badge]')!
  expect(warnBadge.className).toContain('bg-amber-500/12')
  expect(warnBadge.querySelector('svg')).not.toBeNull()

  summary = { ...initialSummary, state: 'AccessDenied' }
  await act(async () => window.dispatchEvent(new Event('focus')))
  const errBadge = container.querySelector<HTMLElement>('[data-slot=badge]')!
  expect(errBadge.className).toContain('bg-red-500/12')
  expect(errBadge.querySelector('svg')).not.toBeNull()
})
