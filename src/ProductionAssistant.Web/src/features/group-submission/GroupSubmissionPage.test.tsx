import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { GroupSubmissionPage } from './GroupSubmissionPage'
import { configurationFixture } from './submission-configuration.test-fixture'
import { PageActiveProvider } from '../../components/layout/HeaderActionsContext'
import { settleModuleImports } from '../../test-utils/settle-module-imports'
import { invalidateWeldMonthReminderCache } from './weld-month-reminder'
import type { GroupSubmissionRunRecord, SubmissionJob } from './types'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../../bridge/index', () => ({ invoke }))
let container: HTMLDivElement, root: Root, job: SubmissionJob, tasks: { id: string; name: string; taskType: string }[], runs: GroupSubmissionRunRecord[]
const closed = { state: 'closed', browserOpen: false, authentication: 'unknown', documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: null, message: '当前没有浏览器会话。' }
const button = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find(element => element.textContent?.trim() === label)!
const tab = async (label: string) => {
  await act(async () => { button(label).focus(); button(label).click() })
  await settleModuleImports()
}
async function replaceDocument() {
  const trigger = container.querySelector<HTMLButtonElement>('[aria-label="文档更多操作"]')!
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find(element => element.textContent === '更换文档')!.click())
}
const changeUrl = async (value: string) => {
  if (!container.querySelector('#submission-document-url')) await replaceDocument()
  await act(async () => {
  const input = container.querySelector<HTMLInputElement>('#submission-document-url')!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const submit = () => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
const mount = async () => act(async () => root.render(<GroupSubmissionPage />))
beforeEach(() => {
  vi.useRealTimers()
  invalidateWeldMonthReminderCache()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(toast, 'error').mockReturnValue('error')
  job = { id: 'group', name: '现有文档', businessDate: '2026-11-10', configRevision: 8, config: { documentUrl: 'https://docs.qq.com/sheet/original', fields: [{ id: 'custom', name: '自定义指标', notion: { sourceName: '现有来源' } }], rules: { custom: { rowStep: 3 } } } }
  tasks = [{ id: 'other', name: '集团填报（只是名称）', taskType: 'daily_report' }, { id: 'group', name: '现有文档', taskType: 'tencent_sheet_fill' }]
  runs = []
  invoke.mockReset().mockImplementation(async (operation: string, payload: any) => {
    if (operation === 'automation.list') return { tasks }
    if (operation === 'tencentSheet.get') return structuredClone({ ...job, id: payload.id })
    if (operation === 'groupSubmission.getConfiguration') return configurationFixture()
    if (operation === 'tencentSheet.create') {
      job = { ...job, id: 'created', config: { ...job.config, documentUrl: payload.documentUrl } }
      return { id: 'created' }
    }
    if (operation === 'tencentSheet.save') {
      job = { ...job, configRevision: payload.configRevision + 1, config: { ...job.config, ...payload.config } }
      return structuredClone(job)
    }
    if (operation === 'tencentSheet.getConnectionSummary') return { state: 'NotConnected', configRevision: job.configRevision }
    if (operation === 'groupSubmission.getRuns') return { runs }
    if (operation === 'tencentSheet.runs') return { runs: [] }
    if (operation === 'settings.open') return { notion: { configured: true, sources: [] }, notification: { rules: [] }, version: 'test' }
    if (operation.startsWith('tencentSheet.session') || operation.startsWith('settings.tencentSession')) return closed
    throw new Error(`Unexpected operation: ${operation}`)
  })
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => {
  try {
    await act(async () => root.unmount())
    expect(container.childElementCount).toBe(0)
  } finally { container.remove(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() }
})

it('opens the left-aligned overview workbench with target document line, backend date, and no write calls', async () => {
  await mount()
  expect([...container.querySelectorAll('[role=tab]')].map(element => element.textContent)).toEqual(['概览', '记录', '配置'])
  expect(container.querySelector('[aria-label="刷新记录"]')).toBeNull()
  const panel = container.querySelector('[role=tabpanel][data-state=active]')!
  expect(panel.querySelector('[aria-label="填报状态"]')).not.toBeNull()
  expect(panel.querySelector('[aria-label="目标文档信息"]')?.textContent).toContain('现有文档')
  expect(panel.querySelector('[aria-label="目标文档信息"]')?.textContent).toContain('2026-11-10')
  expect(panel.textContent).toContain('还没有取今天的数据')
  expect(button('获取数据')).toBeDefined()
  expect(panel.textContent).not.toMatch(/尚未接入|待开发|占位|演练副本|正式表|DOM|iframe|原值|选择器/)
  expect(container.querySelector('.automation-list-page')).toBeNull()
  expect(invoke).toHaveBeenCalledWith('automation.list')
  expect(invoke).toHaveBeenCalledWith('tencentSheet.get', { id: 'group' })
  expect(invoke.mock.calls.some(([operation]) => /executeRun|authorizeConflict|write|setEnabled|backgroundTest/.test(operation))).toBe(false)
  await tab('配置')
  expect(button('配置').getAttribute('aria-selected')).toBe('true')
  expect(container.querySelector('[data-slot=item][data-variant=outline]')).not.toBeNull()
  expect(container.querySelector('[aria-label="刷新记录"]')).toBeNull()
})

it('omits the document chooser with multiple connections and retains the original connection load', async () => {
  tasks.push({ id: 'second-group', name: '另一个文档', taskType: 'tencent_sheet_fill' })
  await mount()
  expect(button('选择文档连接')).toBeUndefined()
  expect(invoke).toHaveBeenCalledWith('tencentSheet.get', { id: 'group' })
  await tab('配置')
  expect(container.querySelector('[aria-label="文档名称"]')?.textContent).toBe('腾讯文档')
})

it('loads history independently while configuration is pending', async () => {
  const normal = invoke.getMockImplementation()!
  invoke.mockImplementation((operation: string, payload: any) => operation === 'tencentSheet.get' ? new Promise(() => {}) : normal(operation, payload))
  await mount(); await tab('记录')
  expect(invoke).toHaveBeenCalledWith('groupSubmission.getRuns', { documentId: 'group' })
  expect(container.querySelector('[aria-label="集团填报历史"]')).not.toBeNull()
  expect(container.querySelector('[aria-label="刷新记录"]')).not.toBeNull()
  expect(container.querySelector('[aria-label="正在读取集团填报配置"]')).toBeNull()
})

it('shows all settings sections without secondary navigation and retains tab switching', async () => {
  await mount(); await tab('配置')
  expect(container.querySelector('nav[aria-label="填报设置"]')).toBeNull()
  expect([...container.querySelectorAll('[aria-label="集团填报设置"] h2')].map(element => element.textContent)).toEqual(['目标文档', '业务', '执行规则'])
  expect(container.querySelector('[aria-label="引用的全局连接"]')).not.toBeNull()
  expect(container.querySelectorAll('[aria-label="集团填报设置"] [data-slot=separator]')).toHaveLength(0)
  await tab('概览')
  await tab('配置')
  expect(button('配置').getAttribute('aria-selected')).toBe('true')
  expect(container.querySelector('#submission-settings-web')!.hasAttribute('hidden')).toBe(false)
  expect(container.querySelector('[aria-labelledby="business-configuration-title"]')).not.toBeNull()
})

it('saves the real document link with its revision and checks the newly saved target', async () => {
  await mount(); await tab('配置'); await changeUrl('https://docs.qq.com/sheet/new')
  expect(container.querySelector('[data-connection-state=notConnected]')).not.toBeNull()
  await act(async () => { submit() })
  expect(invoke).toHaveBeenCalledWith('tencentSheet.save', { id: 'group', config: { documentUrl: 'https://docs.qq.com/sheet/new' }, configRevision: 8 })
  expect(job.config.fields?.[0].name).toBe('自定义指标')
  expect(job.config.rules).toEqual({ custom: { rowStep: 3 } })
  expect(invoke).toHaveBeenCalledWith('settings.tencentSessionVerify', { documentUrl: 'https://docs.qq.com/sheet/new', id: 'group', configRevision: 9 }, 60000)
  expect(container.querySelector('[data-connection-state=connected]')).toBeNull()
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(invoke.mock.calls.filter(([operation]) => operation === 'settings.tencentSessionVerify')).toHaveLength(1)
})
it('returns to the configured row after save and preserves a replacement draft across tabs until cancelled', async () => {
  await mount(); await tab('配置'); await changeUrl('https://docs.qq.com/sheet/saved')
  await act(async () => { submit() })
  expect(container.querySelector('#submission-document-url')).toBeNull()
  await changeUrl('https://docs.qq.com/sheet/next-draft')
  await tab('概览'); await tab('配置')
  expect(container.querySelector<HTMLInputElement>('#submission-document-url')!.value).toBe('https://docs.qq.com/sheet/next-draft')
  expect(job.config.documentUrl).toBe('https://docs.qq.com/sheet/saved')
  await act(async () => button('取消').click())
  expect(container.querySelector('#submission-document-url')).toBeNull()
  await replaceDocument()
  expect(container.querySelector<HTMLInputElement>('#submission-document-url')!.value).toBe(job.config.documentUrl)
})

it('keeps a draft across tabs without persisting or checking the unsaved target', async () => {
  await mount(); await tab('配置'); await changeUrl('https://docs.qq.com/sheet/draft')
  await tab('概览'); await tab('配置')
  expect(container.querySelector<HTMLInputElement>('#submission-document-url')!.value).toContain('/draft')
  expect(container.querySelector('[data-connection-state=notConnected]')).not.toBeNull()
  expect(job.config.documentUrl).toContain('/original')
  expect(invoke.mock.calls.some(([operation]) => operation === 'tencentSheet.save')).toBe(false)
  expect(invoke.mock.calls.some(([operation, payload]) => (operation.startsWith('tencentSheet.session') || operation.startsWith('settings.tencentSession')) && payload?.documentUrl?.endsWith('/draft'))).toBe(false)
})

it('does not overwrite the saved target on a rejected save and blocks duplicate submissions', async () => {
  await mount(); await tab('配置'); await changeUrl('https://docs.qq.com/sheet/rejected')
  let reject!: (error: Error) => void
  invoke.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
  await act(async () => { submit(); submit() })
  expect(invoke.mock.calls.filter(([operation]) => operation === 'tencentSheet.save')).toHaveLength(1)
  expect(button('连接').disabled).toBe(true)
  expect(button('概览').disabled).toBe(false)
  await act(async () => reject(new Error('任务配置已变化，请重新打开后再修改。')))
  expect(toast.error).toHaveBeenCalledWith('任务配置已变化，请重新打开后再修改。')
  expect(job.config.documentUrl).toContain('/original')
  expect(container.querySelector('[data-connection-state=notConnected]')).not.toBeNull()
})

it('creates one persisted connection without a generic task wizard and restores it on remount', async () => {
  tasks = []
  await mount(); await tab('配置'); await changeUrl('https://docs.qq.com/sheet/new-connection')
  await act(async () => { submit(); submit() })
  expect(invoke.mock.calls.filter(([operation]) => operation === 'tencentSheet.create')).toEqual([['tencentSheet.create', { documentUrl: 'https://docs.qq.com/sheet/new-connection', requestId: expect.stringMatching(/^[a-f0-9]{32}$/) }]])
  expect(invoke).toHaveBeenCalledWith('tencentSheet.get', { id: 'created' })
  expect(container.querySelector('.automation-create-dialog')).toBeNull()
  tasks = [{ id: 'created', name: '恢复的文档', taskType: 'tencent_sheet_fill' }]
  invoke.mockClear()
  await act(async () => root.unmount()); root = createRoot(container); await mount(); await tab('配置')
  expect(invoke).toHaveBeenCalledWith('tencentSheet.get', { id: 'created' })
  expect(container.querySelector('[aria-label="文档名称"]')?.textContent).toBe('腾讯文档')
})

it('allows all tabs while a document probe runs and reuses that request when returning', async () => {
  const normal = invoke.getMockImplementation()!
  let finish!: (value: typeof closed) => void
  invoke.mockImplementation((operation, payload) => operation === 'settings.tencentSessionVerify'
    ? new Promise(resolve => { finish = resolve }) : normal(operation, payload))
  await mount(); await tab('配置')
  await act(async () => button('连接').click())
  expect(container.querySelector('[data-connection-state=checking]')).not.toBeNull()
  expect(button('添加业务').disabled).toBe(true)
  await tab('记录')
  expect(button('记录').getAttribute('aria-selected')).toBe('true')
  await tab('概览'); await tab('配置')
  expect(invoke.mock.calls.filter(([operation]) => operation === 'settings.tencentSessionVerify')).toHaveLength(1)
  await act(async () => finish(closed))
})

it('keeps the created identity when its first read fails, so retry cannot create another record', async () => {
  tasks = []; await mount(); await tab('配置'); await changeUrl('https://docs.qq.com/sheet/created')
  const normal = invoke.getMockImplementation()!
  invoke.mockImplementation((operation: string, payload: any) => operation === 'tencentSheet.get' ? Promise.reject(new Error('读取中断')) : normal(operation, payload))
  await act(async () => { submit() })
  expect(container.querySelector('[role=alert]')?.textContent).toContain('读取中断')
  expect([...container.querySelectorAll('button')].some(element => element.textContent === '保存')).toBe(false)
  invoke.mockImplementation(normal)
  await act(async () => button('重新读取文档配置').click())
  expect(invoke.mock.calls.filter(([operation]) => operation === 'tencentSheet.create')).toHaveLength(1)
  expect(container.querySelector('[aria-label="文档名称"]')?.textContent).toBe('腾讯文档')
})

it('reads existing history and opens top-11 read-only Sheet on whole-row click', async () => {
  runs = [{
    runId: 'run-1',
    planToken: 'plan-1',
    configurationRevision: 8,
    documentId: 'group',
    documentRevision: 1,
    targetDate: '2026-11-09',
    businessDateMode: 'yesterday',
    conflictPolicy: 'ask',
    trigger: 'automatic',
    status: 'uncertain',
    startedAt: '2026-11-10T08:30:00+08:00',
    finishedAt: '2026-11-10T08:30:05+08:00',
    blockingError: null,
    summary: { total: 1, attempted: 1, completed: 0, alreadySame: 0, conflictPending: 0, conflictSkipped: 0, missingData: 0, blocked: 0, failed: 0, uncertain: 1 },
    diagnostics: { closedPreviewWindow: false },
    items: [{ businessId: 'cut', businessName: '下料量', status: 'uncertain', valueText: '0', numericValue: 0, unit: '吨', errorMessage: '刷新回读未确认' }],
  }]
  await mount(); await tab('记录')
  expect(invoke).toHaveBeenCalledWith('groupSubmission.getRuns', { documentId: 'group' })
  const historyRegion = container.querySelector('[aria-label="集团填报历史"]')!
  expect(historyRegion.textContent).toContain('自动填报')
  expect(historyRegion.textContent).toContain('结果待确认')
  expect(historyRegion.textContent).not.toContain('查看详情')
  await act(async () => historyRegion.querySelector<HTMLButtonElement>('button')!.click())
  const sheet = document.querySelector('[data-slot="sheet-content"]')!
  expect(sheet).not.toBeNull()
  expect(sheet.getAttribute('data-below-titlebar')).toBe('true')
  expect(sheet.textContent).toContain('刷新回读未确认')
  expect(sheet.textContent).toContain('下料量')
  expect(sheet.textContent).toContain('0 吨')
  await act(async () => [...sheet.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('关闭'))!.click())
})

it('shows a history transport error without reporting an empty successful result and allows retry', async () => {
  await mount()
  const normal = invoke.getMockImplementation()!
  invoke.mockImplementation((operation: string, payload: any) => operation === 'groupSubmission.getRuns' ? Promise.reject(new Error('记录服务不可用')) : normal(operation, payload))
  await tab('记录')
  expect(container.querySelector('[role=alert]')?.textContent).toContain('记录服务不可用')
  expect(container.querySelector('[aria-label="集团填报历史"]')?.textContent).not.toContain('暂无执行记录')
  invoke.mockImplementation(normal)
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="刷新记录"]')!.click())
  expect(container.querySelector('[role=tabpanel][data-state=active] [role=alert]')).toBeNull()
  expect(container.querySelector('[aria-label="集团填报历史"]')?.textContent).toContain('暂无执行记录')
})

it('blocks configuration changes on an enabled task and does not expose unsupported scheduler actions', async () => {
  job.enabled = true; await mount(); await tab('配置')
  expect(container.querySelector('#submission-document-url')).toBeNull()
  const trigger = container.querySelector<HTMLButtonElement>('[aria-label="文档更多操作"]')!
  await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect([...document.querySelectorAll('[role=menuitem]')].find(element => element.textContent === '更换文档')?.getAttribute('aria-disabled')).toBe('true')
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(container.textContent).toContain('当前任务已启用')
  expect(container.querySelector('[role=switch][id=submission-auto]')).not.toBeNull()
  expect(invoke.mock.calls.some(([operation]) => operation === 'automation.setEnabled')).toBe(false)
})

it('rejects a mismatched configuration identity without starting its session and can retry', async () => {
  const normal = invoke.getMockImplementation()!
  invoke.mockImplementation((operation: string, payload: any) => operation === 'tencentSheet.get' ? Promise.resolve({ ...job, id: 'another-document' }) : normal(operation, payload))
  await mount()
  expect(container.querySelector('[role=alert]')?.textContent).toContain('文档配置响应无效')
  expect(container.querySelector('form')).toBeNull()
  expect(invoke.mock.calls.some(([operation]) => operation.startsWith('tencentSheet.session') || operation === 'settings.tencentSessionVerify')).toBe(false)
  invoke.mockImplementation(normal)
  await act(async () => button('重新读取文档配置').click())
  await tab('配置')
  expect(container.querySelector('[aria-label="文档名称"]')?.textContent).toBe('腾讯文档')
})

it('shows a list failure before offering creation and can reload without selecting another task type', async () => {
  const normal = invoke.getMockImplementation()!
  invoke.mockImplementation((operation: string, payload: any) => operation === 'automation.list' ? Promise.reject(new Error('连接列表读取失败')) : normal(operation, payload))
  await mount()
  expect(container.querySelector('[role=alert]')?.textContent).toContain('连接列表读取失败')
  expect(container.querySelector('form')).toBeNull()
  invoke.mockImplementation(normal)
  await act(async () => button('重新读取连接列表').click())
  expect(invoke).toHaveBeenCalledWith('tencentSheet.get', { id: 'group' })
  expect(invoke.mock.calls.some(([operation, payload]) => operation === 'tencentSheet.get' && payload.id === 'other')).toBe(false)
})

it('contains no in-module TencentLoginDialog or removed tencentSheet.session* references', () => {
  const modules = import.meta.glob('./*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
  for (const [file, source] of Object.entries(modules)) {
    if (file.endsWith('.test.ts') || file.endsWith('.test.tsx') || file.endsWith('/TencentLoginDialog.tsx')) continue
    expect(source, file).not.toContain('TencentLoginDialog')
    expect(source, file).not.toMatch(/tencentSheet\.session(Status|Verify|Clear|LoginBegin|LoginStatus|LoginCancel)/)
  }
})

it('supports manual date selection, invalidates planToken on date switch, and executes authorized conflict run', async () => {
  const normal = invoke.getMockImplementation()!
  invoke.mockImplementation(async (operation: string, payload: any) => {
    if (operation === 'groupSubmission.prepareRun') {
      return {
        status: 'needs_attention',
        planToken: 'plan-c12',
        expiresAt: '2099-12-31T23:59:59Z',
        configurationRevision: 0,
        targetDate: payload.targetDate ?? '2026-11-10',
        businessDateMode: 'yesterday',
        conflictPolicy: 'ask',
        trigger: 'manual',
        document: {
          documentId: 'group',
          documentRevision: 8,
          documentUrl: job.config.documentUrl,
          documentName: '现有文档',
        },
        blockingError: null,
        summary: { total: 1, readyToWrite: 0, alreadySame: 0, conflictAsk: 1, conflictSkip: 0, missingData: 0, blocked: 0 },
        items: [
          {
            businessId: 'c1',
            businessName: '下料量',
            status: 'conflict',
            action: 'ask_overwrite',
            sourceValue: { status: 'ok', rawNumber: 120, text: '120', rowCount: 1, unit: '吨' },
            target: { sheetId: 's1', sheetName: '11月', row: 1, col: 1, address: 'F9' },
            existing: { rawValue: '98', displayText: '98', isEmpty: false, hasFormula: false },
            permission: { status: 'writable' },
            originalFingerprint: 'fp-1',
            reason: { code: 'ValueConflict', message: '冲突' },
          },
        ],
      }
    }
    if (operation === 'groupSubmission.authorizeConflict') {
      return {
        mode: 'plan_updated',
        planToken: payload.planToken,
        runId: null,
        conflictDecisions: { [payload.businessId]: payload.decision },
        run: null,
      }
    }
    if (operation === 'groupSubmission.executeRun') {
      const completedRun: GroupSubmissionRunRecord = {
        runId: 'run-c12',
        planToken: payload.planToken,
        configurationRevision: 1,
        documentId: 'group',
        documentRevision: 8,
        documentUrl: job.config.documentUrl,
        documentName: '现有文档',
        targetDate: '2026-11-28',
        businessDateMode: 'yesterday',
        conflictPolicy: 'ask',
        trigger: 'manual',
        status: 'completed',
        startedAt: '2026-11-11T08:00:00Z',
        finishedAt: '2026-11-11T08:00:05Z',
        blockingError: null,
        summary: { total: 1, attempted: 1, completed: 1, alreadySame: 0, conflictPending: 0, conflictSkipped: 0, missingData: 0, blocked: 0, failed: 0, uncertain: 0 },
        diagnostics: { closedPreviewWindow: false },
        items: [{ businessId: 'c1', businessName: '下料量', status: 'completed', conflictDecision: 'overwrite' }],
      }
      runs = [completedRun]
      return completedRun
    }
    return normal(operation, payload)
  })

  await mount()
  const selectCalendarDate = async (dateLabel: string) => {
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="数据日期"]')!
    await act(async () => { trigger.click() })
    await settleModuleImports()
    const dayButton = document.querySelector<HTMLButtonElement>(`button[aria-label="${dateLabel}"]`)!
    await act(async () => { dayButton.click() })
  }

  const dateTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="数据日期"]')!
  expect(dateTrigger.textContent).toContain('2026-11-10')

  await selectCalendarDate('2026-11-28')
  expect(container.textContent).toContain('手动选择')
  expect(button('恢复默认')).toBeDefined()

  await act(async () => button('获取数据').click())
  expect(invoke).toHaveBeenCalledWith('groupSubmission.prepareRun', expect.objectContaining({ targetDate: '2026-11-28' }), 60000)
  expect(container.querySelector('[data-workbench-state="issues_manual"]')).not.toBeNull()
  expect(button('重新核对')).toBeDefined()

  // Switching date invalidates planToken and returns to unfetched.
  await selectCalendarDate('2026-11-29')
  expect(container.querySelector('[data-workbench-state="unfetched"]')).not.toBeNull()

  // Switch back to 2026-11-28, prepare, authorize overwrite, execute -> done.
  await selectCalendarDate('2026-11-28')
  await act(async () => button('获取数据').click())
  await act(async () => button('覆盖').click())
  expect(invoke).toHaveBeenCalledWith('groupSubmission.authorizeConflict', { planToken: 'plan-c12', businessId: 'c1', decision: 'overwrite' }, 30000)
  expect(button('写入 下料量（覆盖）')).toBeDefined()

  await act(async () => button('写入 下料量（覆盖）').click())
  expect(invoke).toHaveBeenCalledWith('groupSubmission.executeRun', { planToken: 'plan-c12', conflictDecisions: { c1: 'overwrite' } }, 120000)
  expect(container.querySelector('[data-workbench-state="done"]')).not.toBeNull()
})

it('retains hoisted configuration across tab switches without spinner and keeps existing content during background refresh', async () => {
  let configCalls = 0
  let hangNext = false
  let resolvePendingRefresh: ((value: unknown) => void) | undefined
  const normal = invoke.getMockImplementation()!
  invoke.mockImplementation((operation: string, payload: any) => {
    if (operation === 'groupSubmission.getConfiguration') {
      configCalls += 1
      if (hangNext) {
        return new Promise(resolve => {
          resolvePendingRefresh = resolve
        })
      }
    }
    return normal(operation, payload)
  })

  await mount()
  const countAfterMount = configCalls
  expect(countAfterMount).toBeGreaterThanOrEqual(1)

  await tab('配置')
  expect(configCalls).toBe(countAfterMount)
  expect(container.querySelector('[aria-label="正在读取集团填报配置"]')).toBeNull()
  expect(container.querySelector('section[aria-labelledby="business-configuration-title"]')).not.toBeNull()
  expect(container.querySelector('section[aria-labelledby="execution-rules-title"]')).not.toBeNull()

  await tab('概览')
  await tab('配置')
  expect(configCalls).toBe(countAfterMount)

  // Trigger background refresh (stale-while-revalidate): existing cards remain mounted while pending.
  hangNext = true
  await act(async () => {
    window.dispatchEvent(new Event('production-settings-updated'))
  })
  expect(configCalls).toBe(countAfterMount + 1)
  expect(container.querySelector('[aria-label="正在读取集团填报配置"]')).toBeNull()
  expect(container.querySelector('section[aria-labelledby="business-configuration-title"]')).not.toBeNull()
  expect(container.querySelector('section[aria-labelledby="execution-rules-title"]')).not.toBeNull()

  await act(async () => {
    resolvePendingRefresh?.(configurationFixture())
  })
})

it('shows weld month reminder from the 28th, caches tab switches, and clears after returning from daily-weld', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 27, 23, 59, 0))

  const normal = invoke.getMockImplementation()!
  let janRecords: Array<{ fldDate: string; fldWeld: number }> = []
  let weldQueryCount = 0

  invoke.mockImplementation(async (operation: string, payload: any) => {
    if (operation === 'weld.getState') {
      weldQueryCount += 1
      return {
        configured: true,
        binding: { bound: true, name: '焊接产量记录', path: '生产数据 / 焊接产量记录' },
        selected: 'table-weld-daily',
      }
    }
    if (operation === 'data.queryTable') {
      return {
        succeeded: true,
        status: 'ok',
        message: '查询成功。',
        value: null,
        rowCount: payload?.limit === 1 ? 1 : janRecords.length,
        metadata: { executionPath: 'detail_records', timeZone: 'Asia/Shanghai', elapsedMilliseconds: 1, requestCount: 1 },
        columns: [
          { fieldId: 'fldDate', displayName: '日期', normalizedType: 'date', rawType: 'date', isNumeric: false, isDate: true, isPrimary: false },
          { fieldId: 'fldWeld', displayName: '焊接（吨）', normalizedType: 'number', rawType: 'number', isNumeric: true, isDate: false, isPrimary: false },
        ],
        records: payload?.limit === 1 ? janRecords.slice(0, 1) : janRecords,
      }
    }
    return normal(operation, payload)
  })

  await mount()
  expect(weldQueryCount).toBe(0)
  expect(container.querySelector('section[aria-label="提醒"]')).toBeNull()

  await act(async () => root.unmount())
  vi.setSystemTime(new Date(2026, 11, 28, 0, 0, 0))
  invalidateWeldMonthReminderCache()
  root = createRoot(container)

  await act(async () => {
    root.render(
      <PageActiveProvider active={true}>
        <GroupSubmissionPage />
      </PageActiveProvider>,
    )
  })

  expect(weldQueryCount).toBe(1)
  const reminder = container.querySelector('section[aria-label="提醒"]')
  expect(reminder).not.toBeNull()
  expect(reminder?.textContent).toContain('下个月的焊接数据还没有分解')
  expect(reminder?.textContent).toContain('1 月的每日焊接量要在月底前分解好，否则 1 日起每天都会缺焊接量')

  await tab('记录')
  await tab('概览')
  expect(weldQueryCount).toBe(1)

  const navBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('去每日焊接'))!
  await act(async () => {
    navBtn.click()
  })
  const searchParams = new URLSearchParams(window.location.search)
  expect(searchParams.get('route')).toBe('daily-weld')
  expect(searchParams.get('month')).toBe('2027-01')
  expect(searchParams.get('source')).toBe('group-submission')

  janRecords = Array.from({ length: 31 }, (_, i) => ({
    fldDate: `2027-01-${String(i + 1).padStart(2, '0')}`,
    fldWeld: i === 0 ? 0 : 12,
  }))

  await act(async () => {
    root.render(
      <PageActiveProvider active={false}>
        <GroupSubmissionPage />
      </PageActiveProvider>,
    )
  })
  await act(async () => {
    root.render(
      <PageActiveProvider active={true}>
        <GroupSubmissionPage />
      </PageActiveProvider>,
    )
  })

  expect(weldQueryCount).toBe(2)
  expect(container.querySelector('section[aria-label="提醒"]')).toBeNull()
})

it('degrades silently when Teable weld reminder query fails without breaking the status card', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 28, 12, 0, 0))

  const normal = invoke.getMockImplementation()!
  invoke.mockImplementation(async (operation: string, payload: any) => {
    if (operation === 'weld.getState') {
      return {
        configured: true,
        binding: { bound: true, name: '焊接产量记录', path: '生产数据 / 焊接产量记录' },
        selected: 'table-weld-daily',
      }
    }
    if (operation === 'data.queryTable') {
      throw new Error('Teable network timeout')
    }
    return normal(operation, payload)
  })

  await mount()
  expect(container.querySelector('section[aria-label="提醒"]')).toBeNull()
  expect(container.querySelector('[aria-label="填报状态"]')?.textContent).toContain('还没有取今天的数据')
})
