import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FloatingToast,
  LiquidGlassOptics,
  LiquidSegmented,
  LiquidSwitch,
  useFloatingToast,
  type SegmentedOption,
} from './index'

function mockMatchMedia(reducedMotion = false) {
  const media = Object.assign(new EventTarget(), {
    matches: reducedMotion,
    media: '(prefers-reduced-motion: reduce)',
  }) as MediaQueryList
  vi.stubGlobal('matchMedia', vi.fn(() => media))
  return media
}

describe('HIG Slice S1 primitives', () => {
  let container: HTMLDivElement
  let root: Root | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    document.documentElement.classList.remove('supports-svg-refract', 'reduce-transparency', 'dark')
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    if (root) {
      await act(async () => root!.unmount())
      root = undefined
    }
    container.remove()
    document.documentElement.classList.remove('supports-svg-refract', 'reduce-transparency', 'dark')
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  describe('LiquidGlassOptics', () => {
    function stubCanvas() {
      const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
        () =>
          ({
            createImageData: (width: number, height: number) => ({
              width,
              height,
              data: new Uint8ClampedArray(width * height * 4),
            }),
            putImageData: vi.fn(),
          }) as unknown as CanvasRenderingContext2D
      )
      const toDataURL = vi
        .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
        .mockReturnValue('data:image/png;base64,AAAA')
      return { getContext, toDataURL }
    }

    it('generates #lg-refract and #lg-droplet filters and toggles :root.supports-svg-refract', async () => {
      mockMatchMedia(false)
      const { getContext, toDataURL } = stubCanvas()

      await act(async () => root!.render(<LiquidGlassOptics enableRefraction />))

      expect(getContext).toHaveBeenCalledTimes(2)
      expect(toDataURL).toHaveBeenCalledTimes(2)
      expect(document.documentElement.classList.contains('supports-svg-refract')).toBe(true)
      expect(container.querySelector('filter#lg-refract')).not.toBeNull()
      expect(container.querySelector('filter#lg-droplet')).not.toBeNull()

      await act(async () => root!.render(<LiquidGlassOptics enableRefraction={false} />))

      expect(document.documentElement.classList.contains('supports-svg-refract')).toBe(false)
      expect(container.querySelector('svg')).toBeNull()
    })

    it('tracks pointer specular sheen with rAF and respects reduced-motion and reduce-transparency', async () => {
      const media = mockMatchMedia(false)
      stubCanvas()
      const rafCallbacks: FrameRequestCallback[] = []
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
        rafCallbacks.push(cb)
        return rafCallbacks.length
      })
      vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})

      await act(async () =>
        root!.render(
          <>
            <LiquidGlassOptics enableRefraction />
            <div className="lg-surface">
              <span data-testid="inner">content</span>
            </div>
          </>
        )
      )

      const surface = container.querySelector<HTMLElement>('.lg-surface')!
      const inner = container.querySelector<HTMLElement>('[data-testid="inner"]')!
      vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({
        left: 100,
        top: 50,
        right: 300,
        bottom: 100,
        width: 200,
        height: 50,
        x: 100,
        y: 50,
        toJSON: () => ({}),
      })

      const dispatchMove = (x: number, y: number) => {
        const evt = new Event('pointermove', { bubbles: true }) as PointerEvent
        Object.defineProperty(evt, 'clientX', { value: x })
        Object.defineProperty(evt, 'clientY', { value: y })
        inner.dispatchEvent(evt)
      }

      dispatchMove(140, 75)
      expect(rafCallbacks).toHaveLength(1)
      rafCallbacks.shift()!(16)
      expect(surface.style.getPropertyValue('--mx')).toBe('40px')
      expect(surface.style.getPropertyValue('--my')).toBe('25px')

      document.documentElement.classList.add('reduce-transparency')
      dispatchMove(180, 90)
      expect(rafCallbacks).toHaveLength(0)

      document.documentElement.classList.remove('reduce-transparency')
      Reflect.set(media, 'matches', true)
      dispatchMove(190, 95)
      expect(rafCallbacks).toHaveLength(0)
    })
  })

  describe('LiquidSegmented', () => {
    type Mode = 'keyword' | 'date' | 'all'
    const options: readonly SegmentedOption<Mode>[] = [
      { value: 'keyword', label: '按关键词查' },
      { value: 'date', label: '按日期查' },
      { value: 'all', label: '全部' },
    ]

    it('switches via click and keyboard arrows and applies transient liquid state', async () => {
      mockMatchMedia(false)
      const onChange = vi.fn()

      function Harness({ initial = 'keyword' as Mode }) {
        return (
          <LiquidSegmented
            options={options}
            value={initial}
            onChange={onChange}
            ariaLabel="查询模式"
          />
        )
      }

      await act(async () => root!.render(<Harness initial="keyword" />))

      const tablist = container.querySelector('[role="tablist"]')!
      expect(tablist.getAttribute('aria-label')).toBe('查询模式')
      const tabs = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false'])

      await act(async () => tabs[1].click())
      expect(onChange).toHaveBeenLastCalledWith('date')

      await act(async () => root!.render(<Harness initial="date" />))
      const thumb = container.querySelector<HTMLElement>('.lg-seg-thumb')!
      expect(thumb.classList.contains('is-liquid')).toBe(true)

      await act(async () => {
        vi.advanceTimersByTime(400)
      })
      expect(thumb.classList.contains('is-liquid')).toBe(false)

      const updatedTabs = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      updatedTabs[1].focus()
      await act(async () => {
        updatedTabs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      })
      expect(onChange).toHaveBeenLastCalledWith('all')
      expect(document.activeElement).toBe(updatedTabs[2])

      await act(async () => {
        updatedTabs[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
      })
      expect(onChange).toHaveBeenLastCalledWith('keyword')
      expect(document.activeElement).toBe(updatedTabs[0])

      await act(async () => {
        updatedTabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
      })
      expect(onChange).toHaveBeenLastCalledWith('all')
      expect(document.activeElement).toBe(updatedTabs[2])

      await act(async () => {
        updatedTabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
      })
      expect(onChange).toHaveBeenLastCalledWith('all')
    })

    it('skips liquid droplet animation when prefers-reduced-motion is enabled', async () => {
      mockMatchMedia(true)
      const onChange = vi.fn()

      await act(async () =>
        root!.render(
          <LiquidSegmented options={options} value="keyword" onChange={onChange} ariaLabel="查询模式" />
        )
      )
      await act(async () =>
        root!.render(
          <LiquidSegmented options={options} value="date" onChange={onChange} ariaLabel="查询模式" />
        )
      )
      expect(container.querySelector('.lg-seg-thumb')?.classList.contains('is-liquid')).toBe(false)
    })
  })

  describe('LiquidSwitch', () => {
    it('toggles state, exposes transient liquid droplet class, and respects disabled/reduced-motion', async () => {
      const media = mockMatchMedia(false)
      const onCheckedChange = vi.fn()

      await act(async () =>
        root!.render(
          <LiquidSwitch
            id="show-empty"
            checked={false}
            onCheckedChange={onCheckedChange}
            ariaLabel="显示空字段"
          />
        )
      )

      const btn = container.querySelector<HTMLButtonElement>('button[role="switch"]')!
      expect(btn.id).toBe('show-empty')
      expect(btn.getAttribute('aria-checked')).toBe('false')
      expect(btn.getAttribute('aria-label')).toBe('显示空字段')

      await act(async () => btn.click())
      expect(onCheckedChange).toHaveBeenCalledWith(true)
      expect(btn.classList.contains('is-liquid')).toBe(true)

      await act(async () => {
        vi.advanceTimersByTime(300)
      })
      expect(btn.classList.contains('is-liquid')).toBe(false)

      Reflect.set(media, 'matches', true)
      await act(async () => btn.click())
      expect(btn.classList.contains('is-liquid')).toBe(false)

      onCheckedChange.mockClear()
      await act(async () =>
        root!.render(
          <LiquidSwitch checked onCheckedChange={onCheckedChange} ariaLabel="显示空字段" disabled />
        )
      )
      expect(btn.disabled).toBe(true)
      await act(async () => btn.click())
      expect(onCheckedChange).not.toHaveBeenCalled()
    })
  })

  describe('FloatingToast and useFloatingToast', () => {
    it('shows message and auto-hides after duration, resetting timer on rapid calls', async () => {
      function ToastHarness() {
        const { toast, showToast } = useFloatingToast(2100)
        return (
          <>
            <button type="button" onClick={() => showToast('已复制字段')}>
              trigger1
            </button>
            <button type="button" onClick={() => showToast('已复制整条')}>
              trigger2
            </button>
            <FloatingToast message={toast.message} visible={toast.visible} />
          </>
        )
      }

      await act(async () => root!.render(<ToastHarness />))
      const host = container.querySelector<HTMLElement>('.lg-toast-host')!
      expect(host.getAttribute('data-visible')).toBe('false')
      expect(host.getAttribute('role')).toBe('status')

      const [btn1, btn2] = [...container.querySelectorAll('button')]
      await act(async () => btn1.click())
      expect(host.getAttribute('data-visible')).toBe('true')
      expect(host.textContent).toContain('已复制字段')

      await act(async () => {
        vi.advanceTimersByTime(1500)
      })
      await act(async () => btn2.click())
      expect(host.getAttribute('data-visible')).toBe('true')
      expect(host.textContent).toContain('已复制整条')

      await act(async () => {
        vi.advanceTimersByTime(1000)
      })
      expect(host.getAttribute('data-visible')).toBe('true')

      await act(async () => {
        vi.advanceTimersByTime(1200)
      })
      expect(host.getAttribute('data-visible')).toBe('false')
    })
  })

  describe('HIG accent and legacy orange cleanup contract', () => {
    const cssSources = import.meta.glob<string>(
      ['../../*.css', '../../styles/*.css'],
      { query: '?raw', import: 'default', eager: true }
    )

    it('removes legacy orange brand hex literals and prevents :root --primary/--border shadowing', () => {
      const expectedFiles = [
        '../../styles.css',
        '../../operation-sidebar.css',
        '../../polish.css',
        '../../automation.css',
        '../../calendar.css',
        '../../daily-report.css',
        '../../notion-fill.css',
        '../../tencent-sheet-demo.css',
        '../../production-message.css',
        '../../production-message-adapter.css',
        '../../styles/shadcn-theme.css',
        '../../styles/shadcn-shell.css',
        '../../styles/hig-tokens.css',
        '../../styles/liquid-glass.css',
      ]
      const legacyOrangeRe = /#(?:c2703d|a85c2e|f5ebe3|b65c34|9f4c29|f3e2d7|7c4021)/i

      for (const file of expectedFiles) {
        const content = cssSources[file]
        expect(content, `${file} should load as raw CSS`).toBeTruthy()
        expect(content, `${file} still contains a legacy orange hex literal`).not.toMatch(legacyOrangeRe)
      }

      const stylesCss = cssSources['../../styles.css']
      const rootBlock = stylesCss.match(/:root\s*\{([^}]*)\}/)?.[1] ?? ''
      expect(rootBlock).not.toMatch(/--primary\s*:/)
      expect(rootBlock).not.toMatch(/--border\s*:/)

      const higTokens = cssSources['../../styles/hig-tokens.css']
      expect(higTokens).toContain('--hig-accent: #007AFF;')
      expect(higTokens).toContain('--hig-accent: #0A84FF;')
      expect(higTokens).toContain('--primary: var(--hig-accent);')
    })
  })
})
