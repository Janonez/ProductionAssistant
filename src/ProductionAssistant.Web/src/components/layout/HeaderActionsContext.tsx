import { createContext, useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { parseNavigationParams, type CrossModuleNavigationParams } from '../../routes/routeTable'

type HeaderActionsContextValue = {
  slot: HTMLElement | null
  hasProvider: boolean
}

const HeaderActionsContext = createContext<HeaderActionsContextValue>({
  slot: null,
  hasProvider: false,
})

const PageActiveContext = createContext(true)
const RouteParamsContext = createContext<CrossModuleNavigationParams | null>(null)

export function HeaderActionsProvider({
  slot,
  children,
}: {
  slot: HTMLElement | null
  children: ReactNode
}) {
  return (
    <HeaderActionsContext.Provider value={{ slot, hasProvider: true }}>
      {children}
    </HeaderActionsContext.Provider>
  )
}

export function PageActiveProvider({
  active,
  children,
}: {
  active: boolean
  children: ReactNode
}) {
  return (
    <PageActiveContext.Provider value={active}>
      {children}
    </PageActiveContext.Provider>
  )
}

export function usePageActive(): boolean {
  return useContext(PageActiveContext)
}

export function RouteParamsProvider({
  params,
  children,
}: {
  params: CrossModuleNavigationParams
  children: ReactNode
}) {
  return (
    <RouteParamsContext.Provider value={params}>
      {children}
    </RouteParamsContext.Provider>
  )
}

export function useActiveRouteParams(): CrossModuleNavigationParams {
  const provided = useContext(RouteParamsContext)
  if (provided !== null) return provided
  if (typeof window !== 'undefined') {
    return parseNavigationParams(window.location.search)
  }
  return {}
}

export function HeaderActions({
  children,
  active = true,
}: {
  children: ReactNode
  active?: boolean
}) {
  const pageActive = useContext(PageActiveContext)
  const { slot, hasProvider } = useContext(HeaderActionsContext)

  if (!active || !pageActive) return null
  if (hasProvider) {
    return slot ? createPortal(children, slot) : null
  }

  return (
    <div data-slot="header-actions" className="flex flex-wrap items-center justify-end gap-2">
      {children}
    </div>
  )
}
