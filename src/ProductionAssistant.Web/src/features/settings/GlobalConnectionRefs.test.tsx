import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GlobalConnectionRefs } from './GlobalConnectionRefs'
import { resetGlobalConnectionsStore, type GlobalConnectionInfo } from './useGlobalConnections'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../../bridge/index', () => ({ invoke }))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  resetGlobalConnectionsStore()
  window.history.replaceState(null, '', '?route=daily-report&taskType=tencent_sheet_fill&loadId=gcr-1')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  resetGlobalConnectionsStore()
  container.remove()
  vi.unstubAllGlobals()
})

describe('GlobalConnectionRefs', () => {
  it('renders read-only rows without test/save/login buttons and navigates to settings deep link', async () => {
    const connectionsOverride: Partial<Record<'tencent' | 'teable', GlobalConnectionInfo>> = {
      tencent: {
        id: 'tencent',
        name: '腾讯文档',
        endpoint: 'https://docs.qq.com/',
        status: 'expired',
        summary: '登录已过期，请重新扫码',
        modules: [],
      },
      teable: {
        id: 'teable',
        name: 'Teable 数据库',
        endpoint: 'https://app.teable.cn',
        status: 'ready',
        summary: '已连接 · 18 ms',
        modules: [],
      },
    }

    await act(async () => {
      root.render(
        <GlobalConnectionRefs
          connectionIds={['tencent', 'teable']}
          connectionsOverride={connectionsOverride}
        />,
      )
    })

    const section = container.querySelector('section[aria-label="引用的全局连接"]')!
    expect(section).not.toBeNull()
    expect(section.querySelector('h3')?.textContent).toBe('引用的全局连接')
    expect(section.textContent).toContain('腾讯文档')
    expect(section.textContent).toContain('登录已过期，请重新扫码')
    expect(section.textContent).toContain('Teable 数据库')
    expect(section.textContent).toContain('已连接 · 18 ms')

    const buttons = [...section.querySelectorAll('button')]
    expect(buttons).toHaveLength(2)
    expect(buttons.every(btn => btn.textContent?.includes('在设置中管理'))).toBe(true)
    expect(buttons.some(btn => /测试|保存|登录/.test(btn.textContent ?? ''))).toBe(false)

    await act(async () => { buttons[1].click() })
    const params = new URLSearchParams(window.location.search)
    expect(params.get('route')).toBe('settings')
    expect(params.get('open')).toBe('teable')
    expect(params.get('loadId')).toBe('gcr-1')
  })

  it('renders nothing when connectionIds is empty', async () => {
    await act(async () => {
      root.render(<GlobalConnectionRefs connectionIds={[]} />)
    })
    expect(container.querySelector('section[aria-label="引用的全局连接"]')).toBeNull()
  })
})
