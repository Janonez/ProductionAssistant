import { useId, useState } from "react";
import { ArrowLeft, LoaderCircle } from "lucide-react";
import { invoke } from "../../../bridge/index";
import { Alert, AlertDescription, AlertTitle } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { DialogFooter } from "../../../components/ui/dialog";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import type { AutomationTaskCreateProps } from "../automationTaskTypes";

export function NotionFillCreateWizard({ onCreated, onBack, onCancel }: AutomationTaskCreateProps) {
  const nameId = useId();
  const urlId = useId();
  const userId = useId();
  const passId = useId();
  const [step, setStep] = useState<2 | 3>(2);
  const [name, setName] = useState("原材料入库自动填报");
  const [sourcePageUrl, setSourcePageUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function create() {
    setBusy(true);
    setError("");
    try {
      const result = await invoke<{ id: string }>("notionFill.create", {
        name: name.trim(), sourcePageUrl: sourcePageUrl.trim(), username: username.trim(), password,
      });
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
        <p className="text-xs text-muted-foreground">名称用于在自动化任务列表中识别这份填报任务。</p>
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
        <h3 className="text-sm font-semibold">93 系统连接</h3>
        <p className="text-xs text-muted-foreground">凭据只归当前自动填报任务所有，并使用现有 Windows 加密存储。</p>
      </div>
      <div className="grid gap-3">
        <div className="grid gap-2">
          <Label htmlFor={urlId}>材料入库业务页面</Label>
          <Input id={urlId} type="url" value={sourcePageUrl} placeholder="http://服务器/业务页面" autoFocus onChange={event => setSourcePageUrl(event.target.value)} />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-2">
            <Label htmlFor={userId}>93 系统用户名</Label>
            <Input id={userId} value={username} autoComplete="username" onChange={event => setUsername(event.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor={passId}>93 系统密码</Label>
            <Input id={passId} type="password" value={password} autoComplete="new-password" onChange={event => setPassword(event.target.value)} />
          </div>
        </div>
      </div>
      <dl className="divide-y divide-border/80 rounded-lg border border-border/80 px-3 text-xs tabular-nums">
        <div className="flex justify-between py-2"><dt className="text-muted-foreground">填报目标</dt><dd className="font-medium">原材料入库数据库</dd></div>
        <div className="flex justify-between py-2"><dt className="text-muted-foreground">执行时间</dt><dd className="font-medium">每天 00:00 · 填报前一天</dd></div>
        <div className="flex justify-between py-2"><dt className="text-muted-foreground">写入方式</dt><dd className="font-medium">按日期查重，仅新增</dd></div>
      </dl>
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={() => setStep(2)}><ArrowLeft className="size-4" />上一步</Button>
        <Button variant="outline" disabled={busy} onClick={onCancel}>取消</Button>
        <Button disabled={busy || !sourcePageUrl.trim() || !username.trim() || !password} onClick={create}>{busy && <LoaderCircle className="size-4 animate-spin" />}创建任务</Button>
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
