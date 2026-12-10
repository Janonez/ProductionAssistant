import { useCallback, useEffect, useState } from 'react'
import { notifyRouteChanged } from './navigation'

export type RouteHistoryState = {
  entries: string[]
  index: number
}

export function normalizeHistorySearch(search: string): string {
  const raw = search.startsWith('?') ? search.slice(1) : search
  const params = new URLSearchParams(raw)
  const serialized = params.toString()
  return serialized ? `?${serialized}` : ''
}

export function createInitialHistory(initialSearch: string): RouteHistoryState {
  return {
    entries: [normalizeHistorySearch(initialSearch)],
    index: 0,
  }
}

export function pushHistoryEntry(state: RouteHistoryState, nextSearch: string): RouteHistoryState {
  const normalized = normalizeHistorySearch(nextSearch)
  if (state.entries[state.index] === normalized) return state
  const nextEntries = [...state.entries.slice(0, state.index + 1), normalized]
  return {
    entries: nextEntries,
    index: nextEntries.length - 1,
  }
}

export function stepHistoryBack(state: RouteHistoryState): { state: RouteHistoryState; target: string | null } {
  if (state.index <= 0) return { state, target: null }
  const nextIndex = state.index - 1
  return {
    state: { ...state, index: nextIndex },
    target: state.entries[nextIndex],
  }
}

export function stepHistoryForward(state: RouteHistoryState): { state: RouteHistoryState; target: string | null } {
  if (state.index >= state.entries.length - 1) return { state, target: null }
  const nextIndex = state.index + 1
  return {
    state: { ...state, index: nextIndex },
    target: state.entries[nextIndex],
  }
}

export function useRouteHistory(currentSearch: string) {
  const [history, setHistory] = useState<RouteHistoryState>(() => createInitialHistory(currentSearch))

  useEffect(() => {
    setHistory(previous => pushHistoryEntry(previous, currentSearch))
  }, [currentSearch])

  const canGoBack = history.index > 0
  const canGoForward = history.index < history.entries.length - 1

  const goBack = useCallback(() => {
    let target: string | null = null
    setHistory(previous => {
      const stepped = stepHistoryBack(previous)
      target = stepped.target
      return stepped.state
    })
    if (target !== null) {
      window.history.replaceState(null, '', target || window.location.pathname)
      notifyRouteChanged()
    }
  }, [])

  const goForward = useCallback(() => {
    let target: string | null = null
    setHistory(previous => {
      const stepped = stepHistoryForward(previous)
      target = stepped.target
      return stepped.state
    })
    if (target !== null) {
      window.history.replaceState(null, '', target || window.location.pathname)
      notifyRouteChanged()
    }
  }, [])

  return {
    canGoBack,
    canGoForward,
    goBack,
    goForward,
    entries: history.entries,
    index: history.index,
  }
}
