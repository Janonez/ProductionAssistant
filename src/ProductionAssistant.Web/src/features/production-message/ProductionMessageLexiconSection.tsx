import { useMemo, useState } from 'react'
import { AlertTriangle, RefreshCw, Search, Trash2, X } from 'lucide-react'
import { SectionHeader } from '../../components/layout/SectionHeader'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs'
import {
  removeAliasEntry,
  removeStopwordEntry,
  shouldOfferAliasMemory,
  updateAliasTarget,
  upsertProjectAlias,
  upsertShiftAlias,
  upsertStopword,
} from './lexicon-helpers'
import type { AliasEntry, LexiconScope, ProductionMessageLexicon } from './lexicon-types'
import { normalizeAliasKey } from './normalization'
import { SHIFT_OPTIONS, type ProjectOption, type ShiftValue } from './types'

export interface ProductionMessageLexiconSectionProps {
  lexicon: ProductionMessageLexicon
  lexiconLoadFailed?: boolean
  projects: ProjectOption[]
  serviceReady?: boolean
  onMutateLexicon?: (
    mutator: (current: ProductionMessageLexicon) => ProductionMessageLexicon,
  ) => Promise<void> | void
  onRetryLoadLexicon?: () => Promise<void> | void
}

function formatShortDate(iso?: string): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${m}/${day}`
}

function scopeLabel(scope: LexiconScope): string {
  if (scope === 'project') return '项目'
  if (scope === 'shift') return '排班'
  return '业务'
}

export function ProductionMessageLexiconSection({
  lexicon,
  lexiconLoadFailed = false,
  projects,
  serviceReady = true,
  onMutateLexicon,
  onRetryLoadLexicon,
}: ProductionMessageLexiconSectionProps) {
  const [tab, setTab] = useState<'aliases' | 'stopwords'>('aliases')
  const [search, setSearch] = useState('')
  const [retrying, setRetrying] = useState(false)

  const [newScope, setNewScope] = useState<'project' | 'shift'>('project')
  const [newAliasRaw, setNewAliasRaw] = useState('')
  const [newTargetId, setNewTargetId] = useState('')
  const [aliasFormHint, setAliasFormHint] = useState('')

  const [newStopwordRaw, setNewStopwordRaw] = useState('')
  const [stopwordHint, setStopwordHint] = useState('')

  const projectById = useMemo(
    () => new Map(projects.map((p) => [p.id, p])),
    [projects],
  )

  const query = search.trim().toLowerCase()

  const filteredAliases = useMemo(() => {
    if (!query) return lexicon.aliases
    return lexicon.aliases.filter((entry) => {
      const liveProjectName =
        entry.scope === 'project' ? (projectById.get(entry.targetId)?.name ?? '') : ''
      return (
        entry.rawSample.toLowerCase().includes(query) ||
        entry.targetLabelSnapshot.toLowerCase().includes(query) ||
        liveProjectName.toLowerCase().includes(query)
      )
    })
  }, [lexicon.aliases, projectById, query])

  const filteredStopwords = useMemo(() => {
    if (!query) return lexicon.stopwords
    return lexicon.stopwords.filter((entry) =>
      entry.rawSample.toLowerCase().includes(query),
    )
  }, [lexicon.stopwords, query])

  async function handleRetryLoad() {
    if (!onRetryLoadLexicon || retrying) return
    setRetrying(true)
    try {
      await onRetryLoadLexicon()
    } finally {
      setRetrying(false)
    }
  }

  function handleAddAlias() {
    const trimmed = newAliasRaw.trim()
    if (!trimmed) {
      setAliasFormHint('请输入需要记住的简称')
      return
    }
    if (!newTargetId) {
      setAliasFormHint(newScope === 'project' ? '请选择映射项目' : '请选择标准排班')
      return
    }

    if (newScope === 'project') {
      const target = projectById.get(newTargetId)
      if (!target) {
        setAliasFormHint('所选项目不存在，请先刷新项目缓存')
        return
      }
      if (!shouldOfferAliasMemory(trimmed, target)) {
        setAliasFormHint('该文本与标准项目全称或工作令一致，无需添加别名')
        return
      }
      setAliasFormHint('')
      setNewAliasRaw('')
      void onMutateLexicon?.((cur) => upsertProjectAlias(cur, trimmed, target).lexicon)
      return
    }

    if (!(SHIFT_OPTIONS as readonly string[]).includes(newTargetId)) {
      setAliasFormHint('请选择有效排班（双班 / 单班 / 无）')
      return
    }
    const normShift = normalizeAliasKey(trimmed, { stripProjectSuffix: false })
    if (!normShift || normShift === newTargetId) {
      setAliasFormHint('该文本与标准排班名称一致，无需添加别名')
      return
    }
    setAliasFormHint('')
    setNewAliasRaw('')
    void onMutateLexicon?.(
      (cur) => upsertShiftAlias(cur, trimmed, newTargetId as ShiftValue).lexicon,
    )
  }

  function handleAddStopword() {
    const trimmed = newStopwordRaw.trim()
    if (!trimmed || !normalizeAliasKey(trimmed, { stripProjectSuffix: false })) {
      setStopwordHint('请输入有效的忽略词')
      return
    }
    setStopwordHint('')
    setNewStopwordRaw('')
    void onMutateLexicon?.((cur) => upsertStopword(cur, trimmed).lexicon)
  }

  function renderTargetCell(entry: AliasEntry) {
    if (entry.scope === 'project') {
      const liveProject = projectById.get(entry.targetId)
      const stale = !liveProject

      return (
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <select
            aria-label={`修改别名「${entry.rawSample}」的目标`}
            value={liveProject ? entry.targetId : ''}
            onChange={(event) => {
              const nextProj = projectById.get(event.target.value)
              if (!nextProj) return
              void onMutateLexicon?.((cur) =>
                updateAliasTarget(cur, entry.id, nextProj.id, nextProj.name),
              )
            }}
            className="h-7 min-w-0 flex-1 rounded-md border border-border bg-input px-2 text-xs text-foreground outline-none transition-[border-color,box-shadow] focus-visible:border-[var(--hig-focus-border-input)] focus-visible:shadow-[var(--hig-focus-ring-input)]"
          >
            {stale && (
              <option value="">{entry.targetLabelSnapshot || '选择目标项目'}</option>
            )}
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          {stale && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded border border-warning/30 bg-warning/15 px-1.5 py-0.5 text-[11px] text-warn-text">
              <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
              <span>主数据已失效</span>
            </span>
          )}
        </div>
      )
    }

    if (entry.scope === 'shift') {
      return (
        <select
          aria-label={`修改别名「${entry.rawSample}」的目标`}
          value={(SHIFT_OPTIONS as readonly string[]).includes(entry.targetId) ? entry.targetId : ''}
          onChange={(event) => {
            const nextShift = event.target.value
            if (!nextShift) return
            void onMutateLexicon?.((cur) =>
              updateAliasTarget(cur, entry.id, nextShift, nextShift),
            )
          }}
          className="h-7 w-[110px] rounded-md border border-border bg-input px-2 text-xs text-foreground outline-none transition-[border-color,box-shadow] focus-visible:border-[var(--hig-focus-border-input)] focus-visible:shadow-[var(--hig-focus-ring-input)]"
        >
          {!(SHIFT_OPTIONS as readonly string[]).includes(entry.targetId) && (
            <option value="">{entry.targetLabelSnapshot || '选择排班'}</option>
          )}
          {SHIFT_OPTIONS.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      )
    }

    return (
      <span className="min-w-0 flex-1 truncate text-xs text-foreground">
        {entry.targetLabelSnapshot || entry.targetId}
      </span>
    )
  }

  return (
    <section aria-label="解析词库">
      <div className="mb-2 flex min-h-7 items-center justify-between gap-3">
        <SectionHeader as="h3" title="解析词库" className="mb-0" />
        <Tabs
          value={tab}
          onValueChange={(value) => setTab(value as 'aliases' | 'stopwords')}
        >
          <TabsList className="h-7" aria-label="解析词库分类切换">
            <TabsTrigger value="aliases" className="h-6 px-2.5 text-xs tabular-nums">
              别名映射 {lexicon.aliases.length}
            </TabsTrigger>
            <TabsTrigger value="stopwords" className="h-6 px-2.5 text-xs tabular-nums">
              忽略词 {lexicon.stopwords.length}
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      <div className="overflow-hidden rounded-xl border border-border bg-surface-group">
        {lexiconLoadFailed && (
          <div
            role="status"
            className="flex items-center justify-between gap-2 border-b border-warning/30 bg-warning/12 px-4 py-2 text-xs text-warn-text"
          >
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
              <span>词库加载失败，当前展示可能不完整</span>
            </span>
            {onRetryLoadLexicon && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 shrink-0 px-2 text-xs"
                disabled={!serviceReady || retrying}
                onClick={handleRetryLoad}
              >
                <RefreshCw className="mr-1 size-3" aria-hidden="true" />
                <span>重新加载</span>
              </Button>
            )}
          </div>
        )}

        <div className="flex items-center gap-2 border-b border-border px-4 py-2">
          <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <Input
            type="text"
            aria-label="搜索词库"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={tab === 'aliases' ? '搜索简称或映射目标…' : '搜索忽略词…'}
            className="h-7 border-0 bg-transparent px-0 text-xs shadow-none focus-visible:shadow-none"
          />
          {search && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="清空词库搜索"
              className="size-6 shrink-0 text-muted-foreground"
              onClick={() => setSearch('')}
            >
              <X className="size-3" />
            </Button>
          )}
        </div>

        <Tabs value={tab}>
          <TabsContent value="aliases" className="m-0">
            <div className="border-b border-border px-4 py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="作用域"
                  value={newScope}
                  onChange={(event) => {
                    setNewScope(event.target.value as 'project' | 'shift')
                    setNewTargetId('')
                    setAliasFormHint('')
                  }}
                  className="h-7 w-[78px] shrink-0 rounded-md border border-border bg-input px-2 text-xs text-foreground outline-none transition-[border-color,box-shadow] focus-visible:border-[var(--hig-focus-border-input)] focus-visible:shadow-[var(--hig-focus-ring-input)]"
                >
                  <option value="project">项目</option>
                  <option value="shift">排班</option>
                </select>

                <Input
                  type="text"
                  aria-label="新增简称"
                  value={newAliasRaw}
                  onChange={(event) => {
                    setNewAliasRaw(event.target.value)
                    if (aliasFormHint) setAliasFormHint('')
                  }}
                  placeholder={newScope === 'project' ? '输入简称，如 新港二期' : '输入排班别称，如 两班'}
                  className="h-7 min-w-[130px] flex-1 bg-input px-2 text-xs"
                />

                <select
                  aria-label="选择映射目标"
                  value={newTargetId}
                  onChange={(event) => {
                    setNewTargetId(event.target.value)
                    if (aliasFormHint) setAliasFormHint('')
                  }}
                  className="h-7 w-[170px] shrink-0 rounded-md border border-border bg-input px-2 text-xs text-foreground outline-none transition-[border-color,box-shadow] focus-visible:border-[var(--hig-focus-border-input)] focus-visible:shadow-[var(--hig-focus-ring-input)]"
                >
                  <option value="">{newScope === 'project' ? '选择项目' : '选择排班'}</option>
                  {newScope === 'project'
                    ? projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))
                    : SHIFT_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                </select>

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 shrink-0 px-2.5 text-xs"
                  onClick={handleAddAlias}
                >
                  添加
                </Button>
              </div>
              {aliasFormHint && (
                <div className="mt-1.5 text-xs text-warn-text" role="status">
                  {aliasFormHint}
                </div>
              )}
            </div>

            {filteredAliases.length === 0 ? (
              <div className="px-4 py-5 text-center text-xs text-muted-foreground">
                {lexicon.aliases.length === 0
                  ? '暂无已记住的简称映射，在录入核对时选择项目后会自动沉淀到这里'
                  : '没有匹配的别名记录'}
              </div>
            ) : (
              <div className="max-h-[240px] divide-y divide-border overflow-y-auto overscroll-contain">
                {filteredAliases.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex flex-wrap items-center gap-2 px-4 py-2 text-xs"
                  >
                    <span className="shrink-0 rounded border border-border bg-background px-1.5 py-0.5 text-[11px] text-muted-foreground">
                      {scopeLabel(entry.scope)}
                    </span>
                    <span className="max-w-[120px] shrink-0 truncate font-medium text-foreground" title={entry.rawSample}>
                      {entry.rawSample}
                    </span>
                    <span className="shrink-0 text-muted-foreground">→</span>
                    {renderTargetCell(entry)}
                    <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                      {entry.hitCount} 次 · {formatShortDate(entry.lastHitAt)}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`删除别名「${entry.rawSample}」`}
                      className="size-6 shrink-0 text-muted-foreground hover:text-danger-text"
                      onClick={() =>
                        void onMutateLexicon?.((cur) => removeAliasEntry(cur, entry.id))
                      }
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="stopwords" className="m-0">
            <div className="border-b border-border px-4 py-2.5">
              <div className="flex items-center gap-2">
                <Input
                  type="text"
                  aria-label="新增忽略词"
                  value={newStopwordRaw}
                  onChange={(event) => {
                    setNewStopwordRaw(event.target.value)
                    if (stopwordHint) setStopwordHint('')
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      handleAddStopword()
                    }
                  }}
                  placeholder="输入干扰口语或废话词，如 辛苦大家"
                  className="h-7 flex-1 bg-input px-2 text-xs"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 shrink-0 px-2.5 text-xs"
                  onClick={handleAddStopword}
                >
                  添加
                </Button>
              </div>
              {stopwordHint && (
                <div className="mt-1.5 text-xs text-warn-text" role="status">
                  {stopwordHint}
                </div>
              )}
            </div>

            {filteredStopwords.length === 0 ? (
              <div className="px-4 py-5 text-center text-xs text-muted-foreground">
                {lexicon.stopwords.length === 0
                  ? '暂无忽略词，可在核对表右键菜单中将干扰口语设为忽略词'
                  : '没有匹配的忽略词'}
              </div>
            ) : (
              <div className="flex max-h-[220px] flex-wrap gap-1.5 overflow-y-auto overscroll-contain px-4 py-3">
                {filteredStopwords.map((sw) => (
                  <span
                    key={sw.id}
                    className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
                  >
                    <span>{sw.rawSample}</span>
                    <button
                      type="button"
                      aria-label={`移除忽略词「${sw.rawSample}」`}
                      className="rounded p-0.5 text-muted-foreground hover:text-danger-text"
                      onClick={() =>
                        void onMutateLexicon?.((cur) => removeStopwordEntry(cur, sw.id))
                      }
                    >
                      <X className="size-3" aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </TabsContent>
        </Tabs>
      </div>
    </section>
  )
}
