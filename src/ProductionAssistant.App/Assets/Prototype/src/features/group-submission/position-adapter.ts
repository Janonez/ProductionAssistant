import { invoke } from '../../bridge/index'
import type {
  BusinessPosition,
  RecordingControlAction,
  RecordingPreviewResult,
  RecordingSessionSnapshot,
  RecordingStepInput,
  SubmissionPositionAdapter,
} from './business-configuration.types'

function requireDocumentId(documentId?: string) {
  if (!documentId || !documentId.trim()) {
    throw new Error('请先完成网页配置并登录')
  }
  return documentId
}

export function createPositionAdapter(documentId?: string, configRevision?: number): SubmissionPositionAdapter {
  const revisionPayload = typeof configRevision === 'number' ? { configRevision } : {}
  return {
    startRecording(steps: RecordingStepInput[], options?: { referenceDate?: string }) {
      const id = requireDocumentId(documentId)
      return invoke<RecordingSessionSnapshot>('tencentSheet.positionRecordStart', {
        id,
        ...revisionPayload,
        steps,
        ...(options?.referenceDate ? { referenceDate: options.referenceDate } : {}),
      }, 60000)
    },
    pollRecording(sessionId: string, sinceEventSeq: number) {
      const id = requireDocumentId(documentId)
      return invoke<RecordingSessionSnapshot>('tencentSheet.positionRecordStatus', {
        id,
        ...revisionPayload,
        sessionId,
        sinceEventSeq,
      }, 15000)
    },
    sendAction(sessionId: string, action: RecordingControlAction, sinceEventSeq: number) {
      const id = requireDocumentId(documentId)
      return invoke<RecordingSessionSnapshot>('tencentSheet.positionRecordAction', {
        id,
        ...revisionPayload,
        sessionId,
        action,
        sinceEventSeq,
      }, 15000)
    },
    cancelRecording(sessionId?: string) {
      return invoke<{ cancelled: boolean }>('tencentSheet.positionRecordCancel', sessionId ? { sessionId } : {}, 15000)
    },
    previewPositions(items: { businessId: string; name?: string; position: BusinessPosition }[], options?: { date?: string; highlight?: boolean }) {
      const id = requireDocumentId(documentId)
      return invoke<RecordingPreviewResult>('tencentSheet.positionPreview', {
        id,
        ...revisionPayload,
        items,
        ...(options?.date ? { date: options.date } : {}),
        ...(typeof options?.highlight === 'boolean' ? { highlight: options.highlight } : {}),
      }, 60000)
    },
    clearPreview() {
      return invoke<{ cleared: boolean }>('tencentSheet.positionPreview', { clear: true }, 15000)
    },
  }
}
