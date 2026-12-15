import { describe, expect, it } from 'vitest'
import {
  createInitialHistory,
  pushHistoryEntry,
  stepHistoryBack,
  stepHistoryForward,
} from './historyStack'
import { navigateInDocument, openSettingsRoute } from './navigation'

describe('route history stack', () => {
  it('pushes new routes, preserves query params, and deduplicates repeated clicks on the current route', () => {
    let state = createInitialHistory('?route=production-message&loadId=doc-1')
    expect(state.entries).toEqual(['?route=production-message&loadId=doc-1'])
    expect(state.index).toBe(0)

    // Repeating the current route does not create a duplicate entry.
    state = pushHistoryEntry(state, '?route=production-message&loadId=doc-1')
    expect(state.entries).toHaveLength(1)
    expect(state.index).toBe(0)

    // Pushing a new route appends and advances index.
    state = pushHistoryEntry(state, '?route=daily-report&taskType=tencent_sheet_fill&loadId=doc-1')
    expect(state.entries).toEqual([
      '?route=production-message&loadId=doc-1',
      '?route=daily-report&taskType=tencent_sheet_fill&loadId=doc-1',
    ])
    expect(state.index).toBe(1)

    // Deep-linking to settings with open=tencent appends another history entry.
    state = pushHistoryEntry(state, '?route=settings&loadId=doc-1&open=tencent')
    expect(state.entries).toHaveLength(3)
    expect(state.index).toBe(2)
  })

  it('steps back and forward cleanly and respects boundary states', () => {
    let state = createInitialHistory('?route=production-message&loadId=doc-1')
    state = pushHistoryEntry(state, '?route=settings&loadId=doc-1&open=teable')

    // At head: cannot go forward.
    expect(stepHistoryForward(state).target).toBeNull()

    // Back returns to production-message.
    const back1 = stepHistoryBack(state)
    expect(back1.target).toBe('?route=production-message&loadId=doc-1')
    expect(back1.state.index).toBe(0)

    // At tail: cannot go back further.
    expect(stepHistoryBack(back1.state).target).toBeNull()

    // Forward returns to settings deep link.
    const fwd1 = stepHistoryForward(back1.state)
    expect(fwd1.target).toBe('?route=settings&loadId=doc-1&open=teable')
    expect(fwd1.state.index).toBe(1)

    // Navigating to a new route while back in history truncates forward entries.
    const branched = pushHistoryEntry(back1.state, '?route=daily-weld&loadId=doc-1')
    expect(branched.entries).toEqual([
      '?route=production-message&loadId=doc-1',
      '?route=daily-weld&loadId=doc-1',
    ])
    expect(branched.index).toBe(1)
    expect(stepHistoryForward(branched).target).toBeNull()
  })

  it('openSettingsRoute writes route=settings&open=<item> and preserves loadId', () => {
    window.history.replaceState(null, '', '?route=daily-report&taskType=tencent_sheet_fill&loadId=doc-9')
    expect(openSettingsRoute({ item: 'tencent' })).toBe(true)
    const params = new URLSearchParams(window.location.search)
    expect(params.get('route')).toBe('settings')
    expect(params.get('open')).toBe('tencent')
    expect(params.get('loadId')).toBe('doc-9')
    expect(params.has('taskType')).toBe(false)

    // Repeating same deep link does not re-trigger navigation.
    expect(openSettingsRoute({ item: 'tencent' })).toBe(false)

    // Navigating back to a module clears open param.
    expect(navigateInDocument('production-message')).toBe(true)
    const nextParams = new URLSearchParams(window.location.search)
    expect(nextParams.get('route')).toBe('production-message')
    expect(nextParams.has('open')).toBe(false)
  })

  it('preserves cross-module query params across history back and forward', () => {
    let state = createInitialHistory('?route=daily-report&taskType=tencent_sheet_fill')
    state = pushHistoryEntry(
      state,
      '?route=daily-report&taskType=notion_fill&date=2026-12-14&metric=%E5%9E%8B%E6%9D%90%E3%80%81%E6%9D%BF%E6%9D%90&source=group-submission&navToken=1',
    )
    expect(state.entries).toHaveLength(2)

    const back = stepHistoryBack(state)
    expect(back.target).toBe('?route=daily-report&taskType=tencent_sheet_fill')

    const forward = stepHistoryForward(back.state)
    expect(forward.target).toContain('taskType=notion_fill')
    expect(forward.target).toContain('date=2026-12-14')
    expect(forward.target).toContain('navToken=1')
  })
})
