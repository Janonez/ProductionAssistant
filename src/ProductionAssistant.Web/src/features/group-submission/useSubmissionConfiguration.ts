import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocalData } from '../../app/LocalData'
import { invoke } from '../../bridge/index'
import type {
  ConfigurationSaveResult,
  SaveConfiguration,
  SubmissionConfiguration,
  SubmissionReadiness,
  SubmissionReadinessIssue,
  SubmissionReadinessIssueCode,
  SubmissionReadinessScope,
} from './business-configuration.types'

const READINESS_SCOPES = new Set<SubmissionReadinessScope>(['connection', 'catalog', 'business', 'position'])
const READINESS_CODES = new Set<SubmissionReadinessIssueCode>([
  'DocumentUnconfigured',
  'CatalogUnavailable',
  'NoBusinesses',
  'DataSourceNeedsRebind',
  'PositionUnconfigured',
  'PositionInvalid',
  'PositionVerificationError',
])

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isValidReadinessIssue(value: unknown): value is SubmissionReadinessIssue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const issue = value as Record<string, unknown>
  if (typeof issue.scope !== 'string' || !READINESS_SCOPES.has(issue.scope as SubmissionReadinessScope)) return false
  if (typeof issue.code !== 'string' || !READINESS_CODES.has(issue.code as SubmissionReadinessIssueCode)) return false
  if (typeof issue.message !== 'string' || issue.message.trim().length === 0) return false
  if (issue.businessId !== undefined && typeof issue.businessId !== 'string') return false
  return true
}

function isValidReadiness(value: unknown): value is SubmissionReadiness {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const readiness = value as Record<string, unknown>
  if (
    !isNonNegativeInt(readiness.totalBusinesses) ||
    !isNonNegativeInt(readiness.runnableBusinesses) ||
    !isNonNegativeInt(readiness.needsRebindCount) ||
    !isNonNegativeInt(readiness.needsPositionCount) ||
    !isNonNegativeInt(readiness.verificationErrorCount)
  ) {
    return false
  }
  if (readiness.runnableBusinesses > readiness.totalBusinesses) return false
  if (!Array.isArray(readiness.issues) || !readiness.issues.every(isValidReadinessIssue)) return false
  return true
}

export function validateResponse(value: SubmissionConfiguration) {
  if (
    !Number.isSafeInteger(value?.revision) ||
    !Array.isArray(value.businesses) ||
    !value.rules ||
    !Array.isArray(value.dataOptions) ||
    !isValidReadiness(value.readiness)
  )
    throw new Error('集团填报配置响应无效，请重新读取。')
  return value
}

export function useSubmissionConfiguration(documentId?: string, documentRevision = 0, enabled = true) {
  const local = useLocalData()
  const scope = JSON.stringify([documentId, documentRevision])
  const activeScope = useRef(scope)
  activeScope.current = scope
  const queue = useRef(Promise.resolve())
  const peeked = (() => {
    if (!enabled || !documentId) return undefined
    const cached = local.peek<SubmissionConfiguration>('groupSubmission.getConfiguration', { documentId })
    if (!cached) return undefined
    try {
      return { scope, value: validateResponse(cached) }
    } catch {
      return undefined
    }
  })()
  const current = useRef<{ scope: string; value: SubmissionConfiguration } | undefined>(peeked)
  const [snapshot, setSnapshot] = useState(current.current)
  const [loadError, setLoadError] = useState('')
  const [loading, setLoading] = useState(enabled && !peeked)

  const refresh = useCallback(() => {
    setLoading(current.current?.scope !== scope)
    setLoadError('')
    const request = queue.current.then(async () => {
      try {
        const value = validateResponse(await invoke<SubmissionConfiguration>('groupSubmission.getConfiguration', { documentId }))
        if (documentId) local.set('groupSubmission.getConfiguration', value, { documentId })
        if (scope !== activeScope.current) return undefined
        current.current = { scope, value }
        setSnapshot(current.current)
        return value
      } catch (error) {
        if (scope === activeScope.current) setLoadError(error instanceof Error ? error.message : '读取集团填报配置失败。')
        return undefined
      } finally {
        if (scope === activeScope.current) setLoading(false)
      }
    })
    queue.current = request.then(() => {})
    return request
  }, [documentId, local, scope])

  useEffect(() => {
    if (!enabled) return
    void refresh()
  }, [enabled, refresh])

  useEffect(() => {
    if (!enabled) return
    const handleSettingsUpdated = () => { void refresh() }
    window.addEventListener('production-settings-updated', handleSettingsUpdated)
    return () => window.removeEventListener('production-settings-updated', handleSettingsUpdated)
  }, [enabled, refresh])

  const save: SaveConfiguration = useCallback(change => {
    const request = queue.current.then(async (): Promise<ConfigurationSaveResult> => {
      const base = current.current
      if (base?.scope !== scope || activeScope.current !== scope) return { error: '配置尚未读取，请稍后重试。' }
      try {
        const result = await invoke<ConfigurationSaveResult>('groupSubmission.saveConfiguration', {
          revision: base.value.revision, documentId, documentRevision, ...change,
        })
        if (result.configuration && activeScope.current === scope) {
          const validated = validateResponse(result.configuration)
          if (documentId) local.set('groupSubmission.getConfiguration', validated, { documentId })
          current.current = { scope, value: validated }
          setSnapshot(current.current)
        }
        return result
      } catch (error) {
        return { error: error instanceof Error ? error.message : '保存失败，请重试。' }
      }
    })
    queue.current = request.then(() => {})
    return request
  }, [documentId, documentRevision, local, scope])

  return { configuration: snapshot?.value, loading, loadError, refresh, save }
}

export type SubmissionConfigurationState = ReturnType<typeof useSubmissionConfiguration>
