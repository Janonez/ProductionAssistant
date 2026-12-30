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
    expect(container.textContent).toContain('已有 1 项一致，无需写入')
    assertNoModeBadgesOrDevCopy()

    // 5. clean (ready to write)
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
    expect(container.textContent).toContain('可以写入')
    expect(container.textContent).toContain('1 项数据已核对，没有冲突')
    expect(findButton('确认写入 1 项')).toBeDefined()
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

  it('strictly separates already_same from ready_to_write in collapsible section and primary write count', async () => {
    await renderWorkbench({
      plan: makePlan({
        items: [
          {
            businessId: 'cut',
            businessName: '下料量',
            status: 'ready_to_write',
            action: 'write',
            sourceValue: { status: 'ok', rawNumber: 12, text: '12', rowCount: 1, unit: '吨' },
            target: { sheetId: 's1', sheetName: '12月', row: 1, col: 1, address: 'F9' },
            existing: { rawValue: '', displayText: '', isEmpty: true, hasFormula: false },
            permission: { status: 'writable' },
            reason: null,
          },
          {
            businessId: 'zero-1',
            businessName: '型材入库量',
            status: 'already_same',
            action: 'skip_same',
            sourceValue: { status: 'ok', rawNumber: 0, text: '0', rowCount: 1, unit: '吨' },
            target: { sheetId: 's1', sheetName: '12月', row: 2, col: 1, address: 'F10' },
            existing: { rawValue: '0', displayText: '0', isEmpty: false, hasFormula: false },
            permission: { status: 'protected' },
            reason: { code: 'AlreadySame', message: '一致' },
          },
          {
            businessId: 'zero-2',
            businessName: '板材入库量',
            status: 'already_same',
            action: 'skip_same',
            sourceValue: { status: 'ok', rawNumber: 0, text: '0', rowCount: 1, unit: '吨' },
            target: { sheetId: 's1', sheetName: '12月', row: 3, col: 1, address: 'F11' },
            existing: { rawValue: '-', displayText: '-', isEmpty: false, hasFormula: false },
            permission: { status: 'writable' },
            reason: { code: 'AlreadySame', message: '一致' },
          },
        ],
      }),
    })

    expect(findButton('确认写入 1 项')).toBeDefined()
    expect(container.textContent).toContain('待写入 1 项，另有 2 项已一致无需写入')
    expect(container.textContent).not.toContain('待写入 3 项')
    expect(container.textContent).not.toMatch(/删除运行记录|清空记录/)

    // All 4 items already_same (including locked and 0) -> uptodate
    await renderWorkbench({
      plan: makePlan({
        items: ['a', 'b', 'c', 'd'].map(id => ({
          businessId: id,
          businessName: `指标-${id}`,
          status: 'already_same',
          action: 'skip_same',
          sourceValue: { status: 'ok', rawNumber: 0, text: '0', rowCount: 1, unit: '吨' },
          target: { sheetId: 's1', sheetName: '12月', row: 1, col: 1, address: 'F9' },
          existing: { rawValue: '0', displayText: '0', isEmpty: false, hasFormula: false },
          permission: { status: 'protected' },
          reason: { code: 'AlreadySame', message: '一致' },
        })),
      }),
    })
    expect(container.querySelector('[data-workbench-state="uptodate"]')).not.toBeNull()
    expect(container.textContent).toContain('文档里已经是最新数据')
    expect(container.textContent).toContain('已有 4 项一致，无需写入')
  })

  it('renders writing, partial, uncertain, failed, busy states and per-item conflict decisions without bulk overwrite', async () => {
    // 1. writing
    await renderWorkbench({ writing: true })
    expect(container.querySelector('[data-workbench-state="writing"]')).not.toBeNull()
    expect(container.textContent).toContain('正在写入')
    expect(container.querySelector('[aria-label="最近一次运行"]')).toBeNull()

    // 2. partial
    const onRetryUnwritten = vi.fn()
    await renderWorkbench({
      runs: [baseRun],
      onRetryUnwritten,
      activeRun: {
        ...baseRun,
        status: 'partial',
        summary: { ...baseRun.summary, total: 3, completed: 2, failed: 1 },
        items: [
          { businessId: 'b1', businessName: '下料', status: 'completed' },
          { businessId: 'b2', businessName: '焊接', status: 'failed', errorCode: 'WriteFailed', errorMessage: '写入失败' },
        ],
      },
    })
    expect(container.querySelector('[data-workbench-state="partial"]')).not.toBeNull()
    expect(container.textContent).toContain('写入了 2 项，1 项没有写入')
    await act(async () => findButton('重试未写入项')!.click())
    expect(onRetryUnwritten).toHaveBeenCalledWith(['b2'])

    // 3. uncertain
    const onOpenBackfill = vi.fn()
    await renderWorkbench({
      runs: [baseRun],
      onOpenBackfill,
      activeRun: {
        ...baseRun,
        status: 'uncertain',
        summary: { ...baseRun.summary, total: 1, completed: 0, uncertain: 1 },
        failureAttribution: {
          pendingVerificationItems: ['下料'],
          notWrittenItems: [],
          preWriteFailedItems: [],
          summaryText: '待核实项：下料（F9）',
        },
        items: [
          { businessId: 'b1', businessName: '下料', status: 'uncertain', errorCode: 'WriteStateUncertain', errorMessage: '同步未知' },
        ],
      },
    })
    expect(container.querySelector('[data-workbench-state="uncertain"]')).not.toBeNull()
    expect(container.textContent).toContain('1 项不确定是否写入')
    expect(container.textContent).not.toContain('技术详情')
    await act(async () => findButton('核实并补填')!.click())
    expect(onOpenBackfill).toHaveBeenCalledWith(
      expect.objectContaining({ businessIds: ['b1'], uncertainBusinessIds: ['b1'] }),
    )

    // 4. failed
    await renderWorkbench({ runs: [baseRun], writeFailureMessage: '网络连接中断' })
    expect(container.querySelector('[data-workbench-state="failed"]')).not.toBeNull()
    expect(container.textContent).toContain('填报失败')
    expect(container.textContent).toContain('网络连接中断')
    expect(findButton('重试')).toBeDefined()

    // 5. busy
    await renderWorkbench({ runs: [baseRun], busyError: { code: 'OperationBusy' } })
    expect(container.querySelector('[data-workbench-state="busy"]')).not.toBeNull()
    expect(container.textContent).toContain('有另一个写入任务正在进行')
    expect(container.textContent).toContain('它结束后会自动继续这次填报。')

    // 6. per-item conflict decision without bulk overwrite
    const onConflictDecisionChange = vi.fn()
    await renderWorkbench({
      conflictDecisions: {},
      onConflictDecisionChange,
      plan: makePlan({
        status: 'needs_attention',
        items: [
          {
            businessId: 'c1',
            businessName: '下料量',
            status: 'conflict',
            action: 'ask_overwrite',
            sourceValue: { status: 'ok', rawNumber: 120, text: '120', rowCount: 1, unit: '吨' },
            target: { sheetId: 's1', sheetName: '12月', row: 1, col: 1, address: 'F9' },
            existing: { rawValue: '98', displayText: '98', isEmpty: false, hasFormula: false },
            permission: { status: 'writable' },
            reason: { code: 'ValueConflict', message: '冲突' },
          },
        ],
      }),
    })
    expect(container.textContent).not.toContain('全部覆盖')
    expect(findButton('重新核对')).toBeDefined()
    const overwriteBtn = container.querySelector('[role="group"][aria-label="下料量冲突处理"] button:nth-child(2)') as HTMLButtonElement
    await act(async () => overwriteBtn.click())
    expect(onConflictDecisionChange).toHaveBeenCalledWith('c1', 'overwrite')
  })

  it('determines done state by displayDate + documentUrl regardless of configurationRevision', async () => {
    await renderWorkbench({
      documentUrl: 'https://docs.qq.com/sheet/test',
      businessDate: '2026-12-14',
      configurationRevision: 999,
      runs: [{ ...baseRun, configurationRevision: 1 }],
    })
    expect(container.querySelector('[data-workbench-state="done"]')).not.toBeNull()

    await renderWorkbench({
      documentUrl: 'https://docs.qq.com/sheet/other',
      businessDate: '2026-12-14',
      configurationRevision: 999,
      runs: [{ ...baseRun, configurationRevision: 1 }],
    })
    expect(container.querySelector('[data-workbench-state="unfetched"]')).not.toBeNull()
  })

  it('never marks missing_data preflight without planToken or with sentinel/null expiresAt as expired', async () => {
    for (const expiresAt of [null, '', '0001-01-01T00:00:00Z']) {
      await renderWorkbench({
        configurationRevision: 99,
        plan: makePlan({
          status: 'needs_attention',
          planToken: null,
          expiresAt,
          configurationRevision: 3,
          targetDate: '2026-12-28',
          items: [
            {
              businessId: 'cut',
              businessName: '下料量',
              status: 'missing_data',
              action: 'wait_missing',
              sourceValue: { status: 'missing', rawNumber: null, text: null, rowCount: 0, unit: '吨' },
              target: { sheetId: 's1', sheetName: '12月', row: 1, col: 1, address: 'F9' },
              existing: { rawValue: '', displayText: '', isEmpty: true, hasFormula: false },
              permission: { status: 'writable' },
              reason: { code: 'MissingData', message: '当日暂无记录' },
            },
          ],
        }),
      })
      expect(container.querySelector('[data-workbench-state="issues_manual"]')).not.toBeNull()
      expect(container.querySelector('[data-workbench-state="expired"]')).toBeNull()
      expect(container.textContent).toContain('有 1 项需要你处理')
      expect(container.textContent).toContain('去生产消息录入')
    }
  })

  it('renders weld month reminder between status card and last run even in done and uptodate states', async () => {
    const onNavigateModule = vi.fn()
    const reminder = {
      targetMonth: '2027-01',
      monthNumber: 1,
      expectedDays: 31,
      completedDays: 0,
      missingDays: 31,
    }

    await renderWorkbench({
      businessDate: '2026-12-14',
      runs: [baseRun],
      weldMonthReminder: reminder,
      onNavigateModule,
    })
    expect(container.querySelector('[data-workbench-state="done"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="需要处理的异常"]')).toBeNull()

    const doneSections = [...container.querySelectorAll('section[aria-label]')].map(el => el.getAttribute('aria-label'))
    expect(doneSections).toEqual(['填报状态', '提醒', '最近一次运行'])
    const reminderSection = container.querySelector('section[aria-label="提醒"]')!
    expect(reminderSection.textContent).toContain('下个月的焊接数据还没有分解')
    expect(reminderSection.textContent).toContain('1 月的每日焊接量要在月底前分解好，否则 1 日起每天都会缺焊接量')

    const navButton = findButton('去每日焊接')!
    expect(navButton).toBeDefined()
    await act(async () => {
      navButton.click()
    })
    expect(onNavigateModule).toHaveBeenCalledWith('daily-weld', {
      month: '2027-01',
      source: 'group-submission',
    })

    await renderWorkbench({
      plan: makePlan({
        status: 'ready',
        planToken: null,
        items: [
          {
            businessId: 'b1',
            businessName: '下料量',
            status: 'already_same',
            action: 'skip_same',
            sourceValue: { status: 'ok', rawNumber: 10, text: '10.00', rowCount: 1, unit: '吨' },
            target: { sheetId: 's1', sheetName: '12月', row: 1, col: 1, address: 'F9' },
            existing: { rawValue: '10', displayText: '10', isEmpty: false, hasFormula: false },
            permission: { status: 'writable' },
            reason: null,
          },
        ],
      }),
      runs: [baseRun],
      weldMonthReminder: reminder,
    })
    expect(container.querySelector('[data-workbench-state="uptodate"]')).not.toBeNull()
    expect(container.querySelector('section[aria-label="提醒"]')).not.toBeNull()
  })

  it('activates mixed state after scheduled partial run and switches primary button on conflict overwrite', async () => {
    const onAuthorizeRunConflicts = vi.fn()
    const scheduledPartialRun: GroupSubmissionRunRecord = {
      ...baseRun,
      runId: 'run-sched-mixed',
      trigger: 'scheduled',
      status: 'partial',
      targetDate: '2026-12-14',
      startedAt: new Date(2026, 11, 15, 8, 40, 0, 0).toISOString(),
      finishedAt: new Date(2026, 11, 15, 8, 40, 20, 0).toISOString(),
      updatedAt: new Date(2026, 11, 15, 8, 40, 20, 0).toISOString(),
      nextRetryAt: new Date(2026, 11, 15, 9, 10, 0, 0).toISOString(),
      summary: {
        total: 3,
        attempted: 1,
        completed: 1,
        alreadySame: 0,
        conflictPending: 1,
        conflictSkipped: 0,
        missingData: 1,
        blocked: 0,
        failed: 0,
        uncertain: 0,
      },
      items: [
        {
          businessId: 'b1',
          businessName: '下料量',
          status: 'completed',
          valueText: '12.5',
          numericValue: 12.5,
          target: { sheetName: '12月', address: 'F9' },
        },
        {
          businessId: 'b2',
          businessName: '型材入库',
          status: 'missing_data',
          errorCode: 'MissingData',
          errorMessage: '昨日数据暂未录完',
        },
        {
          businessId: 'b3',
          businessName: '焊接量',
          status: 'conflict_pending',
          valueText: '18.2',
          numericValue: 18.2,
          existingBefore: { rawValue: '15', displayText: '15', isEmpty: false, hasFormula: false },
          errorCode: 'ValueConflict',
          errorMessage: '目标格已有不同内容',
        },
      ],
    }

    const nowMs = new Date(2026, 11, 15, 8, 45, 0, 0).getTime()
    await renderWorkbench({
      runs: [scheduledPartialRun],
      businessDate: '2026-12-14',
      nowMs,
      onAuthorizeRunConflicts,
    })

    expect(container.querySelector('[data-workbench-state="mixed"]')).not.toBeNull()
    expect(container.textContent).toContain('已写入 1 项，2 项需要你处理')
    expect(container.textContent).toContain('缺的数据补上后会自动重试，下次 09:10')
    expect(container.textContent).toContain('已写入 1 项')
    expect(findButton('立即重试')).toBeDefined()

    await renderWorkbench({
      runs: [scheduledPartialRun],
      businessDate: '2026-12-14',
      nowMs,
      conflictDecisions: { b3: 'overwrite' },
      onAuthorizeRunConflicts,
    })

    const overwriteBtn = findButton('写入焊接量（覆盖）')
    expect(overwriteBtn).toBeDefined()
    await act(async () => {
      overwriteBtn!.click()
    })
    expect(onAuthorizeRunConflicts).toHaveBeenCalledWith('run-sched-mixed', { b3: 'overwrite' })
  })

  it('activates norun state when automatic schedule missed for current displayed date', async () => {
    const yesterdayRun: GroupSubmissionRunRecord = {
      ...baseRun,
      runId: 'run-prev',
      targetDate: '2026-12-13',
      startedAt: '2026-12-14T08:40:00+08:00',
      finishedAt: '2026-12-14T08:40:10+08:00',
      updatedAt: '2026-12-14T08:40:10+08:00',
    }
    const nowMs = new Date(2026, 11, 15, 9, 15, 0, 0).getTime() // 2026-12-15 (Tuesday) 09:15 local

    await renderWorkbench({
      runs: [yesterdayRun],
      businessDate: '2026-12-14',
      nowMs,
      rules: {
        automatic: true,
        businessDateMode: 'yesterday',
        time: '08:40',
        weekdays: [1, 2, 3, 4, 5],
        missingData: 'wait',
        retryMinutes: 30,
        retryUntil: '14:00',
        conflictPolicy: 'ask',
        missedRunAlertDelayMinutes: 30,
      },
    })

    expect(container.querySelector('[data-workbench-state="norun"]')).not.toBeNull()
    expect(container.textContent).toContain('今天的自动填报没有运行')
    expect(container.textContent).toContain('08:40 没有运行记录，可能是软件没有打开。')
    expect(findButton('立即获取数据')).toBeDefined()
  })

  it('picks latest run by updatedAt over newer startedAt manual run', async () => {
    const scheduledUpdatedLater: GroupSubmissionRunRecord = {
      ...baseRun,
      runId: 'run-sched-0840',
      trigger: 'scheduled',
      targetDate: '2026-12-13',
      startedAt: '2026-12-15T08:40:00+08:00',
      finishedAt: '2026-12-15T11:00:00+08:00',
      updatedAt: '2026-12-15T11:00:00+08:00',
    }
    const manualLaterStart: GroupSubmissionRunRecord = {
      ...baseRun,
      runId: 'run-manual-0930',
      trigger: 'manual',
      targetDate: '2026-12-13',
      startedAt: '2026-12-15T09:30:00+08:00',
      finishedAt: '2026-12-15T09:30:10+08:00',
      updatedAt: '2026-12-15T09:30:10+08:00',
    }

    await renderWorkbench({
      runs: [manualLaterStart, scheduledUpdatedLater],
      businessDate: '2026-12-14',
    })

    const lastRunSection = container.querySelector('section[aria-label="最近一次运行"]')!
    expect(lastRunSection.textContent).toContain('自动填报')
  })

  it('keeps persisted 0-written uncertain run out of unfetched state and offers backfill button', async () => {
    const onOpenBackfill = vi.fn()
    await renderWorkbench({
      onOpenBackfill,
      businessDate: '2026-12-25',
      runs: [
        {
          ...baseRun,
          runId: 'run-incident',
          trigger: 'scheduled',
          status: 'uncertain',
          targetDate: '2026-12-25',
          failureAttribution: {
            pendingVerificationItems: ['焊接'],
            notWrittenItems: ['下料'],
            preWriteFailedItems: [],
            summaryText: '待核实项：焊接（AD19）；未填报项：下料（AD20）',
          },
          items: [
            { businessId: 'weld', businessName: '焊接', status: 'uncertain', errorCode: 'WriteStateUncertain', errorMessage: '写入中断' },
            { businessId: 'cut', businessName: '下料', status: 'failed', errorCode: 'AbortedAfterUncertainWrite', errorMessage: '已中止' },
          ],
        },
      ],
    })

    expect(container.querySelector('[data-workbench-state="uncertain"]')).not.toBeNull()
    expect(container.textContent).toContain('待核实项：焊接（AD19）；未填报项：下料（AD20）')
    await act(async () => findButton('核实并补填')!.click())
    expect(onOpenBackfill).toHaveBeenCalledWith(
      expect.objectContaining({
        targetDate: '2026-12-25',
        uncertainBusinessIds: ['weld'],
        notWrittenBusinessIds: ['cut'],
      }),
    )
  })
})
