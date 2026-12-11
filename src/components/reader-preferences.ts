import { useState, useSyncExternalStore } from 'react'

const wideQuery = '(min-width: 1280px)'
const subscribeLayout = (update: () => void) => {
  const media = window.matchMedia(wideQuery)
  media.addEventListener('change', update)
  return () => media.removeEventListener('change', update)
}
export const useWideReader = () => useSyncExternalStore(subscribeLayout, () => window.matchMedia(wideQuery).matches, () => false)

const preferenceKey = 'text-reader-show-translation'
export function useTranslationPreference() {
  const [visible, setVisible] = useState(() => {
    try { return localStorage.getItem(preferenceKey) === 'true' } catch { return false }
  })
  function toggle() {
    setVisible(!visible)
    try { localStorage.setItem(preferenceKey, String(!visible)) } catch { /* Session-only preference. */ }
  }
  return [visible, toggle] as const
}
