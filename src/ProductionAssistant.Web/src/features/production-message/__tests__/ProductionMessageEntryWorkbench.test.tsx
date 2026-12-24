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
      if (op === 'data.queryTable') {
        return {
          succeeded: true,
          records: [
            { recordId: 'recProj1', fields: { 项目: '新疆新业气化炉', 工作令: 'WO-001', 用户: '新疆新业' } },
            { recordId: 'recProj2', fields: { 项目: '青岛海湾合成气', 工作令: 'WO-002', 用户: '青岛海湾' } },
          ],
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
    expect(container.querySelectorAll('tbody tr[data-row-id].h-\\[38px\\]')).toHaveLength(16)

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
})
