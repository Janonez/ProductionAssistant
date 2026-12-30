import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SubmissionHistory } from './SubmissionHistory'
import type { GroupSubmissionRunRecord } from './types'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../../bridge/index', () => ({ invoke }))

function makeRun(overrides: Partial<GroupSubmissionRunRecord> = {}): GroupSubmissionRunRecord {
  return {
    runId: 'run-1',
    planToken: 'plan-1',
    configurationRevision: 1,
    documentId: 'doc-1',
    documentRevision: 2,
    documentUrl: 'https://docs.qq.com/sheet/example',
    documentName: '集团生产日报',
    targetDate: '2026-12-14',
    businessDateMode: 'yesterday',
    conflictPolicy: 'ask',
    trigger: 'manual',
    status: 'completed',
    startedAt: '2026-12-15T08:30:00+08:00',
    finishedAt: '2026-12-15T08:30:05+08:00',
    blockingError: null,
    summary: {
      total: 2,
      attempted: 2,
      completed: 2,
      alreadySame: 0,
      conflictPending: 0,
      conflictSkipped: 0,
      missingData: 0,
      blocked: 0,
      failed: 0,
      uncertain: 0,
    },
    diagnostics: { closedPreviewWindow: false },
    items: [
      {
        businessId: 'b-1',
        businessName: '下料量',
        status: 'completed',
        valueText: '12.5',
        numericValue: 12.5,
        unit: '吨',
        target: { sheetName: '12月', address: 'F9' },
      },
      {
        businessId: 'b-2',
        businessName: '焊接量',
        status: 'failed',
        valueText: '8.2',
        numericValue: 8.2,
        unit: '吨',
        target: { sheetName: '12月', address: 'F10' },
        errorCode: 'WriteFailed',
        errorMessage: '刷新回读未确认',
      },
    ],
    ...overrides,
  }
}

describe('SubmissionHistory', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    invoke.mockReset()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  it('renders whole-row clickable runs with semantic badges and opens top-11 read-only Sheet on click', async () => {
    const runs = [
      makeRun({ runId: 'run-1', trigger: 'manual', status: 'completed' }),
      makeRun({ runId: 'run-2', trigger: 'automatic', status: 'partial', startedAt: '2026-12-14T08:45:00+08:00' }),
    ]
    invoke.mockResolvedValue({ runs })

    await act(async () => {
      root.render(<SubmissionHistory id="doc-1" />)
    })

    const region = container.querySelector('[aria-label="集团填报历史"]')!
    expect(region).not.toBeNull()
    expect(region.textContent).not.toContain('查看详情')
    const rowButtons = [...region.querySelectorAll<HTMLButtonElement>('button')]
    expect(rowButtons).toHaveLength(2)
    expect(rowButtons[0].textContent).toContain('手动填报')
    expect(rowButtons[0].textContent).toContain('已完成')
    expect(rowButtons[1].textContent).toContain('自动填报')
    expect(rowButtons[1].textContent).toContain('部分完成')
    expect(rowButtons[0].querySelector('.tabular-nums')).not.toBeNull()

    await act(async () => {
      rowButtons[0].click()
    })

    const sheet = document.querySelector('[data-slot="sheet-content"]')!
    expect(sheet).not.toBeNull()
    expect(sheet.getAttribute('data-below-titlebar')).toBe('true')
    expect(sheet.className).toContain('top-11')
    expect(sheet.textContent).toContain('填报详情')
    expect(sheet.textContent).toContain('2026-12-14')
    expect(sheet.textContent).toContain('下料量')
    expect(sheet.textContent).toContain('12.5 吨')
    expect(sheet.textContent).toContain('刷新回读未确认')

    const closeBtn = [...sheet.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('关闭'))!
    await act(async () => {
      closeBtn.click()
    })
    expect(document.querySelector('[data-slot="sheet-content"]')).toBeNull()
  })

  it('re-fetches groupSubmission.getRuns when refreshNonce increments and shows empty state when no runs', async () => {
    invoke.mockResolvedValue({ runs: [] })

    await act(async () => {
      root.render(<SubmissionHistory id="doc-1" refreshNonce={0} />)
    })

    expect(invoke).toHaveBeenCalledWith('groupSubmission.getRuns', { documentId: 'doc-1' })
    expect(container.textContent).toContain('暂无执行记录。')

    await act(async () => {
      root.render(<SubmissionHistory id="doc-1" refreshNonce={1} />)
    })
    expect(invoke).toHaveBeenCalledTimes(2)
  })

  it('sorts runs by updatedAt descending and renders retry attempts section only when attempts > 1', async () => {
    const scheduledMerged = makeRun({
      runId: 'run-sched',
      trigger: 'scheduled',
      status: 'completed',
      startedAt: '2026-12-15T08:40:00+08:00',
      finishedAt: '2026-12-15T11:00:00+08:00',
      updatedAt: '2026-12-15T11:00:00+08:00',
      attempts: [
        {
          attemptIndex: 1,
          startedAt: '2026-12-15T08:40:00+08:00',
          finishedAt: '2026-12-15T08:40:10+08:00',
          triggerReason: 'scheduled',
          writtenItems: ['下料量'],
          pendingItems: ['焊接量'],
        },
        {
          attemptIndex: 2,
          startedAt: '2026-12-15T11:00:00+08:00',
          finishedAt: '2026-12-15T11:00:08+08:00',
          triggerReason: 'retry',
          writtenItems: ['焊接量'],
          pendingItems: [],
        },
      ],
    })
    const manualRun = makeRun({
      runId: 'run-manual',
      trigger: 'manual',
      status: 'completed',
      startedAt: '2026-12-15T09:30:00+08:00',
      finishedAt: '2026-12-15T09:30:05+08:00',
      updatedAt: '2026-12-15T09:30:05+08:00',
      attempts: [
        {
          attemptIndex: 1,
          startedAt: '2026-12-15T09:30:00+08:00',
          finishedAt: '2026-12-15T09:30:05+08:00',
          triggerReason: 'manual',
          writtenItems: ['下料量'],
          pendingItems: [],
        },
      ],
    })
    invoke.mockResolvedValue({ runs: [manualRun, scheduledMerged] })

    await act(async () => {
      root.render(<SubmissionHistory id="doc-1" />)
    })

    const region = container.querySelector('[aria-label="集团填报历史"]')!
    const rowButtons = [...region.querySelectorAll<HTMLButtonElement>('button')]
    expect(rowButtons).toHaveLength(2)
    expect(rowButtons[0].textContent).toContain('自动填报')
    expect(rowButtons[1].textContent).toContain('手动填报')

    await act(async () => {
      rowButtons[0].click()
    })
    let sheet = document.querySelector('[data-slot="sheet-content"]')!
    expect(sheet.textContent).toContain('重试记录')
    expect(sheet.textContent).toContain('写入 1 项 · 待处理 1 项')

    const closeBtn = [...sheet.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('关闭'))!
    await act(async () => {
      closeBtn.click()
    })

    await act(async () => {
      rowButtons[1].click()
    })
    sheet = document.querySelector('[data-slot="sheet-content"]')!
    expect(sheet.textContent).not.toContain('重试记录')
  })

  it('renders failureAttribution, readback recovery label, and default-collapsed technical details in Sheet', async () => {
    const run = makeRun({
      runId: 'run-d33-sheet',
      status: 'partial',
      failureAttribution: {
        pendingVerificationItems: [],
        notWrittenItems: ['焊接量'],
        preWriteFailedItems: [],
        summaryText: '未填报项：焊接量（F10）',
      },
      items: [
        {
          businessId: 'b-1',
          businessName: '下料量',
          status: 'completed',
          valueText: '12.5',
          numericValue: 12.5,
          unit: '吨',
          recoveredByReadback: true,
          rawErrorCode: 'LocalCommitTimeout',
          rawErrorMessage: '初次回读超时',
        },
        {
          businessId: 'b-2',
          businessName: '焊接量',
          status: 'failed',
          valueText: '8.2',
          numericValue: 8.2,
          unit: '吨',
          errorCode: 'AbortedAfterUncertainWrite',
          errorMessage: 'AbortedAfterUncertainWrite',
        },
      ],
    })
    invoke.mockResolvedValue({ runs: [run] })

    await act(async () => {
      root.render(<SubmissionHistory id="doc-1" />)
    })

    const row = container.querySelector<HTMLButtonElement>('[aria-label="集团填报历史"] button')!
    await act(async () => row.click())

    const sheet = document.querySelector('[data-slot="sheet-content"]')!
    expect(sheet.textContent).toContain('未填报项：焊接量（F10）')
    expect(sheet.textContent).toContain('二次核验已确认写入')

    const details = sheet.querySelector('details')!
    expect(details).not.toBeNull()
    expect(details.hasAttribute('open')).toBe(false)
    expect(details.textContent).toContain('LocalCommitTimeout')
    expect(details.textContent).toContain('run-d33-sheet')
  })
})
