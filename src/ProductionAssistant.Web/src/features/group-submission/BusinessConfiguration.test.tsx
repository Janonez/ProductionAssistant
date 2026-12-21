import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BusinessConfiguration } from './BusinessConfiguration'
import { createFixedFixture, createIdentityFixture, createPositionTestAdapter } from './submission-settings.mock'
import { configurationFixture } from './submission-configuration.test-fixture'
import type {
  BusinessDataOption,
  BusinessListItem,
  ConfigurationChange,
  RecordingSessionSnapshot,
  SubmissionPositionAdapter,
} from './business-configuration.types'

const options: BusinessDataOption[] = [
  { value: 'table/cut', label: '生产表 · 下料量', sourceId: 'table', fieldId: 'cut' },
  { value: 'table/weld', label: '生产表 · 焊接量', sourceId: 'table', fieldId: 'weld' },
  { value: 'table/profile', label: '生产表 · 型材入库量', sourceId: 'table', fieldId: 'profile' },
]

let container: HTMLDivElement
let root: Root
let adapter: SubmissionPositionAdapter
let configured: BusinessListItem
let mountId = 0
const rejectSave = vi.fn()
const calls = vi.fn()

const dialog = () => document.querySelector<HTMLElement>('[data-slot=dialog-content]')!
const button = (text: string, parent: ParentNode = document) =>
  [...parent.querySelectorAll<HTMLButtonElement>('button')].find(value => value.textContent?.trim() === text)!
const click = async (element: HTMLElement) => act(async () => { element.focus(); element.click() })
const settle = async () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const listItems = () => [...container.querySelectorAll<HTMLElement>('[aria-label="业务列表"] > [data-slot=item]')]
const changeInput = async (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})

function Harness({ initialItems, canPick, connected = canPick, sources }: {
  initialItems: BusinessListItem[]
  canPick: boolean
  connected?: boolean
  sources: BusinessDataOption[]
}) {
  const [items, setItems] = useState(initialItems)
  async function save(change: ConfigurationChange) {
    calls(change)
    const error = rejectSave()
    if (error) return error
    let businesses = items
    if ('business' in change) {
      businesses = items.some(item => item.id === change.business.id)
        ? items.map(item => item.id === change.business.id ? change.business : item)
        : [...items, change.business]
    } else if ('businesses' in change) {
      businesses = [...items, ...change.businesses]
    } else if ('businessPositions' in change) {
      const updates = new Map(change.businessPositions.map(u => [u.id, u.position]))
      businesses = items.map(item => updates.has(item.id) ? { ...item, position: updates.get(item.id)! } : item)
    } else if ('deleteBusinessId' in change) {
      businesses = items.filter(item => item.id !== change.deleteBusinessId)
    } else if ('deleteBusinessIds' in change) {
      const removed = new Set(change.deleteBusinessIds)
      businesses = items.filter(item => !removed.has(item.id))
    }
    setItems(businesses)
    return { configuration: { ...configurationFixture(), businesses } }
  }
  return <BusinessConfiguration
    items={items}
    dataOptions={sources}
    adapter={adapter}
    connected={connected}
    canPick={canPick}
    save={save}
    refresh={async () => undefined}
  />
}

const mount = async (items: BusinessListItem[] = [], canPick = true, sources = options, connected = canPick) =>
  act(async () => root.render(<Harness key={++mountId} initialItems={items} canPick={canPick} connected={connected} sources={sources} />))

async function menu(index: number, itemLabel: string) {
  const trigger = listItems()[index].querySelector<HTMLButtonElement>('[data-slot=dropdown-menu-trigger]')!
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
  await settle()
  const choice = [...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find(value => value.textContent === itemLabel)!
  await click(choice)
  await settle()
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  rejectSave.mockReset()
  calls.mockClear()
  adapter = createPositionTestAdapter()
  configured = {
    id: 'existing',
    name: '下料量',
    dataSource: options[0],
    position: createIdentityFixture('滨海公司', 'F9'),
  }
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await mount()
})

afterEach(async () => {
  vi.useRealTimers()
  await act(async () => root.unmount())
  await settle()
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('shows the primary header button and a compact clickable empty state', async () => {
  expect(button('添加业务', container).disabled).toBe(false)
  expect(container.querySelectorAll('[data-slot=card]')).toHaveLength(0)
  const empty = container.querySelector<HTMLButtonElement>('button.border-dashed')!
  expect(empty.textContent).toContain('尚无业务')
  await click(empty)
  expect(dialog().querySelector('[data-slot=dialog-title]')?.textContent).toBe('添加业务')
})

it('disables adding before connection and blocks recording before login while allowing adding', async () => {
  await mount([], false, options, false)
  expect(button('添加业务', container).disabled).toBe(true)
  expect(container.querySelector('p.border-dashed')?.textContent).toBe('连接文档后方可添加业务')

  await mount([configured], false, options, true)
  expect(container.textContent).toContain('请先完成网页配置并登录')
  expect(button('添加业务', container).disabled).toBe(false)
  expect(button('核对位置', container).disabled).toBe(true)
})

it('supports batch-selecting data sources, marks added items, validates names, and saves without recording', async () => {
  await mount([configured], false, options, true)
  await click(button('添加业务', container))
  const checkboxes = [...dialog().querySelectorAll<HTMLButtonElement>('[data-slot=checkbox]')]
  expect(checkboxes[0].disabled).toBe(true)
  expect(dialog().textContent).toContain('已添加')

  await click(checkboxes[1])
  await click(checkboxes[2])
  const weldInput = dialog().querySelector<HTMLInputElement>('input[aria-label="焊接量 业务名称"]')!
  const profileInput = dialog().querySelector<HTMLInputElement>('input[aria-label="型材入库量 业务名称"]')!
  expect(weldInput.value).toBe('焊接量')
  expect(profileInput.value).toBe('型材入库量')

  await changeInput(weldInput, '下料量')
  await click(button('仅添加', dialog()))
  expect(dialog().textContent).toContain('业务名称已存在')
  expect(calls).not.toHaveBeenCalled()

  await changeInput(weldInput, '滨海焊接量')
  await click(button('仅添加', dialog()))
  await settle()

  expect(calls).toHaveBeenCalledWith({
    businesses: [
      expect.objectContaining({
        name: '滨海焊接量',
        dataSource: expect.objectContaining({ sourceId: options[1].sourceId, fieldId: options[1].fieldId }),
        position: { status: 'unconfigured' },
      }),
      expect.objectContaining({
        name: '型材入库量',
        dataSource: expect.objectContaining({ sourceId: options[2].sourceId, fieldId: options[2].fieldId }),
        position: { status: 'unconfigured' },
      }),
    ],
  })
  expect(dialog()).toBeNull()
  expect(listItems()).toHaveLength(3)
  expect(container.textContent).toContain('1 / 3 已定位')
})

it('supports batch add and immediately records positions with polling, skip, single re-record, preview and confirm save', async () => {
  vi.useFakeTimers()
  const pollSpy = vi.fn<SubmissionPositionAdapter['pollRecording']>()
  const startSpy = vi.fn<SubmissionPositionAdapter['startRecording']>()
  const actionSpy = vi.fn<SubmissionPositionAdapter['sendAction']>()
  const previewSpy = vi.fn<SubmissionPositionAdapter['previewPositions']>()
  const clearSpy = vi.fn<SubmissionPositionAdapter['clearPreview']>(async () => ({ cleared: true }))
  const cancelSpy = vi.fn<SubmissionPositionAdapter['cancelRecording']>(async () => ({ cancelled: true }))

  let firstSteps: { businessId: string; name: string }[] = []
  let pollCall = 0
  let startCall = 0
  adapter = {
    async startRecording(steps) {
      startSpy(steps)
      startCall += 1
      if (startCall === 1) firstSteps = steps
      return {
        sessionId: `sess-${startCall}`,
        state: 'recording',
        stepIndex: 0,
        totalSteps: steps.length,
        currentBusinessId: steps[0].businessId,
        stepMode: 'waiting',
        activeSheetName: '下料、焊接（26年12月）',
        banner: {
          capturing: true,
          status: 'waiting',
          stepText: `第 1/${steps.length} 步：请点击 ${steps[0].name} 任意一天要填数的格子`,
          echoText: '',
          showPrev: true,
          canPrev: false,
          showSkip: true,
          canSkip: true,
          cancelLabel: '取消 (Esc)',
        },
        items: steps.map(s => ({ businessId: s.businessId, name: s.name, skipped: false, position: null })),
        preview: null,
        errorCode: null,
        errorMessage: null,
        eventSeq: 1,
        events: [{ seq: 1, type: 'step', index: 0, businessId: steps[0].businessId }],
      }
    },
    async pollRecording(sessionId, sinceEventSeq) {
      pollSpy(sessionId, sinceEventSeq)
      pollCall += 1
      if (sessionId === 'sess-1' && pollCall === 1) {
        return {
          sessionId,
          state: 'recording',
          stepIndex: 1,
          totalSteps: 2,
          currentBusinessId: firstSteps[1].businessId,
          stepMode: 'fallback',
          activeSheetName: '下料、焊接（26年12月）',
          banner: {
            capturing: true,
            status: 'fallback',
            stepText: `第 2/2 步（${firstSteps[1].name}）：这张表没找到日期表头，请再点一下明天这个业务的格子`,
            echoText: '已选第一点 F19',
            showPrev: true,
            canPrev: true,
            showSkip: true,
            canSkip: true,
            cancelLabel: '取消 (Esc)',
          },
          items: [
            { businessId: firstSteps[0].businessId, name: firstSteps[0].name, skipped: false, position: createIdentityFixture(firstSteps[0].name, 'F9') },
            { businessId: firstSteps[1].businessId, name: firstSteps[1].name, skipped: false, position: null },
          ],
          preview: null,
          errorCode: null,
          errorMessage: null,
          eventSeq: 2,
          events: [],
        }
      }
      if (sessionId === 'sess-2') {
        return {
          sessionId,
          state: 'finished',
          stepIndex: 0,
          totalSteps: 1,
          currentBusinessId: null,
          stepMode: 'finished',
          activeSheetName: '日报',
          banner: { capturing: false, status: 'captured', stepText: '录制完成', echoText: '', showPrev: false, showSkip: false },
          items: [{
            businessId: firstSteps[1].businessId,
            name: firstSteps[1].name,
            skipped: false,
            position: createFixedFixture('F19', 'G19'),
          }],
          preview: {
            date: '2026-12-03',
            dateReason: 'today',
            sheet: '日报',
            items: [{ businessId: firstSteps[1].businessId, sheet: '日报', address: 'H19' }],
          },
          errorCode: null,
          errorMessage: null,
          eventSeq: 4,
          events: [{ seq: 4, type: 'finished' }],
        }
      }
      return {
        sessionId,
        state: 'finished',
        stepIndex: 1,
        totalSteps: 2,
        currentBusinessId: null,
        stepMode: 'finished',
        activeSheetName: '下料、焊接（26年12月）',
        banner: { capturing: false, status: 'captured', stepText: '录制完成', echoText: '', showPrev: false, showSkip: false },
        items: [
          { businessId: firstSteps[0].businessId, name: firstSteps[0].name, skipped: false, position: createIdentityFixture(firstSteps[0].name, 'F9') },
          { businessId: firstSteps[1].businessId, name: firstSteps[1].name, skipped: true, position: null },
        ],
        preview: {
          date: '2027-01-01',
          dateReason: 'next-month',
          sheet: '下料、焊接（27年1月）',
          items: [{
            businessId: firstSteps[0].businessId,
            sheet: '下料、焊接（27年1月）',
            address: 'F9',
            color: '#C2703D',
            matchedDays: 31,
            firstDate: '2027-01-01',
            lastDate: '2027-01-31',
            crossMonthVerified: true,
          }],
        },
        errorCode: null,
        errorMessage: null,
        eventSeq: 3,
        events: [{ seq: 3, type: 'finished' }],
      }
    },
    async sendAction(sessionId, action, sinceEventSeq) {
      actionSpy(sessionId, action, sinceEventSeq)
      const finished: RecordingSessionSnapshot = {
        sessionId,
        state: 'finished',
        stepIndex: 1,
        totalSteps: 2,
        currentBusinessId: null,
        stepMode: 'finished',
        activeSheetName: '下料、焊接（26年12月）',
        banner: { capturing: false, status: 'captured', stepText: '录制完成', echoText: '', showPrev: false, showSkip: false },
        items: [
          { businessId: firstSteps[0].businessId, name: firstSteps[0].name, skipped: false, position: createIdentityFixture(firstSteps[0].name, 'F9') },
          { businessId: firstSteps[1].businessId, name: firstSteps[1].name, skipped: true, position: null },
        ],
        preview: {
          date: '2027-01-01',
          dateReason: 'next-month',
          sheet: '下料、焊接（27年1月）',
          items: [{
            businessId: firstSteps[0].businessId,
            sheet: '下料、焊接（27年1月）',
            address: 'F9',
            color: '#C2703D',
            matchedDays: 31,
            totalDaysInMonth: 31,
            firstDate: '2027-01-01',
            lastDate: '2027-01-31',
            firstAddress: 'F9',
            lastAddress: 'AJ9',
            spacingText: '逐列相邻',
            missingDates: [],
            crossMonthVerified: true,
          }],
        },
        errorCode: null,
        errorMessage: null,
        eventSeq: 3,
        events: [{ seq: 3, type: 'finished' }],
      }
      return finished
    },
    cancelRecording: cancelSpy,
    async previewPositions(items) {
      previewSpy(items)
      return {
        date: '2027-01-01',
        dateReason: 'next-month',
        sheet: '下料、焊接（27年1月）',
        items: items.map((it, idx) => ({
          businessId: it.businessId,
          sheet: '下料、焊接（27年1月）',
          address: `F${9 + idx}`,
          color: idx === 0 ? '#C2703D' : '#2563EB',
          matchedDays: 31,
          totalDaysInMonth: 31,
          firstDate: '2027-01-01',
          lastDate: '2027-01-31',
          firstAddress: idx === 0 ? 'F9' : 'F19',
          lastAddress: idx === 0 ? 'AJ9' : 'BN19',
          spacingText: idx === 0 ? '逐列相邻' : '每隔 1 列',
          missingDates: [],
          crossMonthVerified: true,
        })),
      }
    },
    clearPreview: clearSpy,
  }

  await click(button('添加业务', container))
  const checkboxes = [...dialog().querySelectorAll<HTMLButtonElement>('[data-slot=checkbox]')]
  await click(checkboxes[0])
  await click(checkboxes[1])
  await click(button('添加并录制位置', dialog()))
  await act(async () => { await vi.advanceTimersByTimeAsync(10) })

  expect(startSpy).toHaveBeenCalledTimes(1)
  expect(dialog().querySelector('[data-slot=dialog-title]')?.textContent).toBe('录制填写位置')
  expect(dialog().textContent).toContain('第 1/2 步')

  await act(async () => { await vi.advanceTimersByTimeAsync(260) })
  expect(pollSpy).toHaveBeenCalledTimes(1)
  expect(dialog().textContent).toContain('请再点明天格子')

  await click(button('跳过', dialog()))
  await act(async () => { await vi.advanceTimersByTimeAsync(10) })
  expect(actionSpy).toHaveBeenCalledWith('sess-1', 'skip', 2)
  expect(dialog().querySelector('[data-slot=dialog-title]')?.textContent).toBe('核对填报位置')
  expect(dialog().textContent).toContain('跨月已验证')
  expect(dialog().textContent).toContain('F9 → AJ9 · 逐列相邻 · 1月1日 – 1月31日（31/31 天）')
  expect(dialog().textContent).toContain('已跳过此业务')

  // Single-item re-record from preview merges back and refreshes combined preview.
  const reRecordButtons = [...dialog().querySelectorAll<HTMLButtonElement>('button')].filter(b => b.textContent?.trim() === '重新录制')
  expect(reRecordButtons).toHaveLength(2)
  await click(reRecordButtons[1])
  await act(async () => { await vi.advanceTimersByTimeAsync(260) })
  expect(previewSpy).toHaveBeenCalledTimes(1)
  expect(dialog().textContent).toContain('固定间隔')
  expect(dialog().textContent).toContain('F19 → BN19 · 每隔 1 列 · 1月1日 – 1月31日（31/31 天） · 表格结构变化后需重录')
  expect(dialog().querySelectorAll('[data-slot=position-color-dot]')).toHaveLength(2)

  await click(button('确认保存', dialog()))
  await act(async () => { await vi.advanceTimersByTimeAsync(10) })

  expect(calls).toHaveBeenLastCalledWith({
    businessPositions: [
      expect.objectContaining({ id: firstSteps[0].businessId, position: expect.objectContaining({ mode: 'identity' }) }),
      expect.objectContaining({ id: firstSteps[1].businessId, position: expect.objectContaining({ mode: 'fixed' }) }),
    ],
  })
  expect(dialog()).toBeNull()
  expect(container.textContent).toContain('2 / 2 已定位')
  // Confirm save writes position.verification directly and shows unified 2-line layout with NO second shell
  expect(clearSpy).toHaveBeenCalled()
  expect(button('收起核对', container)).toBeUndefined()
  expect(container.querySelector('[data-slot=preview-permission-summary]')).toBeNull()
  expect(container.querySelectorAll('[data-slot=position-color-dot]')).toHaveLength(0)
  expect(container.querySelectorAll('[data-slot=position-verification-detail]')).toHaveLength(0)
  expect(listItems()[0].textContent).toContain('已核对')
  expect(listItems()[0].textContent).not.toContain('跨月已验证')
  expect(listItems()[0].textContent).not.toContain('下料、焊接 · 第9行')
  expect(listItems()[0].querySelector('[data-slot=position-line]')?.textContent).toBe('生产表 / 下料量')
  expect(listItems()[0].querySelector('[data-slot=position-meta]')?.textContent).toBe('F9 → AJ9 · 逐列相邻')
  expect(listItems()[0].querySelector('[data-slot=position-meta]')?.className).toContain('tabular-nums')
  expect(listItems()[1].querySelector('[data-slot=position-line]')?.textContent).toBe('生产表 / 焊接量')
  expect(listItems()[1].querySelector('[data-slot=position-meta]')?.textContent).toBe('F19 → BN19 · 每隔 1 列')
})

it('shows unified 2-line states and persists position.verification when clicking 核对位置 (survives remount)', async () => {
  const clearSpy = vi.fn(async () => ({ cleared: true }))
  adapter = createPositionTestAdapter({ onClear: clearSpy })
  await mount([
    configured,
    { id: 'fixed-1', name: '固定业务', dataSource: options[1], position: createFixedFixture() },
    { id: 'unconf-1', name: '未录业务', dataSource: options[2], position: { status: 'unconfigured' } },
    { id: 'inv-1', name: '失效业务', dataSource: options[2], position: { status: 'invalid' } },
  ])

  expect(container.textContent).toContain('2 / 4 已定位')
  expect(button('录制填写位置', container)).not.toBeUndefined()
  expect(button('收起核对', container)).toBeUndefined()
  expect(container.querySelectorAll('[aria-label="业务列表"] [data-slot=item-description]')).toHaveLength(0)
  // Configured without verification shows 待核对 badge + separate source & compact position-meta
  expect([...listItems()[0].querySelectorAll('[data-slot=badge]')].map(el => el.textContent)).toEqual(['待核对'])
  expect(listItems()[0].querySelector('[data-slot=badge]')?.getAttribute('data-variant')).toBe('warning')
  expect(listItems()[0].querySelector('[data-slot=badge] svg')).not.toBeNull()
  expect(listItems()[0].querySelector('[data-slot=position-line]')?.textContent).toBe('生产表 / 下料量')
  expect(listItems()[0].querySelector('[data-slot=position-meta]')?.textContent).toBe('下料、焊接 · 第9行')
  expect([...listItems()[1].querySelectorAll('[data-slot=badge]')].map(el => el.textContent)).toEqual(['待核对'])
  expect(listItems()[1].querySelector('[data-slot=position-line]')?.textContent).toBe('生产表 / 焊接量')
  expect(listItems()[1].querySelector('[data-slot=position-meta]')?.textContent).toContain('固定间隔')
  // Unconfigured & invalid show only sourceBrief on Line 2 when available
  expect([...listItems()[2].querySelectorAll('[data-slot=badge]')].map(el => el.textContent)).toEqual(['待录制位置'])
  expect(listItems()[2].querySelector('[data-slot=badge]')?.getAttribute('data-variant')).toBe('warning')
  expect(listItems()[2].querySelector('[data-slot=position-line]')?.textContent).toBe('生产表 / 型材入库量')
  expect([...listItems()[3].querySelectorAll('[data-slot=badge]')].map(el => el.textContent)).toEqual(['需重新录制'])
  expect(listItems()[3].querySelector('[data-slot=badge]')?.getAttribute('data-variant')).toBe('destructive')
  expect(listItems()[3].querySelector('[data-slot=position-line]')?.textContent).toBe('生产表 / 型材入库量')

  // Clicking "核对位置" verifies AND persists verification via save({ businessPositions })
  await mount([configured, { id: 'fixed-1', name: '固定业务', dataSource: options[1], position: createFixedFixture() }])
  await click(button('核对位置', container))
  await settle()
  expect(dialog()).toBeNull()
  expect(button('收起核对', container)).toBeUndefined()
  expect(container.querySelector('[data-slot=preview-permission-summary]')).toBeNull()
  expect(container.querySelectorAll('[data-slot=position-color-dot]')).toHaveLength(0)
  expect(calls).toHaveBeenLastCalledWith({
    businessPositions: [
      expect.objectContaining({
        id: 'existing',
        position: expect.objectContaining({
          verification: expect.objectContaining({ status: 'ok', firstAddress: 'F9', lastAddress: 'AJ9', matchedDays: 31 }),
        }),
      }),
      expect.objectContaining({
        id: 'fixed-1',
        position: expect.objectContaining({
          verification: expect.objectContaining({ status: 'ok', firstAddress: 'F10', lastAddress: 'AJ10', matchedDays: 31 }),
        }),
      }),
    ],
  })
  expect(listItems()[0].querySelector('[data-slot=position-line]')?.textContent).toBe('生产表 / 下料量')
  expect(listItems()[0].querySelector('[data-slot=position-meta]')?.textContent).toBe('F9 → AJ9 · 逐列相邻')
  expect(listItems()[1].querySelector('[data-slot=position-line]')?.textContent).toBe('生产表 / 焊接量')
  expect(listItems()[1].querySelector('[data-slot=position-meta]')?.textContent).toBe('F10 → AJ10 · 逐列相邻')

  // Remounting directly from saved items immediately displays verified range without clicking "核对位置" again
  const savedCall = calls.mock.calls.at(-1)?.[0] as { businessPositions: { id: string; position: BusinessListItem['position'] }[] }
  await mount([
    { ...configured, position: savedCall.businessPositions[0].position },
    { id: 'fixed-1', name: '固定业务', dataSource: options[1], position: savedCall.businessPositions[1].position },
  ])
  expect(listItems()[0].querySelector('[data-slot=position-line]')?.textContent).toBe('生产表 / 下料量')
  expect(listItems()[0].querySelector('[data-slot=position-meta]')?.textContent).toBe('F9 → AJ9 · 逐列相邻')
  expect([...listItems()[0].querySelectorAll('[data-slot=badge]')].map(el => el.textContent)).toEqual(['已核对'])
  expect(listItems()[0].querySelector('[data-slot=badge]')?.className).not.toContain('bg-success')
  expect(listItems()[0].querySelector('[data-slot=badge] .bg-emerald-500')).not.toBeNull()
})

it('supports batch management mode for recording positions and atomically deleting multiple businesses', async () => {
  const startSpy = vi.fn(adapter.startRecording.bind(adapter))
  adapter = { ...adapter, startRecording: startSpy }
  await mount([
    configured,
    { id: 'b2', name: '焊接量', dataSource: options[1], position: { status: 'unconfigured' } },
    { id: 'b3', name: '型材入库量', dataSource: options[2], position: { status: 'unconfigured' } },
  ])

  await click(button('批量管理', container))
  await settle()
  const toolbar = container.querySelector<HTMLElement>('[role=toolbar][aria-label="批量管理操作"]')!
  expect(toolbar.textContent).toContain('已选 0/3 项')
  expect(button('批量录制位置', toolbar).disabled).toBe(true)
  expect(button('批量删除', toolbar).disabled).toBe(true)

  // Select two items and batch record positions
  const checkboxes = [...container.querySelectorAll<HTMLButtonElement>('[aria-label="业务列表"] [data-slot=checkbox]')]
  await click(checkboxes[1])
  await click(checkboxes[2])
  await settle()
  expect(toolbar.textContent).toContain('已选 2/3 项')
  await click(button('批量录制位置', toolbar))
  await settle()
  expect(startSpy).toHaveBeenCalledWith([
    { businessId: 'b2', name: '焊接量' },
    { businessId: 'b3', name: '型材入库量' },
  ])
  // Cancel recording dialog cleanly
  await click(button('取消录制', dialog()))
  await settle()

  // Re-enter batch management, cancel batch delete first, then confirm
  await click(button('批量管理', container))
  await settle()
  const rowChecks = [...container.querySelectorAll<HTMLButtonElement>('[aria-label="业务列表"] [data-slot=checkbox]')]
  await click(rowChecks[0])
  await click(rowChecks[1])
  await settle()
  await click(button('批量删除', container))
  await settle()
  const confirmDialog = document.querySelector<HTMLElement>('[role=alertdialog]')!
  expect(confirmDialog.textContent).toContain('选中的 2 项业务')
  await click(button('取消', confirmDialog))
  await settle()
  expect(listItems()).toHaveLength(3)

  await click(button('批量删除', container))
  await settle()
  await click(button('确认批量删除', document.querySelector('[role=alertdialog]')!))
  await settle()
  expect(calls).toHaveBeenLastCalledWith({ deleteBusinessIds: ['existing', 'b2'] })
  expect(listItems()).toHaveLength(1)
  expect(listItems()[0].textContent).toContain('型材入库量')
})

it('edits business name/source in a single-step dialog and requires confirmation before deletion', async () => {
  await mount([configured])
  await menu(0, '编辑')
  expect(dialog().querySelector('[data-slot=dialog-title]')?.textContent).toBe('编辑业务')
  const nameInput = dialog().querySelector<HTMLInputElement>('#business-name')!
  await changeInput(nameInput, '修改后名称')
  await click(button('保存', dialog()))
  await settle()
  expect(listItems()[0].textContent).toContain('修改后名称')

  await menu(0, '删除')
  const confirm = document.querySelector<HTMLElement>('[role=alertdialog]')!
  expect(confirm.textContent).toContain('修改后名称')
  await click(button('取消', confirm))
  await settle()
  expect(listItems()).toHaveLength(1)

  await menu(0, '删除')
  await click(button('删除业务', document.querySelector('[role=alertdialog]')!))
  await settle()
  expect(listItems()).toHaveLength(0)
  expect(document.activeElement).toBe(button('添加业务', container))
})

it('persists permission statuses and per-row errors via 核对位置 without dual badges, supports SnapshotIncomplete retry, and keeps confirm save enabled', async () => {
  const clearSpy = vi.fn(async () => ({ cleared: true }))
  const items: BusinessListItem[] = [
    { id: 'b-write', name: '可写业务', dataSource: options[0], position: createIdentityFixture('可写业务', 'F9') },
    { id: 'b-ro', name: '只读业务', dataSource: options[1], position: createIdentityFixture('只读业务', 'F10') },
    { id: 'b-prot-ro', name: '受保护无权', dataSource: options[2], position: createIdentityFixture('受保护无权', 'F11') },
    { id: 'b-prot-unv', name: '受保护待核验', dataSource: options[0], position: createIdentityFixture('受保护待核验', 'F12') },
    { id: 'b-unk', name: '未知权限', dataSource: options[1], position: createIdentityFixture('未知权限', 'F13') },
    { id: 'b-err', name: '错行业务', dataSource: options[2], position: createIdentityFixture('错行业务', 'F14') },
  ]

  let failOnce = true
  adapter = {
    ...createPositionTestAdapter({ onClear: clearSpy }),
    async previewPositions() {
      if (failOnce) {
        failOnce = false
        throw new Error('表格尚未加载完整（缺少第 BM–BO 列），请稍后重试核对')
      }
      return {
        date: '2026-12-03',
        dateReason: 'today',
        sheet: '下料、焊接（26年12月）',
        items: [
          { businessId: 'b-write', sheet: '下料、焊接（26年12月）', address: 'F9', color: '#C2703D', matchedDays: 31, totalDaysInMonth: 31, firstDate: '2026-12-01', lastDate: '2026-12-31', firstAddress: 'F9', lastAddress: 'AJ9', spacingText: '逐列相邻', missingDates: [], permission: { status: 'writable' } },
          { businessId: 'b-ro', sheet: '下料、焊接（26年12月）', address: 'F10', color: '#2563EB', matchedDays: 30, totalDaysInMonth: 31, firstDate: '2026-12-01', lastDate: '2026-12-30', firstAddress: 'F10', lastAddress: 'AI10', spacingText: '逐列相邻', missingDates: ['2026-12-31'], permission: { status: 'readonly', reason: 'document-read-only', message: '当前文档仅支持查看，无法写入' } },
          { businessId: 'b-prot-ro', sheet: '下料、焊接（26年12月）', address: 'F11', color: '#059669', matchedDays: 31, totalDaysInMonth: 31, firstDate: '2026-12-01', lastDate: '2026-12-31', firstAddress: 'F11', lastAddress: 'AJ11', spacingText: '逐列相邻', missingDates: [], permission: { status: 'protected', reason: 'protected-read-only', message: '目标格位于受保护区域，当前账号无写入权限' } },
          { businessId: 'b-prot-unv', sheet: '下料、焊接（26年12月）', address: 'F12', color: '#7C3AED', matchedDays: 31, totalDaysInMonth: 31, firstDate: '2026-12-01', lastDate: '2026-12-31', firstAddress: 'F12', lastAddress: 'AJ12', spacingText: '逐列相邻', missingDates: [], permission: { status: 'protected', reason: 'range-privilege-unverified', message: '目标格位于受保护区域，写权限待刷新核验（不自动刷新当前页面）' } },
          { businessId: 'b-unk', sheet: '下料、焊接（26年12月）', address: 'F13', color: '#D97706', matchedDays: 31, totalDaysInMonth: 31, firstDate: '2026-12-01', lastDate: '2026-12-31', firstAddress: 'F13', lastAddress: 'AJ13', spacingText: '逐列相邻', missingDates: [], permission: { status: 'unknown', reason: 'permission-unavailable', message: '写权限未确认，填报前将重新核验' } },
          { businessId: 'b-err', error: { code: 'RowNotFound', message: '未找到对应行标题，请重新录制' } },
        ],
      }
    },
  }

  await mount(items)
  await click(button('核对位置', container))
  await settle()

  // First call fails with SnapshotIncomplete -> destructive Alert with retry button
  expect(dialog()).toBeNull()
  expect(container.textContent).toContain('表格尚未加载完整（缺少第 BM–BO 列），请稍后重试核对')
  await click(button('重试', container))
  await settle()

  expect(button('收起核对', container)).toBeUndefined()
  expect(container.querySelector('[data-slot=preview-permission-summary]')).toBeNull()

  const rows = listItems()
  expect(rows).toHaveLength(6)
  // Row 0: single badge 可写入 (neutral dot + text, no green pill), no permission note
  expect([...rows[0].querySelectorAll('[data-slot=badge]')].map(el => el.textContent)).toEqual(['可写入'])
  expect(rows[0].querySelector('[data-slot=badge]')?.getAttribute('data-variant')).toBe('success')
  expect(rows[0].querySelector('[data-slot=badge]')?.className).not.toContain('bg-success')
  expect(rows[0].querySelector('[data-slot=badge] .bg-emerald-500')).not.toBeNull()
  expect(rows[0].textContent).not.toContain('第9行')
  expect(rows[0].querySelector('[data-slot=position-permission-note]')).toBeNull()
  expect(button('重新录制', rows[0])).toBeUndefined()

  // Header action hierarchy: secondary buttons neutral, 添加业务 is the sole blue emphasis
  expect(button('核对位置', container).className).toContain('text-neutral-600')
  expect(button('批量管理', container).className).toContain('text-neutral-600')
  expect(button('添加业务', container).className).toContain('text-blue-600')

  // Row 1: 文档只读 + missingDates -> destructive light pill with icon + inline perm note + 重新录制 button
  expect([...rows[1].querySelectorAll('[data-slot=badge]')].map(el => el.textContent)).toEqual(['文档只读'])
  expect(rows[1].querySelector('[data-slot=badge]')?.className).toContain('bg-red-500/12')
  expect(rows[1].querySelector('[data-slot=badge] svg')).not.toBeNull()
  expect(rows[1].querySelector('[data-slot=position-line]')?.textContent).toContain('当前文档仅支持查看，无法写入')
  expect(button('重新录制', rows[1])).not.toBeUndefined()

  expect([...rows[2].querySelectorAll('[data-slot=badge]')].map(el => el.textContent)).toEqual(['区域受保护'])
  expect(rows[2].querySelector('[data-slot=badge]')?.className).toContain('bg-red-500/12')
  expect(rows[2].querySelector('[data-slot=position-line]')?.textContent).toContain('目标格位于受保护区域，当前账号无写入权限')
  expect([...rows[3].querySelectorAll('[data-slot=badge]')].map(el => el.textContent)).toEqual(['受保护 · 待核验'])
  expect(rows[3].querySelector('[data-slot=badge]')?.className).toContain('bg-amber-500/12')
  expect(rows[3].querySelector('[data-slot=badge] svg')).not.toBeNull()
  expect(rows[3].querySelector('[data-slot=position-line]')?.textContent).toContain('目标格位于受保护区域，写权限待刷新核验（不自动刷新当前页面）')
  expect([...rows[4].querySelectorAll('[data-slot=badge]')].map(el => el.textContent)).toEqual(['写权限未确认'])
  expect(rows[4].querySelector('[data-slot=badge]')?.className).toContain('bg-amber-500/12')
  expect(rows[4].querySelector('[data-slot=position-line]')?.textContent).toContain('写权限未确认，填报前将重新核验')

  // Row 5: per-row定位异常 error persisted & rendered directly on list row with 重新录制
  expect([...rows[5].querySelectorAll('[data-slot=badge]')].map(el => el.textContent)).toEqual(['定位异常'])
  expect(rows[5].querySelector('[data-slot=badge]')?.className).toContain('bg-red-500/12')
  expect(rows[5].querySelector('[data-slot=position-line]')?.textContent).toContain('未找到对应行标题，请重新录制')
  expect(button('重新录制', rows[5])).not.toBeUndefined()

  // Editing a business keeps persisted verification intact cleanly
  await menu(0, '编辑')
  const nameInput = dialog().querySelector<HTMLInputElement>('#business-name')!
  await changeInput(nameInput, '可写业务-改')
  await click(button('保存', dialog()))
  await settle()
  expect([...listItems()[0].querySelectorAll('[data-slot=badge]')].map(el => el.textContent)).toEqual(['可写入'])

  // PositionRecorderDialog preview phase keeps "确认保存" enabled when readonly/protected items exist and persists verification on save.
  const recItems: BusinessListItem[] = [
    { id: 'r1', name: '只读项', dataSource: options[0], position: { status: 'unconfigured' } },
    { id: 'r2', name: '受保护项', dataSource: options[1], position: { status: 'unconfigured' } },
  ]
  adapter = {
    async startRecording(steps) {
      return {
        sessionId: 'perm-rec-1',
        state: 'finished',
        stepIndex: 1,
        totalSteps: steps.length,
        currentBusinessId: null,
        stepMode: 'finished',
        activeSheetName: '下料、焊接（26年12月）',
        banner: { capturing: false, status: 'captured', stepText: '录制完成', echoText: '', showPrev: false, showSkip: false },
        items: [
          { businessId: 'r1', name: '只读项', skipped: false, position: createIdentityFixture('只读项', 'F9') },
          { businessId: 'r2', name: '受保护项', skipped: false, position: createIdentityFixture('受保护项', 'F10') },
        ],
        preview: {
          date: '2026-12-03',
          dateReason: 'today',
          sheet: '下料、焊接（26年12月）',
          items: [
            { businessId: 'r1', sheet: '下料、焊接（26年12月）', address: 'F9', color: '#C2703D', matchedDays: 31, totalDaysInMonth: 31, firstDate: '2026-12-01', lastDate: '2026-12-31', firstAddress: 'F9', lastAddress: 'AJ9', spacingText: '逐列相邻', missingDates: [], permission: { status: 'readonly', reason: 'document-read-only', message: '当前文档仅支持查看，无法写入' } },
            { businessId: 'r2', sheet: '下料、焊接（26年12月）', address: 'F10', color: '#2563EB', matchedDays: 31, totalDaysInMonth: 31, firstDate: '2026-12-01', lastDate: '2026-12-31', firstAddress: 'F10', lastAddress: 'AJ10', spacingText: '逐列相邻', missingDates: [], permission: { status: 'protected', reason: 'protected-read-only', message: '目标格位于受保护区域，当前账号无写入权限' } },
          ],
        },
        errorCode: null,
        errorMessage: null,
        eventSeq: 1,
        events: [{ seq: 1, type: 'finished' }],
      }
    },
    async pollRecording() { throw new Error('unexpected poll') },
    async sendAction() { throw new Error('unexpected action') },
    async cancelRecording() { return { cancelled: true } },
    async previewPositions() { throw new Error('unexpected preview') },
    clearPreview: clearSpy,
  }

  await mount(recItems)
  await click(button('录制填写位置', container))
  await settle()

  expect(dialog().textContent).toContain('文档只读')
  expect(dialog().textContent).toContain('区域受保护')
  expect(dialog().querySelector('[data-slot=preview-permission-summary]')?.textContent).toBe(
    '写权限预检：1 项文档只读，1 项受保护（仍可保存位置，待具备编辑权限后方可填报）',
  )
  const saveButton = button('确认保存', dialog())
  expect(saveButton.disabled).toBe(false)
  await click(saveButton)
  await settle()

  expect(calls).toHaveBeenLastCalledWith({
    businessPositions: [
      expect.objectContaining({
        id: 'r1',
        position: expect.objectContaining({
          mode: 'identity',
          verification: expect.objectContaining({ status: 'ok', permission: expect.objectContaining({ status: 'readonly' }) }),
        }),
      }),
      expect.objectContaining({
        id: 'r2',
        position: expect.objectContaining({
          mode: 'identity',
          verification: expect.objectContaining({ status: 'ok', permission: expect.objectContaining({ status: 'protected' }) }),
        }),
      }),
    ],
  })
  expect(dialog()).toBeNull()
  expect([...listItems()[0].querySelectorAll('[data-slot=badge]')].map(el => el.textContent)).toEqual(['文档只读'])
  expect([...listItems()[1].querySelectorAll('[data-slot=badge]')].map(el => el.textContent)).toEqual(['区域受保护'])
})
