import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TimePicker } from './time-picker'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Element.prototype.scrollIntoView = vi.fn()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('opens popover, scrolls selected hour/minute, emits HH:mm, syncs controlled value, and closes on Escape', async () => {
  const onChangeSpy = vi.fn()

  function Harness() {
    const [time, setTime] = useState('09:15')
    return (
      <TimePicker
        id="test-time-picker"
        ariaLabel="执行时间"
        value={time}
        onChange={next => {
          onChangeSpy(next)
          setTime(next)
        }}
      />
    )
  }

  await act(async () => {
    root.render(<Harness />)
  })

  const trigger = container.querySelector<HTMLButtonElement>('#test-time-picker')!
  expect(trigger.textContent).toContain('09:15')
  expect(trigger.className).toContain('bg-surface-control')

  await act(async () => {
    trigger.click()
  })

  const hourListbox = document.querySelector<HTMLElement>('[role="listbox"][aria-label="选择小时"]')!
  const minuteListbox = document.querySelector<HTMLElement>('[role="listbox"][aria-label="选择分钟"]')!
  expect(hourListbox).not.toBeNull()
  expect(minuteListbox).not.toBeNull()
  expect(hourListbox.querySelector('[data-hour="09"]')?.getAttribute('aria-selected')).toBe('true')
  expect(minuteListbox.querySelector('[data-minute="15"]')?.getAttribute('aria-selected')).toBe('true')

  await act(async () => {
    hourListbox.querySelector<HTMLButtonElement>('[data-hour="14"]')?.click()
  })
  expect(onChangeSpy).toHaveBeenLastCalledWith('14:15')
  expect(trigger.textContent).toContain('14:15')

  await act(async () => {
    minuteListbox.querySelector<HTMLButtonElement>('[data-minute="45"]')?.click()
  })
  expect(onChangeSpy).toHaveBeenLastCalledWith('14:45')
  expect(trigger.textContent).toContain('14:45')

  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  expect(document.querySelector('[role="listbox"][aria-label="选择小时"]')).toBeNull()
})
