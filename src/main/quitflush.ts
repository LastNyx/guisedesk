// Quit flush (06): hold the first quit until every session has written its cookies, then exit once. No electron import.
export interface QuitFlushDeps {
  /** Starts a flush on every session and returns the promises (empty = nothing to wait for). */
  flushAll: () => Promise<unknown>[]
  exit: (code: number) => void
  timeoutMs: number
  /** What a signal calls to enter the normal quit path (app.quit). */
  quit?: () => void
}

export function createQuitFlush(d: QuitFlushDeps) {
  let started = false
  let finished: Promise<void> = Promise.resolve()
  return {
    beforeQuit(e: { preventDefault: () => void }): void {
      if (started) {
        e.preventDefault()
        return
      }
      let pending: Promise<unknown>[]
      try {
        pending = d.flushAll()
      } catch (err) {
        // A throwing flush must never block quitting: treat it as one failed flush and exit once.
        pending = [Promise.reject(err)]
      }
      if (!pending.length) return
      started = true
      e.preventDefault()
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<void>((r) => (timer = setTimeout(r, d.timeoutMs)))
      finished = Promise.race([Promise.allSettled(pending).then(() => undefined), timeout]).then(() => {
        clearTimeout(timer)
        d.exit(0)
      }).catch(() => d.exit(0))
    },
    /** Signals share the quit path; while a flush runs, quit is already in progress. */
    signal(): void {
      if (!started) d.quit?.()
    },
    done: () => finished
  }
}
