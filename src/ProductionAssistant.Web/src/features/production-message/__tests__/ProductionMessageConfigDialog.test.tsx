import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalDataProvider } from '../../../app/LocalData'
import { PageActiveProvider, RouteParamsProvider } from '../../../components/layout/HeaderActionsContext'
import * as navigation from '../../../routes/navigation'
import ProductionMessagePage from '../ProductionMessagePage'

const { invokeMock, toastMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  toastMock: { success: vi.fn(), error: vi.fn() },
}))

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
  toast: toastMock,
}))

describe('ProductionMessagePage shell & ProductionMessageConfigDialog', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    localStorage.clear()
    invokeMock.mockReset()
    toastMock.success.mockReset()
    toastMock.error.mockReset()
    HTMLElement.prototype.scrollIntoView ??= vi.fn()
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
          state: 'missing_columns',
          message: '部分列缺失',
          cuttingColumns: [
            { name: '业务', column: '业务', group: 'business', status: 'ready', present: true, expectedType: 'singleLineText', detail: '就绪' },
            { name: '同步状态', column: '同步状态', group: 'metadata', status: 'options_missing', present: true, expectedType: 'singleSelect', missingOptions: ['状态未知'], detail: '缺少选项：状态未知' },
          ],
          projectColumns: [
            { role: 'projectName', name: '项目名称（项目）', column: '项目', group: 'project', status: 'ready', present: true, expectedType: 'formula', detail: '已映射「项目」' },
          ],
          resolvedProjectFields: { projectName: '项目', workOrder: '工作令', customer: '用户' },
          intranetConfigExists: true,
          intranetConfigSummary: '滨海公司-下料',
        }
      }
      if (op === 'data.queryTable') {
        return {
          succeeded: true,
          records: [
            { recordId: 'rec1', fields: { 项目: '滨海项目A', 工作令: 'WO-001', 用户: '某客户' } },
          ],
        }
      }
      if (op === 'intranet.openSyncConfig') {
        return { ok: true, path: 'C:\\data\\intranet-sync.yaml' }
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
    vi.restoreAllMocks()
  })

  it('switches between 录入 and 记录 tabs and opens solid config dialog without highlighting close button', async () => {
    await act(async () => {
      root.render(
        <LocalDataProvider>
          <PageActiveProvider active={true}>
            <RouteParamsProvider params={{}}>
              <ProductionMessagePage />
            </RouteParamsProvider>
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })

    expect(container.querySelector('h1')?.textContent).toBe('生产消息')
    const recordsTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(t => t.textContent === '记录')!
    await act(async () => { recordsTab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); recordsTab.click() })
    expect(container.textContent).toContain('已提交的生产消息记录将展示在此处')
    expect(container.textContent).not.toContain('待开发')

    const gearBtn = container.querySelector<HTMLButtonElement>('button[aria-label="配置"]')!
    await act(async () => { gearBtn.click() })

    const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-labelledby="pm-config-title"]')!
    expect(dialog).toBeTruthy()
    expect(dialog.className).not.toContain('backdrop-blur')
    const closeBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="关闭配置"]')!
    expect(document.activeElement).not.toBe(closeBtn)

    await act(async () => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.querySelector('[role="dialog"][aria-labelledby="pm-config-title"]')).toBeNull()
  })

  it('renders flat schema check, persists switch toggles, refreshes projects, opens sync config, and deep-links settings', async () => {
    const openSettingsSpy = vi.spyOn(navigation, 'openSettingsRoute').mockImplementation(() => true)

    await act(async () => {
      root.render(
        <LocalDataProvider>
          <PageActiveProvider active={true}>
            <RouteParamsProvider params={{}}>
              <ProductionMessagePage />
            </RouteParamsProvider>
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="配置"]')!.click()
    })

    const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-labelledby="pm-config-title"]')!
    const checkBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('核对列结构'))!
    await act(async () => { checkBtn.click(); await Promise.resolve() })

    const list = dialog.querySelector('[role="list"][aria-label="列结构核对结果"]')!
    expect(list.textContent).toContain('就绪')
    expect(list.textContent).toContain('缺少选项：状态未知')
    expect(list.querySelector('.bg-success')).toBeTruthy()
    expect(list.querySelector('.bg-emerald-500\\/12')).toBeNull()

    const autoSyncSwitch = dialog.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="写入后自动同步内网"]')!
    await act(async () => { autoSyncSwitch.click() })
    expect(JSON.parse(localStorage.getItem('pa.production-message.config.v1') || '{}').autoSyncFineReport).toBe(true)
    expect(dialog.textContent).toContain('已保存')

    const refreshProjBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('刷新项目表'))!
    await act(async () => { refreshProjBtn.click(); await Promise.resolve() })
    expect(toastMock.success).toHaveBeenCalledWith('已刷新 1 条项目数据')

    const openFileBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('打开文件'))!
    await act(async () => { openFileBtn.click(); await Promise.resolve() })
    expect(invokeMock).toHaveBeenCalledWith('intranet.openSyncConfig', {})
    expect(toastMock.success).toHaveBeenCalledWith('已在资源管理器中定位同步规则文件')

    const manageBtns = [...dialog.querySelectorAll<HTMLButtonElement>('section[aria-label="引用的全局连接"] button')]
    expect(manageBtns).toHaveLength(2)
    await act(async () => { manageBtns[1].click() })
    expect(document.querySelector('[role="dialog"][aria-labelledby="pm-config-title"]')).toBeNull()
    expect(openSettingsSpy).toHaveBeenCalledWith({ item: 'intranet' })
  })
})
