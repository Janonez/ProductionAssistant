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
          derivedProjectTable: {
            tableId: 'tblProj',
            tableName: '项目',
            baseId: 'bse1',
            baseName: '生产管理',
            linkFieldId: 'fldLinkProj',
            linkFieldName: '项目',
            resolvedRoles: {
              projectName: { fieldId: 'fldProj', fieldName: '项目' },
              workOrder: { fieldId: 'fldWo', fieldName: '工作令' },
              customer: { fieldId: 'fldCust', fieldName: '用户' },
              product: { fieldId: 'fldProd', fieldName: '产品' },
              status: { fieldId: 'fldStatus', fieldName: '状态' },
            },
          },
          cuttingColumns: [
            { name: '业务', column: '业务', group: 'business', status: 'ready', present: true, expectedType: 'singleLineText', detail: '就绪' },
            { name: '同步状态', column: '同步状态', group: 'metadata', status: 'options_missing', present: true, expectedType: 'singleSelect', missingOptions: ['状态未知'], detail: '缺少选项：状态未知' },
          ],
          projectColumns: [
            { role: 'projectName', name: '项目名称（项目）', column: '项目', group: 'project', status: 'ready', present: true, expectedType: 'formula', detail: '已映射「项目」' },
          ],
          resolvedProjectFields: { projectName: '项目', workOrder: '工作令', customer: '用户', product: '产品', status: '状态' },
          projects: [
            { id: 'rec1', name: '滨海项目A', workOrder: 'WO-001', customer: '某客户', product: '门座起重机', status: '生产' },
          ],
          projectsUpdatedAt: '2026-12-24T08:00:00.000Z',
          projectLoadError: null,
          syncRuleSummary: {
            enabled: true,
            displayName: '滨海公司-下料',
            reportPath: ['制造部日报管理', '滨海公司', '下料'],
            offsetDays: 0,
            skipIfUnchanged: true,
            fields: [
              { cell: 'L1', label: '班次', source: 'record.shift', onEmpty: 'keep' },
              { cell: 'E7', label: '工作令', source: 'project.workOrder', onEmpty: 'keep' },
              { cell: 'F7', label: '用户', source: 'project.customer', onEmpty: 'keep' },
              { cell: 'G7', label: '张数', source: 'record.n', format: 'integer', onEmpty: 'keep' },
              { cell: 'H7', label: '重量', source: 'record.w', format: 'number:2', onEmpty: 'fail' },
            ],
            configPath: 'C:\\data\\intranet-sync.yaml',
          },
          intranetConfigExists: true,
          intranetConfigSummary: '滨海公司-下料',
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
    expect(container.textContent).toContain('暂无已提交的生产记录')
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

  it('hides manual table selects in healthy state, renders 5-cell rules UI, refreshes projects, and deep-links settings', async () => {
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
    await act(async () => { await Promise.resolve() })

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="配置"]')!.click()
    })

    const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-labelledby="pm-config-title"]')!
    // Healthy state hides manual binding dropdowns & save button
    expect(dialog.textContent).not.toContain('保存绑定')
    expect(dialog.textContent).toContain('自动关联：项目（生产管理）')
    expect(dialog.textContent).toContain('已缓存 1 个项目')
    // 5-cell business rules UI
    expect(dialog.textContent).toContain('填报规则 · 滨海公司-下料')
    expect(dialog.textContent).toContain('L1')
    expect(dialog.textContent).toContain('E7')
    expect(dialog.textContent).toContain('关联项目 / 工作令')
    expect(dialog.textContent).toContain('H7')
    expect(dialog.textContent).toContain('空值拦截')

    const checkBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('核对列结构'))!
    await act(async () => { checkBtn.click(); await Promise.resolve() })

    const list = dialog.querySelector('[role="list"][aria-label="列结构核对结果"]')!
    expect(list.textContent).toContain('就绪')
    expect(list.textContent).toContain('缺少选项：状态未知')
    expect(list.querySelector('.bg-success')).toBeTruthy()
    expect(list.querySelector('.bg-emerald-500\\/12')).toBeNull()

    const autoSyncSwitch = dialog.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="写入后自动同步内网"]')!
    await act(async () => { autoSyncSwitch.click() })
    const savedConfig = JSON.parse(localStorage.getItem('pa.production-message.config.v1') || '{}')
    expect(savedConfig.autoSyncFineReport).toBe(false)
    expect(savedConfig.configVersion).toBe(2)
    expect(dialog.textContent).toContain('已保存')

    const refreshProjBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('刷新项目缓存'))!
    await act(async () => { refreshProjBtn.click(); await Promise.resolve() })
    expect(toastMock.success).toHaveBeenCalledWith('已刷新项目缓存')

    const openFileBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('查看底层规则文件'))!
    await act(async () => { openFileBtn.click(); await Promise.resolve() })
    expect(invokeMock).toHaveBeenCalledWith('intranet.openSyncConfig', {})
    expect(toastMock.success).toHaveBeenCalledWith('已在资源管理器中定位同步规则文件')

    const manageBtns = [...dialog.querySelectorAll<HTMLButtonElement>('section[aria-label="引用的全局连接"] button')]
    expect(manageBtns).toHaveLength(2)
    await act(async () => { manageBtns[1].click() })
    expect(document.querySelector('[role="dialog"][aria-labelledby="pm-config-title"]')).toBeNull()
    expect(openSettingsSpy).toHaveBeenCalledWith({ item: 'intranet' })
  })

  it('displays explicit error instead of silent 0 count when project loading fails', async () => {
    invokeMock.mockImplementation(async (op: string) => {
      if (op === 'production.getBindings') {
        return {
          configured: true,
          catalogStatus: 'live',
          cutting: { bound: true, tableId: 'tblCut', name: '下料产量记录', path: '生产管理/下料产量记录' },
          usesBusinessSections: false,
          businessSections: [],
          sources: [],
          selected: { cutting: 'tblCut' },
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
          projects: null,
          projectLoadError: '读取项目表失败：Teable HTTP 403',
          intranetConfigExists: true,
        }
      }
      return {}
    })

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
    await act(async () => { await Promise.resolve() })

    expect(container.textContent).toContain('读取项目表失败：Teable HTTP 403')
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="配置"]')!.click()
    })
    const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-labelledby="pm-config-title"]')!
    expect(dialog.textContent).toContain('读取项目表失败：Teable HTTP 403')
    expect(dialog.textContent).not.toContain('已缓存 0 个项目')
  })
})
