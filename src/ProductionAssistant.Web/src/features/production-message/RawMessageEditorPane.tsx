import { useEffect, useMemo, useRef } from 'react'
import { Button } from '../../components/ui/button'
import { cn } from '../../components/layout/utils'
import { isChatHeaderLine } from './parser'
import type { EditableFieldKey, ProjectOption, StagingRow } from './types'
import { isRowReady } from './validation'

export type WorkbenchFilterMode = 'all' | 'error' | 'ready'

export interface RawMessageEditorPaneProps {
  text: string
  onTextChange: (nextText: string, isComposing: boolean) => void
  onCompositionCommit: (nextText: string) => void
  rows: StagingRow[]
  stripChatHeader: boolean
  filterMode: WorkbenchFilterMode
  projects: ProjectOption[]
  projectsPending?: boolean
  focusedRowId: string | null
  focusedField: EditableFieldKey | null
  hoveredRowId: string | null
  targetDate?: string
  targetMetric?: string
  onClearTargetDate?: () => void
  onClearText: () => void
  draftSavedAt?: string
  disabled?: boolean
}

const SHARED_TEXT_LAYER_CLASS =
  'px-3.5 py-3 font-sans text-[13px] leading-[1.75] whitespace-pre-wrap break-all [tab-size:4]'

export function RawMessageEditorPane({
  text,
  onTextChange,
  onCompositionCommit,
  rows,
  stripChatHeader,
  filterMode,
  projects,
  projectsPending = false,
  focusedRowId,
  focusedField,
  hoveredRowId,
  targetDate,
  targetMetric,
  onClearTargetDate,
  onClearText,
  draftSavedAt,
  disabled = false,
}: RawMessageEditorPaneProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const backdropRef = useRef<HTMLDivElement | null>(null)
  const composingRef = useRef(false)

  const rowByLineIdx = useMemo(() => {
    const map = new Map<number, StagingRow>()
    for (const row of rows) {
      if (typeof row.lineIdx === 'number') {
        map.set(row.lineIdx, row)
      }
    }
    return map
  }, [rows])

  const lines = useMemo(() => text.split(/\r?\n/), [text])

  // Focus-Driven Provenance: scroll ONLY inside the left editor pane.
  useEffect(() => {
    if (!focusedRowId || !backdropRef.current || !textareaRef.current) return
    const lineEl = backdropRef.current.querySelector<HTMLElement>('[data-provenance-line="focused"]')
    if (!lineEl) return

    const textarea = textareaRef.current
    const backdrop = backdropRef.current
    const maxScroll = Math.max(0, textarea.scrollHeight - textarea.clientHeight)
    const targetTop = Math.max(
      0,
      Math.min(maxScroll, lineEl.offsetTop - textarea.clientHeight / 2 + lineEl.offsetHeight / 2),
    )

    textarea.scrollTop = targetTop
    backdrop.scrollTop = targetTop
  }, [focusedRowId, focusedField])

  function syncScroll() {
    if (!textareaRef.current || !backdropRef.current) return
    backdropRef.current.scrollTop = textareaRef.current.scrollTop
  }

  function renderLineContent(line: string, row: StagingRow | undefined, isFocused: boolean) {
    if (!line) return '\u200B'
    if (!isFocused || !row || !focusedField) return line

    const span = row.spans[focusedField]
    if (!span) return line

    const leadingWs = line.length - line.trimStart().length
    const start = Math.max(0, Math.min(line.length, leadingWs + span.s))
    const end = Math.max(start, Math.min(line.length, leadingWs + span.e))
    if (start === end) return line

    return (
      <>
        {line.slice(0, start)}
        <mark
          data-provenance-token={focusedField}
          className="rounded-xs bg-primary/18 text-foreground"
        >
          {line.slice(start, end)}
        </mark>
        {line.slice(end)}
      </>
    )
  }

  const showTrailingSentinel = text.length === 0 || text.endsWith('\n')

  return (
    <section
      aria-label="原始消息录入区"
      className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-surface-group max-[919px]:max-h-[42vh] min-[920px]:w-[clamp(300px,31%,420px)] min-[920px]:shrink-0 has-[textarea:focus-visible]:shadow-[var(--hig-focus-ring)]"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 px-3.5 py-2.5">
        <h2 className="text-sm font-semibold text-foreground">原始消息</h2>
        <span className="text-xs text-muted-foreground">粘贴即解析</span>
      </div>

      {targetDate && (
        <div
          role="status"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/50 bg-background/60 px-3.5 py-1.5 text-xs text-foreground tabular-nums"
        >
          <span>
            已定位补录日期：<strong>{targetDate}</strong>
            {targetMetric ? `（${targetMetric}）` : ''}
          </span>
          {onClearTargetDate && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={onClearTargetDate}
            >
              恢复默认日期
            </Button>
          )}
        </div>
      )}

      <div className="relative min-h-[180px] flex-1 overflow-hidden bg-transparent">
        <div
          ref={backdropRef}
          aria-hidden="true"
          data-slot="raw-message-backdrop"
          className={cn(
            'pointer-events-none absolute inset-0 overflow-hidden select-none text-foreground',
            SHARED_TEXT_LAYER_CLASS,
          )}
        >
          {lines.map((line, idx) => {
            const isHeader = stripChatHeader && isChatHeaderLine(line)
            const row = rowByLineIdx.get(idx)
            const isFocused = Boolean(row && focusedRowId === row.id)
            const isHovered = Boolean(row && !isFocused && hoveredRowId === row.id)
            const dimmed = Boolean(
              row &&
                filterMode !== 'all' &&
                ((filterMode === 'error' && isRowReady(row, projects, { projectsPending })) ||
                  (filterMode === 'ready' && !isRowReady(row, projects, { projectsPending }))),
            )

            return (
              <div
                key={idx}
                data-line-index={idx}
                data-provenance-line={isFocused ? 'focused' : isHovered ? 'hovered' : undefined}
                data-chat-header={isHeader ? 'true' : undefined}
                style={dimmed ? { opacity: 0.32 } : undefined}
                className={cn(
                  'relative',
                  isHeader && 'text-muted-foreground/70',
                  isFocused && 'rounded-xs bg-primary/8',
                  isHovered && 'rounded-xs bg-accent/60',
                )}
              >
                {isFocused && (
                  <span
                    aria-hidden="true"
                    className="absolute -left-3.5 top-0.5 bottom-0.5 w-[3px] rounded-r bg-primary"
                  />
                )}
                {renderLineContent(line, row, isFocused)}
              </div>
            )
          })}
          {showTrailingSentinel && (
            <div data-trailing-sentinel="true" aria-hidden="true">
              {'\u200B'}
            </div>
          )}
        </div>

        <textarea
          ref={textareaRef}
          data-slot="textarea"
          data-borderless-canvas="true"
          aria-label="原始消息"
          value={text}
          disabled={disabled}
          placeholder="粘贴或输入生产消息，支持多条微信/企微聊天记录…"
          className={cn(
            'relative z-10 h-full w-full resize-none overflow-y-auto overscroll-contain border-0 bg-transparent text-transparent caret-foreground outline-none placeholder:text-muted-foreground/60 selection:bg-primary/20 focus-visible:border-transparent focus-visible:shadow-none disabled:cursor-not-allowed disabled:opacity-50',
            SHARED_TEXT_LAYER_CLASS,
          )}
          onScroll={syncScroll}
          onCompositionStart={() => {
            composingRef.current = true
          }}
          onCompositionEnd={(event) => {
            composingRef.current = false
            onCompositionCommit(event.currentTarget.value)
          }}
          onChange={(event) => {
            onTextChange(event.currentTarget.value, composingRef.current)
          }}
        />
      </div>

      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-t border-border/50 px-3.5 text-xs text-muted-foreground">
        <span className="truncate tabular-nums">
          {draftSavedAt ? '草稿已自动保存' : '支持多条消息与自动纠错'}
          {rows.length > 0 ? ` · ${rows.length} 行` : ''}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2.5 text-xs"
          disabled={!text.trim() || disabled}
          onClick={onClearText}
        >
          清空原文
        </Button>
      </div>
    </section>
  )
}
