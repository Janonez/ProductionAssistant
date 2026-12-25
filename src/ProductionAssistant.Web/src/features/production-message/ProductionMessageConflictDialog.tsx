import { useEffect, useMemo, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '../../components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog'
import { handleFloatingOpenAutoFocus } from '../../components/ui/focus'
import { ToggleGroup, ToggleGroupItem } from '../../components/ui/toggle-group'
import type {
  ConflictFieldKey,
  ConflictResolutionChoice,
  StagingRow,
  WriteProductionRowItemResult,
} from './types'

export interface ConflictRowEntry {
  row: StagingRow
  result: WriteProductionRowItemResult
}

export interface ProductionMessageConflictDialogProps {
  open: boolean
  items: ConflictRowEntry[]
  submitting: boolean
  onCancel: () => void
  onConfirm: (
    resolutionsByRowId: Record<string, Partial<Record<ConflictFieldKey, ConflictResolutionChoice>>>,
  ) => void | Promise<void>
}

export function ProductionMessageConflictDialog({
  open,
  items,
  submitting,
  onCancel,
  onConfirm,
}: ProductionMessageConflictDialogProps) {
  const [choices, setChoices] = useState<
    Record<string, Partial<Record<ConflictFieldKey, ConflictResolutionChoice>>>
  >({})

  useEffect(() => {
    if (open) {
      setChoices({})
    }
  }, [open, items])

  const totalConflicts = useMemo(
    () => items.reduce((sum, entry) => sum + (entry.result.conflicts?.length ?? 0), 0),
    [items],
  )

  const resolvedCount = useMemo(() => {
    let count = 0
    for (const entry of items) {
      const rowChoices = choices[entry.row.id]
      for (const conflict of entry.result.conflicts ?? []) {
        const val = rowChoices?.[conflict.field]
        if (val === 'keep_existing' || val === 'use_incoming') {
          count += 1
        }
      }
    }
    return count
  }, [items, choices])

  const remainingCount = totalConflicts - resolvedCount
  const allResolved = totalConflicts > 0 && remainingCount === 0

  function setAllChoices(choice: ConflictResolutionChoice) {
    const next: Record<string, Partial<Record<ConflictFieldKey, ConflictResolutionChoice>>> = {}
    for (const entry of items) {
      const rowChoices: Partial<Record<ConflictFieldKey, ConflictResolutionChoice>> = {}
      for (const conflict of entry.result.conflicts ?? []) {
        rowChoices[conflict.field] = choice
      }
      next[entry.row.id] = rowChoices
    }
    setChoices(next)
  }

  function setFieldChoice(
    rowId: string,
    field: ConflictFieldKey,
    value: string,
  ) {
    if (value !== 'keep_existing' && value !== 'use_incoming') return
    setChoices((prev) => ({
      ...prev,
      [rowId]: {
        ...prev[rowId],
        [field]: value,
      },
    }))
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !submitting) {
          onCancel()
        }
      }}
    >
      <DialogContent
        tabIndex={-1}
        onOpenAutoFocus={(event) => handleFloatingOpenAutoFocus(event)}
        className="max-w-[560px] gap-0 p-0 outline-none"
      >
        <DialogHeader className="border-b border-border px-5 pt-5 pb-3.5 text-left">
          <DialogTitle className="text-base font-semibold">数据库已有同日记录</DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            以下日期在数据库中已有不同数值，请选择保留数据库原值或使用本次新值。
          </DialogDescription>
          <div className="flex items-center gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-xs"
              disabled={submitting}
              onClick={() => setAllChoices('keep_existing')}
            >
              全部保留原值
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-xs"
              disabled={submitting}
              onClick={() => setAllChoices('use_incoming')}
            >
              全部使用新值
            </Button>
          </div>
        </DialogHeader>

        <div className="max-h-[52vh] divide-y divide-border overflow-y-auto px-5">
          {items.map((entry) => {
            const conflicts = entry.result.conflicts ?? []
            const autoFillFields = entry.result.autoFillFields ?? []
            const rowChoices = choices[entry.row.id] ?? {}

            return (
              <div key={entry.row.id} className="py-3.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2 pb-2">
                  <span className="text-sm font-medium text-foreground tabular-nums">
                    {entry.row.date}
                  </span>
                  {autoFillFields.length > 0 && (
                    <span className="text-xs text-muted-foreground">
                      空白列（{autoFillFields.slice(0, 3).join('、')}
                      {autoFillFields.length > 3 ? '等' : ''}）将自动补齐
                    </span>
                  )}
                </div>

                <div className="divide-y divide-border/70">
                  {conflicts.map((conflict) => {
                    const selected = rowChoices[conflict.field] ?? ''
                    return (
                      <div
                        key={conflict.field}
                        className="flex flex-wrap items-center justify-between gap-3 py-2"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="text-xs font-medium text-foreground">
                            {conflict.label}
                          </div>
                          <div className="grid grid-cols-2 gap-3 text-xs">
                            <div className="min-w-0">
                              <span className="text-muted-foreground">数据库原值：</span>
                              <span
                                className="block truncate font-medium text-foreground tabular-nums"
                                title={conflict.existingDisplay}
                              >
                                {conflict.existingDisplay}
                              </span>
                            </div>
                            <div className="min-w-0">
                              <span className="text-muted-foreground">本次消息：</span>
                              <span
                                className="block truncate font-medium text-foreground tabular-nums"
                                title={conflict.incomingDisplay}
                              >
                                {conflict.incomingDisplay}
                              </span>
                            </div>
                          </div>
                        </div>

                        <ToggleGroup
                          type="single"
                          variant="outline"
                          size="sm"
                          aria-label={`${entry.row.date} ${conflict.label}冲突裁决`}
                          value={selected}
                          disabled={submitting}
                          onValueChange={(val) => setFieldChoice(entry.row.id, conflict.field, val)}
                          className="shrink-0"
                        >
                          <ToggleGroupItem
                            value="keep_existing"
                            className="h-7 px-2.5 text-xs data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                          >
                            保留原值
                          </ToggleGroupItem>
                          <ToggleGroupItem
                            value="use_incoming"
                            className="h-7 px-2.5 text-xs data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                          >
                            使用新值
                          </ToggleGroupItem>
                        </ToggleGroup>
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>

        <DialogFooter className="flex-row items-center justify-between border-t border-border px-5 py-3.5 sm:justify-between">
          <span className="text-xs text-muted-foreground tabular-nums">
            {remainingCount > 0 ? `还有 ${remainingCount} 处待选择` : '已全部选择'}
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              onClick={onCancel}
            >
              暂不写入
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!allResolved || submitting}
              onClick={() => onConfirm(choices)}
            >
              {submitting && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
              <span>确认解决并写入 {items.length} 条</span>
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
