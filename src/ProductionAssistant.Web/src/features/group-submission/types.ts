export type SubmissionJob = {
  id: string
  name?: string
  businessDate?: string
  configRevision?: number
  enabled?: boolean
  config: {
    documentUrl: string
    fields?: { id: string; name: string; unit?: string; notion?: { sourceName?: string; valueFieldName?: string } }[]
    rules?: Record<string, unknown>
  }
}

// Legacy TencentSheetTaskHandler run fields kept for transitional compatibility.
export type SubmissionRun = {
  id: string
  businessDate?: string
  time: string
  source?: string
  status: string
  phase?: string
  message?: string
  error?: string
  // SaveRun embeds JsonSerializer.SerializeToNode(TencentDataRow) with its original casing.
  data?: { Id: string; Name: string; Value: number; Unit: string; Source: string; Period: string; RecordCount: number }[]
}

export type GroupSubmissionPrepareRunRequest = {
  targetDate?: string | null
  businessIds?: string[] | null
  trigger?: string
  documentId?: string | null
}

export type GroupSubmissionBlockingError = {
  code: string
  message: string
}

export type GroupSubmissionPlanDocument = {
  documentId?: string | null
  documentRevision?: number | null
  documentUrl?: string | null
  documentName?: string | null
}

export type GroupSubmissionPlanSummary = {
  total: number
  readyToWrite: number
  alreadySame: number
  conflictAsk: number
  conflictSkip: number
  missingData: number
  blocked: number
}

export type GroupSubmissionPlanSourceValue = {
  status: string
  rawNumber?: number | null
  text?: string | null
  rowCount: number
  unit?: string | null
  message?: string | null
}

export type GroupSubmissionPlanTarget = {
  sheetId?: string | null
  sheetName?: string | null
  row?: number | null
  col?: number | null
  address?: string | null
}

export type GroupSubmissionPlanExistingCell = {
  rawValue: string
  displayText: string
  isEmpty: boolean
  hasFormula: boolean
}

export type GroupSubmissionPlanPermission = {
  status: string
  code?: string | null
  reason?: string | null
  message?: string | null
}

export type GroupSubmissionPlanReason = {
  code: string
  message: string
}

export type GroupSubmissionPlanItem = {
  businessId: string
  businessName: string
  status: string
  sourceValue?: GroupSubmissionPlanSourceValue | null
  target?: GroupSubmissionPlanTarget | null
  existing?: GroupSubmissionPlanExistingCell | null
  permission?: GroupSubmissionPlanPermission | null
  originalFingerprint?: string | null
  action: string
  reason?: GroupSubmissionPlanReason | null
  sourceModuleKey?: string | null
}

export type GroupSubmissionPrepareRunResult = {
  status: string
  planToken?: string | null
  expiresAt?: string | null
  configurationRevision: number
  targetDate: string
  businessDateMode: string
  conflictPolicy: string
  trigger: string
  document?: GroupSubmissionPlanDocument | null
  blockingError?: GroupSubmissionBlockingError | null
  summary: GroupSubmissionPlanSummary
  items: GroupSubmissionPlanItem[]
}

export type GroupSubmissionExecuteRunRequest = {
  planToken: string
  conflictDecisions?: Record<string, string> | null
}

export type GroupSubmissionAuthorizeConflictRequest = {
  planToken?: string | null
  runId?: string | null
  businessId?: string | null
  decision?: string | null
  decisions?: Record<string, string> | null
}

export type GroupSubmissionRunSummary = {
  total: number
  attempted: number
  completed: number
  alreadySame: number
  conflictPending: number
  conflictSkipped: number
  missingData: number
  blocked: number
  failed: number
  uncertain: number
}

export type GroupSubmissionRunDiagnostics = {
  closedPreviewWindow: boolean
}

export type GroupSubmissionFailureAttribution = {
  pendingVerificationItems: string[]
  notWrittenItems: string[]
  preWriteFailedItems: string[]
  summaryText: string
}

export type GroupSubmissionRunItem = {
  businessId: string
  businessName: string
  status: string
  conflictDecision?: string | null
  authorizedAt?: string | null
  valueText?: string | null
  numericValue?: number | null
  unit?: string | null
  target?: GroupSubmissionPlanTarget | null
  existingBefore?: GroupSubmissionPlanExistingCell | null
  verifiedAfter?: GroupSubmissionPlanExistingCell | null
  originalFingerprint?: string | null
  writeStage?: string | null
  errorCode?: string | null
  errorMessage?: string | null
  rawErrorCode?: string | null
  rawErrorMessage?: string | null
  recoveredByReadback?: boolean | null
}

export type GroupSubmissionRunAttempt = {
  attemptIndex: number
  startedAt: string
  finishedAt: string
  triggerReason: string
  writtenItems: string[]
  pendingItems: string[]
  blockingError?: GroupSubmissionBlockingError | null
}

export type GroupSubmissionRunRecord = {
  runId: string
  planToken: string
  configurationRevision: number
  documentId: string
  documentRevision: number
  documentUrl?: string | null
  documentName?: string | null
  targetDate: string
  businessDateMode: string
  conflictPolicy: string
  trigger: string
  status: string
  startedAt: string
  finishedAt: string
  updatedAt?: string | null
  nextRetryAt?: string | null
  attempts?: GroupSubmissionRunAttempt[] | null
  blockingError?: GroupSubmissionBlockingError | null
  summary: GroupSubmissionRunSummary
  diagnostics: GroupSubmissionRunDiagnostics
  items: GroupSubmissionRunItem[]
  failureAttribution?: GroupSubmissionFailureAttribution | null
}

export type GroupSubmissionAuthorizeConflictResult = {
  mode: string
  planToken?: string | null
  runId?: string | null
  conflictDecisions: Record<string, string>
  run?: GroupSubmissionRunRecord | null
}
