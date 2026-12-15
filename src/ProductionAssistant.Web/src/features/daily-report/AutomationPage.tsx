import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { AlertTriangle, ArrowLeft, ArrowRight, Ellipsis, FileText, LoaderCircle, Plus, RotateCw, Trash2 } from "lucide-react";
import { invoke } from "../../bridge/index";
import { useLocalData } from "../../app/LocalData";
import { PageActiveProvider, useActiveRouteParams, usePageActive } from "../../components/layout/HeaderActionsContext";
import { PageHeader, PageShell } from "../../components/layout/PageShell";
import { cn } from "../../components/layout/utils";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../components/ui/dropdown-menu";
import { Switch } from "../../components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/ui/table";
import type { AutomationTaskSummary } from "../../lib/types";
import type { SettingsDeepLinkItem } from "../../routes/navigation";
import { ROUTES, navigationModule, type AutomationTaskFilter, type CrossModuleNavigationParams } from "../../routes/routeTable";
import { automationTaskTypes, findAutomationTaskType, type AutomationRunView, type AutomationTaskTypeDefinition } from "./automationTaskTypes";
import { MessageTemplatePage } from "./MessageTemplatePage";
import { NotionFillPage } from "./notion-fill/NotionFillPage";

type NoticeValue = { tone: string; title: string; message: string };

const errorNotice = (error: unknown): NoticeValue => ({
  tone: "error",
  title: "操作失败",
  message: error instanceof Error ? error.message : String(error),
});

function statusBadgeClass(status: string) {
  switch (status) {
    case "enabled":
    case "checked":
    case "ready":
      return "border-emerald-500/25 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300";
    case "incomplete":
    case "pending-test":
      return "border-amber-500/25 bg-amber-500/12 text-amber-700 dark:text-amber-300";
    case "schedule-error":
      return "border-destructive/25 bg-destructive/12 text-destructive";
    default:
      return "";
  }
}

export function AutomationPage({ openSettings, taskType = "" }: { openSettings?: (item?: SettingsDeepLinkItem) => void; taskType?: AutomationTaskFilter }) {
  const local = useLocalData();
  const pageActive = usePageActive();
  const routeParams = useActiveRouteParams();
  const lastConsumedNavRef = useRef("");
  const [tasks, setTasks] = useState<AutomationTaskSummary[]>(() => local.peek<{ tasks: AutomationTaskSummary[] }>("automation.list")?.tasks ?? []);
  const [loading, setLoading] = useState(() => !local.peek("automation.list"));
  const [selected, setSelected] = useState<AutomationTaskSummary>();
  const [opened, setOpened] = useState<AutomationTaskSummary[]>([]);
  if (selected && !opened.some(task => task.taskType === selected.taskType && task.id === selected.id)) setOpened([...opened, selected]);
  const [focusStep, setFocusStep] = useState("");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState<NoticeValue>();
  const [deleteTarget, setDeleteTarget] = useState<AutomationTaskSummary>();
  const [createOpen, setCreateOpen] = useState(false);
  const [createType, setCreateType] = useState("");
  const [availableTypes, setAvailableTypes] = useState(["daily_report", "notion_fill"]);
  const visibleTasks = taskType ? tasks.filter(task => task.taskType === taskType) : tasks;
  const creatableTypes = automationTaskTypes.filter(definition => availableTypes.includes(definition.taskType) && (!taskType || definition.taskType === taskType));
  const title = navigationModule(ROUTES.dailyReport, taskType)!.name;
  const refresh = (force = true) => local.read<{ tasks: AutomationTaskSummary[]; availableTaskTypes?: string[] }>("automation.list", undefined, force).then((value) => {
    if (value.availableTaskTypes) setAvailableTypes(value.availableTaskTypes);
    const nextTasks = Array.isArray(value.tasks) ? value.tasks : tasks;
    setTasks(nextTasks);
    setSelected(current => current
      ? nextTasks.find(task => task.taskType === current.taskType && task.id === current.id) || current
      : current);
    return nextTasks;
  });

  useEffect(() => { refresh(false).catch((error) => setNotice(errorNotice(error))).finally(() => setLoading(false)); }, []);
  useEffect(() => {
    setSelected(undefined); setFocusStep(""); setNotice(undefined);
    setDeleteTarget(undefined); setCreateOpen(false); setCreateType("");
  }, [taskType]);

  useEffect(() => {
    if (!pageActive || taskType !== "notion_fill") return;
    if (!routeParams.date && routeParams.source !== "group-submission") return;
    if (visibleTasks.length === 0) return;
    const navKey = routeParams.navToken || `${routeParams.date ?? ""}|${routeParams.metric ?? ""}`;
    if (lastConsumedNavRef.current === navKey) return;
    lastConsumedNavRef.current = navKey;
    if (!selected || selected.taskType !== "notion_fill") {
      setSelected(visibleTasks[0]);
    }
  }, [pageActive, taskType, routeParams.date, routeParams.metric, routeParams.source, routeParams.navToken, visibleTasks, selected]);

  async function created(createdTaskType: string, result: { id: string }) {
    const nextTasks = await refresh();
    setCreateOpen(false);
    setCreateType("");
    setSelected(nextTasks.find(task => task.taskType === createdTaskType && task.id === result.id));
  }

  async function toggle(task: AutomationTaskSummary) {
    setBusy(task.id);
    setNotice(undefined);
    try {
      const result = await invoke<{ enabled: boolean; missingStep?: string; message?: string }>(
        "automation.setEnabled",
        { taskType: task.taskType, id: task.id, enabled: !task.isEnabled },
        60000);
      if (result.missingStep) {
        setFocusStep(result.missingStep);
        setSelected(task);
        setNotice({ tone: "warning", title: "配置尚未完成", message: result.message || "" });
      } else await refresh();
    } catch (error) { setNotice(errorNotice(error)); }
    finally { setBusy(""); }
  }

  async function remove(task: AutomationTaskSummary) {
    if (task.isEnabled) return;
    setBusy(task.id);
    try {
      await invoke("automation.delete", { taskType: task.taskType, id: task.id });
      setDeleteTarget(undefined);
      setOpened(current => current.filter(item => item.taskType !== task.taskType || item.id !== task.id));
      await refresh();
    } catch (error) { setNotice(errorNotice(error)); }
    finally { setBusy(""); }
  }

  return <>
    <div hidden={!!selected} style={selected ? { display: "none" } : undefined}>
      <PageShell data-shadcn-surface="">
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button size="sm" disabled={loading || !creatableTypes.length} onClick={() => { setCreateType(taskType); setCreateOpen(true); }}><Plus className="size-4" />新建任务</Button>
        </div>

        {notice && <Alert variant={notice.tone === "error" ? "destructive" : "default"} role="status"><AlertTitle>{notice.title}</AlertTitle><AlertDescription>{notice.message}</AlertDescription></Alert>}

        <Card className="gap-0 overflow-hidden border-border/80 py-0 shadow-xs" aria-label="任务列表" aria-busy={loading}>
          <CardContent className="px-0">
            {loading ? (
              <p role="status" className="flex items-center gap-2 px-6 py-8 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" />正在读取任务列表…</p>
            ) : visibleTasks.length > 0 ? (
              <Table className="tabular-nums">
                <TableHeader>
                  <TableRow className="border-border/80 hover:bg-transparent">
                    <TableHead className="pl-6">任务名称</TableHead>
                    <TableHead>类型与调度</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>最近运行</TableHead>
                    <TableHead>启用</TableHead>
                    <TableHead className="pr-6 text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visibleTasks.map((task) => (
                    <TableRow key={`${task.taskType}:${task.id}`} className="cursor-pointer border-border/80" onClick={() => setSelected(task)}>
                      <TableCell className="pl-6 font-medium">
                        <button
                          type="button"
                          className="automation-task-name text-left font-medium hover:underline focus-visible:underline focus-visible:outline-none"
                          onClick={(event) => { event.stopPropagation(); setSelected(task); }}
                        >
                          {task.name || "未命名任务"}
                        </button>
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {[task.taskTypeName, task.schedule, task.connectionStatus].filter(Boolean).join(" · ")}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={cn("font-normal", statusBadgeClass(task.status))}>
                          {statusLabel(task.status)}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-muted-foreground">{task.lastRun}</TableCell>
                      <TableCell onClick={(event) => event.stopPropagation()}>
                        <Switch
                          aria-label={`启用${task.name || "未命名任务"}`}
                          checked={task.isEnabled}
                          disabled={!task.schedulingAvailable || busy === task.id}
                          title={task.schedulingAvailable ? undefined : "Development 环境默认不启用定时任务"}
                          onCheckedChange={() => void toggle(task)}
                        />
                      </TableCell>
                      <TableCell className="pr-6 text-right" onClick={(event) => event.stopPropagation()}>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button type="button" variant="ghost" size="icon" aria-label={`${task.name || "未命名任务"}的更多操作`}>
                              <Ellipsis className="size-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem
                              variant="destructive"
                              disabled={task.isEnabled || busy === task.id}
                              onSelect={() => setDeleteTarget(task)}
                            >
                              <Trash2 className="size-4" />{task.isEnabled ? "停用后可删除" : "删除任务"}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : !notice ? (
              <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
                <FileText className="size-6 text-muted-foreground" />
                <h2 className="text-sm font-semibold">{taskType ? `暂无${title}任务` : "还没有自动化任务"}</h2>
                <p className="text-xs text-muted-foreground">{creatableTypes.length ? "新建任务后进入对应的专用配置界面。" : "当前环境尚未开放此类任务创建。"}</p>
              </div>
            ) : null}
          </CardContent>
        </Card>

        {!!visibleTasks.length && <p className="text-xs text-muted-foreground">点击任务名称进入配置、运行与定时设置。</p>}
      </PageShell>

      <Dialog open={!!deleteTarget} onOpenChange={open => !open && setDeleteTarget(undefined)}>
        <DialogContent aria-modal="true" closeLabel="关闭确认" className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>删除自动化任务？</DialogTitle>
            <DialogDescription>将删除“{deleteTarget?.name}”及其业务记录，此操作无法撤销。</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(undefined)}>取消</Button>
            <Button variant="destructive" disabled={!!busy} onClick={() => deleteTarget && void remove(deleteTarget)}>确认删除</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={createOpen} onOpenChange={open => { setCreateOpen(open); if (!open) setCreateType(""); }}>
        <DialogContent aria-modal="true" closeLabel="关闭新建任务" className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>新建自动化任务</DialogTitle>
            <DialogDescription>{createType ? "填写任务信息，创建后可随时通过 Tab 修改。" : "先选择任务类型，后续配置由对应任务自己提供。"}</DialogDescription>
          </DialogHeader>
          {!createType ? (
            <div className="automation-create-types divide-y divide-border/80 rounded-lg border border-border/80">
              {creatableTypes.map(definition => (
                <button
                  key={definition.taskType}
                  type="button"
                  className="flex w-full flex-col items-start gap-1 px-4 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
                  onClick={() => setCreateType(definition.taskType)}
                >
                  <strong className="text-sm font-semibold">{definition.name}</strong>
                  <span className="text-xs text-muted-foreground">{definition.description}</span>
                </button>
              ))}
            </div>
          ) : findAutomationTaskType(createType)?.renderCreate({
            onCreated: result => created(createType, result),
            onBack: () => setCreateType(""),
            onCancel: () => { setCreateOpen(false); setCreateType(""); },
          })}
        </DialogContent>
      </Dialog>
    </div>

    {opened.map(original => {
      const task = tasks.find(item => item.id === original.id && item.taskType === original.taskType) ?? original;
      const definition = findAutomationTaskType(task.taskType);
      const active = selected?.id === task.id && selected.taskType === task.taskType;
      return definition && (
        <div key={`${task.taskType}:${task.id}`} hidden={!active} style={active ? undefined : { display: "none" }}>
          <PageActiveProvider active={pageActive && active}>
            <AutomationTaskDetail
              openSettings={openSettings}
              task={task}
              definition={definition}
              focusStep={active ? focusStep : ""}
              notice={active ? notice : undefined}
              navigationParams={active ? routeParams : undefined}
              refresh={refresh}
              back={() => { setSelected(undefined); setFocusStep(""); setNotice(undefined); }}
            />
          </PageActiveProvider>
        </div>
      );
    })}
  </>;
}

function AutomationTaskDetail({ openSettings, task, definition, focusStep, notice, navigationParams, refresh, back }: {
  openSettings?: (item?: SettingsDeepLinkItem) => void;
  task: AutomationTaskSummary;
  definition: AutomationTaskTypeDefinition;
  focusStep: string;
  notice?: NoticeValue;
  navigationParams?: CrossModuleNavigationParams;
  refresh: () => Promise<AutomationTaskSummary[]>;
  back: () => void;
}) {
  const [tab, setTab] = useState(focusStep ? definition.resolveSection(focusStep) : definition.includeBasics === false ? definition.taskTabs[0].id : "basics");
  const isDaily = task.taskType === "daily_report";
  const [runs, setRuns] = useState<AutomationRunView[]>();
  const [runsError, setRunsError] = useState("");
  const [loadingRuns, setLoadingRuns] = useState(false);
  const tabs = [
    ...(definition.includeBasics === false ? [] : [{ id: "basics", label: "基本信息" }]),
    ...definition.taskTabs,
    { id: "runs", label: "运行记录" },
  ];
  const issues = [
    ...(task.missingMessage ? [{
      id: `configuration:${task.missingStep || "unknown"}`,
      title: definition.issueTitle(task.missingStep || ""),
      message: task.missingMessage,
      section: definition.resolveSection(task.missingStep || ""),
    }] : []),
    ...(task.status === "schedule-error" && task.schedulerMessage ? [{
      id: "scheduler",
      title: "计划任务异常",
      message: task.schedulerMessage,
      section: "basics",
    }] : []),
  ];

  async function loadRuns() {
    setLoadingRuns(true);
    setRunsError("");
    try { setRuns(await definition.loadRuns(task.id)); }
    catch (error) { setRunsError(error instanceof Error ? error.message : String(error)); }
    finally { setLoadingRuns(false); }
  }

  useEffect(() => { if ((tab === "runs") && runs === undefined) loadRuns(); }, [tab, runs]);

  function moveTab(event: ReactKeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next = (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    setTab(tabs[next].id);
    document.getElementById(`automation-tab-${tabs[next].id}`)?.focus();
  }

  if (isDaily) return <MessageTemplatePage id={task.id} back={back} changed={refresh} openSettings={openSettings} />;
  if (task.taskType === "notion_fill") return <NotionFillPage id={task.id} back={back} changed={refresh} openSettings={openSettings} navigationParams={navigationParams} />;

  return <PageShell data-shadcn-surface="">
    <PageHeader
      title={task.name || "未命名任务"}
      description={`${task.taskTypeName} · ${task.schedule}`}
      actions={<>
        <Button variant="ghost" size="sm" aria-label="返回任务列表" onClick={back}><ArrowLeft className="size-4" />返回任务列表</Button>
        <Badge variant="outline" className={cn("font-normal", statusBadgeClass(task.status))}>{statusLabel(task.status)}</Badge>
      </>}
    />

    <div className="flex flex-wrap gap-2 border-b border-border/80 pb-2" role="tablist" aria-label="任务详情">
      {tabs.map((item, index) => (
        <Button
          key={item.id}
          type="button"
          role="tab"
          size="sm"
          variant={tab === item.id ? "secondary" : "ghost"}
          id={`automation-tab-${item.id}`}
          aria-selected={tab === item.id}
          aria-controls={`automation-panel-${item.id}`}
          tabIndex={tab === item.id ? 0 : -1}
          onClick={() => setTab(item.id)}
          onKeyDown={event => moveTab(event, index)}
        >
          {item.label}
        </Button>
      ))}
    </div>

    {notice && <Alert variant={notice.tone === "error" ? "destructive" : "default"} role="status"><AlertTitle>{notice.title}</AlertTitle><AlertDescription>{notice.message}</AlertDescription></Alert>}

    {!!issues.length && (
      <Card className="border-amber-500/30 py-0 shadow-xs" aria-labelledby="automation-issues-title">
        <CardHeader className="flex flex-row items-center justify-between border-b border-border/80 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <AlertTriangle className="size-4 text-amber-600 dark:text-amber-400" />
            <div>
              <CardTitle id="automation-issues-title" className="text-sm font-semibold">配置问题</CardTitle>
              <CardDescription className="text-xs">完成以下项目后才能安全启用任务。</CardDescription>
            </div>
          </div>
          <Badge variant="secondary" className="font-normal tabular-nums">{issues.length} 项</Badge>
        </CardHeader>
        <CardContent className="divide-y divide-border/80 px-5 py-0">
          {issues.map(issue => (
            <div key={issue.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
              <div><strong className="font-medium">{issue.title}</strong> <span className="text-muted-foreground">{issue.message}</span></div>
              <Button type="button" variant="outline" size="sm" onClick={() => setTab(issue.section)}>
                前往{tabs.find(item => item.id === issue.section)?.label || "处理"}<ArrowRight className="size-4" />
              </Button>
            </div>
          ))}
        </CardContent>
      </Card>
    )}

    <div role="tabpanel" id={`automation-panel-${tab}`} aria-labelledby={`automation-tab-${tab}`}>
      <div hidden={tab === "runs"}>
        {definition.renderEditor({ id: task.id, section: tab, openSettings, navigate: setTab, changed: () => { refresh().catch(() => undefined); } })}
      </div>
      {tab === "runs" && (
        <Card className="gap-0 border-border/80 py-0 shadow-xs">
          <CardHeader className="flex flex-row items-center justify-between border-b border-border/80 px-6 py-4">
            <div>
              <CardTitle className="text-[15px] font-semibold">运行记录</CardTitle>
              <CardDescription>查看任务执行结果和错误详情。</CardDescription>
            </div>
            <Button variant="outline" size="sm" disabled={loadingRuns} onClick={loadRuns}>
              {loadingRuns ? <LoaderCircle className="size-4 animate-spin" /> : <RotateCw className="size-4" />}刷新
            </Button>
          </CardHeader>
          <CardContent className="p-6">
            {runsError && <Alert variant="destructive" role="alert"><AlertTitle>运行记录读取失败</AlertTitle><AlertDescription>{runsError}</AlertDescription></Alert>}
            {loadingRuns && !runs ? (
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" />正在读取运行记录…</p>
            ) : runs && runs.length > 0 ? (
              <div className="divide-y divide-border/80 rounded-lg border border-border/80 text-sm tabular-nums">
                {runs.map(run => (
                  <details key={run.id} className="px-4 py-3">
                    <summary className="flex cursor-pointer flex-wrap items-center gap-3">
                      <span className="text-xs text-muted-foreground">{run.time}</span>
                      <span className="text-xs text-muted-foreground">{run.source}</span>
                      <strong className="font-medium">{run.title}</strong>
                      <span className={cn("ml-auto text-xs font-medium", run.error ? "text-destructive" : "text-muted-foreground")}>{run.status}</span>
                    </summary>
                    <div className="mt-2 space-y-1 text-xs text-muted-foreground">
                      {run.details.map(detail => <p key={detail}>{detail}</p>)}
                      {run.error && <p className="text-destructive">错误：{run.error}</p>}
                    </div>
                  </details>
                ))}
              </div>
            ) : !loadingRuns && runs ? (
              <p className="text-center text-sm text-muted-foreground">暂无运行记录</p>
            ) : null}
          </CardContent>
        </Card>
      )}
    </div>
  </PageShell>;
}

function statusLabel(status: string) {
  return ({ incomplete: "配置未完成", "pending-test": "待测试", checked: "已验证", ready: "可启用", enabled: "已启用", "schedule-error": "计划异常" } as Record<string, string>)[status] || status;
}
