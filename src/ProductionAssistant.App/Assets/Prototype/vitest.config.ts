import { defineConfig } from 'vitest/config'

export default defineConfig({ test: {
  environment: 'jsdom',
  setupFiles: ['./test-setup.ts'],
  // Preserve raw source CSS imports only for shell/HIG token contracts; exclude large business CSS files.
  css: { include: [/(?:operation-sidebar|hig-tokens|shadcn-shell|shadcn-theme)\.css\?raw(?:&|$)/] },
} })
