import { defineConfig } from 'vitest/config'

export default defineConfig({ test: {
  environment: 'jsdom',
  setupFiles: ['./test-setup.ts'],
  // Preserve raw source CSS imports for layout/token contracts; normal CSS imports stay stubbed.
  css: { include: [/\.css\?raw(?:&|$)/] },
} })
