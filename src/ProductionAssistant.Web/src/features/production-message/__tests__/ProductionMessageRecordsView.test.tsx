import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalDataProvider } from '../../../app/LocalData'
import { PageActiveProvider, RouteParamsProvider } from '../../../components/layout/HeaderActionsContext'
import { PRODUCTION_MSG_DRAFT_KEY } from '../draft-storage'
import ProductionMessagePage from '../ProductionMessagePage'
import type { ProductionLogRecord } from '../types'

const { invokeMock, toastFn } = vi.hoisted(() => {
  const fn = Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  })
  return { invokeMock: vi.fn(), toastFn: fn }
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../../../bridge/index', () => ({
  invoke: invokeMock,
  notifyReady: vi.fn(),
  notifyTheme: vi.fn(),
  getServiceState: () => ({ state: 'Ready' as const }),
  subscribeServiceState: () => () => {},
  requestServiceState: vi.fn(),
  getFeishuWsState: () => ({ status: 'unconfigured' as const }),
  subscribeFeishuWsState: () => () => {},
  requestFeishuWsState: vi.fn(),
  startFeishuReceiveIdCapture: vi.fn(),
  cancelFeishuReceiveIdCapture: vi.fn(),
  subscribeFeishuCapture: () => () => {},
  restartApplication: vi.fn(),
}))

vi.mock('sonner', () => ({
  toast: toastFn,
}))

function setNativeValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function buildSampleRecords(): ProductionLogRecord[] {
  const now = new Date()
  const yyyy = now.getFullYear()
  const mm = String(now.getMonth() + 1).padStart(2, '0')
  const today = `${yyyy}-${mm}-${String(now.getDate()).padStart(2, '0')}`
  const prevMonthDate = now.getMonth() === 0
    ? `${yyyy - 1}-12-15`
    : `${yyyy}-${String(now.getMonth()).padStart(2, '0')}-15`

  return [
    {
      recordId: 'recSynced',
      primaryTitle: `${today} 下料`,
      createdTime: '2026-12-24T09:15:30.000Z',
      date: today,
      biz: '下料',
      shift: '双班',
      proj: '70126002 - 汕尾新港超长项目名称用于验证单行截断与悬停提示不挤压右列',
      n: 25,
      w: 12.5,
      rawMessage: '12.24下料今日双班，计划切割汕尾门座项目钢板25张12.5吨',
      syncStatus: '已同步',
      syncNote: '已同步至内网日报',
    },
    {
      recordId: 'recFailed',
      createdTime: '2026-12-23T08:00:00.000Z',
      date: today,
      biz: '下料',
      shift: '单班',
      proj: '70126003 - 阳江海上风电',
      n: 10,
      w: 4.25,
      rawMessage: null,
      syncStatus: '同步失败',
      syncNote: '内网提交超时，请重试',
    },
    {
      recordId: 'recUncertain',
      createdTime: '2026-12-22T08:00:00.000Z',
      date: prevMonthDate,
      biz: '下料',
      shift: '无',
      proj: '70126004 - 钦州基地',
      n: 8,
      w: 3.0,
      rawMessage: '11.15下料今日无，计划切割钦州基地项目钢板8张3吨',
      syncStatus: '状态未知',
      syncNote: '提交后连接中断，请到内网核对',
    },
    {
      recordId: 'recPending',
      createdTime: '2026-12-21T08:00:00.000Z',
      date: prevMonthDate,
      biz: '下料',
      shift: '双班',
      proj: '70126005 - 湛江项目',
      n: 6,
      w: 2.0,
      rawMessage: null,
      syncStatus: '未同步',
      syncNote: null,
    },
    {
      recordId: 'recLegacy',
      createdTime: '2026-11-10T08:00:00.000Z',
      date: prevMonthDate,
      biz: '下料',
      shift: '',
      proj: '70125001 - 历史存量项目',
      n: 12,
      w: 5.0,
      rawMessage: null,
      syncStatus: null,
      syncNote: null,
    },
  ]
}

describe('ProductionMessageRecordsView & DetailSheet', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    localStorage.clear()
    invokeMock.mockReset()
    toastFn.mockReset()
    toastFn.success.mockReset()
    toastFn.error.mockReset()
    toastFn.warning.mockReset()
    HTMLElement.prototype.scrollIntoView ??= vi.fn()
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    })

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
  })

  function setupDefaultInvoke(options?: {
    listRecordsImpl?: () => Promise<{ records: ProductionLogRecord[]; fetchedAt: string }>
    syncRowImpl?: (payload: unknown) => Promise<unknown>
  }) {
    const sample = buildSampleRecords()
    invokeMock.mockImplementation(async (op: string, payload?: unknown) => {
      if (op === 'production.getBindings') {
        return {
          configured: true,
          catalogStatus: 'live',
          cutting: { bound: true, tableId: 'tblCut', name: '下料产量记录', path: '生产管理/下料产量记录' },
          projectMaster: { bound: true, tableId: 'tblProj', name: '项目', baseId: 'bse1', baseName: '生产管理' },
          projectMasterTableId: 'tblProj',
          projectMasterTableName: '项目',
          tables: [],
          usesBusinessSections: false,
          businessSections: [],
          sources: [],
          selected: { cutting: 'tblCut', projectMaster: 'tblProj' },
        }
      }
      if (op === 'production.checkSchema') {
        return {
          state: 'ready',
          message: 'ok',
          cuttingColumns: [],
          projectColumns: [],
          projects: [],
          intranetConfigExists: true,
        }
      }
      if (op === 'production.listRecords') {
        if (options?.listRecordsImpl) {
          return options.listRecordsImpl()
        }
        return { records: sample, fetchedAt: new Date().toISOString() }
      }
      if (op === 'intranet.syncRow') {
        if (options?.syncRowImpl) {
          return options.syncRowImpl(payload)
        }
        return {
          total: 1,
          syncedCount: 1,
          failedCount: 0,
          uncertainCount: 0,
          shortCircuited: false,
          shortCircuitCode: null,
          items: [
            {
              recordId: 'recFailed',
              ok: true,
              syncStatus: '已同步',
              syncNote: '已同步至内网日报',
              errorCode: null,
              confirmationRequired: false,
              shortCircuited: false,
            },
          ],
        }
      }
      return {}
    })
  }

  async function renderAndSwitchToRecords() {
    await act(async () => {
      root.render(
        <PageActiveProvider active>
          <RouteParamsProvider params={{}}>
            <LocalDataProvider>
              <ProductionMessagePage serviceReady />
            </LocalDataProvider>
          </RouteParamsProvider>
        </PageActiveProvider>,
      )
    })
    const recordsTab = Array.from(container.querySelectorAll('button[role="tab"]')).find(
      (btn) => btn.textContent?.trim() === '记录',
    ) as HTMLButtonElement
    await act(async () => {
      recordsTab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
      recordsTab.click()
    })
  }

  it('shows skeleton on initial load and retries on error', async () => {
    let rejectFirst: ((err: Error) => void) | undefined
    let callCount = 0
    setupDefaultInvoke({
      listRecordsImpl: () => {
        callCount++
        if (callCount === 1) {
          return new Promise((_, reject) => {
            rejectFirst = reject
          })
        }
        return Promise.resolve({ records: buildSampleRecords(), fetchedAt: new Date().toISOString() })
      },
    })

    await renderAndSwitchToRecords()
    expect(container.querySelector('[data-testid="records-skeleton"]')).not.toBeNull()

    await act(async () => {
      rejectFirst?.(new Error('网络连接失败'))
    })
    expect(container.textContent).toContain('网络连接失败')
    const retryBtn = Array.from(container.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === '重试加载',
    ) as HTMLButtonElement
    await act(async () => {
      retryBtn.click()
    })
    expect(container.textContent).toContain('70126003 - 阳江海上风电')
  })

  it('groups by month with weight sums, counts only failed/unknown as abnormal, and keeps synced/legacy compliant', async () => {
    setupDefaultInvoke()
    await renderAndSwitchToRecords()

    const now = new Date()
    const currentMonthLabel = `${now.getFullYear()}年${now.getMonth() + 1}月`
    expect(container.textContent).toContain(currentMonthLabel)
    expect(container.textContent).toContain('2 条 · 合计 16.75 吨')
    expect(container.textContent).toContain('3 条 · 合计 10.00 吨')

    // 6-column hierarchy: 记录 | 项目 | 张数 | 重量(吨) | 排班 | 同步状态 (no standalone 业务 column)
    const headerCells = Array.from(container.querySelectorAll('thead th')).map((th) =>
      th.textContent?.trim(),
    )
    expect(headerCells).toEqual(['记录', '项目', '张数', '重量(吨)', '排班', '同步状态', '详情'])
    expect(headerCells).not.toContain('业务')
    const firstRowCells = container.querySelectorAll('tbody tr:nth-child(2) td')
    expect(firstRowCells[0]?.className).toContain('whitespace-nowrap')
    expect(firstRowCells[0]?.textContent).toContain('下料')

    // Abnormal count must be 2 (同步失败 + 状态未知), excluding 未同步 & null (历史记录)
    const abnormalTab = Array.from(container.querySelectorAll('button[role="tab"]')).find((btn) =>
      btn.textContent?.includes('异常'),
    ) as HTMLButtonElement
    expect(abnormalTab.textContent?.trim()).toBe('异常 2')
    expect(container.textContent).toContain('历史记录')

    // Synced status must use 6px bg-success dot and NO green capsule
    const successDot = container.querySelector('.bg-success.rounded-full')
    expect(successDot).not.toBeNull()
    expect(container.querySelector('.bg-success\\/15')).toBeNull()

    // Long project name uses truncate
    const longProj = Array.from(container.querySelectorAll('tbody td div')).find((el) =>
      el.textContent?.includes('70126002 - 汕尾新港'),
    )
    expect(longProj?.className).toContain('truncate')

    // Switch to abnormal filter
    await act(async () => {
      abnormalTab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
      abnormalTab.click()
    })
    expect(container.textContent).toContain('70126003 - 阳江海上风电')
    expect(container.textContent).toContain('70126004 - 钦州基地')
    expect(container.textContent).not.toContain('70125001 - 历史存量项目')

    // Keyword search
    const searchInput = container.querySelector('input[aria-label="搜索生产记录"]') as HTMLInputElement
    await act(async () => {
      setNativeValue(searchInput, '钦州')
    })
    expect(container.textContent).toContain('70126004 - 钦州基地')
    expect(container.textContent).not.toContain('70126003 - 阳江海上风电')
  })

  it('opens top-11 detail sheet without focusing close button, supports uncertain AlertDialog confirmation and backfill without overwriting draft', async () => {
    localStorage.setItem(
      PRODUCTION_MSG_DRAFT_KEY,
      JSON.stringify({ text: '既有草稿内容', rows: [], updatedAt: '2026-12-25T00:00:00.000Z' }),
    )
    setupDefaultInvoke()
    await renderAndSwitchToRecords()

    // Click failed record row
    const failedRow = Array.from(container.querySelectorAll('tbody tr')).find((tr) =>
      tr.textContent?.includes('70126003 - 阳江海上风电'),
    ) as HTMLTableRowElement
    await act(async () => {
      failedRow.click()
    })

    const sheetContent = document.body.querySelector('[data-slot="sheet-content"]') as HTMLElement
    expect(sheetContent).not.toBeNull()
    expect(sheetContent.getAttribute('data-below-titlebar')).toBe('true')
    const closeBtn = sheetContent.querySelector('button')
    expect(document.activeElement).not.toBe(closeBtn)
    expect(sheetContent.textContent).toContain('内网提交超时，请重试')

    // Direct retry on 同步失败
    const retrySyncBtn = Array.from(sheetContent.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('重试帆软同步'),
    ) as HTMLButtonElement
    await act(async () => {
      retrySyncBtn.click()
    })
    expect(invokeMock).toHaveBeenCalledWith(
      'intranet.syncRow',
      { recordId: 'recFailed', confirmUncertain: false },
      180000,
    )

    // Click uncertain record row -> requires AlertDialog confirmation
    const uncertainRow = Array.from(container.querySelectorAll('tbody tr')).find((tr) =>
      tr.textContent?.includes('70126004 - 钦州基地'),
    ) as HTMLTableRowElement
    await act(async () => {
      uncertainRow.click()
    })
    expect(document.body.textContent).toContain('请先到内网核对当前日期的填报结果')

    const resyncBtn = Array.from(
      document.body.querySelectorAll('[data-slot="sheet-content"] button'),
    ).find((b) => b.textContent?.includes('重新同步至内网')) as HTMLButtonElement
    await act(async () => {
      resyncBtn.click()
    })

    const alertDialog = document.body.querySelector('[data-slot="alert-dialog-content"]') as HTMLElement
    expect(alertDialog).not.toBeNull()
    expect(alertDialog.textContent).toContain('确认重新同步至内网？')

    // Cancel first -> no sync call
    const cancelBtn = Array.from(alertDialog.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '取消',
    ) as HTMLButtonElement
    const callsBeforeCancel = invokeMock.mock.calls.filter((c) => c[0] === 'intranet.syncRow').length
    await act(async () => {
      cancelBtn.click()
    })
    expect(invokeMock.mock.calls.filter((c) => c[0] === 'intranet.syncRow').length).toBe(callsBeforeCancel)

    // Trigger again and confirm -> sends confirmUncertain: true
    await act(async () => {
      resyncBtn.click()
    })
    const confirmBtn = Array.from(
      document.body.querySelectorAll('[data-slot="alert-dialog-content"] button'),
    ).find((b) => b.textContent?.trim() === '确认同步') as HTMLButtonElement
    await act(async () => {
      confirmBtn.click()
    })
    expect(invokeMock).toHaveBeenCalledWith(
      'intranet.syncRow',
      { recordId: 'recUncertain', confirmUncertain: true },
      180000,
    )

    // Backfill to entry appends without overwriting existing draft
    const backfillBtn = Array.from(
      document.body.querySelectorAll('[data-slot="sheet-content"] button'),
    ).find((b) => b.textContent?.includes('回填到录入区')) as HTMLButtonElement
    await act(async () => {
      backfillBtn.click()
    })

    const textarea = container.querySelector('textarea[aria-label="原始消息"]') as HTMLTextAreaElement
    expect(textarea.value).toContain('既有草稿内容')
    expect(textarea.value).toContain('11.15下料今日无，计划切割钦州基地项目钢板8张3吨')
  })
})
