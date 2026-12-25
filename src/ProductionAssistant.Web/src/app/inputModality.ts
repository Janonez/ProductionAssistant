const NAVIGATION_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
])

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta'])

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as HTMLElement
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return true
  return Boolean(el.isContentEditable)
}

export function installInputModalityTracker(
  win: Window = window,
  doc: Document = document,
): () => void {
  const root = doc.documentElement
  root.dataset.inputModality = 'pointer'

  const setPointer = () => {
    root.dataset.inputModality = 'pointer'
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (MODIFIER_KEYS.has(event.key)) return
    if (event.key === 'Tab') {
      root.dataset.inputModality = 'keyboard'
      return
    }
    if (NAVIGATION_KEYS.has(event.key) && !isEditableTarget(event.target)) {
      root.dataset.inputModality = 'keyboard'
    }
  }

  const pointerOptions: AddEventListenerOptions = { capture: true, passive: true }
  win.addEventListener('pointerdown', setPointer, pointerOptions)
  win.addEventListener('mousedown', setPointer, pointerOptions)
  win.addEventListener('touchstart', setPointer, pointerOptions)
  win.addEventListener('keydown', onKeyDown, true)

  return () => {
    win.removeEventListener('pointerdown', setPointer, true)
    win.removeEventListener('mousedown', setPointer, true)
    win.removeEventListener('touchstart', setPointer, true)
    win.removeEventListener('keydown', onKeyDown, true)
  }
}
