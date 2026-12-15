import { beforeEach, describe, expect, it, vi } from 'vitest'
import { afterEach } from 'vitest'
import { navigateInDocument, subscribeRoute } from './navigation'

describe('navigateInDocument', () => {
  let originalUrl: string
  let originalState: unknown
  const unsubscribes: Array<() => void> = []

  beforeEach(() => {
    originalUrl = window.location.href
    originalState = window.history.state
  })

  afterEach(() => {
    for (const unsubscribe of unsubscribes.splice(0)) unsubscribe()
    vi.restoreAllMocks()
    window.history.replaceState(originalState, '', originalUrl)
  })

  it('replaces only route while preserving query values and pathname', () => {
    window.history.replaceState(null, '', '/document.html?route=production-message&loadId=abc&foo=a%20b')
    const pathname = window.location.pathname
    const replaceState = vi.spyOn(window.history, 'replaceState')

    expect(navigateInDocument('daily-weld')).toBe(true)

    const params = new URLSearchParams(window.location.search)
    expect(params.get('route')).toBe('daily-weld')
    expect(params.get('loadId')).toBe('abc')
    expect(params.get('foo')).toBe('a b')
    expect(window.location.pathname).toBe(pathname)
    expect(replaceState).toHaveBeenCalledOnce()
    expect(replaceState).toHaveBeenCalledWith(null, '', '?route=daily-weld&loadId=abc&foo=a+b')
  })

  it('adds a missing route while retaining the loadId parameter', () => {
    window.history.replaceState(null, '', '?loadId=abc')

    expect(navigateInDocument('daily-weld')).toBe(true)

    const params = new URLSearchParams(window.location.search)
    expect(params.get('route')).toBe('daily-weld')
    expect(params.get('loadId')).toBe('abc')
  })

  it('leaves URL and listeners untouched when the display route already matches', () => {
    window.history.replaceState(null, '', '?route=daily-weld&loadId=abc')
    const replaceState = vi.spyOn(window.history, 'replaceState')
    const listener = vi.fn()
    unsubscribes.push(subscribeRoute(listener))

    expect(navigateInDocument('daily-weld')).toBe(false)

    expect(replaceState).not.toHaveBeenCalled()
    expect(listener).not.toHaveBeenCalled()
  })

  it('compares legacy display routes before replacing route and retaining loadId', () => {
    window.history.replaceState(null, '', '?route=navigation:daily-weld&loadId=n1')
    const replaceState = vi.spyOn(window.history, 'replaceState')
    const listener = vi.fn()
    unsubscribes.push(subscribeRoute(listener))

    expect(navigateInDocument('daily-weld')).toBe(false)
    expect(replaceState).not.toHaveBeenCalled()
    expect(listener).not.toHaveBeenCalled()

    expect(navigateInDocument('plan-pdf')).toBe(true)

    const params = new URLSearchParams(window.location.search)
    expect(params.get('route')).toBe('plan-pdf')
    expect(params.get('loadId')).toBe('n1')
    expect(replaceState).toHaveBeenCalledOnce()
    expect(listener).toHaveBeenCalledOnce()
  })

  it.each([
    '',
    'PRODUCTION-MESSAGE',
    'navigation:plan-pdf',
    'filesystem',
  ])('rejects document route %j without writing URL or notifying listeners', tag => {
    window.history.replaceState(null, '', '?route=daily-weld&loadId=abc')
    const replaceState = vi.spyOn(window.history, 'replaceState')
    const listener = vi.fn()
    unsubscribes.push(subscribeRoute(listener))

    expect(navigateInDocument(tag)).toBe(false)

    expect(replaceState).not.toHaveBeenCalled()
    expect(listener).not.toHaveBeenCalled()
  })

  it('notifies subscribers in order after the URL changes and respects unsubscribe', () => {
    window.history.replaceState(null, '', '?route=production-message')
    const notifications: string[] = []
    const firstListener = vi.fn(() => { notifications.push('first:' + window.location.search) })
    const secondListener = vi.fn(() => { notifications.push('second:' + window.location.search) })
    const unsubscribeFirst = subscribeRoute(firstListener)
    unsubscribes.push(unsubscribeFirst, subscribeRoute(secondListener))

    expect(navigateInDocument('daily-weld')).toBe(true)

    expect(firstListener).toHaveBeenCalledOnce()
    expect(secondListener).toHaveBeenCalledOnce()
    expect(notifications).toEqual(['first:?route=daily-weld', 'second:?route=daily-weld'])

    unsubscribeFirst()
    expect(navigateInDocument('plan-pdf')).toBe(true)

    expect(firstListener).toHaveBeenCalledOnce()
    expect(secondListener).toHaveBeenCalledTimes(2)
    expect(notifications).toEqual([
      'first:?route=daily-weld',
      'second:?route=daily-weld',
      'second:?route=plan-pdf',
    ])
  })

  it('[nav-switch] updates the document without dispatching popstate', () => {
    window.history.replaceState(null, '', '?route=production-message')
    const dispatchEvent = vi.spyOn(window, 'dispatchEvent')

    expect(navigateInDocument('daily-weld')).toBe(true)

    expect(dispatchEvent.mock.calls.some(([event]) => event.type === 'popstate')).toBe(false)
  })

  it.each(['daily_report', 'notion_fill', 'tencent_sheet_fill'])('keeps %s in the existing route query and removes it when leaving the category', taskType => {
    history.replaceState(null, '', '?route=daily-report&loadId=host&foo=keep')
    expect(navigateInDocument(`daily-report:${taskType}`)).toBe(true)
    const query = new URLSearchParams(location.search)
    expect(query.get('route')).toBe('daily-report')
    expect(query.get('taskType')).toBe(taskType)
    expect(query.get('loadId')).toBe('host')
    expect(query.get('foo')).toBe('keep')
    expect(navigateInDocument(`daily-report:${taskType}`)).toBe(false)
    expect(navigateInDocument('daily-report')).toBe(true)
    expect(new URLSearchParams(location.search).has('taskType')).toBe(false)
    expect(navigateInDocument(`daily-report:${taskType}`)).toBe(true)
    expect(navigateInDocument('daily-weld')).toBe(true)
    expect(new URLSearchParams(location.search).has('taskType')).toBe(false)
  })

  it('writes cross-module navigation params with incrementing navToken and clears them on plain navigation', () => {
    window.history.replaceState(null, '', '?route=daily-report&taskType=tencent_sheet_fill&loadId=host')

    expect(navigateInDocument('daily-weld', {
      date: '2026-12-14',
      month: '2026-12',
      metric: '焊接',
      source: 'group-submission',
    })).toBe(true)

    const first = new URLSearchParams(window.location.search)
    expect(first.get('route')).toBe('daily-weld')
    expect(first.get('date')).toBe('2026-12-14')
    expect(first.get('month')).toBe('2026-12')
    expect(first.get('metric')).toBe('焊接')
    expect(first.get('source')).toBe('group-submission')
    const token1 = first.get('navToken')
    expect(token1).toBeTruthy()

    expect(navigateInDocument('daily-weld', {
      date: '2026-12-15',
      month: '2026-12',
      metric: '焊接',
      source: 'group-submission',
    })).toBe(true)

    const second = new URLSearchParams(window.location.search)
    expect(second.get('date')).toBe('2026-12-15')
    expect(second.get('navToken')).not.toBe(token1)

    expect(navigateInDocument('production-message')).toBe(true)
    const plain = new URLSearchParams(window.location.search)
    expect(plain.get('route')).toBe('production-message')
    expect(plain.has('date')).toBe(false)
    expect(plain.has('month')).toBe(false)
    expect(plain.has('metric')).toBe(false)
    expect(plain.has('source')).toBe(false)
    expect(plain.has('navToken')).toBe(false)
  })
})
