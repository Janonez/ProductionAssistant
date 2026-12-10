// @vitest-environment-options {"url":"pa://app/index.html"}
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppLayout } from './AppLayout'
import { ThemeProvider, useTheme } from './ThemeProvider'
import hostStyles from '../../operation-sidebar.css?raw'

let container: HTMLDivElement, root: Root, media: MediaQueryList
const openSettings = vi.fn(), navigate = vi.fn()

// Real Radix menu interactions stay covered in AppLayout.test.tsx. This probe
// isolates the Electron strip's inheritance from the same provider.
function ThemeControls() {
  const { setTheme } = useTheme()
  return <>{(['light', 'dark', 'system'] as const).map(theme => <button key={theme} data-test-theme={theme} onClick={() => setTheme(theme)}>{theme}</button>)}</>
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('chrome', undefined)
  vi.stubGlobal('paHost', { postMessage: vi.fn() })
  media = Object.assign(new EventTarget(), { matches: false }) as MediaQueryList
  const desktop = Object.assign(new EventTarget(), { matches: false }) as MediaQueryList
  vi.stubGlobal('matchMedia', vi.fn((query: string) => query === '(prefers-color-scheme: dark)' ? media : desktop))
  openSettings.mockClear()
  navigate.mockClear()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(<ThemeProvider><AppLayout route="production-message" layout="shell" navigate={navigate} openSettings={openSettings}><div data-business-slot=""><ThemeControls /></div></AppLayout></ThemeProvider>))
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

it('uses a single unified 44px Electron drag header outside sidebar/inset and keeps controls no-drag', async () => {
  const shell = container.querySelector('[data-electron="true"]')!
  const header = shell.querySelector<HTMLElement>('[aria-label="页面工具栏"]')!
  expect(shell.querySelector('.pa-electron-titlebar')).toBeNull()
  expect(header.parentElement).toBe(shell)
  expect(shell.querySelector('[data-slot="sidebar-inset"]')?.contains(header)).toBe(false)
  expect(shell.querySelector('[data-slot="sidebar"]')?.contains(header)).toBe(false)
  expect(shell.querySelector('[data-slot="sidebar"]')?.getAttribute('data-variant')).toBe('sidebar')
  expect(header.querySelector('[data-slot="header-sidebar-brand"] [data-slot="app-logo"]')).not.toBeNull()
  expect(header.querySelector('[data-slot="header-sidebar-brand"] [data-slot="sidebar-trigger"]')).not.toBeNull()
  expect(header.querySelector('[data-slot="header-content-bar"] [data-slot="history-nav"]')).not.toBeNull()
  expect(header.querySelector('[data-slot="header-content-bar"] [data-slot="breadcrumb"]')).toBeNull()
  expect(header.querySelector('[data-slot="header-content-bar"] [data-slot="header-actions"]')?.childElementCount).toBe(0)
  await act(async () => container.querySelector<HTMLButtonElement>('.sidebar-bottom button[aria-haspopup="dialog"]')!.click())
  expect(openSettings).toHaveBeenCalledTimes(1)
  const trigger = container.querySelector<HTMLButtonElement>('[data-slot="sidebar-trigger"]')!
  await act(async () => trigger.click())
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="数据查询"]')!.click())
  expect(navigate).toHaveBeenCalledWith('database-viewer')
})

it('shares the shell theme with the unified header for manual and system changes', async () => {
  const shell = container.querySelector('.pa-shell-theme')!
  const header = shell.querySelector('[aria-label="页面工具栏"]')!
  for (const [theme, dark] of [['dark', true], ['light', false], ['system', false]] as const) {
    const target = container.querySelector<HTMLButtonElement>(`[data-test-theme="${theme}"]`)
    expect(target).not.toBeNull()
    await act(async () => target!.click())
    expect(shell.classList.contains('dark')).toBe(dark)
    expect(header.closest('.pa-shell-theme')).toBe(shell)
  }
  await act(async () => { Reflect.set(media, 'matches', true); media.dispatchEvent(new Event('change')) })
  expect(shell.classList.contains('dark')).toBe(true)
})

it('limits dragging to the unified Electron header, avoids titlebar-area, and marks interactive controls no-drag', () => {
  expect(hostStyles).toContain("--host-titlebar: 44px;")
  expect(hostStyles).toContain(".pa-shell-theme[data-electron='true'] { --host-titlebar: env(titlebar-area-height, 44px); }")
  const dragBlock = hostStyles.match(/\.pa-shell-theme\[data-electron='true'\] \.pa-unified-header\s*\{([^}]+)\}/)![1]
  expect(dragBlock).toContain('top: env(titlebar-area-y, 0px)')
  expect(dragBlock).toContain('-webkit-app-region: drag')
  const rowBlock = hostStyles.match(/\.pa-shell-theme\[data-electron='true'\] \.pa-unified-header-row\s*\{([^}]+)\}/)![1]
  expect(rowBlock).toContain('margin-left: env(titlebar-area-x, 0px)')
  expect(rowBlock).toContain('width: env(titlebar-area-width, 100%)')
  const noDragBlock = hostStyles.match(/\.pa-shell-theme\[data-electron='true'\] \.pa-unified-header :is\([^)]+\)\s*\{([^}]+)\}/)![1]
  expect(noDragBlock).toContain('-webkit-app-region: no-drag')
  expect(noDragBlock.match(/-webkit-app-region: no-drag/g)).toHaveLength(1)
  expect(hostStyles).toContain("[data-slot='sidebar-trigger']")
  expect(hostStyles).toContain("[data-slot='header-actions']")
})
