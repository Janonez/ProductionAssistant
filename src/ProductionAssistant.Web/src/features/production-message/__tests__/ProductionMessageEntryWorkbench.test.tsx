import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalDataProvider } from '../../../app/LocalData'
import { PageActiveProvider, RouteParamsProvider } from '../../../components/layout/HeaderActionsContext'
import { PRODUCTION_MSG_CONFIG_KEY, PRODUCTION_MSG_DRAFT_KEY } from '../draft-storage'
import ProductionMessagePage from '../ProductionMessagePage'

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

function setNativeValue(el: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('ProductionMessageEntryWorkbench', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    vi.useFakeTimers()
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

    invokeMock.mockImplementation(async (op: string) => {
      if (op === 'production.getBindings') {
        return {
          configured: true,
          catalogStatus: 'live',
          cutting: { bound: true, tableId: 'tblCut', name: '下料产量记录', path: '生产管理/下料产量记录' },
          projectMaster: { bound: true, tableId: 'tblProj', name: '项目', baseId: 'bse1', baseName: '生产管理' },
          projectMasterTableId: 'tblProj',
          projectMasterTableName: '项目',
          tables: [
            { tableId: 'tblCut', name: '下料产量记录', baseId: 'bse1', baseName: '生产管理', path: '生产管理/下料产量记录' },
            { tableId: 'tblProj', name: '项目', baseId: 'bse1', baseName: '生产管理', path: '生产管理/项目' },
          ],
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
          derivedProjectTable: {
            tableId: 'tblProj',
            tableName: '项目',
            baseId: 'bse1',
            baseName: '生产管理',
            linkFieldId: 'fldLinkProj',
            linkFieldName: '项目',
            resolvedRoles: {},
          },
          cuttingColumns: [],
          projectColumns: [],
          projects: [
            { id: 'recProj1', name: '新疆新业气化炉', workOrder: 'WO-001', customer: '新疆新业', product: '气化炉', status: '生产' },
            { id: 'recProj2', name: '青岛海湾合成气', workOrder: 'WO-002', customer: '青岛海湾', product: '合成气', status: '生产' },
            { id: 'recProj3', name: '70126002 - 汕尾新港 - 门座起重机', workOrder: '70126002', customer: '汕尾新港', product: '门座起重机', status: '生产' },
            { id: 'recProj4', name: '70126010 - 青岛港 - 岸桥1号', workOrder: '70126010', customer: '青岛港', product: '岸桥1号', status: '生产' },
            { id: 'recProj5', name: '70126011 - 青岛港 - 岸桥2号', workOrder: '70126011', customer: '青岛港', product: '岸桥2号', status: '生产' },
          ],
          projectsUpdatedAt: '2026-12-24T08:00:00.000Z',
          projectLoadError: null,
          intranetConfigExists: true,
        }
      }
      return {}
    })

    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  async function renderPage(props?: { onSubmitReadyRows?: (rows: unknown[]) => void }) {
    await act(async () => {
      root.render(
        <LocalDataProvider>
          <PageActiveProvider active={true}>
            <RouteParamsProvider params={{}}>
              <ProductionMessagePage onSubmitReadyRows={props?.onSubmitReadyRows as never} />
            </RouteParamsProvider>
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })
    await act(async () => {
      await Promise.resolve()
    })
  }

  it('parses 16 chat-header lines with no demo buttons and toggles stripChatHeader', async () => {
    await renderPage()

    expect(container.textContent).not.toContain('单条示例')
    expect(container.textContent).not.toContain('16条批量')
    expect(container.textContent).not.toContain('多条聊天记录')

    const lines = Array.from({ length: 16 }, (_, i) => [
      `李雅楠 12/${String(i + 1).padStart(2, '0')} 17:04:11`,
      `12.${i + 1}下料今日双班，计划切割新疆新业气化炉项目钢板${i + 1}张${(i + 1) * 2}吨`,
    ].join('\n')).join('\n\n')

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="原始消息"]')!
    await act(async () => {
      setNativeValue(textarea, lines)
      vi.advanceTimersByTime(260)
    })

    const rows = container.querySelectorAll('tbody tr[data-row-id]')
    expect(rows).toHaveLength(16)
    expect(container.textContent).toContain('全部 16')
    expect(container.textContent).toContain('就绪 16')
    expect(container.querySelectorAll('tbody tr[data-row-id].h-\\[40px\\]')).toHaveLength(16)

    // Toggle stripChatHeader off via config dialog
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="配置"]')!.click()
    })
    const stripSwitch = document.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="自动剥离聊天记录头"]')!
    await act(async () => {
      stripSwitch.click()
    })
    expect(container.querySelectorAll('tbody tr[data-row-id]').length).toBeGreaterThan(16)
  })

  it('gates parsing during IME composition until compositionend', async () => {
    await renderPage()
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="原始消息"]')!

    await act(async () => {
      textarea.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      setNativeValue(textarea, '12.18下料双班切割新疆新业气化炉项目2张16吨')
      vi.advanceTimersByTime(400)
    })
    expect(container.querySelectorAll('tbody tr[data-row-id]')).toHaveLength(0)

    await act(async () => {
      textarea.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    })
    expect(container.querySelectorAll('tbody tr[data-row-id]')).toHaveLength(1)
  })

  it('resolves projId via Project Combobox, restricts shift to 3 options, and filters with left dimming', async () => {
    await renderPage()
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="原始消息"]')!
    const text = [
      '12.18下料双班切割新疆新业气化炉项目2张16吨',
      '12.19下料单班切割未知项目3张24吨',
    ].join('\n')

    await act(async () => {
      setNativeValue(textarea, text)
      vi.advanceTimersByTime(260)
    })

    expect(container.textContent).toContain('就绪 1')
    expect(container.textContent).toContain('异常 1')

    // Shift options strictly limited to 双班 / 单班 / 无
    const shiftTrigger = container.querySelectorAll<HTMLButtonElement>('button[aria-label="排班"]')[0]
    await act(async () => {
      shiftTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    const shiftOptions = [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((el) => el.textContent)
    expect(shiftOptions).toEqual(['双班', '单班', '无'])
    await act(async () => {
      document.querySelectorAll<HTMLElement>('[role="option"]')[2].click()
    })

    // Filter to 异常: first row (ready) dims to opacity 0.32 in left backdrop
    const errorTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((t) =>
      t.textContent?.includes('异常'),
    )!
    await act(async () => {
      errorTab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      errorTab.click()
    })
    const line0 = container.querySelector<HTMLElement>('[data-slot="raw-message-backdrop"] [data-line-index="0"]')!
    expect(line0.style.opacity).toBe('0.32')

    // Focus next error and resolve project via Combobox
    const nextErrBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('下一处异常'),
    )!
    await act(async () => {
      nextErrBtn.click()
    })
    expect(container.querySelector('[aria-label="当前行校验提示"]')?.textContent).toContain('数据库未匹配')

    const projTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="项目"]')!
    await act(async () => {
      projTrigger.click()
    })
    const cmdItems = [...document.querySelectorAll<HTMLElement>('[cmdk-item]')]
    const qingdao = cmdItems.find((el) => el.textContent?.includes('青岛海湾合成气'))!
    await act(async () => {
      qingdao.click()
    })
    expect(container.textContent).toContain('就绪 2')

    // Add manual row
    const addBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('添加行'),
    )!
    await act(async () => {
      addBtn.click()
    })
    const allTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((t) =>
      t.textContent?.includes('全部'),
    )!
    await act(async () => {
      allTab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      allTab.click()
    })
    expect(container.querySelectorAll('tbody tr[data-row-id]')).toHaveLength(3)
  })

  it('supports Hover-to-Select, ContextMenu reparse/copy/delete with chat-header stripping and 4.5s Sonner undo', async () => {
    await renderPage()
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="原始消息"]')!
    const text = [
      '李雅楠 12/18 17:04:11',
      '12.18下料双班切割新疆新业气化炉项目2张16吨',
      '',
      '王五 12/19 09:00:00',
      '12.19下料单班切割青岛海湾合成气项目3张24吨',
    ].join('\n')

    await act(async () => {
      setNativeValue(textarea, text)
      vi.advanceTimersByTime(260)
    })

    // Edit row 0 weight manually (sets dirtyFields.w)
    const wInput = container.querySelectorAll<HTMLInputElement>('input[aria-label="重量"]')[0]
    await act(async () => {
      setNativeValue(wInput, '88')
    })
    expect(wInput.value).toBe('88')

    // Multi-select toggle shows checkboxes
    const multiBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '多选')!
    await act(async () => {
      multiBtn.click()
    })
    expect(container.querySelector('input[type="checkbox"], [role="checkbox"][aria-label="全选可见行"]')).toBeTruthy()

    // Right-click row 0 -> 重新解析此行 restores 16
    const row0 = container.querySelectorAll<HTMLTableRowElement>('tbody tr[data-row-id]')[0]
    await act(async () => {
      row0.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }))
    })
    const reparseItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
      el.textContent?.includes('重新解析此行'),
    )!
    await act(async () => {
      reparseItem.click()
    })
    expect(container.querySelectorAll<HTMLInputElement>('input[aria-label="重量"]')[0].value).toBe('16')

    // Right-click row 0 -> 复制原始消息 triggers Sonner
    await act(async () => {
      container
        .querySelectorAll<HTMLTableRowElement>('tbody tr[data-row-id]')[0]
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }))
    })
    const copyItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
      el.textContent?.includes('复制原始消息'),
    )!
    await act(async () => {
      copyItem.click()
      await Promise.resolve()
    })
    expect(toastFn.success).toHaveBeenCalledWith('已复制原始消息')

    // Edit row 0 again, then delete row 0 -> strips chat header & blank line, then click Sonner undo
    await act(async () => {
      setNativeValue(container.querySelectorAll<HTMLInputElement>('input[aria-label="重量"]')[0], '77')
    })
    await act(async () => {
      container
        .querySelectorAll<HTMLTableRowElement>('tbody tr[data-row-id]')[0]
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }))
    })
    const deleteItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
      el.textContent?.includes('删除此行'),
    )!
    await act(async () => {
      deleteItem.click()
    })

    expect(textarea.value).not.toContain('李雅楠')
    expect(container.querySelectorAll('tbody tr[data-row-id]')).toHaveLength(1)
    expect(toastFn).toHaveBeenCalledWith(
      '已删除该行',
      expect.objectContaining({
        duration: 4500,
        action: expect.objectContaining({ label: '撤销' }),
      }),
    )

    const undoCall = toastFn.mock.calls.find(([msg]) => msg === '已删除该行')!
    await act(async () => {
      undoCall[1].action.onClick()
    })
    expect(textarea.value).toContain('李雅楠')
    expect(container.querySelectorAll('tbody tr[data-row-id]')).toHaveLength(2)
    expect(container.querySelectorAll<HTMLInputElement>('input[aria-label="重量"]')[0].value).toBe('77')
  })

  it('highlights focused token in left backdrop without scrolling outer container, switches submit label, and persists draft across remount', async () => {
    const onSubmit = vi.fn()
    localStorage.setItem(PRODUCTION_MSG_CONFIG_KEY, JSON.stringify({ autoSyncFineReport: true, stripChatHeader: true }))
    await renderPage({ onSubmitReadyRows: onSubmit })

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="原始消息"]')!
    await act(async () => {
      setNativeValue(textarea, '12.18下料双班切割新疆新业气化炉项目2张16吨')
      vi.advanceTimersByTime(260)
    })

    const wInput = container.querySelector<HTMLInputElement>('input[aria-label="重量"]')!
    await act(async () => {
      wInput.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
      wInput.focus()
    })

    const mark = container.querySelector('[data-slot="raw-message-backdrop"] mark[data-provenance-token="w"]')
    expect(mark?.textContent).toBe('16')

    const submitBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('写入并同步 1 条'),
    )!
    expect(submitBtn.disabled).toBe(false)

    await act(async () => {
      submitBtn.closest('section')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
      )
      await Promise.resolve()
    })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(invokeMock.mock.calls.some(([op]) => op === 'production.write')).toBe(false)

    // Edit field and verify persistence across unmount & remount
    await act(async () => {
      setNativeValue(wInput, '22')
    })
    expect(JSON.parse(localStorage.getItem(PRODUCTION_MSG_DRAFT_KEY) || '{}').rows[0].w).toBe('22')

    await act(async () => {
      root.unmount()
    })
    root = createRoot(container)
    await renderPage()
    expect(container.querySelector<HTMLInputElement>('input[aria-label="重量"]')?.value).toBe('22')
  })

  it('auto-resolves 汕尾门座 and pins 推荐匹配 candidates in Combobox when ambiguous', async () => {
    await renderPage()
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="原始消息"]')!
    await act(async () => {
      setNativeValue(
        textarea,
        [
          '12.18下料双班切割汕尾门座项目2张16吨',
          '12.19下料单班切割青岛岸桥项目3张24吨',
        ].join('\n'),
      )
      vi.advanceTimersByTime(260)
    })

    const comboboxes = container.querySelectorAll<HTMLButtonElement>('button[role="combobox"][aria-label="项目"]')
    expect(comboboxes).toHaveLength(2)
    expect(comboboxes[0].textContent).toContain('70126002 - 汕尾新港 - 门座起重机')
    expect(comboboxes[0].getAttribute('data-match-confidence')).toBe('auto')
    expect(comboboxes[1].getAttribute('data-match-confidence')).toBe('ambiguous')

    // Open ambiguous combobox and verify 推荐匹配 group is pinned at top
    await act(async () => {
      comboboxes[1].click()
    })
    const headings = [...document.querySelectorAll<HTMLElement>('[cmdk-group-heading]')].map((el) => el.textContent)
    expect(headings).toContain('推荐匹配')
  })

  it('writes to Teable when autoSync is off, prunes only succeeded rows, and shows Sonner action without calling intranet.syncRow', async () => {
    localStorage.setItem(
      PRODUCTION_MSG_CONFIG_KEY,
      JSON.stringify({ autoSyncFineReport: false, stripChatHeader: true, configVersion: 2 }),
    )
    invokeMock.mockImplementation(async (op: string) => {
      if (op === 'production.getBindings') {
        return {
          configured: true,
          catalogStatus: 'live',
          cutting: { bound: true, tableId: 'tblCut', name: '下料产量记录', path: '生产管理/下料产量记录' },
          projectMaster: { bound: true, tableId: 'tblProj', name: '项目', baseId: 'bse1', baseName: '生产管理' },
          projectMasterTableId: 'tblProj',
          projectMasterTableName: '项目',
          tables: [
            { tableId: 'tblCut', name: '下料产量记录', baseId: 'bse1', baseName: '生产管理', path: '生产管理/下料产量记录' },
            { tableId: 'tblProj', name: '项目', baseId: 'bse1', baseName: '生产管理', path: '生产管理/项目' },
          ],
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
          derivedProjectTable: {
            tableId: 'tblProj',
            tableName: '项目',
            baseId: 'bse1',
            baseName: '生产管理',
            linkFieldId: 'fldLinkProj',
            linkFieldName: '项目',
            resolvedRoles: {},
          },
          cuttingColumns: [],
          projectColumns: [],
          projects: [
            { id: 'recProj1', name: '新疆新业气化炉', workOrder: 'WO-001', customer: '新疆新业', product: '气化炉', status: '生产' },
          ],
          projectsUpdatedAt: '2026-12-24T00:00:00Z',
          intranetConfigExists: true,
        }
      }
      if (op === 'production.write') {
        return {
          mode: 'cutting_v2',
          succeededCount: 1,
          failedCount: 0,
          items: [{ rowId: 'any', ok: true, recordId: 'recWritten1', date: '2026-12-18', error: null }],
        }
      }
      return {}
    })

    // Return actual rowId passed in payload
    invokeMock.mockImplementation(async (op: string, payload?: { rows?: Array<{ rowId: string }> }) => {
      if (op === 'production.write') {
        return {
          mode: 'cutting_v2',
          succeededCount: 1,
          failedCount: 0,
          items: (payload?.rows ?? []).map((r, i) => ({
            rowId: r.rowId,
            ok: true,
            recordId: `recW${i + 1}`,
            date: '2026-12-18',
            error: null,
          })),
        }
      }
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
          derivedProjectTable: {
            tableId: 'tblProj',
            tableName: '项目',
            baseId: 'bse1',
            baseName: '生产管理',
            linkFieldId: 'fldLinkProj',
            linkFieldName: '项目',
            resolvedRoles: {},
          },
          cuttingColumns: [],
          projectColumns: [],
          projects: [
            { id: 'recProj1', name: '新疆新业气化炉', workOrder: 'WO-001', customer: '新疆新业', product: '气化炉', status: '生产' },
          ],
          projectsUpdatedAt: '2026-12-24T00:00:00Z',
          intranetConfigExists: true,
        }
      }
      return {}
    })

    await renderPage()
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="原始消息"]')!
    await act(async () => {
      setNativeValue(
        textarea,
        [
          '张三 10:00',
          '12.18下料双班切割新疆新业气化炉项目2张16吨',
          '李四 10:01',
          '12.19下料双班切割未知项目3张24吨',
        ].join('\n'),
      )
      vi.advanceTimersByTime(260)
    })

    const submitBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('仅写入 1 条'),
    )!
    await act(async () => {
      submitBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(invokeMock.mock.calls.some(([op]) => op === 'production.write')).toBe(true)
    expect(invokeMock.mock.calls.some(([op]) => op === 'intranet.syncRow')).toBe(false)
    // Error row and its chat header must remain in textarea
    expect(textarea.dataset.borderlessCanvas).toBe('true')
    expect(textarea.value).toContain('李四 10:01')
    expect(textarea.value).toContain('12.19下料双班切割未知项目3张24吨')
    expect(textarea.value).not.toContain('12.18下料双班切割新疆新业气化炉项目2张16吨')
    expect(toastFn.success).toHaveBeenCalledWith(
      '已写入 1 条记录',
      expect.objectContaining({
        action: expect.objectContaining({ label: '查看记录 ›' }),
      }),
    )
  })

  it('unlocks workbench immediately on autoSync submit while intranet.syncRow runs in background', async () => {
    localStorage.setItem(PRODUCTION_MSG_CONFIG_KEY, JSON.stringify({ autoSyncFineReport: true, stripChatHeader: true }))
    let resolveSync!: (value: unknown) => void
    const syncPromise = new Promise((resolve) => {
      resolveSync = resolve
    })

    invokeMock.mockImplementation(async (op: string, payload?: { rows?: Array<{ rowId: string }> }) => {
      if (op === 'production.write') {
        return {
          mode: 'cutting_v2',
          succeededCount: 1,
          failedCount: 0,
          items: (payload?.rows ?? []).map((r) => ({
            rowId: r.rowId,
            ok: true,
            recordId: 'recSync1',
            date: '2026-12-18',
            error: null,
          })),
        }
      }
      if (op === 'intranet.syncRow') {
        return syncPromise
      }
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
          derivedProjectTable: {
            tableId: 'tblProj',
            tableName: '项目',
            baseId: 'bse1',
            baseName: '生产管理',
            linkFieldId: 'fldLinkProj',
            linkFieldName: '项目',
            resolvedRoles: {},
          },
          cuttingColumns: [],
          projectColumns: [],
          projects: [
            { id: 'recProj1', name: '新疆新业气化炉', workOrder: 'WO-001', customer: '新疆新业', product: '气化炉', status: '生产' },
          ],
          projectsUpdatedAt: '2026-12-24T00:00:00Z',
          intranetConfigExists: true,
        }
      }
      return {}
    })

    await renderPage()
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="原始消息"]')!
    await act(async () => {
      setNativeValue(textarea, '12.18下料双班切割新疆新业气化炉项目2张16吨')
      vi.advanceTimersByTime(260)
    })

    const submitBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('写入并同步 1 条'),
    )!
    await act(async () => {
      submitBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    // Workbench unlocked immediately while syncPromise is still pending
    expect(textarea.value).toBe('')
    expect(toastFn).toHaveBeenCalledWith('已写入 1 条，正在后台同步至内网…')

    await act(async () => {
      resolveSync({
        total: 1,
        syncedCount: 1,
        failedCount: 0,
        uncertainCount: 0,
        shortCircuited: false,
        shortCircuitCode: null,
        items: [{ recordId: 'recSync1', ok: true, syncStatus: '已同步', syncNote: 'ok', errorCode: null, confirmationRequired: false, shortCircuited: false }],
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(toastFn.success).toHaveBeenCalledWith(
      '已同步 1 条至内网',
      expect.objectContaining({
        action: expect.objectContaining({ label: '查看记录 ›' }),
      }),
    )
  })

  it('handles mixed created + conflict receipts, disables confirm until all fields resolved, and resubmits conflictResolutions', async () => {
    localStorage.setItem(
      PRODUCTION_MSG_CONFIG_KEY,
      JSON.stringify({ autoSyncFineReport: false, stripChatHeader: true, configVersion: 2 }),
    )
    let writeCallCount = 0
    invokeMock.mockImplementation(async (op: string, payload?: { rows?: Array<{ rowId: string; date: string; conflictResolutions?: Record<string, string> }> }) => {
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
          derivedProjectTable: {
            tableId: 'tblProj',
            tableName: '项目',
            baseId: 'bse1',
            baseName: '生产管理',
            linkFieldId: 'fldLinkProj',
            linkFieldName: '项目',
            resolvedRoles: {},
          },
          cuttingColumns: [],
          projectColumns: [],
          projects: [
            { id: 'recProj1', name: '新疆新业气化炉', workOrder: 'WO-001', customer: '新疆新业', product: '气化炉', status: '生产' },
          ],
          projectsUpdatedAt: '2026-12-24T00:00:00Z',
          intranetConfigExists: true,
        }
      }
      if (op === 'production.write') {
        writeCallCount += 1
        const rows = payload?.rows ?? []
        if (writeCallCount === 1) {
          return {
            mode: 'cutting_v2',
            succeededCount: 1,
            failedCount: 0,
            conflictCount: 1,
            items: [
              { rowId: rows[0].rowId, ok: true, recordId: 'recNew1', date: rows[0].date, error: null, action: 'created', status: 'ok' },
              {
                rowId: rows[1].rowId,
                ok: false,
                recordId: null,
                date: rows[1].date,
                error: '数据库已有同日记录',
                status: 'conflict',
                existingRecordId: 'recExist2',
                autoFillFields: ['原始消息'],
                conflicts: [
                  {
                    field: 'w',
                    label: '重量',
                    existingValue: '42',
                    existingDisplay: '42 吨',
                    incomingValue: '44',
                    incomingDisplay: '44 吨',
                  },
                ],
              },
            ],
          }
        }
        return {
          mode: 'cutting_v2',
          succeededCount: 1,
          failedCount: 0,
          conflictCount: 0,
          items: [
            { rowId: rows[0].rowId, ok: true, recordId: 'recExist2', date: rows[0].date, error: null, action: 'updated', status: 'ok' },
          ],
        }
      }
      return {}
    })

    await renderPage()
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="原始消息"]')!
    await act(async () => {
      setNativeValue(
        textarea,
        [
          '12.18下料双班切割新疆新业气化炉项目2张16吨',
          '12.19下料双班切割新疆新业气化炉项目4张44吨',
        ].join('\n'),
      )
      vi.advanceTimersByTime(260)
    })

    const submitBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('仅写入 2 条'),
    )!
    await act(async () => {
      submitBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    // First row pruned, second (conflict) row preserved in textarea, conflict dialog opened
    expect(textarea.value).not.toContain('12.18下料')
    expect(textarea.value).toContain('12.19下料')
    expect(document.body.textContent).toContain('数据库已有同日记录')

    const confirmBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('确认解决并写入 1 条'),
    )!
    expect(confirmBtn.disabled).toBe(true)

    const useAllNewBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('全部使用新值'),
    )!
    await act(async () => {
      useAllNewBtn.click()
    })
    expect(confirmBtn.disabled).toBe(false)

    await act(async () => {
      confirmBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(writeCallCount).toBe(2)
    const secondWritePayload = invokeMock.mock.calls.filter(([op]) => op === 'production.write')[1]?.[1] as {
      rows: Array<{ conflictResolutions?: Record<string, string> }>
    }
    expect(secondWritePayload.rows[0].conflictResolutions).toEqual({ w: 'use_incoming' })
    expect(textarea.value).toBe('')
    expect(toastFn.success).toHaveBeenCalledWith(
      '已更新 1 条记录',
      expect.objectContaining({
        action: expect.objectContaining({ label: '查看记录 ›' }),
      }),
    )
  })

  it('mirrors records column hierarchy without 业务 column and avoids false projectMasterBound banner while schema is idle/loading or FK-derived', async () => {
    await renderPage()

    const headerCells = Array.from(container.querySelectorAll('thead th')).map((th) =>
      th.textContent?.trim(),
    )
    expect(headerCells).toEqual(['#', '日期', '项目', '张数', '重量(吨)', '排班'])
    expect(headerCells).not.toContain('业务')
    expect(container.textContent).not.toContain('尚未关联项目主表')

    invokeMock.mockImplementation(async (op: string) => {
      if (op === 'production.getBindings') {
        return {
          configured: true,
          catalogStatus: 'live',
          cutting: { bound: true, tableId: 'tblCut', name: '下料产量记录', path: '生产管理/下料产量记录' },
          projectMasterTableId: '',
          tables: [],
          usesBusinessSections: false,
          businessSections: [],
          sources: [],
          selected: { cutting: 'tblCut' },
        }
      }
      if (op === 'production.checkSchema') {
        return {
          state: 'missing_columns',
          message: '下料表缺少指向项目表的「项目」关联列（Link），无法自动推导项目表。',
          derivedProjectTable: null,
          projects: [],
          intranetConfigExists: true,
        }
      }
      return {}
    })

    const missingFkContainer = document.createElement('div')
    document.body.appendChild(missingFkContainer)
    const missingFkRoot = createRoot(missingFkContainer)
    await act(async () => {
      missingFkRoot.render(
        <LocalDataProvider>
          <PageActiveProvider active>
            <RouteParamsProvider params={{}}>
              <ProductionMessagePage />
            </RouteParamsProvider>
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(missingFkContainer.textContent).toContain('下料表缺少指向项目表的「项目」关联列（Link），无法自动推导项目表。')
    expect(missingFkContainer.textContent).not.toContain('尚未关联项目主表')
    await act(async () => {
      missingFkRoot.unmount()
    })
    missingFkContainer.remove()
  })

  it('remembers project alias on selection and auto-matches sibling rows with alias badge (Scenario A)', async () => {
    let savedLexicon: { aliases: Array<{ normalizedKey: string; targetId: string }> } | null = null
    invokeMock.mockImplementation(async (op: string, payload?: unknown) => {
      if (op === 'production.lexicon.get') {
        return { lexicon: { schemaVersion: 1, updatedAt: '', aliases: [], stopwords: [] } }
      }
      if (op === 'production.lexicon.save') {
        const p = payload as { lexicon: { aliases: Array<{ normalizedKey: string; targetId: string }> } }
        savedLexicon = p.lexicon
        return { lexicon: p.lexicon }
      }
      if (op === 'production.getBindings') {
        return {
          configured: true,
          catalogStatus: 'live',
          cutting: { bound: true, tableId: 'tblCut', name: '下料产量记录', path: '生产管理/下料产量记录' },
          projectMaster: { bound: true, tableId: 'tblProj', name: '项目', baseId: 'bse1', baseName: '生产管理' },
          selected: { cutting: 'tblCut', projectMaster: 'tblProj' },
        }
      }
      if (op === 'production.checkSchema') {
        return {
          state: 'ready',
          message: 'ok',
          derivedProjectTable: { tableId: 'tblProj', tableName: '项目', baseId: 'bse1', baseName: '生产管理', linkFieldId: 'fldLink', linkFieldName: '项目', resolvedRoles: {} },
          cuttingColumns: [],
          projectColumns: [],
          projects: [
            { id: 'recProj1', name: '新疆新业气化炉', workOrder: 'WO-001', customer: '新疆新业', product: '气化炉', status: '生产' },
          ],
          intranetConfigExists: true,
        }
      }
      return {}
    })

    await act(async () => {
      root.render(
        <LocalDataProvider>
          <PageActiveProvider active>
            <RouteParamsProvider params={{}}>
              <ProductionMessagePage />
            </RouteParamsProvider>
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })
    await act(async () => {
      await Promise.resolve()
    })

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="原始消息"]')!
    await act(async () => {
      setNativeValue(
        textarea,
        [
          '12.29 下料双班 神秘代号 2张 8吨',
          '神秘代号 3张 12吨 单班 下料 12.30',
        ].join('\n'),
      )
      vi.advanceTimersByTime(260)
    })

    const triggers = container.querySelectorAll<HTMLButtonElement>('button[aria-label="项目"]')
    expect(triggers[0].getAttribute('data-match-confidence')).toBe('unmatched')
    expect(triggers[1].getAttribute('data-match-confidence')).toBe('unmatched')

    await act(async () => {
      triggers[0].click()
    })
    const memoryLabel = [...document.querySelectorAll('label')].find((el) =>
      el.textContent?.includes('记住简称「神秘代号」的映射'),
    )
    expect(memoryLabel).toBeTruthy()

    const cmdItem = [...document.querySelectorAll<HTMLElement>('[cmdk-item]')].find((el) =>
      el.textContent?.includes('新疆新业气化炉'),
    )!
    await act(async () => {
      cmdItem.click()
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(savedLexicon).not.toBeNull()
    expect(savedLexicon!.aliases.some((a) => a.normalizedKey === '神秘代号' && a.targetId === 'recProj1')).toBe(true)

    const updatedTriggers = container.querySelectorAll<HTMLButtonElement>('button[aria-label="项目"]')
    expect(updatedTriggers[0].getAttribute('data-match-confidence')).toBe('manual')
    expect(updatedTriggers[1].getAttribute('data-match-confidence')).toBe('auto')
    expect(updatedTriggers[1].querySelector('[data-alias-badge="true"]')?.textContent).toBe('记忆')
  })

  it('skips saving alias and leaves sibling rows unmatched when remember checkbox is unchecked (Scenario B)', async () => {
    await renderPage()
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="原始消息"]')!
    await act(async () => {
      setNativeValue(
        textarea,
        [
          '12.29 下料双班 神秘代号 2张 8吨',
          '12.30 下料单班 神秘代号 3张 12吨',
        ].join('\n'),
      )
      vi.advanceTimersByTime(260)
    })

    const triggers = container.querySelectorAll<HTMLButtonElement>('button[aria-label="项目"]')
    await act(async () => {
      triggers[0].click()
    })

    const memoryCheckbox = document.querySelector<HTMLElement>('button[role="checkbox"][id^="remember-alias-"]')!
    await act(async () => {
      memoryCheckbox.click()
    })

    const cmdItem = [...document.querySelectorAll<HTMLElement>('[cmdk-item]')].find((el) =>
      el.textContent?.includes('新疆新业气化炉'),
    )!
    await act(async () => {
      cmdItem.click()
    })
    await act(async () => {
      await Promise.resolve()
    })

    const saveCalls = invokeMock.mock.calls.filter(([op]) => op === 'production.lexicon.save')
    expect(saveCalls).toHaveLength(0)
    const updatedTriggers = container.querySelectorAll<HTMLButtonElement>('button[aria-label="项目"]')
    expect(updatedTriggers[1].getAttribute('data-match-confidence')).toBe('unmatched')
  })

  it('adds stopword via context menu and immediately resolves exposed project abbreviation (Scenario C)', async () => {
    let savedStopwords: Array<{ normalizedKey: string }> = []
    invokeMock.mockImplementation(async (op: string, payload?: unknown) => {
      if (op === 'production.lexicon.get') {
        return { lexicon: { schemaVersion: 1, updatedAt: '', aliases: [], stopwords: [] } }
      }
      if (op === 'production.lexicon.save') {
        const p = payload as { lexicon: { stopwords: Array<{ normalizedKey: string }> } }
        savedStopwords = p.lexicon.stopwords
        return { lexicon: p.lexicon }
      }
      if (op === 'production.getBindings') {
        return {
          configured: true,
          catalogStatus: 'live',
          cutting: { bound: true, tableId: 'tblCut', name: '下料产量记录', path: '生产管理/下料产量记录' },
          projectMaster: { bound: true, tableId: 'tblProj', name: '项目', baseId: 'bse1', baseName: '生产管理' },
          selected: { cutting: 'tblCut', projectMaster: 'tblProj' },
        }
      }
      if (op === 'production.checkSchema') {
        return {
          state: 'ready',
          message: 'ok',
          derivedProjectTable: { tableId: 'tblProj', tableName: '项目', baseId: 'bse1', baseName: '生产管理', linkFieldId: 'fldLink', linkFieldName: '项目', resolvedRoles: {} },
          cuttingColumns: [],
          projectColumns: [],
          projects: [
            { id: 'recProj1', name: '新疆新业气化炉', workOrder: 'WO-001', customer: '新疆新业', product: '气化炉', status: '生产' },
          ],
          intranetConfigExists: true,
        }
      }
      return {}
    })

    await act(async () => {
      root.render(
        <LocalDataProvider>
          <PageActiveProvider active>
            <RouteParamsProvider params={{}}>
              <ProductionMessagePage />
            </RouteParamsProvider>
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })
    await act(async () => {
      await Promise.resolve()
    })

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="原始消息"]')!
    await act(async () => {
      setNativeValue(textarea, '12.29 下料双班 加急件 新疆新业 2张 8吨')
      vi.advanceTimersByTime(260)
    })

    expect(container.querySelector<HTMLButtonElement>('button[aria-label="项目"]')?.getAttribute('data-match-confidence')).toBe('unmatched')

    const row0 = container.querySelectorAll<HTMLTableRowElement>('tbody tr[data-row-id]')[0]
    await act(async () => {
      row0.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }))
    })
    const ignoreItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
      el.textContent?.includes('将「加急件」设为忽略词'),
    )!
    await act(async () => {
      ignoreItem.click()
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(savedStopwords.some((s) => s.normalizedKey === '加急件')).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="项目"]')?.getAttribute('data-match-confidence')).toBe('auto')
  })

  it('never calls saveProductionLexicon when initial and retry lexicon loads fail (Scenario D)', async () => {
    invokeMock.mockImplementation(async (op: string) => {
      if (op === 'production.lexicon.get') {
        throw new Error('Sidecar unavailable')
      }
      if (op === 'production.getBindings') {
        return {
          configured: true,
          catalogStatus: 'live',
          cutting: { bound: true, tableId: 'tblCut', name: '下料产量记录', path: '生产管理/下料产量记录' },
          projectMaster: { bound: true, tableId: 'tblProj', name: '项目', baseId: 'bse1', baseName: '生产管理' },
          selected: { cutting: 'tblCut', projectMaster: 'tblProj' },
        }
      }
      if (op === 'production.checkSchema') {
        return {
          state: 'ready',
          message: 'ok',
          derivedProjectTable: { tableId: 'tblProj', tableName: '项目', baseId: 'bse1', baseName: '生产管理', linkFieldId: 'fldLink', linkFieldName: '项目', resolvedRoles: {} },
          cuttingColumns: [],
          projectColumns: [],
          projects: [
            { id: 'recProj1', name: '新疆新业气化炉', workOrder: 'WO-001', customer: '新疆新业', product: '气化炉', status: '生产' },
          ],
          intranetConfigExists: true,
        }
      }
      return {}
    })

    await act(async () => {
      root.render(
        <LocalDataProvider>
          <PageActiveProvider active>
            <RouteParamsProvider params={{}}>
              <ProductionMessagePage />
            </RouteParamsProvider>
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })
    await act(async () => {
      await Promise.resolve()
    })

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="原始消息"]')!
    await act(async () => {
      setNativeValue(textarea, '12.29 下料双班 神秘代号 2张 8吨')
      vi.advanceTimersByTime(260)
    })

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="项目"]')!
    await act(async () => {
      trigger.click()
    })
    const cmdItem = [...document.querySelectorAll<HTMLElement>('[cmdk-item]')].find((el) =>
      el.textContent?.includes('新疆新业气化炉'),
    )!
    await act(async () => {
      cmdItem.click()
    })
    await act(async () => {
      await Promise.resolve()
    })

    const saveCalls = invokeMock.mock.calls.filter(([op]) => op === 'production.lexicon.save')
    expect(saveCalls).toHaveLength(0)
    expect(toastFn).toHaveBeenCalledWith('词库暂未落盘，仅在本次会话生效')
  })

  it('increments alias hitCount after successful database write (Scenario E)', async () => {
    let savedLexicon: { aliases: Array<{ id: string; hitCount: number }> } | null = null
    invokeMock.mockImplementation(async (op: string, payload?: unknown) => {
      if (op === 'production.lexicon.get') {
        return {
          lexicon: {
            schemaVersion: 1,
            updatedAt: '2026-12-31T00:00:00Z',
            aliases: [
              {
                id: 'alias-hit-1',
                scope: 'project',
                normalizedKey: '神秘代号',
                rawSample: '神秘代号',
                targetId: 'recProj1',
                targetLabelSnapshot: '新疆新业气化炉',
                hitCount: 2,
                createdAt: '2026-12-31T00:00:00Z',
                updatedAt: '2026-12-31T00:00:00Z',
              },
            ],
            stopwords: [],
          },
        }
      }
      if (op === 'production.lexicon.save') {
        const p = payload as { lexicon: { aliases: Array<{ id: string; hitCount: number }> } }
        savedLexicon = p.lexicon
        return { lexicon: p.lexicon }
      }
      if (op === 'production.getBindings') {
        return {
          configured: true,
          catalogStatus: 'live',
          cutting: { bound: true, tableId: 'tblCut', name: '下料产量记录', path: '生产管理/下料产量记录' },
          projectMaster: { bound: true, tableId: 'tblProj', name: '项目', baseId: 'bse1', baseName: '生产管理' },
          selected: { cutting: 'tblCut', projectMaster: 'tblProj' },
        }
      }
      if (op === 'production.checkSchema') {
        return {
          state: 'ready',
          message: 'ok',
          derivedProjectTable: { tableId: 'tblProj', tableName: '项目', baseId: 'bse1', baseName: '生产管理', linkFieldId: 'fldLink', linkFieldName: '项目', resolvedRoles: {} },
          cuttingColumns: [],
          projectColumns: [],
          projects: [
            { id: 'recProj1', name: '新疆新业气化炉', workOrder: 'WO-001', customer: '新疆新业', product: '气化炉', status: '生产' },
          ],
          intranetConfigExists: true,
        }
      }
      if (op === 'production.write') {
        const p = payload as { rows: Array<{ rowId: string; date: string }> }
        return {
          mode: 'cutting_v2',
          succeededCount: p.rows.length,
          failedCount: 0,
          items: p.rows.map((r, i) => ({
            rowId: r.rowId,
            ok: true,
            recordId: `recOut${i}`,
            date: r.date,
            error: null,
          })),
        }
      }
      return {}
    })

    await act(async () => {
      root.render(
        <LocalDataProvider>
          <PageActiveProvider active>
            <RouteParamsProvider params={{}}>
              <ProductionMessagePage />
            </RouteParamsProvider>
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })
    await act(async () => {
      await Promise.resolve()
    })

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="原始消息"]')!
    await act(async () => {
      setNativeValue(textarea, '12.29 下料双班 神秘代号 2张 8吨')
      vi.advanceTimersByTime(260)
    })

    const submitBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('写入并同步 1 条'),
    )!
    await act(async () => {
      submitBtn.click()
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(savedLexicon).not.toBeNull()
    expect(savedLexicon!.aliases[0].id).toBe('alias-hit-1')
    expect(savedLexicon!.aliases[0].hitCount).toBe(3)
  })

  it('hot-reverts unlocked alias-matched rows back to unmatched when alias is deleted in config dialog', async () => {
    invokeMock.mockImplementation(async (op: string, payload?: unknown) => {
      if (op === 'production.lexicon.get') {
        return {
          lexicon: {
            schemaVersion: 1,
            updatedAt: '2026-12-31T00:00:00Z',
            aliases: [
              {
                id: 'alias-hot-1',
                scope: 'project',
                normalizedKey: '神秘代号',
                rawSample: '神秘代号',
                targetId: 'recProj1',
                targetLabelSnapshot: '新疆新业气化炉',
                hitCount: 1,
                createdAt: '2026-12-31T00:00:00Z',
                updatedAt: '2026-12-31T00:00:00Z',
              },
            ],
            stopwords: [],
          },
        }
      }
      if (op === 'production.lexicon.save') {
        const p = payload as { lexicon: unknown }
        return { lexicon: p.lexicon }
      }
      if (op === 'production.getBindings') {
        return {
          configured: true,
          catalogStatus: 'live',
          cutting: { bound: true, tableId: 'tblCut', name: '下料产量记录', path: '生产管理/下料产量记录' },
          projectMaster: { bound: true, tableId: 'tblProj', name: '项目', baseId: 'bse1', baseName: '生产管理' },
          selected: { cutting: 'tblCut', projectMaster: 'tblProj' },
        }
      }
      if (op === 'production.checkSchema') {
        return {
          state: 'ready',
          message: 'ok',
          derivedProjectTable: { tableId: 'tblProj', tableName: '项目', baseId: 'bse1', baseName: '生产管理', linkFieldId: 'fldLink', linkFieldName: '项目', resolvedRoles: {} },
          cuttingColumns: [],
          projectColumns: [],
          projects: [
            { id: 'recProj1', name: '新疆新业气化炉', workOrder: 'WO-001', customer: '新疆新业', product: '气化炉', status: '生产' },
          ],
          intranetConfigExists: true,
        }
      }
      return {}
    })

    await act(async () => {
      root.render(
        <LocalDataProvider>
          <PageActiveProvider active>
            <RouteParamsProvider params={{}}>
              <ProductionMessagePage />
            </RouteParamsProvider>
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })
    await act(async () => {
      await Promise.resolve()
    })

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="原始消息"]')!
    await act(async () => {
      setNativeValue(textarea, '12.29 下料双班 神秘代号 2张 8吨')
      vi.advanceTimersByTime(260)
    })

    expect(container.querySelector<HTMLButtonElement>('button[aria-label="项目"]')?.getAttribute('data-match-confidence')).toBe('auto')

    const gearBtn = container.querySelector<HTMLButtonElement>('button[aria-label="配置"]')!
    await act(async () => {
      gearBtn.click()
    })

    const delBtn = document.querySelector<HTMLButtonElement>('button[aria-label="删除别名「神秘代号」"]')!
    await act(async () => {
      delBtn.click()
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(container.querySelector<HTMLButtonElement>('button[aria-label="项目"]')?.getAttribute('data-match-confidence')).toBe('unmatched')
  })

  it('preserves alias-matched draft without flashing unmatched when serviceReady transitions and lexicon resolves before projects', async () => {
    localStorage.setItem(
      PRODUCTION_MSG_DRAFT_KEY,
      JSON.stringify({
        text: '1.1下料今日双班，计划切割青岛门机项目钢板6张67吨',
        updatedAt: '2026-12-31T08:00:00.000Z',
        rows: [
          {
            id: 'draft-row-1',
            src: '1.1下料今日双班，计划切割青岛门机项目钢板6张67吨',
            lineIdx: 0,
            manual: false,
            selected: false,
            date: '2027-01-01',
            biz: '下料',
            shift: '双班',
            proj: '70126010 - 青岛港 - 岸桥1号',
            projId: 'recProj4',
            matchConfidence: 'auto',
            n: '6',
            w: '67',
            dirtyFields: {},
            spans: {},
            rawQueries: { proj: '青岛门机' },
            matchedBy: { proj: 'alias' },
            matchedAliasId: { proj: 'alias-qd-1' },
          },
        ],
      }),
    )

    let resolveSchema!: (val: unknown) => void
    const schemaPromise = new Promise((resolve) => {
      resolveSchema = resolve
    })

    invokeMock.mockImplementation(async (op: string) => {
      if (op === 'production.lexicon.get') {
        return {
          lexicon: {
            schemaVersion: 1,
            updatedAt: '2026-12-31T00:00:00Z',
            aliases: [
              {
                id: 'alias-qd-1',
                scope: 'project',
                normalizedKey: '青岛门机',
                rawSample: '青岛门机',
                targetId: 'recProj4',
                targetLabelSnapshot: '70126010 - 青岛港 - 岸桥1号',
                hitCount: 1,
                createdAt: '2026-12-31T00:00:00Z',
                updatedAt: '2026-12-31T00:00:00Z',
              },
            ],
            stopwords: [],
          },
        }
      }
      if (op === 'production.getBindings') {
        return {
          configured: true,
          catalogStatus: 'live',
          cutting: { bound: true, tableId: 'tblCut', name: '下料产量记录', path: '生产管理/下料产量记录' },
          projectMaster: { bound: true, tableId: 'tblProj', name: '项目', baseId: 'bse1', baseName: '生产管理' },
          selected: { cutting: 'tblCut', projectMaster: 'tblProj' },
        }
      }
      if (op === 'production.checkSchema') {
        return schemaPromise
      }
      return {}
    })

    // Phase 1: Sidecar starting up (serviceReady = false)
    await act(async () => {
      root.render(
        <LocalDataProvider>
          <PageActiveProvider active={true}>
            <RouteParamsProvider params={{}}>
              <ProductionMessagePage serviceReady={false} />
            </RouteParamsProvider>
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })

    const comboboxPhase1 = container.querySelector<HTMLButtonElement>('button[aria-label="项目"]')!
    expect(comboboxPhase1.getAttribute('aria-invalid')).toBeNull()
    expect(comboboxPhase1.textContent).toContain('70126010 - 青岛港 - 岸桥1号')
    expect(comboboxPhase1.querySelector('[data-alias-badge="true"]')?.textContent).toBe('记忆')
    expect(container.textContent).toContain('异常 0')
    expect(container.querySelector('[data-slot="skeleton"]')).toBeNull()
    const submitPhase1 = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('写入'),
    )!
    expect(submitPhase1.disabled).toBe(true)

    // Phase 2: serviceReady = true, lexicon resolves while checkSchema is still pending
    await act(async () => {
      root.render(
        <LocalDataProvider>
          <PageActiveProvider active={true}>
            <RouteParamsProvider params={{}}>
              <ProductionMessagePage serviceReady={true} />
            </RouteParamsProvider>
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    const comboboxPhase2 = container.querySelector<HTMLButtonElement>('button[aria-label="项目"]')!
    expect(comboboxPhase2.getAttribute('aria-invalid')).toBeNull()
    expect(comboboxPhase2.textContent).toContain('70126010 - 青岛港 - 岸桥1号')
    expect(comboboxPhase2.querySelector('[data-alias-badge="true"]')?.textContent).toBe('记忆')
    expect(container.textContent).toContain('异常 0')
    expect(JSON.parse(localStorage.getItem(PRODUCTION_MSG_DRAFT_KEY) || '{}').rows[0].projId).toBe('recProj4')

    // Phase 3: checkSchema resolves with projects
    await act(async () => {
      resolveSchema({
        state: 'ready',
        message: 'ok',
        derivedProjectTable: {
          tableId: 'tblProj',
          tableName: '项目',
          baseId: 'bse1',
          baseName: '生产管理',
          linkFieldId: 'fldLink',
          linkFieldName: '项目',
          resolvedRoles: {},
        },
        cuttingColumns: [],
        projectColumns: [],
        projects: [
          { id: 'recProj4', name: '70126010 - 青岛港 - 岸桥1号', workOrder: '70126010', customer: '青岛港', product: '岸桥1号', status: '生产' },
        ],
        intranetConfigExists: true,
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    const comboboxPhase3 = container.querySelector<HTMLButtonElement>('button[aria-label="项目"]')!
    expect(comboboxPhase3.getAttribute('aria-invalid')).toBeNull()
    expect(comboboxPhase3.getAttribute('data-match-confidence')).toBe('auto')
    expect(comboboxPhase3.querySelector('[data-alias-badge="true"]')?.textContent).toBe('记忆')
    expect(container.querySelector('[aria-label="正在加载项目主表"]')).toBeNull()
    const submitPhase3 = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('写入并同步 1 条'),
    )!
    expect(submitPhase3.disabled).toBe(false)
  })

  it('preserves alias-matched draft without wiping it when projects resolve before lexicon (reverse race)', async () => {
    localStorage.setItem(
      PRODUCTION_MSG_DRAFT_KEY,
      JSON.stringify({
        text: '1.1下料今日双班，计划切割青岛门机项目钢板6张67吨',
        updatedAt: '2026-12-31T08:00:00.000Z',
        rows: [
          {
            id: 'draft-row-rev',
            src: '1.1下料今日双班，计划切割青岛门机项目钢板6张67吨',
            lineIdx: 0,
            manual: false,
            selected: false,
            date: '2027-01-01',
            biz: '下料',
            shift: '双班',
            proj: '70126010 - 青岛港 - 岸桥1号',
            projId: 'recProj4',
            matchConfidence: 'auto',
            n: '6',
            w: '67',
            dirtyFields: {},
            spans: {},
            rawQueries: { proj: '青岛门机' },
            matchedBy: { proj: 'alias' },
            matchedAliasId: { proj: 'alias-qd-1' },
          },
        ],
      }),
    )

    let resolveLexicon!: (val: unknown) => void
    const lexiconPromise = new Promise((resolve) => {
      resolveLexicon = resolve
    })

    invokeMock.mockImplementation(async (op: string) => {
      if (op === 'production.lexicon.get') {
        return lexiconPromise
      }
      if (op === 'production.getBindings') {
        return {
          configured: true,
          catalogStatus: 'live',
          cutting: { bound: true, tableId: 'tblCut', name: '下料产量记录', path: '生产管理/下料产量记录' },
          projectMaster: { bound: true, tableId: 'tblProj', name: '项目', baseId: 'bse1', baseName: '生产管理' },
          selected: { cutting: 'tblCut', projectMaster: 'tblProj' },
        }
      }
      if (op === 'production.checkSchema') {
        return {
          state: 'ready',
          message: 'ok',
          derivedProjectTable: {
            tableId: 'tblProj',
            tableName: '项目',
            baseId: 'bse1',
            baseName: '生产管理',
            linkFieldId: 'fldLink',
            linkFieldName: '项目',
            resolvedRoles: {},
          },
          cuttingColumns: [],
          projectColumns: [],
          projects: [
            { id: 'recProj4', name: '70126010 - 青岛港 - 岸桥1号', workOrder: '70126010', customer: '青岛港', product: '岸桥1号', status: '生产' },
          ],
          intranetConfigExists: true,
        }
      }
      return {}
    })

    await renderPage()
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    // Projects have resolved, but lexicon is still pending: draft must not be wiped to unmatched
    const comboboxPending = container.querySelector<HTMLButtonElement>('button[aria-label="项目"]')!
    expect(comboboxPending.getAttribute('aria-invalid')).toBeNull()
    expect(comboboxPending.getAttribute('data-match-confidence')).toBe('auto')
    expect(comboboxPending.textContent).toContain('70126010 - 青岛港 - 岸桥1号')
    expect(container.textContent).toContain('异常 0')
    const submitPending = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('写入'),
    )!
    expect(submitPending.disabled).toBe(true)
    expect(JSON.parse(localStorage.getItem(PRODUCTION_MSG_DRAFT_KEY) || '{}').rows[0].projId).toBe('recProj4')

    // Now lexicon resolves
    await act(async () => {
      resolveLexicon({
        lexicon: {
          schemaVersion: 1,
          updatedAt: '2026-12-31T00:00:00Z',
          aliases: [
            {
              id: 'alias-qd-1',
              scope: 'project',
              normalizedKey: '青岛门机',
              rawSample: '青岛门机',
              targetId: 'recProj4',
              targetLabelSnapshot: '70126010 - 青岛港 - 岸桥1号',
              hitCount: 1,
              createdAt: '2026-12-31T00:00:00Z',
              updatedAt: '2026-12-31T00:00:00Z',
            },
          ],
          stopwords: [],
        },
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    const comboboxReady = container.querySelector<HTMLButtonElement>('button[aria-label="项目"]')!
    expect(comboboxReady.getAttribute('aria-invalid')).toBeNull()
    expect(comboboxReady.getAttribute('data-match-confidence')).toBe('auto')
    expect(comboboxReady.querySelector('[data-alias-badge="true"]')?.textContent).toBe('记忆')
    expect(container.querySelector('[aria-label="正在加载项目主表"]')).toBeNull()
    const submitBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('写入并同步 1 条'),
    )!
    expect(submitBtn.disabled).toBe(false)
  })

  it('settles hydration and resolves non-alias rows when lexicon load fails after projects resolve', async () => {
    localStorage.setItem(
      PRODUCTION_MSG_DRAFT_KEY,
      JSON.stringify({
        text: '12.18下料双班切割新疆新业气化炉项目2张16吨',
        updatedAt: '2026-12-31T08:00:00.000Z',
        rows: [
          {
            id: 'draft-row-fail-lex',
            src: '12.18下料双班切割新疆新业气化炉项目2张16吨',
            lineIdx: 0,
            manual: false,
            selected: false,
            date: '2026-12-18',
            biz: '下料',
            shift: '双班',
            proj: '新疆新业气化炉',
            projId: undefined,
            matchConfidence: 'unmatched',
            n: '2',
            w: '16',
            dirtyFields: {},
            spans: {},
          },
        ],
      }),
    )

    let rejectLexicon!: (err: Error) => void
    const lexiconPromise = new Promise((_, reject) => {
      rejectLexicon = reject
    })

    invokeMock.mockImplementation(async (op: string) => {
      if (op === 'production.lexicon.get') {
        return lexiconPromise
      }
      if (op === 'production.getBindings') {
        return {
          configured: true,
          catalogStatus: 'live',
          cutting: { bound: true, tableId: 'tblCut', name: '下料产量记录', path: '生产管理/下料产量记录' },
          projectMaster: { bound: true, tableId: 'tblProj', name: '项目', baseId: 'bse1', baseName: '生产管理' },
          selected: { cutting: 'tblCut', projectMaster: 'tblProj' },
        }
      }
      if (op === 'production.checkSchema') {
        return {
          state: 'ready',
          message: 'ok',
          derivedProjectTable: {
            tableId: 'tblProj',
            tableName: '项目',
            baseId: 'bse1',
            baseName: '生产管理',
            linkFieldId: 'fldLink',
            linkFieldName: '项目',
            resolvedRoles: {},
          },
          cuttingColumns: [],
          projectColumns: [],
          projects: [
            { id: 'recProj1', name: '新疆新业气化炉', workOrder: 'WO-001', customer: '新疆新业', product: '气化炉', status: '生产' },
          ],
          intranetConfigExists: true,
        }
      }
      return {}
    })

    await renderPage()
    await act(async () => {
      rejectLexicon(new Error('Lexicon read failed'))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(container.querySelector('[aria-label="正在加载项目主表"]')).toBeNull()
    const combobox = container.querySelector<HTMLButtonElement>('button[aria-label="项目"]')!
    expect(combobox.getAttribute('data-match-confidence')).toBe('auto')
    expect(combobox.textContent).toContain('新疆新业气化炉')
    const submitBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('写入并同步 1 条'),
    )!
    expect(submitBtn.disabled).toBe(false)
  })
})
