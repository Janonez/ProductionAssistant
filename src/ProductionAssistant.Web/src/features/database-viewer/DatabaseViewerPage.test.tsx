import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DatabaseViewerPage } from './DatabaseViewerPage'
import { getRelativeDateString } from '../data-sources/api'
import type { DataCatalog, DataConnectionListResult, QuickLookupResult } from '../data-sources/types'

const invoke = vi.fn()
const toastSuccess = vi.fn()
const toastError = vi.fn()

vi.mock('../../bridge/index', () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}))
vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mockConnections: DataConnectionListResult = {
  connections: [
    {
      connectionId: 'teable-default',
      displayName: '生产库',
      providerType: 'teable',
      endpoint: 'https://teable.example.invalid',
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
}

const mockCatalog: DataCatalog = {
  connectionId: 'teable-default',
  providerType: 'teable',
  fetchedAtUtc: '2026-12-05T01:00:00Z',
  namespaces: [
    {
      namespaceId: 'bseProd123',
      displayName: '生产管理',
      tables: [
        {
          tableId: 'tblProj001',
          displayName: '项目台账',
          namespaceId: 'bseProd123',
          views: [],
          fields: [
            { fieldId: 'fldName', displayName: '项目名称', normalizedType: 'text', rawType: 'singleLineText', isNumeric: false, isDate: false, isPrimary: true },
            { fieldId: 'fldCode', displayName: '项目编号', normalizedType: 'text', rawType: 'singleLineText', isNumeric: false, isDate: false, isPrimary: false },
            { fieldId: 'fldOwner', displayName: '负责人', normalizedType: 'text', rawType: 'singleLineText', isNumeric: false, isDate: false, isPrimary: false },
            { fieldId: 'fldNote', displayName: '备注说明', normalizedType: 'text', rawType: 'longText', isNumeric: false, isDate: false, isPrimary: false },
          ],
        },
        {
          tableId: 'tblWeld002',
          displayName: '焊接产量记录',
          namespaceId: 'bseProd123',
          views: [],
          fields: [
            { fieldId: 'fldDate', displayName: '日期', normalizedType: 'date', rawType: 'date', isNumeric: false, isDate: true, isPrimary: true },
            { fieldId: 'fldMeters', displayName: '焊接米数', normalizedType: 'number', rawType: 'number', isNumeric: true, isDate: false, isPrimary: false },
          ],
        },
      ],
    },
  ],
  visibility: { mode: 'all', visibleTableIds: ['tblProj001', 'tblWeld002'], missingTables: [] },
}

const keywordResultFixture: QuickLookupResult = {
  mode: 'keyword',
  connectionId: 'teable-default',
  scannedTableCount: 2,
  matchedTableCount: 1,
  matchedRecordCount: 1,
  elapsedMilliseconds: 42,
  groups: [
    {
      tableId: 'tblProj001',
      tableName: '项目台账',
      namespaceName: '生产管理',
      dateFieldName: null,
      rowCount: 1,
      truncated: false,
      columns: mockCatalog.namespaces[0].tables[0].fields,
      records: [
        {
          fldName: '新疆新业气化炉',
          fldCode: 'PRJ-2026-018',
          fldOwner: '张三',
          fldNote: '',
        },
      ],
    },
  ],
  warnings: [],
}

const longTextResultFixture: QuickLookupResult = {
  mode: 'keyword',
  connectionId: 'teable-default',
  scannedTableCount: 2,
  matchedTableCount: 1,
  matchedRecordCount: 1,
  elapsedMilliseconds: 28,
  groups: [
    {
      tableId: 'tblProj001',
      tableName: '项目台账',
      namespaceName: '生产管理',
      dateFieldName: null,
      rowCount: 1,
      truncated: false,
      columns: mockCatalog.namespaces[0].tables[0].fields,
      records: [
        {
          fldName: '新疆新业气化炉',
          fldCode: 'PRJ-2026-018',
          fldOwner: '张三',
          fldNote: '这是一段超过四十八个字符的详细备注说明，用于验证长文本字段在响应式中自动跨全列展示的效果与复制能力。',
        },
      ],
    },
  ],
  warnings: [],
}

const dateResultFixture: QuickLookupResult = {
  mode: 'date',
  connectionId: 'teable-default',
  scannedTableCount: 1,
  matchedTableCount: 1,
  matchedRecordCount: 1,
  elapsedMilliseconds: 36,
  groups: [
    {
      tableId: 'tblWeld002',
      tableName: '焊接产量记录',
      namespaceName: '生产管理',
      dateFieldName: '日期',
      rowCount: 1,
      truncated: false,
      columns: mockCatalog.namespaces[0].tables[1].fields,
      records: [
        {
          fldDate: '2026-12-04',
          fldMeters: 128.5,
        },
      ],
    },
  ],
  warnings: [],
}

let container: HTMLDivElement
let root: Root
let writeTextMock: ReturnType<typeof vi.fn>

async function setInputValue(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function flushUi() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

beforeEach(() => {
  localStorage.clear()
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = vi.fn()
  }
  toastSuccess.mockReset()
  toastError.mockReset()
  writeTextMock = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: writeTextMock },
  })

  invoke.mockReset().mockImplementation((operation: string, payload?: Record<string, unknown>) => {
    if (operation === 'data.listConnections') return Promise.resolve(mockConnections)
    if (operation === 'data.getCatalog') return Promise.resolve(mockCatalog)
    if (operation === 'data.quickLookup') {
      return Promise.resolve(payload?.mode === 'date' ? dateResultFixture : keywordResultFixture)
    }
    if (operation === 'data.openConnection') {
      return Promise.resolve({ opened: true })
    }
    return Promise.resolve({})
  })

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

describe('DatabaseViewerPage (数据查询)', () => {
  it('queries across tables by keyword, hides empty fields by default, expands them on demand, and never exposes raw IDs', async () => {
    await act(async () => { root.render(<DatabaseViewerPage />) })
    await flushUi()

    expect(container.textContent).toContain('已接入 2 张表')
    expect(container.querySelector('input[aria-label="查询关键词"]')).not.toBeNull()
    const openTeableBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('打开 Teable'))!
    expect(openTeableBtn).toBeDefined()
    await act(async () => { openTeableBtn.click() })
    await flushUi()
    expect(invoke).toHaveBeenCalledWith('data.openConnection', { connectionId: 'teable-default' }, 15000)

    const input = container.querySelector<HTMLInputElement>('input[aria-label="查询关键词"]')!
    await setInputValue(input, '新业气化炉')

    const submit = [...container.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].find(b => b.textContent?.includes('查询'))!
    await act(async () => { submit.click() })
    await flushUi()

    expect(invoke).toHaveBeenCalledWith('data.quickLookup', {
      connectionId: 'teable-default',
      mode: 'keyword',
      keyword: '新业气化炉',
      startDate: undefined,
      endDate: undefined,
      tableId: undefined,
    }, 60000)

    expect(container.textContent).toContain('新疆新业气化炉')
    expect(container.textContent).toContain('PRJ-2026-018')
    expect(container.textContent).toContain('张三')
    expect(container.textContent).toContain('项目台账')
    expect(container.textContent).not.toContain('备注说明')
    expect(container.textContent).toContain('展开其余 1 个空字段')
    expect(container.textContent).not.toMatch(/tbl[A-Za-z0-9]+|fld[A-Za-z0-9]+|bse[A-Za-z0-9]+/)

    const expandBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('展开其余 1 个空字段'))!
    await act(async () => { expandBtn.click() })
    expect(container.textContent).toContain('备注说明')
  })

  it('copies a single field value on click and copies newline key-value pairs for the whole record', async () => {
    await act(async () => { root.render(<DatabaseViewerPage />) })
    await flushUi()

    const input = container.querySelector<HTMLInputElement>('input[aria-label="查询关键词"]')!
    await setInputValue(input, '气化炉')
    const submit = [...container.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].find(b => b.textContent?.includes('查询'))!
    await act(async () => { submit.click() })
    await flushUi()

    const fieldButton = container.querySelector<HTMLButtonElement>('button[aria-label="复制字段 项目编号：PRJ-2026-018"]')!
    await act(async () => { fieldButton.click() })
    await flushUi()
    expect(writeTextMock).toHaveBeenCalledWith('PRJ-2026-018')
    expect(toastSuccess).toHaveBeenCalledWith('已复制「项目编号」')

    const copyAllButton = container.querySelector<HTMLButtonElement>('button[aria-label="复制整条记录：新疆新业气化炉"]')!
    await act(async () => { copyAllButton.click() })
    await flushUi()
    expect(writeTextMock).toHaveBeenLastCalledWith(
      '项目名称：新疆新业气化炉\n项目编号：PRJ-2026-018\n负责人：张三',
    )
    expect(toastSuccess).toHaveBeenLastCalledWith('已复制整条记录')
  })

  it('supports single-table keyword scope selection', async () => {
    await act(async () => { root.render(<DatabaseViewerPage />) })
    await flushUi()

    const scopeTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="关键词查询范围"]')!
    await act(async () => { scopeTrigger.click() })
    const projectOption = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.textContent === '项目台账')!
    await act(async () => { projectOption.click() })

    const input = container.querySelector<HTMLInputElement>('input[aria-label="查询关键词"]')!
    await setInputValue(input, '张三')
    const submit = [...container.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].find(b => b.textContent?.includes('查询'))!
    await act(async () => { submit.click() })
    await flushUi()

    expect(invoke).toHaveBeenLastCalledWith('data.quickLookup', {
      connectionId: 'teable-default',
      mode: 'keyword',
      keyword: '张三',
      startDate: undefined,
      endDate: undefined,
      tableId: 'tblProj001',
    }, 60000)
  })

  it('supports date mode with shadcn Calendar and 今天/昨天 shortcuts, excluding dateless tables from scope', async () => {
    await act(async () => { root.render(<DatabaseViewerPage />) })
    await flushUi()

    expect(container.querySelector('input[type="date"]')).toBeNull()

    const dateTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(el => el.textContent?.includes('按日期查'))!
    await act(async () => {
      dateTab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
      dateTab.click()
    })
    await flushUi()

    // Check scope dropdown only lists tables with date fields (焊接产量记录, NOT 项目台账)
    const dateScopeTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="按日期查询范围"]')!
    await act(async () => { dateScopeTrigger.click() })
    const optionTexts = [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(el => el.textContent)
    expect(optionTexts).toContain('全部含日期的表')
    expect(optionTexts).toContain('焊接产量记录')
    expect(optionTexts).not.toContain('项目台账')
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })

    // Open shadcn Calendar popover
    const dateTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="选择查询日期"]')!
    await act(async () => { dateTrigger.click() })
    expect(document.querySelector('[role="grid"]')).not.toBeNull()
    expect(document.querySelector('input[type="date"]')).toBeNull()
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })

    // Click 昨天 shortcut
    const yesterdayBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '昨天')!
    await act(async () => { yesterdayBtn.click() })
    await flushUi()

    const yesterday = getRelativeDateString(-1)
    expect(invoke).toHaveBeenLastCalledWith('data.quickLookup', {
      connectionId: 'teable-default',
      mode: 'date',
      keyword: undefined,
      startDate: yesterday,
      endDate: yesterday,
      tableId: undefined,
    }, 60000)
    expect(container.textContent).toContain('128.5')
    expect(container.textContent).toContain('2026-12-04')
  })

  it('shows empty guidance with settings shortcut when connection is unconfigured', async () => {
    const openSettings = vi.fn()
    invoke.mockImplementation((operation: string) => {
      if (operation === 'data.listConnections') {
        return Promise.resolve({
          connections: [{ connectionId: 'teable-default', displayName: 'Teable', providerType: 'teable', endpoint: '', configured: false, capabilities: null }],
        })
      }
      return Promise.reject(new Error('未配置'))
    })

    await act(async () => { root.render(<DatabaseViewerPage openSettings={openSettings} />) })
    await flushUi()

    expect(container.textContent).toContain('尚未配置数据源连接')
    const goBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('在设置中管理'))!
    await act(async () => { goBtn.click() })
    expect(openSettings).toHaveBeenCalledTimes(1)
  })

  it('shows settings shortcut when catalog fails to load', async () => {
    const openSettings = vi.fn()
    invoke.mockImplementation((operation: string) => {
      if (operation === 'data.listConnections') return Promise.resolve(mockConnections)
      if (operation === 'data.getCatalog') return Promise.reject(new Error('目录服务不可用'))
      return Promise.resolve({})
    })

    await act(async () => { root.render(<DatabaseViewerPage openSettings={openSettings} />) })
    await flushUi()

    expect(container.textContent).toContain('目录服务不可用')
    const goBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('在设置中管理'))!
    await act(async () => { goBtn.click() })
    expect(openSettings).toHaveBeenCalledTimes(1)
  })

  it('renders borderless field buttons with tabular-nums values and spans columns for long text', async () => {
    invoke.mockImplementation((operation: string) => {
      if (operation === 'data.listConnections') return Promise.resolve(mockConnections)
      if (operation === 'data.getCatalog') return Promise.resolve(mockCatalog)
      if (operation === 'data.quickLookup') return Promise.resolve(longTextResultFixture)
      return Promise.resolve({})
    })

    await act(async () => { root.render(<DatabaseViewerPage />) })
    await flushUi()

    const input = container.querySelector<HTMLInputElement>('input[aria-label="查询关键词"]')!
    await setInputValue(input, '新业气化炉')
    const submit = [...container.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].find(b => b.textContent?.includes('查询'))!
    await act(async () => { submit.click() })
    await flushUi()

    const codeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="复制字段 项目编号：PRJ-2026-018"]')!
    const noteBtn = [...container.querySelectorAll<HTMLButtonElement>('button[aria-label^="复制字段 备注说明："]')][0]!

    expect(codeBtn.className).not.toMatch(/\bborder(?:-dashed)?\b/)
    expect(codeBtn.className).not.toContain('lg:col-span-3')
    expect(codeBtn.querySelector('.tabular-nums')?.textContent).toBe('PRJ-2026-018')

    expect(noteBtn.className).not.toMatch(/\bborder(?:-dashed)?\b/)
    expect(noteBtn.className).toContain('lg:col-span-3')
  })
})
