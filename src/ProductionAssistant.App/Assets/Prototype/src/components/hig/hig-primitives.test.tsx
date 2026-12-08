import { describe, expect, it } from 'vitest'

describe('Pure Apple HIG token and legacy orange cleanup contract', () => {
  it('removes legacy orange brand hex literals, liquid-glass remnants, and :root --primary/--border shadowing', async () => {
    const nodeFs = 'node:fs'
    const { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as {
      readFileSync: (path: URL, encoding: 'utf8') => string
    }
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
    ]
    const cssSources = Object.fromEntries(
      expectedFiles.map((file) => [file, readFileSync(new URL(file, import.meta.url), 'utf8')])
    )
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
    expect(higTokens).toContain('--hig-bg-canvas: #F4F5F8;')
    expect(higTokens).toContain('--hig-bg-canvas: #121215;')
    expect(higTokens).toContain('--hig-accent: #007AFF;')
    expect(higTokens).toContain('--hig-accent: #0A84FF;')
    expect(higTokens).toContain('--primary: var(--hig-accent);')
    expect(higTokens).toContain('--border: var(--hig-hairline);')
    expect(higTokens).not.toContain('--lg-')
    expect(higTokens).not.toContain('#lg-refract')
    expect(higTokens).not.toContain('supports-svg-refract')

    const shadcnShell = cssSources['../../styles/shadcn-shell.css']
    expect(shadcnShell).not.toContain('liquid-glass.css')
    expect(shadcnShell).not.toContain('pa-liquid-glass-surface')
  })
})
