import { beforeEach, expect, it, vi } from 'vitest'
import { createPositionAdapter } from './position-adapter'
import { createFixedFixture, createIdentityFixture } from './submission-settings.mock'
import { defaultBusinessName, formatMatchedDaysText, formatMissingDatesSummary, formatMonthDay, positionSummaryText, previewBannerText } from './business-configuration.types'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../../bridge/index', () => ({ invoke }))

beforeEach(() => {
  invoke.mockReset().mockResolvedValue({})
})

it('forwards recording lifecycle and preview operations through the real Bridge protocol', async () => {
  const adapter = createPositionAdapter('doc-1', 5)
  await adapter.startRecording([{ businessId: 'b1', name: '下料量' }], { referenceDate: '2026-12-03' })
  expect(invoke).toHaveBeenCalledWith('tencentSheet.positionRecordStart', {
    id: 'doc-1',
    configRevision: 5,
    steps: [{ businessId: 'b1', name: '下料量' }],
    referenceDate: '2026-12-03',
  }, 60000)

  await adapter.pollRecording('sess-1', 3)
  expect(invoke).toHaveBeenCalledWith('tencentSheet.positionRecordStatus', {
    id: 'doc-1',
    configRevision: 5,
    sessionId: 'sess-1',
    sinceEventSeq: 3,
  }, 15000)

  await adapter.sendAction('sess-1', 'skip', 4)
  expect(invoke).toHaveBeenCalledWith('tencentSheet.positionRecordAction', {
    id: 'doc-1',
    configRevision: 5,
    sessionId: 'sess-1',
    action: 'skip',
    sinceEventSeq: 4,
  }, 15000)

  await adapter.cancelRecording('sess-1')
  expect(invoke).toHaveBeenCalledWith('tencentSheet.positionRecordCancel', { sessionId: 'sess-1' }, 15000)

  const position = createIdentityFixture('下料量')
  await adapter.previewPositions([{ businessId: 'b1', name: '下料量', position }], { date: '2027-01-01', highlight: true })
  expect(invoke).toHaveBeenCalledWith('tencentSheet.positionPreview', {
    id: 'doc-1',
    configRevision: 5,
    items: [{ businessId: 'b1', name: '下料量', position }],
    date: '2027-01-01',
    highlight: true,
  }, 60000)

  await adapter.clearPreview()
  expect(invoke).toHaveBeenCalledWith('tencentSheet.positionPreview', { clear: true }, 15000)
})

it('rejects recording or preview calls before document configuration is ready', async () => {
  const adapter = createPositionAdapter(undefined, undefined)
  expect(() => adapter.startRecording([{ businessId: 'b1', name: '下料量' }])).toThrow('请先完成网页配置并登录')
  expect(() => adapter.previewPositions([])).toThrow('请先完成网页配置并登录')
  await adapter.cancelRecording()
  expect(invoke).toHaveBeenCalledWith('tencentSheet.positionRecordCancel', {}, 15000)
})

it('formats human-readable names, summaries and preview explanations', () => {
  expect(defaultBusinessName({ value: 't/f', label: '生产日报 · 焊接量' })).toBe('焊接量')
  expect(defaultBusinessName({ value: 't/f', label: '下料量' })).toBe('下料量')
  expect(positionSummaryText(createIdentityFixture('滨海公司'))).toBe('下料 · 滨海公司 · 按日期找列')
  expect(positionSummaryText(createFixedFixture())).toContain('按固定间隔定位')
  expect(positionSummaryText({ status: 'unconfigured' })).toBe('待录制位置')
  expect(positionSummaryText({ status: 'invalid' })).toBe('位置已失效，请重新录制')
  expect(previewBannerText({ date: '2027-01-01', dateReason: 'next-month', sheet: '日报（27年1月）', items: [] })).toContain('核对下月填写范围与写权限')
  expect(previewBannerText({ date: '2026-12-02', dateReason: 'nearest-available', sheet: '日报（26年12月）', items: [] })).toContain('最近可用月份的填写范围与写权限')
  expect(formatMonthDay('2026-12-01')).toBe('12月1日')
  expect(formatMatchedDaysText({
    matchedDays: 31,
    totalDaysInMonth: 31,
    firstDate: '2026-12-01',
    lastDate: '2026-12-31',
    firstAddress: 'F9',
    lastAddress: 'AJ9',
    spacingText: '逐列相邻',
    missingDates: [],
  }, 'identity')).toBe('F9 → AJ9 · 逐列相邻 · 12月1日 – 12月31日（31/31 天）')
  expect(formatMatchedDaysText({
    matchedDays: 18,
    totalDaysInMonth: 31,
    firstDate: '2026-12-01',
    lastDate: '2026-12-18',
    firstAddress: 'F35',
    lastAddress: 'AN35',
    spacingText: '每隔 1 列',
    missingDates: Array.from({ length: 13 }, (_, i) => `2026-12-${19 + i}`),
  }, 'identity')).toBe('F35 → AN35 · 每隔 1 列 · 12月1日 – 12月18日（18/31 天，未识别 12月19日–12月31日 等 13 天）')
  expect(formatMatchedDaysText({ matchedDays: 31, firstDate: '2026-12-01', lastDate: '2026-12-31' }, 'fixed')).toBe('已推算 31 个填报日（12月1日 – 12月31日）· 表格结构变化后需重录')
  expect(formatMissingDatesSummary(['2026-12-15', '2026-12-20'])).toBe('未识别 12月15日、12月20日')
})
