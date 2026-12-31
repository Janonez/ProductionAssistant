import { describe, expect, it } from 'vitest'
import {
  recordAliasHits,
  removeAliasEntry,
  removeStopwordEntry,
  resolveAliasRawCandidate,
  shouldOfferAliasMemory,
  updateAliasTarget,
  upsertProjectAlias,
  upsertShiftAlias,
  upsertStopword,
} from '../lexicon-helpers'
import { createEmptyLexicon } from '../lexicon-types'
import type { ProjectOption, StagingRow } from '../types'

const PROJECT_A: ProjectOption = {
  id: 'recProjA',
  name: '70126002 - 汕尾新港 - 门座起重机',
  workOrder: '70126002',
  customer: '汕尾新港',
  product: '门座起重机',
  status: '生产',
}

const PROJECT_B: ProjectOption = {
  id: 'recProjB',
  name: '70126010 - 青岛港 - 岸桥1号',
  workOrder: '70126010',
  customer: '青岛港',
  product: '岸桥1号',
  status: '生产',
}

describe('lexicon-helpers', () => {
  it('filters out standard full names and work orders in shouldOfferAliasMemory', () => {
    expect(shouldOfferAliasMemory('70126002 - 汕尾新港 - 门座起重机', PROJECT_A)).toBe(false)
    expect(shouldOfferAliasMemory('70126002', PROJECT_A)).toBe(false)
    expect(shouldOfferAliasMemory('新港二期', PROJECT_A)).toBe(true)
    expect(shouldOfferAliasMemory('   ', PROJECT_A)).toBe(false)
    expect(shouldOfferAliasMemory(null, PROJECT_A)).toBe(false)
  })

  it('upserts project alias, preserves hitCount on same target, and resets hitCount when target changes', () => {
    let lex = createEmptyLexicon('2026-12-31T00:00:00Z')
    const first = upsertProjectAlias(lex, '新港二期项目', PROJECT_A, '2026-12-31T01:00:00Z')
    lex = first.lexicon
    expect(lex.aliases).toHaveLength(1)
    expect(first.entry.normalizedKey).toBe('新港二期')
    expect(first.entry.hitCount).toBe(0)

    const hitRes = recordAliasHits(lex, [first.entry.id, first.entry.id], '2026-12-31T02:00:00Z')
    expect(hitRes.changed).toBe(true)
    lex = hitRes.lexicon
    expect(lex.aliases[0].hitCount).toBe(2)

    const sameTarget = upsertProjectAlias(lex, '新港二期', PROJECT_A, '2026-12-31T03:00:00Z')
    expect(sameTarget.lexicon.aliases).toHaveLength(1)
    expect(sameTarget.entry.id).toBe(first.entry.id)
    expect(sameTarget.entry.hitCount).toBe(2)

    const changedTarget = upsertProjectAlias(
      sameTarget.lexicon,
      '新港二期',
      PROJECT_B,
      '2026-12-31T04:00:00Z',
    )
    expect(changedTarget.lexicon.aliases).toHaveLength(1)
    expect(changedTarget.entry.id).toBe(first.entry.id)
    expect(changedTarget.entry.targetId).toBe(PROJECT_B.id)
    expect(changedTarget.entry.hitCount).toBe(0)
    expect(changedTarget.entry.lastHitAt).toBeUndefined()
  })

  it('deduplicates stopwords by normalized key and resolves raw candidate from row', () => {
    const lex1 = upsertStopword(createEmptyLexicon(), '加急件', '2026-12-31T01:00:00Z').lexicon
    const lex2 = upsertStopword(lex1, ' 加急件 ', '2026-12-31T02:00:00Z').lexicon
    expect(lex2.stopwords).toHaveLength(1)

    const row: StagingRow = {
      id: 'r1',
      src: '12.30 下料双班 神秘代号 2张 6吨',
      manual: false,
      selected: false,
      date: '2026-12-30',
      biz: '下料',
      shift: '双班',
      proj: '',
      n: '2',
      w: '6',
      dirtyFields: {},
      spans: {},
      residualSpans: [{ s: 11, e: 15, raw: '神秘代号', normalizedKey: '神秘代号' }],
    }
    expect(resolveAliasRawCandidate(row)).toBe('神秘代号')
  })

  it('supports shift alias upsert with validation, target update resetting hitCount, and entry removal', () => {
    expect(() =>
      upsertShiftAlias(createEmptyLexicon(), '三班', '三班' as never),
    ).toThrow(/非法排班目标/)

    let lex = upsertShiftAlias(createEmptyLexicon(), '两班', '双班', '2026-12-31T01:00:00Z').lexicon
    expect(lex.aliases[0].scope).toBe('shift')
    expect(lex.aliases[0].targetId).toBe('双班')

    lex = recordAliasHits(lex, [lex.aliases[0].id], '2026-12-31T02:00:00Z').lexicon
    expect(lex.aliases[0].hitCount).toBe(1)

    lex = updateAliasTarget(lex, lex.aliases[0].id, '单班', '单班', '2026-12-31T03:00:00Z')
    expect(lex.aliases[0].targetId).toBe('单班')
    expect(lex.aliases[0].hitCount).toBe(0)
    expect(lex.aliases[0].lastHitAt).toBeUndefined()

    lex = removeAliasEntry(lex, lex.aliases[0].id, '2026-12-31T04:00:00Z')
    expect(lex.aliases).toHaveLength(0)

    const withSw = upsertStopword(lex, '废话词', '2026-12-31T05:00:00Z').lexicon
    expect(withSw.stopwords).toHaveLength(1)
    const afterSwRemove = removeStopwordEntry(withSw, withSw.stopwords[0].id, '2026-12-31T06:00:00Z')
    expect(afterSwRemove.stopwords).toHaveLength(0)
  })
})
