// Peek pane state (D81, D83, D84). Plain TS, no electron: the tile list the pane walks, and the urls shown so far.
export function createPeek() {
  let list: string[] = []
  let at = -1
  const seen = new Set<string>()
  const show = () => {
    if (list[at]) seen.add(list[at])
  }
  return {
    open(urls: string[], index: number) {
      list = urls
      at = index >= 0 && index < urls.length ? index : -1
      show()
    },
    /** The url after a step, or null at either end (nothing moves then). */
    move(dir: 'next' | 'prev'): string | null {
      const to = at + (dir === 'next' ? 1 : -1)
      if (at < 0 || to < 0 || to >= list.length) return null
      at = to
      show()
      return list[at]
    },
    current: (): string | null => list[at] ?? null,
    index: () => at,
    total: () => list.length,
    /** The hidden view loads this one ahead (D83). */
    preloadUrl: (): string | null => (at >= 0 ? list[at + 1] ?? null : null),
    seen: (): ReadonlySet<string> => seen,
    reset() {
      list = []
      at = -1
      seen.clear()
    }
  }
}

/** D86: what an account switch does to the peek. 'park' = close like Esc but remember it was open; 'restore' = reopen a parked one. */
export function switchPlan(peekAccountId: string | undefined, nextId: string, open: boolean, parked: boolean): 'park' | 'restore' | 'none' {
  if (!peekAccountId) return 'none'
  if (peekAccountId !== nextId) return 'park'
  return parked && !open ? 'restore' : 'none'
}
