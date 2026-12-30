import { Component, Suspense, lazy, useEffect, useState, type ReactNode } from 'react'
import { installInputModalityTracker } from './inputModality'
import { LocalDataBootstrap, LocalDataProvider } from './LocalData'
import { navigateInDocument, openSettingsRoute, type SettingsDeepLinkItem } from '../routes/navigation'
import { useRouteHistory } from '../routes/historyStack'
import { useHostRoute } from '../hooks/useHostRoute'
import { RouteReady } from '../routes/RouteReady'
import { ROUTES, resolveRouteLayout, type CrossModuleNavigationParams } from '../routes/routeTable'
import { AppLayout } from '../components/layout/AppLayout'
import { PageActiveProvider, RouteParamsProvider } from '../components/layout/HeaderActionsContext'
import { LocalServiceBoundary } from '../components/layout/LocalServiceBoundary'
import { ThemeProvider } from '../components/layout/ThemeProvider'
import { Toaster } from '../components/ui/sonner'
import ProductionMessagePage from '../features/production-message/ProductionMessagePage'

const AutomationPage = lazy(() => import('../features/daily-report/AutomationPage').then(m => ({ default: m.AutomationPage })))
const DailyWeldPage = lazy(() => import('../features/daily-weld/DailyWeldPage').then(m => ({ default: m.DailyWeldPage })))
const DatabaseViewerPage = lazy(() => import('../features/database-viewer/DatabaseViewerPage').then(m => ({ default: m.DatabaseViewerPage })))
const GroupSubmissionPage = lazy(() => import('../features/group-submission/GroupSubmissionPage').then(m => ({ default: m.GroupSubmissionPage })))
const PlanPdfPage = lazy(() => import('../features/plan-pdf/PlanPdfPage').then(m => ({ default: m.PlanPdfPage })))
const ProductionMeetingPage = lazy(() => import('../features/production-meeting/ProductionMeetingPage').then(m => ({ default: m.ProductionMeetingPage })))
const ReportCenterPage = lazy(() => import('../features/report-center/ReportCenterPage').then(m => ({ default: m.ReportCenterPage })))
const SettingsPage = lazy(() => import('../features/settings/SettingsPage').then(m => ({ default: m.SettingsPage })))

class LoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    if (!this.state.failed) return this.props.children
    return <div className="route-load-status" role="alert">界面加载失败，请重新加载。<button className="secondary" onClick={() => window.location.reload()}>重新加载</button></div>
  }
}

const EMPTY_ROUTE_PARAMS: CrossModuleNavigationParams = {}

export function App() {
  const { route, loadId, taskType, search, params } = useHostRoute()
  const { canGoBack, canGoForward, goBack, goForward } = useRouteHistory(search)
  const pageKey = `${route}:${taskType}`
  const [visited, setVisited] = useState([{ route, taskType, key: pageKey }])
  if (!visited.some(page => page.key === pageKey)) setVisited([...visited, { route, taskType, key: pageKey }])
  const pages = [{ route, taskType, key: pageKey }, ...visited.filter(page => page.key !== pageKey)]

  const goTo = (tag: string) => { navigateInDocument(tag) }
  const openSettings = () => { openSettingsRoute() }

  useEffect(() => installInputModalityTracker(), [])

  return <ThemeProvider><LocalDataProvider>
    <AppLayout
      route={route}
      taskType={taskType}
      layout={resolveRouteLayout(route, taskType)}
      navigate={goTo}
      openSettings={openSettings}
      canGoBack={canGoBack}
      canGoForward={canGoForward}
      onBack={goBack}
      onForward={goForward}
    >
      <LocalDataBootstrap enabled={taskType !== null} />{pages.map(page => {
        const active = page.key === pageKey
        const layout = resolveRouteLayout(page.route, page.taskType)
        const group = page.route === ROUTES.dailyReport && page.taskType === 'tencent_sheet_fill'
        const productionMessage = page.route === ROUTES.productionMessage
        return <div
        key={page.key}
        hidden={!active}
        style={active ? undefined : { display: 'none' }}
        className="min-w-0"
        data-shadcn-surface={layout === 'framed' ? '' : undefined}
        data-page-route={active ? page.route : undefined}
      >
        <PageActiveProvider active={active}>
          <RouteParamsProvider params={active ? params : EMPTY_ROUTE_PARAMS}>
            <LoadBoundary>
              {active && <RouteReady route={page.route} loadId={loadId} />}
              <Suspense fallback={<div className="p-6" aria-busy="true" />}>
                {page.route === ROUTES.settings
                  ? <LocalServiceBoundary><SettingsPage search={search} /></LocalServiceBoundary>
                  : productionMessage && page.taskType !== null
                    ? <LocalServiceBoundary>{ready => <ProductionMessagePage serviceReady={ready} />}</LocalServiceBoundary>
                    : <LocalServiceBoundary>
                      {page.taskType === null ? <p role="alert">任务分类无效，请从左侧重新选择业务分类。</p> : page.route === ROUTES.dailyWeld ? <DailyWeldPage openSettings={() => openSettingsRoute({ item: 'teable' })} /> : page.route === ROUTES.databaseViewer ? <DatabaseViewerPage openSettings={() => openSettingsRoute({ item: 'teable' })} /> : page.route === ROUTES.productionMeeting ? <ProductionMeetingPage /> : page.route === ROUTES.planPdf ? <PlanPdfPage /> : page.route === ROUTES.reportCenter ? <ReportCenterPage /> : group ? <GroupSubmissionPage openSettings={() => openSettingsRoute({ item: 'teable' })} /> : <AutomationPage taskType={page.taskType} openSettings={(item?: SettingsDeepLinkItem) => openSettingsRoute({ item: item ?? (page.taskType === 'notion_fill' ? 'teable' : 'dingtalk') })} />}
                    </LocalServiceBoundary>}
              </Suspense>
            </LoadBoundary>
          </RouteParamsProvider>
        </PageActiveProvider>
      </div>})}
    </AppLayout>
    <Toaster position="bottom-right" containerAriaLabel="通知" />
  </LocalDataProvider></ThemeProvider>
}
