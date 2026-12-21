import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Badge } from './badge'
import { Alert, AlertDescription } from './alert'
import { Sheet, SheetContent, SheetTitle } from './sheet'
import { Switch } from './switch'

describe('C1.1a shared UI primitives', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  it('renders Badge success and warning variants with semantic token classes', async () => {
    await act(async () => {
      root.render(
        <div>
          <Badge variant="success">已完成</Badge>
          <Badge variant="warning">待授权</Badge>
        </div>,
      )
    })

    const badges = [...container.querySelectorAll('[data-slot="badge"]')]
    expect(badges).toHaveLength(2)
    expect(badges[0].getAttribute('data-variant')).toBe('success')
    expect(badges[0].className).toContain('border-transparent')
    expect(badges[0].className).toContain('bg-success/15')
    expect(badges[0].className).toContain('text-ok-text')
    expect(badges[1].getAttribute('data-variant')).toBe('warning')
    expect(badges[1].className).toContain('bg-warning/15')
    expect(badges[1].className).toContain('text-warn-text')
  })

  it('renders Alert warning variant with semantic token classes', async () => {
    await act(async () => {
      root.render(
        <Alert variant="warning">
          <AlertDescription>部分指标需要注意</AlertDescription>
        </Alert>,
      )
    })

    const alert = container.querySelector('[data-slot="alert"]')!
    expect(alert.className).toContain('border-warning/30')
    expect(alert.className).toContain('bg-warning/10')
    expect(alert.className).toContain('text-warn-text')
  })

  it('applies top-11 offset to SheetOverlay and SheetContent only when belowTitleBar is true', async () => {
    await act(async () => {
      root.render(
        <Sheet open onOpenChange={() => {}}>
          <SheetContent side="right" belowTitleBar>
            <SheetTitle>填报详情</SheetTitle>
          </SheetContent>
        </Sheet>,
      )
    })

    const overlay = document.querySelector('[data-slot="sheet-overlay"]')!
    const content = document.querySelector('[data-slot="sheet-content"]')!
    expect(overlay.getAttribute('data-below-titlebar')).toBe('true')
    expect(overlay.className).toContain('top-11')
    expect(content.getAttribute('data-below-titlebar')).toBe('true')
    expect(content.className).toContain('top-11')
    expect(content.className).not.toContain('inset-y-0')

    await act(async () => {
      root.render(
        <Sheet open onOpenChange={() => {}}>
          <SheetContent side="right">
            <SheetTitle>默认抽屉</SheetTitle>
          </SheetContent>
        </Sheet>,
      )
    })

    const defaultOverlay = document.querySelector('[data-slot="sheet-overlay"]')!
    const defaultContent = document.querySelector('[data-slot="sheet-content"]')!
    expect(defaultOverlay.getAttribute('data-below-titlebar')).toBeNull()
    expect(defaultOverlay.className).toContain('inset-0')
    expect(defaultContent.getAttribute('data-below-titlebar')).toBeNull()
    expect(defaultContent.className).toContain('inset-y-0')
    expect(document.activeElement).toBe(defaultContent)
    expect(defaultContent.getAttribute('tabindex')).toBe('-1')
    const closeBtn = defaultContent.querySelector('button')!
    expect(document.activeElement).not.toBe(closeBtn)
    expect(closeBtn.className).not.toContain('focus:ring-')
  })

  it('renders Switch with high-contrast neutral off-track and white control thumb', async () => {
    await act(async () => {
      root.render(
        <div>
          <Switch aria-label="关闭开关" checked={false} />
          <Switch aria-label="开启开关" checked />
        </div>,
      )
    })

    const switches = [...container.querySelectorAll('[data-slot="switch"]')]
    const thumbs = [...container.querySelectorAll('[data-slot="switch-thumb"]')]
    expect(switches).toHaveLength(2)
    expect(switches[0].getAttribute('data-state')).toBe('unchecked')
    expect(switches[0].className).toContain('data-[state=unchecked]:bg-border-strong')
    expect(switches[1].getAttribute('data-state')).toBe('checked')
    expect(switches[1].className).toContain('data-[state=checked]:bg-primary')
    expect(thumbs[0].className).toContain('bg-surface-control')
  })
})
