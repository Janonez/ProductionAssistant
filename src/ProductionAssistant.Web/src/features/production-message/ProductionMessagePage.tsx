import { useEffect, useId, useMemo, useRef, useState } from "react";
import { CalendarIcon, Check, Plus, RefreshCw } from "lucide-react";
import { zhCN } from "date-fns/locale/zh-CN";
import { invoke } from "../../bridge/index";
import { isOperationAvailable } from "../../app/operationAvailability";
import { useLocalData } from "../../app/LocalData";
import { useActiveRouteParams, usePageActive } from "../../components/layout/HeaderActionsContext";
import { PageShell } from "../../components/layout/PageShell";
import { cn } from "../../components/layout/utils";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Calendar } from "../../components/ui/calendar";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "../../components/ui/input-group";
import { Label } from "../../components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover";
import { RadioGroup, RadioGroupItem } from "../../components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select";
import { Separator } from "../../components/ui/separator";
import { Spinner } from "../../components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/ui/table";
import { Textarea } from "../../components/ui/textarea";
import { formatDate } from "../../lib/calendar";
import type { BindingState, Draft, ImportField, ImportResult } from "../../lib/types";
import { openSettingsRoute } from "../../routes/navigation";
import { GlobalConnectionRefs } from "../settings/GlobalConnectionRefs";
import { SettingsDeepLinkHint } from "../settings/SettingsDeepLinkHint";

const PRODUCTION_STEPS = ["录入消息", "解析确认", "完成"] as const;
const NONE_OPTION = "__none__";

type BusyState = "parse" | "check" | "write";
type ConflictChoice = "keep" | "use";
const HIDDEN_PREVIEW_KEYS = new Set(["raw_message", "message_type", "parser_version", "unit"]);
const NUMERIC_KEYS = new Set(["piece_count", "weight", "sheet_in_stock", "profile_in_stock", "cutting", "welding", "daily_output", "monthly_output", "yearly_output", "monthly_reference", "output_sections"]);
const UNIT_PATTERN = /(公斤|千克|kg|吨|t|张|件|套|节|台|米|m)$/i;
const FIELD_UNITS: Record<string, string> = {
  piece_count: "张", weight: "吨", sheet_in_stock: "吨", profile_in_stock: "吨",
  cutting: "吨", welding: "吨", daily_output: "套", output_sections: "节",
};

function localDate() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}
function errorText(error: unknown) { return error instanceof Error ? error.message : String(error); }
function splitUnit(value: string, fallback = "") {
  const match = value.trim().match(UNIT_PATTERN);
  return { value: match ? value.trim().slice(0, -match[0].length).trim() : value, unit: match?.[0] || fallback };
}
function withUnit(value: string, unit: string) { return value.trim() ? `${value}${unit}` : ""; }
function updateLocalField(field: ImportField, parsedValue: string): ImportField {
  const incoming = splitUnit(parsedValue).value.trim();
  const database = splitUnit(field.databaseValue).value.trim();
  const invalidNumber = field.propertyType === "number" && !Number.isFinite(Number(incoming.replaceAll(",", "")));
  const status = !incoming || invalidNumber ? "exception"
    : !database ? "new"
    : field.propertyType === "number"
      ? Number(incoming.replaceAll(",", "")) === Number(database.replaceAll(",", "")) ? "same" : "confirm"
      : incoming === database ? "same" : "confirm";
  return {
    ...field,
    parsedValue,
    status,
    message: status === "exception" ? `${field.name}的输入值无效` : status === "confirm" ? "与数据库现值不同" : "",
  };
}
function fieldStatus(status: string) {
  return ({ new: "新增", same: "一致", confirm: "待确认", exception: "异常", unchecked: "待检查" } as Record<string, string>)[status] || "异常";
}
function statusBadgeClass(status: string) {
  switch (status) {
    case "new":
      return "pill-new border-transparent bg-secondary text-secondary-foreground";
    case "same":
      return "pill-same border-transparent bg-muted text-muted-foreground";
    case "confirm":
      return "pill-confirm border-amber-500/30 bg-amber-500/12 text-amber-700 dark:text-amber-300";
    default:
      return "pill-exception border-destructive/30 bg-destructive/12 text-destructive";
  }
}

export default function ProductionMessagePage({ serviceReady = true }: { serviceReady?: boolean } = {}) {
  const local = useLocalData();
  const pageActive = usePageActive();
  const routeParams = useActiveRouteParams();
  const [targetDate, setTargetDate] = useState("");
  const [targetMetric, setTargetMetric] = useState("");
  const lastConsumedNavRef = useRef("");
  const [rawMessage, setRawMessage] = useState("");
  const [parsedMessage, setParsedMessage] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [busy, setBusy] = useState<BusyState>();
  const [checkResult, setCheckResult] = useState<ImportResult>();
  const [writeResult, setWriteResult] = useState<ImportResult>();
  const [error, setError] = useState("");
  const [conflictChoices, setConflictChoices] = useState<Record<string, ConflictChoice>>({});
  const [completed, setCompleted] = useState(false);
  const [bindings, setBindings] = useState<BindingState>();
  const [bindingError, setBindingError] = useState("");
  const [requiredMonths, setRequiredMonths] = useState<string[]>([]);
  const [monthlyPlans, setMonthlyPlans] = useState<Record<string, string>>({});
  const [bindingOpen, setBindingOpen] = useState(false);
  const [bindingSelections, setBindingSelections] = useState({ cutting: "", towerDaily: "" });

  const parsed = drafts.length > 0;
  const needsReparse = parsed && rawMessage !== parsedMessage;
  const locked = Boolean(busy) || !serviceReady;
  const canSaveBindings = isOperationAvailable("production.saveBindings");
  useEffect(() => {
    if (!serviceReady) return;
    let active = true;
    local.read<BindingState>("production.getBindings").then((value) => {
      if (!active) return;
      setBindings(value);
      setBindingSelections({ cutting: value.selected.cutting || "", towerDaily: value.selected.towerDaily || "" });
    }).catch((cause) => { if (active) setBindingError(errorText(cause)); });
    return () => { active = false; };
  }, [local, serviceReady]);

  useEffect(() => {
    if (!pageActive || !routeParams.date) return;
    const navKey = routeParams.navToken || routeParams.date;
    if (lastConsumedNavRef.current === navKey) return;
    lastConsumedNavRef.current = navKey;
    setTargetDate(routeParams.date);
    setTargetMetric(routeParams.metric || "");
    if (completed && !rawMessage.trim()) {
      handleNext();
    }
  }, [pageActive, routeParams.date, routeParams.metric, routeParams.navToken, completed, rawMessage]);

  function openBindings() {
    if (bindings) setBindingSelections({ cutting: bindings.selected.cutting || "", towerDaily: bindings.selected.towerDaily || "" });
    setBindingError("");
    setBindingOpen(true);
  }

  async function saveBindings() {
    if (!serviceReady || !canSaveBindings) return;
    setBindingError("");
    try {
      await invoke("production.saveBindings", bindingSelections, 120000);
      const value = await local.read<BindingState>("production.getBindings", undefined, true);
      setBindings(value); setBindingOpen(false);
    } catch (cause) { setBindingError(errorText(cause)); }
  }

  async function check(nextDrafts: Draft[]) {
    setBusy("check"); setError("");
    setConflictChoices({});
    try {
      const result = await invoke<ImportResult>("production.check", {
        drafts: nextDrafts,
        defaultDate: targetDate || localDate(),
      });
      setCheckResult(result);
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(undefined); }
  }

  async function handleParse() {
    if (!rawMessage.trim() || locked) return;
    setBusy("parse"); setError(""); setCompleted(false); setWriteResult(undefined); setCheckResult(undefined); setConflictChoices({});
    try {
      const nextDrafts = await invoke<Draft[]>("production.parse", { text: rawMessage, defaultDate: targetDate || localDate() });
      setDrafts(nextDrafts); setParsedMessage(rawMessage);
      if (!nextDrafts.length) { setError("没有解析到可核对的数据，请检查消息内容后重试。"); return; }
      if (nextDrafts.every((draft) => draft.canWrite)) await check(nextDrafts);
    } catch (cause) {
      setDrafts([]); setCheckResult(undefined); setError(errorText(cause));
    } finally { setBusy((current) => current === "parse" ? undefined : current); }
  }

  async function handleDateChange(draftIndex: number, value: string) {
    const nextDrafts = drafts.map((draft) => draft.index === draftIndex ? { ...draft, businessDate: value, canWrite: Boolean(value), warningText: value ? "" : draft.warningText } : draft);
    setDrafts(nextDrafts); setCheckResult(undefined); setConflictChoices({});
    if (nextDrafts.every((draft) => draft.canWrite)) await check(nextDrafts);
  }

  function handleFieldChange(draftIndex: number, key: string, value: string) {
    const choiceKey = `${draftIndex}:${key}`;
    setDrafts((current) => current.map((draft) => draft.index === draftIndex ? {
      ...draft,
      canWrite: Boolean(draft.businessDate) && draft.kind !== "Unknown",
      fields: { ...draft.fields, [key]: value },
      previewFields: draft.previewFields.map((field) => field.key === key ? { ...field, value } : field),
    } : draft));
    setConflictChoices((current) => Object.fromEntries(Object.entries(current).filter(([choice]) => choice !== choiceKey)));
    setCheckResult((current) => {
      if (!current) return current;
      const items = current.items.map((item) => {
        if (item.index !== draftIndex || !item.fields) return item;
        const fields = item.fields.map((field) => field.key === key ? updateLocalField(field, value) : field);
        const status = fields.some((field) => field.status === "exception") ? "error"
          : fields.some((field) => field.status === "confirm") ? "existing"
          : "ready";
        return { ...item, fields, status };
      });
      return { ...current, items, succeeded: items.every((item) => item.status !== "error") };
    });
  }

  async function write(plans?: Record<string, number>) {
    if (!checkResult || locked) return;
    setBusy("write"); setError("");
    try {
      const result = await invoke<ImportResult>("production.write", { drafts, defaultDate: targetDate || localDate(), overwriteExisting: false, fieldChoices: conflictChoices, monthlyPlans: plans }, 120000);
      setWriteResult(result);
      if (result.requiredMonths.length) { setRequiredMonths(result.requiredMonths); setMonthlyPlans({}); return; }
      if (result.succeeded) setCompleted(true); else setError(result.message || "数据库写入未完成。");
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(undefined); }
  }

  function handleNext() {
    setRawMessage(""); setParsedMessage(""); setDrafts([]); setCheckResult(undefined); setWriteResult(undefined);
    setConflictChoices({}); setCompleted(false); setError("");
  }

  const fields = useMemo(() => drafts.flatMap((draft) => {
    const checked = checkResult?.items.find((item) => item.index === draft.index)?.fields;
    if (checked?.length) return checked
      .filter((field) => !HIDDEN_PREVIEW_KEYS.has(field.key))
      .map((field) => ({ draft, key: field.key, name: field.name, propertyType: field.propertyType, parsedValue: draft.fields[field.key] ?? field.parsedValue, databaseValue: field.databaseValue, status: field.status, message: field.message }));
    return draft.previewFields
      .filter((field) => !HIDDEN_PREVIEW_KEYS.has(field.key))
      .map((field) => ({ draft, key: field.key, name: field.label, propertyType: NUMERIC_KEYS.has(field.key) ? "number" : "", parsedValue: draft.fields[field.key] ?? field.value, databaseValue: "", status: draft.canWrite ? "unchecked" : "exception", message: draft.warningText }));
  }), [drafts, checkResult]);
  const summary = useMemo(() => ({
    newFields: fields.filter((field) => field.status === "new").length,
    same: fields.filter((field) => field.status === "same").length,
    confirm: fields.filter((field) => field.status === "confirm").length,
    exception: fields.filter((field) => field.status === "exception").length,
  }), [fields]);
  const confirmFields = fields.filter((field) => field.status === "confirm");
  const canSubmit = parsed && !needsReparse && !locked && Boolean(checkResult?.succeeded)
    && drafts.every((draft) => draft.canWrite && Boolean(draft.businessDate))
    && fields.every((field) => field.status !== "exception" && field.status !== "unchecked")
    && confirmFields.every((field) => Boolean(conflictChoices[`${field.draft.index}:${field.key}`]));

  const step = completed ? 3 : parsed ? 2 : 1;

  return <PageShell data-shadcn-surface="">
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Badge variant="secondary" role="status" aria-label="生产消息入库进度" className="font-normal tabular-nums">第 {step} 步 · {PRODUCTION_STEPS[step - 1]}</Badge>
      <Button type="button" variant="outline" size="sm" aria-haspopup="dialog" disabled={locked} onClick={openBindings}>数据库绑定</Button>
    </div>

    {completed ? <Card className="w-full max-w-3xl border-border/80 py-6 text-center shadow-xs">
      <CardHeader>
        <div className="complete-icon mx-auto mb-1 flex size-11 items-center justify-center rounded-full bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
          <Check aria-hidden="true" className="size-5" />
        </div>
        <CardTitle><h2>入库完成</h2></CardTitle>
        <CardDescription className="tabular-nums">{writeResult?.message || `${drafts.length} 条消息已写入数据库`}</CardDescription>
      </CardHeader>
      <CardContent>
        <Button onClick={handleNext}>录入下一条</Button>
      </CardContent>
    </Card> : <Card className="@container/message gap-0 overflow-hidden border-border/80 py-0 shadow-xs">
      <CardContent className="grid min-w-0 px-0 @min-[880px]/message:grid-cols-[minmax(0,2fr)_auto_minmax(0,3fr)]">
        <section className="message-pane flex min-w-0 flex-col gap-5 p-6">
          <div>
            <h2 className="text-[15px] font-semibold leading-snug">原始消息</h2>
            <p className="mt-1.5 text-sm text-muted-foreground">输入生产消息，系统将自动解析并检查已有数据。</p>
          </div>
          {targetDate && (
            <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 text-xs text-foreground tabular-nums">
              <span>
                已定位补录日期：<strong>{targetDate}</strong>
                {targetMetric ? `（${targetMetric}）` : ""}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs"
                onClick={() => { setTargetDate(""); setTargetMetric(""); }}
              >
                恢复默认日期
              </Button>
            </div>
          )}
          <Textarea className="message-textarea min-h-[260px] flex-1 resize-none" aria-label="原始消息" value={rawMessage} disabled={Boolean(busy)} onChange={(event) => setRawMessage(event.target.value)} placeholder="请输入生产消息" />
          <Button className="self-end" disabled={!rawMessage.trim() || locked} onClick={handleParse}>
            {parsed && <RefreshCw className="size-4" />}
            <span>{busy === "parse" ? "正在解析…" : parsed ? "重新解析" : "解析消息"}</span>
          </Button>
        </section>

        <Separator className="@min-[880px]/message:hidden" />
        <Separator orientation="vertical" className="hidden self-stretch @min-[880px]/message:block" />

        <section className="review-pane flex min-w-0 flex-col">
          {!parsed ? <>
            <div className="flex items-center justify-between gap-3 border-b border-border/80 px-6 py-4">
              <h2 className="text-[15px] font-semibold leading-snug">解析结果</h2>
            </div>
            <div className="space-y-4 p-6">
              {busy === "parse" ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />正在解析消息…</p> : <p className="text-sm text-muted-foreground">解析消息后，数据库检查结果将在这里显示。</p>}
              {bindings?.configured === false && !bindingError && (
                <SettingsDeepLinkHint
                  item="teable"
                  message="尚未配置 Teable 数据库连接，请先在设置中完成配置。"
                />
              )}
              {(bindingError || (bindings && bindings.configured !== false && (!bindings.cutting.bound || !bindings.towerDaily.bound))) && (
                <Alert variant={bindingError ? "destructive" : "default"} className="pm-notice" role="alert">
                  <AlertDescription>{bindingError || "数据库已变更，请点击右上角“数据库绑定”重新选择下料和塔筒主数据库。"}</AlertDescription>
                </Alert>
              )}
            </div>
          </> : <>
            <div className="review-header flex flex-wrap items-center justify-between gap-3 border-b border-border/80 px-6 py-4">
              <h2 className="text-[15px] font-semibold leading-snug">解析结果</h2>
              <div className="review-summary flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
                <span>新增<strong className="ml-1 font-semibold text-foreground">{summary.newFields}</strong></span>
                <span aria-hidden="true">·</span>
                <span>一致<strong className="ml-1 font-semibold text-foreground">{summary.same}</strong></span>
                <span aria-hidden="true">·</span>
                <span>待确认<strong className="ml-1 font-semibold text-foreground">{summary.confirm}</strong></span>
                <span aria-hidden="true">·</span>
                <span>异常<strong className="ml-1 font-semibold text-foreground">{summary.exception}</strong></span>
              </div>
            </div>
            <div className="date-groups divide-y divide-border/80">
              {drafts.map((draft) => {
                const draftFields = fields.filter((field) => field.draft.index === draft.index);
                const draftConfirmFields = draftFields.filter((field) => field.status === "confirm");
                const draftResult = checkResult ? { ...checkResult, items: checkResult.items.filter((item) => item.index === draft.index) } : undefined;
                return <section className="date-group space-y-4 px-6 py-5" data-business-date={draft.businessDate} key={draft.index}>
                  <div className="identity-section grid gap-4 sm:grid-cols-2">
                    <div className="identity-field min-w-0">
                      <DraftDatePicker label="日期" value={draft.businessDate || ""} disabled={locked} onChange={(value) => handleDateChange(draft.index, value)} />
                    </div>
                    <div className="identity-field grid min-w-0 gap-2">
                      <Label htmlFor={`type-display-${draft.index}`}>业务 / 产线</Label>
                      <Input id={`type-display-${draft.index}`} className="field-input" value={draft.typeDisplay || ""} readOnly disabled={locked} />
                    </div>
                  </div>
                  <MatchStatus busy={busy === "check"} result={draftResult} error={error} needsReparse={needsReparse} invalidCount={draft.canWrite ? 0 : 1} fieldStatuses={draftFields.map((field) => field.status)} />
                  <div className="space-y-2">
                    <div className="text-xs font-medium text-muted-foreground">数据字段</div>
                    <div className="min-w-0 overflow-hidden rounded-lg border border-border/80">
                      <Table className="field-table tabular-nums">
                        <TableHeader>
                          <TableRow className="border-border/80 hover:bg-transparent">
                            <TableHead>字段</TableHead>
                            <TableHead>本次解析值</TableHead>
                            <TableHead>数据库值</TableHead>
                            <TableHead className="text-right">状态</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {draftFields.map((field) => {
                            const parsedField = splitUnit(field.parsedValue, field.propertyType === "number" ? FIELD_UNITS[field.key] || "" : "");
                            const choiceKey = `${field.draft.index}:${field.key}`;
                            return <TableRow className="field-row border-border/80" key={choiceKey}>
                              <TableCell className="field-name font-medium">{field.name}</TableCell>
                              <TableCell className="field-editor min-w-[140px]">
                                {parsedField.unit ? <InputGroup className="input-unit-wrap h-8">
                                  <InputGroupInput
                                    className="compact-input tabular-nums"
                                    value={parsedField.value}
                                    disabled={locked}
                                    aria-label={field.name}
                                    aria-invalid={field.status === "exception"}
                                    onChange={(event) => handleFieldChange(field.draft.index, field.key, withUnit(event.target.value, parsedField.unit))}
                                    onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
                                  />
                                  <InputGroupAddon align="inline-end"><InputGroupText>{parsedField.unit}</InputGroupText></InputGroupAddon>
                                </InputGroup> : <Input
                                  className="compact-input h-8 tabular-nums"
                                  value={parsedField.value}
                                  disabled={locked}
                                  aria-label={field.name}
                                  aria-invalid={field.status === "exception"}
                                  onChange={(event) => handleFieldChange(field.draft.index, field.key, withUnit(event.target.value, parsedField.unit))}
                                  onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
                                />}
                              </TableCell>
                              <TableCell className="database-value text-muted-foreground tabular-nums">{field.databaseValue || "—"}</TableCell>
                              <TableCell className="field-status text-right">
                                {field.status !== "unchecked" && (
                                  <Badge variant="outline" title={field.message} className={cn("font-normal", statusBadgeClass(field.status))}>
                                    {fieldStatus(field.status)}
                                  </Badge>
                                )}
                              </TableCell>
                            </TableRow>;
                          })}
                        </TableBody>
                      </Table>
                    </div>
                  </div>
                  {draftConfirmFields.length > 0 && <section className="conflict-section space-y-2" aria-label={`${draft.businessDate} 待确认字段`}>
                    <div className="text-xs font-medium text-muted-foreground">待确认字段</div>
                    <div className="divide-y divide-border/80 rounded-lg border border-border/80">
                      {draftConfirmFields.map((field) => {
                        const choiceKey = `${field.draft.index}:${field.key}`;
                        return <div className="conflict-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3" key={choiceKey}>
                          <div className="conflict-message min-w-0 space-y-0.5">
                            <div className="text-sm font-medium">{field.name}</div>
                            <div className="text-xs text-muted-foreground">原值与新值不同，请选择保留项。</div>
                          </div>
                          <RadioGroup
                            className="conflict-options flex flex-wrap items-center gap-2"
                            value={conflictChoices[choiceKey] ?? ""}
                            onValueChange={(value) => setConflictChoices((current) => ({ ...current, [choiceKey]: value as ConflictChoice }))}
                          >
                            <Label className="cursor-pointer gap-2 rounded-md border border-border/80 px-3 py-1.5 text-xs font-normal tabular-nums has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/8">
                              <RadioGroupItem value="keep" aria-label={`${field.name} 原值`} />
                              <span><small className="mr-1 text-muted-foreground">原值</small><strong className="font-semibold">{field.databaseValue || "—"}</strong></span>
                            </Label>
                            <Label className="cursor-pointer gap-2 rounded-md border border-border/80 px-3 py-1.5 text-xs font-normal tabular-nums has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/8">
                              <RadioGroupItem value="use" aria-label={`${field.name} 新值`} />
                              <span><small className="mr-1 text-muted-foreground">新值</small><strong className="font-semibold">{field.parsedValue || "—"}</strong></span>
                            </Label>
                          </RadioGroup>
                        </div>;
                      })}
                    </div>
                  </section>}
                </section>;
              })}
            </div>
            <div className="review-footer flex flex-wrap items-center justify-between gap-3 border-t border-border/80 px-6 py-4">
              <span className="review-footer-text text-sm text-muted-foreground tabular-nums">{drafts.length > 1 ? `本次共 ${drafts.length} 条消息，将整批写入数据库。` : "确认后将把本次解析结果写入数据库。"}</span>
              <Button className="confirm-button" disabled={!canSubmit} onClick={() => write()}>{busy === "write" ? "正在入库…" : "确认入库"}</Button>
            </div>
          </>}
        </section>
      </CardContent>
    </Card>}

    <MonthlyPlanDialog
      months={requiredMonths}
      values={monthlyPlans}
      setValues={setMonthlyPlans}
      close={() => setRequiredMonths([])}
      submit={(plans) => { setRequiredMonths([]); write(plans); }}
    />
    {bindingOpen && bindings && <BindingDialog
      open={bindingOpen}
      state={bindings}
      selections={bindingSelections}
      setSelections={setBindingSelections}
      error={bindingError}
      canSave={canSaveBindings}
      close={() => setBindingOpen(false)}
      save={saveBindings}
    />}
  </PageShell>;
}

function DraftDatePicker({ label, value, disabled, onChange }: {
  label: string;
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const parsed = value ? new Date(`${value}T12:00:00`) : undefined;
  const selected = parsed && formatDate(parsed) === value ? parsed : undefined;
  return <div className="grid min-w-0 gap-2">
    <Label htmlFor={id}>{label}</Label>
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          disabled={disabled}
          aria-label={label}
          className="date-picker-trigger w-full justify-between font-normal tabular-nums"
        >
          <span className={selected ? undefined : "text-muted-foreground"}>{selected ? value.replaceAll("-", "/") : "请选择日期"}</span>
          <CalendarIcon className="size-4 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start" aria-label={`选择${label}`}>
        <Calendar
          mode="single"
          required
          selected={selected}
          defaultMonth={selected}
          autoFocus
          locale={zhCN}
          disabled={disabled}
          labels={{ labelDayButton: (date) => formatDate(date), labelNext: () => "下一月", labelPrevious: () => "上一月" }}
          onSelect={(date) => { if (date) { onChange(formatDate(date)); setOpen(false); } }}
        />
      </PopoverContent>
    </Popover>
  </div>;
}

function MatchStatus({ busy, result, error, needsReparse, invalidCount, fieldStatuses }: { busy: boolean; result?: ImportResult; error: string; needsReparse: boolean; invalidCount: number; fieldStatuses: string[] }) {
  if (busy) return <div className="match-status flex items-center gap-2 rounded-lg border border-border/80 bg-muted/50 px-3 py-2 text-sm text-muted-foreground tabular-nums" role="status" aria-live="polite"><Spinner className="size-4" /><span className="match-status-copy">正在检查已有数据…</span></div>;
  if (needsReparse) return <div className="match-status match-status-error flex items-center gap-2 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-sm text-destructive tabular-nums" role="alert"><span className="new-record-icon font-semibold">!</span><span className="match-status-copy">原始消息已修改，请重新解析</span></div>;
  if (invalidCount) return <div className="match-status match-status-error flex items-center gap-2 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-sm text-destructive tabular-nums" role="alert"><span className="new-record-icon font-semibold">!</span><span className="match-status-copy">本批有 {invalidCount} 条异常，已停止检查和入库</span></div>;
  if (error) return <div className="match-status match-status-error flex items-center gap-2 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-sm text-destructive tabular-nums" role="alert"><span className="new-record-icon font-semibold">!</span><span className="match-status-copy">检查失败：{error}</span></div>;
  const existing = result?.items.some((item) => item.status === "existing" || item.status === "conflict");
  const has = (status: string) => fieldStatuses.includes(status);
  const allSame = fieldStatuses.length > 0 && fieldStatuses.every((status) => status === "same");
  const tone = has("exception") || (result && !result.succeeded && fieldStatuses.length === 0) ? "match-status-error"
    : has("confirm") ? "match-status-warning"
    : allSame ? "match-status-neutral"
    : "";
  const toneClass = tone === "match-status-error"
    ? "border-destructive/25 bg-destructive/10 text-destructive"
    : tone === "match-status-warning"
      ? "border-amber-500/25 bg-amber-500/12 text-amber-700 dark:text-amber-300"
      : tone === "match-status-neutral"
        ? "border-border/80 bg-muted/60 text-muted-foreground"
        : "border-emerald-500/25 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300";
  const text = has("exception") ? "存在异常，不能入库"
    : has("unchecked") ? "字段已修改，等待检查"
    : has("confirm") ? "已找到对应记录，有字段待确认"
    : has("new") ? (existing || has("same") ? "已找到对应记录，将补充空字段" : "未找到对应记录，将新建")
    : allSame ? "已找到对应记录，数据一致"
    : result && !result.succeeded ? "数据库检查未通过"
    : "等待检查数据库数据";
  const checked = Boolean(result) && !has("exception") && !has("confirm") && !has("unchecked");
  return <div className={cn("match-status flex items-center gap-2 rounded-lg border px-3 py-2 text-sm tabular-nums", tone, toneClass)} role={tone === "match-status-error" ? "alert" : "status"} aria-live="polite">
    {checked ? <span className="match-check inline-flex size-4 items-center justify-center"><Check className="size-4" /></span> : tone ? <span className="new-record-icon font-semibold">!</span> : <Plus className="size-4" />}
    <span className="match-status-copy">{text}</span>
  </div>;
}

function MonthlyPlanDialog({ months, values, setValues, close, submit }: { months: string[]; values: Record<string, string>; setValues: (value: Record<string, string>) => void; close: () => void; submit: (value: Record<string, number>) => void }) {
  const parsed = Object.fromEntries(months.map((month) => [month, Number(values[month])]));
  const valid = months.length > 0 && months.every((month) => values[month]?.trim() && Number.isFinite(parsed[month]) && parsed[month] >= 0);
  return <Dialog open={months.length > 0} onOpenChange={(open) => { if (!open) close(); }}>
    <DialogContent aria-modal="true" aria-labelledby="monthly-plan-title" className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle id="monthly-plan-title">补充下料月计划</DialogTitle>
        <DialogDescription>独立月计划库中没有该月份记录，请填写计划下料（吨）。</DialogDescription>
      </DialogHeader>
      <div className="grid gap-4 py-1">
        {months.map((month) => <div key={month} className="grid gap-2">
          <Label htmlFor={`monthly-plan-${month}`} className="tabular-nums">{month}</Label>
          <InputGroup>
            <InputGroupInput
              id={`monthly-plan-${month}`}
              type="number"
              min="0"
              className="tabular-nums"
              value={values[month] || ""}
              onChange={(event) => setValues({ ...values, [month]: event.target.value })}
            />
            <InputGroupAddon align="inline-end"><InputGroupText>吨</InputGroupText></InputGroupAddon>
          </InputGroup>
        </div>)}
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={close}>取消</Button>
        <Button disabled={!valid} onClick={() => submit(parsed)}>创建并继续</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

function BindingSelect({ label, value, options, placeholder, disabled, allowEmpty, emptyLabel, onChange }: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  placeholder: string;
  disabled?: boolean;
  allowEmpty?: boolean;
  emptyLabel?: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const selectValue = allowEmpty ? (value || NONE_OPTION) : value;
  return <div className="grid min-w-0 gap-2">
    <Label htmlFor={id}>{label}</Label>
    <Select
      value={selectValue}
      onValueChange={(next) => onChange(allowEmpty && next === NONE_OPTION ? "" : next)}
      disabled={disabled}
    >
      <SelectTrigger id={id} aria-label={label} className="w-full">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent position="popper" className="min-w-(--radix-select-trigger-width)">
        {allowEmpty && <SelectItem value={NONE_OPTION}>{emptyLabel ?? placeholder}</SelectItem>}
        {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  </div>;
}

function BindingDialog({ open, state, selections, setSelections, error, canSave, close, save }: { open: boolean; state: BindingState; selections: { cutting: string; towerDaily: string }; setSelections: (value: { cutting: string; towerDaily: string }) => void; error: string; canSave: boolean; close: () => void; save: () => void }) {
  const sources = state.sources ?? [];
  const businessSections = state.businessSections ?? [];
  const [cuttingBusiness, setCuttingBusiness] = useState(sources.find((source) => source.id === selections.cutting)?.businessSection || "");
  const [towerBusiness, setTowerBusiness] = useState(sources.find((source) => source.id === selections.towerDaily)?.businessSection || "");
  const sourcesFor = (business: string) => state.usesBusinessSections ? sources.filter((source) => source.businessSection === business) : sources;
  return <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) close(); }}>
    <DialogContent aria-modal="true" aria-labelledby="binding-title" className="pm-binding-dialog sm:max-w-md">
      <DialogHeader>
        <DialogTitle id="binding-title">数据库绑定</DialogTitle>
        <DialogDescription>只绑定每日主数据库。月累计和年累计由软件查询计算；下料月计划库通过主库的 Relation 自动识别。</DialogDescription>
      </DialogHeader>
      <div className="grid gap-4 py-1">
        {state.usesBusinessSections && <BindingSelect
          label="下料业务板块"
          value={cuttingBusiness}
          placeholder="不处理下料消息"
          allowEmpty
          emptyLabel="不处理下料消息"
          options={businessSections.map((value) => ({ value, label: value }))}
          onChange={(value) => { setCuttingBusiness(value); setSelections({ ...selections, cutting: "" }); }}
        />}
        <BindingSelect
          label="下料主数据库"
          value={selections.cutting}
          placeholder="不处理下料消息"
          allowEmpty
          emptyLabel="不处理下料消息"
          disabled={state.usesBusinessSections && !cuttingBusiness}
          options={sourcesFor(cuttingBusiness).map((source) => ({ value: source.id, label: source.name }))}
          onChange={(value) => setSelections({ ...selections, cutting: value })}
        />
        {state.usesBusinessSections && <BindingSelect
          label="塔筒业务板块"
          value={towerBusiness}
          placeholder="请选择业务板块"
          options={businessSections.map((value) => ({ value, label: value }))}
          onChange={(value) => { setTowerBusiness(value); setSelections({ ...selections, towerDaily: "" }); }}
        />}
        <BindingSelect
          label="塔筒产线主数据库"
          value={selections.towerDaily}
          placeholder="请选择具体数据库"
          disabled={state.usesBusinessSections && !towerBusiness}
          options={sourcesFor(towerBusiness).map((source) => ({ value: source.id, label: source.name }))}
          onChange={(value) => setSelections({ ...selections, towerDaily: value })}
        />
        {error && <Alert variant="destructive" className="pm-notice" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
        <GlobalConnectionRefs
          connectionIds={["teable"]}
          onOpenSettings={(item) => {
            close();
            openSettingsRoute({ item });
          }}
        />
      </div>
      <DialogFooter className="items-center">
        {!canSave && <span id="binding-save-unavailable" className="mr-auto min-w-0 text-sm text-muted-foreground">当前版本暂不支持在此保存绑定</span>}
        <Button variant="outline" onClick={close}>取消</Button>
        <Button aria-describedby={canSave ? undefined : "binding-save-unavailable"} disabled={!canSave || !selections.towerDaily} onClick={save}>保存绑定</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
