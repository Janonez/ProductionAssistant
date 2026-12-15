import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { useLocalData } from '../../app/LocalData'
import { PageShell } from '../../components/layout/PageShell'
import { cn } from '../../components/layout/utils'
import { Button } from '../../components/ui/button'
import { Alert, AlertDescription } from '../../components/ui/alert'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../../components/ui/tabs'
import { SubmissionWorkbench } from './SubmissionWorkbench'
import { SubmissionSettings } from './SubmissionSettings'
import { SubmissionHistory } from './SubmissionHistory'
import type { SubmissionJob } from './types'

export function GroupSubmissionPage({ openSettings }: { openSettings?: () => void } = {}) {
  const local = useLocalData()
  const [cachedList] = useState(() => local.peek<{ tasks: { id: string; name: string; taskType: string }[] }>('automation.list'))
  const cachedDocuments = cachedList?.tasks?.filter(task => task.taskType === 'tencent_sheet_fill')
  const [tab, setTab] = useState('submission')
  const [settingsOpened, setSettingsOpened] = useState(false)
  const [historyOpened, setHistoryOpened] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyRefreshNonce, setHistoryRefreshNonce] = useState(0)
  const [documents, setDocuments] = useState<{ id: string; name: string }[]>(cachedDocuments ?? [])
  const [selectedId, setSelectedId] = useState<string | undefined>(cachedDocuments ? cachedDocuments[0]?.id ?? '' : undefined)
  const [job, setJob] = useState<SubmissionJob | undefined>(() => selectedId ? local.peek<SubmissionJob>('tencentSheet.get', { id: selectedId }) : undefined), [loadingJob, setLoadingJob] = useState(false)
  const [listError, setListError] = useState(''), [jobError, setJobError] = useState('')
  const [listReload, setListReload] = useState(0), [jobReload, setJobReload] = useState(0)
  void documents
  useEffect(() => {
    let active = true
    setListError('')
    local.read<{ tasks: { id: string; name: string; taskType: string }[] }>('automation.list', undefined, listReload > 0).then(result => {
      if (!Array.isArray(result.tasks)) throw new Error('文档连接列表响应无效。')
      if (!active) return
      const values = result.tasks.filter(task => task.taskType === 'tencent_sheet_fill')
      setDocuments(values); setSelectedId(values[0]?.id ?? '')
    }).catch(failure => { if (active) setListError(failure instanceof Error ? failure.message : String(failure)) })
    return () => { active = false }
  }, [listReload])
  useEffect(() => {
    let active = true
    setJob(current => current?.id === selectedId ? current : undefined); setJobError('')
    if (!selectedId) { setLoadingJob(false); return }
    setLoadingJob(!local.peek('tencentSheet.get', { id: selectedId }))
    local.read<SubmissionJob>('tencentSheet.get', { id: selectedId }, jobReload > 0).then(value => {
      if (!active) return
      if (value?.id !== selectedId || typeof value.config?.documentUrl !== 'string') throw new Error('文档配置响应无效，请重新读取。')
      setJob(value)
      setDocuments(current => current.some(document => document.id === value.id) ? current : [...current, { id: value.id, name: value.name ?? '文档连接' }])
    }).catch(failure => { if (active) setJobError(failure instanceof Error ? failure.message : String(failure)) })
      .finally(() => { if (active) setLoadingJob(false) })
    return () => { active = false }
  }, [selectedId, jobReload])
  const ready = selectedId !== undefined && !listError && !loadingJob && !jobError && (!selectedId || job?.id === selectedId)
  const listReady = selectedId !== undefined && !listError
  const configurationError = listError
    ? <Alert variant="destructive"><AlertDescription>{listError}<Button variant="outline" onClick={() => setListReload(value => value + 1)}>重新读取连接列表</Button></AlertDescription></Alert>
    : jobError ? <Alert variant="destructive"><AlertDescription>{jobError}<Button variant="outline" onClick={() => setJobReload(value => value + 1)}>重新读取文档配置</Button></AlertDescription></Alert> : undefined
  return <PageShell data-shadcn-surface="" containerClassName="pa-settings-container space-y-0">
    <section aria-label="集团填报工作台" className="min-w-0 space-y-5">
      <div className="flex items-center justify-between gap-3">
        <h1 className="pa-settings-page-title mb-0 text-foreground">集团填报</h1>
        {tab === 'history' && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8"
            aria-label="刷新记录"
            title="刷新记录"
            disabled={!selectedId || historyLoading}
            onClick={() => setHistoryRefreshNonce(n => n + 1)}
          >
            <RefreshCw className={cn('size-4', historyLoading && 'animate-spin motion-reduce:animate-none')} aria-hidden="true" />
          </Button>
        )}
      </div>
      <Tabs value={tab} onValueChange={value => { if (value === 'settings') setSettingsOpened(true); if (value === 'history') setHistoryOpened(true); setTab(value) }} className="gap-5">
        <TabsList aria-label="集团填报">
          <TabsTrigger value="submission">概览</TabsTrigger>
          <TabsTrigger value="history">记录</TabsTrigger>
          <TabsTrigger value="settings">配置</TabsTrigger>
        </TabsList>
        <TabsContent value="submission" forceMount hidden={tab !== 'submission'}>
          <SubmissionWorkbench key={job?.id ?? 'new'} businessDate={job?.businessDate} connected={ready && !!job} loading={!ready && !configurationError} error={configurationError} configure={() => { setSettingsOpened(true); setTab('settings') }} />
        </TabsContent>
        <TabsContent value="history" forceMount hidden={tab !== 'history'}>
          {listError ? configurationError : listReady && historyOpened && (
            <SubmissionHistory
              key={selectedId || 'new'}
              id={selectedId || undefined}
              refreshNonce={historyRefreshNonce}
              onLoadingChange={setHistoryLoading}
            />
          )}
        </TabsContent>
        <TabsContent value="settings" forceMount hidden={tab !== 'settings'}>
          {settingsOpened && (
            <SubmissionSettings
              configurationLoading={!ready && !job}
              configurationError={configurationError}
              job={job}
              onSaved={value => { local.set('tencentSheet.get', value, { id: value.id }); setJob(value) }}
              onCreated={setSelectedId}
              openSettings={openSettings}
            />
          )}
        </TabsContent>
      </Tabs>
    </section>
  </PageShell>
}
