import type { DatabaseState, DatabaseSchema, DatabaseInspectResult } from '../features/database-viewer/types'
import type { DataCatalog, DataConnectionListResult, DataQueryResult, QuickLookupResult } from '../features/data-sources/types'

// DEV-only fixtures. No network, filesystem, credentials, or business data.
const responses: {
  'database.getState': DatabaseState
  'database.getSchema': DatabaseSchema
  'database.inspect': DatabaseInspectResult
  'data.listConnections': DataConnectionListResult
  'data.getCatalog': DataCatalog
  'data.queryTable': DataQueryResult
  'data.quickLookup': QuickLookupResult
  'data.openConnection': { opened: boolean }
} = {
  'database.getState': {
    provider: 'MOCK_BROWSER_PREVIEW_1_2', usesBusinessSections: false, businessSections: [],
    sources: [{ id: 'mock-source', name: 'Mock table', path: 'Mock catalog / Mock table', businessSection: '' }]
  },
  'database.getSchema': {
    datasets: [{ id: 'mock-view', name: 'Mock view' }],
    fields: [
      { id: 'date', name: 'Mock date', type: 'date' },
      { id: 'value', name: 'Mock value', type: 'number' },
      { id: 'label', name: 'Mock label', type: 'text' }
    ]
  },
  'database.inspect': {
    providerName: 'MOCK_BROWSER_PREVIEW_1_2', sourceName: 'Mock table', datasetName: 'Mock view',
    startDate: '2000-01-01', endDate: '2000-01-02', recordCount: 2, total: 30, truncated: false,
    records: [
      { id: 'mock-row-a', values: { date: '2000-01-01', value: 10, label: 'MOCK_ROW_ALPHA_1_2' } },
      { id: 'mock-row-b', values: { date: '2000-01-02', value: 20, label: 'MOCK_ROW_BETA_1_2' } }
    ]
  },
  'data.listConnections': {
    connections: [
      {
        connectionId: 'teable-default',
        displayName: 'Mock Teable',
        providerType: 'teable',
        endpoint: '',
        configured: true,
        capabilities: {
          supportsStableFieldId: true,
          supportsViews: true,
          supportsServerAggregation: true,
          supportsWrite: true,
          maxPageSize: 1000,
        },
      },
    ],
  },
  'data.getCatalog': {
    connectionId: 'teable-default',
    providerType: 'teable',
    fetchedAtUtc: '2000-01-01T00:00:00Z',
    namespaces: [
      {
        namespaceId: 'mock-ns',
        displayName: 'Mock catalog',
        tables: [
          {
            tableId: 'mock-table',
            displayName: 'Mock table',
            namespaceId: 'mock-ns',
            views: [{ viewId: 'mock-view', displayName: 'Mock view', viewType: 'grid' }],
            fields: [
              { fieldId: 'label', displayName: 'Mock label', normalizedType: 'text', rawType: 'singleLineText', isNumeric: false, isDate: false, isPrimary: true },
              { fieldId: 'date', displayName: 'Mock date', normalizedType: 'date', rawType: 'date', isNumeric: false, isDate: true, isPrimary: false },
              { fieldId: 'value', displayName: 'Mock value', normalizedType: 'number', rawType: 'number', isNumeric: true, isDate: false, isPrimary: false },
            ],
          },
        ],
      },
    ],
    visibility: { mode: 'all', visibleTableIds: ['mock-table'], missingTables: [] },
  },
  'data.queryTable': {
    succeeded: true,
    status: 'ok',
    message: '查询成功。',
    value: null,
    rowCount: 2,
    metadata: { executionPath: 'detail_records', businessDate: null, timeZone: 'Asia/Shanghai', elapsedMilliseconds: 5, requestCount: 1 },
    columns: [
      { fieldId: 'label', displayName: 'Mock label', normalizedType: 'text', rawType: 'singleLineText', isNumeric: false, isDate: false, isPrimary: true },
      { fieldId: 'date', displayName: 'Mock date', normalizedType: 'date', rawType: 'date', isNumeric: false, isDate: true, isPrimary: false },
      { fieldId: 'value', displayName: 'Mock value', normalizedType: 'number', rawType: 'number', isNumeric: true, isDate: false, isPrimary: false },
    ],
    records: [
      { label: 'MOCK_ROW_ALPHA_1_2', date: '2000-01-01', value: 10 },
      { label: 'MOCK_ROW_BETA_1_2', date: '2000-01-02', value: 20 },
    ],
    truncated: false,
  },
  'data.quickLookup': {
    mode: 'keyword',
    connectionId: 'teable-default',
    scannedTableCount: 1,
    matchedTableCount: 1,
    matchedRecordCount: 2,
    elapsedMilliseconds: 5,
    groups: [
      {
        tableId: 'mock-table',
        tableName: 'Mock table',
        namespaceName: 'Mock catalog',
        dateFieldName: 'Mock date',
        rowCount: 2,
        truncated: false,
        columns: [
          { fieldId: 'label', displayName: 'Mock label', normalizedType: 'text', rawType: 'singleLineText', isNumeric: false, isDate: false, isPrimary: true },
          { fieldId: 'date', displayName: 'Mock date', normalizedType: 'date', rawType: 'date', isNumeric: false, isDate: true, isPrimary: false },
          { fieldId: 'value', displayName: 'Mock value', normalizedType: 'number', rawType: 'number', isNumeric: true, isDate: false, isPrimary: false },
        ],
        records: [
          { label: 'MOCK_ROW_ALPHA_1_2', date: '2000-01-01', value: 10 },
          { label: 'MOCK_ROW_BETA_1_2', date: '2000-01-02', value: 20 },
        ],
      },
    ],
    warnings: [],
  },
  'data.openConnection': { opened: true },
}

export async function invoke<T>(operation: string, _payload?: unknown): Promise<T> {
  if (!Object.hasOwn(responses, operation)) throw new Error(`mock 未实现: ${operation}`)
  return structuredClone(responses[operation as keyof typeof responses]) as T
}

// A browser has no native host to notify; consume the same readiness message.
export function ready(route: string, loadId: string) {
  return { type: 'app.ready', route, loadId,
    moduleEntryMs: Math.round(performance.getEntriesByName('module-entry')[0]?.startTime || 0),
    readyMs: Math.round(performance.now()) }
}
