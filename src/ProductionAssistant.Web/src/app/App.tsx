import { Component, useCallback, useState, type ReactNode } from 'react'
import { LocalDataBootstrap, LocalDataProvider } from './LocalData'
import { navigateInDocument } from '../routes/navigation'
import { useRouteHistory } from '../routes/historyStack'
import { useHostRoute } from '../hooks/useHostRoute'
import { RouteReady } from '../routes/RouteReady'
import { ROUTES, resolveRouteLayout } from '../routes/routeTable'
import { AppLayout } from '../components/layout/AppLayout'
import { PageActiveProvider } from '../components/layout/HeaderActionsContext'
import { LocalServiceBoundary } from '../components/layout/LocalServiceBoundary'
import { ThemeProvider } from '../components/layout/ThemeProvider'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '../components/ui/dialog'
import ProductionMessagePage from '../features/production-message/ProductionMessagePage'
import { AutomationPage } from '../features/daily-report/AutomationPage'
import { DailyWeldPage } from '../features/daily-weld/DailyWeldPage'
import { DatabaseViewerPage } from '../features/database-viewer/DatabaseViewerPage'
import { GroupSubmissionPage } from '../features/group-submission/GroupSubmissionPage'
import { PlanPdfPage } from '../features/plan-pdf/PlanPdfPage'
import { ProductionMeetingPage } from '../features/production-meeting/ProductionMeetingPage'
import { ReportCenterPage } from '../features/report-center/ReportCenterPage'
import SettingsModal from './SettingsModal'

class LoadBoundary extends Component<{ children: ReactNode; onClose?: () => void }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    if (!this.state.failed) return this.props.children
    const error = <div className="route-load-status" role="alert">界面加载失败，请重新加载。<button className="secondary" onClick={() => window.location.reload()}>重新加载</button>{this.props.onClose && <button className="secondary" onClick={this.props.onClose}>关闭</button>}</div>
    return this.props.onClose ? <Dialog open onOpenChange={open => { if (!open) this.props.onClose?.() }}><DialogContent closeLabel="关闭设置"><DialogTitle>设置</DialogTitle><DialogDescription>设置界面暂时无法加载。</DialogDescription>{error}</DialogContent></Dialog> : error
  }
}

export function App() {
  const { route, loadId, taskType } = useHostRoute()
  const { canGoBack, canGoForward, goBack, goForward } = useRouteHistory(window.location.search)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const pageKey = `${route}:${taskType}`
  const [visited, setVisited] = useState([{ route, taskType, key: pageKey }])
  if (!visited.some(page => page.key === pageKey)) setVisited([...visited, { route, taskType, key: pageKey }])
  const pages = [{ route, taskType, key: pageKey }, ...visited.filter(page => page.key !== pageKey)]


  const goTo = (tag: string) => { navigateInDocument(tag) }

  const closeSettings = useCallback(() => {
    setSettingsOpen(false)
    window.dispatchEvent(new Event('production-settings-updated'))
  }, [])

  return <ThemeProvider><LocalDataProvider>
    <AppLayout
      route={route}
      taskType={taskType}
      layout={resolveRouteLayout(route, taskType)}
      navigate={goTo}
      openSettings={() => setSettingsOpen(true)}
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
          <LoadBoundary>
            {active && <RouteReady route={page.route} loadId={loadId} />}
            {productionMessage && page.taskType !== null
              ? <LocalServiceBoundary>{ready => <ProductionMessagePage serviceReady={ready} />}</LocalServiceBoundary>
              : <LocalServiceBoundary>
                {page.taskType === null ? <p role="alert">任务分类无效，请从左侧重新选择业务分类。</p> : page.route === ROUTES.dailyWeld ? <DailyWeldPage openSettings={() => setSettingsOpen(true)} /> : page.route === ROUTES.databaseViewer ? <DatabaseViewerPage openSettings={() => setSettingsOpen(true)} /> : page.route === ROUTES.productionMeeting ? <ProductionMeetingPage /> : page.route === ROUTES.planPdf ? <PlanPdfPage /> : page.route === ROUTES.reportCenter ? <ReportCenterPage /> : group ? <GroupSubmissionPage openSettings={() => setSettingsOpen(true)} /> : <AutomationPage taskType={page.taskType} openSettings={() => setSettingsOpen(true)} />}
              </LocalServiceBoundary>}
          </LoadBoundary>
        </PageActiveProvider>
      </div>})}
    </AppLayout>
    {settingsOpen && <LoadBoundary onClose={closeSettings}><SettingsModal open onClose={closeSettings} /></LoadBoundary>}
  </LocalDataProvider></ThemeProvider>
}
