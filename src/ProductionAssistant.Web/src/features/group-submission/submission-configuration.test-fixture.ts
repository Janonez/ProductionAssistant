import type { SubmissionConfiguration, SubmissionReadiness } from './business-configuration.types'

export function readinessFixture(overrides?: Partial<SubmissionReadiness>): SubmissionReadiness {
  return {
    totalBusinesses: 0,
    runnableBusinesses: 0,
    needsRebindCount: 0,
    needsPositionCount: 0,
    verificationErrorCount: 0,
    issues: [],
    ...overrides,
  }
}

export function configurationFixture(): SubmissionConfiguration {
  return {
    revision: 0,
    businesses: [],
    rules: {
      automatic: false,
      businessDateMode: 'yesterday',
      time: '08:45',
      weekdays: [1, 2, 3, 4, 5, 6, 0],
      missingData: 'wait',
      retryMinutes: 30,
      retryUntil: '14:00',
      conflictPolicy: 'ask',
      missedRunAlertDelayMinutes: 30,
    },
    hasBusiness: false,
    nextRunAt: null,
    dataOptions: [],
    readiness: readinessFixture(),
  }
}
