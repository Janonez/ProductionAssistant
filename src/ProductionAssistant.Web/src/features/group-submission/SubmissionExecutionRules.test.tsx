import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SubmissionExecutionRules } from './SubmissionExecutionRules'
import { configurationFixture } from './submission-configuration.test-fixture'
import type { ConfigurationChange, SubmissionConfiguration } from './business-configuration.types'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../../bridge/index', () => ({ invoke }))
let root: Root, container: HTMLDivElement, initial: SubmissionConfiguration
const save = vi.fn()
const get = <T extends HTMLElement = HTMLButtonElement>(selector: string) => container.querySelector<T>(selector)!
const click = async (selector: string) => act(async () => { get(selector).click() })
const advance = () => act(async () => { await vi.advanceTimersByTimeAsync(400) })
const job = { id: 'job', config: { documentUrl: 'https://docs.qq.com/sheet/fixture' } }
const refresh = async () => undefined

function Harness({ loginRequired = false }: { loginRequired?: boolean }) {
  const [configuration, setConfiguration] = useState(initial)
  return <SubmissionExecutionRules configuration={configuration} refresh={refresh} job={job} loginRequired={loginRequired}
    save={async (change: ConfigurationChange) => {
      const result = await save(change)
      if (result) return result
      if (!('rules' in change)) throw new Error('expected rules')
      const saved = { ...configuration, revision: configuration.revision + 1, rules: change.rules }
      setConfiguration(saved)
      return { configuration: saved }
    }} />
}
const mount = async (loginRequired = false) => act(async () => root.render(<Harness loginRequired={loginRequired} />))
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  Element.prototype.scrollIntoView = vi.fn()
  save.mockReset()
  initial = configurationFixture()
  invoke.mockReset().mockResolvedValue({ runs: [] })
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove(); vi.useRealTimers(); vi.unstubAllGlobals()
})

it('keeps the top row visible and uses one Collapsible for 7-row edits', async () => {
  await mount()
  expect(container.querySelectorAll('[data-slot=collapsible]')).toHaveLength(1)
  expect(container.querySelector('[data-slot=collapsible-trigger], button button')).toBeNull()
  expect(get('[data-slot=collapsible]').getAttribute('data-state')).toBe('closed')
  expect(container.textContent).toContain('关闭后仅支持手动填报')
  expect(invoke).toHaveBeenCalledWith('groupSubmission.getRuns', { documentId: 'job', limit: 1 })
  expect(invoke.mock.calls.some(([operation]) => operation === 'tencentSheet.runs')).toBe(false)
  await click('#submission-auto')
  expect(get('[data-slot=collapsible]').getAttribute('data-state')).toBe('open')
  expect(get('#submission-date-yesterday').getAttribute('role')).toBe('tab')
  expect(get('#submission-date-yesterday').getAttribute('aria-selected')).toBe('true')
  expect(get('#submission-time').className).toContain('bg-surface-control')
  expect(get('[data-slot=toggle-group]').getAttribute('data-spacing')).toBe('1')
  expect(container.querySelectorAll('[role="listitem"]')).toHaveLength(5)
  expect(container.textContent).toContain('重试与超时告警')
  expect(container.textContent).toContain('间隔 30 分钟 · 截止 14:00 · 超时 30 分钟告警')
  expect(container.textContent).not.toContain('昨日数据没录完时')
  expect(container.textContent).not.toContain('当日数据没录完时')
  expect(container.textContent).not.toContain('目标格已有不同内容时')
  await advance()
  expect(container.textContent).toContain('已保存')
  expect(container.textContent).toContain('没有可填报的业务')
  expect(container.textContent).toContain('下次执行：—')
  expect(container.textContent).not.toContain('待接入定时调度后生效')
})

it('rejects an empty set of weekdays and preserves the selected days on acknowledgement', async () => {
  initial.rules = { ...initial.rules, automatic: true }
  await mount()
  expect(container.querySelectorAll('[data-slot=toggle-group-item][data-state=on]')).toHaveLength(7)
  for (const day of ['一', '二', '三', '四', '五', '六', '日']) await click('[aria-label="星期' + day + '"]')
  await advance()
  expect(container.textContent).toContain('至少选择一个执行日')
  expect(save).not.toHaveBeenCalled()
  await click('[aria-label="星期一"]')
  await click('[aria-label="星期三"]')
  await advance()
  expect(save).toHaveBeenCalledOnce()
  expect(save).toHaveBeenCalledWith({ rules: { ...initial.rules, weekdays: [1, 3] } })
})

it('updates time via TimePicker and businessDateMode while preserving hidden backend policy fields verbatim', async () => {
  initial.rules = {
    ...initial.rules,
    automatic: true,
    missingData: 'skip',
    retryMinutes: 15,
    retryUntil: '20:30',
    conflictPolicy: 'skip',
  }
  await mount()

  await click('#submission-time')
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-hour="09"]')?.click()
  })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-minute="15"]')?.click()
  })
  await act(async () => {
    const todayTab = get('#submission-date-today')
    todayTab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))
    todayTab.focus()
    todayTab.click()
  })
  await advance()

  expect(save).toHaveBeenCalledOnce()
  expect(save).toHaveBeenCalledWith({
    rules: {
      ...initial.rules,
      businessDateMode: 'today',
      time: '09:15',
      missingData: 'skip',
      retryMinutes: 15,
      retryUntil: '20:30',
      conflictPolicy: 'skip',
    },
  })
})

it('shows a generic save error without rolling back the switch', async () => {
  save.mockResolvedValueOnce({ error: '保存失败测试' })
  await mount(); await click('#submission-auto'); await advance()
  expect(get('#submission-auto').getAttribute('aria-checked')).toBe('true')
  expect(container.textContent).toContain('保存失败测试')
  expect(container.textContent).not.toContain('已保存')
})

it('uses explicit login evidence and backend business eligibility', async () => {
  initial.rules.automatic = true
  initial.hasBusiness = true
  await mount(true)
  expect(invoke.mock.calls.some(([operation]) => operation.startsWith('tencentSheet.session') || operation.startsWith('settings.tencentSession'))).toBe(false)
  expect(container.textContent).toContain('请先在设置中重新登录')
  expect(container.textContent).not.toContain('没有可填报的业务')
})

it('shows only backend run facts and does not infer a future execution from the local clock', async () => {
  initial.rules = { ...initial.rules, automatic: true }
  invoke.mockResolvedValue({ runs: [{ id: 'older', time: '2026-11-11 09:00:00', status: '成功' }, { id: 'latest', time: '2026-11-12 09:15:00', status: '跳过' }] })
  await mount()
  expect(container.textContent).toContain('下次执行：— · 上次 11/12 09:15 跳过')
  expect(invoke).toHaveBeenCalledWith('groupSubmission.getRuns', { documentId: 'job', limit: 1 })
  expect(invoke.mock.calls.some(([operation]) => operation === 'tencentSheet.runs')).toBe(false)
})

it('validates retryInterval, retryCutoffTime, and missedRunAlertDelayMinutes in Dialog', async () => {
  initial.rules = { ...initial.rules, automatic: true, time: '09:00', retryUntil: '14:00' }
  await mount()

  await act(async () => {
    const configBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '配置…')!
    configBtn.click()
  })
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog()).not.toBeNull()

  await act(async () => {
    const input = dialog().querySelector<HTMLInputElement>('#submission-retry-minutes')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, '0')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(dialog().textContent).toContain('重试间隔必须为正整数')
  expect(save).not.toHaveBeenCalled()

  await act(async () => {
    const input = dialog().querySelector<HTMLInputElement>('#submission-retry-minutes')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, '30')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { dialog().querySelector<HTMLButtonElement>('#submission-retry-until')!.click() })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-hour="08"]')?.click()
  })
  expect(dialog().textContent).toContain('重试截止时间必须晚于执行时间')
  expect(save).not.toHaveBeenCalled()

  await act(async () => { dialog().querySelector<HTMLButtonElement>('#submission-retry-until')!.click() })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-hour="15"]')?.click()
  })
  await act(async () => {
    const delayInput = dialog().querySelector<HTMLInputElement>('#submission-missed-delay')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(delayInput, '-5')
    delayInput.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(dialog().textContent).toContain('未运行告警延迟不能为负数')
  expect(save).not.toHaveBeenCalled()
})

it('does not turn a failed history read or unknown login into a fabricated result', async () => {
  invoke.mockRejectedValue(new Error('网络不可用'))
  await mount(); await click('#submission-auto')
  expect(container.textContent).toContain('下次执行：—')
  expect(container.textContent).not.toContain('尚未执行')
  expect(container.textContent).not.toContain('请先登录腾讯文档')
})

it('shows field errors on businessDateMode save failure', async () => {
  initial.rules = { ...initial.rules, automatic: true }
  await mount()

  save.mockResolvedValueOnce({
    error: '请检查标记的字段。',
    fieldErrors: {
      'rules.businessDateMode': '日期口径无效测试',
    },
  })
  await act(async () => {
    const todayTab = get('#submission-date-today')
    todayTab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))
    todayTab.focus()
    todayTab.click()
  })
  await advance()
  expect(get('#submission-date-mode-error').textContent).toContain('日期口径无效测试')
})
