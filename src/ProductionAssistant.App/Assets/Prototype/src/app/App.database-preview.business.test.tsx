import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settleModuleImports } from '../test-utils/settle-module-imports'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | undefined
let container: HTMLDivElement | undefined

beforeEach(() => {
  vi.resetModules()
  vi.stubEnv('DEV', true)
  Reflect.deleteProperty(window, 'chrome')
  localStorage.clear()
})

afterEach(() => {
  if (root) act(() => root!.unmount())
  root = undefined
  container?.remove()
  container = undefined
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  Reflect.deleteProperty(window, 'chrome')
})

describe('browser mock transport', () => {
  it('opens the database route and runs quick lookup with mock records without a desktop host', async () => {
    const mock = await import('../bridge/mock')
    const invoked = vi.spyOn(mock, 'invoke')
    history.replaceState({}, '', '?route=database-viewer&loadId=browser-preview')
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    const { App } = await import('./App')
    await act(async () => { root!.render(<App />) })
    await settleModuleImports()

    await vi.waitFor(() => {
      expect(container!.textContent).toContain('数据查询')
      expect(container!.textContent).toContain('已接入 1 张表')
    })

    const keywordInput = container.querySelector<HTMLInputElement>('input[aria-label="查询关键词"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(keywordInput, 'MOCK')
      keywordInput.dispatchEvent(new Event('input', { bubbles: true }))
    })

    const searchBtn = [...container.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].find(b => b.textContent?.includes('查询'))!
    await act(async () => { searchBtn.click() })

    await vi.waitFor(() => {
      expect(container!.textContent).toContain('MOCK_ROW_ALPHA_1_2')
      expect(container!.textContent).toContain('MOCK_ROW_BETA_1_2')
    })

    const lookupCall = invoked.mock.calls.find(([operation]) => operation === 'data.quickLookup')
    expect(lookupCall).toEqual([
      'data.quickLookup',
      expect.objectContaining({ mode: 'keyword', keyword: 'MOCK' }),
    ])
  }, 15000)
})
