import { describe, expect, it } from 'vitest'

describe('Pure Apple HIG token and legacy orange cleanup contract', () => {
  it('removes legacy orange brand hex literals, liquid-glass remnants, and :root --primary/--border shadowing', async () => {
    const nodeFs = 'node:fs'
    const { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as {
      readFileSync: (path: URL, encoding: 'utf8') => string
    }
    const expectedFiles = [
      '../../operation-sidebar.css',
      '../../field-pill.css',
      '../../typography.css',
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

    const higTokens = cssSources['../../styles/hig-tokens.css']
    expect(higTokens).toContain('--background: #FFFFFF;')
    expect(higTokens).toContain('--background: #1D1E23;')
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
    expect(shadcnShell).toMatch(/@layer components\s*\{[\s\S]*\.pa-settings-page-title[\s\S]*\.pa-settings-group-title/)

    const typography = cssSources['../../typography.css']
    expect(typography).toContain('"MiSans VF"')
    expect(typography).not.toContain('Microsoft YaHei UI')
    expect(typography).not.toContain('PaZhComp')
  })
})
