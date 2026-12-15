import { useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import { Alert, AlertDescription } from '../../components/ui/alert'
import { Button } from '../../components/ui/button'
import { Toaster } from '../../components/ui/sonner'
import { SubmissionConnection } from './SubmissionConnection'
import { SubmissionExecutionRules } from './SubmissionExecutionRules'
import { BusinessConfiguration } from './BusinessConfiguration'
import { createPositionAdapter } from './position-adapter'
import { useSubmissionConfiguration, type SubmissionConfigurationState } from './useSubmissionConfiguration'
import { SubmissionSettingsLoading } from './SubmissionSettingsLoading'
import type { ConnectionStatus } from './DocumentConnectionItem'
import { GlobalConnectionRefs } from '../settings/GlobalConnectionRefs'

type Props = Omit<ComponentProps<typeof SubmissionConnection>, 'onReady' | 'onStatusChange'> & {
  configurationLoading?: boolean
  configurationError?: ReactNode
  configurationState?: SubmissionConfigurationState
  openSettings?: () => void
}
export function SubmissionSettings({ configurationLoading, configurationError, configurationState, openSettings, ...props }: Props) {
  const adapter = useMemo(
    () => createPositionAdapter(props.job?.id, props.job?.configRevision),
    [props.job?.id, props.job?.configRevision],
  )
  const localConfigState = useSubmissionConfiguration(
    props.job?.id,
    props.job?.configRevision,
    !configurationState,
  )
  const { configuration, loadError, refresh, save } = configurationState ?? localConfigState
  const [canPick, setCanPick] = useState(false)
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('unconfigured')
  const connected = connectionStatus === 'connected'
  return <div className="min-w-0 space-y-5" aria-label="集团填报设置">
    {configurationLoading || configurationError
      ? <SubmissionSettingsLoading error={configurationError} />
      : <SubmissionConnection key={props.job?.id} {...props} onReady={setCanPick} onStatusChange={setConnectionStatus} />}
    {loadError && <Alert variant="destructive"><AlertDescription>{loadError}<Button variant="outline" size="sm" onClick={() => void refresh()}>重新读取配置</Button></AlertDescription></Alert>}
    {configuration && <>
      <BusinessConfiguration
        items={configuration.businesses}
        dataOptions={configuration.dataOptions}
        catalogTables={configuration.catalogTables}
        catalogStatus={configuration.catalogStatus}
        catalogError={configuration.catalogError}
        connectionName={configuration.connectionName}
        openSettings={openSettings}
        adapter={adapter}
        save={save}
        refresh={refresh}
        connected={connected && !configurationLoading && !configurationError}
        canPick={canPick && !configurationLoading && !configurationError}
      />
      <SubmissionExecutionRules configuration={configuration} job={props.job} save={save} refresh={refresh}
        loginRequired={!configurationLoading && !configurationError && connectionStatus === 'notLoggedIn'} />
    </>}
    <GlobalConnectionRefs connectionIds={['tencent', 'teable']} />
    <Toaster containerAriaLabel="通知" />
  </div>
}
