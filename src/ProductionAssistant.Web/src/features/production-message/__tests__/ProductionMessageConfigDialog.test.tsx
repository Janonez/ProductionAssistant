import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalDataProvider } from '../../../app/LocalData'
import { PageActiveProvider, RouteParamsProvider } from '../../../components/layout/HeaderActionsContext'
import * as navigation from '../../../routes/navigation'
import { ProductionMessageLexiconSection } from '../ProductionMessageLexiconSection'
import { createEmptyLexicon, type ProductionMessageLexicon } from '../lexicon-types'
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

  it('manages project/shift aliases, stale master status, search, and stopwords in ProductionMessageLexiconSection', async () => {
    let currentLexicon: ProductionMessageLexicon = {
      ...createEmptyLexicon('2026-12-31T00:00:00Z'),
      aliases: [
        {
          id: 'a-proj-live',
          scope: 'project',
          normalizedKey: '新港二期',
          rawSample: '新港二期',
          targetId: 'rec1',
          targetLabelSnapshot: '滨海项目A',
          hitCount: 5,
          createdAt: '2026-12-31T00:00:00Z',
          updatedAt: '2026-12-31T00:00:00Z',
          lastHitAt: '2026-12-31T02:00:00Z',
        },
        {
          id: 'a-proj-stale',
          scope: 'project',
          normalizedKey: '旧项目简称',
          rawSample: '旧项目简称',
          targetId: 'recDeleted',
          targetLabelSnapshot: '已删除项目X',
          hitCount: 1,
          createdAt: '2026-12-31T00:00:00Z',
          updatedAt: '2026-12-31T00:00:00Z',
        },
        {
          id: 'a-shift-1',
          scope: 'shift',
          normalizedKey: '两班',
          rawSample: '两班',
          targetId: '双班',
          targetLabelSnapshot: '双班',
          hitCount: 2,
          createdAt: '2026-12-31T00:00:00Z',
          updatedAt: '2026-12-31T00:00:00Z',
        },
      ],
      stopwords: [
        {
          id: 'sw-1',
          normalizedKey: '辛苦大家',
          rawSample: '辛苦大家',
          createdAt: '2026-12-31T00:00:00Z',
        },
      ],
    }

    const projects = [
      { id: 'rec1', name: '滨海项目A', workOrder: 'WO-001', customer: '某客户', product: '门座起重机', status: '生产' },
      { id: 'rec2', name: '青岛项目B', workOrder: 'WO-002', customer: '青岛港', product: '岸桥', status: '生产' },
    ]

    const onMutateLexicon = vi.fn((mutator: (cur: ProductionMessageLexicon) => ProductionMessageLexicon) => {
      currentLexicon = mutator(currentLexicon)
      renderSection()
    })

    function renderSection() {
      root.render(
        <ProductionMessageLexiconSection
          lexicon={currentLexicon}
          projects={projects}
          onMutateLexicon={onMutateLexicon}
        />,
      )
    }

    await act(async () => {
      renderSection()
    })

    expect(container.textContent).toContain('别名映射 3')
    expect(container.textContent).toContain('忽略词 1')
    expect(container.textContent).toContain('5 次')
    expect(container.textContent).toContain('主数据已失效')

    // Search filter
    const searchInput = container.querySelector<HTMLInputElement>('input[aria-label="搜索词库"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(searchInput, '两班')
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(container.textContent).toContain('两班')
    expect(container.textContent).not.toContain('新港二期')

    const clearSearchBtn = container.querySelector<HTMLButtonElement>('button[aria-label="清空词库搜索"]')!
    await act(async () => {
      clearSearchBtn.click()
    })
    expect(container.textContent).toContain('新港二期')

    // Delete alias
    const delBtn = container.querySelector<HTMLButtonElement>('button[aria-label="删除别名「旧项目简称」"]')!
    await act(async () => {
      delBtn.click()
    })
    expect(onMutateLexicon).toHaveBeenCalledTimes(1)
    expect(currentLexicon.aliases.some((a) => a.id === 'a-proj-stale')).toBe(false)

    // Switch to stopwords tab, add and remove stopword
    const stopwordTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((t) =>
      t.textContent?.includes('忽略词'),
    )!
    await act(async () => {
      stopwordTab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      stopwordTab.click()
    })
    expect(container.textContent).toContain('辛苦大家')

    const swInput = container.querySelector<HTMLInputElement>('input[aria-label="新增忽略词"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(swInput, '加急处理')
      swInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const addSwBtn = [...container.querySelectorAll<HTMLButtonElement>('section[aria-label="解析词库"] button')].find(
      (b) => b.textContent === '添加',
    )!
    await act(async () => {
      addSwBtn.click()
    })
    expect(currentLexicon.stopwords.some((s) => s.rawSample === '加急处理')).toBe(true)

    const removeSwBtn = container.querySelector<HTMLButtonElement>('button[aria-label="移除忽略词「辛苦大家」"]')!
    await act(async () => {
      removeSwBtn.click()
    })
    expect(currentLexicon.stopwords.some((s) => s.rawSample === '辛苦大家')).toBe(false)
  })
})
