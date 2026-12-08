import type {
  ConfiguredPosition,
  RecordingControlAction,
  RecordingPreviewResult,
  RecordingSessionSnapshot,
  RecordingStepInput,
  SubmissionPositionAdapter,
} from './business-configuration.types'

export function createIdentityFixture(businessName = '下料量', address = 'F9', sheet = '下料、焊接（26年12月）'): ConfiguredPosition {
  return {
    status: 'configured',
    mode: 'identity',
    summary: `下料 · ${businessName} · 按日期找列`,
    identity: {
      version: 1,
      sheet: { template: '下料、焊接（{yy}年{M}月）', sample: sheet },
      axis: 'columns',
      date: { format: '{yyyy}年{M}月{d}日', span: 1, offset: 0 },
      crossLabels: [],
      pathLabels: ['下料', businessName, '吨'],
      evidence: { date: '2026-12-01', address, sheet },
    },
  }
}

export function createFixedFixture(address = 'F9', nextAddress = 'G9', sheet = '日报'): ConfiguredPosition {
  return {
    status: 'configured',
    mode: 'fixed',
    sheet,
    first: { date: '2026-12-01', cell: address },
    second: { date: '2026-12-02', cell: nextAddress },
    direction: 'right',
    step: 1,
    preview: [
      { date: '2026-12-03', cell: 'H9' },
      { date: '2026-12-04', cell: 'I9' },
      { date: '2026-12-05', cell: 'J9' },
    ],
    summary: '按固定间隔定位（每天向右移 1 列）',
  }
}

const TEST_COLORS = ['#C2703D', '#2563EB', '#059669', '#7C3AED']

// Test-only in-memory position recording adapter matching A3's snapshot protocol.
export function createPositionTestAdapter(options?: {
  onStart?: (steps: RecordingStepInput[]) => Promise<RecordingSessionSnapshot> | RecordingSessionSnapshot
  onPoll?: (sessionId: string, sinceEventSeq: number) => Promise<RecordingSessionSnapshot> | RecordingSessionSnapshot
  onAction?: (sessionId: string, action: RecordingControlAction, sinceEventSeq: number) => Promise<RecordingSessionSnapshot> | RecordingSessionSnapshot
  onCancel?: (sessionId?: string) => Promise<{ cancelled: boolean }> | { cancelled: boolean }
  onPreview?: (items: { businessId: string; name?: string }[]) => Promise<RecordingPreviewResult> | RecordingPreviewResult
  onClear?: () => Promise<{ cleared: boolean }> | { cleared: boolean }
}): SubmissionPositionAdapter {
  let latestSteps: RecordingStepInput[] = []
  return {
    async startRecording(steps) {
      latestSteps = steps
      if (options?.onStart) return options.onStart(steps)
      const first = steps[0]
      return {
        sessionId: 'test-session',
        state: 'recording',
        stepIndex: 0,
        totalSteps: steps.length,
        currentBusinessId: first?.businessId ?? null,
        stepMode: 'waiting',
        activeSheetName: '下料、焊接（26年12月）',
        banner: {
          capturing: true,
          status: 'waiting',
          stepText: `第 1/${steps.length} 步：请点击 ${first?.name ?? ''} 任意一天要填数的格子`,
          echoText: '',
          showPrev: true,
          canPrev: false,
          showSkip: true,
          canSkip: true,
          cancelLabel: '取消 (Esc)',
        },
        items: steps.map(step => ({ businessId: step.businessId, name: step.name, skipped: false, position: null })),
        preview: null,
        errorCode: null,
        errorMessage: null,
        eventSeq: 1,
        events: first ? [{ seq: 1, type: 'step', index: 0, businessId: first.businessId }] : [],
      }
    },
    async pollRecording(sessionId, sinceEventSeq) {
      if (options?.onPoll) return options.onPoll(sessionId, sinceEventSeq)
      return {
        sessionId,
        state: 'finished',
        stepIndex: Math.max(0, latestSteps.length - 1),
        totalSteps: latestSteps.length,
        currentBusinessId: null,
        stepMode: 'finished',
        activeSheetName: '下料、焊接（26年12月）',
        banner: {
          capturing: false,
          status: 'captured',
          stepText: '录制完成，已在表格中高亮预览位置，请返回软件确认保存',
          echoText: `已预览 ${latestSteps.length} 项`,
          showPrev: false,
          showSkip: false,
          cancelLabel: '关闭提示 (Esc)',
        },
        items: latestSteps.map((step, index) => ({
          businessId: step.businessId,
          name: step.name,
          skipped: false,
          position: createIdentityFixture(step.name, `F${9 + index}`),
        })),
        preview: {
          date: '2027-01-01',
          dateReason: 'next-month',
          sheet: '下料、焊接（27年1月）',
          items: latestSteps.map((step, index) => ({
            businessId: step.businessId,
            sheet: '下料、焊接（27年1月）',
            address: `F${9 + index}`,
            color: TEST_COLORS[index % TEST_COLORS.length],
            matchedDays: 31,
            totalDaysInMonth: 31,
            firstDate: '2027-01-01',
            lastDate: '2027-01-31',
            firstAddress: `F${9 + index}`,
            lastAddress: `AJ${9 + index}`,
            spacingText: '逐列相邻',
            missingDates: [],
            crossMonthVerified: true,
          })),
        },
        errorCode: null,
        errorMessage: null,
        eventSeq: sinceEventSeq + 1,
        events: [{ seq: sinceEventSeq + 1, type: 'finished' }],
      }
    },
    async sendAction(sessionId, action, sinceEventSeq) {
      if (options?.onAction) return options.onAction(sessionId, action, sinceEventSeq)
      return this.pollRecording(sessionId, sinceEventSeq)
    },
    async cancelRecording(sessionId) {
      if (options?.onCancel) return options.onCancel(sessionId)
      return { cancelled: true }
    },
    async previewPositions(items) {
      if (options?.onPreview) return options.onPreview(items)
      return {
        date: '2026-12-03',
        dateReason: 'today',
        sheet: '下料、焊接（26年12月）',
        items: items.map((item, index) => ({
          businessId: item.businessId,
          sheet: '下料、焊接（26年12月）',
          address: `H${9 + index}`,
          color: TEST_COLORS[index % TEST_COLORS.length],
          matchedDays: 31,
          totalDaysInMonth: 31,
          firstDate: '2026-12-01',
          lastDate: '2026-12-31',
          firstAddress: `F${9 + index}`,
          lastAddress: `AJ${9 + index}`,
          spacingText: '逐列相邻',
          missingDates: [],
          crossMonthVerified: false,
        })),
      }
    },
    async clearPreview() {
      if (options?.onClear) return options.onClear()
      return { cleared: true }
    },
  }
}
