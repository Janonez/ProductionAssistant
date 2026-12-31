import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PRODUCTION_MSG_CONFIG,
  loadProductionDraft,
  loadProductionMsgConfig,
  PRODUCTION_MSG_CONFIG_KEY,
  PRODUCTION_MSG_DRAFT_KEY,
  saveProductionDraft,
  saveProductionMsgConfig,
  type StorageLike,
} from '../draft-storage'
import { upsertProjectAlias } from '../lexicon-helpers'
import { createEmptyLexicon } from '../lexicon-types'
import { applyLexiconChangeToRows, markDirtyField, reconcileStagingRows, removeRowsFromText } from '../staging-sync'
import type { ProjectOption, StagingRow } from '../types'
import { getRowDiagnostics, isRowReady, validateField } from '../validation'

const PROJECTS: ProjectOption[] = [
  { id: 'recProjA', name: '新疆新业气化炉', workOrder: 'WO-001', customer: '新疆新业' },
  { id: 'recProjB', name: '青岛海湾合成气', workOrder: 'WO-002', customer: '青岛海湾' },
]

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>()
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value)
    },
    removeItem: key => {
      map.delete(key)
    },
  }
}

describe('production-message staging-sync, validation & draft-storage', () => {
  it('anchors row identity via LCS when inserting a new line at top and preserves dirtyFields without shifting', () => {
    const projectMap = new Map(PROJECTS.map(p => [p.name, p]))
    const initialText = [
      '12.18下料今日双班，计划切割新疆新业气化炉项目钢板2张16吨',
      '12.19下料今日单班，计划切割青岛海湾合成气项目钢板3张24吨',
    ].join('\n')

    let rows = reconcileStagingRows(initialText, [], {
      stripChatHeader: true,
      now: new Date(2026, 11, 20),
      projectMap,
    })
    expect(rows).toHaveLength(2)

    // Manually edit row 2 (index 1) shift and weight
    rows = rows.map((row, idx) =>
      idx === 1 ? markDirtyField(markDirtyField(row, 'w', '99.5'), 'shift', '无') : row,
    )
    const editedRowId = rows[1].id

    // Insert a new line at the top AND slightly edit the original row 2 text (24吨 -> 25吨)
    const updatedText = [
      '12.17下料今日双班，计划切割新疆新业气化炉项目钢板1张8吨',
      '12.18下料今日双班，计划切割新疆新业气化炉项目钢板2张16吨',
      '12.19下料今日单班，计划切割青岛海湾合成气项目钢板4张25吨',
    ].join('\n')

    const reconciled = reconcileStagingRows(updatedText, rows, {
      stripChatHeader: true,
      now: new Date(2026, 11, 20),
      projectMap,
    })

    expect(reconciled).toHaveLength(3)
    // Newly inserted top row must NOT inherit dirtyFields
    expect(reconciled[0].dirtyFields).toEqual({})
    expect(reconciled[0].w).toBe('8')

    // Original row 2 (now index 2) keeps its id & dirtyFields ('w' = 99.5, 'shift' = 无), while non-dirty 'n' updates to '4'
    expect(reconciled[2].id).toBe(editedRowId)
    expect(reconciled[2].dirtyFields).toEqual({ w: true, shift: true })
    expect(reconciled[2].w).toBe('99.5')
    expect(reconciled[2].shift).toBe('无')
    expect(reconciled[2].n).toBe('4')
  })

  it('keeps manual rows across reconcile', () => {
    const manualRow: StagingRow = {
      id: 'manual-1',
      src: '',
      manual: true,
      selected: false,
      date: '2026-12-20',
      biz: '下料',
      shift: '双班',
      proj: '新疆新业气化炉',
      n: '1',
      w: '5',
      dirtyFields: {},
      spans: {},
    }
    const rows = reconcileStagingRows('12.18下料双班切割新疆新业气化炉项目2张16吨', [manualRow], {
      stripChatHeader: true,
      now: new Date(2026, 11, 20),
    })
    expect(rows).toHaveLength(2)
    expect(rows.find(r => r.id === 'manual-1')?.manual).toBe(true)
  })

  it('removes target row with its chat header and trailing blank line while preserving remaining chat headers', () => {
    const text = [
      '李雅楠 12/18 17:04:11',
      '12.18下料今日双班，计划切割新疆新业气化炉项目钢板2张16吨',
      '',
      '王五 12/19 09:00:00',
      '12.19下料今日单班，计划切割青岛海湾合成气项目钢板3张24吨',
      '',
      '赵六 12/20 10:15:00',
      '12.20下料今日无，计划切割新疆新业气化炉项目钢板1张8吨',
    ].join('\n')

    const rows = reconcileStagingRows(text, [], {
      stripChatHeader: true,
      now: new Date(2026, 11, 20),
    })
    expect(rows).toHaveLength(3)

    const trimmed = removeRowsFromText(text, [rows[1]])
    expect(trimmed).toBe(
      [
        '李雅楠 12/18 17:04:11',
        '12.18下料今日双班，计划切割新疆新业气化炉项目钢板2张16吨',
        '',
        '赵六 12/20 10:15:00',
        '12.20下料今日无，计划切割新疆新业气化炉项目钢板1张8吨',
      ].join('\n'),
    )
  })

  it('validates fields strictly including shift enum, positive numbers, and project match', () => {
    const base: StagingRow = {
      id: 'r1',
      src: '',
      manual: false,
      selected: false,
      date: '2026-12-18',
      biz: '下料',
      shift: '双班',
      proj: '新疆新业气化炉',
      n: '2',
      w: '16.5',
      dirtyFields: {},
      spans: {},
    }
    expect(isRowReady(base, PROJECTS)).toBe(true)

    expect(validateField({ ...base, shift: '白班' }, 'shift', PROJECTS)).toBe('仅支持双班、单班或无')
    expect(validateField({ ...base, shift: '单班' }, 'shift', PROJECTS)).toBe('')
    expect(validateField({ ...base, shift: '无' }, 'shift', PROJECTS)).toBe('')

    expect(validateField({ ...base, n: '0' }, 'n', PROJECTS)).toBe('张数须大于 0')
    expect(validateField({ ...base, w: '-1' }, 'w', PROJECTS)).toBe('重量须大于 0')
    expect(validateField({ ...base, proj: '不存在项目' }, 'proj', PROJECTS)).toBe('数据库未匹配')
    expect(validateField({ ...base, date: '2026-02-30' }, 'date', PROJECTS)).toBe('日期格式无效')
  })

  it('persists config and draft safely with graceful fallback on corrupted JSON', () => {
    const storage = createMemoryStorage()
    expect(loadProductionMsgConfig(storage)).toEqual(DEFAULT_PRODUCTION_MSG_CONFIG)

    storage.setItem(PRODUCTION_MSG_CONFIG_KEY, '{corrupted-json')
    expect(loadProductionMsgConfig(storage)).toEqual(DEFAULT_PRODUCTION_MSG_CONFIG)

    storage.setItem(PRODUCTION_MSG_DRAFT_KEY, '{broken')
    expect(loadProductionDraft(storage)).toBeNull()

    saveProductionMsgConfig({ autoSyncFineReport: true, stripChatHeader: false }, storage)
    expect(loadProductionMsgConfig(storage)).toEqual({
      autoSyncFineReport: true,
      stripChatHeader: false,
      configVersion: 2,
    })

    // Legacy v1 config (autoSyncFineReport: false without configVersion: 2) migrates once to true
    storage.setItem(
      PRODUCTION_MSG_CONFIG_KEY,
      JSON.stringify({ autoSyncFineReport: false, stripChatHeader: false }),
    )
    expect(loadProductionMsgConfig(storage)).toEqual({
      autoSyncFineReport: true,
      stripChatHeader: false,
      configVersion: 2,
    })

    // Explicit v2 user opt-out (autoSyncFineReport: false with configVersion: 2) is permanently respected
    saveProductionMsgConfig({ autoSyncFineReport: false, stripChatHeader: true }, storage)
    expect(loadProductionMsgConfig(storage)).toEqual({
      autoSyncFineReport: false,
      stripChatHeader: true,
      configVersion: 2,
    })

    saveProductionDraft({ text: 'hello', rows: [], updatedAt: '2026-12-24T00:00:00Z' }, storage)
    expect(loadProductionDraft(storage)?.text).toBe('hello')
  })

  it('propagates inheritedDate and updates unlocked sibling rows on lexicon change without polluting dirtyFields', () => {
    const text = [
      '2026-12-30 下料情况：',
      '下料双班 未知代号 2张 8吨',
      '未知代号 3张 12吨 单班 下料',
    ].join('\n')

    const initial = reconcileStagingRows(text, [], {
      stripChatHeader: true,
      now: new Date(2026, 11, 31),
      projects: PROJECTS,
      lexicon: createEmptyLexicon(),
    })

    expect(initial).toHaveLength(2)
    expect(initial[0].date).toBe('2026-12-30')
    expect(initial[0].matchedBy?.date).toBe('inherited')
    expect(initial[1].date).toBe('2026-12-30')
    expect(initial[0].matchConfidence).toBe('unmatched')
    expect(initial[1].matchConfidence).toBe('unmatched')

    // Manually lock row 0 to PROJECT[1]
    const lockedRows = initial.map((r, idx) =>
      idx === 0
        ? {
            ...markDirtyField(r, 'proj', PROJECTS[1].name),
            projId: PROJECTS[1].id,
            matchConfidence: 'manual' as const,
          }
        : r,
    )

    // Add alias mapping 未知代号 -> PROJECTS[0]
    const { lexicon, entry } = upsertProjectAlias(createEmptyLexicon(), '未知代号', PROJECTS[0])
    const afterAlias = applyLexiconChangeToRows(lockedRows, PROJECTS, lexicon, new Date(2026, 11, 31))

    // Row 0 stays locked to PROJECTS[1]
    expect(afterAlias[0].projId).toBe(PROJECTS[1].id)
    expect(afterAlias[0].dirtyFields.proj).toBe(true)

    // Row 1 auto-matches PROJECTS[0] via alias without setting dirtyFields.proj
    expect(afterAlias[1].projId).toBe(PROJECTS[0].id)
    expect(afterAlias[1].matchConfidence).toBe('auto')
    expect(afterAlias[1].matchedBy?.proj).toBe('alias')
    expect(afterAlias[1].matchedAliasId?.proj).toBe(entry.id)
    expect(afterAlias[1].dirtyFields.proj).toBeUndefined()

    // Removing the alias reverts unlocked row 1 back to unmatched
    const afterRemoval = applyLexiconChangeToRows(afterAlias, PROJECTS, createEmptyLexicon(), new Date(2026, 11, 31))
    expect(afterRemoval[1].projId).toBeUndefined()
    expect(afterRemoval[1].matchConfidence).toBe('unmatched')
  })

  it('defers project-existence validation when projectsPending is true while keeping other field checks active', () => {
    const base: StagingRow = {
      id: 'r-pending',
      src: '',
      manual: false,
      selected: false,
      date: '2026-12-18',
      biz: '下料',
      shift: '双班',
      proj: '青岛门机',
      projId: undefined,
      n: '2',
      w: '16.5',
      dirtyFields: {},
      spans: {},
    }

    expect(validateField(base, 'proj', [], { projectsPending: true })).toBe('')
    expect(validateField({ ...base, proj: '' }, 'proj', [], { projectsPending: true })).toBe('请选择项目')
    expect(getRowDiagnostics({ ...base, n: '0' }, [], { projectsPending: true })).toEqual({
      n: '张数须大于 0',
    })
    expect(isRowReady(base, [], { projectsPending: true })).toBe(true)
    expect(isRowReady({ ...base, date: '2026-02-30' }, [], { projectsPending: true })).toBe(false)
  })
})
