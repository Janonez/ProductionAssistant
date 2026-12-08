import { useId, useState } from "react";
import { ArrowLeft, LoaderCircle } from "lucide-react";
import { invoke } from "../../bridge/index";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { DialogFooter } from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import type { AutomationTaskCreateProps } from "./automationTaskTypes";

export function DailyReportCreateWizard({ onCreated, onBack, onCancel }: AutomationTaskCreateProps) {
  const nameId = useId();
  const timeId = useId();
  const [step, setStep] = useState<2 | 3>(2);
  const [name, setName] = useState("日报任务");
  const [sendTime, setSendTime] = useState("17:30");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function create() {
    setBusy(true);
    setError("");
    try {
      const result = await invoke<{ id: string }>("daily.create", { name: name.trim(), sendTime });
      await onCreated(result);
    } catch (value) {
      setError(value instanceof Error ? value.message : String(value));
    } finally {
      setBusy(false);
    }
  }

  return <div className="space-y-4">
    <WizardProgress current={step} />
    {error && <Alert variant="destructive" role="alert"><AlertTitle>创建失败</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    {step === 2 ? <div className="automation-create-step space-y-4">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">基本信息</h3>
        <p className="text-xs text-muted-foreground">名称用于在自动化任务列表中识别这份日报。</p>
      </div>
      <div className="grid gap-2">
        <Label htmlFor={nameId}>任务名称</Label>
        <Input id={nameId} value={name} autoFocus onChange={event => setName(event.target.value)} />
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={onBack}><ArrowLeft className="size-4" />返回选择类型</Button>
        <Button disabled={!name.trim()} onClick={() => setStep(3)}>下一步</Button>
      </DialogFooter>
    </div> : <div className="automation-create-step space-y-4">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">日报必要配置</h3>
        <p className="text-xs text-muted-foreground">先确定每天的发送时间；消息字段和测试发送在创建后的专用 Tab 中完成。</p>
      </div>
      <div className="grid gap-2">
        <Label htmlFor={timeId}>每天发送时间</Label>
        <Input id={timeId} type="time" className="tabular-nums" value={sendTime} onChange={event => setSendTime(event.target.value)} />
      </div>
      <dl className="divide-y divide-border/80 rounded-lg border border-border/80 px-3 text-xs">
        <div className="flex justify-between py-2"><dt className="text-muted-foreground">任务类型</dt><dd className="font-medium">日报推送</dd></div>
        <div className="flex justify-between py-2"><dt className="text-muted-foreground">创建后继续</dt><dd className="font-medium">消息内容 → 预览与测试</dd></div>
      </dl>
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={() => setStep(2)}><ArrowLeft className="size-4" />上一步</Button>
        <Button variant="outline" disabled={busy} onClick={onCancel}>取消</Button>
        <Button disabled={busy || !sendTime} onClick={create}>{busy && <LoaderCircle className="size-4 animate-spin" />}创建任务</Button>
      </DialogFooter>
    </div>}
  </div>;
}

function WizardProgress({ current }: { current: number }) {
  return <ol className="flex flex-wrap items-center gap-2 text-xs tabular-nums" aria-label="新建任务进度">
    <li><Badge variant="secondary" className="font-normal">1 选择类型</Badge></li>
    <li><Badge variant={current === 2 ? "default" : "secondary"} className="font-normal">2 基本信息</Badge></li>
    <li><Badge variant={current === 3 ? "default" : "outline"} className="font-normal">3 必要配置</Badge></li>
  </ol>;
}
