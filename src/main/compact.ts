// Compact media (D87-D90): pure on/off rule and the bookkeeping of inserted CSS keys. No electron imports.
import type { Preset } from './presets'

/** On by default where the preset has the field; only an explicit false turns it off (D88). */
export const compactOn = (account: { compactMedia?: boolean }, preset?: Preset): boolean => !!preset?.compactMedia && account.compactMedia !== false

interface CssTarget { insertCSS(css: string): Promise<string>; removeInsertedCSS(key: string): Promise<void>; isDestroyed(): boolean }

/** Remembers the insertCSS key per view so a toggle can remove the CSS live. */
export function createCompact() {
  const keys = new Map<CssTarget, string>()
  const insert = async (wc: CssTarget, css: string) => {
    if (!wc.isDestroyed()) keys.set(wc, await wc.insertCSS(css))
  }
  return {
    /** A page just loaded: its old CSS is gone with it, so the old key is dropped, not removed. */
    onPage: async (wc: CssTarget, css: string, on: boolean) => {
      keys.delete(wc)
      if (on) await insert(wc, css)
    },
    /** The switch changed on a live page. */
    toggle: async (wc: CssTarget, css: string, on: boolean) => {
      const key = keys.get(wc)
      keys.delete(wc)
      if (key && !wc.isDestroyed()) await wc.removeInsertedCSS(key).catch(() => {})
      if (on) await insert(wc, css)
    }
  }
}
