import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SubmissionWorkbench, type SubmissionWorkbenchProps } from './SubmissionWorkbench'
import type { GroupSubmissionPrepareRunResult, GroupSubmissionRunRecord } from './types'

let container: HTMLDivElement
let root: Root

const baseRun: GroupSubmissionRunRecord = {
  runId: 'run-latest',
  planToken: 'plan-latest',
  configurationRevision: 3,
  documentId: 'doc-1',
  documentRevision: 1,
  documentUrl: 'https://docs.qq.com/sheet/test',
  documentName: '2026年生产月报',
  targetDate: '2026-12-14',
  businessDateMode: 'yesterday',
  conflictPolicy: 'ask',
  trigger: 'manual',
  status: 'completed',
  startedAt: '2026-12-15T08:00:00+08:00',
  finishedAt: '2026-12-15T08:00:12+08:00',
  blockingError: null,
  summary: {
    total: 1,
    attempted: 1,
    completed: 1,
    alreadySame: 0,
    conflictPending: 0,
    conflictSkipped: 0,
    missingData: 0,
    blocked: 0,
    failed: 0,
    uncertain: 0,
  },
  diagnostics: { closedPreviewWindow: false },
  items: [],
}

function makePlan(overrides?: Partial<GroupSubmissionPrepareRunResult>): GroupSubmissionPrepareRunResult {
  return {
    status: 'ready',
    planToken: 'plan-1',
    expiresAt: '2099-12-31T23:59:59Z',
    configurationRevision: 3,
    targetDate: '2026-12-14',
    businessDateMode: 'yesterday',
    conflictPolicy: 'ask',
    trigger: 'manual',
    document: {
      documentId: 'doc-1',
      documentRevision: 1,
      documentUrl: 'https://docs.qq.com/sheet/test',
      documentName: '2026年生产月报',
    },
    blockingError: null,
    summary: {
      total: 0,
      readyToWrite: 0,
      alreadySame: 0,
      conflictAsk: 0,
      conflictSkip: 0,
      missingData: 0,
      blocked: 0,
    },
    items: [],
    ...overrides,
  }
}

async function renderWorkbench(props: Partial<SubmissionWorkbenchProps> = {}) {
  await act(async () => {
    root.render(
      <SubmissionWorkbench
        documentId="doc-1"
        documentName="2026年生产月报"
        documentUrl="https://docs.qq.com/sheet/test"
        businessDate="2026-12-14"
        configurationRevision={3}
        {...props}
      />,
    )
  })
}

const findButton = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes(label))

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe('SubmissionWorkbench', () => {
  it('renders all activated read-only states and keeps target document line without mode badges', async () => {
    const assertNoModeBadgesOrDevCopy = () => {
      const text = container.textContent ?? ''
      expect(text).toContain('目标文档')
      expect(text).toContain('2026年生产月报')
      expect(text).not.toContain('演练副本')
      expect(text).not.toContain('正式表')
      expect(text).not.toMatch(/尚未接入|待开发|占位/)
    }

    // 1. unfetched
    await renderWorkbench({ runs: [] })
    expect(container.querySelector('[data-workbench-state="unfetched"]')).not.toBeNull()
    expect(container.textContent).toContain('还没有取今天的数据')
    expect(findButton('获取数据')).toBeDefined()
    assertNoModeBadgesOrDevCopy()

    // 2. done
    await renderWorkbench({ runs: [baseRun] })
    expect(container.querySelector('[data-workbench-state="done"]')).not.toBeNull()
    expect(container.textContent).toContain('今天的填报已完成')
    expect(findButton('查看记录')).toBeDefined()
    assertNoModeBadgesOrDevCopy()

    // 3. running
    await renderWorkbench({ preparing: true, runs: [baseRun] })
    expect(container.querySelector('[data-workbench-state="running"]')).not.toBeNull()
    expect(container.textContent).toContain('正在核对')
    expect(container.querySelector('[aria-label="最近一次运行"]')).toBeNull()
    assertNoModeBadgesOrDevCopy()

    // 4. uptodate
    await renderWorkbench({
      plan: makePlan({
        items: [
          {
            businessId: 'cut',
            businessName: '下料量',
            status: 'already_same',
            action: 'skip_same',
            sourceValue: { status: 'ok', rawNumber: 132.5, text: '132.5', rowCount: 1, unit: '吨' },
            target: { sheetId: 's1', sheetName: '12月', row: 1, col: 1, address: 'F9' },
            existing: { rawValue: '132.5', displayText: '132.5', isEmpty: false, hasFormula: false },
            permission: { status: 'writable' },
            reason: { code: 'AlreadySame', message: '一致' },
          },
        ],
      }),
    })
    expect(container.querySelector('[data-workbench-state="uptodate"]')).not.toBeNull()
    expect(container.textContent).toContain('文档里已经是最新数据')
    expect(container.textContent).toContain('另有 1 项无需处理')
    assertNoModeBadgesOrDevCopy()

    // 5. clean (read-only ready state)
    await renderWorkbench({
      plan: makePlan({
        items: [
          {
            businessId: 'cut',
            businessName: '下料量',
            status: 'ready_to_write',
            action: 'write',
            sourceValue: { status: 'ok', rawNumber: 0, text: '0', rowCount: 1, unit: '吨' },
            target: { sheetId: 's1', sheetName: '12月', row: 1, col: 1, address: 'F9' },
            existing: { rawValue: '', displayText: '', isEmpty: true, hasFormula: false },
            permission: { status: 'writable' },
            reason: null,
          },
        ],
      }),
    })
    expect(container.querySelector('[data-workbench-state="clean"]')).not.toBeNull()
    expect(container.textContent).toContain('1 项数据已核对，没有冲突')
    expect(container.textContent).toContain('待写入 1 项')
    assertNoModeBadgesOrDevCopy()

    // 6. expired
    await renderWorkbench({
      plan: makePlan({
        expiresAt: '2020-01-01T00:00:00Z',
      }),
    })
    expect(container.querySelector('[data-workbench-state="expired"]')).not.toBeNull()
    expect(container.textContent).toContain('核对结果已过期')
    expect(findButton('重新核对')).toBeDefined()
    assertNoModeBadgesOrDevCopy()
  })

  it('displays explicit 0 as 0.00 吨 and never formats missing data as 0, with normal items collapsed by default', async () => {
    await renderWorkbench({
      plan: makePlan({
        status: 'needs_attention',
        items: [
          {
            businessId: 'cut',
            businessName: '下料量',
            status: 'ready_to_write',
            action: 'write',
            sourceValue: { status: 'ok', rawNumber: 0, text: '0', rowCount: 1, unit: '吨' },
            target: { sheetId: 's1', sheetName: '12月', row: 1, col: 1, address: 'F9' },
            existing: { rawValue: '', displayText: '', isEmpty: true, hasFormula: false },
            permission: { status: 'writable' },
            reason: null,
          },
          {
            businessId: 'weld',
            businessName: '焊接量',
            status: 'missing_data',
            action: 'wait_missing',
            sourceValue: { status: 'missing', rawNumber: null, text: null, rowCount: 0, unit: '吨' },
            target: { sheetId: 's1', sheetName: '12月', row: 2, col: 1, address: 'F10' },
            existing: { rawValue: '', displayText: '', isEmpty: true, hasFormula: false },
            permission: { status: 'writable' },
            reason: { code: 'MissingData', message: '无记录' },
          },
        ],
      }),
    })

    expect(container.querySelector('[data-workbench-state="issues_manual"]')).not.toBeNull()
    expect(container.textContent).toContain('有 1 项需要你处理')
    expect(container.textContent).toContain('其余 1 项已核对')
    expect(container.textContent).not.toContain('0.00 吨')

    const toggle = findButton('待写入 1 项')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await act(async () => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent).toContain('0.00 吨')
    expect(container.querySelector('.tabular-nums')).not.toBeNull()
  })

  it('triggers openSettings("tencent") on login state and openSettings("teable") on dbfail state', async () => {
    const onOpenSettings = vi.fn()

    await renderWorkbench({
      plan: makePlan({
        status: 'blocked',
        blockingError: { code: 'LoginRequired', message: '未登录' },
      }),
      onOpenSettings,
    })
    expect(container.querySelector('[data-workbench-state="login"]')).not.toBeNull()
    await act(async () => findButton('前往设置重新登录')!.click())
    expect(onOpenSettings).toHaveBeenCalledWith('tencent')

    onOpenSettings.mockClear()
    await renderWorkbench({
      plan: makePlan({
        status: 'blocked',
        blockingError: { code: 'DataSourceNeedsRebind', message: '表结构已变更' },
      }),
      onOpenSettings,
    })
    expect(container.querySelector('[data-workbench-state="dbfail"]')).not.toBeNull()
    expect(container.textContent).toContain('数据库连接')
    expect(container.textContent).not.toContain('自动重试')
    await act(async () => findButton('重新绑定')!.click())
    expect(onOpenSettings).toHaveBeenCalledWith('teable')
  })

  it('shows last run card when not running and opens history when clicked', async () => {
    const onOpenHistory = vi.fn()
    await renderWorkbench({
      runs: [baseRun],
      onOpenHistory,
    })

    const lastRunSection = container.querySelector('[aria-label="最近一次运行"]')!
    expect(lastRunSection).not.toBeNull()
    expect(lastRunSection.textContent).toContain('手动填报')
    expect(lastRunSection.textContent).toContain('已完成')

    await act(async () => lastRunSection.querySelector('button')!.click())
    expect(onOpenHistory).toHaveBeenCalledTimes(1)
  })
})
