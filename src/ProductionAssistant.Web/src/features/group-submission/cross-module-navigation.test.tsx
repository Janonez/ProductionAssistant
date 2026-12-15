// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalDataProvider } from '../../app/LocalData'
import {
  PageActiveProvider,
  RouteParamsProvider,
  useActiveRouteParams,
  usePageActive,
} from '../../components/layout/HeaderActionsContext'
import { AutomationPage } from '../daily-report/AutomationPage'
import { DailyWeldPage } from '../daily-weld/DailyWeldPage'
import ProductionMessagePage from '../production-message/ProductionMessagePage'
import { GroupSubmissionPage } from './GroupSubmissionPage'

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }))

vi.mock('../../bridge/index', () => ({
  invoke: invokeMock,
  isDesktopBridge: () => true,
  onBridgeEvent: () => () => {},
}))

describe('C1.1c cross-module navigation and keep-alive', () => {
  let container: HTMLDivElement
  let root: Root
  let originalUrl: string

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    originalUrl = window.location.href
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    invokeMock.mockReset()
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    window.history.replaceState(null, '', originalUrl)
    vi.restoreAllMocks()
  })

  it('exposes usePageActive and RouteParamsProvider to keep-alive children', async () => {
    const snapshots: Array<{ active: boolean; date?: string }> = []
    function Probe() {
      const active = usePageActive()
      const params = useActiveRouteParams()
      snapshots.push({ active, date: params.date })
      return <div data-active={String(active)}>{params.date ?? ''}</div>
    }

    await act(async () => {
      root.render(
        <PageActiveProvider active={true}>
          <RouteParamsProvider params={{ date: '2026-12-10', navToken: '1' }}>
            <Probe />
          </RouteParamsProvider>
        </PageActiveProvider>,
      )
    })
    expect(container.querySelector('[data-active="true"]')?.textContent).toBe('2026-12-10')

    await act(async () => {
      root.render(
        <PageActiveProvider active={false}>
          <RouteParamsProvider params={{}}>
            <Probe />
          </RouteParamsProvider>
        </PageActiveProvider>,
      )
    })
    expect(container.querySelector('[data-active="false"]')?.textContent).toBe('')

    await act(async () => {
      root.render(
        <PageActiveProvider active={true}>
          <RouteParamsProvider params={{ date: '2026-12-12', navToken: '2' }}>
            <Probe />
          </RouteParamsProvider>
        </PageActiveProvider>,
      )
    })
    expect(snapshots[snapshots.length - 1]).toEqual({ active: true, date: '2026-12-12' })
  })

  it('ProductionMessagePage updates target date on initial and keep-alive re-activation without overwriting draft', async () => {
    invokeMock.mockImplementation(async (op: string) => {
      if (op === 'production.getBindings') {
        return {
          configured: true,
          cutting: { bound: true, name: '下料库' },
          towerDaily: { bound: true, name: '塔筒库' },
          sources: [],
          businessSections: [],
          usesBusinessSections: false,
          selected: { cutting: 'c1', towerDaily: 't1' },
        }
      }
      if (op === 'production.parse') return []
      return {}
    })

    await act(async () => {
      root.render(
        <LocalDataProvider>
          <PageActiveProvider active={true}>
            <RouteParamsProvider params={{ date: '2026-12-11', metric: '下料', navToken: '1' }}>
              <ProductionMessagePage />
            </RouteParamsProvider>
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })

    expect(container.textContent).toContain('2026-12-11')
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="原始消息"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(textarea, '未提交的草稿消息')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })

    await act(async () => {
      root.render(
        <LocalDataProvider>
          <PageActiveProvider active={false}>
            <RouteParamsProvider params={{}}>
              <ProductionMessagePage />
            </RouteParamsProvider>
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })

    await act(async () => {
      root.render(
        <LocalDataProvider>
          <PageActiveProvider active={true}>
            <RouteParamsProvider params={{ date: '2026-12-14', metric: '下料', navToken: '2' }}>
              <ProductionMessagePage />
            </RouteParamsProvider>
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })

    expect(container.textContent).toContain('2026-12-14')
    expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="原始消息"]')!.value).toBe('未提交的草稿消息')
  })

  it('DailyWeldPage switches month and highlights date row for date and month-only navigation', async () => {
    invokeMock.mockImplementation(async (op: string) => {
      if (op === 'weld.getState') {
        return {
          configured: true,
          binding: { bound: true, name: '焊接库', path: '' },
          usesBusinessSections: false,
          businessSections: [],
          sources: [{ id: 'w1', name: '焊接库', path: '' }],
          selected: 'w1',
        }
      }
      if (op === 'weld.generate') {
        return [
          { date: '2026-10-14', weekday: '周三', isWeekend: false, qty: 20 },
          { date: '2026-10-15', weekday: '周四', isWeekend: false, qty: 30 },
        ]
      }
      return {}
    })

    await act(async () => {
      root.render(
        <LocalDataProvider>
          <PageActiveProvider active={true}>
            <RouteParamsProvider params={{ date: '2026-10-14', month: '2026-10', metric: '焊接', navToken: '1' }}>
              <DailyWeldPage openSettings={() => {}} />
            </RouteParamsProvider>
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })

    expect(container.textContent).toContain('2026-10-14')

    const totalInput = container.querySelector<HTMLInputElement>('input[aria-label="计划焊接总量"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(totalInput, '50')
      totalInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const nextBtn = [...container.querySelectorAll('button')].find(b => b.textContent?.includes('下一步'))!
    await act(async () => { nextBtn.click() })

    expect(container.textContent).toContain('2026 年 10 月每日拆分详情')
    expect(container.querySelector('[data-highlighted-date="true"]')?.textContent).toContain('2026-10-14')

    // Re-activate with month-only navigation (for C1.3 compatibility)
    await act(async () => {
      root.render(
        <LocalDataProvider>
          <PageActiveProvider active={true}>
            <RouteParamsProvider params={{ month: '2026-11', navToken: '2' }}>
              <DailyWeldPage openSettings={() => {}} />
            </RouteParamsProvider>
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })
    expect(container.textContent).toContain('第 1 步')
    expect(container.textContent).toContain('2026 年')
    expect(container.textContent).toContain('11 月')
  })

  it('AutomationPage auto-opens notion_fill detail and forwards date updates across keep-alive', async () => {
    invokeMock.mockImplementation(async (op: string) => {
      if (op === 'automation.list') {
        return {
          tasks: [{
            id: 'nf-1',
            taskType: 'notion_fill',
            taskTypeName: '原材料入库',
            name: '原材料自动入库',
            schedule: '每天 01:00',
            connectionStatus: '已连接',
            status: 'ready',
            lastRun: '从未运行',
            isEnabled: false,
            schedulingAvailable: true,
          }],
          availableTaskTypes: ['notion_fill'],
        }
      }
      if (op === 'notionFill.get') {
        return {
          id: 'nf-1',
          name: '原材料自动入库',
          runTime: '01:00',
          sourcePageUrl: 'http://93.example/page',
          username: 'user',
          passwordConfigured: true,
          notionConfigured: true,
          targetDataSourceName: '原材料入库数据库',
          validated: true,
          isEnabled: false,
          schedulingAvailable: true,
          schedule: '每天 01:00',
          schedulerInstalled: false,
          schedulerMessage: '',
          runs: [],
        }
      }
      return {}
    })

    await act(async () => {
      root.render(
        <LocalDataProvider>
          <PageActiveProvider active={true}>
            <RouteParamsProvider params={{ taskType: 'notion_fill', date: '2026-12-13', metric: '型材、板材', source: 'group-submission', navToken: '1' }}>
              <AutomationPage taskType="notion_fill" />
            </RouteParamsProvider>
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })

    expect(container.textContent).toContain('2026/12/13')
    expect(container.textContent).toContain('已定位至 2026-12-13')

    await act(async () => {
      root.render(
        <LocalDataProvider>
          <PageActiveProvider active={true}>
            <RouteParamsProvider params={{ taskType: 'notion_fill', date: '2026-12-14', metric: '型材', source: 'group-submission', navToken: '2' }}>
              <AutomationPage taskType="notion_fill" />
            </RouteParamsProvider>
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })

    expect(container.textContent).toContain('2026/12/14')
    expect(container.textContent).toContain('已定位至 2026-12-14（型材）')
  })

  it('GroupSubmissionPage navigates with params on missing-data click and does not auto-call prepareRun on back', async () => {
    window.history.replaceState(null, '', '?route=daily-report&taskType=tencent_sheet_fill')
    invokeMock.mockImplementation(async (op: string) => {
      if (op === 'automation.list') {
        return { tasks: [{ id: 'group', name: '集团表', taskType: 'tencent_sheet_fill' }] }
      }
      if (op === 'tencentSheet.get') {
        return { id: 'group', name: '集团表', configRevision: 1, businessDate: '2026-12-14', config: { documentUrl: 'https://docs.qq.com/sheet/demo' } }
      }
      if (op === 'groupSubmission.getConfiguration') {
        return {
          revision: 1,
          businesses: [],
          rules: { automatic: false, time: '09:00', weekdays: [1, 2, 3, 4, 5], missingData: 'wait', retryMinutes: 10, retryUntil: '18:00', businessDateMode: 'yesterday', conflictPolicy: 'ask' },
          hasBusiness: true,
          nextRunAt: null,
          dataOptions: [],
          readiness: { totalBusinesses: 1, runnableBusinesses: 1, needsRebindCount: 0, needsPositionCount: 0, verificationErrorCount: 0, issues: [] },
        }
      }
      if (op === 'groupSubmission.getRuns') return { runs: [] }
      if (op === 'settings.tencentSessionStatus') return { state: 'verified' }
      if (op === 'data.listConnections') return { connections: [{ id: 'teable', status: 'connected' }] }
      if (op === 'groupSubmission.prepareRun') {
        return {
          status: 'needs_attention',
          planToken: null,
          expiresAt: null,
          configurationRevision: 1,
          targetDate: '2026-12-14',
          businessDateMode: 'yesterday',
          conflictPolicy: 'ask',
          trigger: 'manual',
          document: { documentId: 'group', documentRevision: 1, documentUrl: 'https://docs.qq.com/sheet/demo', documentName: '集团表' },
          blockingError: null,
          summary: { total: 1, readyToWrite: 0, alreadySame: 0, conflictAsk: 0, conflictSkip: 0, missingData: 1, blocked: 0 },
          items: [{
            businessId: 'cut',
            businessName: '下料',
            status: 'missing_data',
            action: 'wait_missing',
            sourceModuleKey: 'production-message-cutting',
            sourceValue: { status: 'missing', rawNumber: null, text: null, rowCount: 0, unit: '吨' },
            reason: { code: 'MissingData', message: '当日暂无记录' },
          }],
        }
      }
      return {}
    })

    await act(async () => {
      root.render(
        <LocalDataProvider>
          <PageActiveProvider active={true}>
            <GroupSubmissionPage />
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })

    const prepareBtn = [...container.querySelectorAll('button')].find(b => b.textContent?.includes('获取数据'))
    expect(prepareBtn).toBeDefined()
    await act(async () => { prepareBtn!.click() })
    expect(invokeMock.mock.calls.filter(([op]) => op === 'groupSubmission.prepareRun')).toHaveLength(1)

    const navBtn = [...container.querySelectorAll('button')].find(b => b.textContent?.includes('去生产消息录入'))!
    await act(async () => { navBtn.click() })

    const searchParams = new URLSearchParams(window.location.search)
    expect(searchParams.get('route')).toBe('production-message')
    expect(searchParams.get('date')).toBe('2026-12-14')
    expect(searchParams.get('metric')).toBe('下料')
    expect(searchParams.get('source')).toBe('group-submission')

    // Simulate returning via history back (re-activating GroupSubmissionPage)
    await act(async () => {
      root.render(
        <LocalDataProvider>
          <PageActiveProvider active={false}>
            <GroupSubmissionPage />
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })
    await act(async () => {
      root.render(
        <LocalDataProvider>
          <PageActiveProvider active={true}>
            <GroupSubmissionPage />
          </PageActiveProvider>
        </LocalDataProvider>,
      )
    })

    expect(invokeMock.mock.calls.filter(([op]) => op === 'groupSubmission.prepareRun')).toHaveLength(1)
  })
})
