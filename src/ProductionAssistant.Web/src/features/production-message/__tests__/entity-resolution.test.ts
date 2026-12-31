import { describe, expect, it } from 'vitest'
import { resolveProjectCandidates } from '../entity-resolution'
import { createEmptyLexicon, type ProductionMessageLexicon } from '../lexicon-types'
import { reconcileStagingRows } from '../staging-sync'
import type { ProjectOption, StagingRow } from '../types'

const SAMPLE_PROJECTS: ProjectOption[] = [
  {
    id: 'recShanweiActive',
    name: '70126002 - 汕尾新港 - 门座起重机',
    workOrder: '70126002',
    customer: '汕尾新港',
    product: '门座起重机',
    status: '生产',
  },
  {
    id: 'recShanweiOld',
    name: '70125001 - 汕尾新港 - 门座起重机',
    workOrder: '70125001',
    customer: '汕尾新港',
    product: '门座起重机',
    status: '完成',
  },
  {
    id: 'recQingdao1',
    name: '70126010 - 青岛港 - 岸桥1号',
    workOrder: '70126010',
    customer: '青岛港',
    product: '岸桥1号',
    status: '生产',
  },
  {
    id: 'recQingdao2',
    name: '70126011 - 青岛港 - 岸桥2号',
    workOrder: '70126011',
    customer: '青岛港',
    product: '岸桥2号',
    status: '生产',
  },
]

describe('resolveProjectCandidates', () => {
  it('auto-resolves 汕尾门座 to active 生产 project over 完成 project via dual atomic fields and status weight', () => {
    const result = resolveProjectCandidates('汕尾门座', SAMPLE_PROJECTS)
    expect(result.status).toBe('auto')
    expect(result.matched?.id).toBe('recShanweiActive')
    expect(result.matched?.name).toBe('70126002 - 汕尾新港 - 门座起重机')
    expect(result.candidates[0].id).toBe('recShanweiActive')
  })

  it('returns ambiguous with ranked candidates when multiple active projects match closely', () => {
    const result = resolveProjectCandidates('青岛岸桥', SAMPLE_PROJECTS)
    expect(result.status).toBe('ambiguous')
    expect(result.matched).toBeUndefined()
    expect(result.candidates.map((c) => c.id)).toEqual(['recQingdao1', 'recQingdao2'])
  })

  it('returns unmatched when no project matches', () => {
    const result = resolveProjectCandidates('不存在项目', SAMPLE_PROJECTS)
    expect(result.status).toBe('unmatched')
    expect(result.candidates).toEqual([])
  })

  it('does not overwrite dirtyFields.proj during reconcileStagingRows', () => {
    const prevRow: StagingRow = {
      id: 'row-1',
      src: '12.18下料双班切割汕尾门座项目2张16吨',
      lineIdx: 0,
      manual: false,
      selected: false,
      date: '2026-12-18',
      biz: '下料',
      shift: '双班',
      proj: '70125001 - 汕尾新港 - 门座起重机',
      projId: 'recShanweiOld',
      n: '2',
      w: '16',
      dirtyFields: { proj: true },
      spans: {},
    }

    const reconciled = reconcileStagingRows(
      '12.18下料双班切割汕尾门座项目2张16吨',
      [prevRow],
      { stripChatHeader: true, projects: SAMPLE_PROJECTS },
    )
    expect(reconciled).toHaveLength(1)
    expect(reconciled[0].proj).toBe('70125001 - 汕尾新港 - 门座起重机')
    expect(reconciled[0].projId).toBe('recShanweiOld')
    expect(reconciled[0].matchConfidence).toBe('manual')
  })

  it('resolves project alias directly with matchedBy=alias and matchedAliasId, bypassing fuzzy margin', () => {
    const lexicon: ProductionMessageLexicon = {
      ...createEmptyLexicon('2026-12-31T00:00:00Z'),
      aliases: [
        {
          id: 'alias-qingdao-2',
          scope: 'project',
          normalizedKey: '青岛岸桥',
          rawSample: '青岛岸桥',
          targetId: 'recQingdao2',
          targetLabelSnapshot: '70126011 - 青岛港 - 岸桥2号',
          hitCount: 2,
          createdAt: '2026-12-31T00:00:00Z',
          updatedAt: '2026-12-31T00:00:00Z',
        },
      ],
    }

    const result = resolveProjectCandidates('青岛岸桥项目', SAMPLE_PROJECTS, lexicon)
    expect(result.status).toBe('auto')
    expect(result.matched?.id).toBe('recQingdao2')
    expect(result.matchedBy).toBe('alias')
    expect(result.matchedAliasId).toBe('alias-qingdao-2')
  })

  it('ignores stale alias pointing to deleted recXXXX and falls back safely to fuzzy/unmatched', () => {
    const lexicon: ProductionMessageLexicon = {
      ...createEmptyLexicon('2026-12-31T00:00:00Z'),
      aliases: [
        {
          id: 'alias-deleted',
          scope: 'project',
          normalizedKey: '青岛岸桥',
          rawSample: '青岛岸桥',
          targetId: 'recDeleted999',
          targetLabelSnapshot: '已删除项目',
          hitCount: 1,
          createdAt: '2026-12-31T00:00:00Z',
          updatedAt: '2026-12-31T00:00:00Z',
        },
      ],
    }

    const result = resolveProjectCandidates('青岛岸桥', SAMPLE_PROJECTS, lexicon)
    expect(result.status).toBe('ambiguous')
    expect(result.matched).toBeUndefined()
    expect(result.matchedAliasId).toBeUndefined()
    expect(result.candidates.every((c) => c.id !== 'recDeleted999')).toBe(true)
  })
})
