// Peek hint helpers (D80-D84). Plain TS, no electron: tile clicks, tile list, keys, and the seen/current marks.
export interface PeekHint { tile: string; exclude: string; paneCss: string }
export interface ClickLike { button: number; ctrlKey: boolean; shiftKey: boolean; metaKey: boolean; altKey: boolean; target: EventTarget | null }

const parse = (argv: string[], flag: string): PeekHint | null => {
  const raw = argv.find((x) => x.startsWith(flag))
  if (!raw) return null
  try {
    const h = JSON.parse(raw.slice(flag.length))
    return typeof h?.tile === 'string' && typeof h?.exclude === 'string' && typeof h?.paneCss === 'string' ? { tile: h.tile, exclude: h.exclude, paneCss: h.paneCss } : null
  } catch {
    return null
  }
}
/** Main's `--gd-peek=<json>` (grid views) and `--gd-peekpane=<json>` (pane views). */
export const parsePeekHint = (argv: string[]): PeekHint | null => parse(argv, '--gd-peek=')
export const parsePaneHint = (argv: string[]): PeekHint | null => parse(argv, '--gd-peekpane=')

const isTile = (a: Element, hint: PeekHint): boolean => !a.closest(hint.exclude)

/** The tile anchor of a plain left-click on a tile outside `exclude`, else null. */
export function peekTarget(ev: ClickLike, hint: PeekHint): HTMLAnchorElement | null {
  if (ev.button !== 0 || ev.ctrlKey || ev.shiftKey || ev.metaKey || ev.altKey) return null
  const t = ev.target as Element | null
  const a = typeof t?.closest === 'function' ? t.closest<HTMLAnchorElement>(hint.tile) : null
  return a && isTile(a, hint) ? a : null
}

const tiles = (doc: Document, hint: PeekHint) => [...doc.querySelectorAll<HTMLAnchorElement>(hint.tile)].filter((a) => isTile(a, hint))

/** Absolute hrefs of every tile, document order, no repeats. */
export const tileList = (doc: Document, hint: PeekHint): string[] => [...new Set(tiles(doc, hint).map((a) => a.href))]

export const isEditable = (t: EventTarget | null): boolean =>
  typeof (t as Element | null)?.closest === 'function' && !!(t as Element).closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')

export function peekKey(key: string): 'prev' | 'next' | 'close' | null {
  if (key === 'ArrowLeft' || key === 'k' || key === 'K') return 'prev'
  if (key === 'ArrowRight' || key === 'j' || key === 'J') return 'next'
  return key === 'Escape' ? 'close' : null
}

/** D84: seen tiles (not the current one) get data-gd-seen, the current one data-gd-current. Returns the current tile. */
export function markTiles(doc: Document, hint: PeekHint, seen: readonly string[], current: string | null): HTMLAnchorElement | null {
  let cur: HTMLAnchorElement | null = null
  for (const a of tiles(doc, hint)) {
    const isCur = a.href === current
    a.toggleAttribute('data-gd-current', isCur)
    a.toggleAttribute('data-gd-seen', !isCur && seen.includes(a.href))
    if (isCur && !cur) cur = a
  }
  return cur
}

export const PEEK_CSS = `
[data-gd-seen] { opacity: .45; position: relative; }
[data-gd-seen]::after { content: 'Seen'; position: absolute; left: 6px; top: 6px; padding: 1px 6px; border-radius: 4px; font: 700 10px sans-serif; color: #fff; background: #000a; }
[data-gd-current] { outline: 3px solid #fff; outline-offset: -3px; }`
