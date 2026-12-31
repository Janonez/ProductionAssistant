import { SHIFT_OPTIONS, type EditableFieldKey, type ProjectOption, type StagingRow } from './types'

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

export function resolveProjectId(
  projName: string,
  projects: ProjectOption[],
  explicitProjId?: string,
): string | undefined {
  if (explicitProjId && projects.some(p => p.id === explicitProjId)) {
    return explicitProjId
  }
  const normalized = projName.trim()
  if (!normalized) return undefined
  return projects.find(p => p.name.trim() === normalized)?.id
}

export interface ValidationOptions {
  projectsPending?: boolean
}

export function validateField(
  row: StagingRow,
  key: EditableFieldKey,
  projects: ProjectOption[],
  options?: ValidationOptions,
): string {
  const raw = (row[key] ?? '').trim()
  if (!raw) {
    switch (key) {
      case 'date':
        return '请填写业务日期'
      case 'biz':
        return '请填写业务类型'
      case 'shift':
        return '请选择排班'
      case 'proj':
        return '请选择项目'
      case 'n':
        return '请填写张数'
      case 'w':
        return '请填写重量'
    }
  }

  switch (key) {
    case 'date':
      return isValidIsoDate(raw) ? '' : '日期格式无效'
    case 'biz':
      return ''
    case 'shift':
      return (SHIFT_OPTIONS as readonly string[]).includes(raw) ? '' : '仅支持双班、单班或无'
    case 'proj': {
      if (options?.projectsPending) return ''
      if (resolveProjectId(raw, projects, row.projId)) return ''
      if (row.matchConfidence === 'ambiguous' && (row.candidateProjectIds?.length ?? 0) > 0) {
        return `命中 ${row.candidateProjectIds!.length} 个相似项目，请点击选择确认`
      }
      return '数据库未匹配'
    }
    case 'n': {
      const val = Number(raw)
      return Number.isFinite(val) && val > 0 ? '' : '张数须大于 0'
    }
    case 'w': {
      const val = Number(raw)
      return Number.isFinite(val) && val > 0 ? '' : '重量须大于 0'
    }
  }
}

export const EDITABLE_FIELD_KEYS: readonly EditableFieldKey[] = ['date', 'biz', 'shift', 'proj', 'n', 'w']

export function getRowDiagnostics(
  row: StagingRow,
  projects: ProjectOption[],
  options?: ValidationOptions,
): Partial<Record<EditableFieldKey, string>> {
  const errors: Partial<Record<EditableFieldKey, string>> = {}
  for (const key of EDITABLE_FIELD_KEYS) {
    const msg = validateField(row, key, projects, options)
    if (msg) errors[key] = msg
  }
  return errors
}

export function isRowReady(
  row: StagingRow,
  projects: ProjectOption[],
  options?: ValidationOptions,
): boolean {
  return EDITABLE_FIELD_KEYS.every(key => validateField(row, key, projects, options) === '')
}
