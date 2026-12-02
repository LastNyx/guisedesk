import { describe, expect, it, vi } from 'vitest'
import { createQuitFlush } from '../src/main/quitflush'

const ev = () => ({ preventDefault: vi.fn() })

describe('createQuitFlush', () => {
  it('prevents the first quit, waits for every flush, then exits once', async () => {
    let release!: () => void
    const slow = new Promise<void>((r) => (release = r))
    const exit = vi.fn()
    const q = createQuitFlush({ flushAll: () => [slow, Promise.reject(new Error('x'))], exit, timeoutMs: 3000 })
    const e = ev()
    q.beforeQuit(e)
    expect(e.preventDefault).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    expect(exit).not.toHaveBeenCalled()
    release()
    await q.done()
    expect(exit).toHaveBeenCalledTimes(1)
    expect(exit).toHaveBeenCalledWith(0)
  })

  it('does not run twice: a second before-quit or signal while flushing is only prevented', async () => {
    const flushAll = vi.fn(() => [Promise.resolve()])
    const exit = vi.fn()
    const q = createQuitFlush({ flushAll, exit, timeoutMs: 3000 })
    q.beforeQuit(ev())
    const e2 = ev()
    q.beforeQuit(e2)
    q.signal()
    expect(e2.preventDefault).toHaveBeenCalled()
    await q.done()
    expect(flushAll).toHaveBeenCalledTimes(1)
    expect(exit).toHaveBeenCalledTimes(1)
  })

  it('gives up after the timeout when a flush hangs', async () => {
    vi.useFakeTimers()
    const exit = vi.fn()
    const q = createQuitFlush({ flushAll: () => [new Promise<void>(() => {})], exit, timeoutMs: 3000 })
    q.beforeQuit(ev())
    await vi.advanceTimersByTimeAsync(2999)
    expect(exit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2)
    expect(exit).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  it('lets the quit through when there is nothing to flush', () => {
    const exit = vi.fn()
    const q = createQuitFlush({ flushAll: () => [], exit, timeoutMs: 3000 })
    const e = ev()
    q.beforeQuit(e)
    expect(e.preventDefault).not.toHaveBeenCalled()
    expect(exit).not.toHaveBeenCalled()
  })

  it('a signal starts the same path by calling quit', async () => {
    const exit = vi.fn()
    const quit = vi.fn()
    const q = createQuitFlush({ flushAll: () => [Promise.resolve()], exit, timeoutMs: 3000, quit })
    q.signal()
    expect(quit).toHaveBeenCalledTimes(1)
  })
})
