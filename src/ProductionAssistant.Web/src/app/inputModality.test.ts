import { afterEach, describe, expect, it } from 'vitest'
import { installInputModalityTracker } from './inputModality'

describe('installInputModalityTracker', () => {
  let cleanup: (() => void) | null = null

  afterEach(() => {
    cleanup?.()
    cleanup = null
    delete document.documentElement.dataset.inputModality
  })

  it('defaults to pointer, switches to keyboard on Tab, and stays pointer when typing/navigating inside inputs', () => {
    cleanup = installInputModalityTracker()
    expect(document.documentElement.dataset.inputModality).toBe('pointer')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    expect(document.documentElement.dataset.inputModality).toBe('keyboard')

    window.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(document.documentElement.dataset.inputModality).toBe('pointer')

    const input = document.createElement('input')
    document.body.appendChild(input)
    try {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
      expect(document.documentElement.dataset.inputModality).toBe('pointer')

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      expect(document.documentElement.dataset.inputModality).toBe('keyboard')
    } finally {
      input.remove()
    }
  })
})
