import type { ReactNode } from 'react'
import { Spinner } from '../../components/ui/spinner'

export function SubmissionSettingsLoading({ error }: { error?: ReactNode }) {
  return <section className="space-y-2" aria-label="目标文档加载" aria-busy={!error}>
    <h2 className="pa-settings-group-title mb-0 text-foreground">目标文档</h2>
    {error || <Spinner aria-label="正在读取目标文档" />}
  </section>
}
