import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VerifyAndBackfillDialog } from './VerifyAndBackfillDialog'
import type { GroupSubmissionPrepareRunResult, GroupSubmissionRunRecord } from './types'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../../bridge/index', () => ({ invoke }))

function makePlan(overrides?: Partial<GroupSubmissionPrepareRunResult>): GroupSubmissionPrepareRunResult {
  return {
    status: 'ready',
    planToken: 'plan-backfill-1',
    expiresAt: '2099-12-31T23:59:59Z',
    configurationRevision: 1,
    targetDate: '2026-12-29',
    businessDateMode: 'yesterday',
    conflictPolicy: 'ask',
    trigger: 'manual',
    document: {
      documentId: 'doc-1',
      documentRevision: 1,
      documentUrl: 'https://docs.qq.com/sheet/test',
      documentName: '集团月报',
    },
    blockingError: null,
    summary: {
      total: 4,
      readyToWrite: 2,
      alreadySame: 1,
      conflictAsk: 1,
      conflictSkip: 0,
      missingData: 0,
      blocked: 0,
    },
    items: [
      {
        businessId: 'weld',
        businessName: '焊接',
        status: 'ready_to_write',
        action: 'write',
        sourceValue: { status: 'ok', rawNumber: 89, text: '89', rowCount: 1, unit: '吨' },
        target: { sheetId: 's1', sheetName: '12月', row: 19, col: 30, address: 'AD19' },
        existing: { rawValue: '', displayText: '', isEmpty: true, hasFormula: false },
        permission: { status: 'writable' },
      },
      {
        businessId: 'cut',
        businessName: '下料',
        status: 'ready_to_write',
        action: 'write',
        sourceValue: { status: 'ok', rawNumber: 12, text: '12', rowCount: 1, unit: '吨' },
        target: { sheetId: 's1', sheetName: '12月', row: 20, col: 30, address: 'AD20' },
        existing: { rawValue: '', displayText: '', isEmpty: true, hasFormula: false },
        permission: { status: 'writable' },
      },
      {
        businessId: 'machining',
        businessName: '机加',
        status: 'already_same',
        action: 'skip_same',
        sourceValue: { status: 'ok', rawNumber: 30, text: '30', rowCount: 1, unit: '吨' },
        target: { sheetId: 's1', sheetName: '12月', row: 21, col: 30, address: 'AD21' },
        existing: { rawValue: '30', displayText: '30', isEmpty: false, hasFormula: false },
        permission: { status: 'writable' },
      },
      {
        businessId: 'assembly',
        businessName: '总装',
        status: 'conflict',
        action: 'ask_overwrite',
        sourceValue: { status: 'ok', rawNumber: 50, text: '50', rowCount: 1, unit: '吨' },
        target: { sheetId: 's1', sheetName: '12月', row: 22, col: 30, address: 'AD22' },
        existing: { rawValue: '45', displayText: '45', isEmpty: false, hasFormula: false },
        permission: { status: 'writable' },
      },
    ],
    ...overrides,
  }
}

describe('VerifyAndBackfillDialog', () => {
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

  it('defaults confirmed-not-written checked, uncertain unchecked, collapses already_same with bg-success dot, and executes selected subset', async () => {
    const onCompleted = vi.fn()
    const onOpenChange = vi.fn()
    const completedRun: GroupSubmissionRunRecord = {
      runId: 'run-backfill-1',
      planToken: 'plan-subset',
      configurationRevision: 1,
      documentId: 'doc-1',
      documentRevision: 1,
      targetDate: '2026-12-29',
      businessDateMode: 'yesterday',
      conflictPolicy: 'ask',
      trigger: 'manual',
      status: 'completed',
      startedAt: '2026-12-30T08:00:00Z',
      finishedAt: '2026-12-30T08:00:05Z',
      blockingError: null,
      summary: { total: 1, attempted: 1, completed: 1, alreadySame: 0, conflictPending: 0, conflictSkipped: 0, missingData: 0, blocked: 0, failed: 0, uncertain: 0 },
      diagnostics: { closedPreviewWindow: false },
      items: [{ businessId: 'cut', businessName: '下料', status: 'completed' }],
    }

    invoke.mockImplementation(async (op: string, payload: { businessIds?: string[] }) => {
      if (op === 'groupSubmission.prepareRun') {
        if (payload.businessIds?.length === 1 && payload.businessIds[0] === 'cut') {
          return makePlan({
            planToken: 'plan-subset',
            items: [makePlan().items[1]],
          })
        }
        return makePlan()
      }
      if (op === 'groupSubmission.executeRun') {
        return completedRun
      }
      throw new Error(`Unexpected op: ${op}`)
    })

    await act(async () => {
      root.render(
        <VerifyAndBackfillDialog
          open={true}
          onOpenChange={onOpenChange}
          documentId="doc-1"
          targetDate="2026-12-29"
          hasDocumentUrl={true}
          candidateBusinessIds={['weld', 'cut', 'machining', 'assembly']}
          uncertainBusinessIds={['weld']}
          notWrittenBusinessIds={['cut']}
          onCompleted={onCompleted}
        />,
      )
    })

    const dialog = document.querySelector('[data-slot="dialog-content"]')!
    expect(dialog).not.toBeNull()
    expect(dialog.getAttribute('tabindex')).toBe('-1')
    // No technical jargon in dialog
    expect(dialog.textContent).not.toMatch(/LOCAL_COMMIT|WriteStateUncertain|AbortedAfterUncertainWrite|LocalCommitMismatch|rawErrorCode/)

    const checkboxes = [...dialog.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')]
    // 0: cut (confirmed not written -> checked), 1: weld (uncertain -> unchecked), 2: assembly (conflict -> disabled)
    expect(checkboxes).toHaveLength(3)
    expect(checkboxes[0].getAttribute('data-state')).toBe('checked')
    expect(checkboxes[1].getAttribute('data-state')).toBe('unchecked')
    expect(checkboxes[2].disabled).toBe(true)

    // already_same is collapsed by default, and uses 6px bg-success dot when expanded
    const toggle = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('另有 1 项已一致'))!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await act(async () => toggle.click())
    expect(dialog.querySelector('.bg-success')).not.toBeNull()

    // Submit selected subset (cut only)
    const submitBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('补填已选 1 项'))!
    await act(async () => submitBtn.click())

    expect(invoke).toHaveBeenCalledWith(
      'groupSubmission.prepareRun',
      expect.objectContaining({ documentId: 'doc-1', targetDate: '2026-12-29', businessIds: ['cut'], trigger: 'manual' }),
      60000,
    )
    expect(invoke).toHaveBeenCalledWith(
      'groupSubmission.executeRun',
      { planToken: 'plan-subset', conflictDecisions: {} },
      120000,
    )
    expect(onCompleted).toHaveBeenCalledWith(completedRun)
  })
})
