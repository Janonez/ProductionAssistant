import { describe, expect, it } from 'vitest'
import {
  buildWorkbenchIssues,
  describeSourceStatus,
  formatSheetNotFoundReason,
  resolveIssueCopy,
} from './issue-copy'
import type { GroupSubmissionPlanItem } from './types'

function makeItem(overrides: Partial<GroupSubmissionPlanItem> & Pick<GroupSubmissionPlanItem, 'businessId' | 'businessName'>): GroupSubmissionPlanItem {
  return {
    status: 'blocked',
    action: 'blocked',
    sourceValue: { status: 'ok', rawNumber: 12.5, text: '12.5', rowCount: 1, unit: '吨' },
    target: { sheetId: 's1', sheetName: '12月', row: 8, col: 5, address: 'F9' },
    existing: { rawValue: '', displayText: '', isEmpty: true, hasFormula: false },
    permission: { status: 'writable', code: null, reason: 'verified-prerequisites', message: null },
    originalFingerprint: 'fp-1',
    reason: null,
    ...overrides,
  }
}

describe('issue-copy', () => {
  it('maps known backend error codes to complete user-facing Chinese sentences', () => {
    const login = resolveIssueCopy('LoginRequired')
    expect(login.category).toBe('login')
    expect(login.title).toContain('登录')
    expect(login.description).toContain('请')

    const formula = resolveIssueCopy('TargetCellHasFormula')
    expect(formula.category).toBe('formula')
    expect(formula.description).toContain('公式')

    const snapshot = resolveIssueCopy('SnapshotIncomplete')
    expect(snapshot.category).toBe('busy')
    expect(snapshot.description).toContain('重新核对')

    const missing = resolveIssueCopy('MissingData')
    expect(missing.category).toBe('missing_data')
    expect(missing.description).toContain('核对')
  })

  it('preserves raw error code for unknown or unmapped codes', () => {
    const unknown = resolveIssueCopy('CustomBackendFault_902', '服务内部超时')
    expect(unknown.category).toBe('unknown')
    expect(unknown.title).toContain('CustomBackendFault_902')
    expect(unknown.description).toContain('CustomBackendFault_902')
    expect(unknown.description).toContain('服务内部超时')
  })

  it('distinguishes missing source data from read failures', () => {
    const missing = describeSourceStatus('missing')
    expect(missing.isMissing).toBe(true)
    expect(missing.isFailure).toBe(false)
    expect(missing.label).toBe('来源无数据')

    const error = describeSourceStatus('error', '连接超时')
    expect(error.isMissing).toBe(false)
    expect(error.isFailure).toBe(true)
    expect(error.label).toBe('数据读取失败')
    expect(error.suggestion).toBe('连接超时')

    const rebind = describeSourceStatus('needs_rebind')
    expect(rebind.isMissing).toBe(false)
    expect(rebind.isFailure).toBe(true)
    expect(rebind.label).toBe('来源需重新绑定')
    expect(rebind.suggestion).not.toContain('自动重试')
  })

  it('merges missing profile and plate material items into one row and keeps single item separate', () => {
    const merged = buildWorkbenchIssues([
      makeItem({
        businessId: 'profile',
        businessName: '型材入库量',
        status: 'missing_data',
        action: 'wait_missing',
        sourceValue: { status: 'missing', rawNumber: null, text: null, rowCount: 0, unit: '吨' },
        reason: { code: 'MissingData', message: '当日暂无记录' },
      }),
      makeItem({
        businessId: 'plate',
        businessName: '板材入库量',
        status: 'missing_data',
        action: 'wait_missing',
        sourceValue: { status: 'missing', rawNumber: null, text: null, rowCount: 0, unit: '吨' },
        reason: { code: 'MissingData', message: '当日暂无记录' },
      }),
    ])

    expect(merged.actionRequired).toHaveLength(1)
    expect(merged.actionRequired[0].title).toBe('型材入库量、板材入库量')
    expect(merged.actionRequired[0].reason).toBe('原材料入库里没有这一天的记录，夜间取数可能没有成功')
    expect(merged.actionRequired[0].action).toEqual({
      kind: 'navigate',
      label: '去原材料入库检查',
      routeTag: 'daily-report:notion_fill',
      params: {
        taskType: 'notion_fill',
        metric: '型材、板材',
        source: 'group-submission',
      },
    })

    const single = buildWorkbenchIssues([
      makeItem({
        businessId: 'profile',
        businessName: '型材入库量',
        status: 'missing_data',
        action: 'wait_missing',
        sourceValue: { status: 'missing', rawNumber: null, text: null, rowCount: 0, unit: '吨' },
        reason: { code: 'MissingData', message: '当日暂无记录' },
      }),
    ])
    expect(single.actionRequired).toHaveLength(1)
    expect(single.actionRequired[0].title).toBe('型材入库量')
    expect(single.actionRequired[0].reason).toBe('原材料入库里没有这一天的记录，夜间取数可能没有成功')
  })

  it('extracts sheet name and month for SheetNotFound/SheetMissing and points to open-document', () => {
    const fromSheet = formatSheetNotFoundReason('未找到名为「下料、焊接（26年12月）」的工作表。', '2026-12-15')
    expect(fromSheet.sheetName).toBe('下料、焊接（26年12月）')
    expect(fromSheet.reason).toBe('共享表里还没有 12 月的工作表，请先新建')

    const fallbackDate = formatSheetNotFoundReason('工作表「汇总表」不存在', '2026-08-03')
    expect(fallbackDate.sheetName).toBe('汇总表')
    expect(fallbackDate.reason).toBe('共享表里还没有 8 月的工作表，请先新建')

    const duplicate = formatSheetNotFoundReason('存在多个名为「8月」的工作表，请先整理', '2026-08-03')
    expect(duplicate.reason).toBe('共享表里存在多个同名工作表，请先整理')

    const built = buildWorkbenchIssues(
      [
        makeItem({
          businessId: 'cut',
          businessName: '下料量',
          reason: { code: 'SheetMissing', message: '未找到名为「26年9月」的工作表' },
        }),
      ],
      { targetDate: '2026-09-10' },
    )
    expect(built.actionRequired).toHaveLength(1)
    expect(built.actionRequired[0].reason).toBe('共享表里还没有 9 月的工作表，请先新建')
    expect(built.actionRequired[0].action).toEqual({ kind: 'open-document', label: '打开文档' })
    expect(built.actionRequired[0].technicalDetail).toContain('26年9月')
  })

  it('classifies DataSourceNeedsRebind as non-auto-recoverable data_error without auto-retry copy', () => {
    const built = buildWorkbenchIssues([
      makeItem({
        businessId: 'weld',
        businessName: '焊接量',
        sourceValue: { status: 'needs_rebind', rawNumber: null, text: null, rowCount: 0, unit: '吨' },
        reason: { code: 'DataSourceNeedsRebind', message: '字段已删除' },
      }),
    ])
    expect(built.actionRequired).toHaveLength(1)
    expect(built.actionRequired[0].category).toBe('data_error')
    expect(built.actionRequired[0].autoRecoverable).toBe(false)
    expect(built.actionRequired[0].action).toEqual({
      kind: 'open-settings',
      item: 'teable',
      label: '去设置检查',
    })
    expect(built.actionRequired[0].reason).not.toContain('自动重试')
  })

  it('places TargetCellHasFormula into autoSkipped and excludes it from actionRequired count', () => {
    const built = buildWorkbenchIssues([
      makeItem({
        businessId: 'sum',
        businessName: '合计',
        existing: { rawValue: '=SUM(A1:A5)', displayText: '100', isEmpty: false, hasFormula: true },
        reason: { code: 'TargetCellHasFormula', message: '目标单元格包含公式' },
      }),
    ])
    expect(built.actionRequired).toHaveLength(0)
    expect(built.autoSkipped).toHaveLength(1)
    expect(built.autoSkipped[0].reason).toBe('目标单元格是公式，不能覆盖，已自动跳过')
    expect(built.autoSkipped[0].tag).toBe('已跳过')
  })

  it('routes AccessDenied/DocumentUnconfigured to configure and protected/readonly/PermissionDenied to open-document', () => {
    const built = buildWorkbenchIssues([
      makeItem({
        businessId: 'b1',
        businessName: '业务A',
        reason: { code: 'AccessDenied', message: '无权限' },
      }),
      makeItem({
        businessId: 'b2',
        businessName: '业务B',
        reason: { code: 'DocumentUnconfigured', message: '未配置文档' },
      }),
      makeItem({
        businessId: 'b3',
        businessName: '业务C',
        permission: { status: 'protected', code: 'CellProtected', message: '受保护' },
        reason: { code: 'CellProtected', message: '受保护' },
      }),
      makeItem({
        businessId: 'b4',
        businessName: '业务D',
        permission: { status: 'readonly', code: 'PermissionDenied', message: '只读' },
        reason: { code: 'PermissionDenied', message: '只读' },
      }),
    ])
    expect(built.actionRequired.map(item => item.action.kind)).toEqual([
      'configure',
      'configure',
      'open-document',
      'open-document',
    ])
  })

  it('sorts issues by blocking -> decision -> readonly and keeps raw error codes out of main reason', () => {
    const built = buildWorkbenchIssues([
      makeItem({
        businessId: 'conflict-1',
        businessName: '下料量',
        status: 'conflict',
        action: 'ask_overwrite',
        existing: { rawValue: '98', displayText: '98', isEmpty: false, hasFormula: false },
        sourceValue: { status: 'ok', rawNumber: 120, text: '120', rowCount: 1, unit: '吨' },
        reason: { code: 'ValueConflict', message: '已有不同内容' },
      }),
      makeItem({
        businessId: 'block-1',
        businessName: '焊接量',
        status: 'blocked',
        action: 'blocked',
        reason: { code: 'PositionInvalid', message: '定位失效' },
      }),
    ])

    expect(built.actionRequired.map(item => item.severity)).toEqual(['blocking', 'decision'])
    expect(built.actionRequired[0].reason).not.toContain('PositionInvalid')
    expect(built.actionRequired[0].technicalDetail).toContain('PositionInvalid')
    expect(built.actionRequired[1].reason).toBe('文档里已有 98，本次是 120')
    expect(built.actionRequired[1].action).toEqual({ kind: 'conflict-decision', businessId: 'conflict-1' })
  })

  it('distinguishes protected cell with differing value vs empty protected cell and never offers conflict-decision', () => {
    const built = buildWorkbenchIssues([
      makeItem({
        businessId: 'p1',
        businessName: '下料量',
        status: 'blocked',
        action: 'blocked',
        existing: { rawValue: '98', displayText: '98', isEmpty: false, hasFormula: false },
        sourceValue: { status: 'ok', rawNumber: 120, text: '120', rowCount: 1, unit: '吨' },
        permission: { status: 'protected', code: 'CellProtected', message: '受保护' },
        reason: { code: 'CellProtected', message: '受保护' },
      }),
      makeItem({
        businessId: 'p2',
        businessName: '焊接量',
        status: 'blocked',
        action: 'blocked',
        existing: { rawValue: '', displayText: '', isEmpty: true, hasFormula: false },
        sourceValue: { status: 'ok', rawNumber: 12, text: '12', rowCount: 1, unit: '吨' },
        permission: { status: 'protected', code: 'CellProtected', message: '受保护' },
        reason: { code: 'CellProtected', message: '受保护' },
      }),
    ])
    expect(built.actionRequired).toHaveLength(2)
    expect(built.actionRequired[0].reason).toBe('文档里已有 98（已锁定），本次是 120，如需修改请联系管理员解除保护')
    expect(built.actionRequired[0].action).toEqual({ kind: 'open-document', label: '打开文档' })
    expect(built.actionRequired[1].reason).toBe('目标单元格已锁定且未填入数据，请打开文档确认或联系管理员解除保护')
    expect(built.actionRequired[1].action).toEqual({ kind: 'open-document', label: '打开文档' })
  })

  it('routes missing-data items via backend sourceModuleKey with targetDate params and safely degrades null', () => {
    const built = buildWorkbenchIssues(
      [
        makeItem({
          businessId: 'cut-1',
          businessName: '自定义切割业务',
          status: 'missing_data',
          action: 'wait_missing',
          sourceModuleKey: 'production-message-cutting',
          sourceValue: { status: 'missing', rawNumber: null, text: null, rowCount: 0, unit: '吨' },
          reason: { code: 'MissingData', message: '当日暂无记录' },
        }),
        makeItem({
          businessId: 'weld-1',
          businessName: '自定义焊接业务',
          status: 'missing_data',
          action: 'wait_missing',
          sourceModuleKey: 'daily-weld-simulation',
          sourceValue: { status: 'missing', rawNumber: null, text: null, rowCount: 0, unit: '吨' },
          reason: { code: 'MissingData', message: '当日暂无记录' },
        }),
        makeItem({
          businessId: 'unknown-1',
          businessName: '未知来源业务',
          status: 'missing_data',
          action: 'wait_missing',
          sourceModuleKey: null,
          sourceValue: { status: 'missing', rawNumber: null, text: null, rowCount: 0, unit: '吨' },
          reason: { code: 'MissingData', message: '当日暂无记录' },
        }),
      ],
      { targetDate: '2026-12-14' },
    )

    expect(built.actionRequired).toHaveLength(3)
    expect(built.actionRequired[0].action).toEqual({
      kind: 'navigate',
      label: '去生产消息录入',
      routeTag: 'production-message',
      params: { date: '2026-12-14', metric: '自定义切割业务', source: 'group-submission' },
    })
    expect(built.actionRequired[1].action).toEqual({
      kind: 'navigate',
      label: '去每日焊接',
      routeTag: 'daily-weld',
      params: { date: '2026-12-14', month: '2026-12', metric: '自定义焊接业务', source: 'group-submission' },
    })
    expect(built.actionRequired[2].action).toEqual({
      kind: 'configure',
      label: '去配置',
    })
  })
})
