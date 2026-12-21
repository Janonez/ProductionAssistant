const TEXT_ENTRY_SELECTOR =
  'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([disabled]):not([readonly]), textarea:not([disabled]):not([readonly]), [contenteditable="true"]'

export function handleFloatingOpenAutoFocus(
  event: Event,
  userHandler?: (event: Event) => void,
) {
  userHandler?.(event)
  if (event.defaultPrevented) return
  const content = event.currentTarget
  if (!(content instanceof HTMLElement)) return
  if (content.querySelector(TEXT_ENTRY_SELECTOR)) return
  event.preventDefault()
  content.focus({ preventScroll: true })
}
