import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowLeft, CalendarIcon, Settings2 } from 'lucide-react';
import { zhCN } from 'date-fns/locale/zh-CN';
import { invoke } from '../../bridge/index';
import { useLocalData, type LocalData } from '../../app/LocalData';
import { PageHeader, PageShell } from '../../components/layout/PageShell';
import { cn } from '../../components/layout/utils';
import { Alert, AlertDescription } from '../../components/ui/alert';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Calendar } from '../../components/ui/calendar';
import { Card, CardContent } from '../../components/ui/card';
import { Checkbox } from '../../components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select';
import { Separator } from '../../components/ui/separator';
import { Spinner } from '../../components/ui/spinner';
import { formatDate } from '../../lib/calendar';
import type { DailyField, DailyJobDetail, DailyRun } from '../../lib/types';
import { openSettingsRoute, type SettingsDeepLinkItem } from '../../routes/navigation';
import { GlobalConnectionRefs } from '../settings/GlobalConnectionRefs';
import { SettingsDeepLinkHint } from '../settings/SettingsDeepLinkHint';
import { getDailyMetrics } from './dailyFieldCache';
import { mountStoredDocument, mountTemplate, snapshotEditor, timeScopes, type TokenChoice } from './messageTemplateAdapter';

type Job = DailyJobDetail & { metricSourceIds?: string[] };

const DATE_CHOICES: TokenChoice[] = [
  ['year', '业务年份', '年'],
  ['month', '业务月份', '月'],
  ['day', '业务日', '日'],
  ['date', '完整业务日期', '完整日期'],
].map(([key, label, words]) => ({
  key: `system.${key}`,
  metric: 'date',
  scope: key,
  label,
  keywords: `业务日期 ${words}`,
}));

const SCOPE_OPTIONS_BY_GRANULARITY = [
  { value: 'day', label: '日（业务日当天）' },
  { value: 'mtd', label: '月累计（月初至业务日）' },
  { value: 'ytd', label: '年累计（年初至业务日）' },
  { value: 'fullyear', label: '全年' },
];

const YEAR_OPTIONS = [
  { value: '0', label: '今年' },
  { value: '-1', label: '去年' },
  { value: '-2', label: '前年' },
];

function todayIso() {
  const day = new Date();
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
}

export function createMessageRuntime(job: Job, callbacks: { back: () => void; changed: () => unknown; openSettings?: (item?: SettingsDeepLinkItem) => void; readLocal?: LocalData['read'] }) {
  let disposed = false;
  let sending = false;
  let serial: Promise<unknown> = Promise.resolve();
  let revision = 0;
  const readLocal: LocalData['read'] = callbacks.readLocal ?? ((operation, payload) => invoke(operation, payload));
  let lastResult: { succeeded: boolean; text: string; message: string; fieldValues?: Record<string, string>; errors: { placeholder: string; message: string }[] } | undefined;
  const definitions: TokenChoice[] = job.fields.map(field => ({
    key: field.placeholder,
    label: field.label.replace(' · ', ''),
    metric: `${field.databaseId || field.binding?.dataSourceId}:${field.businessId || field.binding?.businessMetricId}`,
    scope: timeScopes.find(s => JSON.stringify(s.spec) === JSON.stringify(field.dateRangeSpec))?.key || 'legacy',
    keywords: field.label,
    field,
  }));
  const metrics: Array<[string, string, string, number]> = [];
  let activeSources = job.metricSourceIds?.length
    ? job.metricSourceIds
    : [...new Set(job.fields.map(f => f.databaseId || f.binding?.dataSourceId).filter(Boolean))] as string[];
  const byField = new Map(job.fields.map(f => [f.placeholder, f]));
  const materialized = new Map<string, Promise<TokenChoice>>();
  const id = job.id;

  async function saveSnapshot(snapshot: ReturnType<typeof snapshotEditor>) {
    if (snapshot.text === job.draftTemplate && snapshot.document === job.draftTemplateDocument) return;
    await invoke('daily.saveTemplate', { id, ...snapshot });
    if (disposed) return;
    job.draftTemplate = snapshot.text;
    job.draftTemplateDocument = snapshot.document;
    callbacks.changed();
  }

  async function loadMetrics() {
    const results = await Promise.allSettled(activeSources.map(async sourceId => ({ sourceId, metrics: (await getDailyMetrics(id, sourceId)).metrics })));
    if (disposed) return { error: '' };
    definitions.splice(0, definitions.length, ...definitions.filter(d => d.field));
    metrics.length = 0;
    for (const result of results) {
      if (result.status !== 'fulfilled') continue;
      for (const metric of result.value.metrics) {
        const key = `${result.value.sourceId}:${metric.id}`;
        metrics.push([key, metric.name, metric.name, 0]);
        const scopes = metric.granularity === 'monthly' ? [{ key: 'month', label: '本月' }] : timeScopes;
        for (const scope of scopes) {
          definitions.push({
            key: `${key}:${scope.key}`,
            metric: key,
            scope: scope.key,
            label: metric.granularity === 'monthly' ? metric.name : scope.label + metric.name,
            keywords: `${metric.name} ${scope.label} ${job.sources.find(source => source.id === result.value.sourceId)?.name || ''}`,
            sourceId: result.value.sourceId,
            metricId: metric.id,
          });
        }
        for (const choice of definitions.filter(d => d.metric === key && d.field)) {
          choice.sourceId = result.value.sourceId;
          choice.metricId = metric.id;
        }
      }
    }
    if (results.some(r => r.status === 'rejected')) return { error: '部分指标目录读取失败，请到系统设置刷新数据库。' };
    if (!activeSources.length) return { error: '请在右上角任务设置中配置本任务的指标范围。' };
    return { error: '' };
  }

  const runtime = {
    dirty() { revision++; lastResult = undefined; },
    id,
    name: job.name,
    sendTime: job.sendTime,
    businessDate: todayIso(),
    definitions,
    metrics,
    get activeSources() { return activeSources; },
    get notificationConfigured() { return job.notificationConfigured; },
    get isSending() { return sending; },
    value: (d: TokenChoice) => d.metric === 'date'
      ? '业务日期'
      : lastResult?.fieldValues?.[d.key] || lastResult?.fieldValues?.[definitions.find(choice => choice.field && choice.metric === d.metric && choice.scope === d.scope)?.key || ''] || '',
    mount: (root: HTMLElement, pill: (d: TokenChoice) => HTMLElement) => {
      if (!mountStoredDocument(root, job.draftTemplateDocument, definitions, pill)) mountTemplate(root, job.draftTemplate, definitions, pill);
    },
    async materialize(choice: TokenChoice): Promise<TokenChoice> {
      if (choice.field || choice.metric === 'date') return choice;
      const metric = definitions.find(d => d.metric === choice.metric && d.sourceId);
      const sourceId = choice.sourceId || metric?.sourceId;
      const metricId = choice.metricId || metric?.metricId;
      if (!sourceId || !metricId) throw new Error('此字段缺少可用的指标定义，请在任务设置中刷新指标。');
      const signature = JSON.stringify([sourceId, metricId, choice.scope, choice.label]);
      let pending = materialized.get(signature);
      if (!pending) {
        pending = invoke<{ field: DailyField }>('daily.addField', {
          id,
          sourceId,
          metricId,
          placeholder: '',
          displayName: choice.label,
          ...(choice.scope === 'month' ? { rangeKind: 'current-month' } : { dateRangeSpec: timeScopes.find(s => s.key === choice.scope)?.spec }),
        }).then(({ field }) => {
          byField.set(field.placeholder, field);
          const result = { ...choice, key: field.placeholder, field, sourceId, metricId };
          if (!definitions.some(d => d.key === result.key)) definitions.push(result);
          callbacks.changed();
          return result;
        }).catch(error => { materialized.delete(signature); throw error; });
        materialized.set(signature, pending);
      }
      return pending;
    },
    save(root: HTMLElement) {
      const snapshot = snapshotEditor(root);
      const task = serial.catch(() => {}).then(() => disposed ? undefined : saveSnapshot(snapshot));
      serial = task;
      return task;
    },
    preview(root: HTMLElement, date: string) {
      const snapshot = snapshotEditor(root);
      const current = ++revision;
      const task = serial.catch(() => {}).then(async () => {
        if (disposed || current !== revision) return { succeeded: false, text: '', message: '内容已修改，请重新生成预览', errors: [] as { placeholder: string; message: string }[] };
        await saveSnapshot(snapshot);
        const result = await invoke<{ succeeded: boolean; message: string; text: string; fieldValues?: Record<string, string>; fieldErrors?: { placeholder: string; message: string }[] }>('daily.preview', { id, businessDate: date }, 120000);
        const answer = { ...result, errors: result.fieldErrors || [], message: result.succeeded ? `已生成 · ${date}` : result.message };
        if (current === revision && !disposed) lastResult = answer;
        return answer;
      });
      serial = task;
      return task;
    },
    async send(root: HTMLElement, kind: 'test' | 'today', date: string) {
      if (sending) return '';
      if (!job.notificationConfigured) throw new Error('请先在系统设置中配置通知渠道。');
      sending = true;
      try {
        await runtime.save(root);
        const result = await invoke<{ succeeded: boolean; alreadySent?: boolean; message?: string }>(
          kind === 'test' ? 'daily.test' : 'daily.sendToday',
          kind === 'test' ? { id, businessDate: date } : { id },
          120000,
        );
        if (!result.succeeded) throw new Error(result.message || '发送失败，请查看运行记录');
        callbacks.changed();
        return result.alreadySent ? '今日当前内容已发送' : kind === 'test' ? '测试发送成功' : '今日消息已发送';
      } finally { sending = false; }
    },
    resolveAdvanced(granularity: string, year: string) {
      return granularity === 'month' ? 'month' : timeScopes.find(s => s.spec.granularity === granularity && s.spec.yearOffset === Number(year))!.key;
    },
    async saveBasics(name: string, sendTime: string, selectedSources: string[]) {
      await invoke('daily.saveBasics', { id, name, sendTime, metricSourceIds: selectedSources });
      job.name = name;
      job.sendTime = sendTime;
      activeSources = selectedSources;
      runtime.name = name;
      await loadMetrics();
      callbacks.changed();
    },
    async refreshSettings() {
      const fresh = await readLocal<Job>('daily.get', { id });
      if (disposed) return fresh;
      job.notificationConfigured = fresh.notificationConfigured;
      job.sources = fresh.sources;
      await loadMetrics();
      return fresh;
    },
    loadMetrics,
    dispose() { disposed = true; revision++; },
  };
  return runtime;
}

export function MessageTemplatePage({ id, back, changed, openSettings }: { id: string; back: () => void; changed: () => unknown; openSettings?: (item?: SettingsDeepLinkItem) => void }) {
  const local = useLocalData();
  const [job, setJob] = useState<Job>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let disposed = false;
    setLoading(true);
    setError('');
    local.read<Job>('daily.get', { id }).then(value => {
      if (!disposed) { setJob(value); setLoading(false); }
    }).catch(reason => {
      if (!disposed) { setError(String(reason?.message || reason)); setLoading(false); }
    });
    return () => { disposed = true; };
  }, [id, local]);

  if (loading) {
    return <PageShell data-shadcn-surface="">
      <PageHeader title="日报消息模板" actions={<Button variant="ghost" size="sm" onClick={back}><ArrowLeft className="size-4" />返回任务列表</Button>} />
      <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><Spinner className="size-4" />正在读取任务配置…</p>
    </PageShell>;
  }

  if (error || !job) {
    return <PageShell data-shadcn-surface="">
      <PageHeader title="日报消息模板" actions={<Button variant="ghost" size="sm" onClick={back}><ArrowLeft className="size-4" />返回任务列表</Button>} />
      <Alert variant="destructive" role="alert"><AlertDescription>{error || '任务读取失败'}</AlertDescription></Alert>
    </PageShell>;
  }

  return <MessageTemplateWorkspace job={job} back={back} changed={changed} openSettings={openSettings} readLocal={local.read} />;
}

function MessageTemplateWorkspace({ job: initialJob, back, changed, openSettings, readLocal }: {
  job: Job;
  back: () => void;
  changed: () => unknown;
  openSettings?: (item?: SettingsDeepLinkItem) => void;
  readLocal: LocalData['read'];
}) {
  const runtime = useMemo(
    () => createMessageRuntime({ ...initialJob }, { back, changed, openSettings, readLocal }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [initialJob.id],
  );
  const editorRef = useRef<HTMLDivElement>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const previewVersionRef = useRef(0);
  const slashRangeRef = useRef<Range | null>(null);
  const quickTargetRef = useRef<HTMLElement | null>(null);
  const insertionRangeRef = useRef<Range | null>(null);
  const recentStorageKey = `daily-slash-${runtime.id}-recent`;

  const [title, setTitle] = useState(initialJob.name);
  const [savedLabel, setSavedLabel] = useState('已保存');
  const [date, setDate] = useState(runtime.businessDate);
  const [dateOpen, setDateOpen] = useState(false);
  const [previewText, setPreviewText] = useState('选择日期后，点击“生成预览”读取数据。');
  const [previewStatus, setPreviewStatus] = useState('尚未生成预览');
  const [previewBusy, setPreviewBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [notificationConfigured, setNotificationConfigured] = useState(initialJob.notificationConfigured);
  const [sources, setSources] = useState(initialJob.sources);

  const [slashOpen, setSlashOpen] = useState(false);
  const [slashQuery, setSlashQuery] = useState('');
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashPos, setSlashPos] = useState({ top: 0, left: 0 });
  const [recentKeys, setRecentKeys] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem(recentStorageKey) || '[]'); } catch { return []; }
  });

  const [quickState, setQuickState] = useState<{ token: TokenChoice; top: number; left: number; error: string } | null>(null);
  const [quickBusy, setQuickBusy] = useState(false);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [taskName, setTaskName] = useState(initialJob.name);
  const [sendTime, setSendTime] = useState(initialJob.sendTime);
  const [selectedSources, setSelectedSources] = useState<string[]>(runtime.activeSources);
  const [settingsError, setSettingsError] = useState('');

  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [advMetric, setAdvMetric] = useState('');
  const [advScope, setAdvScope] = useState('day');
  const [advYear, setAdvYear] = useState('0');
  const [advName, setAdvName] = useState('');
  const [advError, setAdvError] = useState('');

  const [runsOpen, setRunsOpen] = useState(false);
  const [runsLoaded, setRunsLoaded] = useState(false);
  const [runsLoading, setRunsLoading] = useState(false);
  const [runsError, setRunsError] = useState('');
  const [runs, setRuns] = useState<DailyRun[]>([]);

  const taskNameId = useId();
  const sendTimeId = useId();
  const advNameId = useId();

  function allDefinitions() {
    return [...runtime.definitions, ...DATE_CHOICES];
  }

  function createPill(d: TokenChoice) {
    const el = document.createElement('span');
    el.className = 'token inline-flex items-center rounded-md border border-border/80 bg-muted px-2 py-0.5 text-xs font-medium text-foreground align-baseline cursor-pointer select-none mx-0.5';
    el.contentEditable = 'false';
    el.dataset.key = d.key;
    el.textContent = d.label;
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    return el;
  }

  function updateTokenErrors(errors: { placeholder: string; message: string }[]) {
    const ed = editorRef.current;
    if (!ed) return;
    ed.querySelectorAll<HTMLElement>('.token').forEach(el => {
      const err = errors.find(item => item.placeholder === el.dataset.key);
      el.classList.toggle('border-destructive', Boolean(err));
      el.classList.toggle('text-destructive', Boolean(err));
      el.title = err?.message || '';
    });
  }

  async function saveNow() {
    const ed = editorRef.current;
    if (!ed || slashOpen || ed.contentEditable === 'false') return;
    try {
      await runtime.save(ed);
      setSavedLabel('已保存');
    } catch (error) {
      setSavedLabel('保存失败');
      setPreviewStatus(error instanceof Error ? error.message : String(error));
    }
  }

  function markChanged() {
    runtime.dirty();
    previewVersionRef.current++;
    setPreviewStatus('内容已修改，点击生成预览');
    setSavedLabel('保存中…');
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => { void saveNow(); }, 350);
  }

  async function runPreview() {
    const ed = editorRef.current;
    if (!ed || slashOpen || ed.contentEditable === 'false') return;
    const version = ++previewVersionRef.current;
    setPreviewBusy(true);
    setPreviewStatus('正在读取数据…');
    try {
      const result = await runtime.preview(ed, date);
      if (version !== previewVersionRef.current) return;
      setPreviewText(result.text);
      setPreviewStatus(result.message || '已更新');
      updateTokenErrors(result.errors);
      setSavedLabel('已保存');
    } catch (error) {
      if (version === previewVersionRef.current) {
        setPreviewStatus(error instanceof Error ? error.message : String(error));
        setSavedLabel('保存或预览失败');
      }
    } finally {
      setPreviewBusy(false);
    }
  }

  async function handleSend(kind: 'test' | 'today') {
    const ed = editorRef.current;
    if (!ed || sending) return;
    ed.contentEditable = 'false';
    setSending(true);
    try {
      const statusText = await runtime.send(ed, kind, date);
      if (statusText) setPreviewStatus(statusText);
    } catch (error) {
      setPreviewStatus(error instanceof Error ? error.message : String(error));
    } finally {
      ed.contentEditable = 'true';
      setSending(false);
    }
  }

  async function handleBack() {
    const ed = editorRef.current;
    if (!ed) { back(); return; }
    ed.contentEditable = 'false';
    runtime.dirty();
    try {
      await runtime.save(ed);
      back();
    } catch (error) {
      setPreviewStatus(error instanceof Error ? error.message : String(error));
      ed.contentEditable = 'true';
    }
  }

  function closePopups() {
    setSlashOpen(false);
    setQuickState(null);
    slashRangeRef.current = null;
  }

  function computePopupPosition(rect: DOMRect) {
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - 360));
    const top = rect.bottom + 300 < window.innerHeight ? rect.bottom + 8 : Math.max(12, rect.top - 300);
    return { top, left };
  }

  const slashResults = useMemo(() => {
    const words = slashQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return allDefinitions()
      .filter(d => words.every(w => `${d.label} ${d.key} ${d.keywords}`.toLowerCase().includes(w)))
      .sort((a, b) => {
        const ai = recentKeys.indexOf(a.key);
        const bi = recentKeys.indexOf(b.key);
        return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
      })
      .slice(0, 8);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slashQuery, recentKeys, slashOpen]);

  function detectSlash() {
    const ed = editorRef.current;
    const sel = window.getSelection();
    if (!ed || !sel || !sel.isCollapsed || !ed.contains(sel.anchorNode)) { setSlashOpen(false); slashRangeRef.current = null; return; }
    const node = sel.anchorNode;
    if (!node || node.nodeType !== 3) { setSlashOpen(false); slashRangeRef.current = null; return; }
    const before = (node.textContent || '').slice(0, sel.anchorOffset);
    const match = before.match(/\/([^/\n]*)$/);
    if (!match) { setSlashOpen(false); slashRangeRef.current = null; return; }
    const range = document.createRange();
    range.setStart(node, sel.anchorOffset - match[0].length);
    range.setEnd(node, sel.anchorOffset);
    slashRangeRef.current = range;
    quickTargetRef.current = null;
    insertionRangeRef.current = null;
    setSlashQuery(match[1]);
    setSlashIndex(0);
    setSlashPos(computePopupPosition(range.getBoundingClientRect() || ed.getBoundingClientRect()));
    setSlashOpen(true);
    setQuickState(null);
  }

  async function insertChoice(choice: TokenChoice) {
    const ed = editorRef.current;
    const range = (slashRangeRef.current || insertionRangeRef.current)?.cloneRange();
    if (!ed || !range) return;
    setSlashOpen(false);
    ed.contentEditable = 'false';
    let materialized = choice;
    try {
      materialized = await runtime.materialize(choice);
    } catch (error) {
      setPreviewStatus(error instanceof Error ? error.message : String(error));
      return;
    } finally {
      ed.contentEditable = 'true';
    }
    range.deleteContents();
    const el = createPill(materialized);
    range.insertNode(el);
    range.setStartAfter(el);
    range.collapse(true);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    ed.focus();
    const nextRecent = [materialized.key, ...recentKeys.filter(k => k !== materialized.key)].slice(0, 8);
    setRecentKeys(nextRecent);
    try { localStorage.setItem(recentStorageKey, JSON.stringify(nextRecent)); } catch { /* ignore */ }
    closePopups();
    markChanged();
  }

  function openQuickEdit(el: HTMLElement) {
    quickTargetRef.current = el;
    insertionRangeRef.current = null;
    const key = el.dataset.key || '';
    let d = allDefinitions().find(item => item.key === key);
    if (!d && key.startsWith('today(')) d = { key, metric: 'date', scope: 'date', label: '业务日期', keywords: '' };
    if (!d) return;
    const pos = computePopupPosition(el.getBoundingClientRect());
    setSlashOpen(false);
    setQuickState({ token: d, top: pos.top, left: pos.left, error: '' });
  }

  function openAdvancedModal(d?: TokenChoice) {
    insertionRangeRef.current = d ? null : slashRangeRef.current?.cloneRange() ?? null;
    setSlashOpen(false);
    setQuickState(null);
    const firstMetric = d?.metric || runtime.metrics[0]?.[0] || '';
    const isMonthly = runtime.definitions.some(item => item.metric === firstMetric && item.scope === 'month');
    setAdvMetric(firstMetric);
    setAdvScope(isMonthly ? 'month' : 'day');
    setAdvYear('0');
    setAdvName('');
    setAdvError('');
    setAdvancedOpen(true);
  }

  async function saveAdvanced() {
    if (!advName.trim()) return;
    const scope = runtime.resolveAdvanced(advScope, advYear);
    let d: TokenChoice = { key: `custom.${Date.now()}`, metric: advMetric, scope, label: advName.trim(), keywords: advName.trim() };
    try {
      d = await runtime.materialize(d);
    } catch (error) {
      setAdvError(error instanceof Error ? error.message : String(error));
      return;
    }
    setAdvancedOpen(false);
    if (quickTargetRef.current && !insertionRangeRef.current) {
      quickTargetRef.current.replaceWith(createPill(d));
      quickTargetRef.current = null;
      markChanged();
    } else {
      await insertChoice(d);
    }
  }

  async function saveSettings() {
    if (!taskName.trim()) return;
    setSettingsError('');
    try {
      await runtime.saveBasics(taskName.trim(), sendTime, selectedSources);
      setTitle(taskName.trim());
      setSettingsOpen(false);
    } catch (error) {
      setSettingsError(error instanceof Error ? error.message : String(error));
    }
  }

  useEffect(() => {
    const ed = editorRef.current;
    if (ed) runtime.mount(ed, createPill);
    runtime.loadMetrics().then(({ error: msg }) => {
      if (msg) setPreviewStatus(msg);
    }).catch(err => setPreviewStatus(String(err)));

    const onUpdated = () => {
      runtime.refreshSettings().then(fresh => {
        setNotificationConfigured(fresh.notificationConfigured);
        setSources(fresh.sources);
      }).catch(err => setPreviewStatus(String(err)));
    };
    const onEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') closePopups(); };
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest('[data-editor-popup]') && !target?.closest('.token') && !target?.closest('[data-template-editor]')) {
        closePopups();
      }
    };
    window.addEventListener('production-settings-updated', onUpdated);
    document.addEventListener('keydown', onEscape);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      window.removeEventListener('production-settings-updated', onUpdated);
      document.removeEventListener('keydown', onEscape);
      document.removeEventListener('mousedown', onMouseDown);
      runtime.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runtime]);

  const parsedDate = date ? new Date(`${date}T12:00:00`) : undefined;
  const selectedDateObj = parsedDate && formatDate(parsedDate) === date ? parsedDate : undefined;
  const advIsMonthly = runtime.definitions.some(d => d.metric === advMetric && d.scope === 'month');

  return <PageShell data-shadcn-surface="">
    <PageHeader
      title={title}
      actions={<>
        <Button variant="ghost" size="sm" aria-label="返回任务列表" onClick={() => void handleBack()}>
          <ArrowLeft className="size-4" />返回任务列表
        </Button>
        <Badge variant="secondary" className="font-normal">{savedLabel}</Badge>
        <Button variant="outline" size="sm" onClick={() => void saveNow()}>保存</Button>
        <Button
          variant="outline"
          size="icon"
          aria-label="任务设置"
          title="任务设置"
          onClick={() => {
            closePopups();
            setTaskName(title);
            setSendTime(runtime.sendTime);
            setSelectedSources(runtime.activeSources);
            setSettingsError('');
            setSettingsOpen(true);
          }}
        >
          <Settings2 className="size-4" />
        </Button>
      </>}
    />

    {!notificationConfigured && (
      <SettingsDeepLinkHint
        item="dingtalk"
        message="尚未配置钉钉通知渠道，请先在设置中启用并配置。"
        onOpenSettings={item => {
          if (openSettings) openSettings(item);
          else openSettingsRoute({ item });
        }}
      />
    )}

    <Card className="@container/template gap-0 overflow-hidden border-border/80 py-0 shadow-xs">
      <CardContent className="grid min-w-0 px-0 @min-[880px]/template:grid-cols-[minmax(0,3fr)_auto_minmax(0,2fr)]">
        <section className="flex min-w-0 flex-col gap-4 p-6">
          <div className="flex items-center justify-between gap-2 border-b border-border/80 pb-3">
            <h2 className="text-[15px] font-semibold leading-snug">消息内容</h2>
            <span className="text-xs text-muted-foreground">输入 / 插入数据</span>
          </div>
          <div
            ref={editorRef}
            data-template-editor=""
            role="textbox"
            aria-label="消息内容"
            aria-multiline="true"
            contentEditable
            suppressContentEditableWarning
            className="min-h-[380px] flex-1 whitespace-pre-wrap rounded-lg border border-border/80 bg-background p-4 text-sm leading-8 text-foreground caret-foreground selection:bg-primary/20 outline-none focus-visible:border-[var(--hig-focus-border-input)] focus-visible:shadow-[var(--hig-focus-ring-input)]"
            onInput={event => {
              markChanged();
              if (!(event.nativeEvent as InputEvent).isComposing) detectSlash();
            }}
            onCompositionEnd={() => detectSlash()}
            onPaste={event => {
              event.preventDefault();
              document.execCommand('insertText', false, event.clipboardData.getData('text/plain'));
            }}
            onClick={event => {
              const tokenEl = (event.target as HTMLElement | null)?.closest<HTMLElement>('.token');
              if (tokenEl) openQuickEdit(tokenEl);
            }}
            onKeyDown={event => {
              if ((event.nativeEvent as KeyboardEvent).isComposing) return;
              if (slashOpen) {
                if (['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(event.key)) {
                  event.preventDefault();
                  if (event.key === 'Escape') { closePopups(); markChanged(); return; }
                  if (event.key === 'Enter') {
                    if (slashIndex === slashResults.length) openAdvancedModal();
                    else if (slashResults[slashIndex]) void insertChoice(slashResults[slashIndex]);
                    return;
                  }
                  setSlashIndex(current => (current + (event.key === 'ArrowDown' ? 1 : -1) + slashResults.length + 1) % (slashResults.length + 1));
                  return;
                }
              }
              const target = event.target as HTMLElement;
              if (target.classList.contains('token')) {
                if (event.key === 'Enter') { event.preventDefault(); openQuickEdit(target); return; }
                if (event.key === 'Backspace' || event.key === 'Delete') { event.preventDefault(); target.remove(); markChanged(); }
              }
            }}
          />
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>↑ ↓ 选择 · Enter 插入 · Esc 关闭</span>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" disabled={sending || !notificationConfigured} onClick={() => void handleSend('test')}>测试发送</Button>
              <Button size="sm" disabled={sending || !notificationConfigured} onClick={() => void handleSend('today')}>发送今日消息</Button>
            </div>
          </div>
        </section>

        <Separator className="@min-[880px]/template:hidden" />
        <Separator orientation="vertical" className="hidden self-stretch @min-[880px]/template:block" />

        <section className="flex min-w-0 flex-col gap-4 p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/80 pb-3">
            <h2 className="text-[15px] font-semibold leading-snug">最终预览</h2>
            <div className="flex flex-wrap items-center gap-2">
              <Popover open={dateOpen} onOpenChange={setDateOpen}>
                <PopoverTrigger asChild>
                  <Button type="button" variant="outline" size="sm" aria-label="业务日期" className="date-picker-trigger justify-between gap-2 font-normal tabular-nums">
                    <span>{date.replaceAll('-', '/')}</span>
                    <CalendarIcon className="size-3.5 text-muted-foreground" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="end" aria-label="选择业务日期">
                  <Calendar
                    mode="single"
                    required
                    selected={selectedDateObj}
                    defaultMonth={selectedDateObj}
                    autoFocus
                    locale={zhCN}
                    labels={{ labelDayButton: d => formatDate(d), labelNext: () => '下一月', labelPrevious: () => '上一月' }}
                    onSelect={next => {
                      if (!next) return;
                      const formatted = formatDate(next);
                      setDate(formatted);
                      setDateOpen(false);
                      runtime.dirty();
                      previewVersionRef.current++;
                      setPreviewStatus('日期已修改，点击生成预览');
                    }}
                  />
                </PopoverContent>
              </Popover>
              <Button size="sm" disabled={previewBusy} onClick={() => void runPreview()}>
                {previewBusy && <Spinner className="size-3.5" />}生成预览
              </Button>
            </div>
          </div>
          <p className="text-xs text-muted-foreground tabular-nums" role="status">{previewStatus}</p>
          <div className="flex-1 whitespace-pre-wrap text-sm leading-relaxed tabular-nums">{previewText}</div>
        </section>
      </CardContent>
    </Card>

    <details
      className="rounded-xl border border-border/80 bg-card px-5 py-3 shadow-xs"
      open={runsOpen}
      onToggle={event => {
        const nextOpen = (event.currentTarget as HTMLDetailsElement).open;
        setRunsOpen(nextOpen);
        if (!nextOpen || runsLoaded || runsLoading) return;
        setRunsLoading(true);
        setRunsError('');
        readLocal<{ runs: DailyRun[] }>('daily.runs', { id: runtime.id })
          .then(result => { setRuns(result.runs); setRunsLoaded(true); })
          .catch(err => setRunsError(String(err)))
          .finally(() => setRunsLoading(false));
      }}
    >
      <summary className="cursor-pointer text-sm font-medium">运行记录</summary>
      <div className="mt-3 space-y-2 text-xs text-muted-foreground tabular-nums">
        {runsLoading && <p className="flex items-center gap-2"><Spinner className="size-3.5" />正在读取运行记录…</p>}
        {runsError && <p className="text-destructive">{runsError}</p>}
        {!runsLoading && !runsError && runsLoaded && !runs.length && <p>暂无运行记录</p>}
        {runs.map((run, index) => (
          <div key={run.id || index} className="border-t border-border/80 pt-2">
            {`${run.time} · ${run.status} · ${run.businessDate}${run.error ? ` · ${run.error}` : ''}`}
          </div>
        ))}
      </div>
    </details>

    {slashOpen && (
      <div
        data-editor-popup=""
        role="listbox"
        aria-label="插入数据"
        className="fixed z-50 w-80 max-w-[calc(100vw-24px)] max-h-80 overflow-auto rounded-xl border border-border/80 bg-popover p-2 text-popover-foreground shadow-lg"
        style={{ top: slashPos.top, left: slashPos.left }}
      >
        <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground tabular-nums">
          {slashQuery ? `搜索：${slashQuery}` : '最近使用 / 常用数据'}
        </div>
        {slashResults.map((d, i) => (
          <button
            key={d.key}
            type="button"
            role="option"
            aria-selected={i === slashIndex}
            className={cn('flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-sm', i === slashIndex && 'bg-accent text-accent-foreground')}
            onMouseDown={e => { e.preventDefault(); void insertChoice(d); }}
          >
            <span>{d.label}</span>
            <small className="text-xs text-muted-foreground tabular-nums">{runtime.value(d)}</small>
          </button>
        ))}
        <button
          type="button"
          className={cn('mt-1 flex w-full items-center rounded-md border-t border-border/80 px-2.5 py-2 text-left text-sm', slashIndex === slashResults.length && 'bg-accent text-accent-foreground')}
          onMouseDown={e => { e.preventDefault(); openAdvancedModal(); }}
        >
          创建自定义数据…
        </button>
      </div>
    )}

    {quickState && (
      <div
        data-editor-popup=""
        role="dialog"
        aria-label="修改数据口径"
        className="fixed z-50 w-80 max-w-[calc(100vw-24px)] max-h-80 overflow-auto rounded-xl border border-border/80 bg-popover p-2 text-popover-foreground shadow-lg"
        style={{ top: quickState.top, left: quickState.left }}
      >
        <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground tabular-nums">
          {quickState.error || (quickState.token.metric === 'date'
            ? '业务日期 · 选择显示粒度'
            : `${quickState.token.label}${runtime.value(quickState.token) ? ` · 当前值 ${runtime.value(quickState.token)}` : ''}`)}
        </div>
        {quickState.token.metric === 'date' ? DATE_CHOICES.map(choice => (
          <button
            key={choice.key}
            type="button"
            className="flex w-full items-center rounded-md px-2.5 py-2 text-left text-sm hover:bg-accent hover:text-accent-foreground"
            onClick={() => {
              quickTargetRef.current?.replaceWith(createPill(choice));
              closePopups();
              markChanged();
            }}
          >
            {choice.label}
          </button>
        )) : <>
          {runtime.definitions.filter(x => x.metric === quickState.token.metric).map(x => (
            <button
              key={x.key}
              type="button"
              disabled={quickBusy}
              aria-pressed={x.key === quickState.token.key}
              className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-sm hover:bg-accent hover:text-accent-foreground"
              onClick={async () => {
                setQuickBusy(true);
                try {
                  const next = await runtime.materialize(x);
                  quickTargetRef.current?.replaceWith(createPill(next));
                  closePopups();
                  markChanged();
                } catch (error) {
                  setQuickState(current => current ? { ...current, error: error instanceof Error ? error.message : String(error) } : null);
                } finally {
                  setQuickBusy(false);
                }
              }}
            >
              <span>{x.label}</span>
              {x.key === quickState.token.key && <span>✓</span>}
            </button>
          ))}
          <button
            type="button"
            className="mt-1 flex w-full items-center rounded-md border-t border-border/80 px-2.5 py-2 text-left text-sm hover:bg-accent hover:text-accent-foreground"
            onClick={() => openAdvancedModal(quickState.token)}
          >
            高级设置…
          </button>
        </>}
      </div>
    )}

    <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
      <DialogContent aria-modal="true" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>任务设置</DialogTitle>
          <DialogDescription>配置日报名称、发送时间与指标范围。</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 py-1">
          <div className="grid gap-2">
            <Label htmlFor={taskNameId}>任务名称</Label>
            <Input id={taskNameId} value={taskName} onChange={e => setTaskName(e.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor={sendTimeId}>每天发送时间</Label>
            <Input id={sendTimeId} type="time" className="tabular-nums" value={sendTime} onChange={e => setSendTime(e.target.value)} />
            <p className="text-xs text-muted-foreground">请与稳定版或同类定时任务错开 15 分钟以上，避免同时间重复推送。</p>
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>本任务的指标范围</Label>
              {openSettings && <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => { setSettingsOpen(false); openSettings('teable'); }}>数据库设置</Button>}
            </div>
            <div className="max-h-44 space-y-2 overflow-y-auto rounded-lg border border-border/80 p-3">
              {sources.map(source => {
                const checked = selectedSources.includes(source.id);
                return <label key={source.id} className="flex cursor-pointer items-center gap-2 text-sm">
                  <Checkbox
                    checked={checked}
                    onCheckedChange={next => setSelectedSources(current => next ? [...current, source.id] : current.filter(item => item !== source.id))}
                  />
                  <span>{source.name}</span>
                </label>;
              })}
              {!sources.length && <p className="text-xs text-muted-foreground">暂无可用数据源</p>}
            </div>
          </div>
          {settingsError && <Alert variant="destructive" role="alert"><AlertDescription>{settingsError}</AlertDescription></Alert>}
          <GlobalConnectionRefs
            connectionIds={['teable']}
            onOpenSettings={item => {
              setSettingsOpen(false);
              openSettingsRoute({ item });
            }}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setSettingsOpen(false)}>取消</Button>
          <Button disabled={!taskName.trim()} onClick={() => void saveSettings()}>保存设置</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog open={advancedOpen} onOpenChange={setAdvancedOpen}>
      <DialogContent aria-modal="true" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>自定义数据</DialogTitle>
          <DialogDescription>保存后可通过 / 搜索复用。</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 py-1">
          <div className="grid gap-2">
            <Label>指标</Label>
            <Select value={advMetric} onValueChange={next => {
              setAdvMetric(next);
              const isMonthly = runtime.definitions.some(d => d.metric === next && d.scope === 'month');
              setAdvScope(isMonthly ? 'month' : 'day');
              setAdvYear('0');
            }}>
              <SelectTrigger className="w-full"><SelectValue placeholder="选择指标" /></SelectTrigger>
              <SelectContent position="popper" className="min-w-(--radix-select-trigger-width)">
                {runtime.metrics.map(m => <SelectItem key={m[0]} value={m[0]}>{m[1]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-2">
            <Label>统计口径</Label>
            <Select value={advScope} onValueChange={setAdvScope}>
              <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent position="popper" className="min-w-(--radix-select-trigger-width)">
                {(advIsMonthly ? [{ value: 'month', label: '本月计划' }] : SCOPE_OPTIONS_BY_GRANULARITY).map(opt => (
                  <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-2">
            <Label>年份</Label>
            <Select value={advYear} onValueChange={setAdvYear} disabled={advIsMonthly}>
              <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent position="popper" className="min-w-(--radix-select-trigger-width)">
                {YEAR_OPTIONS.map(opt => <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-2">
            <Label htmlFor={advNameId}>显示名称</Label>
            <Input id={advNameId} value={advName} placeholder="如：去年同期月焊接量" onChange={e => setAdvName(e.target.value)} />
          </div>
          {advError && <Alert variant="destructive" role="alert"><AlertDescription>{advError}</AlertDescription></Alert>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setAdvancedOpen(false)}>取消</Button>
          <Button disabled={!advName.trim()} onClick={() => void saveAdvanced()}>保存并插入</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </PageShell>;
}
