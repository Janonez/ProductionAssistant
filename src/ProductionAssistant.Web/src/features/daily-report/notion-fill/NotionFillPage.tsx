import { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, Calendar as CalendarIcon, Settings2 } from 'lucide-react';
import { zhCN } from 'date-fns/locale/zh-CN';
import { invoke } from '../../../bridge/index';
import { useLocalData, type LocalData } from '../../../app/LocalData';
import { useActiveRouteParams, usePageActive } from '../../../components/layout/HeaderActionsContext';
import { PageHeader, PageShell } from '../../../components/layout/PageShell';
import { cn } from '../../../components/layout/utils';
import { Alert, AlertDescription } from '../../../components/ui/alert';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { Calendar } from '../../../components/ui/calendar';
import { Card, CardContent } from '../../../components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../../components/ui/dialog';
import { Input } from '../../../components/ui/input';
import { Label } from '../../../components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '../../../components/ui/popover';
import { Separator } from '../../../components/ui/separator';
import { Spinner } from '../../../components/ui/spinner';
import { Switch } from '../../../components/ui/switch';
import { formatDate } from '../../../lib/calendar';
import type { DatabaseFillJobDetail, DatabaseFillRun, DatabaseFillRunNowResult, DatabaseFillSourceTestResult, DatabaseFillTestResult } from '../../../lib/types';
import { openSettingsRoute } from '../../../routes/navigation';
import type { CrossModuleNavigationParams } from '../../../routes/routeTable';
import { GlobalConnectionRefs } from '../../settings/GlobalConnectionRefs';

type Callbacks = { back: () => void; changed: () => unknown; openSettings?: () => void; readLocal?: LocalData['read']; navigationParams?: CrossModuleNavigationParams };

const yesterday = () => {
  const date = new Date();
  date.setDate(date.getDate() - 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const formatWeight = (value: number) => value.toLocaleString('zh-CN', { minimumFractionDigits: 3, maximumFractionDigits: 3 });

export function NotionFillPage({ id, ...callbacks }: Callbacks & { id: string }) {
  const local = useLocalData();
  const [job, setJob] = useState<DatabaseFillJobDetail>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let disposed = false;
    setLoading(true);
    setError('');
    local.read<DatabaseFillJobDetail>('notionFill.get', { id }).then(value => {
      if (!disposed) { setJob(value); setLoading(false); }
    }).catch(reason => {
      if (!disposed) { setError(String(reason?.message || reason)); setLoading(false); }
    });
    return () => { disposed = true; };
  }, [id, local]);

  if (loading) {
    return <PageShell data-shadcn-surface="">
      <PageHeader title="原材料自动入库" actions={<Button variant="ghost" size="sm" onClick={callbacks.back}><ArrowLeft className="size-4" />返回任务列表</Button>} />
      <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><Spinner className="size-4" />正在读取任务配置…</p>
    </PageShell>;
  }

  if (error || !job) {
    return <PageShell data-shadcn-surface="">
      <PageHeader title="原材料自动入库" actions={<Button variant="ghost" size="sm" onClick={callbacks.back}><ArrowLeft className="size-4" />返回任务列表</Button>} />
      <Alert variant="destructive" role="alert"><AlertDescription>{error || '任务读取失败'}</AlertDescription></Alert>
    </PageShell>;
  }

  return <NotionFillWorkbench initial={job} {...callbacks} readLocal={local.read} />;
}

export function NotionFillWorkbench({ initial, back, changed, openSettings, readLocal: injectedReadLocal, navigationParams }: Callbacks & { initial: DatabaseFillJobDetail }) {
  const readLocal: LocalData['read'] = injectedReadLocal ?? ((operation, payload) => invoke(operation, payload));
  const pageActive = usePageActive();
  const contextRouteParams = useActiveRouteParams();
  const routeParams = navigationParams ?? contextRouteParams;
  const lastConsumedNavRef = useRef('');
  const [job, setJob] = useState<DatabaseFillJobDetail>(() => ({ ...initial, runTime: initial.runTime || '00:00' }));
  const [selectedDate, setSelectedDate] = useState(yesterday);
  const [dateOpen, setDateOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sourceSummary, setSourceSummary] = useState<DatabaseFillSourceTestResult>();
  const [preview, setPreview] = useState<DatabaseFillTestResult>();
  const [stalePreview, setStalePreview] = useState(false);
  const [sourceEmptyTitle, setSourceEmptyTitle] = useState('选择日期，查看入库汇总');
  const [targetEmptyTitle, setTargetEmptyTitle] = useState('尚未生成预览');
  const [targetEmptyHint, setTargetEmptyHint] = useState('预览只读取数据，不会新增记录');
  const [targetStatus, setTargetStatus] = useState('');
  const [sourceError, setSourceError] = useState('');
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>({ text: '', error: false });

  const [runsOpen, setRunsOpen] = useState(false);
  const [runsLoaded, setRunsLoaded] = useState(false);
  const [runsLoading, setRunsLoading] = useState(false);
  const [runsError, setRunsError] = useState('');
  const [runs, setRuns] = useState<DatabaseFillRun[]>([]);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draftName, setDraftName] = useState(job.name);
  const [draftUrl, setDraftUrl] = useState(job.sourcePageUrl);
  const [draftUser, setDraftUser] = useState(job.username);
  const [draftPassword, setDraftPassword] = useState('');
  const [draftRunTime, setDraftRunTime] = useState(job.runTime || '00:00');
  const [draftEnabled, setDraftEnabled] = useState(job.isEnabled);
  const [settingsNote, setSettingsNote] = useState('修改名称或连接后，需重新预览并启用定时任务。');

  const disposedRef = useRef(false);
  const revisionRef = useRef(0);
  const runsRevisionRef = useRef(0);

  const taskNameId = useId();
  const urlId = useId();
  const userId = useId();
  const passId = useId();
  const runTimeId = useId();

  const sourceReady = Boolean(job.sourcePageUrl && job.username && job.passwordConfigured);

  function notifyChanged() {
    Promise.resolve(changed()).catch(() => undefined);
  }

  function clearPreview(text = '尚未生成预览') {
    revisionRef.current++;
    setPreview(undefined);
    setStalePreview(false);
    setSourceSummary(undefined);
    setSourceEmptyTitle('选择日期，查看入库汇总');
    setSourceError('');
    setTargetStatus('');
    setTargetEmptyTitle(text);
    setTargetEmptyHint('预览只读取数据，不会新增记录');
    setConfirmOpen(false);
  }

  function changeDate(value: string) {
    if (busy) return;
    setSelectedDate(value);
    clearPreview('待重新预览');
    setFeedback({ text: '', error: false });
  }

  async function loadRuns(refresh = false) {
    if (runsLoading || (runsLoaded && !refresh)) return;
    setRunsLoading(true);
    setRunsError('');
    const version = ++runsRevisionRef.current;
    try {
      const result = await readLocal<{ runs: DatabaseFillRun[] }>('notionFill.runs', { id: job.id }, refresh);
      if (!disposedRef.current && version === runsRevisionRef.current) {
        setRuns(result.runs);
        setRunsLoaded(true);
      }
    } catch (error) {
      if (!disposedRef.current && version === runsRevisionRef.current) {
        setRunsError(`运行记录读取失败：${errorText(error)}；重新展开可重试。`);
      }
    } finally {
      if (!disposedRef.current && version === runsRevisionRef.current) setRunsLoading(false);
    }
  }

  async function read(sourceOnly: boolean) {
    if (busy || !selectedDate) return;
    const previousPreview = preview;
    setBusy(true);
    setPreview(undefined);
    if (!previousPreview) {
      setSourceEmptyTitle('正在读取…');
      setTargetEmptyTitle('正在检查…');
    }
    setSourceError('');
    setFeedback({ text: '', error: false });
    const version = revisionRef.current;
    try {
      const result = await invoke<DatabaseFillTestResult>(sourceOnly ? 'notionFill.testSource' : 'notionFill.test', { id: job.id, businessDate: selectedDate }, 120000);
      if (disposedRef.current || version !== revisionRef.current) return;
      if (!result.succeeded) throw new Error(result.message || '读取失败');
      setSourceSummary(result);
      if (sourceOnly) {
        setTargetEmptyTitle('尚未检查数据库');
        setTargetEmptyHint('点击“生成预览”完成读取与查重');
      } else {
        setJob(current => ({ ...current, validated: true }));
        setPreview(result);
        setStalePreview(false);
        setTargetStatus(result.targetRecordExists ? '该日期已有记录，无需新增。' : '可新增 1 条入库记录。');
      }
      notifyChanged();
    } catch (error) {
      if (disposedRef.current || version !== revisionRef.current) return;
      if (!previousPreview) clearPreview('本次预览未完成');
      else {
        setPreview(previousPreview);
        setStalePreview(true);
        setTargetStatus('更新失败，保留上次结果，请重新预览。');
      }
      setSourceError(errorText(error));
    } finally {
      if (!disposedRef.current) {
        setBusy(false);
        void loadRuns(true);
      }
    }
  }

  async function runNow() {
    if (busy || !preview) return;
    const date = preview.businessDate;
    setConfirmOpen(false);
    setBusy(true);
    setFeedback({ text: '', error: false });
    try {
      const result = await invoke<DatabaseFillRunNowResult>('notionFill.runNow', { id: job.id, businessDate: date }, 120000);
      if (disposedRef.current) return;
      if (!result.succeeded) throw new Error(result.message || '执行失败');
      // Execution re-reads source data. Preview weights are not the values actually written.
      setPreview(current => current ? { ...current, targetRecordExists: true } : current);
      setTargetStatus(result.message);
      setFeedback({ text: result.created ? '数据库写入成功。' : '该日期已有记录，本次已跳过。', error: false });
      notifyChanged();
    } catch (error) {
      if (!disposedRef.current) {
        clearPreview('执行未完成，请重新预览');
        setFeedback({ text: errorText(error), error: true });
      }
    } finally {
      if (!disposedRef.current) {
        setBusy(false);
        void loadRuns(true);
      }
    }
  }

  function configChanged() {
    return draftName.trim() !== job.name
      || draftUrl.trim().replace(/\/+$/, '') !== job.sourcePageUrl
      || draftUser.trim() !== job.username
      || Boolean(draftPassword);
  }

  async function saveSettings(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    const name = draftName.trim();
    const username = draftUser.trim();
    if (!name || !username) { setSettingsNote('任务名称和用户名不能为空。'); return; }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(draftRunTime)) { setSettingsNote('请选择有效的执行时间。'); return; }
    const connectionChanged = configChanged();
    const needsSave = connectionChanged || draftRunTime !== job.runTime;
    const desiredEnabled = connectionChanged ? false : draftEnabled;
    let saved = false;
    setBusy(true);
    try {
      if (needsSave) {
        const sourcePageUrl = draftUrl.trim().replace(/\/+$/, '');
        await invoke('notionFill.save', { id: job.id, name, sourcePageUrl, username, password: draftPassword, runTime: draftRunTime });
        if (disposedRef.current) return;
        saved = true;
        setDraftPassword('');
        if (connectionChanged) clearPreview('配置已修改，请重新预览');
      }
      if (desiredEnabled !== job.isEnabled) {
        const result = await invoke<{ enabled: boolean; message?: string }>('automation.setEnabled', { id: job.id, taskType: 'notion_fill', enabled: desiredEnabled });
        if (disposedRef.current) return;
        if (result.enabled !== desiredEnabled) throw new Error(result.message || '定时任务状态未更新');
        saved = true;
      }
      const fresh = await readLocal<DatabaseFillJobDetail>('notionFill.get', { id: job.id }, true);
      if (disposedRef.current) return;
      setJob({ ...fresh, runTime: fresh.runTime || '00:00' });
      setDraftEnabled(fresh.isEnabled);
      setSettingsOpen(false);
      setFeedback({ text: connectionChanged ? '配置已保存，请重新预览后启用。' : '任务设置已保存。', error: false });
    } catch (error) {
      if (!disposedRef.current) setSettingsNote(`${saved ? '设置已更新，但后续操作失败：' : ''}${errorText(error)}`);
    } finally {
      if (!disposedRef.current) {
        setBusy(false);
        if (saved) notifyChanged();
      }
    }
  }

  useEffect(() => {
    disposedRef.current = false;
    if (!sourceReady) setFeedback({ text: '请先在任务设置中补全 93 系统连接配置。', error: false });
    else if (!job.notionConfigured) setFeedback({ text: '数据库连接尚未配置，请从任务设置打开系统设置；仍可仅测试 93 读取。', error: false });

    const onUpdated = () => {
      if (busy || disposedRef.current) return;
      const version = revisionRef.current;
      readLocal<DatabaseFillJobDetail>('notionFill.get', { id: job.id }).then(fresh => {
        if (disposedRef.current || busy || version !== revisionRef.current) return;
        setJob({ ...fresh, runTime: fresh.runTime || '00:00' });
        clearPreview('系统设置已更新，请重新预览');
        setFeedback({
          text: fresh.notionConfigured ? '系统设置已更新，点击“生成预览”读取数据。' : '数据库连接尚未配置，仍可仅测试 93 读取。',
          error: false,
        });
      }).catch(error => {
        if (!disposedRef.current) setFeedback({ text: errorText(error), error: true });
      });
    };
    window.addEventListener('production-settings-updated', onUpdated);
    return () => {
      disposedRef.current = true;
      revisionRef.current++;
      runsRevisionRef.current++;
      window.removeEventListener('production-settings-updated', onUpdated);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!pageActive || !routeParams.date || busy) return;
    const navKey = routeParams.navToken || routeParams.date;
    if (lastConsumedNavRef.current === navKey) return;
    lastConsumedNavRef.current = navKey;
    if (selectedDate !== routeParams.date) {
      setSelectedDate(routeParams.date);
      clearPreview('待重新预览');
    }
    setFeedback({
      text: `已定位至 ${routeParams.date}${routeParams.metric ? `（${routeParams.metric}）` : ''}，点击“生成预览”检查入库记录。`,
      error: false,
    });
  }, [pageActive, routeParams.date, routeParams.metric, routeParams.navToken, busy, selectedDate]);

  const statusText = job.isEnabled ? (job.schedulerInstalled ? '已启用' : '计划异常') : '未启用';
  const scheduleHint = !job.schedulingAvailable
    ? '当前运行环境不支持定时启停，预览与手动执行仍可使用。'
    : configChanged()
      ? '配置已修改：保存后需重新预览，再启用。'
      : job.isEnabled && !job.schedulerInstalled
        ? job.schedulerMessage
        : job.validated
          ? '只读预览已通过，可以启用定时入库。'
          : '完成一次“生成预览”后可启用。';

  const parsedDate = selectedDate ? new Date(`${selectedDate}T12:00:00`) : undefined;
  const selectedDateObj = parsedDate && formatDate(parsedDate) === selectedDate ? parsedDate : undefined;

  return <PageShell data-shadcn-surface="">
    <PageHeader
      title={job.name}
      actions={<>
        <Button variant="ghost" size="sm" disabled={busy} aria-label="返回任务列表" onClick={back}>
          <ArrowLeft className="size-4" />返回任务列表
        </Button>
        <Badge
          variant="outline"
          className={cn(
            'font-normal',
            job.isEnabled && job.schedulerInstalled
              ? 'border-emerald-500/25 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
              : job.isEnabled
                ? 'border-destructive/25 bg-destructive/12 text-destructive'
                : '',
          )}
        >
          {statusText}
        </Badge>
        <Button
          variant="outline"
          size="icon"
          aria-label="任务设置"
          title="任务设置"
          disabled={busy}
          onClick={() => {
            setDraftName(job.name);
            setDraftUrl(job.sourcePageUrl);
            setDraftUser(job.username);
            setDraftPassword('');
            setDraftRunTime(job.runTime || '00:00');
            setDraftEnabled(job.isEnabled);
            setSettingsNote('修改名称或连接后，需重新预览并启用定时任务。');
            setSettingsOpen(true);
          }}
        >
          <Settings2 className="size-4" />
        </Button>
      </>}
    />

    {feedback.text && (
      <Alert variant={feedback.error ? 'destructive' : 'default'} role={feedback.error ? 'alert' : 'status'}>
        <AlertDescription>{feedback.text}</AlertDescription>
      </Alert>
    )}

    <Card className="@container/fill gap-0 overflow-hidden border-border/80 py-0 shadow-xs">
      <CardContent className="grid min-w-0 px-0 @min-[820px]/fill:grid-cols-[minmax(0,3fr)_auto_minmax(0,2fr)]">
        <section className="flex min-w-0 flex-col gap-5 p-6">
          <div className="border-b border-border/80 pb-3">
            <h2 className="text-[15px] font-semibold leading-snug">入库数据</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">业务日期</span>
            <Popover open={dateOpen} onOpenChange={setDateOpen}>
              <PopoverTrigger asChild>
                <Button type="button" variant="outline" size="sm" disabled={busy} aria-label="业务日期" className="date-picker-trigger justify-between gap-2 font-normal tabular-nums">
                  <span>{selectedDate.replaceAll('-', '/')}</span>
                  <CalendarIcon className="size-3.5 text-muted-foreground" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start" aria-label="选择业务日期">
                <Calendar
                  mode="single"
                  required
                  selected={selectedDateObj}
                  defaultMonth={selectedDateObj}
                  autoFocus
                  locale={zhCN}
                  disabled={busy}
                  labels={{ labelDayButton: d => formatDate(d), labelNext: () => '下一月', labelPrevious: () => '上一月' }}
                  onSelect={next => { if (next) { changeDate(formatDate(next)); setDateOpen(false); } }}
                />
              </PopoverContent>
            </Popover>
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => changeDate(yesterday())}>昨天</Button>
            <Button size="sm" disabled={busy || !sourceReady || !job.notionConfigured} onClick={() => void read(false)}>
              {busy && <Spinner className="size-3.5" />}
              {busy ? '处理中…' : '生成预览'}
            </Button>
          </div>

          {sourceSummary ? (
            <dl className="divide-y divide-border/80 border-y border-border/80 tabular-nums">
              <div className="flex items-center justify-between py-3">
                <dt className="text-sm text-muted-foreground">板材</dt>
                <dd className="text-lg font-semibold">{formatWeight(sourceSummary.plateWeight)} <small className="text-xs font-normal text-muted-foreground">吨</small></dd>
              </div>
              <div className="flex items-center justify-between py-3">
                <dt className="text-sm text-muted-foreground">型材</dt>
                <dd className="text-lg font-semibold">{formatWeight(sourceSummary.sectionWeight)} <small className="text-xs font-normal text-muted-foreground">吨</small></dd>
              </div>
              <div className="flex items-center justify-between py-3">
                <dt className="text-sm font-medium">合计</dt>
                <dd className="text-base font-semibold">{formatWeight(sourceSummary.totalWeight)} <small className="text-xs font-normal text-muted-foreground">吨</small></dd>
              </div>
            </dl>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-center">
              <strong className="text-sm font-medium">{sourceEmptyTitle}</strong>
              <span className="text-xs text-muted-foreground">手动读取板材、型材重量，同时检查数据库中是否已有记录</span>
            </div>
          )}

          {sourceError && <Alert variant="destructive" role="alert"><AlertDescription>{sourceError}</AlertDescription></Alert>}
        </section>

        <Separator className="@min-[820px]/fill:hidden" />
        <Separator orientation="vertical" className="hidden self-stretch @min-[820px]/fill:block" />

        <section className="flex min-w-0 flex-col gap-4 p-6">
          <div className="flex items-center justify-between gap-2 border-b border-border/80 pb-3">
            <h2 className="text-[15px] font-semibold leading-snug">写入预览</h2>
            <Badge variant="secondary" className="font-normal">数据库</Badge>
          </div>
          <span className="text-xs text-muted-foreground">{job.targetDataSourceName}</span>
          {preview ? (
            <dl className="divide-y divide-border/80 border-y border-border/80 text-sm tabular-nums">
              <div className="flex justify-between py-2.5"><dt className="text-muted-foreground">业务</dt><dd className="font-medium">{preview.businessDate} 入库</dd></div>
              <div className="flex justify-between py-2.5"><dt className="text-muted-foreground">日期</dt><dd className="font-medium">{preview.businessDate}</dd></div>
              <div className="flex justify-between py-2.5"><dt className="text-muted-foreground">板材</dt><dd className="font-medium">{formatWeight(preview.plateWeight)} 吨</dd></div>
              <div className="flex justify-between py-2.5"><dt className="text-muted-foreground">型材</dt><dd className="font-medium">{formatWeight(preview.sectionWeight)} 吨</dd></div>
            </dl>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-center">
              <strong className="text-sm font-medium">{targetEmptyTitle}</strong>
              <span className="text-xs text-muted-foreground">{targetEmptyHint}</span>
            </div>
          )}
          {targetStatus && <Alert role="status"><AlertDescription>{targetStatus}</AlertDescription></Alert>}
        </section>
      </CardContent>
    </Card>

    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="outline" disabled={busy || !sourceReady} onClick={() => void read(true)}>仅测试 93 读取</Button>
      <Button disabled={busy || !preview || stalePreview} onClick={() => setConfirmOpen(true)}>
        {preview?.targetRecordExists ? '验证查重' : '执行本日期'}
      </Button>
    </div>

    <details
      className="rounded-xl border border-border/80 bg-card px-5 py-3 shadow-xs"
      open={runsOpen}
      onToggle={event => {
        const nextOpen = (event.currentTarget as HTMLDetailsElement).open;
        setRunsOpen(nextOpen);
        if (nextOpen) void loadRuns();
      }}
    >
      <summary className="cursor-pointer text-sm font-medium tabular-nums">
        运行记录 {runs.length ? <small className="ml-1 text-muted-foreground">· {runs.length}</small> : null}
      </summary>
      <div className="mt-3 divide-y divide-border/80 text-xs tabular-nums">
        {runsLoading && <p className="flex items-center gap-2 py-2 text-muted-foreground"><Spinner className="size-3.5" />正在读取运行记录…</p>}
        {runsError && <p className="py-2 text-destructive">{runsError}</p>}
        {!runsLoading && !runsError && !runs.length && <p className="py-2 text-muted-foreground">暂无运行记录</p>}
        {runs.map((run, index) => (
          <div key={run.id || index} className="grid grid-cols-[84px_1fr_auto] gap-3 py-2.5">
            <span className="text-muted-foreground">
              {({ 'source-test': '93 测试', test: '只读预览', manual: '手动执行', automatic: '自动执行' } as Record<string, string>)[run.source] || run.source}
            </span>
            <div>
              <div className={cn(run.status === 'failed' && 'text-destructive')}>
                {run.error || run.message || (run.status === 'created' ? '已新增' : run.status === 'failed' ? '执行失败' : '已检查')}
              </div>
              <p className="text-muted-foreground">
                {run.status === 'failed' ? run.businessDate : `${run.businessDate} · 板材 ${formatWeight(run.plateWeight)} 吨 · 型材 ${formatWeight(run.sectionWeight)} 吨`}
              </p>
            </div>
            <small className="text-muted-foreground">{run.time}</small>
          </div>
        ))}
      </div>
    </details>

    <Dialog open={settingsOpen} onOpenChange={open => { if (!busy) { setSettingsOpen(open); if (!open) setDraftPassword(''); } }}>
      <DialogContent aria-modal="true" closeLabel="关闭任务设置" showCloseButton={!busy} className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>任务设置</DialogTitle>
          <DialogDescription>维护 93 系统连接与每日定时入库规则。</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={event => void saveSettings(event)} className="space-y-4">
          <div className="grid gap-2">
            <Label htmlFor={taskNameId}>任务名称</Label>
            <Input id={taskNameId} required maxLength={80} disabled={busy} value={draftName} onChange={e => { setDraftName(e.target.value); if (configChanged()) setDraftEnabled(false); }} />
          </div>
          <Separator />
          <div className="space-y-3">
            <h3 className="text-sm font-medium">93 系统连接</h3>
            <div className="grid gap-2">
              <Label htmlFor={urlId}>材料入库业务页面</Label>
              <Input id={urlId} type="url" required disabled={busy} value={draftUrl} placeholder="http://服务器/业务页面" onChange={e => { setDraftUrl(e.target.value); if (configChanged()) setDraftEnabled(false); }} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor={userId}>用户名</Label>
                <Input id={userId} required autoComplete="off" disabled={busy} value={draftUser} onChange={e => { setDraftUser(e.target.value); if (configChanged()) setDraftEnabled(false); }} />
              </div>
              <div className="grid gap-2">
                <Label htmlFor={passId}>密码</Label>
                <Input
                  id={passId}
                  type="password"
                  required={!job.passwordConfigured}
                  autoComplete="new-password"
                  disabled={busy}
                  value={draftPassword}
                  placeholder={job.passwordConfigured ? '已保存；留空不修改' : '请输入 93 系统密码'}
                  onChange={e => { setDraftPassword(e.target.value); if (configChanged()) setDraftEnabled(false); }}
                />
              </div>
            </div>
          </div>
          <Separator />
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h3 className="text-sm font-medium">定时入库</h3>
                <p className="text-xs text-muted-foreground">填报前一天</p>
              </div>
              <Switch
                aria-label="定时入库"
                checked={draftEnabled}
                disabled={busy || !job.schedulingAvailable}
                onCheckedChange={next => {
                  if (!job.schedulingAvailable) return;
                  if (next && (!job.validated || configChanged())) {
                    setSettingsNote('请先保存配置并完成“生成预览”，再启用定时入库。');
                    return;
                  }
                  setDraftEnabled(next);
                }}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor={runTimeId}>每天执行时间</Label>
              <Input id={runTimeId} type="time" step="60" required disabled={busy} className="tabular-nums" value={draftRunTime} onChange={e => setDraftRunTime(e.target.value)} />
            </div>
            <p className="text-xs text-muted-foreground">{scheduleHint}</p>
            <p className="text-xs text-muted-foreground">请与稳定版或同类定时任务错开 15 分钟以上，避免同时间并发写入。</p>
          </div>
          <Separator />
          <div className="space-y-1 text-xs text-muted-foreground">
            <h3 className="text-sm font-medium text-foreground">固定写入目标</h3>
            <p>{job.targetDataSourceName} · 业务、日期、板材、型材</p>
            <p>数据库连接与数据目录在系统设置中维护。</p>
            {openSettings && <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => { setSettingsOpen(false); openSettings(); }}>打开系统设置</Button>}
          </div>
          <Alert><AlertDescription>{settingsNote}</AlertDescription></Alert>
          <GlobalConnectionRefs
            connectionIds={['teable']}
            onOpenSettings={item => {
              setSettingsOpen(false);
              openSettingsRoute({ item });
            }}
          />
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setSettingsOpen(false)}>取消</Button>
            <Button type="submit" disabled={busy}>保存设置</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

    <Dialog open={confirmOpen} onOpenChange={open => { if (!busy) setConfirmOpen(open); }}>
      <DialogContent aria-modal="true" closeLabel="关闭确认" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{preview?.targetRecordExists ? '验证查重' : '执行本日期'}</DialogTitle>
          <DialogDescription className="tabular-nums">
            {preview?.targetRecordExists
              ? `${preview.businessDate} 已有记录，本次执行应跳过。`
              : preview
                ? `将向“${job.targetDataSourceName}”新增 ${preview.businessDate} 的记录：板材 ${formatWeight(preview.plateWeight)} 吨，型材 ${formatWeight(preview.sectionWeight)} 吨。`
                : ''}
          </DialogDescription>
        </DialogHeader>
        <Alert><AlertDescription>执行时会重新读取并查重，以当时的数据为准；已有记录则跳过。</AlertDescription></Alert>
        <DialogFooter>
          <Button variant="outline" onClick={() => setConfirmOpen(false)}>取消</Button>
          <Button onClick={() => void runNow()}>确认执行</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </PageShell>;
}
